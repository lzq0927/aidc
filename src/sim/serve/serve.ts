// 推理业务仿真：一组 vLLM 引擎（DP × TP，专家并行）跑真实形态的请求，中途坏卡，看减卡缩容怎么把业务接回来。
//
// 和上游对应的部分（vLLM 容错框架 + vllm-ascend 适配，见 docs/design/10）：
//   · 每个 DP rank 一个引擎、一个 API 服务，外面一个负载均衡。引擎里是 sched.ts 的连续批处理调度器。
//   · MoE 的 all2all 跨全部 EP rank，所以各引擎锁步：一步的时长取最慢的那个 rank。
//   · 故障：出事的引擎抛异常（或进程直接没了）；其余引擎卡在 all2all 上，等 NPU 算子超时才抛异常。
//     抛异常后按 request_failure_policy 处理在跑的请求（fail 全部中止，recompute 抢占回队列），
//     状态 HEALTHY → DIAGNOSING → UNHEALTHY，新请求一律拒绝。进程没了的引擎是 DEAD。
//   · 外部编排器轮询 /v1/fault_tolerance/status，向每个存活引擎发同一个 request_id 的
//     /v1/fault_tolerance/apply：retry（原样恢复）或 scale_down（摘掉死掉的 DP rank）。
//   · scale_down：轮次签到 → DP 组按存活 rank 重建 → 设备复位 → 清缓冲、重放掩码 → 专家重分配（eplb.ts）→
//     只把死 rank 上的专家从磁盘重载到存活 rank → 空批验证 → 全体投票。任何一步失败都是终态：DEAD，只能整机重启。
//     成功以后容量不恢复；DP 协调器停用，EPLB 重平衡停用。
//
// 模型里是假设的部分（都是参数，界面上能改）：
//   · 一步的时长 = 固定开销 + 稠密部分 + MoE 部分 + 通信。MoE 部分按各 rank 分到的专家负载占比放大。
//     系数没有昇腾实测数据，只有量级参照（vllm-ascend 文档里的几组 TPOT），见 docs/design/10 §4。
//   · 恢复各阶段的耗时。上游只给了超时上限（签到 10 s、等待指令 120 s）和端到端用例的时限
//     （45 s 内发现、90 s 内缩容完成），没有分阶段实测值。
//   · 模型尺寸（每个专家每层的权重大小、稠密部分大小）按公开的模型结构估算。
//   · 整机重启的固定耗时。
// 没有做的：前缀缓存、推测解码、P/D 分离、PCP、计划内的弹性扩缩（Elastic EP）、缩容以后再换卡恢复满配。

import { initialPlacement, minRedundant, deadEpRanks, markDead, redistribute, RedundancyError, rankLoad, elasticInfo } from './eplb.ts';
import { Scheduler, newReq, type Req, type StepPlan } from './sched.ts';
import { AZURE_CONV, AZURE_CODE, type Trace } from './trace-azure.ts';

export type FaultKind = 'kill' | 'transient' | 'uce-kv' | 'uce-nonkv';
/** ft：开容错，有编排器；restart：不开容错，出事整机重启；wait：开了容错但没人发指令。 */
export type Strategy = 'ft' | 'restart' | 'wait';
export type Workload = 'poisson' | 'azure-conv' | 'azure-code';
export type EState = 'healthy' | 'hung' | 'diagnosing' | 'unhealthy' | 'recovering' | 'dead' | 'removed' | 'restarting';

export interface Timing {
  /** 引擎发现自己的工作进程没了。 */
  execFail: number;
  /** DIAGNOSING 停留的时间（查询掩码）。 */
  diag: number;
  checkin: number; groups: number; precheck: number; reset: number; clean: number; redist: number; dummy: number; vote: number;
  /** HBM 多比特错误的定位分类。 */
  classify: number;
  /** 图重新捕获、MC2 通信器重建。 */
  graph: number;
}

export interface ServeConfig {
  model: string;
  nLogical: number; moeLayers: number;
  /** 一个专家在一层里的权重大小，MB。 */
  expertMB: number;
  /** 稠密部分（注意力、嵌入等）的权重大小，GB。 */
  denseGB: number;
  dp: number; tp: number; nRedundant: number;
  /** 故障前 EPLB 是否已经按负载重平衡过。否则是启动时的顺序放置。 */
  eplbWarm: boolean;
  /** 专家热度的齐夫指数。0 是均匀。 */
  skew: number;
  platform: 'a3' | '950';
  /** 950 上按"CANN 已支持 rank 掩码"演示。上游现状是直接拒绝。 */
  assume950: boolean;
  fusedMc2: boolean; hierarchy: boolean; perExpertCkpt: boolean;
  /** 每个 TP rank 的 MC2 token 容量。 */
  mc2Tokens: number;
  maxNumSeqs: number; maxBatchedTokens: number; kvBlocks: number; longPrefill: number;
  workload: Workload; qps: number; promptMean: number; outMean: number;
  duration: number; seed: number;
  /** 首 token 时延目标，秒；每 token 时延目标，毫秒。 */
  sloTtft: number; sloTpot: number;
  faultKind: FaultKind; faultAt: number; faultRank: number;
  fault2: boolean; fault2At: number; fault2Rank: number;
  strategy: Strategy; policy: 'recompute' | 'fail';
  pollSec: number; npuOpTimeout: number; recoveryTimeout: number;
  retrySec: number; clientTimeout: number;
  restartFixedSec: number; diskMBps: number;
  baseMs: number; decMs: number; preMs: number; moeShare: number; commMs: number;
  timing: Timing;
}

export const TIMING: Timing = { execFail: 0.5, diag: 0.2, checkin: 0.3, groups: 1, precheck: 0.1, reset: 3, clean: 0.5, redist: 0.1, dummy: 0.5, vote: 0.1, classify: 1, graph: 8 };

