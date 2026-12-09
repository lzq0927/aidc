// 卡级备份容量：用《备份卡策略分析报告》（2026-12-08）里的数字做基准，再用按定义的事件仿真旁证公式本身
import { describe, expect, it } from 'vitest';
import { evalSpare, sizeSpare, windowRisk, fitToPerDay, perDayToFit, spareParams, SPARE_DEFAULTS, type SpareParams } from '../../src/sim/flow/spare.ts';
import { FAULT_MODES } from '../../src/data/library.ts';

// 报告口径：499,712 张主卡，40 次故障 / 50 万卡 / 天，8 卡整组占用 24 小时，全年 99.9%
const REPORT: SpareParams = { cards: 499712, domain: 4096, ratePerCardDay: 40 / 500000, group: 8, holdDays: 1, horizonDays: 365, target: 0.999 };
const R = (o: Partial<SpareParams> = {}) => ({ ...REPORT, ...o });

describe('备份容量：和报告的数字一致', () => {
  it('4K 域 7 组：日窗精确值和年度各个界', () => {
    const e = evalSpare(REPORT, 7);
    expect(e.domains).toBe(122); expect(e.mu).toBeCloseTo(0.32768, 12);
    expect(e.windowSafe).toBeCloseTo(0.9999974647698611, 12);
    expect(e.pointRisk).toBeCloseTo(3.0072890381393186e-7, 13);
    expect(e.upPerDay).toBeCloseTo(2.3185643722245845e-6, 13);
    expect(e.lowerUnion).toBeCloseTo(0.9990746409992741, 10);
    expect(e.lowerCross).toBeCloseTo(0.9991534232752343, 10);
    expect(e.upperAlt).toBeCloseTo(0.999536159903554, 10);
    expect(e.lower).toBeCloseTo(0.9991534232752343, 10);
    // 报告的二阶上界 0.99919297 用的是二阶矩的解析上界；这里是精确积分，只会更紧
    expect(e.upper).toBeLessThanOrEqual(0.9991929670923716); expect(e.upper).toBeGreaterThan(0.99918); expect(e.upper).toBeGreaterThan(e.lower);
  });
  it('4K 域 6 组必然不达标、5 组更差', () => {
    const e6 = evalSpare(REPORT, 6), e5 = evalSpare(REPORT, 5);
    expect(e6.windowSafe).toBeCloseTo(0.999945113024979, 12); expect(e6.lower).toBeCloseTo(0.9819142179277764, 10); expect(e6.upper).toBeLessThanOrEqual(0.9830487762505322); expect(e6.upper).toBeLessThan(0.999);
    expect(e5.windowSafe).toBeCloseTo(0.9989772237709347, 12); expect(e5.lower).toBeCloseTo(0.6688159883358404, 9); expect(e5.upper).toBeLessThan(0.7447558660418052 + 1e-12);
  });
  it('各档规模的最少组数：24 小时目标 3 3 3 4 5 6，全年目标 4 4 5 5 6 7，都已证明最小', () => {
    const ks = [128, 256, 512, 1024, 2048, 4096];
    expect(ks.map((k) => sizeSpare(R({ domain: k, horizonDays: 1 })).groups)).toEqual([3, 3, 3, 4, 5, 6]);
    const year = ks.map((k) => sizeSpare(R({ domain: k })));
    expect(year.map((x) => x.groups)).toEqual([4, 4, 5, 5, 6, 7]); expect(year.every((x) => x.proven)).toBe(true);
    expect(year.map((x) => x.totalSpares)).toEqual([124928, 62464, 39040, 19520, 11712, 6832]);
    expect(year[5]).toMatchObject({ domains: 122, domainSpares: 56, ratio: 0.013671875 }); expect(year[5].meanOccupied).toBeCloseTo(319.81568, 6);
  });
  it('512 卡域 4 组：只靠独立窗口判不了（上界 99.9017%），二阶界才判出不达标', () => {
    const e = evalSpare(R({ domain: 512 }), 4);
    expect(e.upperAlt).toBeCloseTo(0.9990166839134097, 10); expect(e.upperAlt).toBeGreaterThan(0.999); expect(e.upperPair).toBeLessThan(0.999); expect(e.upper).toBe(e.upperPair);
  });
  it('敏感性：维修 12 小时 6 组、6 小时 5 组、故障率减半 6 组、两域共享 9 组', () => {
    expect(sizeSpare(R({ holdDays: 0.5 }))).toMatchObject({ groups: 6, proven: true, totalSpares: 5856 });
    expect(sizeSpare(R({ holdDays: 0.25 }))).toMatchObject({ groups: 5, proven: true, totalSpares: 4880 });
    expect(sizeSpare(R({ ratePerCardDay: 20 / 500000 }))).toMatchObject({ groups: 6, proven: true });
    expect(sizeSpare(R({ group: 1 }))).toMatchObject({ groups: 7, totalSpares: 854 });           // 粒度只改张数，不改组数
    expect(sizeSpare(R({ domain: 8192 }))).toMatchObject({ groups: 9, proven: true, domains: 61, totalSpares: 4392 });
  });
});

