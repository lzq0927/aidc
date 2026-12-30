// 园区规模：各层级的数量和卡数自洽；达到 50 万卡、GW 级；220kV 主变在 N-1 下够用；和事件仿真里的取值一致。
import { describe, expect, it } from 'vitest';
import { CAMPUS, HV_SITES, capacity, groupOrigin, levels } from '../../src/model/campus.ts';
import { BUILDINGS, PODS, SN_PER_POD, RACKS_PER_SN, ICS_PER_SN, NPU_PER_RACK, N_GEN, N_CH, UPS_CAP } from '../../src/sim/sim.js';

describe('园区规模', () => {
  const L = levels(), by = Object.fromEntries(L.map((l) => [l.id, l]));
  it('12 栋机房楼、GW 级', () => {
    expect(by.building.count).toBe(12);   // 用户给定：园区 12 个 DC，一个 DC 是一栋机房楼
    expect(by.campus.cards).toBe(393216);   // 每栋 8 个 POD 时约 39 万卡，不到 50 万（每栋加到 11 个 POD 才够，待用户定）
    expect(by.campus.itMw).toBeGreaterThan(850); expect(by.campus.itMw).toBeLessThan(950);
    expect(by.building.cards).toBe(32768); expect(by.pod.cards).toBe(4096); expect(by.sn.cards).toBe(1024);
  });
  it('每一级的卡数 = 下一级的卡数 × 个数', () => {
    for (let i = 0; i + 1 < L.length; i++) expect(L[i].cards).toBe(L[i + 1].cards * L[i + 1].per);
    expect(by.pod.count).toBe(96); expect(by.building.count).toBe(12); expect(by.sn.count).toBe(384); expect(by.cab.count).toBe(6144);
  });
  it('逐柜仿真的那个组团和事件仿真里的取值一致', () => {
    expect(BUILDINGS.length).toBe(CAMPUS.buildingsPerGroup * CAMPUS.simulatedGroups); expect(PODS.length).toBe(CAMPUS.buildingsPerGroup * CAMPUS.podsPerBuilding);
    expect(SN_PER_POD).toBe(CAMPUS.snPerPod); expect(RACKS_PER_SN).toBe(CAMPUS.cabsPerSn); expect(ICS_PER_SN).toBe(CAMPUS.icabsPerSn);
    expect(NPU_PER_RACK).toBe(CAMPUS.nodesPerCab * CAMPUS.npusPerNode); expect(N_GEN).toBe(CAMPUS.gens.sets); expect(N_CH).toBe(CAMPUS.pod.chillers); expect(UPS_CAP).toBe(CAMPUS.pod.upsKw);
  });
  it('容量核算：三座 220kV 站每站坏一台主变仍够用；POD 峰值超过单路 UPS（所以单路供电时要功率封顶）；冷机 3 台带得动', () => {
    const c = capacity();
    expect(c.hvMva).toBe(2400); expect(c.hvOk).toBe(true);
    expect(c.upsSingleOk).toBe(false);
    expect(c.podCoolKw).toBeGreaterThan(c.podIt * 1000);
  });
  it('组团不重叠，变电站在组团范围之外', () => {
    const o = Array.from({ length: CAMPUS.groups }, (_, g) => groupOrigin(g));
    for (let a = 0; a < o.length; a++) for (let b = a + 1; b < o.length; b++) expect(Math.abs(o[a].x - o[b].x) >= CAMPUS.padW + 40 || Math.abs(o[a].z - o[b].z) >= CAMPUS.padD + 40).toBe(true);
    for (const s of HV_SITES) for (const g of o) expect(Math.abs(s.x - g.x) > CAMPUS.padW / 2 + 75 || Math.abs(s.z - g.z) > CAMPUS.padD / 2 + 65).toBe(true);
  });
});
