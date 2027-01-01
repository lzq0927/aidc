// 两代架构：下一代的供电链更短更高效、备电从 0 秒到柴发没有断档、和当前一代的取值与事件仿真一致。
import { describe, expect, it } from 'vitest';
import { GEN1, GEN2, GENERATIONS, backupAt, backupGaps, cabsFor, chainEff, pueOf } from '../../src/model/generation.ts';
import { CAMPUS } from '../../src/model/campus.ts';

describe('两代架构', () => {
  it('当前一代和园区模型一致', () => { expect(GEN1.rackKw).toBe(CAMPUS.cabPeakKw); expect(GEN1.power.some((s) => s.id === 'ups')).toBe(true); expect(GEN1.cooling.some((s) => s.id === 'cdu')).toBe(true); });
  it('当前一代按图纸：有冷却塔、水力模块、冷源 UPS，没有冷机和蓄冷罐；图纸上没有的数都标成假设', () => {
    const c = GEN1.cooling.map((s) => s.id);
    expect(c).toEqual(['ct', 'hm', 'cups', 'cdu']); expect(c).not.toContain('ch'); expect(c).not.toContain('tank');
    expect(GEN1.floors.f1).toMatch(/水力模块/); expect(GEN1.floors.f3).toMatch(/每个超节点一套/); expect(GEN1.summary).not.toMatch(/集中式/);
    for (const s of [...GEN1.power, ...GEN1.backup, ...GEN1.cooling]) expect(s.conf).toBe('assumed');
    expect(GEN1.backup[0].note).toMatch(/假设/); expect(GEN1.cooling.filter((s) => /用 1 备|分钟/.test(s.note)).every((s) => /假设/.test(s.note))).toBe(true);
  });
  it('下一代没有 UPS 和 CDU，有侧柜、CBU、TMU、空冷岛', () => {
    const p = GEN2.power.map((s) => s.id), c = GEN2.cooling.map((s) => s.id), b = GEN2.backup.map((s) => s.id);
    expect(p).not.toContain('ups'); expect(c).not.toContain('cdu'); expect(c).not.toContain('ct');
    expect(p).toContain('sidecar'); expect(b).toEqual(expect.arrayContaining(['cbu', 'bbu'])); expect(c).toEqual(expect.arrayContaining(['tmu', 'island']));
  });
  it('供电效率和估算 PUE：下一代更好，数值在合理范围', () => {
    expect(chainEff(GEN1)).toBeCloseTo(0.99 * 0.965 * 0.995 * 0.97, 6);
    expect(chainEff(GEN2)).toBeGreaterThan(chainEff(GEN1)); expect(pueOf(GEN2)).toBeLessThan(pueOf(GEN1));
    for (const g of GENERATIONS) { expect(pueOf(g)).toBeGreaterThan(1.05); expect(pueOf(g)).toBeLessThan(1.3); for (const s of g.power) { expect(s.eff).toBeGreaterThan(0.9); expect(s.eff).toBeLessThanOrEqual(1); } }
  });
  it('备电没有断档；失压瞬间下一代由 CBU 顶，30 秒后柴发接上', () => {
    for (const g of GENERATIONS) expect(backupGaps(g)).toEqual([]);
    expect(backupAt(GEN1, 0)).toEqual(['bat']); expect(backupAt(GEN2, 0)).toEqual(['cbu']);
    expect(backupAt(GEN2, 5)).toEqual(['cbu', 'bbu', 'bess']); expect(backupAt(GEN2, 60)).toEqual(['bbu', 'bess', 'gen']);
  });
  it('同一个超节点在下一代的机柜功率下柜数更少', () => { const sn = 16 * 140; expect(cabsFor(GEN1, sn)).toBe(16); expect(cabsFor(GEN2, sn)).toBe(4); });
});

import { backupRelay, heatDay } from '../../src/model/generation';
describe('两代：备电接力和高温天', () => {
  it('柴发一次起机成功，两代都撑得到', () => { for (const g of [GEN1, GEN2]) expect(backupRelay(g).ok).toBe(true); });
  it('没有园区储能时，下一代能容忍的柴发起机失败次数比当前一代少', () => {
    const a = backupRelay(GEN1, { startFails: 6 }), b = backupRelay(GEN2, { startFails: 6, bess: false });
    expect(a.hold).toBe(600); expect(b.hold).toBe(180); expect(a.maxFails).toBe(19); expect(b.maxFails).toBe(5);   // 当前一代电池 10 分钟，和事件仿真的 BAT_AUTONOMY 一致
    expect(a.ok).toBe(true); expect(b.ok).toBe(false);
    expect(backupRelay(GEN2, { startFails: 6 }).ok).toBe(true);   // 储能在，就撑得住
  });
  it('电池衰减到七成，下一代的余量按比例缩短', () => expect(backupRelay(GEN2, { bess: false, health: 0.7 }).hold).toBeCloseTo(0.01 + 179.99 * 0.7, 6));
  it('高温天：32℃ 以下不用补冷；有喷淋时 36℃ 还不用补冷，44℃ 才要降载；喷淋或补冷冷机不在时更早降', () => {
    expect(heatDay(GEN2, 30).need).toBe(0);
    // 设计点 32℃；超过后喷淋把进风降 5℃：36℃ 不用补冷，40℃ 补 30%，44℃ 补 70%（冷机只带 40%，降 30%）
    expect(heatDay(GEN2, 32).need).toBe(0); expect(heatDay(GEN2, 36).need).toBeCloseTo(0, 9); expect(heatDay(GEN2, 40).need).toBeCloseTo(0.3, 9); expect(heatDay(GEN2, 40).derate).toBeCloseTo(0, 9); expect(heatDay(GEN2, 44).derate).toBeCloseTo(0.3, 9);
    expect(heatDay(GEN2, 36, { sprayOK: false }).need).toBeCloseTo(0.4, 9); expect(heatDay(GEN2, 40, { sprayOK: false }).derate).toBeCloseTo(0.4, 9);
    expect(heatDay(GEN2, 40, { trimOK: false }).derate).toBeCloseTo(0.3, 9);
    expect(heatDay(GEN1, 40).derate).toBe(0);
  });
});

describe('当前一代的取值和事件仿真一致', () => {
  it('电池 10 分钟、柴发 30 秒并机、一次侧供水 25℃', () => {
    expect(GEN1.backup.find((b) => b.id === 'bat')!.to).toBe(600);
    expect(GEN1.backup.find((b) => b.id === 'gen')!.from).toBe(30);
    expect(GEN1.supplyC).toBe(25);
  });
  it('当前一代的文字里不出现已经废弃的说法', () => {
    const text = JSON.stringify(GEN1);
    for (const w of ['5 分钟', '每个 POD', '能源中轴', '合成一台']) expect(text).not.toContain(w);
  });
});
