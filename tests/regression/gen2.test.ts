// 下一代设施（800V 直流 + 侧柜 + 园区储能，空冷岛 + 喷淋 + 补冷冷机 + 蓄冷罐，TMU）的事件仿真：组合场景的结果。
// 逐条故障和逐条机制的覆盖检查在 coverage-gen2-cases.ts。
// 当前一代的回归用例不受影响（默认就是当前一代）。
import { describe, expect, it } from 'vitest';
import { Sim, PRESETS_GEN2 } from '../../src/sim/sim.js';
import { buildSteps } from '../../src/sim/story.ts';

const run = (id: string, seconds = 900, seed = 7) => {
  const sim: any = new Sim(seed, { gen: 'gen2' }); sim.mech['M-REPAIR'] = false;
  sim.runPreset(PRESETS_GEN2.find((p: any) => p.id === id));
  for (let t = 0; t < seconds; t += 10) sim.advance(10);
  return sim;
};
const has = (sim: any, re: RegExp) => sim.events.some((e: any) => re.test(e.msg));

describe('下一代设施的事件仿真', () => {
  it('默认是当前一代；切到下一代后部件换了名字，多了园区储能', () => {
    const a: any = new Sim(1), b: any = new Sim(1, { gen: 'gen2' });
    expect(a.gen).toBe('gen1'); expect(a.comps.bess).toBeUndefined(); expect(a.comps.ups_1_1_A.name).toContain('UPS');
    expect(b.comps.bess.name).toContain('储能'); expect(b.comps.ups_1_1_A.name).toContain('直流电源'); expect(b.comps.cdu_1_1.name).toContain('TMU'); expect(b.comps.ct_1_1.name).toContain('干冷器');
    expect(b.pods['1'].chillers.every((c: any) => c.mode === 'standby')).toBe(true);   // 补冷冷机平时不开
    b.setGen('gen1'); expect(b.comps.bess).toBeUndefined(); expect(b.comps.ups_1_1_A.name).toContain('UPS');
  });
  it('市电中断：约 1 秒后储能带上负载，再由柴发接管，没有 POD 掉电', () => {
    const s = run('g2_utility');
    expect(has(s, /园区构网型储能带上负载/)).toBe(true); expect(s.comps.mv.source).toBe('gen'); expect(s.kpi.podOk).toBe(16);
  });
  it('储能构网失败：只靠 BBU 也撑得到柴发并上（约 30 秒）', () => {
    const s = run('g2_no_bess');
    expect(has(s, /园区构网型储能带上负载/)).toBe(false); expect(s.comps.mv.source).toBe('gen'); expect(Object.values(s.pods).every((p: any) => p.feeds === 2)).toBe(true);
  });
  it('储能故障且柴发不够：BBU 几分钟放空（满载 3 分钟），全部 POD 掉电；同样的情形当前一代的集中电池还撑着', () => {
    const s = run('g2_no_bess_gen', 600);
    expect(Object.values(s.pods).every((p: any) => p.feeds === 0)).toBe(true);
    const g1: any = new Sim(7); g1.mech['M-REPAIR'] = false; g1.inject('gen1'); g1.inject('gen2'); g1.inject('utility');
    for (let t = 0; t < 600; t += 10) g1.advance(10);
    expect(Object.values(g1.pods).every((p: any) => p.feeds === 2)).toBe(true);
  });
  it('高温天 36°C：喷淋投入后干冷器带得动，不用开补冷冷机', () => {
    const s = run('g2_heat', 1800);
    expect(has(s, /绝热喷淋投入/)).toBe(true); expect(s.pods['1'].chillers.every((c: any) => c.mode === 'standby')).toBe(true); expect(s.pods['1'].tfws).toBeLessThan(25.8);
    expect(s.ep.state).toBe('contained');   // 气温没有回落：算“已处置”，不算“完全恢复”
  });
  it('高温天 40°C：喷淋之后还差一截，补冷冷机投入后供水温度守得住；喷淋和三台冷机都坏了就守不住', () => {
    const ok = run('g2_heat_trim', 1800), bad = run('g2_heat_nospray', 3600);
    expect(has(ok, /补冷冷机起动/)).toBe(true); expect(ok.pods['1'].chillers.filter((c: any) => c.mode === 'running').length).toBeGreaterThan(0); expect(ok.pods['1'].tfws).toBeLessThan(25.8);
    expect(has(bad, /蓄冷罐放空/)).toBe(true); expect(bad.pods['1'].tfws).toBeGreaterThan(30); expect(bad.pods['2'].tfws).toBeLessThan(25.8);   // 只有喷淋和冷机坏了的那个分区守不住
  }, 300_000);
  it('极端高温 44°C：喷淋和补冷冷机全开也不够，蓄冷罐放空后供水温度持续上升', () => { const s = run('g2_heat_max', 2 * 3600); expect(has(s, /蓄冷罐放空/)).toBe(true); expect(s.mstat['I-THERM'].n).toBeGreaterThan(0); }, 900_000);   // 过温降频后任务被倒换走，热负荷下降，4 小时末的供水温度不一定还高，所以看过温保护动作过没有
  it('TMU 故障：冗余接住时流量只短暂下降', () => {
    const s = run('g2_tmu', 120);
    expect(s.comps.cdu_1_1.absorbed).toBe(true); expect(s.comps.cdu_1_1.flow).toBeGreaterThan(0.9);
  });
  it('直流支路短路：固态断路器只切掉这一排的这一路；二次侧漏液：TMU 不停机补液', () => {
    const a = run('g2_short', 60); expect(a.comps.scb_1_1_A_1.open).toBe(true); expect(a.sns['1-1'].feeds).toBe(2); expect(a.sns['1-1'].racks.every((r: any) => r.powered)).toBe(true);
    const b = run('g2_leak', 600); expect(has(b, /不停机补液/)).toBe(true); expect(b.comps.cdu_1_1.flow).toBeGreaterThan(0.9);
  });
  it('每组组合场景都有讲解步骤，第一步是起因', () => {
    for (const p of PRESETS_GEN2 as any[]) { const st = buildSteps(run(p.id, 120)); expect(st.length, p.id).toBeGreaterThan(0); expect(st[0].cls, p.id).toBe('fault'); }
  });
});