export interface ModelPreset { name: string; nLogical: number; moeLayers: number; expertMB: number; denseGB: number; baseMs: number; decMs: number; preMs: number; kvBlocks: number }
/** 模型尺寸按公开结构估算（W8A8 量化，每参数 1 字节）；时延系数是量级假设。 */
export const MODELS: Record<string, ModelPreset> = {
  'qwen3-30b-a3b': { name: 'Qwen3-30B-A3B（W8A8）', nLogical: 128, moeLayers: 48, expertMB: 4.7, denseGB: 1.6, baseMs: 18, decMs: 0.4, preMs: 0.06, kvBlocks: 12288 },
  'deepseek-v3': { name: 'DeepSeek-V3（W8A8）', nLogical: 256, moeLayers: 58, expertMB: 44, denseGB: 18, baseMs: 20, decMs: 1.25, preMs: 0.15, kvBlocks: 8192 },
};

export const DEFAULTS: ServeConfig = {
  model: 'qwen3-30b-a3b', nLogical: 128, moeLayers: 48, expertMB: 4.7, denseGB: 1.6,
  dp: 4, tp: 1, nRedundant: 48, eplbWarm: true, skew: 0.3,
  platform: '950', assume950: true, fusedMc2: false, hierarchy: false, perExpertCkpt: true, mc2Tokens: 512,
  maxNumSeqs: 128, maxBatchedTokens: 512, kvBlocks: 12288, longPrefill: 0,
  workload: 'azure-conv', qps: 10, promptMean: 512, outMean: 200, duration: 480, seed: 7, sloTtft: 5, sloTpot: 100,
  faultKind: 'kill', faultAt: 60, faultRank: 1, fault2: false, fault2At: 240, fault2Rank: 2,
  strategy: 'ft', policy: 'recompute', pollSec: 2, npuOpTimeout: 10, recoveryTimeout: 120, retrySec: 1, clientTimeout: 30,
  restartFixedSec: 180, diskMBps: 500,
  baseMs: 18, decMs: 0.4, preMs: 0.06, moeShare: 0.5, commMs: 3, timing: TIMING,
};

export interface Precond { key: string; label: string; ok: boolean; detail: string; error?: string }

/** 缩容能不能做的前置条件。前两条是引擎一侧的检查，其余是 vllm-ascend 工作进程在恢复开始前的检查。 */
export function preconditions(c: ServeConfig): Precond[] {
  const ep = c.dp * c.tp, slots = c.nLogical + c.nRedundant, nLocal = slots / ep, cap = c.mc2Tokens * c.tp;
  return [
    { key: 'ft', label: '启动时带 --enable-fault-tolerance', ok: c.strategy !== 'restart', detail: c.strategy === 'restart' ? '没开：异常直接让引擎进程退出' : '已开', error: 'fault tolerance is not enabled' },
    { key: 'dp', label: 'DP 大于 1，且不是摘掉全部 rank', ok: c.dp > 1, detail: `DP = ${c.dp}`, error: 'scale_down requires data_parallel_size > 1' },
    { key: 'a5', label: '芯片代际支持 rank 掩码', ok: c.platform !== '950' || c.assume950, detail: c.platform === '950' ? (c.assume950 ? '950：上游目前拒绝，这里按"已支持"演示' : '950：上游目前拒绝') : 'A3：已支持', error: '[FT] Fault-tolerant scale-down is not supported on Ascend 950 (A5).' },
    { key: 'eplb', label: '开了 EPLB，冗余专家数大于 0', ok: c.nRedundant > 0, detail: `冗余 ${c.nRedundant} 个槽位`, error: "[FT] scale_down requires EPLB with num_redundant_experts > 0 to re-host the dead rank's experts." },
    { key: 'slots', label: '摘掉一个 DP rank 以后槽位仍够放全部专家', ok: Number.isInteger(nLocal) && (ep - c.tp) * nLocal >= c.nLogical, detail: `(${ep} − ${c.tp}) × ${Number.isInteger(nLocal) ? nLocal : '—'} = ${Number.isInteger(nLocal) ? (ep - c.tp) * nLocal : '—'}，需要 ≥ ${c.nLogical}`, error: 'Layer 0: no redundant slot for missing expert …. EPLB redundancy insufficient.' },
    { key: 'mc2', label: '每一步的 token 数不超过 MC2 容量', ok: c.maxBatchedTokens <= cap, detail: `max-num-batched-tokens ${c.maxBatchedTokens}，容量 ${cap}`, error: '[FT] scale_down requires MC2 or MegaMoe for every reachable batch …; lower --max-num-batched-tokens.' },
    { key: 'fused', label: 'MC2 不用融合算子（enable_fused_mc2=0）', ok: !c.fusedMc2, detail: c.fusedMc2 ? '用了融合算子' : '未用', error: '[FT] scale_down with MC2 requires enable_fused_mc2=0. Expert reload does not support the fused MC2 weight layout in this fallback.' },
    { key: 'hier', label: 'MC2 不用分层通信', ok: !c.hierarchy, detail: c.hierarchy ? '用了分层通信' : '未用', error: '[FT] scale_down with MC2 does not support hierarchy communication.' },
    { key: 'ckpt', label: '权重是每个专家单独存的 safetensors', ok: c.perExpertCkpt, detail: c.perExpertCkpt ? '是' : '否：没法只读死 rank 的专家', error: '[FT] expert reload requires a per-expert safetensors checkpoint layout.' },
  ];
}

