// 冷却系统图和供电单线图的测试主体，两种园区布局共用：tests/unit/plant.test.ts（POD 布局，默认）和 tests/unit/wuhu-plant.test.ts（图纸布局）各调一次。
// 查的是：每根线的两头都真的接在设备上；从任意一台机柜往上能一直追到源头；图上的设备和仿真里的是同一批；状态跟着仿真变。
// 图是两级的：分区总图（源头 → 每个超节点一个方块）+ 选中超节点的放大图（供电单元或 TMU 组 → 20 台机柜）。
import { describe, expect, it } from 'vitest';
import { CAMPUS } from '../../src/model/campus.ts';
import { FAN_WALLS, TMU_PER_SN, cabComp, coolingDiagram, genOf, mvGroupsOf, plantReadings, plantState, powerDiagram, trace, type Diagram } from '../../src/model/plant.ts';
import { Sim, LAYOUT, PODS, SN_PER_POD, N_CT, N_HM } from '../../src/sim/sim.js';


const on = (d: Diagram, id: string, [x, y]: [number, number]) => { const n = d.byId[id]; return x >= n.x - 0.5 && x <= n.x + n.w + 0.5 && y >= n.y - 0.5 && y <= n.y + n.h + 0.5; };
const cabs = (d: Diagram) => d.nodes.filter((n) => n.sym === 'cab');
const blocks = (d: Diagram) => d.nodes.filter((n) => n.sym === 'snb');
const newSim = (): any => new (Sim as any)(1);

