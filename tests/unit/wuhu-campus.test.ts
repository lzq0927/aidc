// 图纸布局（wuhu）下的园区规模：CAMPUS、levels()、capacity() 跟着布局走，和事件仿真里的取值一致；可靠性模型（aidc-scenario）的规模也跟着走。
// 布局在模块加载时定，所以要在所有 import 之前改（参照 tests/regression/wuhu-layout.test.ts）。
import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { (globalThis as any).__AIDC_LAYOUT__ = 'wuhu'; });
import { CAMPUS, DRAWING, PUMP_SET_KW, campusOf, capacity, levels } from '../../src/model/campus.ts';
import { LAYOUT, BUILDINGS, PODS, SN_PER_POD, RACKS_PER_SN, ICS_PER_SN, NPU_PER_RACK, N_GEN, N_CT, N_HM, UPS_CAP, UPS_PER_SIDE, STANDBY } from '../../src/sim/sim.js';
import { aidcScenario, facilityOf } from '../../src/remap/aidc-scenario';

describe('图纸布局的园区规模', () => {
  const L = levels(), by = Object.fromEntries(L.map((l) => [l.id, l]));
  it('当前布局是 wuhu；叫法是“象限”', () => {
    expect(LAYOUT).toBe('wuhu'); expect(CAMPUS).toEqual(campusOf('wuhu')); expect(CAMPUS.zoneWord).toBe('象限'); expect(by.pod.name).toBe('象限');
  });
  it('12 栋楼 × 4 象限 × 13 超节点 = 624 个超节点、638,976 张卡（约 63.9 万）', () => {
    expect(by.building.count).toBe(12); expect(by.pod.count).toBe(48); expect(by.sn.count).toBe(624); expect(by.cab.count).toBe(624 * 16);
    expect(by.campus.cards).toBe(638976); expect(by.building.cards).toBe(53248); expect(by.pod.cards).toBe(13312); expect(by.sn.cards).toBe(1024);
    for (let i = 0; i + 1 < L.length; i++) expect(L[i].cards).toBe(L[i + 1].cards * L[i + 1].per);
    expect(by.campus.itMw).toBeGreaterThan(1400); expect(by.campus.itMw).toBeLessThan(1500);
  });
  it('逐柜仿真的范围和事件仿真里的取值一致：1 号楼整栋，4 个象限', () => {
    expect(BUILDINGS.length).toBe(CAMPUS.simulatedBuildings); expect(PODS.length).toBe(CAMPUS.simulatedPods); expect(BUILDINGS[0].pods.length).toBe(CAMPUS.podsPerBuilding);
    expect(SN_PER_POD).toBe(CAMPUS.snPerPod); expect(RACKS_PER_SN).toBe(CAMPUS.cabsPerSn); expect(ICS_PER_SN).toBe(CAMPUS.icabsPerSn); expect(NPU_PER_RACK).toBe(CAMPUS.nodesPerCab * CAMPUS.npusPerNode);
    expect(N_CT).toBe(CAMPUS.pod.towers); expect(N_HM).toBe(CAMPUS.pod.pumpSets); expect(N_GEN).toBe(CAMPUS.simGens.sets);
    expect(UPS_CAP).toBe(CAMPUS.pod.upsKw); expect(UPS_PER_SIDE).toBe(CAMPUS.pod.upsPerSide);
    expect(STANDBY.size).toBe(CAMPUS.standbyPerPod * PODS.length);
  });
  it('容量核算：220kV 每站坏一台主变仍够用；12 台冷却塔、2 组泵带得动一个象限', () => {
    const c = capacity();
    expect(c.hvOk).toBe(true); expect(c.snPeakKw).toBe(2320); expect(c.upsSingleOk).toBe(true);
    expect(c.podTowerKw).toBe(12 * 2600); expect(c.podPumpKw).toBe(2 * PUMP_SET_KW); expect(PUMP_SET_KW).toBe(16250);
    expect(c.podCoolKw).toBeGreaterThan(c.podIt * 1000);
  });
});

describe('图纸布局下的可靠性模型规模', () => {
  it('超节点数按 52 × 12 = 624，卡数 638,976；设施台数跟着走', () => {
    const m = aidcScenario('gen1');
    expect(m.topology?.supernodes).toBe(624); expect(m.scenario.cards).toBe(638976); expect(m.name).toMatch(/624 个超节点/); expect(m.name).toMatch(/象限/);
    const f = (id: string) => facilityOf('gen1').find((x) => x.id === id)!;
    expect(f('pod-tx').units).toBe(624 * 2); expect(f('pod-ups').units).toBe(624 * 10); expect(f('cool-cdu').units).toBe(624 * DRAWING.tmuPerUnit);
    expect(f('cool-tower').units).toBe(12 * DRAWING.towers); expect(f('cool-tower').blastCards).toBe(13312);   // 一个象限正好是 13 个超节点
    expect(aidcScenario('gen2', 'atlas950').scenario.cards).toBe(638976);
  });
});
