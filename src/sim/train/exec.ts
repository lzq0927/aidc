// 真正算起来的微型 Transformer：前向、反向、AdamW 全是实打实的浮点运算，多个 DP rank 真的做梯度 AllReduce。
// 为什么要真算：故障注入（HBM 比特翻转、梯度被污染、rank 掉线）直接改的就是下面这些数组里的数，
// 恢复做得对不对，可以拿恢复后的参数和"没出故障那一遍"按位比对，而不是让界面上写一句"已恢复"。
// 规模是刻意做小的（几万个参数），目标规模任务的时间由 ops.ts 的算子模型给，两层分开。

export interface ModelCfg {
  V: number;   // 词表
  D: number;   // 隐藏维
  H: number;   // 注意力头数
  F: number;   // FFN 中间维
  L: number;   // 层数
  S: number;   // 序列长度
  B: number;   // 每个 rank 一步的样本数
}

/** 单测和界面演示用的规模：参数约 2 万个，一步不到 1 毫秒。 */
export const TINY: ModelCfg = { V: 64, D: 32, H: 4, F: 64, L: 2, S: 8, B: 4 };

export interface ParamRef { name: string; off: number; n: number; rows: number; cols: number }

/** 参数在一块连续缓冲里的布局。真机上参数也是一块连续显存，副本修复、按位比对、比特翻转都按偏移来。 */
export function layout(c: ModelCfg): { refs: ParamRef[]; size: number } {
  const refs: ParamRef[] = [];
  let off = 0;
  const add = (name: string, rows: number, cols: number) => { refs.push({ name, off, n: rows * cols, rows, cols }); off += rows * cols; };
  add('emb', c.V, c.D);
  for (let l = 0; l < c.L; l++) {
    add(`l${l}.norm1`, 1, c.D);
    for (const w of ['wq', 'wk', 'wv', 'wo']) add(`l${l}.${w}`, c.D, c.D);
    add(`l${l}.norm2`, 1, c.D);
    add(`l${l}.w1`, c.D, c.F); add(`l${l}.w3`, c.D, c.F); add(`l${l}.w2`, c.F, c.D);
  }
  add('normf', 1, c.D);
  return { refs, size: off };
}

/** 确定性随机数（xorshift128+ 的简化版）：同一个种子在任何机器上都给同一串数，便于按位比对。 */
export function rng(seed: number) {
  let s = (seed >>> 0) || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}

export function initParams(c: ModelCfg, seed = 1): Float64Array {
  const { refs, size } = layout(c), P = new Float64Array(size), r = rng(seed);
  for (const p of refs) {
    if (p.name.includes('norm')) { P.fill(1, p.off, p.off + p.n); continue; }
    const sd = Math.sqrt(2 / (p.rows + p.cols));
    for (let i = 0; i < p.n; i++) P[p.off + i] = (r() * 2 - 1) * sd * 1.732;
  }
  return P;
}

// ---------- 小算子 ----------
const EPS = 1e-6;
/** C[m,n] = A[m,k] · B[k,n] */
function mm(A: Float64Array, ao: number, B: Float64Array, bo: number, C: Float64Array, co: number, m: number, k: number, n: number) {
  for (let i = 0; i < m; i++) for (let j = 0; j < n; j++) { let s = 0; for (let t = 0; t < k; t++) s += A[ao + i * k + t] * B[bo + t * n + j]; C[co + i * n + j] = s; }
}
/** C[m,n] += A[m,k] · B[k,n] */
function mmAdd(A: Float64Array, ao: number, B: Float64Array, bo: number, C: Float64Array, co: number, m: number, k: number, n: number) {
  for (let i = 0; i < m; i++) for (let j = 0; j < n; j++) { let s = 0; for (let t = 0; t < k; t++) s += A[ao + i * k + t] * B[bo + t * n + j]; C[co + i * n + j] += s; }
}
/** C[m,n] += Aᵀ[m,k] · B[k,n]，A 实际存成 [k,m] */
function mmAddTA(A: Float64Array, ao: number, B: Float64Array, bo: number, C: Float64Array, co: number, m: number, k: number, n: number) {
  for (let i = 0; i < m; i++) for (let j = 0; j < n; j++) { let s = 0; for (let t = 0; t < k; t++) s += A[ao + t * m + i] * B[bo + t * n + j]; C[co + i * n + j] += s; }
}
/** C[m,k] += A[m,n] · Bᵀ[n,k]，B 实际存成 [k,n] */
function mmAddTB(A: Float64Array, ao: number, B: Float64Array, bo: number, C: Float64Array, co: number, m: number, n: number, k: number) {
  for (let i = 0; i < m; i++) for (let j = 0; j < k; j++) { let s = 0; for (let t = 0; t < n; t++) s += A[ao + i * n + t] * B[bo + j * n + t]; C[co + i * k + j] += s; }
}
const sig = (x: number) => 1 / (1 + Math.exp(-x));