export function plantSuite(layout: 'wuhu' | 'pod') {
  const n = SN_PER_POD, Z = PODS[PODS.length - 1], ks = Array.from({ length: n }, (_, i) => i + 1), groups = mvGroupsOf();
  const last = n, mid = Math.ceil(n / 2);

  describe(`布局 ${layout}`, () => {
    it('测试跑在要测的布局上，园区模型和仿真一致', () => {
      expect(LAYOUT).toBe(layout); expect(CAMPUS.layout).toBe(layout); expect(CAMPUS.snPerPod).toBe(SN_PER_POD); expect(CAMPUS.pod.towers).toBe(N_CT); expect(CAMPUS.pod.pumpSets).toBe(N_HM);
      expect(groups.flatMap((g) => g.ks)).toEqual(ks);
      if (layout === 'wuhu') { expect(n).toBe(13); expect(groups.map((g) => g.ks.length)).toEqual([4, 4, 5]); expect(genOf('3')).toBe(3); }
      else { expect(n).toBe(4); expect(groups.length).toBe(1); expect(genOf('4')).toBe(1); expect(genOf('5')).toBe(2); expect(genOf('16')).toBe(4); }
    });
  });

  describe.each([['冷却系统图', coolingDiagram], ['供电单线图', powerDiagram]] as const)('%s', (_n, build) => {
    // 放大第 1 个、中间一个、最后一个超节点各查一遍
    describe.each([1, mid, last])('放大超节点 %i', (f) => {
      const d = build(Z, f);
      it('每条线的两个端点都落在它连接的设备上，折线只走横平竖直', () => {
        for (const e of d.edges) {
          expect(d.byId[e.a], e.a).toBeTruthy(); expect(d.byId[e.b], e.b).toBeTruthy();
          expect(on(d, e.a, e.pts[0]), `${e.a} → ${e.b} 的起点`).toBe(true);
          expect(on(d, e.b, e.pts[e.pts.length - 1]), `${e.a} → ${e.b} 的终点`).toBe(true);
          for (let i = 1; i < e.pts.length; i++) expect(e.pts[i][0] === e.pts[i - 1][0] || e.pts[i][1] === e.pts[i - 1][1]).toBe(true);
        }
      });
      it('节点编号不重复；总图里每个超节点一个方块，放大图里是选中超节点的 20 台机柜（16 计算柜 + 4 互联柜）；都在画布里', () => {
        expect(new Set(d.nodes.map((x) => x.id)).size).toBe(d.nodes.length);
        expect(blocks(d).map((b) => b.sn)).toEqual(ks); expect(d.focus).toBe(f);
        expect(cabs(d).length).toBe(20); expect(new Set(cabs(d).map((x) => x.comp)).size).toBe(20);
        for (const c of cabs(d)) expect(c.comp).toMatch(new RegExp(`^(rack|ic)_${Z}_${f}_\\d+$`));
        for (const x of d.nodes) { expect(x.x).toBeGreaterThanOrEqual(0); expect(x.y).toBeGreaterThanOrEqual(0); expect(x.x + x.w).toBeLessThanOrEqual(d.W); expect(x.y + x.h).toBeLessThanOrEqual(d.H); }
      });
      it('设备之间不重叠（管线和母线不算）', () => {
        const solid = d.nodes.filter((x) => !['header', 'bus', 'main'].includes(x.sym));
        for (let a = 0; a < solid.length; a++) for (let b = a + 1; b < solid.length; b++) {
          const p = solid[a], q = solid[b];
          expect(p.x + p.w <= q.x || q.x + q.w <= p.x || p.y + p.h <= q.y || q.y + q.h <= p.y, `${p.id} 和 ${q.id} 重叠`).toBe(true);
        }
      });
      it('图上带编号的设备在仿真里都找得到', () => {
        const sim = newSim();
        for (const x of d.nodes) if (x.comp) expect(sim.comps[x.comp], `${x.id} → ${x.comp}`).toBeTruthy();
      });
      it('图上每条线、每个带分组的设备的状态分组，plantState 都给得出', () => {
        const s = plantState(newSim(), Z);
        for (const e of d.edges) expect(s[e.k], e.k).toBeTruthy();
        for (const x of d.nodes) if (x.k) expect(s[x.k], x.k).toBeTruthy();
      });
    });
    it('放大的超节点超出范围时夹到头尾', () => { expect(build(Z, 0).focus).toBe(1); expect(build(Z, 99).focus).toBe(n); });
  });

  describe('图上的设备台数（当前一代，按华为公开图纸的结构）', () => {
    it(`冷却：${N_CT} 台冷却塔、3 组水力模块泵组（各一台冷却泵、一组板换、一台冷冻泵）、4 台 TMU 和它们的公共部分、${FAN_WALLS} 台风墙、补水；没有冷机和蓄冷罐`, () => {
      const d = coolingDiagram(Z, 2), by = (sym: string) => d.nodes.filter((x) => x.sym === sym);
      expect(by('tower').map((x) => x.comp)).toEqual(Array.from({ length: N_CT }, (_, i) => `ct_${Z}_${i + 1}`));
      expect(by('hx').map((x) => x.comp)).toEqual([1, 2, 3].map((i) => `ch_${Z}_${i}`));
      for (const i of [1, 2, 3]) for (const id of [`cp${i}`, `pp${i}`]) expect(d.byId[id].comp).toBe(`ch_${Z}_${i}`);   // 泵和板换是同一个仿真部件
      expect(by('tmu').map((x) => x.comp)).toEqual(Array.from({ length: TMU_PER_SN }, (_, j) => `cdu_${Z}_2_p${j + 1}`));
      expect(by('ctl').map((x) => x.comp)).toEqual([`cdu_${Z}_2`]);
      expect(by('fw').map((x) => x.comp).sort()).toEqual(Array.from({ length: FAN_WALLS }, (_, i) => `fw_${Z}_${i + 1}`));
      expect(d.byId.water.comp).toBe('water');
      expect(d.nodes.some((x) => /冷机|冷水机组|蓄冷/.test(x.name))).toBe(false); expect(d.byId.ch4 ?? d.byId.hx4 ?? d.byId.tes).toBeUndefined();
    });
    it('供电：带这个分区的柴发组和并机母线；每个中压组 A / B 进线、A / B 母线段、母联；放大的超节点 2 台变压器、2 组 UPS、2 组电池柜、2 路母线槽、1 台低压母联（接了线）；冷源 UPS', () => {
      const d = powerDiagram(Z, 2), comps = (sym: string) => d.nodes.filter((x) => x.sym === sym && !/^mt\d$/.test(x.id)).map((x) => x.comp), gi = genOf(Z);
      expect(comps('gen')).toEqual([`gen${gi}`]); expect(d.byId.genbus.comp).toBe(`genbus${gi}`);
      expect(comps('fdr')).toEqual(groups.flatMap(({ g }) => [`mvf_${Z}_${g}_A`, `mvf_${Z}_${g}_B`]));
      for (const { g } of groups) { expect(d.byId[`mvbA${g}`].comp).toBe(`mvb_${Z}_${g}_A`); expect(d.byId[`mvbB${g}`].comp).toBe(`mvb_${Z}_${g}_B`); expect(d.byId[`mvt${g}`].comp).toBe(`mvt_${Z}_${g}`); }
      const want = (t: string) => [`${t}_${Z}_2_A`, `${t}_${Z}_2_B`];
      expect(comps('tx')).toEqual(want('tx')); expect(comps('ups')).toEqual(want('ups')); expect(comps('bat')).toEqual(want('bat'));
      expect([d.byId.bwA2.comp, d.byId.bwB2.comp]).toEqual(want('bw'));
      const ties = d.nodes.filter((x) => x.sym === 'tie');
      expect(ties.length).toBe(groups.length + 1);
      expect(d.byId.lvt2.comp).toBe(`lvt_${Z}_2`); expect(d.byId.lvt2.desc).toMatch(/电气联锁/);
      for (const t of ties) expect(d.edges.filter((e) => (e.a === t.id || e.b === t.id) && e.bi).length, `${t.id} 两头都接了线`).toBe(2);
      expect(d.byId.cups.comp).toBe(`cups_${Z}`);
    });
  });

  describe('从机柜往上追到源头', () => {
    it.each([1, last])('冷却（放大超节点 %i）：每台机柜都追得到全部冷却塔和补水，途中经过自己的 4 台 TMU、分水器和 3 组水力模块；回水回得到集水器和冷却塔；不经过别的超节点、也不经过风墙', (f) => {
      const d = coolingDiagram('1', f), cts = Array.from({ length: N_CT }, (_, i) => `ct${i + 1}`).sort();
      for (const c of cabs(d)) {
        const t = trace(d, c.id);
        expect(t.sources.filter((s) => s.startsWith('ct')).sort()).toEqual(cts); expect(t.sources).toContain('water'); expect(t.sources.length).toBe(N_CT + 1);
        for (const id of [`cdu${f}`, ...[1, 2, 3, 4].map((j) => `tmu${f}_${j}`), `pm${f}`, `pn${f}`, 'hdrS', 'hdrR', 'pp1', 'cp1', 'hx1', 'hx3', 'cws1', 'cwr1', 'cwrR', `tr${f}`, `ts${f}`]) expect(t.nodes.has(id), `${c.id} 应经过 ${id}`).toBe(true);
        for (const o of ks) if (o !== f) expect(t.nodes.has(`sn${o}`)).toBe(false);
        expect(t.nodes.has('fw1') || t.nodes.has('fwhm')).toBe(false);
      }
    });
    it.each([1, last])('供电（放大超节点 %i）：每台机柜都有 A、B 两路，各自追得到市电、带这个分区的柴发组和自己这个超节点那一路的电池柜；经过自己所在的中压组，不经过别的超节点', (f) => {
      const d = powerDiagram('1', f), g = groups.find((x) => x.ks.includes(f))!.g;
      for (const c of cabs(d)) {
        const t = trace(d, c.id);
        expect(t.sources.sort()).toEqual([`batA${f}`, `batB${f}`, `g${genOf('1')}`, 'grid'].sort());
        for (const id of [`upsA${f}`, `upsB${f}`, `txA${f}`, `txB${f}`, `lvt${f}`, `bwA${f}`, `bwB${f}`, `mvbA${g}`, `mvbB${g}`, `mvfA${g}`, `mvfB${g}`, `mvt${g}`, 'mv', 'genbus']) expect(t.nodes.has(id), `${c.id} 应经过 ${id}`).toBe(true);
        for (const o of ks) if (o !== f) expect(t.nodes.has(`sn${o}`)).toBe(false);
        for (const o of groups) if (o.g !== g) expect(t.nodes.has(`mvbA${o.g}`) || t.nodes.has(`mvfB${o.g}`)).toBe(false);   // 不会绕到别的中压组
      }
    });
    it('选中上游设备：能看到它供给的范围（放大图里的机柜 + 总图里别的超节点的方块，一个方块后面是 20 台机柜）', () => {
      const c = coolingDiagram('1', 2), p = powerDiagram('1', 2);
      const reach = (d: Diagram, id: string) => { const l = trace(d, id).loads; return [l.filter((x) => d.byId[x].sym === 'cab').length, l.filter((x) => d.byId[x].sym === 'snb').length]; };
      expect(reach(c, 'cdu2')).toEqual([20, 0]); expect(reach(c, 'tmu2_3')).toEqual([20, 0]);
      expect(reach(c, 'hx1')).toEqual([20, n - 1]); expect(reach(c, 'cp2')).toEqual([20, n - 1]); expect(reach(c, 'water')).toEqual([20, n - 1]);
      expect(reach(p, 'upsA2')).toEqual([20, 0]); expect(reach(p, 'txB2')).toEqual([20, 0]); expect(reach(p, 'bwA2')).toEqual([20, 0]);   // 一套 UPS 只带一个超节点
      expect(reach(p, 'mv')).toEqual([20, n - 1]); expect(reach(p, 'genbus')).toEqual([20, n - 1]);
      expect(reach(p, 'mvbA1')).toEqual([20, groups[0].ks.length - 1]);   // 一段中压母线带它这一组（母联合上时还能带到另一段，所以 A 段也连到同组的 B 段）
      expect(trace(p, 'mv').loads).toContain('coolload'); expect(trace(p, 'mv').nodes.has('cups')).toBe(true);
    });
    it('柜位和仿真部件编号的对应：每排中间两个是互联柜', () => {
      expect(cabComp('2', 3, 0, 0).comp).toBe('rack_2_3_1'); expect(cabComp('2', 3, 0, 4).comp).toBe('ic_2_3_1'); expect(cabComp('2', 3, 0, 6).comp).toBe('rack_2_3_5');
      expect(cabComp('2', 3, 1, 5).comp).toBe('ic_2_3_4'); expect(cabComp('2', 3, 1, 9).comp).toBe('rack_2_3_16');
    });
  });

  describe('状态跟着仿真走', () => {
    it(`稳态：2 组泵运行 1 组备用，${N_CT - 1} 台冷却塔运行；市电供电；每个超节点的两路 UPS 都在线`, () => {
      const sim = newSim(), s = plantState(sim, '1');
      expect([1, 2, 3].map((i) => s[`ch${i}`].on)).toEqual([true, true, false]); expect(s.ch4).toBeUndefined(); expect(s.tank).toBeUndefined();
      expect(Array.from({ length: N_CT }, (_, i) => s[`ct${i + 1}`].on)).toEqual(Array.from({ length: N_CT }, (_, i) => i < N_CT - 1));
      expect(s.riser.on && s.loop.on && s.sec1.on && s.prim1.on && s.aux.on).toBe(true);
      expect(s.grid.on && s.srcU.on && !s.srcG.on && s.mv.on && !s.gen.on).toBe(true);
      for (const { g } of groups) expect(s[`mvbA${g}`].on && s[`mvbB${g}`].on && s[`mvfA${g}`].on && s[`mvfB${g}`].on && !s[`mvt${g}`].on, `中压组 ${g}`).toBe(true);
      for (const k of ks) expect(s[`txoA${k}`].on && s[`inA${k}`].on && s[`inB${k}`].on && s[`outA${k}`].on && s[`outB${k}`].on && s[`bwA${k}`].on && s[`bwB${k}`].on && !s[`batA${k}`].on && !s[`batB${k}`].on && !s[`lvt${k}`].on, `超节点 ${k}`).toBe(true);
      const r = plantReadings(sim, '1');
      expect(r.tfws).toMatch(/^2[45]\.\d°C$/); expect(r.tair).toBeTruthy(); expect(r[`flow${n}`]).toMatch(/%$/); expect(r[`temp${n}`]).toMatch(/°C$/);
    });
    it('水力模块泵组 HM-1 故障：它那一路断开，备用泵组投入；别的分区不受影响', () => {
      const sim = newSim(); sim.inject('ch_1_1'); sim.advance(600);
      const s = plantState(sim, '1');
      expect(s.ch1.on).toBe(false); expect(s.ch3.on).toBe(true); expect(s.loop.on).toBe(true);
      expect(plantState(sim, '2').ch1.on).toBe(true);
    });
    it('TMU 组的公共部分故障：只有它那个超节点的二次侧断流，4 台 TMU 那几段也都断', () => {
      const sim = newSim(); sim.inject('cdu_1_2'); sim.advance(20);
      const s = plantState(sim, '1');
      expect(s.sec2.on).toBe(false); expect([1, 2, 3, 4].some((j) => s[`tmu2_${j}`].on)).toBe(false);
      for (const k of ks) if (k !== 2) expect(s[`sec${k}`].on, `超节点 ${k}`).toBe(true);
    });
    it('超节点 1-2 的 UPS-A 故障：只有这个超节点的 A 路断开，它的 B 路和别的超节点都还在', () => {
      const sim = newSim(); sim.inject('ups_1_2_A'); sim.advance(30);
      const s = plantState(sim, '1');
      expect(s.outA2.on).toBe(false); expect(s.bwA2.on).toBe(false); expect(s.outB2.on && s.bwB2.on).toBe(true);
      for (const k of ks) if (k !== 2) expect(s[`outA${k}`].on && s[`outB${k}`].on, `超节点 ${k}`).toBe(true);
    });
    it('市电中断：先靠电池柜，冷源由冷源 UPS 带着不停；柴发并上以后这个分区改由柴发供电', () => {
      const sim = newSim(); sim.inject('utility'); sim.advance(5);
      let s = plantState(sim, '1');
      expect(s.grid.on).toBe(false); expect(s.mv.on).toBe(false); expect(s.srcU.on || s.srcG.on).toBe(false);
      for (const k of ks) expect(s[`batA${k}`].on && s[`batB${k}`].on && s[`outA${k}`].on && s[`bwB${k}`].on, `超节点 ${k}`).toBe(true);
      expect(s.aux.on && s.ch1.on && s.ct1.on && s.loop.on).toBe(true);   // 中压没电，冷源还在转
      sim.advance(120); s = plantState(sim, '1');
      expect(s.srcG.on && s.mv.on && s.gen.on && s.genbus.on && s.auxG.on).toBe(true); expect(s.srcU.on || s.auxU.on).toBe(false);
      for (const k of ks) expect(s[`inA${k}`].on && !s[`batA${k}`].on, `超节点 ${k}`).toBe(true);
    });
    it('下一代的仿真：这两张图不画下一代，但取状态、取读数不报错，图上每个分组都有值', () => {
      const sim: any = new (Sim as any)(1, { gen: 'gen2' });
      const s = plantState(sim, '1');
      expect(s.outA1.on && s[`outB${n}`].on && s.aux.on).toBe(true); expect(plantReadings(sim, '1').tfws).toBeTruthy();
      for (const d of [coolingDiagram('1', n), powerDiagram('1', n)]) { for (const e of d.edges) expect(s[e.k], e.k).toBeTruthy(); for (const x of d.nodes) if (x.k) expect(s[x.k], x.k).toBeTruthy(); }
    });
  });
}
