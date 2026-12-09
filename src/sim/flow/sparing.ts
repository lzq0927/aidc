// 备份策略的多指标评估：备卡不只看"库存够不够"，还要看它对训练有效产出的净影响。
//
// 方法学自 Meta 在 MLSys 2026 的论文 Sparing Strategies to Minimize Reliability Impact on Large Training Jobs（Quirk 等）：
//   有效产出（等效卡数）= 物理卡数 × 有效训练时间占比（CETT）× 硬件速度系数 × 模型速度系数
//   CETT 被四件事拉低：闲置的备卡、等不到备卡的阻塞时间、检查点开销、故障后的重算和重启
// 论文按 NVL72 机柜算（72 卡一个块，块内可留 8 卡，区内再留备用机柜）；这里把组网和倒换方式都做成参数，
// 同一套算法既能复算论文的表，也能算我们的"域内 8 卡整组替换"。
//
// 组网三层：区（备用块只在区内通用）→ 块（一个可以整体替换的计算单位）→ 单元（一次故障换下来的最小单位）
//   论文：区 = 楼，块 = 机柜或半柜、四分之一柜，单元 = 托盘（2 卡）
//   我们：区 = 整个集群，块 = 备份域（超节点），单元 = 8 卡节点；域内备卡 = 块内备用单元，热备超节点 = 备用块
// 倒换方式两级：
//   单元故障 → 块内备用单元顶上；块内用完以后，或者整块退出（靠备用块顶，没有就阻塞），或者任务降配继续跑
//   块级故障（整柜 / 整域共因）→ 备用块顶上；没有就阻塞
//
// 模型假设（不是现场数据检验过的结论）：
//   · 单元故障独立、泊松到达，只有在用的单元会坏；占用时间只用到均值（任意时刻在修数量的分布只和均值有关）
//   · 任务是同步训练，跨所有区；任何一个在用单元故障都让整个任务回到最近的检查点
//   · 阻塞按时间占比算：某个区不可用的块数超过它的非工作块数，任务就停着等
//   · 检查点效率用指数故障下的更新过程公式，停机期间（检测 + 重启）不再计故障
// 论文全文没有读到，公式是按会议幻灯片公开的参数和结果表反推的：六行配置的 CETT 都能复现到 0.1 个百分点以内（见 tests/unit/sparing.test.ts）。

export interface Ckpt {
  /** 两次保存之间的训练时间（秒）。 */
  periodS: number;
  /** 一次保存让训练停多久（秒）。 */
  saveS: number;
  /** 从故障发生到确认并叫停任务（秒）。 */
  detectS: number;
  /** 换上备卡、加载检查点、重新建链到恢复训练（秒）。 */
  restartS: number;
}

export interface SparingCase {
  name?: string;
  // ---- 组网 ----
  zones: number;               // 区数 B
  blocksPerZone: number;       // 每区的块数 L（含备用块）
  unitsPerBlock: number;       // 每块的单元数（含块内备用单元）
  cardsPerUnit: number;        // 每个单元几张卡
  // ---- 倒换方式 ----
  intraSpareUnits: number;     // 块内备用单元数
  /** 每区的工作块数。不填 = 在放置约束下取有效产出最高的。 */
  workingBlocks?: number;
  /** 放置约束：每区工作块数必须是它的整数倍（数据并行组要凑整）。默认 1。 */
  placementBlocks?: number;
  /** 块内备用单元用完以后：out = 整块退出；shrink = 任务降配继续跑。默认 out。 */
  onUnitShort?: 'out' | 'shrink';
  /** 降配时，每个没有备卡顶上的故障单元让任务少用几张卡。默认等于一个单元；并行组要整组退出时填组的大小。 */
  shrinkCards?: number;
  // ---- 故障和维修 ----
  unitMtbfH: number;           // 单元的平均故障间隔（小时）
  blockMtbfH?: number;         // 块级共因故障的平均间隔（小时）。不填 = 不考虑
  unitHoldH: number;           // 单元从被换下到可以重新使用（小时）
  blockHoldH?: number;         // 块级故障的占用时间。不填 = 和单元一样
  // ---- 恢复 ----
  ckpt: Ckpt;
  /** 备卡平时在跑可抢占作业时，每次故障多等的回收时间（秒）。默认 0。 */
  activateS?: number;
  // ---- 性能 ----
  tpsHw?: number;              // 硬件速度系数（例如闲置备卡的功率额度让给在用的卡）。默认 1
  tpsModel?: number;           // 模型速度系数（并行域大小对训练效率的影响）。默认 1
}

