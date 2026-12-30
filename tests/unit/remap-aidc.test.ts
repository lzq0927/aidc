import { describe, expect, it } from 'vitest';
import { analyze, syncTopology, topologyScenario, verify } from '../../src/remap/index';
import { aidcScenario, FACILITY, FACILITY_GROUPS, eqHours, layerOfGroup } from '../../src/remap/aidc-scenario';

describe('整座 AIDC 的可用度模型', () => {
  const model = aidcScenario(), a = analyze(model);
  it('规模对齐园区模型：384 个超节点、393,216 张卡', () => {
    expect(model.scenario.cards).toBe(393216);
    expect(model.topology?.supernodes).toBe(384);
  });
  it('设施分四层，每种设备一个模块一个故障模式，原来笼统的供电模块已经拿掉', () => {
    for (const g of FACILITY_GROUPS) expect(model.groups.some((x) => x.id === g.id)).toBe(true);
    for (const f of FACILITY) { expect(model.modules.find((m) => m.id === f.id)?.scaling).toBe('fixed'); expect(model.modes.some((m) => m.moduleId === f.id)).toBe(true); }
    expect(model.modules.some((m) => m.id === 'power' || m.id === 'site-power')).toBe(false);
    expect(layerOfGroup('fac-grid')).toBe(1); expect(layerOfGroup('compute')).toBe(5);
  });
  it('一次接不住的设施故障的折算：任务级恢复 10 分钟 + 受影响部分的产能', () => {
    const gen = FACILITY.find((f) => f.id === 'gen-set')!, cab = FACILITY.find((f) => f.id === 'cool-loop')!;
    expect(eqHours(gen)).toBeCloseTo(1 / 6 + 4, 6);                 // 全园区受影响
    expect(eqHours(cab)).toBeCloseTo(1 / 6 + (4 * 64) / 393216, 9);   // 只影响一台柜
  });
  it('各层的损失加起来等于系统的故障损失；损失主要在计算侧', () => {
    const sum = a.design.groups.reduce((s, g) => s + g.lossHoursPerWeek, 0);
    expect(sum).toBeCloseTo(a.design.system.failureLossHoursPerWeek, 6);
    const fac = a.design.groups.filter((g) => layerOfGroup(g.id) < 5).reduce((s, g) => s + g.lossHoursPerWeek, 0);
    expect(fac / sum).toBeLessThan(0.05);
  });
  it('设施侧加进来以后，整体不会比只算计算侧更好', () => {
    const it = structuredClone(topologyScenario('atlas950', 50)); it.topology!.supernodes = 384; syncTopology(it); const b = analyze(it);
    expect(a.design.system.availability).toBeLessThan(b.design.system.availability + 0.005);
    expect(a.design.system.availability).toBeGreaterThan(a.baseline.system.availability);
  });
  it('仿真验证跑得通，均值和解析值对得上', () => {
    const v = verify(model, { trials: 400, seed: 11 });
    expect(Math.abs(v.design.mean - v.analytic.design)).toBeLessThan(0.01);
  });
});

import { facilityLoss, facilityOf, facilityMeasures, GEN2_RISKS } from '../../src/remap/aidc-scenario';
describe('两代设施的可用度模型', () => {
  it('下一代能建模、能分析，规模和计算侧不变', () => {
    const m = aidcScenario('gen2'), a = analyze(m), same = aidcScenario('gen2', 'atlas950');
    expect(m.topology?.supernodes).toBe(384); expect(m.scenario.cards).toBe(384 * 1152);   // 下一代默认用 72 卡 pod · 1152 卡超节点占位
    expect(aidcScenario('gen2', 'atlas950').scenario.cards).toBe(393216);
    for (const f of facilityOf('gen2')) expect(m.modes.some((x) => x.moduleId === f.id)).toBe(true);
    expect(m.modules.some((x) => x.id === 'pod-ups' || x.id === 'cool-cdu')).toBe(false);   // 没有 UPS 和 CDU
    expect(a.design.system.availability).toBeGreaterThan(a.baseline.system.availability);
    const it1 = aidcScenario('gen1').modules.filter((x) => !facilityOf('gen1').some((f) => f.id === x.id)).map((x) => x.id);
    expect(same.modules.filter((x) => !facilityOf('gen2').some((f) => f.id === x.id)).map((x) => x.id)).toEqual(it1);   // 组网相同时计算侧相同
  });
  it('只算设施侧的结果和整座模型里设施各层的损失对得上', () => {
    for (const g of ['gen1', 'gen2'] as const) {
      const a = analyze(aidcScenario(g)), fac = a.design.groups.filter((x) => layerOfGroup(x.id) < 5).reduce((s, x) => s + x.lossHoursPerWeek, 0);
      // 整座模型里设施故障只在任务运行时才算损失，所以要除以系统可用度
      expect(fac / a.design.system.availability * (8760 / 168)).toBeCloseTo(facilityLoss(g).hoursPerYear, 0);
    }
  });
  it('按假设兑现时下一代设施损失更小；新设备打折以后反过来', () => {
    const g1 = facilityLoss('gen1').hoursPerYear, g2 = facilityLoss('gen2').hoursPerYear, g2p = facilityLoss('gen2', { pessimistic: true }).hoursPerYear;
    expect(g2).toBeLessThan(g1); expect(g2p).toBeGreaterThan(g1);
    expect(facilityLoss('gen1', { pessimistic: true }).hoursPerYear).toBeCloseTo(g1, 9);   // 当前一代没有新形态设备
  });
  it('风险清单里引用的设施项和措施引用的设施项都存在', () => {
    const ids = new Set(facilityOf('gen2').map((f) => f.id));
    for (const r of GEN2_RISKS) for (const id of r.modeled) expect(ids.has(id), `${r.id} → ${id}`).toBe(true);
    for (const g of ['gen1', 'gen2'] as const) { const s = new Set(facilityOf(g).map((f) => f.id)); for (const m of facilityMeasures(g)) for (const id of m.ids) expect(s.has(id), `${m.id} → ${id}`).toBe(true); }
  });
});
