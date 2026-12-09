// 备份策略的多指标评估：先用论文公开的结果核对算法本身，再核对它和库存模型、事件仿真是否一致，最后固定报告里引用的数字
import { describe, expect, it } from 'vitest';
import { META, META_TABLE, bestCkptPeriod, bestGroups, ckptEfficiency, domainCase, evalDomain, evalSparing, metaCase, poissonOver, type Ckpt, type DomainSparing } from '../../src/sim/flow/sparing.ts';
import { evalSpare, sizeSpare } from '../../src/sim/flow/spare.ts';

let seed = 20261209; const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const expo = (rate: number) => -Math.log(1 - rnd()) / rate;

describe('多指标评估：复算论文（MLSys 2026 幻灯片的生产配置和结果表）', () => {
  it('物理卡数 73,728；六行配置的备用块占比、CETT、有效产出都和幻灯片一致', () => {
    for (const row of META_TABLE) {
      const r = evalSparing(metaCase(row.block, row.intra, { tpsHw: row.tpsHw, tpsModel: row.tpsModel }));
      expect(r.totalCards).toBe(73728);
      expect(r.workingCards).toBe(64512);                                     // 放置约束下六行的在用卡数相同：7/8
      expect(Math.abs(100 * r.interShare - row.paper.inter)).toBeLessThan(0.06);   // 幻灯片印到一位小数
      expect(Math.abs(100 * r.cett - row.paper.cett)).toBeLessThan(0.1);
      expect(Math.abs(r.goodput / row.paper.goodput - 1)).toBeLessThan(0.0005);
    }
  });
  it('每区够用的最少备用块：22 / 4 / 24 / 6 / 27 / 10；放置约束多闲出 10 / 0 / 40 / 2 / 101 / 6 块', () => {
    const rs = META_TABLE.map((row) => evalSparing(metaCase(row.block, row.intra)));
    expect(rs.map((r) => r.spareBlocks)).toEqual([22, 4, 24, 6, 27, 10]);
    expect(rs.map((r) => r.strandedBlocks)).toEqual([10, 0, 40, 2, 101, 6]);
    expect(rs.map((r) => r.workingBlocks)).toEqual([224, 252, 448, 504, 896, 1008]);
  });
  it('有效产出最高的是 72 卡一块、块内留 8 卡，比第二名高 2% 左右（幻灯片：1.024 倍）', () => {
    const g = META_TABLE.map((row) => evalSparing(metaCase(row.block, row.intra, { tpsHw: row.tpsHw, tpsModel: row.tpsModel })).goodput), sorted = [...g].sort((a, b) => b - a);
    expect(g.indexOf(sorted[0])).toBe(1); expect(sorted[0] / sorted[1]).toBeGreaterThan(1.02); expect(sorted[0] / sorted[1]).toBeLessThan(1.03);
  });
  it('放置约束是反推的：机柜当量取 28 能同时复现六行，取 14、16、32、56 都不能', () => {
    const worst = (p: number) => Math.max(...META_TABLE.map((row) => Math.abs(100 * evalSparing({ ...metaCase(row.block, row.intra), placementBlocks: (p * 72) / row.block }).cett - row.paper.cett)));
    expect(worst(28)).toBeLessThan(0.1); for (const p of [14, 16, 32, 56]) expect(worst(p)).toBeGreaterThan(1);
  });
  // 图 2（只看 CETT、不加放置约束）和图 3（再乘模型速度系数）里几个位置的最优配置，从幻灯片的图上读出
  const best = (trayMtbfH: number, mttrH: number, model: boolean) => { let name = '', top = -1; for (const row of META_TABLE) { const r = evalSparing(metaCase(row.block, row.intra, { trayMtbfH, mttrH, placement: false })), v = r.cett * (model ? row.tpsModel : 1); if (v > top) { top = v; name = r.name; } } return name; };
  it('图 2：工作点（20,000 小时、24 小时）落在 (36,0)；修得很快时 (72,0)；故障很多时 (64,8)；中间偏慢修有一块 (18,0)', () => {
    expect(best(20000, 24, false)).toBe('(36,0)'); expect(best(15000, 15, false)).toBe('(36,0)');
    expect(best(20000, 2, false)).toBe('(72,0)'); expect(best(3500, 20, false)).toBe('(64,8)'); expect(best(10000, 32, false)).toBe('(18,0)');
    expect(best(1500, 15, false)).toBe('(72,0)');                              // 图上最左边那一窄条
  });
  it('图 3：乘上模型速度系数以后只剩 72 卡一块的两种；工作点落在 (72,0)', () => {
    expect(best(20000, 24, true)).toBe('(72,0)'); expect(best(5000, 30, true)).toBe('(64,8)'); expect(best(25000, 10, true)).toBe('(72,0)');
    for (const m of [2500, 5000, 10000, 20000, 30000]) for (const t of [5, 15, 25, 35]) expect(['(72,0)', '(64,8)']).toContain(best(m, t, true));
  });
});

