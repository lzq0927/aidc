// 冷却系统图和供电单线图：每根线的两头都真的接在设备上；从任意一台机柜往上能一直追到源头；图上的设备和仿真里的是同一批；状态跟着仿真变。
import { describe, expect, it } from 'vitest';
import { cabComp, coolingDiagram, plantReadings, plantState, powerDiagram, trace, type Diagram } from '../../src/model/plant.ts';
import { Sim } from '../../src/sim/sim.js';

const on = (d: Diagram, id: string, [x, y]: [number, number]) => { const n = d.byId[id]; return x >= n.x - 0.5 && x <= n.x + n.w + 0.5 && y >= n.y - 0.5 && y <= n.y + n.h + 0.5; };
const cabs = (d: Diagram) => d.nodes.filter((n) => n.sym === 'cab');

describe.each([['冷却系统图', coolingDiagram], ['供电单线图', powerDiagram]] as const)('%s', (_n, build) => {
  const d = build('3');
  it('每条线的两个端点都落在它连接的设备上，折线只走横平竖直', () => {
    for (const e of d.edges) {
      expect(d.byId[e.a], e.a).toBeTruthy(); expect(d.byId[e.b], e.b).toBeTruthy();
      expect(on(d, e.a, e.pts[0]), `${e.a} → ${e.b} 的起点`).toBe(true);
      expect(on(d, e.b, e.pts[e.pts.length - 1]), `${e.a} → ${e.b} 的终点`).toBe(true);
      for (let i = 1; i < e.pts.length; i++) expect(e.pts[i][0] === e.pts[i - 1][0] || e.pts[i][1] === e.pts[i - 1][1]).toBe(true);
    }
  });
  it('节点编号不重复，一个 POD 有 80 台机柜（64 计算柜 + 16 互联柜），都在画布里', () => {
    expect(new Set(d.nodes.map((n) => n.id)).size).toBe(d.nodes.length);
    expect(cabs(d).length).toBe(80);
    expect(new Set(cabs(d).map((n) => n.comp)).size).toBe(80);
    for (const n of d.nodes) { expect(n.x).toBeGreaterThanOrEqual(0); expect(n.y).toBeGreaterThanOrEqual(0); expect(n.x + n.w).toBeLessThanOrEqual(d.W); expect(n.y + n.h).toBeLessThanOrEqual(d.H); }
  });
  it('图上带编号的设备在仿真里都找得到', () => {
    const sim = new Sim(1);
    for (const n of d.nodes) if (n.comp) expect(sim.comps[n.comp], n.comp).toBeTruthy();
  });
});

describe('从机柜往上追到源头', () => {
  it('冷却：每台机柜都追得到 4 台冷却塔，途中经过自己的 CDU、分水器和 4 台冷机；回水回得到集水器和冷却塔', () => {
    const d = coolingDiagram('1');
    for (const c of cabs(d)) {
      const t = trace(d, c.id), k = c.id[3];
      expect(t.sources.filter((s) => s.startsWith('ct')).sort()).toEqual(['ct1', 'ct2', 'ct3', 'ct4']);
      for (const id of [`cdu${k}`, `sp${k}_1`, `sp${k}_2`, 'hdrS', 'hdrR', 'pp1', 'ch1', 'ch4', 'cwr1', 'cwrR', `tr${k}`]) expect(t.nodes.has(id), `${c.id} 应经过 ${id}`).toBe(true);
      for (const o of [1, 2, 3, 4]) if (String(o) !== k) expect(t.nodes.has(`cdu${o}`)).toBe(false);   // 不会绕到别的超节点
    }
  });
  it('供电：每台机柜都有 A、B 两路，各自追得到市电、4 组柴发和自己那一路的锂电', () => {
    const d = powerDiagram('1');
    for (const c of cabs(d)) {
      const t = trace(d, c.id);
      expect(t.sources.sort()).toEqual(['batA', 'batB', 'g1', 'g2', 'g3', 'g4', 'grid']);
      for (const id of ['upsA', 'upsB', 'txA', 'txB', 'bwA', 'bwB', 'mv']) expect(t.nodes.has(id)).toBe(true);
    }
  });
  it('选中上游设备：能看到它供给的范围', () => {
    const c = coolingDiagram('1'), p = powerDiagram('1');
    expect(trace(c, 'cdu2').loads.filter((id) => c.byId[id].sym === 'cab').length).toBe(20);
    expect(trace(c, 'ch1').loads.filter((id) => c.byId[id].sym === 'cab').length).toBe(80);
    expect(trace(p, 'upsA').loads.filter((id) => p.byId[id].sym === 'cab').length).toBe(80);
    expect(trace(p, 'mv').loads).toContain('aux');
  });
  it('柜位和仿真部件编号的对应：每排中间两个是互联柜', () => {
    expect(cabComp('2', 3, 0, 0).comp).toBe('rack_2_3_1'); expect(cabComp('2', 3, 0, 4).comp).toBe('ic_2_3_1'); expect(cabComp('2', 3, 0, 6).comp).toBe('rack_2_3_5');
    expect(cabComp('2', 3, 1, 5).comp).toBe('ic_2_3_4'); expect(cabComp('2', 3, 1, 9).comp).toBe('rack_2_3_16');
  });
});

describe('状态跟着仿真走', () => {
  it('稳态：3 台冷机运行 1 台备用；市电供电；两路 UPS 在线', () => {
    const sim = new Sim(1), s = plantState(sim, '1');
    expect([1, 2, 3, 4].map((i) => s[`ch${i}`].on)).toEqual([true, true, true, false]);
    expect(s.riser.on && s.loop.on && s.sec1.on && !s.tank.on).toBe(true);
    expect(s.grid.on && s.srcU.on && !s.srcG.on && s.mv.on && s.inA.on && s.outA.on && s.outB.on && !s.batA.on).toBe(true);
    expect(plantReadings(sim, '1').tfws).toMatch(/^2[45]\.\d°C$/);
  });
  it('冷机 CH-1 故障：它那一路断开，备用冷机投入', () => {
    const sim = new Sim(1); sim.inject('ch_1_1'); sim.advance(600);
    const s = plantState(sim, '1');
    expect(s.ch1.on).toBe(false); expect(s.ch4.on).toBe(true);
    expect(plantState(sim, '2').ch1.on).toBe(true);   // 别的 POD 不受影响
  });
  it('CDU 故障：只有它那个超节点的二次侧断流', () => {
    const sim = new Sim(1); sim.inject('cdu_1_2'); sim.advance(20);
    const s = plantState(sim, '1');
    expect(s.sec2.on).toBe(false); expect(s.sec1.on && s.sec3.on && s.sec4.on).toBe(true);
  });
  it('UPS-A 故障：A 路断开，B 路还在', () => {
    const sim = new Sim(1); sim.inject('ups_1_A'); sim.advance(30);
    const s = plantState(sim, '1');
    expect(s.outA.on).toBe(false); expect(s.outB.on).toBe(true);
  });
  it('市电中断：先靠锂电，柴发并上以后中压母线改由柴发供电', () => {
    const sim = new Sim(1); sim.inject('utility'); sim.advance(5);
    let s = plantState(sim, '1');
    expect(s.grid.on).toBe(false); expect(s.batA.on && s.batB.on).toBe(true); expect(s.outA.on).toBe(true);
    sim.advance(120); s = plantState(sim, '1');
    expect(s.srcG.on && s.mv.on && s.genAny.on).toBe(true); expect(s.srcU.on).toBe(false);
  });
});
