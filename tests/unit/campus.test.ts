// 园区规模（POD 布局，默认，见 tests/setup-layout.ts）：各层级的数量和卡数自洽；达到 50 万卡、GW 级；220kV 主变在 N-1 下够用；和事件仿真里的取值一致。
// 图纸布局（wuhu）的那一遍在 wuhu-campus.test.ts；这里另外查 campusOf() 两种布局都给得出、互不影响。
import { describe, expect, it } from 'vitest';
import { CAMPUS, DRAWING, HV_SITES, PUMP_SET_KW, campusOf, capacity, groupOrigin, levels, DC_SITES, GEN_SITES } from '../../src/model/campus.ts';
import { DRAWING as DRAWING_REMAP } from '../../src/remap/aidc-scenario';
import { LAYOUT, BUILDINGS, PODS, SN_PER_POD, RACKS_PER_SN, ICS_PER_SN, NPU_PER_RACK, N_GEN, N_CH, N_HM, UPS_CAP, UPS_PER_SIDE } from '../../src/sim/sim.js';

describe('园区规模', () => {
  const L = levels(), by = Object.fromEntries(L.map((l) => [l.id, l]));
  it('12 栋机房楼、GW 级', () => {
    expect(by.building.count).toBe(12);   // 用户给定：园区 12 个 DC，一个 DC 是一栋机房楼
    expect(by.campus.cards).toBe(589824); expect(by.campus.cards).toBeGreaterThan(500000);   // 用户要求 50 万卡以上：每栋 12 个 POD
    expect(by.campus.itMw).toBeGreaterThan(1250); expect(by.campus.itMw).toBeLessThan(1400);
    expect(by.building.cards).toBe(49152); expect(by.pod.cards).toBe(4096); expect(by.sn.cards).toBe(1024);
  });
  it('每一级的卡数 = 下一级的卡数 × 个数', () => {
    for (let i = 0; i + 1 < L.length; i++) expect(L[i].cards).toBe(L[i + 1].cards * L[i + 1].per);
    expect(by.pod.count).toBe(144); expect(by.building.count).toBe(12); expect(by.sn.count).toBe(576); expect(by.cab.count).toBe(9216);
  });
  it('逐柜仿真的那个组团和事件仿真里的取值一致', () => {
    expect(BUILDINGS.length).toBe(CAMPUS.buildingsPerGroup * CAMPUS.simulatedGroups); expect(PODS.length).toBe(CAMPUS.simulatedPods); expect(BUILDINGS[0].pods.length).toBe(CAMPUS.podsPerBuilding);
    expect(SN_PER_POD).toBe(CAMPUS.snPerPod); expect(RACKS_PER_SN).toBe(CAMPUS.cabsPerSn); expect(ICS_PER_SN).toBe(CAMPUS.icabsPerSn);
    expect(NPU_PER_RACK).toBe(CAMPUS.nodesPerCab * CAMPUS.npusPerNode); expect(N_GEN).toBe(4);   // 仿真的 16 个 POD 对应 4 组柴发，园区每个组团（24 个 POD）是 6 组
    expect(N_CH).toBe(CAMPUS.pod.towers); expect(N_CH).toBe(CAMPUS.pod.chillers); expect(N_HM).toBe(CAMPUS.pod.pumpSets);
    expect(UPS_CAP).toBe(CAMPUS.pod.upsKw); expect(UPS_PER_SIDE).toBe(CAMPUS.pod.upsPerSide);
  });
  it('容量核算：三座 220kV 站每站坏一台主变仍够用；超节点峰值不超过单侧 UPS（剩一侧时不用功率封顶）；3 台冷却塔、2 组泵带得动一个 POD', () => {
    const c = capacity();
    expect(c.hvMva).toBe(2400); expect(c.hvOk).toBe(true);
    expect(c.snPeakKw).toBe(2320); expect(CAMPUS.pod.upsKw).toBe(3000); expect(c.upsSingleOk).toBe(true);
    expect(c.podTowerKw).toBe(3 * 3300); expect(c.podPumpKw).toBe(2 * PUMP_SET_KW); expect(c.podCoolKw).toBe(Math.min(9900, 10000));
    expect(c.podCoolKw).toBeGreaterThan(c.podIt * 1000);
  });
  it('总图：12 栋方形机房楼排 3 排 × 4 栋，南北两端各 4 栋长方形柴发楼，一共 20 栋；互不重叠，变电站在外面', () => {
    expect(DC_SITES.length).toBe(12); expect(GEN_SITES.length).toBe(8); expect(DC_SITES.length + GEN_SITES.length).toBe(20);
    expect(new Set(DC_SITES.map((d) => d.z)).size).toBe(3); expect(new Set(DC_SITES.map((d) => d.x)).size).toBe(4);
    expect(GEN_SITES.filter((g) => g.south).length).toBe(4); expect(CAMPUS.genBldW).toBeGreaterThan(CAMPUS.genBldD);
    expect(CAMPUS.genBuildings * CAMPUS.genSetsPerBuilding).toBeGreaterThanOrEqual(CAMPUS.groups * CAMPUS.gens.sets);
    const zs = DC_SITES.map((d) => d.z), h = CAMPUS.dcSize / 2;
    for (const g of GEN_SITES) expect(g.south ? g.z - CAMPUS.genBldD / 2 > Math.max(...zs) + h : g.z + CAMPUS.genBldD / 2 < Math.min(...zs) - h).toBe(true);
    for (let a = 0; a < 12; a++) for (let b = a + 1; b < 12; b++) expect(Math.abs(DC_SITES[a].x - DC_SITES[b].x) >= CAMPUS.dcSize + 10 || Math.abs(DC_SITES[a].z - DC_SITES[b].z) >= CAMPUS.dcSize + 10).toBe(true);
    const o = Array.from({ length: CAMPUS.groups }, (_, g) => groupOrigin(g));
    for (let a = 0; a < o.length; a++) for (let b = a + 1; b < o.length; b++) expect(Math.abs(o[a].x - o[b].x) >= CAMPUS.padW || Math.abs(o[a].z - o[b].z) >= CAMPUS.padD).toBe(true);
    for (const s of HV_SITES) for (const d of [...DC_SITES, ...GEN_SITES]) expect(Math.abs(s.x - d.x) > h + 75 || Math.abs(s.z - d.z) > h + 65).toBe(true);
  });
  it('当前布局是 POD；叫法是“POD”', () => {
    expect(LAYOUT).toBe('pod'); expect(CAMPUS.layout).toBe('pod'); expect(CAMPUS.zoneWord).toBe('POD'); expect(by.pod.name).toBe('POD');
    expect(BUILDINGS.length).toBe(CAMPUS.simulatedBuildings); expect(CAMPUS.mvGroups).toEqual([4]);
  });
});

