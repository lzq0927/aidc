// NPU 频率聚类：所有卡一起降，还是个别卡掉队
import { describe, expect, it } from 'vitest';
import { CLUSTER_EPS, clusterFreq, dropStats, measuredFreq, npuDelay, npuDeviation, npuSeries } from '../../src/sim/cluster.ts';

const sample = (limitOf: (i: number) => number, n = 1024) => Float32Array.from({ length: n }, (_, i) => measuredFreq(limitOf(i), i));

describe('每张卡的个体差异', () => {
  it('范围在 −1 到 1 之间，同一张卡每次相同，平均接近 0', () => {
    const d = Array.from({ length: 4096 }, (_, i) => npuDeviation(i));
    expect(Math.min(...d)).toBeGreaterThanOrEqual(-1); expect(Math.max(...d)).toBeLessThanOrEqual(1);
    expect(npuDeviation(123)).toBe(npuDeviation(123));
    expect(Math.abs(d.reduce((a, b) => a + b, 0) / d.length)).toBeLessThan(0.03);
  });
  it('不限频时贴着额定频率，不超过 100%；限频时围着上限散开约 ±1.8%；中间平滑过渡', () => {
    const full = sample(() => 1), capped = sample(() => 0.7);
    expect(Math.max(...full)).toBeLessThanOrEqual(1); expect(Math.min(...full)).toBeGreaterThan(0.99);
    expect(Math.min(...capped)).toBeGreaterThan(0.7 * 0.981); expect(Math.max(...capped)).toBeLessThan(0.7 * 1.019);
    for (const i of [1, 77, 500]) for (let l = 1; l > 0.7; l -= 0.01) expect(Math.abs(measuredFreq(l, i) - measuredFreq(l - 0.01, i))).toBeLessThan(0.02);   // 没有跳变
  });
  it('限频生效的时刻：同一个节点的 8 张卡几乎同时，节点之间前后差 1 秒以内', () => {
    const d = Array.from({ length: 1024 }, (_, i) => npuDelay(i));
    expect(Math.max(...d) - Math.min(...d)).toBeLessThan(1.2); expect(Math.max(...d) - Math.min(...d)).toBeGreaterThan(0.8);
    for (let n = 0; n < 128; n++) { const g = d.slice(n * 8, n * 8 + 8); expect(Math.max(...g) - Math.min(...g)).toBeLessThan(0.16); }
  });
});

describe('聚类', () => {
  it('正常：1 类，中心在额定频率附近', () => {
    const c = clusterFreq(sample(() => 1));
    expect(c.groups).toHaveLength(1); expect(c.verdict).toBe('normal'); expect(c.groups[0].center).toBeGreaterThan(0.99); expect(c.n).toBe(1024);
  });
  it('功率封顶到 70%：还是 1 类，但整体偏低 —— 整体同步降频', () => {
    const c = clusterFreq(sample(() => 0.7));
    expect(c.groups).toHaveLength(1); expect(c.verdict).toBe('uniform');
    expect(c.groups[0].center).toBeCloseTo(0.7, 2); expect(c.spread).toBeLessThan(CLUSTER_EPS); expect(c.groups[0].n).toBe(1024);
  });
  it('一个节点的 8 张卡掉到 60%：分出 2 类，少数偏低 —— 个别掉队', () => {
    const c = clusterFreq(sample((i) => (i >= 64 && i < 72 ? 0.6 : 1)));
    expect(c.groups.map((g) => g.n)).toEqual([8, 1016]); expect(c.verdict).toBe('outliers');
    expect(c.groups[0].center).toBeCloseTo(0.6, 2);
  });
  it('4 个机柜降到 70%，其余正常：分出 2 类，偏低的不是少数 —— 成片降频', () => {
    const c = clusterFreq(sample((i) => (i < 256 ? 0.7 : 1)));
    expect(c.groups.map((g) => g.n)).toEqual([256, 768]); expect(c.verdict).toBe('split');
  });
  it('掉电或被隔离的卡（NaN）不参与', () => {
    const v = sample(() => 0.7); for (let i = 0; i < 64; i++) v[i] = NaN;
    const c = clusterFreq(v);
    expect(c.n).toBe(960); expect(c.verdict).toBe('uniform');
    expect(clusterFreq(new Float32Array(8).fill(NaN))).toMatchObject({ n: 0, groups: [], verdict: 'normal' });
  });
  it('相差不超过 3 个点归为一类，超过就分开', () => {
    expect(clusterFreq([0.7, 0.72, 0.74, 0.76]).groups).toHaveLength(1);       // 相邻都只差 2 个点：连成一类
    expect(clusterFreq([0.7, 0.71, 0.75, 0.76]).groups).toHaveLength(2);       // 中间断开 4 个点
  });
  it('同样的输入得到同样的结果；输入顺序不影响', () => {
    const v = Array.from(sample((i) => (i % 97 === 0 ? 0.6 : 0.7)));
    expect(clusterFreq(v)).toEqual(clusterFreq([...v].reverse()));
  });
});