/** 一步的中间结果。真机上这些就是显存里的激活值，反向要用到。 */
interface Act {
  x: Float64Array[];        // 每层入口的残差流 [L+1][BS,D]
  n1: Float64Array[]; r1: Float64Array[];
  q: Float64Array[]; k: Float64Array[]; v: Float64Array[]; p: Float64Array[]; ctx: Float64Array[];
  xa: Float64Array[];       // attention 之后的残差 [L][BS,D]
  n2: Float64Array[]; r2: Float64Array[];
  a: Float64Array[]; b: Float64Array[]; s: Float64Array[];
  hf: Float64Array; rf: Float64Array; prob: Float64Array;
}

/**
 * 跑一步前向 + 反向。tokens 是 [B, S+1]：前 S 个是输入，后 S 个是标签。
 * 返回这一步的平均交叉熵损失；梯度累加进 G（调用前请自行清零）。
 */
export function lossAndGrad(c: ModelCfg, P: Float64Array, tokens: Int32Array, G: Float64Array): number {
  const { refs } = layout(c), R: Record<string, ParamRef> = {};
  for (const p of refs) R[p.name] = p;
  const { D, H, F, L, S, B, V } = c, BS = B * S, dh = D / H, scale = 1 / Math.sqrt(dh);
  const A: Act = { x: [], n1: [], r1: [], q: [], k: [], v: [], p: [], ctx: [], xa: [], n2: [], r2: [], a: [], b: [], s: [], hf: new Float64Array(BS * D), rf: new Float64Array(BS), prob: new Float64Array(BS * V) };

  // --- 前向 ---
  const x0 = new Float64Array(BS * D);
  for (let i = 0; i < BS; i++) { const t = tokens[Math.floor(i / S) * (S + 1) + (i % S)]; for (let d = 0; d < D; d++) x0[i * D + d] = P[R.emb.off + t * D + d]; }
  A.x.push(x0);
  for (let l = 0; l < L; l++) {
    const xin = A.x[l], n1 = new Float64Array(BS * D), r1 = new Float64Array(BS);
    for (let i = 0; i < BS; i++) {
      let ss = 0; for (let d = 0; d < D; d++) ss += xin[i * D + d] ** 2;
      const rm = Math.sqrt(ss / D + EPS); r1[i] = rm;
      for (let d = 0; d < D; d++) n1[i * D + d] = (xin[i * D + d] / rm) * P[R[`l${l}.norm1`].off + d];
    }
    const q = new Float64Array(BS * D), k = new Float64Array(BS * D), v = new Float64Array(BS * D);
    mm(n1, 0, P, R[`l${l}.wq`].off, q, 0, BS, D, D);
    mm(n1, 0, P, R[`l${l}.wk`].off, k, 0, BS, D, D);
    mm(n1, 0, P, R[`l${l}.wv`].off, v, 0, BS, D, D);
    const p = new Float64Array(B * H * S * S), ctx = new Float64Array(BS * D);
    for (let b = 0; b < B; b++) for (let h = 0; h < H; h++) for (let i = 0; i < S; i++) {
      const base = ((b * H + h) * S + i) * S, qi = (b * S + i) * D + h * dh;
      let mx = -Infinity;
      for (let j = 0; j <= i; j++) { let s2 = 0; const kj = (b * S + j) * D + h * dh; for (let t = 0; t < dh; t++) s2 += q[qi + t] * k[kj + t]; p[base + j] = s2 * scale; if (p[base + j] > mx) mx = p[base + j]; }
      let sum = 0; for (let j = 0; j <= i; j++) { p[base + j] = Math.exp(p[base + j] - mx); sum += p[base + j]; }
      for (let j = 0; j <= i; j++) p[base + j] /= sum;
      const ci = (b * S + i) * D + h * dh;
      for (let j = 0; j <= i; j++) { const vj = (b * S + j) * D + h * dh, w = p[base + j]; for (let t = 0; t < dh; t++) ctx[ci + t] += w * v[vj + t]; }
    }
    const xa = new Float64Array(BS * D); xa.set(xin);
    mmAdd(ctx, 0, P, R[`l${l}.wo`].off, xa, 0, BS, D, D);
    const n2 = new Float64Array(BS * D), r2 = new Float64Array(BS);
    for (let i = 0; i < BS; i++) {
      let ss = 0; for (let d = 0; d < D; d++) ss += xa[i * D + d] ** 2;
      const rm = Math.sqrt(ss / D + EPS); r2[i] = rm;
      for (let d = 0; d < D; d++) n2[i * D + d] = (xa[i * D + d] / rm) * P[R[`l${l}.norm2`].off + d];
    }
    const a = new Float64Array(BS * F), b2 = new Float64Array(BS * F), s3 = new Float64Array(BS * F);
    mm(n2, 0, P, R[`l${l}.w1`].off, a, 0, BS, D, F);
    mm(n2, 0, P, R[`l${l}.w3`].off, b2, 0, BS, D, F);
    for (let i = 0; i < BS * F; i++) s3[i] = a[i] * sig(a[i]) * b2[i];
    const xo = new Float64Array(BS * D); xo.set(xa);
    mmAdd(s3, 0, P, R[`l${l}.w2`].off, xo, 0, BS, F, D);
    A.n1.push(n1); A.r1.push(r1); A.q.push(q); A.k.push(k); A.v.push(v); A.p.push(p); A.ctx.push(ctx);
    A.xa.push(xa); A.n2.push(n2); A.r2.push(r2); A.a.push(a); A.b.push(b2); A.s.push(s3); A.x.push(xo);
  }
  const xL = A.x[L];
  for (let i = 0; i < BS; i++) {
    let ss = 0; for (let d = 0; d < D; d++) ss += xL[i * D + d] ** 2;
    const rm = Math.sqrt(ss / D + EPS); A.rf[i] = rm;
    for (let d = 0; d < D; d++) A.hf[i * D + d] = (xL[i * D + d] / rm) * P[R.normf.off + d];
  }
  // 输出头和词嵌入共享权重
  let loss = 0;
  const logit = new Float64Array(V);
  for (let i = 0; i < BS; i++) {
    let mx = -Infinity;
    for (let t = 0; t < V; t++) { let s2 = 0; for (let d = 0; d < D; d++) s2 += A.hf[i * D + d] * P[R.emb.off + t * D + d]; logit[t] = s2; if (s2 > mx) mx = s2; }
    let sum = 0; for (let t = 0; t < V; t++) { const e = Math.exp(logit[t] - mx); A.prob[i * V + t] = e; sum += e; }
    for (let t = 0; t < V; t++) A.prob[i * V + t] /= sum;
    const tgt = tokens[Math.floor(i / S) * (S + 1) + (i % S) + 1];
    loss -= Math.log(Math.max(A.prob[i * V + tgt], 1e-300));
  }
  loss /= BS;

  // --- 反向 ---
  const dlog = new Float64Array(BS * V);
  for (let i = 0; i < BS; i++) {
    const tgt = tokens[Math.floor(i / S) * (S + 1) + (i % S) + 1];
    for (let t = 0; t < V; t++) dlog[i * V + t] = A.prob[i * V + t] / BS;
    dlog[i * V + tgt] -= 1 / BS;
  }
  const dhf = new Float64Array(BS * D);
  mmAdd(dlog, 0, P, R.emb.off, dhf, 0, BS, V, D);        // dh = dlogits · emb
  mmAddTA(dlog, 0, A.hf, 0, G, R.emb.off, V, BS, D);     // demb += dlogitsᵀ · h
  let dx = new Float64Array(BS * D);
  for (let i = 0; i < BS; i++) {
    const rm = A.rf[i]; let dot = 0;
    for (let d = 0; d < D; d++) { const g = P[R.normf.off + d]; G[R.normf.off + d] += dhf[i * D + d] * xL[i * D + d] / rm; dot += dhf[i * D + d] * g * xL[i * D + d]; }
    for (let d = 0; d < D; d++) dx[i * D + d] = P[R.normf.off + d] * dhf[i * D + d] / rm - xL[i * D + d] * dot / (D * rm ** 3);
  }
  for (let l = L - 1; l >= 0; l--) {
    const xin = A.x[l], n1 = A.n1[l], r1 = A.r1[l], q = A.q[l], k = A.k[l], v = A.v[l], p = A.p[l], ctx = A.ctx[l];
    const xa = A.xa[l], n2 = A.n2[l], r2 = A.r2[l], a = A.a[l], b2 = A.b[l], s3 = A.s[l];
    // FFN
    const ds = new Float64Array(BS * F);
    mmAddTB(dx, 0, P, R[`l${l}.w2`].off, ds, 0, BS, D, F);
    mmAddTA(s3, 0, dx, 0, G, R[`l${l}.w2`].off, F, BS, D);
    const da = new Float64Array(BS * F), db = new Float64Array(BS * F);
    for (let i = 0; i < BS * F; i++) { const sg = sig(a[i]), si = a[i] * sg; da[i] = ds[i] * b2[i] * (sg + a[i] * sg * (1 - sg)); db[i] = ds[i] * si; }
    const dn2 = new Float64Array(BS * D);
    mmAddTB(da, 0, P, R[`l${l}.w1`].off, dn2, 0, BS, F, D);
    mmAddTB(db, 0, P, R[`l${l}.w3`].off, dn2, 0, BS, F, D);
    mmAddTA(n2, 0, da, 0, G, R[`l${l}.w1`].off, D, BS, F);
    mmAddTA(n2, 0, db, 0, G, R[`l${l}.w3`].off, D, BS, F);
    const dxa = new Float64Array(BS * D); dxa.set(dx);   // 残差直通
    for (let i = 0; i < BS; i++) {
      const rm = r2[i]; let dot = 0;
      for (let d = 0; d < D; d++) { G[R[`l${l}.norm2`].off + d] += dn2[i * D + d] * xa[i * D + d] / rm; dot += dn2[i * D + d] * P[R[`l${l}.norm2`].off + d] * xa[i * D + d]; }
      for (let d = 0; d < D; d++) dxa[i * D + d] += P[R[`l${l}.norm2`].off + d] * dn2[i * D + d] / rm - xa[i * D + d] * dot / (D * rm ** 3);
    }
    // Attention
    const dctx = new Float64Array(BS * D);
    mmAddTB(dxa, 0, P, R[`l${l}.wo`].off, dctx, 0, BS, D, D);
    mmAddTA(ctx, 0, dxa, 0, G, R[`l${l}.wo`].off, D, BS, D);
    const dq = new Float64Array(BS * D), dk = new Float64Array(BS * D), dv = new Float64Array(BS * D);
    for (let b = 0; b < B; b++) for (let h = 0; h < H; h++) for (let i = 0; i < S; i++) {
      const base = ((b * H + h) * S + i) * S, ci = (b * S + i) * D + h * dh;
      const dp = new Float64Array(i + 1);
      for (let j = 0; j <= i; j++) { const vj = (b * S + j) * D + h * dh; let s2 = 0; for (let t = 0; t < dh; t++) { s2 += dctx[ci + t] * v[vj + t]; dv[vj + t] += p[base + j] * dctx[ci + t]; } dp[j] = s2; }
      let dot = 0; for (let j = 0; j <= i; j++) dot += dp[j] * p[base + j];
      const qi = (b * S + i) * D + h * dh;
      for (let j = 0; j <= i; j++) {
        const ds2 = p[base + j] * (dp[j] - dot) * scale, kj = (b * S + j) * D + h * dh;
        for (let t = 0; t < dh; t++) { dq[qi + t] += ds2 * k[kj + t]; dk[kj + t] += ds2 * q[qi + t]; }
      }
    }
    const dn1 = new Float64Array(BS * D);
    for (const [d2, w] of [[dq, 'wq'], [dk, 'wk'], [dv, 'wv']] as const) {
      mmAddTB(d2, 0, P, R[`l${l}.${w}`].off, dn1, 0, BS, D, D);
      mmAddTA(n1, 0, d2, 0, G, R[`l${l}.${w}`].off, D, BS, D);
    }
    const dxin = new Float64Array(BS * D); dxin.set(dxa);
    for (let i = 0; i < BS; i++) {
      const rm = r1[i]; let dot = 0;
      for (let d = 0; d < D; d++) { G[R[`l${l}.norm1`].off + d] += dn1[i * D + d] * xin[i * D + d] / rm; dot += dn1[i * D + d] * P[R[`l${l}.norm1`].off + d] * xin[i * D + d]; }
      for (let d = 0; d < D; d++) dxin[i * D + d] += P[R[`l${l}.norm1`].off + d] * dn1[i * D + d] / rm - xin[i * D + d] * dot / (D * rm ** 3);
    }
    dx = dxin;
  }
  for (let i = 0; i < BS; i++) { const t = tokens[Math.floor(i / S) * (S + 1) + (i % S)]; for (let d = 0; d < D; d++) G[R.emb.off + t * D + d] += dx[i * D + d]; }
  return loss;
}