describe('两种布局的园区模型（campusOf）', () => {
  const W = campusOf('wuhu'), P = campusOf('pod');
  it('公共部分相同：12 栋楼、机柜规格、220kV 站；布局部分不同', () => {
    for (const k of ['groups', 'buildingsPerGroup', 'cabsPerSn', 'icabsPerSn', 'nodesPerCab', 'npusPerNode', 'cabPeakKw', 'pue', 'dcSize'] as const) expect(W[k]).toBe(P[k]);
    expect(W.hv).toEqual(P.hv); expect(CAMPUS).toEqual(P);
    expect([W.podsPerBuilding, W.snPerPod, W.zoneWord]).toEqual([4, 13, '象限']); expect([P.podsPerBuilding, P.snPerPod, P.zoneWord]).toEqual([12, 4, 'POD']);
  });
  it('wuhu：每栋 4 象限 × 13 超节点 = 52，全园区 624 个超节点、约 63.9 万卡；pod：576 个超节点、约 58.9 万卡', () => {
    const lw = Object.fromEntries(levels(W).map((l) => [l.id, l])), lp = Object.fromEntries(levels(P).map((l) => [l.id, l]));
    expect(lw.sn.count).toBe(624); expect(lw.campus.cards).toBe(638976); expect(lw.building.cards).toBe(52 * 1024); expect(lw.pod.count).toBe(48); expect(lw.pod.cards).toBe(13312); expect(lw.pod.name).toBe('象限');
    expect(lp.sn.count).toBe(576); expect(lp.campus.cards).toBe(589824);
    for (const L of [levels(W), levels(P)]) for (let i = 0; i + 1 < L.length; i++) expect(L[i].cards).toBe(L[i + 1].cards * L[i + 1].per);
    expect(lw.building.what).toMatch(/象限/); expect(lw.pod.what).toMatch(/象限/); expect(lp.building.what).toMatch(/POD/); expect(lw.building.what).not.toMatch(/POD/);
  });
  it('wuhu 的容量核算：220kV 每站坏一台仍够；12 台冷却塔、2 组泵带得动一个象限的峰值；单侧 UPS 带得动一个超节点', () => {
    const c = capacity(W);
    expect(c.hvOk).toBe(true); expect(c.upsSingleOk).toBe(true); expect(c.podIt).toBeCloseTo(13 * 2.32, 6);
    expect(c.podTowerKw).toBe(12 * 2600); expect(c.podPumpKw).toBe(2 * 16250); expect(c.podCoolKw).toBeGreaterThan(c.podIt * 1000);
    expect(c.itMw).toBeGreaterThan(capacity(P).itMw);
  });
  it('图纸上数出来的数只有一个来源（model/campus.ts），图纸布局的分区数量就是从它算的', () => {
    expect(DRAWING_REMAP).toBe(DRAWING);
    expect(W.podsPerBuilding).toBe(DRAWING.quadrants); expect(W.podsPerBuilding * W.snPerPod).toBe(DRAWING.unitsPerBuilding);
    expect(W.pod.towers * W.podsPerBuilding).toBe(DRAWING.towers); expect(W.pod.pumpSets * W.podsPerBuilding).toBe(DRAWING.hydroModules);
    expect(W.mvGroups.length * W.podsPerBuilding).toBe(DRAWING.mvPairs); expect(W.mvGroups.reduce((a, b) => a + b, 0)).toBe(W.snPerPod);
    expect(W.pod.upsPerSide).toBe(DRAWING.upsPerSide); expect(W.pod.tmuPerSn).toBe(DRAWING.tmuPerUnit);
  });
});