export interface SparingResult {
  name: string;
  totalCards: number; workingCards: number;
  workingBlocks: number;       // 每区工作块数 W
  spareBlocks: number;         // 每区够用的最少备用块数（不考虑放置约束时的最优值）
  strandedBlocks: number;      // 因放置约束多闲出来的块
  intraShare: number;          // 块内备用占比 = 备用单元 / 每块单元
  interShare: number;          // 备用块占比（按论文的口径折成在用卡：备用块 / 每区块数 × 块内在用比例）
  workShare: number;           // 在用卡 / 物理卡
  unitsDownMean: number;       // 每块平均在修单元数
  blockOverflow: number;       // 一个块在修单元数超过块内备用的时间占比
  blockMtbfH: number;          // 块的平均退出间隔（块内备用用完 + 块级故障）
  blockDown: number;           // 一个块不可用的时间占比
  zoneShort: number;           // 一个区不可用块数超过非工作块数的时间占比
  blocked: number;             // 任务阻塞的时间占比（任何一个区短缺）
  shrinkLoss: number;          // 降配运行平均少用的卡的比例
  jobMtbfH: number;            // 任务的平均中断间隔
  ckptEff: number;             // 检查点效率：有效训练时间 / 运行时间
  cett: number;                // 有效训练时间占比 = 在用占比 ×（1 − 阻塞）×（1 − 降配损失）× 检查点效率
  tpsHw: number; tpsModel: number;
  perCard: number;             // 每张物理卡的有效产出 = CETT × 两个速度系数
  goodput: number;             // 有效产出（等效卡数）
}

// ---------- 概率小工具 ----------
const LF: number[] = [0];
const lnFact = (n: number) => { while (LF.length <= n) LF.push(LF[LF.length - 1] + Math.log(LF.length)); return LF[n]; };

/** 泊松分布：Pr{X > s} 和 E[(X − s)⁺]。从尾部直接累加，小概率不丢精度。 */
export function poissonOver(mu: number, s: number): { tail: number; excess: number } {
  if (mu <= 0) return { tail: 0, excess: 0 };
  const top = Math.max(s + 2, Math.ceil(mu + 12 * Math.sqrt(mu) + 40));
  let tail = 0, excess = 0;
  for (let i = top; i > s; i--) { const p = Math.exp(i * Math.log(mu) - mu - lnFact(i)); tail += p; excess += (i - s) * p; }
  return { tail: Math.min(1, tail), excess };
}

/** 二项分布 Bin(n, u) 的上尾：返回数组 t，t[r] = Pr{X > r}，r = 0…n。 */
function binomTails(n: number, u: number): Float64Array {
  const t = new Float64Array(n + 1);
  if (u <= 0) return t;
  if (u >= 1) { t.fill(1, 0, n); return t; }
  const lu = Math.log(u), l1 = Math.log1p(-u);
  let acc = 0;
  for (let k = n; k >= 1; k--) { acc += Math.exp(lnFact(n) - lnFact(k) - lnFact(n - k) + k * lu + (n - k) * l1); t[k - 1] = Math.min(1, acc); }
  return t;
}

// ---------- 检查点 ----------
/** 检查点效率。ratePerS = 任务每秒的中断次数。一段"训练 + 保存"要不被打断地走完；每次中断付出检测和重启的停机时间，然后这一段重来。 */
export function ckptEfficiency(ratePerS: number, c: Ckpt, extraDownS = 0): number {
  const seg = c.periodS + c.saveS, down = c.detectS + c.restartS + extraDownS;
  if (ratePerS <= 0) return c.periodS / seg;
  const x = ratePerS * seg;
  if (x > 700) return 0;
  return c.periodS / ((1 / ratePerS + down) * Math.expm1(x));
}

