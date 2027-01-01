// 市电中断 → UPS 转电池 → 超节点 1-1 两路 UPS 在放电中故障 → 计算集群掉电 → 训练中断 → 倒换 + CKPT 回滚
// 这条故事线的步骤顺序、时间、每一步引用的数字，以及同一种 UPS 故障在有市电时的对照
import { describe, expect, it } from 'vitest';
import { Sim, PRESETS } from '../../src/sim/sim.js';
import { buildSteps } from '../../src/sim/story.ts';
import { MECH } from '../../src/data/library.ts';

const PRESET = (PRESETS as any[]).find((p) => p.id === 'grid_ups');
const num = (text: string, re: RegExp) => { const m = re.exec(text); if (!m) throw new Error(`没有找到 ${re}：${text}`); return +m[1]; };
const series = (sim: any, key: string, t0: number, t1: number) => sim.hist.t.map((t: number, k: number) => [t, sim.hist.data[key][k]]).filter(([t]: number[]) => t >= t0 && t <= t1).map(([, v]: number[]) => v);

describe('市电中断 + 两路 UPS 放电中故障', () => {
  const sim: any = new (Sim as any)(42); sim.advance(60);
  const job = sim.jobs.find((j: any) => j.sn === '1-1'), stepBefore = job.step;
  sim.injectPreset(PRESET); sim.advance(1500);
  const steps = buildSteps(sim), T0 = sim.ep.start, at = (i: number) => steps[i].t - T0;
  const [grid, bat, gen, cool, ups, stop, mig, ckpt, result] = steps;

  it('九步：市电中断 → UPS 转电池 → 柴发启动 → 冷源 UPS 供电 → 两路 UPS 故障 → 训练中断 → 倒换 → CKPT 回滚 → 恢复', () => {
    expect(steps.map((s) => s.title)).toEqual(['110kV 变电站（市电）：市电中断', 'UPS 转电池', '柴发启动', '冷源 UPS 供电', '超节点 1-1 UPS-A、UPS-B：UPS 逆变器故障', '训练中断：step 数停止增长', '任务倒换到热备超节点', 'CKPT 回滚', '业务恢复']);
    expect(steps.map((s) => s.cls)).toEqual(['fault', 'protect', 'protect', 'protect', 'fault', 'detect', 'recover', 'recover', 'result']);
    expect(grid.cls).toBe('fault');
  });

  it('冷源：中压失电的这 30 秒，各分区的冷却塔、水泵、TMU 由冷源 UPS 带，供水温度和二次侧流量都没有变', () => {
    expect(cool.mech).toBe('C-CUPS'); expect(cool.desc).toContain('各分区中压失电'); expect(at(3)).toBeLessThan(0.2);
    expect(Math.max(...series(sim, 'tfws_1', T0, T0 + 60))).toBeLessThan(25.8); expect(Math.min(...series(sim, 'flow_1-2', T0, T0 + 60))).toBeGreaterThan(95);
    expect(sim.pods['1'].cups.mode).toBe('online'); expect(sim.pods['1'].cups.soc).toBeGreaterThan(0.9);
  });

  it('时间：UPS 0 毫秒接上，15 秒后 UPS 故障，再过 10 秒判定中断并倒换；柴发 30 秒并上', () => {
    expect(at(1)).toBeLessThan(0.2); expect(at(2)).toBeLessThan(0.2);
    expect(at(4)).toBeCloseTo(15, 0); expect(at(5)).toBeCloseTo(15, 0);
    expect(at(6) - at(5)).toBeGreaterThanOrEqual(MECH['D-HARD'].real!); expect(at(6) - at(5)).toBeLessThan(MECH['D-HARD'].real! + 1);
    expect(at(7)).toBeCloseTo(at(6), 6);
    expect(gen.t1! - T0).toBeGreaterThan(29); expect(gen.t1! - T0).toBeLessThan(32);
  });

  it('第一段：转电池后业务不受影响（算出来的），UPS 输出电压和 step 耗时都没有变', () => {
    expect(bat.desc).toContain('0 毫秒'); expect(bat.res).toContain('56 个业务全部正常');
    const v = series(sim, 'v_ups_1_1_A', T0 + 0.5, T0 + 14), st = series(sim, 'stime_' + job.id, T0 + 0.5, T0 + 14);
    expect(v.length).toBeGreaterThan(5); expect(Math.min(...v)).toBeGreaterThan(390);
    expect(Math.max(...st)).toBeLessThan(1.03); expect(Math.min(...st)).toBeGreaterThan(0.97);
    expect(Math.max(...series(sim, 'soc_ups_1_1_A', T0 + 10, T0 + 14))).toBeLessThan(100);   // 确实在放电
  });

  it('UPS 故障：转旁路失败（市电已断、柴发还没并上），两路输出中断，超节点 1-1 掉电；柴发并上后也不恢复', () => {
    expect(ups.res).toContain('UPS-A、UPS-B 逆变器关闭，转静态旁路失败（市电已经中断，柴发还没有并上，旁路没有电），A、B 两路输出中断');
    expect(ups.res).toContain('整个超节点掉电：1,024 张 NPU 全部下电');
    expect(sim.mstat['P-BYP']).toMatchObject({ n: 2, ok: 0 });
    expect(sim.sns['1-1'].feeds).toBe(0); expect(sim.pods['1'].feeds).toBe(0); expect(sim.pods['1'].feedsMax).toBe(2); expect(sim.comps.ups_1_1_A.mode).toBe('dead'); expect(sim.comps.ups_1_1_B.mode).toBe('dead');
    expect(sim.comps.mv.source).toBe('gen'); expect(gen.res).toContain('超节点 1-1 的两套 UPS 输出已经关断并保持');
    // 同一个 POD 里的其他超节点、其他 POD：各有自己的变压器和 UPS，一直有电，柴发并上后转回在线
    for (const k of ['1-2', '1-3', '1-4']) expect(sim.sns[k].feeds).toBe(2);
    for (const p of ['2', '3', '16']) { expect(sim.pods[p].feeds).toBe(2); expect(sim.comps[`ups_${p}_1_A`].mode).toBe('online'); }
    expect(Math.min(...series(sim, 'v_ups_2_1_A', T0, T0 + 1500))).toBeGreaterThan(390);
  });

  it('训练中断：step 数从故障那一刻起不再增长，10 秒后判定中断', () => {
    const shown = +/step 数停在 ([\d,]+)/.exec(stop.desc)![1].replace(/,/g, '');   // 说明里写的 step 数
    expect(stop.desc).toContain('超节点 1-1 整个掉电，128 个节点、1,024 个 rank 同时失联');
    expect(stop.res).toContain('连续 10 秒没有新的 step');
    // 注入前每秒 1 个 step；故障后这条曲线走平
    const before = series(sim, 'prog_' + job.id, T0, T0 + 14.5), flat = series(sim, 'prog_' + job.id, T0 + 15.5, T0 + 24.5);
    expect(before[before.length - 1] - before[0]).toBeGreaterThan(12);
    expect(flat.length).toBeGreaterThan(5); expect(Math.max(...flat) - Math.min(...flat)).toBe(0);
    expect(Math.floor(flat[0])).toBe(shown);   // 和曲线走平的高度是同一个数
    expect(flat[0]).toBeGreaterThan(stepBefore + 14);
  });

  it('倒换：停掉 1-1 上中断的任务，在热备超节点 2-4 重新拉起；只有这一个超节点掉电，别的业务不受影响', () => {
    expect(mig.from).toBe('1-1'); expect(mig.to).toBe('2-4'); expect(job.sn).toBe('2-4');
    expect(mig.desc).toContain('超节点 1-1 已经掉电，停掉上面中断的 LLM 预训练 A');
    expect(mig.desc).toContain('超节点 2-4 有自己的变压器和 UPS，A、B 两路 UPS 都正常');
    expect(mig.res ?? '').not.toContain('同时中断的另外');
    expect(sim.jobs.filter((j: any) => j.lostTotal > 0 || j.sn !== j.home).length).toBeGreaterThanOrEqual(1);
    // 步骤里只跟着这一个任务
    expect(steps.filter((s) => s.mech === 'R-MIGRATE')).toHaveLength(1); expect(steps.filter((s) => s.mech === 'R-CKPT')).toHaveLength(1);
  });

  it('回滚：回到最近一次周期保存的检查点（不是倒换前现存），加载 5 分钟，重算时长 = 上次保存到故障的间隔', () => {
    const ago = num(ckpt.desc, /上一次是约 ([\d.]+) 分钟前保存的/), redo = num(ckpt.desc, /重算一遍约 ([\d.]+) 分钟/), total = num(ckpt.desc, /一共受影响约 ([\d.]+) 分钟/);
    expect(ckpt.desc).toContain('检查点每 10 分钟保存一次'); expect(ckpt.desc).toContain('共 5 分钟');
    expect(ago).toBeGreaterThan(0); expect(ago).toBeLessThan(10); expect(Math.abs(redo - ago)).toBeLessThan(0.35); expect(total).toBeCloseTo(5 + redo, 1);
    expect(ckpt.st).toBe('ok'); expect(ckpt.res).toContain('回到故障前的进度，继续往前训练');
    // 重算完的时刻 = 判定中断 + 加载 + 重算
    expect(ckpt.t1! - ckpt.t).toBeGreaterThan((5 + redo) * 60 - 30); expect(ckpt.t1! - ckpt.t).toBeLessThan((5 + redo) * 60 + 30);
    // 记录下来的阶段：正常 → 中断 → 加载检查点 → 重算 → 正常
    const ph = series(sim, 'ph_' + job.id, T0 - 5, sim.t).filter((v: number, k: number, a: number[]) => k === 0 || a[k - 1] !== v);
    expect(ph).toEqual([0, 5, 3, 4, 0]);
  });

  it('结果：任务在 2-4 正常运行，落后时间 = 判定用的 10 秒 + 加载 + 重算', () => {
    expect(sim.ep.state).toBe('contained'); expect(job.state).toBe('running'); expect(job.status).toBe('ok');
    const lag = num(result.desc, /进度一共落后约 ([\d.]+) 分钟/), total = num(ckpt.desc, /一共受影响约 ([\d.]+) 分钟/);
    expect(result.desc).toContain('LLM 预训练 A 在超节点 2-4 正常运行');
    expect(lag).toBeGreaterThan(total); expect(lag).toBeLessThan(total + 0.5);
    expect(job.step).toBeGreaterThan(stepBefore + 600);
  });
});

