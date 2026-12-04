// NPU 频率聚类：所有卡一起降，还是个别卡掉队
import { describe, expect, it } from 'vitest';
import { CLUSTER_EPS, clusterFreq, measuredFreq, npuDeviation } from '../../src/sim/cluster.ts';

const sample = (limitOf: (i: number) => number, n = 1024) => Float32Array.from({ length: n }, (_, i) => measuredFreq(limitOf(i), i));

describe('每张卡的个体差异', () => {
  it('范围在 −1 到 1 之间，同一张卡每次相同，平均接近 0', () => {
    const d = Array.from({ length: 4096 }, (_, i) => npuDeviation(i));
    expect(Math.min(...d)).toBeGreaterThanOrEqual(-1); expect(Math.max(...d)).toBeLessThanOrEqual(1);
    expect(npuDeviation(123)).toBe(npuDeviation(123));
    expect(Math.abs(d.reduce((a, b) => a + b, 0) / d.length)).toBeLessThan(0.03);
  });
  it('不限频时贴着额定频率，不超过 100%；限频时围着上限散开约 ±2%', () => {
    const full = sample(() => 1), capped = sample(() => 0.7);
    expect(Math.max(...full)).toBeLessThanOrEqual(1); expect(Math.min(...full)).toBeGreaterThan(0.99);
    expect(Math.min(...capped)).toBeGreaterThan(0.7 * 0.979); expect(Math.max(...capped)).toBeLessThan(0.7 * 1.021);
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