describe('每张卡的频率采样', () => {
  // 超节点的频率上限：10 秒时开始，1 秒内从 100% 降到 70%
  const trace = { t: [0, 10, 11, 40], f: [1, 1, 0.7, 0.7] }, ones = new Float32Array(1024).fill(1);
  const s = npuSeries(trace, ones, 0, 2, 40);

  it('从 t0 到 t1 每 0.5 秒一个点，最后一个点正好在 t1', () => {
    expect(s.k).toBe(77); expect(s.n).toBe(1024); expect(s.t[0]).toBeCloseTo(2, 5); expect(s.t[s.k - 1]).toBeCloseTo(40, 5); expect(s.t[1] - s.t[0]).toBeCloseTo(0.5, 5);
  });
  it('每张卡都从 100% 附近降到 70% 附近，中途不回升超过读数抖动', () => {
    for (let i = 0; i < s.n; i++) {
      const row = s.f.subarray(i * s.k, (i + 1) * s.k);
      expect(row[0]).toBeGreaterThan(0.985); expect(row[s.k - 1]).toBeGreaterThan(0.68); expect(row[s.k - 1]).toBeLessThan(0.72);
      for (let j = 1; j < s.k; j++) expect(row[j] - row[j - 1]).toBeLessThan(0.01);
    }
  });
  it('各卡降到一半的时刻前后差不到 2 秒；统计给出降之前和现在的平均值', () => {
    const d = dropStats(s)!;
    expect(d.from).toBeGreaterThan(0.99); expect(d.to).toBeCloseTo(0.7, 2); expect(d.within).toBeGreaterThan(0.4); expect(d.within).toBeLessThan(2);
  });
  it('没有下降时不给统计；掉电或被隔离的卡整行是空值', () => {
    expect(dropStats(npuSeries({ t: [0, 40], f: [1, 1] }, ones, 0, 2, 40))).toBeNull();
    const r = new Float32Array(16).fill(1); r[3] = NaN;
    const q = npuSeries(trace, r, 0, 2, 40);
    expect(Array.from(q.f.subarray(3 * q.k, 4 * q.k)).every((v) => Number.isNaN(v))).toBe(true);
  });
  it('亚健康的卡（比例低于 1）始终比别的卡低', () => {
    const r = new Float32Array(16).fill(1); r[5] = 0.6;
    const q = npuSeries({ t: [0, 40], f: [1, 1] }, r, 0, 2, 40);
    expect(q.f[5 * q.k + q.k - 1]).toBeLessThan(0.62); expect(q.f[4 * q.k + q.k - 1]).toBeGreaterThan(0.98);
  });
  it('同样的输入得到同样的采样', () => expect(Array.from(npuSeries(trace, ones, 3, 2, 40).f)).toEqual(Array.from(npuSeries(trace, ones, 3, 2, 40).f)));
});