describe('多指标评估：公式本身', () => {
  const ck: Ckpt = { periodS: 600, saveS: 20, detectS: 60, restartS: 300 };
  it('检查点效率和事件仿真一致', () => {
    const rate = 1 / 1800, seg = ck.periodS + ck.saveS, down = ck.detectS + ck.restartS;
    let clock = 0, done = 0, next = expo(rate);
    while (done < 60000) { if (next >= clock + seg) { clock += seg; done++; } else { clock = next + down; next = clock + expo(rate); } }
    const sim = (done * ck.periodS) / clock, f = ckptEfficiency(rate, ck);
    expect(Math.abs(sim - f)).toBeLessThan(0.004); expect(f).toBeGreaterThan(0.6); expect(f).toBeLessThan(0.7);
  });
  it('不出故障时只剩保存开销；故障越多越低；多等的回收时间只让它更低', () => {
    expect(ckptEfficiency(0, ck)).toBeCloseTo(600 / 620, 12);
    expect(ckptEfficiency(1e-4, ck)).toBeGreaterThan(ckptEfficiency(1e-3, ck)); expect(ckptEfficiency(1e-3, ck, 120)).toBeLessThan(ckptEfficiency(1e-3, ck)); expect(ckptEfficiency(10, ck)).toBe(0);
  });
  it('最优保存间隔接近 √(2 × 保存耗时 ÷ 中断率)，在它两边效率都更低', () => {
    const rate = 1 / 7200, t = bestCkptPeriod(rate, ck);
    expect(t / Math.sqrt((2 * ck.saveS) / rate)).toBeGreaterThan(0.85); expect(t / Math.sqrt((2 * ck.saveS) / rate)).toBeLessThan(1.15);
    const e = (p: number) => ckptEfficiency(rate, { ...ck, periodS: p }); expect(e(t)).toBeGreaterThan(e(t / 2)); expect(e(t)).toBeGreaterThan(e(t * 2));
    expect(bestCkptPeriod(rate, { ...ck, saveS: 0 }, 0, 30)).toBe(30);       // 保存不停训练：越短越好，取下限
  });
  it('泊松上尾和超出量：Pr{X > s}、E[(X − s)⁺]', () => {
    const { tail, excess } = poissonOver(2, 1); expect(tail).toBeCloseTo(1 - 3 * Math.exp(-2), 12); expect(excess).toBeCloseTo(2 - 1 + Math.exp(-2), 12);   // E[(X−1)⁺] = μ − 1 + Pr{X = 0}
    expect(poissonOver(0.3, 0).excess).toBeCloseTo(0.3, 12); expect(poissonOver(0, 3).tail).toBe(0);
  });
  it('占用时间只和均值有关：固定 12 小时，和"八成 2 小时、两成 52 小时"（均值也是 12 小时）的短缺时间占比相同', () => {
    const lam = 1.5, s = 2, T = 0.5, want = poissonOver(lam * T, s).tail;   // 每天 1.5 次，平均在修 0.75 组，配 2 组
    const frac = (hold: () => number) => {
      const H = 40000, ev: [number, number][] = []; let t = 0; while (t < H) { t += expo(lam); ev.push([t, 1], [t + hold(), -1]); }
      ev.sort((a, b) => a[0] - b[0]); let n = 0, last = 0, bad = 0; for (const [at, d] of ev) { if (at > H) break; if (n > s) bad += at - last; last = at; n += d; }
      return bad / H;
    };
    const fixed = frac(() => T), mixed = frac(() => (rnd() < 0.8 ? 2 / 24 : 52 / 24));
    expect(Math.abs(fixed - want)).toBeLessThan(0.006); expect(Math.abs(mixed - want)).toBeLessThan(0.012); expect(want).toBeGreaterThan(0.03);
  });
});

