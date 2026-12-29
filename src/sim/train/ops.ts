// 目标规模训练任务的"一步算子表"：把一个 step 拆成真实的算子序列，给出每个算子的 FLOPs、访存量、
// 通信量和估算耗时。算子名取自 MindSpore / CANN 在昇腾上的实际 kernel 名（已在 MindSpore 源码里核对过，
// 见 mindspore/ops/kernel/ascend/… 与 hccl_adapter）；耗时是按 FLOPs / 带宽估的，不是实测。
//
// 和 exec.ts 的分工：exec.ts 真算一个微型模型，用来验证故障与恢复在数值上对不对；
// 这里只负责"目标规模一步要多久、时间花在哪"，两者在 job.ts 里合起来用。

export type OpKind = 'cube' | 'vector' | 'comm' | 'mem';

export interface Op {
  name: string;        // 阶段名，中文
  api: string;         // 对应的算子 / HCCL 接口名
  kind: OpKind;
  phase: 'fwd' | 'bwd' | 'opt';
  flops: number;       // 浮点运算次数
  bytes: number;       // HBM 访存字节
  comm: number;        // 集合通信字节
  commScope?: 'tp' | 'dp' | 'pp' | 'ep';
  sec: number;         // 估算耗时
  repeat: number;      // 这一项在一个 step 里重复多少次（层数 × 微批数）
}

/** 昇腾 950DT 单卡能力。TFLOPS / 带宽按公开规格的量级取值，属于设计假设，不是实测。 */
export interface Device {
  name: string;
  tflops: number;      // 稠密 BF16 算力，TFLOP/s
  hbmTBs: number;      // 片上内存带宽，TB/s
  ubTBs: number;       // 灵衢 scale-up 单卡单向带宽，TB/s
  rocTBs: number;      // 参数面 scale-out 单卡单向带宽，TB/s
  cubeEff: number;     // 大矩阵乘的实际发挥率
  vecEff: number;      // 访存型算子的带宽发挥率
  commEff: number;     // 集合通信的带宽发挥率
}

export const NPU950: Device = { name: '昇腾 950DT', tflops: 1000, hbmTBs: 4, ubTBs: 0.84, rocTBs: 0.4, cubeEff: 0.55, vecEff: 0.7, commEff: 0.75 };

export interface TrainCfg {
  name: string;
  layers: number; hidden: number; ffn: number; heads: number; kvHeads: number; vocab: number;
  experts: number; topk: number;      // experts = 0 表示稠密模型
  seq: number; microBatch: number; gradAccum: number;
  tp: number; pp: number; dp: number; ep: number;
  recompute: boolean;                 // 是否重算激活（反向前再跑一遍前向）
  bytesPerParam: number;              // 参数 + 梯度 + 优化器状态每个参数占的字节（BF16 参数 + FP32 两阶矩）
}

/** 演示用的目标任务：一个 300B 级 MoE，占满一个 1024 卡超节点。 */
export const JOB_300B: TrainCfg = {
  name: 'LLM 预训练 A · 300B MoE',
  layers: 48, hidden: 6144, ffn: 2048, heads: 48, kvHeads: 8, vocab: 152064,
  experts: 64, topk: 8,
  seq: 8192, microBatch: 1, gradAccum: 128,
  tp: 8, pp: 8, dp: 16, ep: 8,
  recompute: true, bytesPerParam: 14,
};

export const ranksOf = (c: TrainCfg) => c.tp * c.pp * c.dp;

/** 模型总参数量（MoE 按专家总量算）。 */
export function paramCount(c: TrainCfg): number {
  const h = c.hidden, dh = h / c.heads;
  const attn = h * h + 2 * h * (c.kvHeads * dh) + h * h;
  const mlp = 3 * h * c.ffn * (c.experts || 1);
  return c.layers * (attn + mlp + 2 * h) + c.vocab * h * 2;
}

