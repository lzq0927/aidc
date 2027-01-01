// 设施可靠性数据表：每一行要么指向公开来源，要么明确标“假设”；引用的来源都存在；数量级合理。
import { describe, expect, it } from 'vitest';
import { FIELD, FIELD_ROWS, INCIDENTS, OUTAGE_STATS, SOURCE, SOURCES, citeOf, recoveryOf } from '../../src/data/field-data.ts';

describe('设施可靠性数据表', () => {
  it('公开来源：每条都有文献名和链接，核实程度只有“原文 / 转引”两种', () => {
    expect(SOURCES.length).toBeGreaterThan(150);
    for (const s of SOURCES) { expect(s.source.length, s.id).toBeGreaterThan(3); expect(s.url, s.id).toMatch(/^https?:\/\//); expect(['original', 'secondary']).toContain(s.verified); }
    expect(SOURCES.filter((s) => s.verified === 'original').length).toBeGreaterThan(140);
  });
  it('采用的取值：有出处的指向存在的来源；没有出处的标“假设”并写明理由', () => {
    for (const r of FIELD_ROWS) {
      for (const x of r.refs) expect(SOURCE[x], `${r.id} → ${x}`).toBeTruthy();
      if (!r.refs.length) { expect(r.level, r.id).toBe('assumed'); expect(r.note.length, r.id).toBeGreaterThan(6); }
      if (r.level === 'derived') expect(r.note.length, r.id).toBeGreaterThan(6);
      expect(r.ratePerYear != null || r.failOnDemand != null, r.id).toBe(true);
      if (r.ratePerYear != null) { expect(r.ratePerYear).toBeGreaterThan(0); expect(r.ratePerYear).toBeLessThan(5); }
      if (r.failOnDemand != null) { expect(r.failOnDemand).toBeGreaterThan(0); expect(r.failOnDemand).toBeLessThan(0.1); }
      expect(citeOf(r.id)).toContain(r.level === 'assumed' ? '假设' : '公开');
    }
  });
  it('几个关键数和原文一致', () => {
    expect(FIELD['gen-start'].failOnDemand).toBe(0.00222);          // INL/EXT-21-65055 Table 1
    expect(FIELD.mvb.ratePerYear).toBe(0.0041); expect(FIELD.mvb.mttrHours).toBe(37.33);   // TM 5-698-5 附录 B
    expect(FIELD.tx.ratePerYear).toBe(0.00061);
    expect(FIELD.mvt.failOnDemand).toBeCloseTo(0.00133 + 0.00264, 6);
  });
  it('事故复盘和宕机统计：制冷事故的设施恢复比供电事故慢', () => {
    expect(INCIDENTS.length).toBeGreaterThanOrEqual(15); expect(OUTAGE_STATS.length).toBeGreaterThan(10);
    const c = recoveryOf('cooling')!, p = recoveryOf('power')!;
    expect(c.n).toBeGreaterThanOrEqual(4); expect(p.n).toBeGreaterThanOrEqual(3); expect(c.median).toBeGreaterThan(p.median);
  });
});
