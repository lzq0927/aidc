// 按频率对一个超节点里的 NPU 聚类，判断"变慢"是所有卡一起降，还是个别卡掉队。
// 两种情况的处理方式不同：个别掉队可以隔离那几个节点；所有卡一起降说明原因在公共的供电或冷却上，隔离解决不了，只能把任务整体迁走。
//
// 方法：一维的间隙聚类（等价于距离阈值为 eps 的单链接聚类）——把频率从低到高排开，相邻两张卡相差超过 eps 就在那里断开。
// 不预设分几类，结果只取决于数据本身；同样的输入得到同样的输出。

export interface Group { center: number; n: number; min: number; max: number }
export type Verdict =
  | 'normal'      // 只有一类，中心在额定频率附近
  | 'uniform'     // 只有一类，但整体低于额定：所有卡同步降频
  | 'outliers'    // 多数正常，少数偏低：个别掉队
  | 'split';      // 分成几类且偏低的不是少数：成片降频（例如部分机柜）
export interface Clustering {
  groups: Group[];          // 按中心从低到高
  n: number;                // 参与聚类的卡数（掉电、被隔离的不算）
  verdict: Verdict;
  spread: number;           // 最大的一类里，最高和最低相差多少
}

export const CLUSTER_EPS = 0.03;        // 相差 3 个百分点以内归为一类
export const NORMAL_FLOOR = 0.95;       // 一类的中心不低于额定的 95% 算正常
export const OUTLIER_SHARE = 0.1;       // 偏低的卡不超过十分之一算"个别"

/** values：每张卡的频率，占额定频率的比例；NaN 表示这张卡不参与（掉电或已隔离）。 */
export function clusterFreq(values: ArrayLike<number>, eps = CLUSTER_EPS): Clustering {
  const v: number[] = [];
  for (let i = 0; i < values.length; i++) if (Number.isFinite(values[i])) v.push(values[i]);
  v.sort((a, b) => a - b);
  const groups: Group[] = [];
  let start = 0;
  for (let i = 1; i <= v.length; i++) {
    if (i < v.length && v[i] - v[i - 1] <= eps) continue;
    let sum = 0; for (let k = start; k < i; k++) sum += v[k];
    groups.push({ center: sum / (i - start), n: i - start, min: v[start], max: v[i - 1] });
    start = i;
  }
  const n = v.length;
  if (!n) return { groups: [], n: 0, verdict: 'normal', spread: 0 };
  const big = groups.reduce((a, b) => (b.n > a.n ? b : a));
  const low = groups.filter((g) => g.center < NORMAL_FLOOR).reduce((s, g) => s + g.n, 0);
  const verdict: Verdict = groups.length === 1 ? (big.center >= NORMAL_FLOOR ? 'normal' : 'uniform')
    : low === 0 ? 'normal' : low / n <= OUTLIER_SHARE ? 'outliers' : 'split';
  return { groups, n, verdict, spread: big.max - big.min };
}

/** 每张卡固定的个体差异，范围 −1 … 1，中间多两头少。同一张卡每次取到的值相同（不占用仿真的随机数序列）。 */
export function npuDeviation(index: number): number {
  return hash(index * 2 + 1) + hash(index * 2 + 2) - 1;
}