export interface AdamCfg { lr: number; b1: number; b2: number; eps: number; wd: number }
export const ADAM: AdamCfg = { lr: 0.02, b1: 0.9, b2: 0.95, eps: 1e-8, wd: 0.01 };

/** AdamW。真机上 m / v 就是优化器状态，临终 Checkpoint 和副本修复搬的也是它们。 */
export function adamw(P: Float64Array, G: Float64Array, M: Float64Array, Vv: Float64Array, step: number, cf: AdamCfg = ADAM) {
  const c1 = 1 - cf.b1 ** step, c2 = 1 - cf.b2 ** step;
  for (let i = 0; i < P.length; i++) {
    M[i] = cf.b1 * M[i] + (1 - cf.b1) * G[i];
    Vv[i] = cf.b2 * Vv[i] + (1 - cf.b2) * G[i] * G[i];
    P[i] -= cf.lr * ((M[i] / c1) / (Math.sqrt(Vv[i] / c2) + cf.eps) + cf.wd * P[i]);
  }
}

/** 这一步这个 rank 拿到的那片数据。按 (step, rank, 样本) 推出来，重放时一模一样 —— 对应 TFT 回滚后"数据集位置要跟着回退"。 */
export function shard(c: ModelCfg, step: number, rankId: number): Int32Array {
  const t = new Int32Array(c.B * (c.S + 1)), r = rng(step * 7919 + rankId * 104729 + 17);
  for (let b = 0; b < c.B; b++) {
    // 不是纯随机：后一个 token 由前一个按一条固定规则生成，模型学得到东西，loss 才会真的下降
    let cur = Math.floor(r() * c.V);
    for (let s = 0; s <= c.S; s++) { t[b * (c.S + 1) + s] = cur; cur = (cur * 5 + 7 + (cur >> 3)) % c.V; }
  }
  return t;
}
