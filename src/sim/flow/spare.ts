// 卡级备份容量：给定故障率、占用时间、保障时间和目标概率，一个备份域最少要配几个备份组。
// 回答的问题：备卡配多少才够，域划多大更省，缩短维修、降低故障率、缩小替换粒度各能省多少。
//
// 模型（都是假设，不是现场数据检验过的结论）：
//   · 单卡故障相互独立、泊松到达；
//   · 一次故障占用一个备份组（g 张），固定 T 之后整组归还，维修可以并行；
//   · 每个域配相同的组数，备卡只在本域用，不跨域借；
//   · 不含交换机 / 供电这类整域共因故障，不含备卡自身故障、激活失败、维修排队。
// 占用组数 X(t) = A(t) − A(t−T)，A 是本域的故障到达过程；配 s 组时 X(t) > s 即短缺。
// 这里算的是"观察期内任何一个域都没有出现过短缺"的概率，不是训练可用度。
//
// 出处：《备份卡策略分析报告》（2026-12-08）的推导；2026-12-09 独立复算并用事件仿真核对。
// 和报告的一处差别：二阶矩用精确积分（报告用的是它的解析上界），所以这里的上界略紧。

export interface SpareParams {
  /** 主训练卡总数 N。 */
  cards: number;
  /** 一个备份域的主卡数 K。 */
  domain: number;
  /** 每张卡每天的故障次数 λ₀。 */
  ratePerCardDay: number;
  /** 一次故障占用的备卡数 g（替换粒度）。 */
  group: number;
  /** 从占用到归还的时间 T（天）。 */
  holdDays: number;
  /** 保障时间 H（天）。 */
  horizonDays: number;
  /** 目标：全程无短缺的概率。 */
  target: number;
}

export interface SpareEval {
  groups: number;          // 每域备份组数 s
  domains: number;         // 域数 M = N / K
  mu: number;              // 单域任意时刻的平均在修组数 λ₀KT
  windowSafe: number;      // 长度为 T 的窗口内全群无短缺的概率（精确）
  pointRisk: number;       // 任意一个时刻全群有域短缺的概率
  upPerDay: number;        // 全群每天"从刚好用完到短缺"的次数（稳态强度）
  expectedUp: number;      // 观察期内这种次数的期望
  lowerUnion: number;      // 下界：各窗口的联合界
  lowerCross: number;      // 下界：初始短缺 + 期内上穿次数
  upperAlt: number;        // 上界：隔一个取一个的独立窗口
  upperPair: number;       // 上界：二阶（Bonferroni）
  lower: number; upper: number;
  exact: boolean;          // 保障时间等于占用时间时上下界重合
}

export interface SpareSizing {
  groups: number;          // 保证达标的最少组数
  proven: boolean;         // 少一组是否已证明不达标（是，则 groups 就是最小值）
  sel: SpareEval; less: SpareEval | null;
  domains: number;
  domainSpares: number;    // 每域备卡 g·s
  totalSpares: number;     // 全群备卡 M·g·s
  ratio: number;           // 备卡 / 主卡
  meanOccupied: number;    // 平均被维修占用的备卡数（不考虑库存上限）
}

export const fitToPerDay = (fit: number) => fit * 24e-9;
export const perDayToFit = (rate: number) => rate / 24e-9;

function poisson(mu: number, n: number): number[] { const p = [Math.exp(-mu)]; for (let i = 1; i <= n; i++) p.push((p[i - 1] * mu) / i); return p; }
const LF: number[] = [0];
const lnFact = (n: number) => { while (LF.length <= n) LF.push(LF[LF.length - 1] + Math.log(LF.length)); return LF[n]; };
const lnC = (n: number, k: number) => lnFact(n) - lnFact(k) - lnFact(n - k);

/** 单域、观察窗 = 占用时间 T 时出现过短缺的概率（精确）。i 是窗口开始时在修的组数，j 是窗口内新增的故障数。 */
export function windowRisk(mu: number, s: number): { q: number; tail: number; ps: number } {
  const n = Math.max(2 * s + 2, Math.ceil(mu + 12 * Math.sqrt(mu) + 40)), p = poisson(mu, n);
  let tail = 0; for (let i = n; i > s; i--) tail += p[i];
  let q = 2 * tail - tail * tail;                                      // 开始或结束时已经超额
  for (let i = 0; i <= s; i++) for (let j = s + 1 - i; j <= s; j++) if (j >= 0) q += p[i] * p[j] * Math.exp(lnC(i + j, s + 1) - lnC(i + j, i));   // 两端都没超，中途越界
  return { q: Math.min(1, q), tail, ps: p[s] };
}

/** 同一个域里两次上穿的二阶矩 E[C(C−1)]/2。t₁ 上穿时在修的 s 组各以 τ/T 的概率在 τ 内归还；要在 t₂ 前回到 s 组，需要"归还数 − 新到达数 = 1"。 */
function pairSameDomain(lam: number, T: number, s: number, H: number): number {
  const ps = poisson(lam * T, s)[s], nu = lam * ps, a = Math.min(H, T), n = 2000, h = a / n;
  let sum = 0;
  if (s > 0) for (let k = 0; k <= n; k++) {
    const tau = k * h, x = Math.min(tau / T, 1), m = lam * tau;
    let pa = Math.exp(-m), pr = 0;                                     // pa = Pr{期间新到达 = d − 1}
    for (let d = 1; d <= s; d++) { pr += Math.exp(lnC(s, d)) * Math.pow(x, d) * Math.pow(1 - x, s - d) * pa; pa = (pa * m) / d; }
    sum += (k === 0 || k === n ? 1 : k % 2 ? 4 : 2) * (H - tau) * lam * lam * ps * pr;
  }
  return (sum * h) / 3 + (H > T ? (nu * nu * (H - T) * (H - T)) / 2 : 0);   // 间隔 ≥ T 时两次上穿相互独立
}