describe('对照：同样的 UPS 逆变器故障，发生在有市电的时候', () => {
  const sim: any = new (Sim as any)(42); sim.advance(60);
  sim.inject('ups_1_1_A', 'UPSINV-hard'); sim.advance(120);
  const u = sim.comps.ups_1_1_A, steps = buildSteps(sim);

  it('10 毫秒内转静态旁路，A 路不断电，业务无感', () => {
    expect(u.mode).toBe('bypass'); expect(u.feedOK).toBe(true); expect(sim.sns['1-1'].feeds).toBe(2);
    expect(sim.mstat['P-BYP']).toMatchObject({ n: 1, ok: 1 });
    expect(steps.map((s) => s.title)).toEqual(['超节点 1-1 UPS-A：UPS 逆变器故障', '业务无感']);
    expect(steps[0].res).toContain('切到静态旁路，由市电直接供电，A 路不断电');
    expect(sim.jobs.every((j: any) => j.status === 'ok')).toBe(true);
  });

  it('旁路没有电池后备：之后市电一断，A 路立即掉电，B 路独自带全部负载', () => {
    sim.inject('utility'); sim.advance(20);
    expect(u.mode).toBe('dead'); expect(sim.sns['1-1'].feeds).toBe(1); expect(sim.comps.ups_1_1_B.mode).toBe('battery');
    expect(sim.events.some((e: any) => e.comp === 'ups_1_1_A' && e.msg.includes('正由旁路供电，输入中断后没有电池后备'))).toBe(true);
    // 柴发并上后这一路也不会自己恢复；修好才重新并网
    sim.advance(60); expect(sim.comps.mv.source).toBe('gen'); expect(u.mode).toBe('dead');
    sim.repair('ups_1_1_A'); sim.advance(5); expect(u.mode).toBe('online'); expect(sim.sns['1-1'].feeds).toBe(2);
  });
});