export interface Seg { t0: number; t1: number; state: EState; label: string }
export interface OrchCall { t: number; method: 'GET' | 'POST' | '—'; path: string; to: number[]; body?: unknown; status: string; note: string }
export interface Ev { t: number; rank: number; level: 'info' | 'warn' | 'bad' | 'good'; text: string }
export interface Placement {
  t: number; kind: 'init' | 'scale_down' | 'failed' | 'restart'; label: string;
  /** EP 组里各 DP 位置对应的原始 DP rank。缩容不改这个表（死 rank 留在组里），重启才改。 */
  ranks: number[];
  deadDp: number[];
  nLocal: number;
  /** 各层的 physical_to_logical。 */
  layers: number[][];
  /** 这一次被改写的槽位：每层一个槽位号列表。 */
  changed: number[][];
  /** 每个 EP rank 重载的权重量，GB。 */
  reloadGB: number[];
  /** 每个 EP rank 的 MoE 负载占比（各层平均）。 */
  q: number[];
  elastic: number[] | null;
  error: string;
}
export interface Incident {
  kind: FaultKind; rank: number; t0: number;
  /** 全部存活引擎都进入 UNHEALTHY 的时刻。 */
  detected: number | null;
  /** 编排器发出最后一条恢复指令的时刻，和指令名。 */
  acted: number | null; action: string;
  /** 重新开始接业务的时刻。 */
  recovered: number | null;
  outcome: string;
}
export interface Summary {
  total: number; done: number; failedStream: number; failedTimeout: number; pending: number;
  rejects: number; recomputedTokens: number; outTokens: number;
  ttftP50: number; ttftP95: number; ttftP99: number; tpotP50: number; tpotP99: number; maxStall: number;
  /** 达标率：分母是已经有结果的请求，加上到结束时已经超过首 token 时限的请求。 */
  slo: number;
  /** 整个服务不出 token 的总时长，秒：从故障发生到恢复接业务。 */
  outage: number;
  tpsBefore: number; tpsAfter: number;
  capBefore: number; capAfter: number;
  imbalanceBefore: number; imbalanceAfter: number;
  engines0: number; engines1: number;
  reloadGB: number; reassigned: number;
  restartSec: number;
}
export interface ServeResult {
  cfg: ServeConfig;
  segs: Seg[][];
  orch: OrchCall[];
  events: Ev[];
  /** 每秒一格。engRun / engWait 按原始 DP rank 分行：各引擎在跑的和排队的请求数。 */
  series: { tps: number[]; queue: number[]; running: number[]; kv: number[]; rejects: number[]; stepMs: number[]; alive: number[]; gateway: number[]; engRun: number[][]; engWait: number[][] };
  reqs: { arrival: Float64Array; ttft: Float32Array; tpot: Float32Array; state: Uint8Array; engine: Int8Array };
  placements: Placement[];
  incidents: Incident[];
  preconds: Precond[];
  flags: { t: number; coordinatorDisabled: boolean; eplbSuppressed: boolean }[];
  summary: Summary;
}

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let x = a; x = Math.imul(x ^ (x >>> 15), x | 1); x ^= x + Math.imul(x ^ (x >>> 7), x | 61); return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
}

/** 专家热度：齐夫分布，再打乱（每一层热的专家不一样）。合计为 1。 */
export function popularity(n: number, skew: number, rnd: () => number): number[] {
  const w = Array.from({ length: n }, (_, i) => 1 / Math.pow(i + 1, skew));
  for (let i = n - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [w[i], w[j]] = [w[j], w[i]]; }
  const s = w.reduce((a, b) => a + b, 0);
  return w.map((x) => x / s);
}

/**
 * EPLB 重平衡以后的放置：上游默认策略的全局分支（DefaultEplbPolicy 的 replicate_experts + balanced_packing）。
 * 先把冗余槽位逐个给"每副本负载"最高的专家，再按负载从大到小把副本放进当前最轻、还没放满的 rank。
 * 这一段照着上游写，但没有对拍。
 */
export function rebalancedRow(pop: number[], nSlots: number, nRanks: number): number[] {
  const n = pop.length, cnt = new Array<number>(n).fill(1), phy = Array.from({ length: nSlots }, (_, i) => i);
  for (let i = n; i < nSlots; i++) { let b = 0; for (let k = 1; k < n; k++) if (pop[k] / cnt[k] > pop[b] / cnt[b]) b = k; phy[i] = b; cnt[b]++; }
  const w = phy.map((l) => pop[l] / cnt[l]), order = phy.map((_, i) => i).sort((a, b) => w[b] - w[a] || a - b);
  const per = nSlots / nRanks, load = new Array<number>(nRanks).fill(0), used = new Array<number>(nRanks).fill(0), row = new Array<number>(nSlots).fill(-1);
  for (const i of order) { let r = 0; for (let k = 1; k < nRanks; k++) if (load[k] < load[r]) r = k; row[r * per + used[r]] = phy[i]; load[r] += w[i]; if (++used[r] === per) load[r] = Infinity; }
  return row;
}

const TRACES: Record<string, Trace> = { 'azure-conv': AZURE_CONV, 'azure-code': AZURE_CODE };

/** 生成请求。泊松负载的长度是对数正态；轨迹负载用真实的长度和到达间隔，间隔整体缩放到目标请求率。 */
export function genRequests(c: ServeConfig): Req[] {
  const rnd = mulberry32(c.seed * 7919 + 13), out: Req[] = [];
  const tr = TRACES[c.workload];
  if (tr) {
    const span = tr.dt.reduce((a, b) => a + b, 0) / 1000, k = (tr.dt.length - 1) / span / c.qps;
    let t = 0, i = Math.floor(rnd() * tr.dt.length);
    for (let id = 0; ; id++, i = (i + 1) % tr.dt.length) {
      t += (tr.dt[i] / 1000) * k;
      if (t >= c.duration) break;
      out.push(newReq(id, t, Math.max(1, tr.ctx[i]), Math.max(1, tr.gen[i])));
    }
    return out;
  }
  const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
  const logn = (mean: number, sigma: number) => Math.max(1, Math.round(Math.min(mean * 6, mean * Math.exp(sigma * gauss() - sigma * sigma / 2))));
  for (let t = 0, id = 0; ; id++) {
    t += -Math.log(1 - rnd()) / c.qps;
    if (t >= c.duration) break;
    out.push(newReq(id, t, logn(c.promptMean, 0.6), logn(c.outMean, 0.5)));
  }
  return out;
}

/** 一步的时长，毫秒。work 是各在线引擎这一步的计算量（毫秒当量），qMax 是各引擎名下最重的那个 EP rank 的负载占比。 */
export function stepMs(c: ServeConfig, work: number[], qMax: number[]): number {
  const W = work.reduce((a, b) => a + b, 0);
  let worst = 0;
  for (let i = 0; i < work.length; i++) worst = Math.max(worst, (1 - c.moeShare) * work[i] + c.moeShare * W * c.tp * qMax[i]);
  return c.baseMs + worst + c.commMs;
}

/** 纯解码、每个引擎都跑满并发时的吞吐上限，token/s。 */
export function decodeCapacity(c: ServeConfig, qMax: number[]): number {
  if (!qMax.length) return 0;
  return (qMax.length * c.maxNumSeqs) / stepMs(c, qMax.map(() => c.decMs * c.maxNumSeqs), qMax) * 1000;
}

