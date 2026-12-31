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

describe('图上的设备台数（当前一代，按华为公开图纸的结构）', () => {
  it('冷却：4 台冷却塔、3 组水力模块泵组（各一台冷却泵、一组板换、一台冷冻泵）、4 个 CDU；没有冷机和蓄冷罐', () => {
    const d = coolingDiagram('3'), by = (sym: string) => d.nodes.filter((n) => n.sym === sym);
    expect(by('tower').length).toBe(4); expect(by('hx').map((n) => n.comp)).toEqual(['ch_3_1', 'ch_3_2', 'ch_3_3']); expect(by('cdu').length).toBe(4);
    for (const i of [1, 2, 3]) for (const id of [`cp${i}`, `pp${i}`]) expect(d.byId[id].comp).toBe(`ch_3_${i}`);   // 泵和板换是同一个仿真部件
    expect(d.nodes.some((n) => /冷机|冷水机组|蓄冷/.test(n.name))).toBe(false); expect(d.byId.ch4 ?? d.byId.hx4 ?? d.byId.tes).toBeUndefined();
  });
  it('供电：每个超节点一个供电单元，共 8 台变压器、8 组 UPS、8 组电池柜、4 台母联（母联不接线、仿真里没有）', () => {
    const d = powerDiagram('3'), ids = (sym: string) => d.nodes.filter((n) => n.sym === sym && n.id !== 'mt1' && n.id !== 'mt2' && n.id !== 'mt3').map((n) => n.comp);
    const want = (t: string) => [1, 2, 3, 4].flatMap((k) => [`${t}_3_${k}_A`, `${t}_3_${k}_B`]);
    expect(ids('tx')).toEqual(want('tx')); expect(ids('ups')).toEqual(want('ups')); expect(ids('bat')).toEqual(want('bat'));
    const ties = d.nodes.filter((n) => n.sym === 'tie');
    expect(ties.length).toBe(4);
    for (const t of ties) { expect(t.comp).toBeUndefined(); expect(t.desc).toMatch(/电气联锁/); expect(d.edges.some((e) => e.a === t.id || e.b === t.id)).toBe(false); }
    expect(d.byId.aux.name).toBe('冷源 UPS');
  });
});

describe('从机柜往上追到源头', () => {
  it('冷却：每台机柜都追得到 4 台冷却塔，途中经过自己的 CDU、分水器和 3 组水力模块；回水回得到集水器和冷却塔', () => {
    const d = coolingDiagram('1');
    for (const c of cabs(d)) {
      const t = trace(d, c.id), k = c.id[3];
      expect(t.sources.filter((s) => s.startsWith('ct')).sort()).toEqual(['ct1', 'ct2', 'ct3', 'ct4']);
      for (const id of [`cdu${k}`, `sp${k}_1`, `sp${k}_2`, 'hdrS', 'hdrR', 'pp1', 'cp1', 'hx1', 'hx3', 'cws1', 'cwr1', 'cwrR', `tr${k}`]) expect(t.nodes.has(id), `${c.id} 应经过 ${id}`).toBe(true);
      for (const o of [1, 2, 3, 4]) if (String(o) !== k) expect(t.nodes.has(`cdu${o}`)).toBe(false);   // 不会绕到别的超节点
    }
  });
  it('供电：每台机柜都有 A、B 两路，各自追得到市电、4 组柴发和自己这个超节点那一路的电池柜；不会绕到别的超节点的供电单元', () => {
    const d = powerDiagram('1');
    for (const c of cabs(d)) {
      const t = trace(d, c.id), k = c.id[3];
      expect(t.sources.sort()).toEqual([`batA${k}`, `batB${k}`, 'g1', 'g2', 'g3', 'g4', 'grid']);
      for (const id of [`upsA${k}`, `upsB${k}`, `txA${k}`, `txB${k}`, `bwA${k}`, `bwB${k}`, 'mv']) expect(t.nodes.has(id)).toBe(true);
      for (const o of [1, 2, 3, 4]) if (String(o) !== k) for (const S of ['A', 'B']) expect(t.nodes.has(`ups${S}${o}`)).toBe(false);
    }
  });
  it('选中上游设备：能看到它供给的范围', () => {
    const c = coolingDiagram('1'), p = powerDiagram('1');
    const nCab = (d: Diagram, id: string) => trace(d, id).loads.filter((x) => d.byId[x].sym === 'cab').length;
    expect(nCab(c, 'cdu2')).toBe(20); expect(nCab(c, 'hx1')).toBe(80); expect(nCab(c, 'cp2')).toBe(80);
    expect(nCab(p, 'upsA2')).toBe(20); expect(nCab(p, 'txB4')).toBe(20); expect(nCab(p, 'mv')).toBe(80);   // 一套 UPS 只带一个超节点
    expect(trace(p, 'mv').loads).toContain('aux');
  });
  it('柜位和仿真部件编号的对应：每排中间两个是互联柜', () => {
    expect(cabComp('2', 3, 0, 0).comp).toBe('rack_2_3_1'); expect(cabComp('2', 3, 0, 4).comp).toBe('ic_2_3_1'); expect(cabComp('2', 3, 0, 6).comp).toBe('rack_2_3_5');
    expect(cabComp('2', 3, 1, 5).comp).toBe('ic_2_3_4'); expect(cabComp('2', 3, 1, 9).comp).toBe('rack_2_3_16');
  });
});

