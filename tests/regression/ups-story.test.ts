// UPS 故障这条故事线：步骤顺序、聚类结论、前后数字一致、时间用真实值
import { describe, expect, it } from 'vitest';
import { Sim } from '../../src/sim/sim.js';
import { buildSteps } from '../../src/sim/story.ts';
import { MECH } from '../../src/data/library.ts';

const run = (mode: string, sec = 1500) => { const s: any = new (Sim as any)(42); s.advance(60); s.inject(s.pickTarget(mode, { pod: '1' }), mode); s.advance(sec); return s; };
const pctIn = (text: string, re: RegExp) => { const m = re.exec(text); if (!m) throw new Error(`没有找到 ${re}：${text}`); return +m[1]; };

describe('UPS 故障故事线', () => {
  const sim = run('UPS-hard'), steps = buildSteps(sim), at = (i: number) => steps[i].t - sim.ep.start;
  const [, , cap, slow, judge, mig, ckpt, result] = steps;

  it('八步：故障 → 接管 → 功率封顶 → 训练变慢 → 聚类判定 → 倒换 → CKPT 回滚 → 恢复', () => {
    expect(steps.map((s) => s.title.replace(/^POD-1 UPS-A：/, ''))).toEqual(['UPS 并机系统故障', '另一路 UPS 接管', '功率封顶，NPU 降频', '训练变慢', '聚类判定：整体同步降频', '任务倒换到热备超节点', 'CKPT 回滚', '业务恢复']);
  });

  it('时间：约 4 秒下发限频，持续 30 秒后判定并倒换', () => {
    expect(at(2)).toBeGreaterThan(3.5); expect(at(2)).toBeLessThan(5);
    expect(at(3)).toBeGreaterThan(at(2)); expect(at(3)).toBeLessThan(12);
    expect(at(4) - at(2)).toBeGreaterThan(MECH['D-DEGR'].real!); expect(at(4) - at(2)).toBeLessThan(MECH['D-DEGR'].real! + 3);
    expect(at(5)).toBeCloseTo(at(4), 6); expect(at(6)).toBeCloseTo(at(4), 6);
  });

  it('聚类：1,024 张 NPU 只分出 1 类，整体偏低', () => {
    const c: any = judge.cluster;
    expect(c.verdict).toBe('uniform'); expect(c.n).toBe(1024); expect(c.groups).toHaveLength(1);
    expect(c.now).toHaveLength(1024); expect(c.base).toHaveLength(1024); expect(c.spread).toBeLessThan(0.03);
    expect(judge.desc).toContain('只分出 1 类'); expect(judge.desc).toContain('整体同步降频');
  });

  it('前后的数字是同一个：封顶稳定值 = 训练变慢里的限频值 = 聚类中心', () => {
    const settled = pctIn(cap.res!, /频率稳定在 (\d+)%/), told = pctIn(slow.desc, /限频到 (\d+)%/), center = pctIn(judge.desc, /中心 (\d+)%/);
    expect(told).toBe(settled); expect(center).toBe(settled);
    expect(Math.round((judge.cluster as any).groups[0].center * 100)).toBe(settled);
    expect(settled).toBeGreaterThan(60); expect(settled).toBeLessThan(80);
    // step 耗时 = 正常耗时 ÷ 速度
    expect(pctIn(slow.desc, /变成 ([\d.]+) 秒/)).toBeCloseTo(1 / (settled / 100), 1);
  });

  it('倒换回到最近一次周期保存的检查点，不在倒换前临时保存；加载 5 分钟，再重算', () => {
    expect(ckpt.desc).toContain('检查点每 10 分钟保存一次'); expect(ckpt.desc).toMatch(/共 5 分钟/); expect(ckpt.desc).toMatch(/重算一遍约 [\d.]+ 分钟/);
    const j = sim.jobs.find((x: any) => x.id === ckpt.comp);
    expect(j.sn).toBe('2-4'); expect(j.lostTotal).toBeGreaterThan(0);
    // 业务恢复 = 判定时刻 + 加载 5 分钟 + 重算（重算量不超过一个保存间隔）
    const total = result.t - judge.t; expect(total).toBeGreaterThan(300); expect(total).toBeLessThan(300 + 600 + 10);
  });

  it('迁走一个任务后 POD-1 的功率封顶解除，写在倒换那一步的结果里', () => {
    expect(mig.res).toContain('NPU 恢复满频'); expect(sim.pods['1'].capFreq).toBeGreaterThan(0.98);
  });

  it('记录了画曲线用的阶段：降速 → 加载检查点 → 重算 → 正常', () => {
    const ph: number[] = sim.hist.data[`ph_${ckpt.comp}`], seq = ph.filter((v, i) => i === 0 || v !== ph[i - 1]);
    expect(seq.slice(-5)).toEqual([0, 1, 3, 4, 0]);
    // 每个 step 的耗时：降速时约 1.4 秒，加载检查点期间没有 step（空值），重算时回到 1 秒
    const st: number[] = sim.hist.data[`stime_${ckpt.comp}`];
    expect(st.filter((_, i) => ph[i] === 3).every((v) => Number.isNaN(v))).toBe(true);
    const slowed = st.filter((_, i) => ph[i] === 1);   // 前面一小段还在往上涨，看稳定下来的后一半
    for (const v of slowed.slice(slowed.length >> 1)) { expect(v).toBeGreaterThan(1.35); expect(v).toBeLessThan(1.5); }
    for (const v of st.filter((_, i) => ph[i] === 4)) { expect(v).toBeGreaterThan(0.98); expect(v).toBeLessThan(1.02); }
  });

  it('结果里写出一共落后多少，和"加载 + 重算"对得上', () => {
    const lag = pctIn(result.desc, /落后约 ([\d.]+) 分钟/), told = pctIn(ckpt.desc, /一共受影响约 ([\d.]+) 分钟/);
    expect(Math.abs(lag - told)).toBeLessThan(0.5);
  });
});

describe('对照：一个节点亚健康', () => {
  it('同样的聚类分出 2 类，多数正常、少数偏低 —— 个别掉队，不是整体降频', () => {
    const sim = run('NODE-slow', 20), sn = sim.sns['1-1'], c = sim.clusterOf(sn);
    expect(c.verdict).toBe('outliers'); expect(c.groups).toHaveLength(2); expect(c.groups[0].n).toBe(8); expect(c.groups[1].n).toBe(1016);
  });
});