const hash = (x: number) => { let t = (x + 0x6d2b79f5) | 0; t = Math.imul(t ^ (t >>> 15), 1 | t); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/**
 * 一张卡实测到的频率。limit 是下发给它的频率上限（1 = 不限）。
 * 不限频时各卡都贴着额定频率，差异很小；被功率封顶压住时，各卡的负载和温度不同，落点围着上限散开约 ±1.8%。两种情况之间平滑过渡。
 */
export function measuredFreq(limit: number, index: number): number {
  if (!(limit > 0)) return 0;
  const d = npuDeviation(index), k = Math.max(0, Math.min(1, (1 - limit) / 0.05));   // k：0 = 贴着额定，1 = 被压住
  return Math.min(1, limit * (1 - 0.008 * Math.abs(d) * (1 - k) + 0.018 * d * k));
}

/**
 * 限频指令到这张卡生效，比整个超节点的平均时刻早或晚多少秒。
 * 指令经每个节点的管理控制器下发，同一个节点的 8 张卡几乎同时生效，节点之间前后差一秒以内。
 */
export function npuDelay(index: number): number {
  return (hash((index >> 3) * 7 + 3) - 0.5) * 1.0 + (hash(index * 5 + 11) - 0.5) * 0.16;
}

export interface FreqTrace { t: ArrayLike<number>; f: ArrayLike<number> }   // 超节点的频率上限随时间的变化（f 是占额定的比例）
export interface NpuSeries { t: Float32Array; f: Float32Array; n: number; k: number }   // f 按卡排列：第 i 张卡第 j 个采样在 f[i * k + j]

/**
 * 每张卡在一段时间里的频率采样（每 step 秒一次，从 t0 到 t1）。
 * trace：超节点的频率上限怎么变的；ratio：每张卡现在的频率相对超节点平均值的比例（亚健康的卡低于 1，掉电或被隔离的是 NaN）。
 * 每张卡跟着 trace 走，但各自早晚一点（npuDelay），落点各有差异（measuredFreq），每次采样再带 ±0.3% 的读数抖动。
 */
export function npuSeries(trace: FreqTrace, ratio: ArrayLike<number>, seq: number, t0: number, t1: number, step = 0.5): NpuSeries {
  const k = Math.max(2, Math.round((t1 - t0) / step) + 1), n = ratio.length, t = new Float32Array(k), f = new Float32Array(n * k).fill(NaN);
  for (let j = 0; j < k; j++) t[j] = t1 - (k - 1 - j) * step;
  const m = trace.t.length;
  const at = (x: number) => {   // trace 在时刻 x 的值，线性插值，两头取端点
    if (!m) return 1; if (x <= trace.t[0]) return trace.f[0]; if (x >= trace.t[m - 1]) return trace.f[m - 1];
    let lo = 0, hi = m - 1; while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (trace.t[mid] <= x) lo = mid; else hi = mid; }
    const a = trace.t[lo], b = trace.t[hi]; return trace.f[lo] + (trace.f[hi] - trace.f[lo]) * (b > a ? (x - a) / (b - a) : 0);
  };
  for (let i = 0; i < n; i++) {
    const r = ratio[i]; if (!(r > 0)) continue;
    const id = seq * 1024 + i, d = npuDelay(id);
    for (let j = 0; j < k; j++) f[i * k + j] = Math.min(1, measuredFreq(Math.min(1, r * at(t[j] - d)), id) * (1 + 0.006 * (hash(id * 131 + j * 17 + 5) - 0.5)));
  }
  return { t, f, n, k };
}

/**
 * 从采样里看"是不是一起降下来的"：降之前在多少（from）、现在在多少（to）、各卡降到一半的时刻前后差多少秒（within）。
 * 没有明显下降（不到 5 个点）时返回 null。
 */
export function dropStats(s: NpuSeries): { from: number; to: number; within: number } | null {
  let a = 0, b = 0, c = 0; const cross: number[] = [];
  for (let i = 0; i < s.n; i++) {
    const v0 = s.f[i * s.k], v1 = s.f[i * s.k + s.k - 1]; if (!(v0 > 0) || !(v1 > 0)) continue;
    a += v0; b += v1; c++;
    const half = (v0 + v1) / 2; if (v0 - v1 < 0.05) continue;
    for (let j = 1; j < s.k; j++) if (s.f[i * s.k + j] <= half) { cross.push(s.t[j]); break; }
  }
  if (!c || a / c - b / c < 0.05 || !cross.length) return null;
  cross.sort((x, y) => x - y);
  return { from: a / c, to: b / c, within: cross[cross.length - 1] - cross[0] };
}
