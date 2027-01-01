import { describe, expect, it } from 'vitest';
import { analyze, syncTopology, topologyScenario, verify } from '../../src/remap/index';
import { aidcScenario, FACILITY, FACILITY_GROUPS, eqHours, layerOfGroup } from '../../src/remap/aidc-scenario';

describe('整座 AIDC 的可用度模型', () => {
  const model = aidcScenario(), a = analyze(model);
  it('规模对齐园区模型：576 个超节点、589,824 张卡', () => {
    expect(model.scenario.cards).toBe(589824);
    expect(model.topology?.supernodes).toBe(576);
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
    expect(eqHours(cab)).toBeCloseTo(1 / 6 + (4 * 64) / 589824, 9);   // 只影响一台柜
  });
  it('各层的损失加起来等于系统的故障损失；损失主要在计算侧', () => {
    const sum = a.design.groups.reduce((s, g) => s + g.lossHoursPerWeek, 0);
    expect(sum).toBeCloseTo(a.design.system.failureLossHoursPerWeek, 6);
    const fac = a.design.groups.filter((g) => layerOfGroup(g.id) < 5).reduce((s, g) => s + g.lossHoursPerWeek, 0);
    expect(fac / sum).toBeLessThan(0.05);
  });
  it('设施侧加进来以后，整体不会比只算计算侧更好', () => {
    const it = structuredClone(topologyScenario('atlas950', 50)); it.topology!.supernodes = 576; syncTopology(it); const b = analyze(it);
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
    expect(m.topology?.supernodes).toBe(576); expect(m.scenario.cards).toBe(576 * 1152);   // 下一代默认用 72 卡 pod · 1152 卡超节点占位
    expect(aidcScenario('gen2', 'atlas950').scenario.cards).toBe(589824);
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

import { DRAWING } from '../../src/remap/aidc-scenario';
describe('设施结构按华为公开图纸', () => {
  const f = (id: string, g: 'gen1' | 'gen2' = 'gen1') => facilityOf(g).find((x) => x.id === id)!;
  it('供电单元：2 台变压器、每侧 5 台 UPS 各带一个电池柜，波及一个超节点', () => {
    expect(f('pod-tx').units).toBe(576 * 2); expect(f('pod-ups').units).toBe(576 * 10); expect(f('pod-bat').units).toBe(576 * 10);
    for (const id of ['pod-tx', 'pod-ups', 'pod-bat', 'lv-tie']) expect(f(id).blastCards).toBe(1024);
  });
  it('中压和柴发按组：每栋 12 对中压母线各配一组柴发，A、B 的耦合点（母联、并机母线）没有冗余', () => {
    expect(f('mv-bus').units).toBe(12 * DRAWING.mvPairs * 2); expect(f('gen-bus').units).toBe(12 * DRAWING.mvPairs);
    for (const id of ['mv-tie', 'lv-tie', 'gen-bus']) expect(f(id).absorbed).toBe(0);
    expect(f('gen-bus').blastCards).toBeCloseTo(49152 / 12, 6);
  });
  it('冷却按象限：没有冷机和蓄冷罐，冷却塔每栋 52 台，TMU 每个超节点 4 台', () => {
    expect(facilityOf('gen1').some((x) => x.id === 'cool-chiller')).toBe(false);
    expect(f('cool-tower').units).toBe(12 * 52); expect(f('cool-tower').blastCards).toBe(49152 / 4); expect(f('cool-cdu').units).toBe(576 * 4);
    expect(facilityMeasures('gen1').some((m) => /蓄冷/.test(m.name))).toBe(false);
  });
  it('每一项都标了依据；下一代沿用图纸的外电和分区，但设备项都算假设', () => {
    for (const g of ['gen1', 'gen2'] as const) for (const x of facilityOf(g)) expect(['drawing', 'assumed']).toContain(x.basis);
    expect(f('mv-bus', 'gen2')).toBe(f('mv-bus')); expect(f('pod-sst', 'gen2').basis).toBe('assumed'); expect(f('pod-sst', 'gen2').blastCards).toBe(1024);
  });
});

import { FIELD, INCIDENTS, LOGISTICS_HOURS, atLeastFail, failOnDemandOf, rateOf, recoveryOf, repairHoursOf, standbyUnavailability } from '../../src/data/field-data.ts';
import { GEN_SETS, GEN_SETS_NEED, UTILITY_LOSS_YEARS, genGroupFail, genSetFail, provenanceOf } from '../../src/remap/aidc-scenario';
import * as SIM from '../../src/sim/sim.js';
describe('设施侧的取值只有一个来源：设施可靠性数据表', () => {
  const all = [...facilityOf('gen1'), ...facilityOf('gen2')];
  const f = (id: string, g: 'gen1' | 'gen2' = 'gen1') => facilityOf(g).find((x) => x.id === id)!;
  it('每一项都标了来历；指向数据表的项，多久一遇 = 1 / 故障率，修复 = 修理时间 + 到场和备件等待', () => {
    const LV = ['original', 'secondary', 'derived', 'assumed', 'user'];
    for (const x of all) {
      expect(LV, x.id).toContain(x.level); expect(LV).toContain(x.absorbLevel); expect(LV).toContain(x.repairLevel);
      expect(x.rateNote.length, x.id).toBeGreaterThan(6); expect(x.absorbNote.length, x.id).toBeGreaterThan(6); expect(provenanceOf(x)).toContain('故障率〔');
      if (!x.field) { expect(x.level, x.id).toBe('assumed'); expect(x.repairLevel).toBe('assumed'); continue; }
      expect(FIELD[x.field], `${x.id} → ${x.field}`).toBeTruthy();
      if (x.id === 'gen-bus') continue;                                   // 备用件：另有一套算法，下面单独测
      if (x.id !== 'cool-riser') expect(x.mtbfYears, x.id).toBeCloseTo(1 / rateOf(x.field), 9);
      expect(x.repairHours, x.id).toBe(repairHoursOf(x.field));
      if (FIELD[x.field].level === 'assumed') expect(x.level).toBe('assumed');
    }
    expect(f('cool-riser').mtbfYears).toBeCloseTo(1 / (rateOf('pipe') * 4), 9); expect(f('cool-riser').level).toBe('derived');   // 每 100 英尺 × 假设的 400 英尺
    expect(f('pod-ups').repairHours).toBe(FIELD.ups.mttrHours! + LOGISTICS_HOURS);
    expect(f('hv-station').repairHours).toBe(FIELD['hv-station'].mttrHours);   // 假设值不再加等待
  });
  it('靠一次按需动作接住的：接住比例 = 1 − 数据表的按需失败概率', () => {
    for (const x of all) if (x.absorbField && x.id !== 'gen-group') { expect(x.absorbed, x.id).toBeCloseTo(1 - failOnDemandOf(x.absorbField), 12); expect(x.absorbLevel).toBe('derived'); }
    expect(f('mv-feed').absorbField).toBe('mvt'); expect(f('mv-bus').absorbField).toBe('lvt'); expect(f('pod-tx').absorbField).toBe('lvt');
    expect(f('cool-tower').absorbField).toBe('tower'); expect(f('cool-pump').absorbField).toBe('pump'); expect(f('cool-trim', 'gen2').absorbField).toBe('chiller'); expect(f('cool-dry', 'gen2').absorbField).toBe('dry');
    expect(f('mv-feed').absorbed).toBeCloseTo(1 - 0.00397, 6);
  });
  it('柴发组：二项分布，9 台里 2 台以上接不上才带不动；共因单列，仍是假设', () => {
    expect(GEN_SETS).toBe(SIM.GEN_SETS); expect(GEN_SETS_NEED).toBe(SIM.GEN_SETS_NEED);   // 和事件仿真一致
    const p = genSetFail(); expect(p).toBeCloseTo(0.00222 + 0.00331, 9);
    const exact = 1 - (1 - p) ** 9 - 9 * p * (1 - p) ** 8;
    expect(genGroupFail()).toBeCloseTo(exact, 12); expect(atLeastFail(9, 2, p)).toBeCloseTo(exact, 12);
    expect(atLeastFail(3, 1, 0.1)).toBeCloseTo(1 - 0.9 ** 3, 12); expect(atLeastFail(2, 2, 0.5)).toBeCloseTo(0.25, 12); expect(atLeastFail(5, 0, 0.3)).toBe(1);
    const g = f('gen-group'); expect(g.absorbed).toBeCloseTo(1 - exact, 12); expect(g.mtbfYears).toBe(UTILITY_LOSS_YEARS); expect(g.absorbLevel).toBe('derived'); expect(g.units).toBe(f('gen-bus').units);
    expect(exact).toBeGreaterThan(0.0005); expect(exact).toBeLessThan(0.002);   // 约千分之一
    expect(f('gen-set').absorbLevel).toBe('assumed'); expect(f('gen-set').level).toBe('assumed'); expect(f('gen-set', 'gen2').id).toBe('gen-set'); expect(f('gen-group', 'gen2')).toBe(g);
  });
  it('柴发并机母线：备用件，一年里“市电失压又正好不可用”的次数 = 市电失压的频率 × 不可用的概率', () => {
    const u = standbyUnavailability('genbus');
    expect(u).toBeCloseTo((rateOf('genbus') * (365 + repairHoursOf('genbus'))) / 8760, 12);
    expect(f('gen-bus').mtbfYears).toBeCloseTo(UTILITY_LOSS_YEARS / u, 6); expect(f('gen-bus').repairHours).toBe(repairHoursOf('hv-station'));   // 没有后备的分区等市电恢复
  });
  it('制冷设备的修复时间和公开事故复盘对照：不低于复盘里设施恢复的下限，也不比最长的一例长出一倍', () => {
    const c = recoveryOf('cooling')!; expect(c.n).toBeGreaterThanOrEqual(4);
    expect(INCIDENTS.filter((i) => i.category === 'cooling').length).toBeGreaterThanOrEqual(c.n);
    for (const g of ['gen1', 'gen2'] as const) for (const x of facilityOf(g)) {
      if (x.group !== 'fac-cooling' || x.id === 'cool-heat') continue;     // 高温不是设备修复
      expect(x.repairHours, `${x.id} ${x.repairHours} 小时，复盘 ${c.min} ~ ${c.max}`).toBeGreaterThanOrEqual(c.min);
      expect(x.repairHours, x.id).toBeLessThan(2 * c.max);
      if (x.field) expect(x.repairHours, x.id).toBeGreaterThan(c.median);   // 有公开数据的：换件比“重启冷源”的中位数慢
    }
  });
  it('“把接住比例抬到某个值”的措施不会把由公开数据推出来的基线压低；整座模型和只算设施侧仍然对得上', () => {
    for (const g of ['gen1', 'gen2'] as const) {
      for (const m of facilityMeasures(g)) if (m.absorbTo != null) { expect(m.ids.length, m.id).toBeGreaterThan(0); for (const id of m.ids) expect(f(id, g).absorbed, `${m.id} → ${id}`).toBeLessThan(m.absorbTo); }
      const base = facilityLoss(g, { on: new Set() }), design = facilityLoss(g);
      for (const r of design.rows) expect(r.perYear, r.id).toBeLessThanOrEqual(base.rows.find((x) => x.id === r.id)!.perYear + 1e-12);
    }
    expect(facilityMeasures('gen1').find((m) => m.id === 'fac-cool-standby')!.ids).toEqual(['cool-module']);   // 冷却塔、水泵的基线已经高于 99.9%
  });
  it('改成数据表以后的结果：当前一代的主要贡献是两项假设（漏液、TMU）；下一代的 TMU 按每个超节点 1 台（和事件仿真一致）以后，排在漏液后面的是 CBU', () => {
    const g1 = facilityLoss('gen1'), g2 = facilityLoss('gen2'), g2p = facilityLoss('gen2', { pessimistic: true });
    const top = (r: typeof g1) => [...r.rows].sort((a, b) => b.hoursPerYear - a.hoursPerYear).slice(0, 2).map((x) => x.id);
    expect(top(g1)).toEqual(['cool-loop', 'cool-cdu']); expect(top(g2)).toEqual(['cool-loop', 'sn-cbu']); expect(top(g2p)[0]).toBe('sn-cbu');
    expect(g1.hoursPerYear).toBeCloseTo(4.70, 1); expect(g2.hoursPerYear).toBeCloseTo(2.64, 1); expect(g2p.hoursPerYear).toBeCloseTo(8.54, 1);
    expect(f('cool-loop').level).toBe('assumed'); expect(f('cool-cdu').absorbLevel).toBe('assumed');
  });
});
