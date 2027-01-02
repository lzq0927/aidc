// 设施可靠性数据表：每一行要么指向公开来源，要么明确标“假设”；引用的来源都存在；数量级合理。
import { describe, expect, it } from 'vitest';
import { FIELD, FIELD_BASE, FIELD_ROWS, INCIDENTS, LOGISTICS_HOURS, OUTAGE_STATS, OVERRIDE_PROBLEMS, SOURCE, SOURCES, applyOverrides, checkOverrides, citeOf, demandText, recoveryOf, repairHoursOf, repairNoteOf } from '../../src/data/field-data.ts';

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
      if (r.failOnDemand != null) { expect(r.failOnDemand).toBeGreaterThan(0); expect(r.failOnDemand).toBeLessThanOrEqual(0.1); }   // 最大的是立管互带（0.1，假设）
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

describe('取用：修复时间和按需失败概率', () => {
  it('修复 = 公开数据的修理时间 + 到场和备件等待（假设 4 小时）；假设值和供方恢复的不再加', () => {
    expect(LOGISTICS_HOURS).toBe(4);
    expect(repairHoursOf('ups')).toBe(6); expect(repairHoursOf('mvb')).toBe(41.33); expect(repairNoteOf('ups')).toContain('到场和备件等待 4 小时（假设）');
    expect(repairHoursOf('hv-station')).toBe(4); expect(repairHoursOf('sst')).toBe(24); expect(repairHoursOf('water')).toBe(12.68); expect(repairHoursOf('grid')).toBe(3.17);
    expect(() => repairHoursOf('mvt')).toThrow(); expect(() => repairHoursOf('没有这一行')).toThrow();
  });
  it('按需失败概率写成一句话，带来历', () => { expect(demandText('mvt')).toBe('公开统计每次失败概率约 0.40%'); expect(demandText('bess')).toBe('假设每次失败概率约 1.0%'); });
  it('误动的两行是换算：切换装置误动 + 断路器误动', () => { expect(FIELD['mvt-sop'].ratePerYear).toBeCloseTo(0.0011 + 0.00091, 6); expect(FIELD['lvt-sop'].ratePerYear).toBeCloseTo(0.0011 + 0.00078, 6); expect(FIELD['mvt-sop'].level).toBe('derived'); });
});

describe('覆盖文件 data/field-data.override.json', () => {
  it('仓库里默认没有覆盖文件：表就是原表', () => { expect(OVERRIDE_PROBLEMS).toEqual([]); expect(FIELD_ROWS).toBe(FIELD_BASE); });
  it('按 id 覆盖给出的字段，这一行标成现网数据、出处清空；没给的字段沿用原值；其余行不变', () => {
    const out = applyOverrides(FIELD_BASE, [{ id: 'ups', ratePerYear: 0.05, mttrHours: 3 }, { id: 'mvt', failOnDemand: 0.01, note: '2026 年传动试验 100 次失败 1 次' }]);
    const ups = out.find((r) => r.id === 'ups')!, mvt = out.find((r) => r.id === 'mvt')!, base = FIELD_BASE.find((r) => r.id === 'ups')!;
    expect(ups).toMatchObject({ ratePerYear: 0.05, mttrHours: 3, failOnDemand: null, level: 'user', refs: [] }); expect(ups.note).toContain('覆盖了故障率、修复时间');
    expect(mvt).toMatchObject({ failOnDemand: 0.01, level: 'user' }); expect(mvt.note).toContain('2026 年传动试验');
    expect(base.ratePerYear).toBe(0.00938); expect(base.level).toBe('original');                    // 不改输入
    expect(out.filter((r) => r.level === 'user')).toHaveLength(2); expect(out.find((r) => r.id === 'tx')).toBe(FIELD_BASE.find((r) => r.id === 'tx'));
    expect(out).toHaveLength(FIELD_BASE.length);
  });
  it('只覆盖一个字段时，说明里写清哪些是沿用的；mttrIncludesWait 表示现网的修复时间已含等待', () => {
    const [tower] = applyOverrides(FIELD_BASE.filter((r) => r.id === 'tower'), [{ id: 'tower', mttrHours: 10, mttrIncludesWait: true }]);
    expect(tower.mttrHours).toBe(10); expect(tower.mttrIncludesWait).toBe(true); expect(tower.ratePerYear).toBe(FIELD.tower.ratePerYear);
    expect(tower.note).toMatch(/覆盖了修复时间；故障率、按需失败概率沿用原值/);
  });
  it('不存在的编号和不合理的取值不生效，并且报出来；null 表示这一项没有数', () => {
    const bad = [{ id: '没有这一行', ratePerYear: 1 }, { id: 'ups', ratePerYear: -1 }, { id: 'mvt', failOnDemand: 2 }, { id: 'tx', mttrHours: 'abc' }, { id: 'pump', failOnDemand: null }];
    const out = applyOverrides(FIELD_BASE, bad), probs = checkOverrides(FIELD_BASE, bad);
    expect(out).toHaveLength(FIELD_BASE.length); expect(out.find((r) => r.id === 'ups')).toBe(FIELD_BASE.find((r) => r.id === 'ups')); expect(out.find((r) => r.id === 'mvt')!.failOnDemand).toBe(FIELD_BASE.find((r) => r.id === 'mvt')!.failOnDemand);
    expect(out.find((r) => r.id === 'pump')).toMatchObject({ failOnDemand: null, level: 'user' });
    expect(probs).toHaveLength(4); expect(probs.join()).toContain('没有这一行'); expect(checkOverrides(FIELD_BASE, { id: 'ups' })).toEqual(['覆盖文件应当是一个数组']);
    expect(applyOverrides(FIELD_BASE, undefined)).toBe(FIELD_BASE); expect(checkOverrides(FIELD_BASE, undefined)).toEqual([]);
  });
});
