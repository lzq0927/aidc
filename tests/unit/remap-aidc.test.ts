import { describe, expect, it } from 'vitest';
import { analyze, topologyScenario, verify } from '../../src/remap/index';
import { aidcScenario, FACILITY, FACILITY_GROUPS, eqHours, layerOfGroup } from '../../src/remap/aidc-scenario';

describe('整座 AIDC 的可用度模型', () => {
  const model = aidcScenario(), a = analyze(model);
  it('规模对齐园区模型：512 个超节点、524,288 张卡', () => {
    expect(model.scenario.cards).toBe(524288);
    expect(model.topology?.supernodes).toBe(512);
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
    expect(eqHours(cab)).toBeCloseTo(1 / 6 + (4 * 64) / 524288, 9);   // 只影响一台柜
  });
  it('各层的损失加起来等于系统的故障损失；损失主要在计算侧', () => {
    const sum = a.design.groups.reduce((s, g) => s + g.lossHoursPerWeek, 0);
    expect(sum).toBeCloseTo(a.design.system.failureLossHoursPerWeek, 6);
    const fac = a.design.groups.filter((g) => layerOfGroup(g.id) < 5).reduce((s, g) => s + g.lossHoursPerWeek, 0);
    expect(fac / sum).toBeLessThan(0.05);
  });
  it('设施侧加进来以后，整体不会比只算计算侧更好', () => {
    const it = topologyScenario('atlas950', 50), b = analyze(it);
    expect(a.design.system.availability).toBeLessThan(b.design.system.availability + 0.005);
    expect(a.design.system.availability).toBeGreaterThan(a.baseline.system.availability);
  });
  it('仿真验证跑得通，均值和解析值对得上', () => {
    const v = verify(model, { trials: 400, seed: 11 });
    expect(Math.abs(v.design.mean - v.analytic.design)).toBeLessThan(0.01);
  });
});
