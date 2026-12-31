// 下一代设施（800V 直流 + 侧柜 + 园区储能，空冷岛 + 补冷冷机，TMU）的事件仿真：几个关键场景的结果。
// 当前一代的回归用例不受影响（默认就是当前一代）。
import { describe, expect, it } from 'vitest';
import { Sim, PRESETS_GEN2 } from '../../src/sim/sim.js';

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
  it('储能故障：只靠 BBU 也撑得到柴发并上（约 30 秒）', () => {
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
  it('高温天 36°C：补冷冷机投入后供水温度守得住；坏三台就守不住', () => {
    const ok = run('g2_heat', 1800), bad = run('g2_heat_trim', 1800);
    expect(has(ok, /补冷冷机启动/)).toBe(true); expect(ok.pods['1'].chillers.filter((c: any) => c.mode === 'running').length).toBeGreaterThan(0);
    expect(ok.pods['1'].tfws).toBeLessThan(26.5); expect(bad.pods['1'].tfws).toBeGreaterThan(ok.pods['1'].tfws + 1);
  });
  it('极端高温 40°C：补冷冷机全开也不够，供水温度持续上升', () => { const s = run('g2_heat_max', 1800); expect(s.pods['1'].tfws).toBeGreaterThan(30); });
  it('TMU 故障：冗余接住时流量只短暂下降', () => {
    const s = run('g2_tmu', 120);
    expect(s.comps.cdu_1_1.absorbed).toBe(true); expect(s.comps.cdu_1_1.flow).toBeGreaterThan(0.9);
  });
});