describe('备份容量：公式本身', () => {
  // 按定义仿真一个域：到达、占用 T、归还；返回 [0, H] 内是否出现过在修组数 > s
  let seed = 20261209; const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const short = (lam: number, s: number, H: number) => {
    const arr: number[] = []; let t = -1 - Math.log(rnd()) / lam; while (t < H) { arr.push(t); t += -Math.log(rnd()) / lam; }
    if (arr.filter((a) => a < 0).length > s) return true;
    for (let i = 0, lo = 0; i < arr.length; i++) { if (arr[i] < 0) continue; while (arr[lo] <= arr[i] - 1) lo++; if (i - lo + 1 > s) return true; }
    return false;
  };
  it('窗口公式和事件仿真一致（单域，μ = 1.2，2 组）', () => {
    const n = 200000; let hit = 0; for (let i = 0; i < n; i++) if (short(1.2, 2, 1)) hit++;
    const q = windowRisk(1.2, 2).q, se = Math.sqrt((q * (1 - q)) / n);
    expect(Math.abs(hit / n - q)).toBeLessThan(4 * se);
  });
  it('多个占用周期：仿真值落在上下界之间', () => {
    const p: SpareParams = { cards: 40, domain: 1, ratePerCardDay: 0.3, group: 1, holdDays: 1, horizonDays: 6, target: 0.9 }, e = evalSpare(p, 3);
    const n = 40000; let ok = 0; for (let i = 0; i < n; i++) { let bad = false; for (let d = 0; d < 40 && !bad; d++) bad = short(0.3, 3, 6); if (!bad) ok++; }
    const v = ok / n, se = Math.sqrt((v * (1 - v)) / n);
    expect(e.upper - e.lower).toBeLessThan(0.1);   // 区间要有意义：这里约 0.06 expect(v).toBeGreaterThan(e.lower - 4 * se); expect(v).toBeLessThan(e.upper + 4 * se);
  });
  it('小 μ 时窗口风险约等于 (s+2)/(s+1)! · μ^(s+1)', () => { for (const s of [1, 3, 6]) { const mu = 0.01, f = [1, 1, 2, 6, 24, 120, 720, 5040][s + 1]; expect(windowRisk(mu, s).q / (((s + 2) / f) * mu ** (s + 1))).toBeCloseTo(1, 1); } });
  it('保障时间等于占用时间时上下界重合；更短时仍给出上下界', () => {
    const a = evalSpare(R({ horizonDays: 1 }), 6); expect(a.exact).toBe(true); expect(a.lower).toBe(a.windowSafe); expect(a.upper).toBe(a.windowSafe);
    const b = evalSpare(R({ horizonDays: 0.25 }), 6); expect(b.exact).toBe(false); expect(b.lower).toBeGreaterThanOrEqual(a.windowSafe); expect(b.upper).toBeLessThanOrEqual(1 - b.pointRisk); expect(b.lower).toBeLessThanOrEqual(b.upper);
  });
  it('组数越多越安全；保障时间越长越难', () => {
    let last = -1; for (let s = 2; s <= 9; s++) { const e = evalSpare(REPORT, s); expect(e.lower).toBeGreaterThanOrEqual(last); expect(e.lower).toBeLessThanOrEqual(e.upper); last = e.lower; }
    expect(sizeSpare(R({ horizonDays: 30 })).groups).toBeLessThanOrEqual(sizeSpare(REPORT).groups); expect(sizeSpare(R({ target: 0.9999 })).groups).toBeGreaterThanOrEqual(sizeSpare(REPORT).groups);
  });
  it('0 组也能算：不出故障才不短缺', () => { const e = evalSpare(R({ cards: 4096 }), 0); expect(e.windowSafe).toBeCloseTo(Math.exp(-2 * 0.32768), 12); expect(e.upper).toBeLessThan(1e-40); });
});

describe('备份容量：接到 AIDC 的故障模式库', () => {
  const lib = FAULT_MODES.reduce((a, m) => a + (m.fit ?? 0), 0);
  it('故障模式库的每卡 FIT 合计和报告的故障率差不到 1%', () => { expect(perDayToFit(40 / 500000)).toBeCloseTo(3333.33, 1); expect(lib / perDayToFit(40 / 500000)).toBeGreaterThan(0.99); expect(lib / perDayToFit(40 / 500000)).toBeLessThan(1.01); expect(fitToPerDay(perDayToFit(8e-5))).toBeCloseTo(8e-5, 15); });
  it('默认：64 个超节点、以超节点为备份域、整节点 8 卡、24 小时、全年 99.9%', () => {
    const p = spareParams(SPARE_DEFAULTS, lib); expect(p).toMatchObject({ cards: 65536, domain: 1024, group: 8, holdDays: 1, horizonDays: 365, target: 0.999 });
    const r = sizeSpare(p); expect(r.domains).toBe(64); expect(r.groups).toBe(5); expect(r.proven).toBe(true); expect(r.totalSpares).toBe(2560); expect(r.sel.lower).toBeGreaterThanOrEqual(0.999);
  });
  it('填了故障率就不再跟故障模式库', () => expect(spareParams({ ...SPARE_DEFAULTS, fit: 1000 }, lib).ratePerCardDay).toBeCloseTo(24e-6, 15));
});