/** 让检查点效率最高的保存间隔（秒），在 [lo, hi] 里找。保存不停训练（saveS = 0）时越短越好，返回 lo。 */
export function bestCkptPeriod(ratePerS: number, c: Ckpt, extraDownS = 0, lo = 1, hi = 86400): number {
  if (c.saveS <= 0 || ratePerS <= 0) return c.saveS <= 0 ? lo : hi;
  const f = (lnT: number) => ckptEfficiency(ratePerS, { ...c, periodS: Math.exp(lnT) }, extraDownS), g = (Math.sqrt(5) - 1) / 2;
  let a = Math.log(lo), b = Math.log(hi), x1 = b - g * (b - a), x2 = a + g * (b - a), f1 = f(x1), f2 = f(x2);
  for (let i = 0; i < 80; i++) { if (f1 < f2) { a = x1; x1 = x2; f1 = f2; x2 = a + g * (b - a); f2 = f(x2); } else { b = x2; x2 = x1; f2 = f1; x1 = b - g * (b - a); f1 = f(x1); } }
  return Math.exp((a + b) / 2);
}

// ---------- 主计算 ----------
interface Pre { L: number; K: number; Kw: number; lamU: number; lamB: number; mu: number; over: number; excess: number; down: number; tails: Float64Array; total: number }

function prepare(c: SparingCase): Pre {
  const L = c.blocksPerZone, K = c.unitsPerBlock, Kw = K - c.intraSpareUnits;
  if (!(Kw > 0)) throw new Error('块内备用单元数必须小于每块的单元数');
  const lamU = 1 / c.unitMtbfH, lamB = c.blockMtbfH && Number.isFinite(c.blockMtbfH) ? 1 / c.blockMtbfH : 0;
  const mu = Kw * lamU * c.unitHoldH, { tail: over, excess } = poissonOver(mu, c.intraSpareUnits);
  const hb = lamB * (c.blockHoldH ?? c.unitHoldH), common = hb / (1 + hb);                    // 块级故障造成的不可用占比
  const down = c.onUnitShort === 'shrink' ? common : 1 - (1 - over) * (1 - common);
  return { L, K, Kw, lamU, lamB, mu, over, excess, down, tails: binomTails(L, down), total: c.zones * L * K * c.cardsPerUnit };
}

function at(c: SparingCase, pre: Pre, W: number): Omit<SparingResult, 'spareBlocks' | 'strandedBlocks' | 'interShare'> {
  const { L, K, Kw, lamU, lamB, mu, over, excess, down, total } = pre, B = c.zones, shrink = c.onUnitShort === 'shrink';
  const zoneShort = W > L ? 1 : pre.tails[L - W], blocked = -Math.expm1(B * Math.log1p(-Math.min(zoneShort, 1 - 1e-16)));
  const workingCards = B * W * Kw * c.cardsPerUnit, workShare = workingCards / total;
  const shrinkLoss = shrink ? Math.min(1, (excess * (c.shrinkCards ?? c.cardsPerUnit)) / (Kw * c.cardsPerUnit)) : 0;
  const jobRateH = B * W * (Kw * lamU + lamB), ckptEff = ckptEfficiency(jobRateH / 3600, c.ckpt, c.activateS ?? 0);
  const cett = workShare * (1 - blocked) * (1 - shrinkLoss) * ckptEff, tpsHw = c.tpsHw ?? 1, tpsModel = c.tpsModel ?? 1, perCard = cett * tpsHw * tpsModel;
  // 块的退出强度：在修单元数从"刚好用完"再多一个（上穿），加上块级故障
  const up = shrink ? 0 : Kw * lamU * Math.exp(c.intraSpareUnits * Math.log(Math.max(mu, 1e-300)) - mu - lnFact(c.intraSpareUnits));
  return { name: c.name ?? '', totalCards: total, workingCards, workingBlocks: W, intraShare: c.intraSpareUnits / K, workShare, unitsDownMean: mu, blockOverflow: over,
    blockMtbfH: up + lamB > 0 ? 1 / (up + lamB) : Infinity, blockDown: down, zoneShort, blocked, shrinkLoss, jobMtbfH: jobRateH > 0 ? 1 / jobRateH : Infinity, ckptEff, cett, tpsHw, tpsModel, perCard, goodput: total * perCard };
}

