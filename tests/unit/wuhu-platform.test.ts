// 按华为公开图纸的布局（4 个象限 × 13 个超节点）算出来的那几个数——页面上显示的、内置示例闭环里引用的，都是这一套。
// 钉住它们，取值或结构一改，这里先红。
import { vi } from 'vitest';
vi.hoisted(() => { (globalThis as Record<string, unknown>).__AIDC_LAYOUT__ = 'wuhu'; });
import { describe, expect, it } from 'vitest';
import { headline, risks } from '../../src/platform/risks.ts';
import { DEFAULT_TARGET_AVAIL, benefit, hoursOfAvail } from '../../src/platform/design.ts';
import { facilityMeasures } from '../../src/remap/aidc-scenario.ts';
import { SEED } from '../../src/platform/feedback.ts';

describe('首页上的三个数（图纸布局）', () => {
  it('当前一代：可用度 99.942%、一年 5.06 小时、前三项占 92%', () => {
    const h = headline('gen1');
    expect(+(h.availability * 100).toFixed(3)).toBe(99.942);
    expect(+h.hours.toFixed(2)).toBe(5.06);
    expect(Math.round(h.topShare * 100)).toBe(92);
    expect(h.topNames[0]).toBe('二次侧管路与快接头');
  });

  it('下一代：一年 2.83 小时，第二大项是 CBU 的 0.35 小时', () => {
    const h = headline('gen2');
    expect(+h.hours.toFixed(2)).toBe(2.83);
    const rs = risks('gen2');
    expect(rs[0].id).toBe('cool-loop');
    expect(rs[1].id).toBe('sn-cbu');
    expect(+rs[1].hours.toFixed(3)).toBe(0.353);
  });
});

describe('内置示例闭环引用的数还对得上', () => {
  const target = hoursOfAvail(DEFAULT_TARGET_AVAIL);
  const base = facilityMeasures('gen2').filter((m) => m.enabled).map((m) => m.id);

  it('目标是 2.63 小时（设施侧可用度 99.97%）', () => {
    expect(+target.toFixed(2)).toBe(2.63);
    expect(SEED.find((f) => f.id === 'seed-cbu-gap')!.detail).toContain('2.63');
  });

  it('只上 CBU 健康监测：2.83 → 2.65，仍比目标多一点，正是那条"收益不够"的回馈', () => {
    const after = benefit({ gen: 'gen2', measures: [...base, 'fac-cbu-health'], targetHours: target, risk: null });
    expect(+after.hours.toFixed(2)).toBe(2.65);
    expect(after.meets).toBe(false);
    expect(after.gap).toBeGreaterThan(0);
    expect(after.gap).toBeLessThan(0.05);
    const gap = SEED.find((f) => f.id === 'seed-cbu-gap')!;
    expect(gap.change).toMatchObject({ was: '2.83' });
    expect(gap.detail).toContain('0.353');
    expect(gap.detail).toContain('2.83');
  });

  it('现网那条把寿命从 12 年改成 8 年，CBU 这一项大约涨到 0.53 小时', () => {
    const cbu = risks('gen2').find((r) => r.id === 'sn-cbu')!;
    expect(+(cbu.hours * 12 / 8).toFixed(2)).toBe(0.53);
    expect(SEED.find((f) => f.id === 'seed-cbu-rate')!.detail).toContain('0.53');
  });
});