/** 冗余数补到槽位总数能被 EP 数整除。 */
export const fitRedundant = (nLogical: number, want: number, ep: number) => want + minRedundant(nLogical + want, ep);

const pct = (a: number[], p: number) => (a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : NaN);

export function simulate(input: ServeConfig): ServeResult {
  const c: ServeConfig = { ...input, nRedundant: fitRedundant(input.nLogical, input.nRedundant, input.dp * input.tp) };
  const T = c.timing, D = c.duration, rnd = mulberry32(c.seed);
  const pops = Array.from({ length: c.moeLayers }, () => popularity(c.nLogical, c.skew, rnd));
  const preconds = preconditions(c);

  // ── 专家放置 ──
  let ranks = Array.from({ length: c.dp }, (_, i) => i);   // EP 组里的 DP 位置 → 原始 DP rank
  let nRed = c.nRedundant, nLocal = (c.nLogical + nRed) / (c.dp * c.tp);
  const build = () => pops.map((p) => (c.eplbWarm ? rebalancedRow(p, c.nLogical + nRed, ranks.length * c.tp) : initialPlacement(c.nLogical, nRed)));
  let p2l = build();
  const removed = new Set<number>();    // 已经提交的死 DP rank（原始编号）
  const hwDead = new Set<number>();     // 硬件坏了的 DP rank：重启也回不来
  let q: number[] = [];
  const calcQ = (rows: number[][]) => { const s = new Array<number>(rows[0].length / nLocal).fill(0); rows.forEach((row, l) => rankLoad(row, c.nLogical, nLocal, pops[l]).forEach((x, i) => { s[i] += x / rows.length; })); return s; };
  const qMaxOf = (rank: number) => { const pos = ranks.indexOf(rank); let m = 0; for (let k = 0; k < c.tp; k++) m = Math.max(m, q[pos * c.tp + k]); return m; };
  const deadPos = () => ranks.flatMap((r, i) => (removed.has(r) ? [i] : []));
  const placements: Placement[] = [];
  const snap = (t: number, kind: Placement['kind'], label: string, rows: number[][], changed: number[][], reloadGB: number[], error = '', deadDp = [...removed]) => {
    const dead = deadEpRanks(deadPos(), c.tp);
    placements.push({ t, kind, label, ranks: [...ranks], deadDp: deadDp.sort((a, b) => a - b), nLocal, layers: rows.map((r) => [...r]), changed, reloadGB, q: error ? [] : [...q], elastic: dead.length && !error ? elasticInfo(ranks.length * c.tp, dead, nLocal) : null, error });
  };
  q = calcQ(p2l);
  snap(0, 'init', c.eplbWarm ? '启动后，EPLB 已重平衡' : '启动时的顺序放置', p2l, p2l.map(() => []), q.map(() => 0));

  // ── 引擎 ──
  const schedCfg = { maxNumSeqs: c.maxNumSeqs, maxBatchedTokens: c.maxBatchedTokens, blockSize: 16, numBlocks: c.kvBlocks, longPrefill: c.longPrefill };
  const eng = ranks.map((rank) => ({ rank, state: 'healthy' as EState, sched: new Scheduler(schedCfg) }));
  const segs: Seg[][] = eng.map(() => [{ t0: 0, t1: D, state: 'healthy' as EState, label: '' }]);
  let t = 0;
  const setState = (r: number, state: EState, label = '') => {
    const s = segs[r], last = s[s.length - 1];
    if (last.state === state && last.label === label) return;
    if (last.t0 >= t) s.pop(); else last.t1 = t;
    s.push({ t0: t, t1: D, state, label }); eng[r].state = state;
  };
  const inGroup = () => eng.filter((e) => e.state !== 'removed');
  const events: Ev[] = [], orch: OrchCall[] = [], incidents: Incident[] = [];
  const flags: ServeResult['flags'] = [{ t: 0, coordinatorDisabled: false, eplbSuppressed: false }];
  const log = (rank: number, level: Ev['level'], text: string) => events.push({ t, rank, level, text });

  // ── 时间序列（每秒一格）──
  const NB = Math.ceil(D);
  const series = { tps: new Array<number>(NB).fill(0), queue: new Array<number>(NB).fill(0), running: new Array<number>(NB).fill(0), kv: new Array<number>(NB).fill(0), rejects: new Array<number>(NB).fill(0), stepMs: new Array<number>(NB).fill(0), alive: new Array<number>(NB).fill(0), gateway: new Array<number>(NB).fill(0), engRun: eng.map(() => new Array<number>(NB).fill(0)), engWait: eng.map(() => new Array<number>(NB).fill(0)) };
  const stepN = new Array<number>(NB).fill(0);
  const bucket = (x: number) => Math.min(NB - 1, Math.floor(x));
  let nextSample = 0;
  const gw: Req[] = [];   // 进不了引擎、在网关上等着重试的请求
  const sample = () => {
    const b = nextSample; if (b >= NB) return;
    let w = gw.length, r = 0, kv = 0, a = 0;
    for (const e of eng) { if (e.state === 'healthy') a++; if (e.state === 'removed' || e.state === 'dead' || e.state === 'restarting') continue; w += e.sched.waiting.length; r += e.sched.running.length; kv = Math.max(kv, e.sched.usedBlocks / c.kvBlocks); series.engRun[e.rank][b] = e.sched.running.length; series.engWait[e.rank][b] = e.sched.waiting.length; }
    series.gateway[b] = gw.length; series.queue[b] = w; series.running[b] = r; series.kv[b] = kv; series.alive[b] = a;
  };
  const advance = (to: number) => { while (nextSample <= to && nextSample < NB) { sample(); nextSample++; } t = to; };

  // ── 请求、网关、负载均衡 ──
  const all = genRequests(c);
  let ai = 0, rejects = 0, outage = 0;
  const fail = (r: Req, why: Req['fail']) => { r.status = 'failed'; r.fail = why; r.finishAt = t; };
  const route = (r: Req): boolean => {
    let best = -1, load = Infinity;
    // 负载均衡只看得到引擎上报的状态：卡住还没超时的引擎仍然报 HEALTHY，请求照样进去排队
    for (const e of eng) if ((e.state === 'healthy' || e.state === 'hung') && e.sched.unfinished < load) { best = e.rank; load = e.sched.unfinished; }
    if (best < 0) { r.rejects++; rejects++; series.rejects[bucket(t)]++; return false; }
    r.engine = best; eng[best].sched.add(r); return true;
  };
  /** 被引擎中止的请求：已经吐过 token 的，流断了，算失败；还没吐的，网关换个引擎重发。 */
  const aborted = (rs: Req[]) => { for (const r of rs) { r.aborts++; if (r.out > 0) fail(r, 'stream'); else { r.status = 'new'; r.engine = -1; gw.push(r); } } };
  const retryGw = () => {
    for (let i = 0; i < gw.length;) {
      const r = gw[i];
      if (route(r)) gw.splice(i, 1);
      else if (t - r.arrival > c.clientTimeout) { fail(r, 'timeout'); gw.splice(i, 1); }
      else i++;
    }
  };

  // ── 事件队列 ──
  interface Timer { t: number; seq: number; fault: boolean; fn: () => void }
  const timers: Timer[] = []; let seq = 0;
  const at = (when: number, fn: () => void, fault = false) => {
    const e = { t: when, seq: seq++, fault, fn }; let i = timers.length;
    while (i > 0 && (timers[i - 1].t > e.t || (timers[i - 1].t === e.t && timers[i - 1].seq > e.seq))) i--;
    timers.splice(i, 0, e);
  };
  const every = (period: number, fn: () => void) => { const tick = () => { fn(); if (t + period < D) at(t + period, tick); }; at(period, tick); };

  // ── 故障、检测、恢复 ──
  let phase: 'serving' | 'faulted' | 'restarting' | 'down' = 'serving';
  let incident: Incident | null = null, recovering = false, kvNeedsAbort = false, round = 0, lastSig = '', restartSecUsed = 0, reloadTotal = 0, reassigned = 0;
  const ip = (rank: number) => `10.0.0.${10 + rank}`;
  const apiStatus = (s: EState) => (s === 'healthy' || s === 'hung' ? 'healthy' : s === 'recovering' ? 'unhealthy' : s);
  const onFaultPolicy = (r: number) => {
    const e = eng[r];
    if (c.policy === 'recompute') e.sched.preemptAll(); else aborted(e.sched.abortAll());
  };
  const toUnhealthy = (r: number, info: string) => {
    onFaultPolicy(r); setState(r, 'diagnosing', info);
    at(t + T.diag, () => { if (eng[r].state === 'diagnosing') setState(r, 'unhealthy', info); });
  };
  const serve = () => { phase = 'serving'; recovering = false; if (incident && incident.recovered == null) incident.recovered = t; };

  const restart = (why: string) => {
    phase = 'restarting'; recovering = true;
    const up = eng.filter((e) => !hwDead.has(e.rank)).map((e) => e.rank);
    for (const e of eng) { if (e.state !== 'removed' && e.state !== 'dead') aborted(e.sched.abortAll()); }
    orch.push({ t, method: '—', path: '整实例重启', to: up, status: '', note: why });
    if (!up.length) { phase = 'down'; log(-1, 'bad', '没有可用的卡，实例拉不起来'); if (incident) incident.outcome = '无卡可用'; return; }
    const ep = up.length * c.tp, red = fitRedundant(c.nLogical, c.nRedundant, ep);
    const perRankGB = c.denseGB + ((c.nLogical + red) / ep) * c.moeLayers * c.expertMB / 1024;
    const dur = c.restartFixedSec + perRankGB * 1024 / c.diskMBps;
    restartSecUsed = dur;
    for (const e of eng) { if (hwDead.has(e.rank)) setState(e.rank, 'removed', '坏卡，不再拉起'); else setState(e.rank, 'restarting', `整实例重启（DP=${up.length}）`); }
    log(-1, 'warn', `整实例重启：${why}。以 DP=${up.length} 重新拉起，预计 ${dur.toFixed(0)} s`);
    if (incident) { incident.acted = t; incident.action = '整实例重启'; }
    at(t + dur, () => {
      ranks = up; nRed = red; nLocal = (c.nLogical + nRed) / ep; removed.clear(); p2l = build(); q = calcQ(p2l);
      for (const r of up) { eng[r].sched = new Scheduler(schedCfg); setState(r, 'healthy'); }
      snap(t, 'restart', `整实例重启后（DP=${up.length}，冗余 ${nRed}）`, p2l, p2l.map(() => []), q.map(() => 0));
      flags.push({ t, coordinatorDisabled: false, eplbSuppressed: false });
      log(-1, 'good', `重启完成，${up.length} 个引擎开始接业务`);
      if (incident) incident.outcome = `整实例重启，DP=${up.length}`;
      serve();
    });
  };

  /** 按顺序走完各阶段；failAt 指定在哪个阶段失败。 */
  const runPhases = (targets: number[], steps: [string, number][], done: () => void, failAt = -1, onFail: () => void = () => {}) => {
    let when = t;
    steps.forEach(([label, dur], i) => {
      if (failAt >= 0 && i > failAt) return;
      at(when, () => { for (const r of targets) setState(r, 'recovering', label); });
      when += dur;
    });
    at(when, failAt >= 0 ? onFail : done);
  };

  const scaleDown = (survivors: number[], dead: number[]) => {
    recovering = true; round++;
    const id = `ft-round-${round}`, params: Record<string, unknown> = { removed_dp_ranks: dead };
    const storeHost = Math.min(...inGroup().map((e) => e.rank));
    if (dead.includes(storeHost)) { params.dp_master_ip = ip(Math.min(...survivors)); params.dp_store_port = 29500 + round; }
    orch.push({ t, method: 'POST', path: '/v1/fault_tolerance/apply', to: survivors, body: { instruction: 'scale_down', params, request_id: id }, status: '202', note: `摘掉 DP rank ${dead.join('、')}；每个存活引擎收到同一个 request_id` });
    if (incident) { incident.acted = t; incident.action = 'scale_down'; }
    log(-1, 'info', `编排器下发 scale_down，摘掉 DP rank ${dead.join('、')}`);
    // 结果在下发时就确定了：前置条件、专家重分配都是确定性的
    const bad = preconds.find((p) => !p.ok && p.key !== 'slots' && p.key !== 'ft');
    const rows = p2l.map((r) => [...r]);
    const deadAll = deadEpRanks(ranks.flatMap((r, i) => (removed.has(r) || dead.includes(r) ? [i] : [])), c.tp);
    markDead(rows, deadAll, nLocal);
    const marked = rows.map((r) => [...r]);
    let err = '', re: [number, number][] = [];
    if (!bad) { try { re = redistribute(rows, c.nLogical, nLocal); } catch (e) { if (e instanceof RedundancyError) err = e.message; else throw e; } }
    const changed = rows.map((row, l) => row.flatMap((x, s) => (x !== marked[l][s] ? [s] : [])));
    const reloadGB = new Array<number>(ranks.length * c.tp).fill(0);
    changed.forEach((slots) => slots.forEach((s) => { reloadGB[Math.floor(s / nLocal)] += c.expertMB / 1024; }));
    const reloadSec = Math.max(0, ...reloadGB) * 1024 / c.diskMBps;
    const steps: [string, number][] = [
      ['轮次签到（dp_store）', T.checkin], ['DP 组按存活 rank 重建', T.groups], ['前置条件检查', T.precheck], ['设备复位、进程组重建', T.reset],
      ['清 all2all 缓冲、重放掩码', T.clean], ['专家重分配', T.redist], [`从磁盘重载专家权重（最多 ${Math.max(0, ...reloadGB).toFixed(1)} GB / rank）`, reloadSec], ['空批验证', T.dummy], ['存活 rank 投票', T.vote],
    ];
    const failAt = bad ? 2 : err ? 5 : -1, msg = bad ? bad.error! : err;
    runPhases(survivors, steps, () => {
      for (const d of dead) { removed.add(d); setState(d, 'removed', '已摘除'); }
      p2l = rows; q = calcQ(p2l); reloadTotal += reloadGB.reduce((a, b) => a + b, 0); reassigned += re.length;
      for (const r of survivors) setState(r, 'healthy');
      snap(t, 'scale_down', `摘掉 DP rank ${[...removed].sort((a, b) => a - b).join('、')} 以后`, p2l, changed, reloadGB);
      flags.push({ t, coordinatorDisabled: true, eplbSuppressed: true });
      orch.push({ t, method: 'GET', path: '/v1/fault_tolerance/status', to: survivors, status: '200', note: `全部 healthy；${re.length} 个（层，专家）换了位置，共重载 ${reloadGB.reduce((a, b) => a + b, 0).toFixed(1)} GB` });
      log(-1, 'good', `缩容完成：${survivors.length} 个引擎继续接业务。DP 协调器停用，EPLB 重平衡停用`);
      if (incident) incident.outcome = `减卡缩容，DP ${survivors.length + dead.length} → ${survivors.length}`;
      serve();
    }, failAt, () => {
      for (const r of survivors) { aborted(eng[r].sched.abortAll()); setState(r, 'dead', 'Recovery failed; full restart required'); }
      if (err) snap(t, 'failed', '缩容失败：冗余槽位不够', marked, marked.map(() => []), reloadGB.map(() => 0), err, [...removed, ...dead]);
      orch.push({ t, method: 'GET', path: '/v1/fault_tolerance/status', to: survivors, status: '200', note: `全部 dead：${msg}` });
      log(-1, 'bad', `缩容失败（终态）：${msg}`);
      recovering = false;
    });
  };

  const retry = (targets: number[], abort: boolean) => {
    recovering = true; round++;
    const id = `ft-round-${round}`, kind = incident!.kind, uce = kind === 'uce-kv' || kind === 'uce-nonkv';
    orch.push({ t, method: 'POST', path: '/v1/fault_tolerance/apply', to: targets, body: { instruction: 'retry', params: abort ? { abort: true } : {}, request_id: id }, status: '202', note: abort ? '带 abort=true 重发：KV 区的内存错误要求全部引擎放弃在跑的请求' : '原样恢复，不减卡' });
    if (incident) { incident.acted = t; incident.action = abort ? 'retry（abort）' : 'retry'; }
    log(-1, 'info', `编排器下发 retry${abort ? '（abort=true）' : ''}`);
    const head: [string, number][] = [['轮次签到（dp_store）', T.checkin], ['DP 组重建', T.groups]];
    if (uce) head.push(['停设备、定位内存错误', T.classify]);
    if (kind === 'uce-nonkv') {
      // 错误不在 KV 区：修不了数据，出事的那个 DP 的工作进程退出，其余引擎继续隔离
      runPhases(targets, head, () => {}, head.length - 1, () => {
        const v = incident!.rank;
        aborted(eng[v].sched.abortAll()); setState(v, 'dead', 'HbmUceNonKvFault：工作进程退出');
        for (const r of targets) if (r !== v) setState(r, 'unhealthy', '隔离中');
        orch.push({ t, method: 'GET', path: '/v1/fault_tolerance/status', to: targets, status: '200', note: `rank ${v} dead（内存错误落在权重区）；其余 unhealthy` });
        log(v, 'bad', '内存错误落在权重区，这个 DP 的工作进程退出；其余引擎保持隔离');
        recovering = false;
      });
      return;
    }
    if (kind === 'uce-kv' && !abort) {
      runPhases(targets, head, () => {}, head.length - 1, () => {
        for (const r of targets) setState(r, 'unhealthy', 'HBM prefix recovery requires retry with abort=True on every worker');
        orch.push({ t, method: 'GET', path: '/v1/fault_tolerance/status', to: targets, status: '200', note: '仍然 unhealthy：HBM prefix recovery requires retry with abort=True on every worker' });
        log(-1, 'warn', '内存错误落在 KV 区：要求每个引擎都带 abort=true 重试');
        recovering = false; kvNeedsAbort = true;
      });
      return;
    }
    const steps: [string, number][] = [...head, ['设备复位、进程组重建', T.reset], ['清 all2all 缓冲', T.clean]];
    if (kind === 'uce-kv') steps.push(['清前缀缓存、重捕获图、重建 MC2 通信器', T.graph]);
    steps.push(['全体投票', T.vote]);
    if (abort) for (const r of targets) aborted(eng[r].sched.abortAll());
    runPhases(targets, steps, () => {
      for (const r of targets) setState(r, 'healthy');
      orch.push({ t, method: 'GET', path: '/v1/fault_tolerance/status', to: targets, status: '200', note: '全部 healthy，容量不变' });
      log(-1, 'good', '重试恢复完成，容量不变');
      if (incident) incident.outcome = '原样恢复（retry）';
      kvNeedsAbort = false; serve();
    });
  };
  const poll = () => {
    if (phase !== 'faulted' || recovering || c.strategy !== 'ft') return;
    const grp = inGroup(), st = grp.map((e) => apiStatus(e.state));
    const sig = st.join(',');
    if (sig !== lastSig) { lastSig = sig; orch.push({ t, method: 'GET', path: '/v1/fault_tolerance/status', to: grp.map((e) => e.rank), status: '200', note: grp.map((e, i) => `rank ${e.rank} ${st[i]}`).join('，') }); }
    if (st.some((s) => s === 'healthy' || s === 'diagnosing')) return;   // 还有引擎没报出故障，指令会被拒
    if (incident && incident.detected == null) incident.detected = t;
    const survivors = grp.filter((e) => e.state === 'unhealthy').map((e) => e.rank), dead = grp.filter((e) => e.state === 'dead').map((e) => e.rank);
    if (!survivors.length) { restart('没有可恢复的引擎'); return; }
    if (dead.length) scaleDown(survivors, dead); else retry(survivors, kvNeedsAbort);
  };

  const INFO: Record<FaultKind, string> = { kill: '工作进程被杀（卡掉线）', transient: '一次性异常（RuntimeError）', 'uce-kv': 'HBM 多比特错误，落在 KV 区', 'uce-nonkv': 'HBM 多比特错误，落在权重区' };
  const onFault = (kind: FaultKind, r: number) => {
    if (phase === 'down') return;
    if (phase !== 'serving') { at(t + 1, () => onFault(kind, r), true); return; }   // 上一次故障还没处理完，排到后面
    if (r < 0 || r >= eng.length || eng[r].state !== 'healthy') { log(r, 'info', `rank ${r} 不在服务中，这次故障注入被忽略`); return; }
    phase = 'faulted'; lastSig = ''; kvNeedsAbort = false;
    incident = { kind, rank: r, t0: t, detected: null, acted: null, action: '', recovered: null, outcome: '' };
    incidents.push(incident);
    log(r, 'bad', `rank ${r}：${INFO[kind]}`);
    const peers = eng.filter((e) => e.state === 'healthy' && e.rank !== r).map((e) => e.rank);
    if (kind === 'kill') hwDead.add(r);
    if (c.strategy === 'restart') {
      // 没开容错：异常直接让进程退出。其余引擎卡到算子超时，然后也退出
      aborted(eng[r].sched.abortAll()); setState(r, 'dead', kind === 'kill' ? '进程被杀' : '异常退出');
      for (const p of peers) setState(p, 'hung', '卡在 all2all，等算子超时');
      at(t + c.npuOpTimeout, () => { for (const p of peers) { aborted(eng[p].sched.abortAll()); setState(p, 'dead', '算子超时，进程退出'); } if (incident) incident.detected = t; log(-1, 'bad', '其余引擎算子超时退出：没开容错，整个实例都没了'); });
      at(t + c.npuOpTimeout + c.pollSec, () => restart('存活探针失败'));
      return;
    }
    if (kind === 'kill') {
      setState(r, 'hung', '工作进程没了');
      at(t + T.execFail, () => { aborted(eng[r].sched.abortAll()); setState(r, 'dead', 'EngineDeadError'); log(r, 'bad', `rank ${r} 的引擎发现工作进程退出，状态 DEAD，上面的请求全部中止`); });
    } else {
      toUnhealthy(r, kind === 'transient' ? 'RuntimeError' : 'HbmUceFault');
    }
    for (const p of peers) setState(p, 'hung', '卡在 all2all，等算子超时');
    at(t + c.npuOpTimeout, () => {
      for (const p of peers) if (eng[p].state === 'hung') toUnhealthy(p, 'RuntimeError（HCCL 超时）');
      log(-1, 'warn', `其余 ${peers.length} 个引擎算子超时（${c.npuOpTimeout} s），抛异常，进入 UNHEALTHY；${c.policy === 'recompute' ? '在跑的请求抢占回队列' : '未完成的请求全部中止'}`);
    });
    if (c.strategy === 'wait') {
      at(t + c.npuOpTimeout + T.diag + c.recoveryTimeout, () => {
        if (incident) incident.detected = incident.detected ?? incident.t0 + c.npuOpTimeout + T.diag;
        for (const e of eng) if (e.state === 'unhealthy') { aborted(e.sched.abortAll()); setState(e.rank, 'dead', '等不到指令，异常重新抛出'); }
        log(-1, 'bad', `等了 ${c.recoveryTimeout} s 没有恢复指令，引擎把异常重新抛出，进程退出`);
        at(t + c.pollSec, () => restart('存活探针失败'));
      });
    }
  };

  at(c.faultAt, () => onFault(c.faultKind, c.faultRank), true);
  if (c.fault2) at(c.fault2At, () => onFault('kill', c.fault2Rank), true);
  every(c.pollSec, poll);
  every(c.retrySec, retryGw);

  // ── 主循环 ──
  let tokBefore = 0, tokAfter = 0, tAfter0 = -1;
  while (t < D) {
    while (timers.length && timers[0].t <= t) timers.shift()!.fn();
    while (ai < all.length && all[ai].arrival <= t) { const r = all[ai++]; if (!route(r)) gw.push(r); }
    const act = phase === 'serving' ? eng.filter((e) => e.state === 'healthy') : [];
    const next = Math.min(timers.length ? timers[0].t : Infinity, ai < all.length ? all[ai].arrival : Infinity, D);
    if (!act.some((e) => e.sched.unfinished > 0)) {
      if (phase !== 'serving') outage += next - t;   // 从故障发生到重新出 token：卡住还没报出来的那一段也算
      advance(next); continue;
    }
    const plans: StepPlan[] = act.map((e) => e.sched.schedule());
    const dt = stepMs(c, plans.map((p) => c.preMs * p.prefillTokens + c.decMs * p.decodeSeqs), act.map((e) => qMaxOf(e.rank))) / 1000;
    const f = timers.find((x) => x.fault);
    if (f && f.t < t + dt && f.t >= t) { advance(Math.min(f.t, D)); continue; }   // 这一步被故障打断，没有产出
    advance(Math.min(t + dt, D));
    if (t >= D) break;
    let tok = 0;
    act.forEach((e, i) => { tok += e.sched.update(plans[i], t).tokens; });
    const b = bucket(t); series.tps[b] += tok; series.stepMs[b] += dt * 1000; stepN[b]++;
    if (!incidents.length) tokBefore += tok; else if (incidents[incidents.length - 1].recovered != null) { if (tAfter0 < 0) tAfter0 = t; tokAfter += tok; }
  }
  while (nextSample < NB) { sample(); nextSample++; }
  for (let b = 0; b < NB; b++) series.stepMs[b] = stepN[b] ? series.stepMs[b] / stepN[b] : 0;
  for (const s of segs) { while (s.length > 1 && s[s.length - 1].t0 >= D) s.pop(); s[s.length - 1].t1 = D; }

  // ── 汇总 ──
  const n = all.length, R = { arrival: new Float64Array(n), ttft: new Float32Array(n), tpot: new Float32Array(n), state: new Uint8Array(n), engine: new Int8Array(n) };
  const ttft: number[] = [], tpot: number[] = [];
  let done = 0, fs = 0, ft = 0, pending = 0, recomputed = 0, outTok = 0, stall = 0, judged = 0, met = 0;
  all.forEach((r, i) => {
    R.arrival[i] = r.arrival; R.engine[i] = r.engine;
    const a = r.firstTokenAt != null ? r.firstTokenAt - r.arrival : NaN;
    const p = r.status === 'done' && r.out > 1 ? ((r.finishAt! - r.firstTokenAt!) / (r.out - 1)) * 1000 : NaN;
    R.ttft[i] = a; R.tpot[i] = p; recomputed += r.recomputed; outTok += r.out; stall = Math.max(stall, r.maxGap);
    if (r.status === 'done') { done++; R.state[i] = 1; ttft.push(a); if (!Number.isNaN(p)) tpot.push(p); judged++; if (a <= c.sloTtft && !(p > c.sloTpot)) met++; }
    else if (r.status === 'failed') { R.state[i] = r.fail === 'stream' ? 2 : 3; if (r.fail === 'stream') fs++; else ft++; judged++; }
    else { pending++; R.state[i] = 0; if ((Number.isNaN(a) ? D - r.arrival : a) > c.sloTtft) judged++; }
  });
  ttft.sort((x, y) => x - y); tpot.sort((x, y) => x - y);
  const first = placements[0], last = placements.filter((p) => p.kind !== 'failed').pop()!;
  const qm = (p: Placement) => { const dead = new Set(p.deadDp); const out: number[] = []; p.ranks.forEach((rk, i) => { if (!dead.has(rk)) out.push(Math.max(...p.q.slice(i * c.tp, i * c.tp + c.tp))); }); return out; };
  const servingEnd = phase === 'serving';
  const q0 = qm(first), q1 = servingEnd ? qm(last) : [];
  const summary: Summary = {
    total: n, done, failedStream: fs, failedTimeout: ft, pending, rejects, recomputedTokens: recomputed, outTokens: outTok,
    ttftP50: pct(ttft, 0.5), ttftP95: pct(ttft, 0.95), ttftP99: pct(ttft, 0.99), tpotP50: pct(tpot, 0.5), tpotP99: pct(tpot, 0.99), maxStall: stall,
    slo: judged ? met / judged : NaN, outage,
    tpsBefore: incidents.length ? tokBefore / incidents[0].t0 : tokBefore / D, tpsAfter: tAfter0 >= 0 && D - tAfter0 > 1 ? tokAfter / (D - tAfter0) : NaN,
    capBefore: decodeCapacity(c, q0), capAfter: decodeCapacity(c, q1),
    imbalanceBefore: Math.max(...q0) * q0.length * c.tp, imbalanceAfter: q1.length ? Math.max(...q1) * q1.length * c.tp : NaN,
    engines0: c.dp, engines1: servingEnd ? eng.filter((e) => e.state === 'healthy').length : 0,
    reloadGB: reloadTotal, reassigned, restartSec: restartSecUsed,
  };
  return { cfg: c, segs, orch, events, series, reqs: R, placements, incidents, preconds, flags, summary };
}