/** 评估一种组网 + 倒换方式。没有指定工作块数时，在放置约束下取有效产出最高的。 */
export function evalSparing(c: SparingCase): SparingResult {
  const pre = prepare(c), L = pre.L, P = Math.max(1, c.placementBlocks ?? 1);
  const best = (step: number) => { let w = 0, g = -1; for (let W = step; W <= L; W += step) { const x = at(c, pre, W).goodput; if (x > g) { g = x; w = W; } } return w; };
  if (c.workingBlocks != null) return { ...at(c, pre, c.workingBlocks), spareBlocks: L - c.workingBlocks, strandedBlocks: 0, interShare: ((L - c.workingBlocks) / L) * (pre.Kw / pre.K) };
  const free = best(1);                                               // 不考虑放置约束时最好的工作块数：L − free 就是够用的最少备用块
  const W = P > 1 ? best(P) || free : free, r = at(c, pre, W);
  const spareBlocks = L - Math.max(free, W), strandedBlocks = L - W - spareBlocks;
  return { ...r, spareBlocks, strandedBlocks, interShare: (spareBlocks / L) * (pre.Kw / pre.K) };
}

// ---------- 论文的配置：Meta 生产集群（MLSys 2026 幻灯片"Production Configuration"和结果表）----------
/** 幻灯片给的参数。4 个区，每区 256 个机柜，每柜 36 个托盘、72 卡；托盘 MTBF 20,000 小时，机柜级 10,000 小时，修复 24 小时；检查点 250 秒一次、保存 50 毫秒、检测 60 秒、重启 6 分钟。 */
export const META = { zones: 4, racksPerZone: 256, traysPerRack: 36, cardsPerTray: 2, trayMtbfH: 20000, rackMtbfH: 10000, mttrH: 24, ckpt: { periodS: 250, saveS: 0.05, detectS: 60, restartS: 360 } as Ckpt,
  /** 放置约束（机柜当量）。幻灯片没有给，这是反推的：1 到 128 里只有取 28 能同时复现结果表的六行。 */
  placementRacks: 28 };
/** 幻灯片结果表的六行：块大小、块内备用卡数、两个速度系数，以及表里印的结果（用来核对）。 */
export const META_TABLE = [
  { block: 72, intra: 0, tpsHw: 1.0, tpsModel: 1.18, paper: { inter: 8.6, cett: 68.8, goodput: 59821 } },
  { block: 72, intra: 8, tpsHw: 1.034, tpsModel: 1.17, paper: { inter: 1.4, cett: 68.5, goodput: 61134 } },
  { block: 36, intra: 0, tpsHw: 1.0, tpsModel: 1.12, paper: { inter: 4.7, cett: 68.0, goodput: 56110 } },
  { block: 36, intra: 4, tpsHw: 1.034, tpsModel: 1.11, paper: { inter: 1.0, cett: 67.8, goodput: 57330 } },
  { block: 18, intra: 0, tpsHw: 1.0, tpsModel: 1.02, paper: { inter: 2.6, cett: 66.4, goodput: 49912 } },
  { block: 18, intra: 2, tpsHw: 1.034, tpsModel: 1.0, paper: { inter: 0.9, cett: 66.0, goodput: 50307 } },
] as const;

