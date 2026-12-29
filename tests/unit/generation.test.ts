// 两代架构：下一代的供电链更短更高效、备电从 0 秒到柴发没有断档、和当前一代的取值与事件仿真一致。
import { describe, expect, it } from 'vitest';
import { GEN1, GEN2, GENERATIONS, backupAt, backupGaps, cabsFor, chainEff, pueOf } from '../../src/model/generation.ts';
import { CAMPUS } from '../../src/model/campus.ts';

describe('两代架构', () => {
  it('当前一代和园区模型一致', () => { expect(GEN1.rackKw).toBe(CAMPUS.cabPeakKw); expect(GEN1.power.some((s) => s.id === 'ups')).toBe(true); expect(GEN1.cooling.some((s) => s.id === 'cdu')).toBe(true); });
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