describe('状态跟着仿真走', () => {
  it('稳态：2 组泵运行 1 组备用，3 台冷却塔运行；市电供电；4 个超节点的两路 UPS 都在线', () => {
    const sim = new Sim(1), s = plantState(sim, '1');
    expect([1, 2, 3].map((i) => s[`ch${i}`].on)).toEqual([true, true, false]); expect(s.ch4).toBeUndefined(); expect(s.tank).toBeUndefined();
    expect([1, 2, 3, 4].map((i) => s[`ct${i}`].on)).toEqual([true, true, true, false]);
    expect(s.riser.on && s.loop.on && s.sec1.on && s.aux.on).toBe(true);
    expect(s.grid.on && s.srcU.on && !s.srcG.on && s.mv.on).toBe(true);
    for (const k of [1, 2, 3, 4]) expect(s[`inA${k}`].on && s[`inB${k}`].on && s[`outA${k}`].on && s[`outB${k}`].on && !s[`batA${k}`].on && !s[`batB${k}`].on, `超节点 ${k}`).toBe(true);
    expect(plantReadings(sim, '1').tfws).toMatch(/^2[45]\.\d°C$/);
  });
  it('图上每条线、每个带分组的设备的状态分组，plantState 都给得出', () => {
    const sim = new Sim(1), s = plantState(sim, '2');
    for (const d of [coolingDiagram('2'), powerDiagram('2')]) { for (const e of d.edges) expect(s[e.k], e.k).toBeTruthy(); for (const n of d.nodes) if (n.k) expect(s[n.k], n.k).toBeTruthy(); }
  });
  it('水力模块泵组 HM-1 故障：它那一路断开，备用泵组投入', () => {
    const sim = new Sim(1); sim.inject('ch_1_1'); sim.advance(600);
    const s = plantState(sim, '1');
    expect(s.ch1.on).toBe(false); expect(s.ch3.on).toBe(true); expect(s.loop.on).toBe(true);
    expect(plantState(sim, '2').ch1.on).toBe(true);   // 别的 POD 不受影响
  });
  it('CDU 故障：只有它那个超节点的二次侧断流', () => {
    const sim = new Sim(1); sim.inject('cdu_1_2'); sim.advance(20);
    const s = plantState(sim, '1');
    expect(s.sec2.on).toBe(false); expect(s.sec1.on && s.sec3.on && s.sec4.on).toBe(true);
  });
  it('超节点 1-2 的 UPS-A 故障：只有这个超节点的 A 路断开，它的 B 路和别的超节点都还在', () => {
    const sim = new Sim(1); sim.inject('ups_1_2_A'); sim.advance(30);
    const s = plantState(sim, '1');
    expect(s.outA2.on).toBe(false); expect(s.outB2.on).toBe(true);
    for (const k of [1, 3, 4]) expect(s[`outA${k}`].on && s[`outB${k}`].on).toBe(true);
  });
  it('市电中断：先靠电池柜，冷源由冷源 UPS 带着不停；柴发并上以后中压母线改由柴发供电', () => {
    const sim = new Sim(1); sim.inject('utility'); sim.advance(5);
    let s = plantState(sim, '1');
    expect(s.grid.on).toBe(false); expect(s.mv.on).toBe(false);
    for (const k of [1, 2, 3, 4]) expect(s[`batA${k}`].on && s[`batB${k}`].on && s[`outA${k}`].on).toBe(true);
    expect(s.aux.on && s.ch1.on && s.ct1.on && s.loop.on).toBe(true);   // 中压没电，冷源还在转
    sim.advance(120); s = plantState(sim, '1');
    expect(s.srcG.on && s.mv.on && s.genAny.on).toBe(true); expect(s.srcU.on).toBe(false);
  });
  it('下一代的仿真：这两张图不画下一代，但取状态不报错', () => {
    const sim = new Sim(1, { gen: 'gen2' });
    const s = plantState(sim, '1');
    expect(s.outA1.on && s.outB4.on && s.aux.on).toBe(true); expect(plantReadings(sim, '1').tfws).toBeTruthy();
  });
});