/** 论文的一种配置：把机柜切成 block 卡一块，块内留 intra 卡。o 可以改托盘 MTBF、修复时间，或者去掉放置约束、速度系数（复算图 2、图 3 用）。 */
export function metaCase(block: number, intra: number, o: { trayMtbfH?: number; mttrH?: number; placement?: boolean; tpsHw?: number; tpsModel?: number } = {}): SparingCase {
  const perRack = (META.traysPerRack * META.cardsPerTray) / block;
  return { name: `(${block - intra},${intra})`, zones: META.zones, blocksPerZone: META.racksPerZone * perRack, unitsPerBlock: block / META.cardsPerTray, cardsPerUnit: META.cardsPerTray,
    intraSpareUnits: intra / META.cardsPerTray, placementBlocks: o.placement === false ? 1 : META.placementRacks * perRack,
    unitMtbfH: o.trayMtbfH ?? META.trayMtbfH, blockMtbfH: META.rackMtbfH, unitHoldH: o.mttrH ?? META.mttrH, ckpt: META.ckpt, tpsHw: o.tpsHw ?? 1, tpsModel: o.tpsModel ?? 1 };
}

// ---------- 我们的组网：域内整组替换 ----------
export interface DomainSparing {
  /** 主训练卡总数、备份域主卡数、每卡每天故障次数、替换粒度、占用时间（天）——和 spare.ts 的参数同名同义。 */
  cards: number; domain: number; ratePerCardDay: number; group: number; holdDays: number;
  /** 每域备份组数。 */
  groups: number;
  ckpt: Ckpt;
  /** 备卡不够时：block = 任务停下来等（默认）；shrink = 降配继续跑。 */
  onShort?: 'block' | 'shrink';
  shrinkCards?: number;
  /** 热备域（整域备份）的个数，全群共用。默认 0。 */
  standbyDomains?: number;
  /** 整域共因故障（互联、供电、冷却）的平均间隔（小时，按一个域算）和占用时间（小时）。不填 = 不考虑。 */
  domainMtbfH?: number; domainHoldH?: number;
  /** 备卡平时跑可抢占作业时，每次故障多等的回收时间（秒）。 */
  activateS?: number;
  /** 其中留作专用、不跑别的作业的组数（每域）。故障到来时在修组数不到这个数就不用等。不填 = 全部要等。 */
  warmGroups?: number;
  tpsHw?: number; tpsModel?: number;
}

/** 把"域内整组替换"写成通用的组网：区 = 整个集群，块 = 备份域，单元 = 一个替换组；域内备卡是块内备用单元，热备域是备用块。备卡是在主卡之外另配的。 */
export function domainCase(d: DomainSparing): SparingCase {
  const M = d.cards / d.domain, R = d.standbyDomains ?? 0;
  // 留了专用组时，只有"到来时专用组已经用完"的那部分故障要等回收：Pr{在修组数 ≥ 专用组数}
  const wait = (d.activateS ?? 0) * (d.warmGroups ? poissonOver(d.domain * d.ratePerCardDay * d.holdDays, d.warmGroups - 1).tail : 1);
  return { name: `${d.domain} 卡域 · ${d.groups} 组 × ${d.group} 卡`, zones: 1, blocksPerZone: M + R, workingBlocks: M, unitsPerBlock: d.domain / d.group + d.groups, cardsPerUnit: d.group, intraSpareUnits: d.groups,
    onUnitShort: d.onShort === 'shrink' ? 'shrink' : 'out', shrinkCards: d.shrinkCards, unitMtbfH: 24 / (d.group * d.ratePerCardDay), unitHoldH: d.holdDays * 24,
    blockMtbfH: d.domainMtbfH, blockHoldH: d.domainHoldH, ckpt: d.ckpt, activateS: wait, tpsHw: d.tpsHw, tpsModel: d.tpsModel };
}
export const evalDomain = (d: DomainSparing) => evalSparing(domainCase(d));

/** 每张物理卡产出最高的每域组数（0 到 max 里找）。备卡是另配的，所以比的是"每张物理卡的产出"：多配一组，闲置多一点、阻塞少一点，两者相抵的地方就是它。 */
export function bestGroups(d: Omit<DomainSparing, 'groups'>, max = 40): { groups: number; result: SparingResult } {
  let groups = 0, result = evalDomain({ ...d, groups: 0 });
  for (let s = 1; s <= max; s++) { const r = evalDomain({ ...d, groups: s }); if (r.perCard > result.perCard) { groups = s; result = r; } }
  return { groups, result };
}
