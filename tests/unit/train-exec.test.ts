// 微型 Transformer 执行器本身对不对：梯度要和数值微分对得上，loss 要真的降，DP 多卡要等价于单卡。
import { describe, expect, it } from 'vitest';
import { ADAM, TINY, adamw, initParams, layout, lossAndGrad, rng, shard, type ModelCfg } from '../../src/sim/train/exec.ts';

const SMALL: ModelCfg = { V: 16, D: 16, H: 2, F: 24, L: 1, S: 4, B: 2 };

describe('微型 Transformer 执行器', () => {
  it('解析梯度和数值微分一致（中心差分）', () => {
    const c = SMALL, P = initParams(c, 3), { size } = layout(c), G = new Float64Array(size), tk = shard(c, 0, 0);
    const l0 = lossAndGrad(c, P, tk, G);
    expect(Number.isFinite(l0)).toBe(true);
    const r = rng(11);
    let worst = 0;
    for (let n = 0; n < 24; n++) {
      const i = Math.floor(r() * size), h = 1e-6, old = P[i];
      P[i] = old + h; const lp = lossAndGrad(c, P, tk, new Float64Array(size));
      P[i] = old - h; const lm = lossAndGrad(c, P, tk, new Float64Array(size));
      P[i] = old;
      const num = (lp - lm) / (2 * h);
      worst = Math.max(worst, Math.abs(num - G[i]) / Math.max(1e-7, Math.abs(num) + Math.abs(G[i])));
    }
    expect(worst).toBeLessThan(1e-4);
  });

  it('训练 40 步，loss 明显下降', () => {
    const c = TINY, P = initParams(c, 1), { size } = layout(c);
    const M = new Float64Array(size), V = new Float64Array(size), G = new Float64Array(size);
    let first = 0, last = 0;
    for (let s = 1; s <= 40; s++) { G.fill(0); const l = lossAndGrad(c, P, shard(c, s, 0), G); if (s === 1) first = l; last = l; adamw(P, G, M, V, s); }
    expect(first).toBeGreaterThan(3);         // 16..64 词表随机初始化，初始 loss 约 ln(V)
    expect(last).toBeLessThan(first * 0.7);
  });

  it('同一个种子重放，结果按位一致', () => {
    const c = SMALL;
    const run = () => { const P = initParams(c, 5), { size } = layout(c), M = new Float64Array(size), V = new Float64Array(size), G = new Float64Array(size);
      for (let s = 1; s <= 6; s++) { G.fill(0); lossAndGrad(c, P, shard(c, s, 0), G); adamw(P, G, M, V, s); } return Array.from(P); };
    expect(run()).toEqual(run());
  });

  it('4 个 DP rank 跑同一份数据，等价于单卡（梯度 AllReduce 求平均）', () => {
    const c = SMALL, { size } = layout(c);
    const solo = initParams(c, 7), Ms = new Float64Array(size), Vs = new Float64Array(size), Gs = new Float64Array(size);
    const multi = Array.from({ length: 4 }, () => ({ P: Float64Array.from(initParams(c, 7)), M: new Float64Array(size), V: new Float64Array(size), G: new Float64Array(size) }));
    for (let s = 1; s <= 5; s++) {
      Gs.fill(0); lossAndGrad(c, solo, shard(c, s, 0), Gs); adamw(solo, Gs, Ms, Vs, s, ADAM);
      const sum = new Float64Array(size);
      for (const r of multi) { r.G.fill(0); lossAndGrad(c, r.P, shard(c, s, 0), r.G); for (let i = 0; i < size; i++) sum[i] += r.G[i]; }
      for (let i = 0; i < size; i++) sum[i] /= multi.length;
      for (const r of multi) { r.G.set(sum); adamw(r.P, r.G, r.M, r.V, s, ADAM); }
    }
    for (const r of multi) for (let i = 0; i < size; i += 97) expect(r.P[i]).toBeCloseTo(solo[i], 12);
  });

  it('不同 rank 拿到的是不同的数据片', () => {
    const a = shard(TINY, 3, 0), b = shard(TINY, 3, 1);
    expect(Array.from(a)).not.toEqual(Array.from(b));
    expect(Array.from(shard(TINY, 3, 1))).toEqual(Array.from(b));   // 重放一致
  });
});