describe('多指标评估：我们的组网（域内整组替换）', () => {
  // 报告口径：499,712 张主卡，40 次故障 / 50 万卡 / 天，8 卡整组占用 24 小时；检查点 10 分钟一次、保存停 0.2 秒、检测 60 秒、重启 5 分钟
  const CK: Ckpt = { periodS: 600, saveS: 0.2, detectS: 60, restartS: 300 };
  const D = (o: Partial<DomainSparing> = {}): DomainSparing => ({ cards: 499712, domain: 4096, ratePerCardDay: 40 / 500000, group: 8, holdDays: 1, groups: 7, ckpt: CK, ...o });
  it('写成通用组网：区 = 集群，块 = 备份域，单元 = 8 卡组；备卡在主卡之外', () => {
    const c = domainCase(D()); expect(c).toMatchObject({ zones: 1, blocksPerZone: 122, workingBlocks: 122, unitsPerBlock: 519, cardsPerUnit: 8, intraSpareUnits: 7, unitHoldH: 24 }); expect(c.unitMtbfH).toBeCloseTo(37500, 6);
    const r = evalDomain(D()); expect(r.totalCards).toBe(506544); expect(r.workingCards).toBe(499712); expect(r.unitsDownMean).toBeCloseTo(0.32768, 10);
  });
  it('阻塞的时间占比就是库存模型里"任意时刻有域短缺"的概率', () => {
    for (const [domain, groups] of [[4096, 7], [4096, 5], [1024, 4], [128, 2]] as const) {
      const r = evalDomain(D({ domain, groups })), e = evalSpare({ cards: 499712, domain, ratePerCardDay: 40 / 500000, group: 8, holdDays: 1, horizonDays: 365, target: 0.999 }, groups);
      expect(r.blocked / e.pointRisk).toBeCloseTo(1, 6);
    }
  });
  it('4K 域 7 组：任务平均 36 分钟中断一次，检查点效率 74.3%，CETT 73.34%，有效产出 371,505 张', () => {
    const r = evalDomain(D());
    expect(r.jobMtbfH * 60).toBeCloseTo(36.02, 1); expect(100 * r.ckptEff).toBeCloseTo(74.344, 2); expect(100 * r.cett).toBeCloseTo(73.341, 2); expect(Math.round(r.goodput)).toBe(371505);
    expect(r.blocked * 8760 * 3600).toBeCloseTo(9.5, 0);                       // 一年里约 9.5 秒在等备卡
  });
  it('每张物理卡产出最高的是 5 组，不是全年 99.9% 要的 7 组；7 组多配 1,952 张，只多出约 59 张的产出', () => {
    const b = bestGroups(D()); expect(b.groups).toBe(5); expect(sizeSpare({ cards: 499712, domain: 4096, ratePerCardDay: 40 / 500000, group: 8, holdDays: 1, horizonDays: 365, target: 0.999 }).groups).toBe(7);
    const r5 = evalDomain(D({ groups: 5 })), r7 = evalDomain(D());
    expect(r7.totalCards - r5.totalCards).toBe(1952); expect(r7.goodput - r5.goodput).toBeCloseTo(58.8, 1); expect(r5.blocked * 8760).toBeCloseTo(1.39, 2);
    expect(100 * r5.cett).toBeCloseTo(73.613, 2); expect(r5.perCard).toBeGreaterThan(r7.perCard);
  });
  it('各档备份域每卡产出最高的组数：2 2 2 3 4 5（全年 99.9% 要 4 4 5 5 6 7）', () => {
    expect([128, 256, 512, 1024, 2048, 4096].map((domain) => bestGroups(D({ domain })).groups)).toEqual([2, 2, 2, 3, 4, 5]);
  });
  it('降配运行：不配备卡、每次故障少用 8 卡，平均少 0.064% 的卡；少用的粒度越大损失越大，约 120 卡时和整组替换打平', () => {
    const sh = (shrinkCards: number) => evalDomain(D({ groups: 0, onShort: 'shrink', shrinkCards }));
    expect(sh(8).shrinkLoss).toBeCloseTo(0.00064, 8); expect(sh(8).blocked).toBe(0); expect(sh(8).totalCards).toBe(499712);
    const rep = bestGroups(D()).result.perCard;
    expect(sh(8).perCard).toBeGreaterThan(rep); expect(sh(64).perCard).toBeGreaterThan(rep); expect(sh(128).perCard).toBeLessThan(rep); expect(sh(1024).perCard).toBeLessThan(evalDomain(D()).perCard);
    expect(100 * sh(1024).shrinkLoss).toBeCloseTo(8.19, 2);
  });
  it('混合：配 5 组，用完以后降配而不是停下等，阻塞变成很小的降配损失', () => {
    const r = evalDomain(D({ groups: 5, onShort: 'shrink' })); expect(r.blocked).toBe(0); expect(r.shrinkLoss).toBeLessThan(1e-6); expect(r.perCard).toBeGreaterThan(evalDomain(D({ groups: 5 })).perCard);
  });
  it('恢复链条比备卡数量影响大得多：保存间隔 10 分钟 → 2 分钟多出约 9 个百分点，重启 5 分钟 → 2 分钟多出约 6 个百分点', () => {
    const base = evalDomain(D()).ckptEff, fast = evalDomain(D({ ckpt: { ...CK, periodS: 120 } })).ckptEff, quick = evalDomain(D({ ckpt: { ...CK, restartS: 120 } })).ckptEff;
    expect(100 * (fast - base)).toBeCloseTo(8.88, 1); expect(100 * (quick - base)).toBeCloseTo(5.72, 1);
    expect(100 * Math.abs(evalDomain(D({ groups: 5 })).cett - evalDomain(D()).cett)).toBeLessThan(0.3);      // 5 组和 7 组只差 0.27 个百分点
  });
  it('备卡平时跑可抢占作业：每次故障多等回收时间，等 2 分钟就少 3 个多百分点', () => {
    const a = evalDomain(D()), b = evalDomain(D({ activateS: 120 })); expect(100 * (a.cett - b.cett)).toBeGreaterThan(3); expect(100 * (a.cett - b.cett)).toBeLessThan(4);
  });
  it('留 2 组专用、其余跑可抢占作业：只有 4.4% 的故障要等回收，损失降到原来的二十分之一以下', () => {
    const a = evalDomain(D()), all = evalDomain(D({ activateS: 120 })), two = evalDomain(D({ activateS: 120, warmGroups: 2 }));
    expect(domainCase(D({ activateS: 120, warmGroups: 2 })).activateS! / 120).toBeCloseTo(0.0435, 3);
    expect((a.cett - two.cett) / (a.cett - all.cett)).toBeLessThan(0.05); expect(two.cett).toBeLessThan(a.cett);
    expect(domainCase(D({ activateS: 120, warmGroups: 0 })).activateS).toBe(120);
  });
  it('整域故障和热备域：没有热备域时每次整域故障都让全群停下；配 1 个热备域以后阻塞基本消失', () => {
    const none = evalDomain(D({ domainMtbfH: 50000, domainHoldH: 24 })), one = evalDomain(D({ domainMtbfH: 50000, domainHoldH: 24, standbyDomains: 1 }));
    expect(none.blocked).toBeCloseTo(1 - (1 - (24 / 50000) / (1 + 24 / 50000)) ** 122, 6); expect(none.blocked).toBeGreaterThan(0.05);
    expect(one.blocked).toBeLessThan(0.002); expect(one.totalCards - none.totalCards).toBe(4152); expect(one.perCard).toBeGreaterThan(none.perCard);
    // 整域故障很少时热备域不划算：分界大约在 域数² × 修复时间
    const rare = 122 * 122 * 24 * 4; expect(evalDomain(D({ domainMtbfH: rare, domainHoldH: 24, standbyDomains: 1 })).perCard).toBeLessThan(evalDomain(D({ domainMtbfH: rare, domainHoldH: 24 })).perCard);
  });
  it('论文的配置表没有被改动', () => { expect(META).toMatchObject({ zones: 4, racksPerZone: 256, traysPerRack: 36, trayMtbfH: 20000, rackMtbfH: 10000, mttrH: 24 }); expect(META.ckpt).toEqual({ periodS: 250, saveS: 0.05, detectS: 60, restartS: 360 }); });
});