/** 每张卡上实际放的参数量（TP 切分 + EP 切分 + PP 分段）。 */
export function paramsPerRank(c: TrainCfg): number {
  const h = c.hidden, dh = h / c.heads;
  const attn = (h * h + 2 * h * (c.kvHeads * dh) + h * h) / c.tp;
  const mlp = (3 * h * c.ffn * (c.experts ? c.experts / c.ep : 1)) / c.tp;
  return (c.layers / c.pp) * (attn + mlp + 2 * h) + (c.vocab * h) / c.tp;
}

const mmFlops = (m: number, k: number, n: number) => 2 * m * k * n;

/**
 * 一个 step（含梯度累积）的算子序列。
 * 结构参照 MindSpeed-LLM / MindFormers 在昇腾上的 Llama 类结构：
 * 每层 = RmsNorm → QKV MatMul → RoPE → FlashAttention → AttnOut MatMul → TP AllReduce
 *        → RmsNorm → (MoE 路由 + AllToAll) → FFN MatMul → SwiGlu → FFN down → TP AllReduce
 * 反向对称，最后是 DP 域的梯度规约和优化器更新。
 */
export function schedule(c: TrainCfg, dev: Device = NPU950): { ops: Op[]; stepSec: number; tokens: number } {
  const ops: Op[] = [];
  const h = c.hidden, dh = h / c.heads, s = c.seq, b = c.microBatch, tp = c.tp;
  const tokensPerMb = b * s;
  const layersPerStage = c.layers / c.pp;
  const mb = c.gradAccum;                     // 一个 step 的微批数（1F1B 流水）
  const bw = dev.hbmTBs * 1e12, cube = dev.tflops * 1e12 * dev.cubeEff;
  const half = 2;                             // BF16

  const push = (o: Omit<Op, 'sec'>) => {
    const t = o.kind === 'comm'
      ? o.comm / ((o.commScope === 'dp' || o.commScope === 'pp' ? dev.rocTBs : dev.ubTBs) * 1e12 * dev.commEff)
      : Math.max(o.flops / cube, o.bytes / (bw * dev.vecEff));
    ops.push({ ...o, sec: t * o.repeat });
  };
  const L = (n: number) => layersPerStage * mb * n;

  // ---- 前向 ----
  push({ name: '词嵌入查表', api: 'Gather', kind: 'mem', phase: 'fwd', flops: 0, bytes: tokensPerMb * h * half * 2, comm: 0, repeat: mb });
  push({ name: '注意力前 RmsNorm', api: 'RmsNorm', kind: 'vector', phase: 'fwd', flops: 4 * tokensPerMb * h, bytes: tokensPerMb * h * half * 3, comm: 0, repeat: L(1) });
  push({ name: 'QKV 投影', api: 'MatMulV3', kind: 'cube', phase: 'fwd', flops: mmFlops(tokensPerMb, h, (h + 2 * c.kvHeads * dh) / tp), bytes: tokensPerMb * h * half * 2, comm: 0, repeat: L(1) });
  push({ name: '旋转位置编码', api: 'ApplyRotaryPosEmb', kind: 'vector', phase: 'fwd', flops: 6 * tokensPerMb * h / tp, bytes: tokensPerMb * h * half * 2 / tp, comm: 0, repeat: L(1) });
  push({ name: '融合注意力', api: 'FlashAttentionScore', kind: 'cube', phase: 'fwd', flops: 2 * 2 * b * c.heads / tp * s * s * dh, bytes: tokensPerMb * h * half * 4 / tp, comm: 0, repeat: L(1) });
  push({ name: '注意力输出投影', api: 'MatMulV3', kind: 'cube', phase: 'fwd', flops: mmFlops(tokensPerMb, h / tp, h), bytes: tokensPerMb * h * half * 2, comm: 0, repeat: L(1) });
  push({ name: '张量并行规约', api: 'HcclAllReduce', kind: 'comm', phase: 'fwd', flops: 0, bytes: 0, comm: 2 * (tp - 1) / tp * tokensPerMb * h * half, commScope: 'tp', repeat: L(2) });
  push({ name: 'FFN 前 RmsNorm', api: 'RmsNorm', kind: 'vector', phase: 'fwd', flops: 4 * tokensPerMb * h, bytes: tokensPerMb * h * half * 3, comm: 0, repeat: L(1) });
  if (c.experts) {
    push({ name: '专家路由与重排', api: 'MoeInitRouting', kind: 'vector', phase: 'fwd', flops: 2 * tokensPerMb * c.experts, bytes: tokensPerMb * h * half * 2 * c.topk, comm: 0, repeat: L(1) });
    // 一层两次（dispatch 前、combine 后），所以 repeat 取 2；每次搬的是 (ep-1)/ep 份路由后的 token
    push({ name: '专家并行 AllToAll', api: 'HcclAlltoAllV', kind: 'comm', phase: 'fwd', flops: 0, bytes: 0, comm: tokensPerMb * c.topk * h * half * (c.ep - 1) / c.ep, commScope: 'ep', repeat: L(2) });
  }
  const ffnTokens = c.experts ? tokensPerMb * c.topk / c.ep : tokensPerMb;
  const gmm = c.experts ? 'GroupedMatmul' : 'MatMulV3';
  push({ name: 'FFN 升维（gate / up）', api: gmm, kind: 'cube', phase: 'fwd', flops: mmFlops(ffnTokens, h, 2 * c.ffn / tp), bytes: ffnTokens * c.ffn * half * 2 / tp, comm: 0, repeat: L(1) });
  push({ name: 'SwiGLU 激活', api: 'SwiGlu', kind: 'vector', phase: 'fwd', flops: 8 * ffnTokens * c.ffn / tp, bytes: ffnTokens * c.ffn * half * 3 / tp, comm: 0, repeat: L(1) });
  push({ name: 'FFN 降维', api: gmm, kind: 'cube', phase: 'fwd', flops: mmFlops(ffnTokens, c.ffn / tp, h), bytes: ffnTokens * h * half * 2, comm: 0, repeat: L(1) });
  if (c.pp > 1) push({ name: '流水级间收发', api: 'HcclBatchSendRecv', kind: 'comm', phase: 'fwd', flops: 0, bytes: 0, comm: tokensPerMb * h * half, commScope: 'pp', repeat: mb });
  push({ name: '输出头与交叉熵', api: 'MatMulV3 + SoftmaxCrossEntropyWithLogits', kind: 'cube', phase: 'fwd', flops: mmFlops(tokensPerMb, h, c.vocab / tp), bytes: tokensPerMb * c.vocab * 4 / tp, comm: 0, repeat: mb / c.pp });

  // ---- 反向：重算 + 梯度。按经验，反向的计算量约为前向的两倍 ----
  if (c.recompute) push({ name: '重算前向（选择性重计算）', api: 'FlashAttentionScore + MatMulV3', kind: 'cube', phase: 'bwd', flops: 2 * 2 * b * c.heads / tp * s * s * dh + mmFlops(ffnTokens, h, 2 * c.ffn / tp), bytes: tokensPerMb * h * half * 4 / tp, comm: 0, repeat: L(1) });
  push({ name: 'FFN 反向', api: `${gmm} (dx / dw)`, kind: 'cube', phase: 'bwd', flops: 2 * (mmFlops(ffnTokens, h, 2 * c.ffn / tp) + mmFlops(ffnTokens, c.ffn / tp, h)), bytes: ffnTokens * c.ffn * half * 4 / tp, comm: 0, repeat: L(1) });
  push({ name: 'SwiGLU 反向', api: 'SwiGluGrad', kind: 'vector', phase: 'bwd', flops: 12 * ffnTokens * c.ffn / tp, bytes: ffnTokens * c.ffn * half * 4 / tp, comm: 0, repeat: L(1) });
  push({ name: '融合注意力反向', api: 'FlashAttentionScoreGrad', kind: 'cube', phase: 'bwd', flops: 5 * b * c.heads / tp * s * s * dh, bytes: tokensPerMb * h * half * 6 / tp, comm: 0, repeat: L(1) });
  push({ name: 'QKV / 输出投影反向', api: 'MatMulV3 (dx / dw)', kind: 'cube', phase: 'bwd', flops: 2 * (mmFlops(tokensPerMb, h, (h + 2 * c.kvHeads * dh) / tp) + mmFlops(tokensPerMb, h / tp, h)), bytes: tokensPerMb * h * half * 4, comm: 0, repeat: L(1) });
  push({ name: 'RmsNorm 反向', api: 'RmsNormGrad', kind: 'vector', phase: 'bwd', flops: 8 * tokensPerMb * h, bytes: tokensPerMb * h * half * 6, comm: 0, repeat: L(2) });
  push({ name: '张量并行规约（反向）', api: 'HcclAllReduce', kind: 'comm', phase: 'bwd', flops: 0, bytes: 0, comm: 2 * (tp - 1) / tp * tokensPerMb * h * half, commScope: 'tp', repeat: L(2) });
  if (c.pp > 1) push({ name: '流水级间收发（反向）', api: 'HcclBatchSendRecv', kind: 'comm', phase: 'bwd', flops: 0, bytes: 0, comm: tokensPerMb * h * half, commScope: 'pp', repeat: mb });

  // ---- 优化器：DP 域梯度规约（ZeRO-1：ReduceScatter + AllGather）+ AdamW ----
  const pr = paramsPerRank(c);
  push({ name: '数据并行梯度规约', api: 'HcclReduceScatter', kind: 'comm', phase: 'opt', flops: 0, bytes: 0, comm: pr * half * (c.dp - 1) / c.dp, commScope: 'dp', repeat: 1 });
  push({ name: '优化器更新', api: 'AdamWeightDecay', kind: 'vector', phase: 'opt', flops: 11 * pr / c.dp, bytes: (pr / c.dp) * c.bytesPerParam * 2, comm: 0, repeat: 1 });
  push({ name: '更新后参数聚合', api: 'HcclAllGather', kind: 'comm', phase: 'opt', flops: 0, bytes: 0, comm: pr * half * (c.dp - 1) / c.dp, commScope: 'dp', repeat: 1 });
  // MindIO TFT 在优化器前后各插一次上报：tft_report_before / optimizer_end，用来判定参数是否处于一致状态
  push({ name: 'TFT 优化器状态上报', api: 'TensorReport("tft_report")', kind: 'mem', phase: 'opt', flops: 0, bytes: 1 << 20, comm: 0, repeat: 2 });

  const stepSec = ops.reduce((a, o) => a + o.sec, 0);
  return { ops, stepSec, tokens: tokensPerMb * mb * c.dp };
}

/** 按 cube / vector / comm 汇总，用来回答"时间花在哪"。 */
export function breakdown(ops: Op[]) {
  const by: Record<string, number> = { cube: 0, vector: 0, comm: 0, mem: 0 };
  for (const o of ops) by[o.kind] += o.sec;
  const total = ops.reduce((a, o) => a + o.sec, 0);
  return { by, total, mfuDenom: ops.filter((o) => o.kind === 'cube').reduce((a, o) => a + o.flops * o.repeat, 0) };
}

/** 模型算力利用率（MFU）：真正用在矩阵乘上的算力 ÷ 这段时间里卡的峰值算力。 */
export function mfu(c: TrainCfg, dev: Device = NPU950): number {
  const { ops, stepSec } = schedule(c, dev);
  const f = ops.filter((o) => o.kind === 'cube').reduce((a, o) => a + o.flops * o.repeat, 0);
  return f / (dev.tflops * 1e12 * stepSec);
}
