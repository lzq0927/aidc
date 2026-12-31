// 园区规模：各层级的数量和卡数自洽；达到 50 万卡、GW 级；220kV 主变在 N-1 下够用；和事件仿真里的取值一致。
import { describe, expect, it } from 'vitest';
import { CAMPUS, HV_SITES, PUMP_SET_KW, capacity, groupOrigin, levels, DC_SITES, GEN_SITES } from '../../src/model/campus.ts';
import { BUILDINGS, PODS, SN_PER_POD, RACKS_PER_SN, ICS_PER_SN, NPU_PER_RACK, N_GEN, N_CH, N_HM, UPS_CAP, UPS_PER_SIDE } from '../../src/sim/sim.js';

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
});