/** 同一份业务、同一次故障，三种处置方式各跑一遍。 */
export function compare(c: ServeConfig): { strategy: Strategy; label: string; r: ServeResult }[] {
  const L: [Strategy, string][] = [['ft', '容错 + 编排器（减卡缩容 / 重试）'], ['restart', '不开容错，整实例重启'], ['wait', '开了容错但没人发指令']];
  return L.map(([strategy, label]) => ({ strategy, label, r: simulate({ ...c, strategy }) }));
}

/** 某个引擎在 t 时刻所处的时间段。 */
export function segAt(segs: Seg[], t: number): Seg {
  for (let i = segs.length - 1; i >= 0; i--) if (segs[i].t0 <= t) return segs[i];
  return segs[0];
}
/** t 时刻生效的专家放置（失败的那次尝试不算生效）。 */
export function placementAt(r: ServeResult, t: number): Placement {
  let cur = r.placements[0];
  for (const p of r.placements) if (p.t <= t && p.kind !== 'failed') cur = p;
  return cur;
}
/** t 时刻正在处理的那次故障；没有就是 null。 */
export function incidentAt(r: ServeResult, t: number): Incident | null {
  for (let i = r.incidents.length - 1; i >= 0; i--) { const x = r.incidents[i]; if (x.t0 <= t) return x.recovered != null && x.recovered < t ? null : x; }
  return null;
}
export const STATE_NAME: Record<EState, string> = { healthy: '健康', hung: '卡住（仍报健康）', diagnosing: '诊断中', unhealthy: '不健康，等指令', recovering: '恢复中', dead: '已死', removed: '已摘除', restarting: '重启中' };
