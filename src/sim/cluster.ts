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
  const h = (x: number) => { let t = (x + 0x6d2b79f5) | 0; t = Math.imul(t ^ (t >>> 15), 1 | t); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return h(index * 2 + 1) + h(index * 2 + 2) - 1;
}

/**
 * 一张卡实测到的频率。limit 是下发给它的频率上限（1 = 不限）。
 * 不限频时各卡都贴着额定频率，差异很小；被功率封顶压住时，各卡的负载和温度不同，落点会散开一些。
 */
export function measuredFreq(limit: number, index: number): number {
  if (!(limit > 0)) return 0;
  const d = npuDeviation(index);
  return limit >= 0.98 ? limit * (1 - 0.008 * Math.abs(d)) : limit * (1 + 0.02 * d);
}