function core(p: SpareParams, s: number) {
  const M = p.cards / p.domain, lam = p.domain * p.ratePerCardDay, T = p.holdDays, H = p.horizonDays, mu = lam * T;
  const { q, tail, ps } = windowRisk(mu, s);
  const windowSafe = Math.exp(M * Math.log1p(-q)), pointRisk = -Math.expm1(M * Math.log1p(-tail)), upPerDay = M * lam * ps, expectedUp = H * upPerDay;
  const windows = Math.max(1, Math.ceil(H / T - 1e-9));
  const lowerUnion = 1 - windows * (1 - windowSafe), lowerCross = 1 - pointRisk - expectedUp;
  return { M, lam, T, H, mu, ps, windowSafe, pointRisk, upPerDay, expectedUp, lowerUnion, lowerCross, lower: Math.max(0, lowerUnion, lowerCross) };
}

/** 每域配 s 组时，全程无短缺概率的上下界。 */
export function evalSpare(p: SpareParams, s: number): SpareEval {
  const c = core(p, s), { M, lam, T, H } = c;
  const exact = Math.abs(H - T) <= 1e-9 * T;
  const nAlt = H >= T * (1 - 1e-9) ? Math.floor((H / T - 1) / 2 + 1e-9) + 1 : 0;       // 第 0、2、4… 个窗口互不重叠，相互独立
  const upperAlt = nAlt ? Math.pow(c.windowSafe, nAlt) : 1;
  const pair = M * pairSameDomain(lam, T, s, H) + ((M * (M - 1)) / 2) * Math.pow(H * lam * c.ps, 2);
  const upperPair = 1 - Math.max(0, c.expectedUp - pair);
  const upper = exact ? c.windowSafe : Math.min(1 - c.pointRisk, upperAlt, upperPair), lower = exact ? c.windowSafe : Math.min(c.lower, upper);
  return { groups: s, domains: M, mu: c.mu, windowSafe: c.windowSafe, pointRisk: c.pointRisk, upPerDay: c.upPerDay, expectedUp: c.expectedUp, lowerUnion: c.lowerUnion, lowerCross: c.lowerCross, upperAlt, upperPair, lower, upper, exact };
}

/** 保证达标的最少组数；再看少一组是不是已经证明不达标。 */
export function sizeSpare(p: SpareParams, maxGroups = 200): SpareSizing {
  let s = 0; while (s < maxGroups && core(p, s).lower < p.target) s++;
  const sel = evalSpare(p, s), less = s > 0 ? evalSpare(p, s - 1) : null, M = p.cards / p.domain;
  return { groups: s, proven: !less || less.upper < p.target, sel, less, domains: M, domainSpares: p.group * s, totalSpares: M * p.group * s, ratio: (p.group * s) / p.domain, meanOccupied: p.cards * p.ratePerCardDay * p.holdDays * p.group };
}

// ---------- 工作台页签用的参数 ----------
export interface SpareUi {
  supernodes: number;        // 集群规模：超节点个数，每个 1,024 张卡
  domain: number;            // 备份域的主卡数
  fit: number | null;        // 每卡故障率（FIT）；null = 取故障模式库的合计
  group: number;
  holdHours: number;
  horizonDays: number;
  target: number;
  // 以下是多指标评估（sparing.ts）用的：倒换方式和恢复
  onShort: 'block' | 'shrink';   // 备卡不够时：任务停下来等 / 降配继续跑
  shrinkCards: number;           // 降配时每个没有备卡顶上的故障让任务少用几张卡
  detectS: number;               // 从故障发生到叫停任务（秒）
  activateS: number;             // 备卡平时跑可抢占作业时，每次故障多等的回收时间（秒）
  standby: number;               // 热备域（整域备份）个数
  domainMtbfH: number | null;    // 整域共因故障的平均间隔（小时 / 域）；null = 不考虑
  domainHoldH: number;           // 整域故障的修复时间（小时）
}
export const SPARE_DEFAULTS: SpareUi = { supernodes: 64, domain: 1024, fit: null, group: 8, holdHours: 24, horizonDays: 365, target: 0.999, onShort: 'block', shrinkCards: 64, detectS: 60, activateS: 0, standby: 0, domainMtbfH: null, domainHoldH: 24 };
export const CARDS_PER_SUPERNODE = 1024;
export const spareParams = (u: SpareUi, libraryFit: number): SpareParams => ({ cards: u.supernodes * CARDS_PER_SUPERNODE, domain: u.domain, ratePerCardDay: fitToPerDay(u.fit ?? libraryFit), group: u.group, holdDays: u.holdHours / 24, horizonDays: u.horizonDays, target: u.target });
