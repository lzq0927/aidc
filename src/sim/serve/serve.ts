// 推理业务仿真：一组 vLLM 引擎（DP × TP，专家并行）跑真实形态的请求，中途出故障，看容错框架怎么把业务接回来。
//
// 和上游对应的部分（vLLM 容错框架 + vllm-ascend 适配，见 docs/design/10）：
//   · 每个 DP rank 一个引擎、一个 API 服务，外面一个负载均衡。引擎里是 sched.ts 的连续批处理调度器。
//   · MoE 的收发跨全部 EP rank，所以各引擎锁步：一步的时长取最慢的那个 rank。
//   · 故障怎么被发现：出事的引擎抛异常（或进程直接没了）；其余引擎卡在和它的收发上，等 NPU 算子超时
//     （设备上的 MC2）或者 CPU 组超时（主机上的 DP 同步）才抛异常。全都空闲时没有步在跑，谁也发现不了，
//     要靠编排器发 pause。
//   · 抛异常后按 request_failure_policy 处理在跑的请求（fail 全部中止，recompute 抢占回队列），
//     状态 HEALTHY → DIAGNOSING → UNHEALTHY，新请求一律 503。工作进程没了的引擎是 DEAD；
//     引擎进程自己没了，API 服务跟着退出，状态接口连不上。
//   · 外部编排器轮询 /v1/fault_tolerance/status，向每个存活引擎发同一个 request_id 的
//     /v1/fault_tolerance/apply：pause、retry（可带 abort）或 scale_down。
//   · 每一轮恢复先签到（10 秒超时），再重建通信组、让工作进程干活，最后全体投票。
//     retry 失败不是终态，scale_down 在工作进程阶段失败是终态（DEAD，只能整机重启）。
//   · 引擎从报出故障起最多等 engine_recovery_timeout_sec，到点还没恢复就把异常重新抛出、进程退出。
//     失败的轮次不会把这个时限重新计。
//   · HBM 多比特错误：retry 时每个工作进程停设备、查错误地址、全体对齐结论。落在 KV 区要求全体带 abort；
//     落在别处，出事的 DP 退出，其余留在隔离状态，再走 scale_down。
//   · scale_down 成功以后容量不恢复；DP 协调器停用，EPLB 重平衡停用。
//
// 上游没有、这里补上的部分（都标了"假设"）：
//   · 编排器的处置策略。上游只定义了接口和每条指令的语义，没有带编排器。这里的策略照上游文档和端到端用例的做法写。
//   · 带外定位坏卡、备卡顶替、计划内重启恢复满配：属于平台运维，不在 vLLM 里。
//   · 一步的时长、恢复各阶段的耗时、模型尺寸、整机重启的固定耗时。上游只给了超时上限和端到端用例的时限。
// 没有做的：前缀缓存、推测解码、P/D 分离（KV 传输的释放和重建）、PCP、计划内的弹性扩缩（Elastic EP）、
// Runtime Guard（输出异常的检测和取证，上游没有自动恢复）。

import { initialPlacement, minRedundant, deadEpRanks, markDead, redistribute, RedundancyError, rankLoad, elasticInfo } from './eplb.ts';
import { Scheduler, newReq, type Req, type StepPlan } from './sched.ts';
import { AZURE_CONV, AZURE_CODE, type Trace } from './trace-azure.ts';

export type FaultKind = 'kill' | 'engine' | 'node' | 'transient' | 'optimeout' | 'link' | 'slow' | 'uce-kv' | 'uce-nonkv';
/** ft：开容错，有编排器；restart：不开容错，出事整机重启；wait：开了容错但没人发指令。 */
export type Strategy = 'ft' | 'restart' | 'wait';
export type Workload = 'poisson' | 'azure-conv' | 'azure-code';
export type EState = 'healthy' | 'hung' | 'diagnosing' | 'unhealthy' | 'recovering' | 'dead' | 'removed' | 'restarting' | 'draining';

export interface FaultSpec {
  name: string; group: '进程和整机' | '设备和链路' | '内存';
  /** 硬件坏了：重启也回不来，要备卡顶上或者换卡。 */
  hw: boolean;
  what: string; detect: string; action: string;
  /** 上游代码里对应的位置。 */
  src: string;
}
/** 故障模式库。每一种都对应上游代码里的一条路径。 */
export const FAULTS: Record<FaultKind, FaultSpec> = {
  kill: { name: '卡掉线（工作进程被杀）', group: '进程和整机', hw: true,
    what: '一张卡上的工作进程没了：卡从总线上掉了、驱动把进程杀了、内存耗尽被系统杀掉。',
    detect: '这个引擎的监视线程发现工作进程退出，状态直接到 DEAD。其余引擎卡在和它的收发上，等超时才报 UNHEALTHY。',
    action: 'scale_down：摘掉它所在的 DP rank（TP 大于 1 时同组的好卡一起停用）。',
    src: 'multiproc_executor.py monitor_workers → engine_core_sentinel.py on_fault / on_executor_failed' },
  engine: { name: '引擎进程崩溃', group: '进程和整机', hw: false,
    what: 'EngineCore 进程自己退出：主机内存耗尽、没接住的异常。卡没坏。',
    detect: 'API 服务发现引擎没了，默认跟着退出，状态接口连不上；编排器把连不上当成 DEAD。其余引擎等超时。',
    action: 'scale_down 摘掉它。卡没坏，之后做一次计划内重启就能回到满配。',
    src: 'core_client.py monitor_engine_cores（VLLM_KEEP_ALIVE_ON_ENGINE_DEATH 默认关）' },
  node: { name: '整节点掉电', group: '进程和整机', hw: true,
    what: '一个计算节点整个没了：掉电、内核崩溃。这个节点上的 DP rank 同时失联；备卡如果在同一个节点，也一起没。',
    detect: '这些引擎的状态接口全部连不上。别的节点上的引擎等超时。',
    action: 'scale_down 一次摘掉这个节点上的全部 rank。冗余槽位给得够才摘得掉；不够的话，缩容失败是终态，转整实例重启。实例只占一个节点时，全部引擎一起没，只能等人来修。',
    src: 'engine_core_sentinel.py scale_down（removed_dp_ranks 可以有多个）、eplb_redistribute.py' },
  transient: { name: '软件异常（一次性）', group: '设备和链路', hw: false,
    what: '某一步里抛了异常：一次算子报错、一次内存分配失败。设备本身没坏。',
    detect: '出事的引擎马上报 UNHEALTHY，fault_info 是异常类型。其余引擎等超时。',
    action: 'retry：设备复位、通信组重建，容量不变。',
    src: 'npu_worker_sentinel.py fault_barrier_wrapper → engine_core_sentinel.py retry' },
  optimeout: { name: '设备挂死（算子不返回）', group: '设备和链路', hw: false,
    what: '一张卡上的算子一直不返回：固件卡死、设备任务队列堵住。',
    detect: '这张卡自己也要等 NPU 算子超时才抛异常。全部引擎差不多同时报 UNHEALTHY，从状态上看不出是谁的问题。',
    action: 'retry：stop_device / restart_device 把设备拉回来。',
    src: 'worker.py set_op_timeout_ms、platform.py apply_fault_tolerance_comm_settings（HCCL_EXEC_TIMEOUT）' },
  link: { name: '互联链路故障（持续）', group: '设备和链路', hw: true,
    what: '一张卡的互联端口或光模块坏了，卡间的收发一直不通。',
    detect: '全部引擎等超时后报 UNHEALTHY。昇腾上 MC2 算子自己不标记是谁没到（掩码只在恢复时由主机写），状态里看不出坏的是哪张。',
    action: 'retry 会再次超时失败，不是终态。失败够次数以后，靠带外告警定位坏卡、结束它的进程，再 scale_down；定位不了就整实例重启。',
    src: 'npu_communicator.py（support_fault_tolerance = False）、engine_core_sentinel.py _recover_and_vote（terminal=False）' },
  slow: { name: '慢节点（卡顿，没坏）', group: '设备和链路', hw: false,
    what: '一个 rank 卡了一阵：第一次遇到新形状现编译、主机被别的进程抢占。硬件和软件都没坏。',
    detect: '卡顿比超时短：全体跟着停一会儿，不算故障。比超时长：其余引擎按超时报故障，属于误判；慢的那个回来以后等不到同伴，再等一个超时。',
    action: 'retry。超时设得越短，误判越多；上游文档专门提醒了这一点。',
    src: 'vllm/docs/serving/expert_parallel_deployment.md（all2all-timeout-seconds 一节）' },
  'uce-kv': { name: '内存多比特错误，落在 KV 区', group: '内存', hw: false,
    what: 'HBM 上出了不可纠正的多比特错误，地址落在 KV 缓存里。',
    detect: '访问到坏地址的那一步抛异常。其余引擎等超时。',
    action: 'retry 时每个工作进程停设备、查错误地址、全体对齐结论。要求每个引擎都带 abort=true：放弃在跑的请求，把坏的存储标记为可用，清受影响 DP 的前缀缓存，全部 rank 重捕获图、重建 MC2 通信器。已经缩过容的实例做不了，只能重启。',
    src: 'uce_fault.py classify_uce_after_stop、npu_worker_sentinel.py _agree_retry、graph_recovery.py、patch_engine_core_sentinel.py' },
  'uce-nonkv': { name: '内存多比特错误，落在权重区', group: '内存', hw: true,
    what: '错误地址不在 KV 缓存里（权重或别的内存）。数据没法原地修。',
    detect: '访问到坏地址的那一步抛异常。其余引擎等超时。',
    action: 'retry 的分类结论是 non_kv：全部设备先复位，出事的 DP 的工作进程退出（DEAD），其余引擎留在隔离状态；编排器再发 scale_down 摘掉它。',
    src: 'npu_worker_sentinel.py _repair_non_kv_fault' },
};
export const FAULT_KINDS = Object.keys(FAULTS) as FaultKind[];

/** 开容错的启动要求（上游的校验和强制设置）。这里的仿真默认都满足。 */
export const FT_REQUIREMENTS: { label: string; why: string }[] = [
  { label: '每个引擎一个 API 服务进程（--api-server-count=1）', why: '容错假定一个客户端只管一个引擎' },
  { label: '外部负载均衡模式（--data-parallel-rank 或 --data-parallel-external-lb）', why: '每个 DP rank 单独起服务，编排器逐个下发指令' },
  { label: '开专家并行，MoE 通信走 MC2 或 MegaMoe', why: '死 rank 留在设备的 EP 组里，靠 elastic_info 或 rank 掩码跳过' },
  { label: 'DP 同步走 CPU 组', why: '恢复只重建 CPU 组' },
  { label: '显式设 --cpu-distributed-timeout-seconds', why: '默认是 PyTorch 的 1800 秒，等于发现不了' },
  { label: 'npu_op_timeout_seconds（默认 60 秒）', why: '派生 HCCL_EXEC_TIMEOUT=T 和 HCCL_EVENT_TIMEOUT=T+1' },
  { label: 'TASK_QUEUE_ENABLE=0；TP 大于 1 时 TORCH_HCCL_ASYNC_ERROR_HANDLING=0', why: 'vllm-ascend 开容错时强制设置' },
  { label: '不支持 PCP；MoE 草稿模型要登记到 EPLB，EP 规模和主模型一致', why: '否则草稿模型的专家放置还指向死 rank' },
];

/** 一轮恢复的签到超时，秒。上游写死的常量 _ROUND_CHECKIN_TIMEOUT_SEC。 */
export const CHECKIN_TIMEOUT = 10;

export interface Timing {
  /** 引擎发现自己的工作进程没了。 */
  execFail: number;
  /** DIAGNOSING 停留的时间（查询掩码）。 */
  diag: number;
  checkin: number; groups: number; precheck: number; reset: number; clean: number; redist: number; dummy: number; vote: number;
  /** 停设备任务、查 HBM 错误地址。 */
  classify: number;
  /** 全体工作进程对齐分类结论（TCPStore）。 */
  agree: number;
  /** 图重新捕获、MC2 通信器重建。 */
  graph: number;
  /** pause：等设备上的活干完。 */
  pause: number;
  /** 重建 dp_store。 */
  store: number;
  /** 编排器结束一个引擎的进程。 */
  kill: number;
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
  /** 慢节点卡多久，秒。 */
  slowSec: number;
  fault2: boolean; fault2Kind: FaultKind; fault2At: number; fault2Rank: number;
  strategy: Strategy; policy: 'recompute' | 'fail';
  pollSec: number;
  /** npu_op_timeout_seconds：设备上的收发等多久。 */
  npuOpTimeout: number;
  /** --cpu-distributed-timeout-seconds：主机上的 CPU 组收发等多久。 */
  cpuTimeout: number;
  /** 其余引擎卡在哪。auto：按故障落在一步里的位置定（开头的固定开销算主机侧）。 */
  detectPath: 'npu' | 'cpu' | 'auto';
  recoveryTimeout: number;
  /** 编排器看到有引擎 DEAD、其余还报健康时，先发 pause。 */
  proactivePause: boolean;
  /** 编排器的毛病：第一轮指令给各引擎发了不同的 request_id，或者漏发一个引擎。 */
  orchBug: 'none' | 'rid' | 'partial';
  /** retry 失败几次以后升级处置。 */
  maxRetry: number;
  /** 有带外告警（设备管理面）能指出坏的是哪张卡。 */
  oobLocate: boolean;
  /** 同一个柜里紧跟在业务卡后面的备卡数。整实例重启时顶替坏卡。 */
  spare: number;
  /** 计划内恢复满配的时刻（摘流、排空、重启）。0 是不做。 */
  restoreAt: number;
  /** 排空最多等多久。 */
  drainSec: number;
  cardsPerNode: number;
  retrySec: number; clientTimeout: number;
  restartFixedSec: number; diskMBps: number;
  baseMs: number; decMs: number; preMs: number; moeShare: number; commMs: number;
  timing: Timing;
}

export const TIMING: Timing = { execFail: 0.5, diag: 0.2, checkin: 0.3, groups: 1, precheck: 0.1, reset: 3, clean: 0.5, redist: 0.1, dummy: 0.5, vote: 0.1, classify: 1, agree: 0.2, graph: 8, pause: 0.3, store: 0.5, kill: 1 };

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
  faultKind: 'kill', faultAt: 60, faultRank: 1, slowSec: 25, fault2: false, fault2Kind: 'kill', fault2At: 240, fault2Rank: 2,
  strategy: 'ft', policy: 'recompute', pollSec: 2, npuOpTimeout: 10, cpuTimeout: 15, detectPath: 'npu', recoveryTimeout: 120,
  proactivePause: true, orchBug: 'none', maxRetry: 1, oobLocate: true, spare: 0, restoreAt: 0, drainSec: 30, cardsPerNode: 8,
  retrySec: 1, clientTimeout: 30,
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
export interface OrchCall { t: number; method: 'GET' | 'POST' | '—'; path: string; to: number[]; body?: unknown; resp?: unknown; status: string; note: string }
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
  /** planned：计划内恢复满配，不是故障。 */
  kind: FaultKind | 'planned'; rank: number;
  /** 这次故障里先后失联的 DP rank。 */
  ranks: number[];
  t0: number;
  /** 其余引擎靠什么发现的。 */
  path: string;
  /** 全部存活引擎都报出故障的时刻。 */
  detected: number | null;
  /** 编排器发出最后一条恢复指令的时刻，和指令名。 */
  acted: number | null; action: string;
  /** 先后做了哪些处置。 */
  chain: string[];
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
export interface CardSnap {
  t: number;
  /** 各 DP rank 此刻占的卡（柜内序号）。 */
  map: number[][];
  /** 坏了的卡。 */
  bad: number[];
  /** 还没用上的备卡。 */
  spare: number[];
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
  /** 卡的归属随时间的变化：坏卡、备卡顶替。 */
  cards: CardSnap[];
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
  interface Eng {
    rank: number; state: EState; sched: Scheduler;
    /** 状态接口里的 fault_info：异常的类名。 */
    info: string;
    ftState: '' | 'recovering' | 'failed'; ftError: string; rid: string;
    /** 到这个时刻还没恢复，异常重新抛出、进程退出。 */
    deadline: number;
    /** 每次回到健康或者进程没了就加一，用来作废旧的定时器。 */
    epoch: number;
    /** 进程没了，状态接口连不上。 */
    unreachable: boolean;
    /** 卡在一次收发上：非 0 是那次等待的编号。 */
    stuck: number;
    paused: boolean;
  }
  const eng: Eng[] = ranks.map((rank) => ({ rank, state: 'healthy', sched: new Scheduler(schedCfg), info: '', ftState: '', ftError: '', rid: '', deadline: Infinity, epoch: 0, unreachable: false, stuck: 0, paused: false }));
  const segs: Seg[][] = eng.map(() => [{ t0: 0, t1: D, state: 'healthy' as EState, label: '' }]);
  let t = 0;
  let phase: 'serving' | 'faulted' | 'restarting' | 'down' = 'serving';
  let incident: Incident | null = null;
  /** 状态接口上看到的状态。卡住还没超时的引擎仍然报 healthy；恢复中的报 unhealthy。 */
  const apiStatus = (e: Eng) => (e.unreachable ? 'unreachable' : e.state === 'healthy' || e.state === 'hung' || e.state === 'draining' ? 'healthy' : e.state === 'recovering' ? 'unhealthy' : e.state);
  const inGroup = () => eng.filter((e) => e.state !== 'removed');
  const setState = (r: number, state: EState, label = '') => {
    const s = segs[r], last = s[s.length - 1];
    if (last.state === state && last.label === label) return;
    if (last.t0 >= t) s.pop(); else last.t1 = t;
    s.push({ t0: t, t1: D, state, label }); eng[r].state = state;
    // 全部在组引擎都不再报健康：故障算是完全暴露了
    if (phase === 'faulted' && incident && incident.detected == null && incident.kind !== 'planned' && !inGroup().some((e) => { const a = apiStatus(e); return a === 'healthy' || a === 'diagnosing'; })) incident.detected = t;
  };
  const events: Ev[] = [], orch: OrchCall[] = [], incidents: Incident[] = [];
  const flags: ServeResult['flags'] = [{ t: 0, coordinatorDisabled: false, eplbSuppressed: false }];
  const log = (rank: number, level: Ev['level'], text: string) => events.push({ t, rank, level, text });

  // ── 卡：业务卡按 DP rank、TP rank 顺序排，备卡紧跟在后面 ──
  const nCards = c.dp * c.tp;
  const cardMap = eng.map((e) => Array.from({ length: c.tp }, (_, k) => e.rank * c.tp + k));
  const badCards = new Set<number>();
  let spares = Array.from({ length: c.spare }, (_, i) => nCards + i);
  const nodeOf = (card: number) => Math.floor(card / c.cardsPerNode);
  const cards: CardSnap[] = [];
  const snapCards = () => {
    const s: CardSnap = { t, map: cardMap.map((x) => [...x]), bad: [...badCards].sort((a, b) => a - b), spare: [...spares] };
    if (cards.length && cards[cards.length - 1].t === t) cards[cards.length - 1] = s; else cards.push(s);
  };
  const hurt = (list: number[]) => { for (const cd of list) badCards.add(cd); spares = spares.filter((s) => !badCards.has(s)); snapCards(); };
  snapCards();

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
    for (const e of eng) { if (e.state === 'healthy' || e.state === 'draining') a++; if (e.state === 'removed' || e.state === 'dead' || e.state === 'restarting') continue; w += e.sched.waiting.length; r += e.sched.running.length; kv = Math.max(kv, e.sched.usedBlocks / c.kvBlocks); series.engRun[e.rank][b] = e.sched.running.length; series.engWait[e.rank][b] = e.sched.waiting.length; }
    series.gateway[b] = gw.length; series.queue[b] = w; series.running[b] = r; series.kv[b] = kv; series.alive[b] = a;
  };
  const advance = (to: number) => { while (nextSample <= to && nextSample < NB) { sample(); nextSample++; } t = to; };

  // ── 请求、网关、负载均衡 ──
  const all = genRequests(c);
  let ai = 0, rejects = 0, outage = 0, draining = false;
  const fail = (r: Req, why: Req['fail']) => { r.status = 'failed'; r.fail = why; r.finishAt = t; };
  const route = (r: Req): boolean => {
    let best = -1, load = Infinity;
    // 负载均衡只看得到引擎上报的状态：卡住还没超时的引擎仍然报 HEALTHY，请求照样进去排队。排空时整个实例已经从负载均衡上摘掉
    if (!draining) for (const e of eng) if ((e.state === 'healthy' || e.state === 'hung') && e.sched.unfinished < load) { best = e.rank; load = e.sched.unfinished; }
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
  const every = (period: number, fn: () => void) => { let due = period; const tick = () => { fn(); due += period; if (due < D) at(due, tick); }; at(due, tick); };

  // ── 故障、检测、恢复 ──
  const TERMINAL = 'Recovery failed; full restart required';
  const NOT_JOINED = (id: string) => `[FT] Not all engines joined recovery round '${id}' within ${CHECKIN_TIMEOUT}s; the same request_id must be sent to every engine.`;
  let round = 0, pauseN = 0, roundGen = 0, stuckSeq = 0, lastSig = '', restartSecUsed = 0, reloadTotal = 0, reassigned = 0;
  /** 正在跑的那一轮恢复。 */
  let cur: { kind: 'retry' | 'scale_down'; targets: number[]; terminal: boolean } | null = null;
  /** 要等有步在跑才会发生的事（空闲时出的故障）。 */
  let latent = null as (() => void) | null;
  /** 故障落在当前这一步开始后多久，秒。 */
  let stepOff = 0;
  let coordOff = false, failedRetries = 0, orchBugLeft = false, busyUntil = 0, linkBad = -1;
  /** 还没处理掉的 HBM 多比特错误。 */
  let uce: { rank: number; cls: 'kv' | 'non_kv' } | null = null;
  const ip = (rank: number) => `10.0.0.${10 + rank}`;
  const proc = (k: FaultKind) => k === 'kill' || k === 'engine' || k === 'node';
  /** 没有空闲暂停时（缩容以后），引擎一直在跑空批。 */
  const stepping = () => coordOff || eng.some((e) => (e.state === 'healthy' || e.state === 'hung' || e.state === 'draining') && e.sched.unfinished > 0);
  const PATH = {
    npu: { sec: c.npuOpTimeout, name: `NPU 算子超时 ${c.npuOpTimeout} s`, hang: '卡在 MoE 收发（设备侧），等 NPU 算子超时', raise: 'RuntimeError（HCCL 收发超时）' },
    cpu: { sec: c.cpuTimeout, name: `CPU 组超时 ${c.cpuTimeout} s`, hang: '卡在 DP 同步（主机侧 CPU 组），等 CPU 组超时', raise: 'RuntimeError（CPU 组收发超时）' },
  };
  const pathOf = (k: FaultKind, fromIdle: boolean): 'npu' | 'cpu' => {
    if (k === 'optimeout' || k === 'link') return 'npu';
    if (c.detectPath !== 'auto') return c.detectPath;
    // 每一步先在主机上做 DP 同步，再进前向。进程死在同步之前，同伴卡在 CPU 组上；死在前向里，同伴卡在设备的收发上
    return proc(k) && (fromIdle || stepOff < c.baseMs / 1000) ? 'cpu' : 'npu';
  };
  const maskNow = () => { const dead = new Set(deadEpRanks(deadPos(), c.tp)); return Array.from({ length: ranks.length * c.tp }, (_, i) => (dead.has(i) ? 1 : 0)); };
  const statusOf = (e: Eng): Record<string, unknown> => {
    if (e.unreachable) return { rank: e.rank, error: 'connection refused' };
    const s = apiStatus(e), o: Record<string, unknown> = { rank: e.rank, status: s };
    if (s !== 'healthy' && e.info) o.fault_info = e.info;
    // 昇腾的 MC2 算子自己不标记谁没到，掩码只有主机写进去的死 rank：第一次缩容之前全是 0
    if (s === 'unhealthy') o.mask = maskNow();
    if (e.ftState) { o.ft_state = e.ftState; o.last_ft_request_id = e.rid; if (e.ftError) o.ft_error = e.ftError; }
    return o;
  };
  const serve = () => { phase = 'serving'; if (incident && incident.recovered == null) incident.recovered = t; };
  const heal = (r: number) => { const e = eng[r]; e.epoch++; e.deadline = Infinity; e.info = ''; e.ftState = ''; e.ftError = ''; e.stuck = 0; e.paused = false; e.unreachable = false; setState(r, 'healthy'); };
  const onFaultPolicy = (r: number) => { const e = eng[r]; if (c.policy === 'recompute') e.sched.preemptAll(); else aborted(e.sched.abortAll()); };

  /** 一轮恢复没走完：终态的全部 DEAD，不是终态的回到 UNHEALTHY 等下一条指令。 */
  const failRound = (targets: number[], msg: string, terminal: boolean) => {
    cur = null; roundGen++; lastSig = '';
    for (const r of targets) {
      const e = eng[r]; if (e.state !== 'recovering') continue;
      e.ftState = 'failed'; e.ftError = msg;
      if (terminal) { aborted(e.sched.abortAll()); e.info = TERMINAL; e.epoch++; e.deadline = Infinity; setState(r, 'dead', TERMINAL); }
      else setState(r, 'unhealthy', msg);
    }
  };
  /** 恢复进行到一半，参与的引擎里有一个没了：其余的卡在通信组上，等 CPU 组超时。 */
  const poison = (r: number) => {
    const k = cur!, g = ++roundGen;
    const rest = k.targets.filter((x) => x !== r && eng[x].state === 'recovering');
    for (const x of rest) setState(x, 'recovering', `等不到 rank ${r}（CPU 组超时 ${c.cpuTimeout} s）`);
    log(-1, 'bad', `恢复进行到一半，rank ${r} 失联：其余引擎卡在通信组上，等 CPU 组超时（${c.cpuTimeout} s）`);
    at(t + c.cpuTimeout, () => {
      if (roundGen !== g || cur !== k) return;
      failRound(rest, k.terminal ? TERMINAL : '[FT] Recovery vote failed', k.terminal);
      log(-1, 'bad', k.terminal ? 'scale_down 中途失败是终态：参与的引擎全部 DEAD，只能整实例重启' : '这一轮 retry 失败（不是终态），引擎留在 UNHEALTHY');
    });
  };
  /** 进程退出：API 服务跟着没，状态接口连不上。 */
  const exit = (r: number, label: string) => {
    const e = eng[r]; if (e.state === 'removed' || e.state === 'restarting') return;
    const inRound = !!cur && cur.targets.includes(r) && e.state === 'recovering';
    aborted(e.sched.abortAll()); e.unreachable = true; e.stuck = 0; e.epoch++; e.deadline = Infinity;
    setState(r, 'dead', label);
    if (inRound) poison(r);
  };
  /** 工作进程没了，引擎进程还在：状态 DEAD，接口还能查。 */
  const workerDead = (r: number, label: string) => {
    if (c.strategy === 'restart') { exit(r, '工作进程没了，引擎退出（没开容错）'); return; }
    const e = eng[r]; if (e.state === 'removed' || e.state === 'restarting') return;
    const inRound = !!cur && cur.targets.includes(r) && e.state === 'recovering';
    aborted(e.sched.abortAll()); e.info = 'RuntimeError'; e.stuck = 0; e.epoch++; e.deadline = Infinity;
    setState(r, 'dead', label);
    if (inRound) poison(r);
  };
  const expire = (r: number) => {
    const s = eng[r].state; if (s !== 'diagnosing' && s !== 'unhealthy' && s !== 'recovering') return;
    log(r, 'bad', `rank ${r}：[FT] No recovery within ${c.recoveryTimeout}s timeout. 异常重新抛出，进程退出`);
    exit(r, `等了 ${c.recoveryTimeout} s 没恢复，进程退出`);
  };
  /** 忙循环里抛了异常。开了容错：按策略处理在跑的请求，进 UNHEALTHY，开始计恢复期限。没开：进程退出。 */
  const raise = (r: number, info: string, label: string) => {
    const e = eng[r]; e.stuck = 0;
    if (e.state === 'dead' || e.state === 'removed' || e.state === 'restarting') return;
    if (c.strategy === 'restart') { exit(r, `${label}；没开容错，进程退出`); return; }
    onFaultPolicy(r); e.info = info;
    const ep = e.epoch;
    if (e.deadline === Infinity) { e.deadline = t + c.recoveryTimeout; at(e.deadline, () => { if (e.epoch === ep) expire(r); }); }
    setState(r, 'diagnosing', label);
    at(t + T.diag, () => { if (e.epoch === ep && e.state === 'diagnosing' && !e.stuck) setState(r, 'unhealthy', label); });
  };
  /** 卡在一次收发上，sec 秒后超时抛异常。这段时间状态接口仍然报 healthy。 */
  const hang = (r: number, sec: number, label: string, raiseLabel: string) => {
    const e = eng[r]; if (e.state !== 'healthy') return;
    const id = ++stuckSeq; e.stuck = id; setState(r, 'hung', label);
    at(t + sec, () => { if (e.stuck === id) raise(r, 'RuntimeError', raiseLabel); });
  };

  const restart = (why: string, planned = false) => {
    if (incident && incident.detected == null && !planned) incident.detected = t;
    phase = 'restarting'; roundGen++; cur = null; latent = null; uce = null; linkBad = -1; draining = false; failedRetries = 0;
    for (const e of eng) { aborted(e.sched.abortAll()); e.epoch++; e.deadline = Infinity; e.stuck = 0; e.unreachable = false; e.info = ''; e.ftState = ''; e.ftError = ''; e.paused = false; }
    const swaps: string[] = [];
    if (planned) {
      // 维护窗口：坏件换新，装回原位
      if (badCards.size) swaps.push(`更换 ${badCards.size} 张坏卡`);
      badCards.clear(); spares = Array.from({ length: c.spare }, (_, i) => nCards + i);
      cardMap.forEach((m, r) => m.forEach((_, k) => { m[k] = r * c.tp + k; }));
    } else {
      for (const m of cardMap) for (let k = 0; k < c.tp; k++) {
        if (!badCards.has(m[k]) || !spares.length) continue;
        const s = spares.shift()!; swaps.push(`卡 ${m[k]} 换成备卡 ${s}`); m[k] = s;
      }
    }
    snapCards();
    const up = eng.filter((e) => cardMap[e.rank].every((cd) => !badCards.has(cd))).map((e) => e.rank);
    orch.push({ t, method: '—', path: planned ? '计划内重启' : '整实例重启', to: up, status: '', note: why + (swaps.length ? `；${swaps.join('，')}` : '') });
    if (incident) { incident.acted = t; incident.action = planned ? '计划内重启' : '整实例重启'; incident.chain.push(incident.action + (swaps.length && !planned ? '（备卡顶替）' : '')); }
    if (!up.length) {
      phase = 'down';
      for (const e of eng) setState(e.rank, 'removed', '坏卡，拉不起来');
      log(-1, 'bad', '没有可用的卡，实例拉不起来：要等人来换件');
      if (incident) incident.outcome = '无卡可用，服务中断';
      return;
    }
    const ep = up.length * c.tp, red = fitRedundant(c.nLogical, c.nRedundant, ep);
    const perRankGB = c.denseGB + ((c.nLogical + red) / ep) * c.moeLayers * c.expertMB / 1024;
    const dur = c.restartFixedSec + perRankGB * 1024 / c.diskMBps;
    restartSecUsed = dur;
    for (const e of eng) { if (up.includes(e.rank)) setState(e.rank, 'restarting', `${planned ? '计划内重启' : '整实例重启'}（DP=${up.length}）`); else setState(e.rank, 'removed', '坏卡，不再拉起'); }
    log(-1, 'warn', `${planned ? '计划内重启' : '整实例重启'}：${why}${swaps.length ? `；${swaps.join('，')}` : ''}。以 DP=${up.length} 拉起，预计 ${dur.toFixed(0)} s`);
    at(t + dur, () => {
      ranks = up; nRed = red; nLocal = (c.nLogical + nRed) / ep; removed.clear(); p2l = build(); q = calcQ(p2l); coordOff = false;
      for (const r of up) { eng[r].sched = new Scheduler(schedCfg); heal(r); }
      snap(t, 'restart', `${planned ? '计划内重启' : '整实例重启'}后（DP=${up.length}，冗余 ${nRed}）`, p2l, p2l.map(() => []), q.map(() => 0));
      flags.push({ t, coordinatorDisabled: false, eplbSuppressed: false });
      log(-1, 'good', `重启完成，${up.length} 个引擎开始接业务`);
      if (incident) incident.outcome = planned ? `回到 DP=${up.length}` : `整实例重启，DP=${up.length}${swaps.length ? '（备卡顶替）' : ''}`;
      serve();
    });
  };

  /** 一轮恢复：按顺序走完各阶段；failAt 指定在哪个阶段结束时失败。中途被作废（参与者失联、重启）就不再往下走。 */
  const runRound = (kind: 'retry' | 'scale_down', id: string, targets: number[], steps: [string, number][], done: () => void, failAt = -1, onFail: () => void = () => {}) => {
    const g = ++roundGen; cur = { kind, targets, terminal: kind === 'scale_down' };
    for (const r of targets) { eng[r].ftState = 'recovering'; eng[r].rid = id; eng[r].ftError = ''; }
    let when = t;
    steps.forEach(([label, dur], i) => {
      if (failAt >= 0 && i > failAt) return;
      at(when, () => { if (roundGen === g) for (const r of targets) if (eng[r].state !== 'dead') setState(r, 'recovering', label); });
      when += dur;
    });
    at(when, () => { if (roundGen === g) (failAt >= 0 ? onFail : done)(); });
  };
  const sigOf = (grp: Eng[]) => JSON.stringify(grp.map((e) => ({ ...statusOf(e), mask: undefined })));
  const statusNote = (to: number[], note: string) => { orch.push({ t, method: 'GET', path: '/v1/fault_tolerance/status', to, resp: to.map((r) => statusOf(eng[r])), status: '200', note }); lastSig = sigOf(inGroup()); };

  /** 编排器把一轮指令发坏了：request_id 不一致，或者漏发一个引擎。收到的引擎等签到，10 秒后超时，不是终态。 */
  const botched = (instruction: string, targets: number[], params: Record<string, unknown>) => {
    orchBugLeft = false; round++;
    const id = `ft-round-${round}`, miss = targets[targets.length - 1];
    const sent = c.orchBug === 'partial' ? targets.slice(0, -1) : targets;
    orch.push({ t, method: 'POST', path: '/v1/fault_tolerance/apply', to: sent, body: { instruction, params, request_id: c.orchBug === 'rid' ? `${id}-<rank>` : id }, status: '202',
      note: c.orchBug === 'rid' ? '编排器的毛病：给每个引擎发了不同的 request_id。一轮恢复的协调键是按 request_id 分的，谁也等不到谁' : `编排器的毛病：漏发了 rank ${miss}。其余引擎签到时等不到它` });
    incident!.chain.push(`${instruction}（发错，签到超时）`);
    log(-1, 'warn', `编排器下发 ${instruction}，但${c.orchBug === 'rid' ? '各引擎的 request_id 不一样' : `漏了 rank ${miss}`}`);
    const g = ++roundGen; cur = { kind: 'retry', targets: sent, terminal: false };
    for (const r of sent) { eng[r].ftState = 'recovering'; eng[r].rid = c.orchBug === 'rid' ? `${id}-${r}` : id; eng[r].ftError = ''; setState(r, 'recovering', `轮次签到：等其余引擎（最多 ${CHECKIN_TIMEOUT} s）`); }
    at(t + CHECKIN_TIMEOUT, () => {
      if (roundGen !== g) return;
      failRound(sent, NOT_JOINED(id), false);
      statusNote(targets, `签到超时，这一轮作废（不是终态）；恢复期限不会因此重新计`);
      log(-1, 'bad', `签到 ${CHECKIN_TIMEOUT} s 超时：这一轮作废，引擎留在 UNHEALTHY。恢复期限照旧在走`);
    });
  };

  const scaleDown = (survivors: number[], dead: number[]) => {
    const params: Record<string, unknown> = { removed_dp_ranks: dead };
    const storeHost = Math.min(...inGroup().map((e) => e.rank)), moveStore = dead.includes(storeHost);
    if (moveStore) { params.dp_master_ip = ip(Math.min(...survivors)); params.dp_store_port = 29500 + round + 1; }
    if (orchBugLeft && survivors.length > 1) { botched('scale_down', survivors, params); return; }
    round++;
    const id = `ft-round-${round}`;
    orch.push({ t, method: 'POST', path: '/v1/fault_tolerance/apply', to: survivors, body: { instruction: 'scale_down', params, request_id: id }, status: '202', note: `摘掉 DP rank ${dead.join('、')}；每个存活引擎收到同一个 request_id${moveStore ? '。dp_store 原来的主在被摘的 rank 上，要指定新的' : ''}` });
    incident!.acted = t; incident!.action = 'scale_down'; incident!.chain.push('scale_down');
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
      ['轮次签到（dp_store）', T.checkin], ['DP 组按存活 rank 重建', T.groups], ['前置条件检查', T.precheck], ['停设备任务、设备复位、进程组重建', T.reset],
      ['清收发缓冲、重放死 rank 掩码', T.clean], ['专家重分配', T.redist], [`从磁盘重载专家权重（最多 ${Math.max(0, ...reloadGB).toFixed(1)} GB / rank）`, reloadSec], ['空批验证', T.dummy], ['存活 rank 投票', T.vote],
    ];
    if (moveStore) steps.unshift(['重建 dp_store（原来的主在被摘的 rank 上）', T.store]);
    const off = moveStore ? 1 : 0, failAt = bad ? 2 + off : err ? 5 + off : -1, msg = bad ? bad.error! : err;
    runRound('scale_down', id, survivors, steps, () => {
      cur = null;
      for (const d of dead) { removed.add(d); setState(d, 'removed', '已摘除'); if (d === linkBad) linkBad = -1; }
      p2l = rows; q = calcQ(p2l); reloadTotal += reloadGB.reduce((a, b) => a + b, 0); reassigned += re.length; coordOff = true;
      for (const r of survivors) heal(r);
      snap(t, 'scale_down', `摘掉 DP rank ${[...removed].sort((a, b) => a - b).join('、')} 以后`, p2l, changed, reloadGB);
      flags.push({ t, coordinatorDisabled: true, eplbSuppressed: true });
      statusNote(survivors, `全部 healthy；${re.length} 个（层，专家）换了位置，共重载 ${reloadGB.reduce((a, b) => a + b, 0).toFixed(1)} GB`);
      log(-1, 'good', `缩容完成：${survivors.length} 个引擎继续接业务。DP 协调器停用（空闲时也一直跑空批），EPLB 重平衡停用`);
      incident!.outcome = `减卡缩容，DP ${survivors.length + dead.length} → ${survivors.length}`;
      serve();
    }, failAt, () => {
      failRound(survivors, msg, true);
      if (err) snap(t, 'failed', '缩容失败：冗余槽位不够', marked, marked.map(() => []), reloadGB.map(() => 0), err, [...removed, ...dead]);
      statusNote(survivors, `全部 dead：${msg}`);
      log(-1, 'bad', `缩容失败（终态）：${msg}`);
    });
  };

  const retry = (targets: number[], abort: boolean) => {
    const params: Record<string, unknown> = abort ? { abort: true } : {};
    if (orchBugLeft && targets.length > 1) { botched('retry', targets, params); return; }
    round++;
    const id = `ft-round-${round}`;
    orch.push({ t, method: 'POST', path: '/v1/fault_tolerance/apply', to: targets, body: { instruction: 'retry', params, request_id: id }, status: '202', note: abort ? '带 abort=true 重发：KV 区的内存错误要求每个引擎都放弃在跑的请求' : '原样恢复，不减卡' });
    incident!.acted = t; incident!.action = abort ? 'retry（abort）' : 'retry'; incident!.chain.push(incident!.action);
    log(-1, 'info', `编排器下发 retry${abort ? '（abort=true）' : ''}`);
    // 昇腾上每次 retry 都先停设备、查内存错误地址，全体工作进程对齐结论
    const head: [string, number][] = [['轮次签到（dp_store）', T.checkin], ['DP 组重建', T.groups], ['停设备任务、查内存错误地址', T.classify], ['全体对齐分类结论', T.agree]];
    const u = uce;
    if (u && u.cls === 'non_kv') {
      // 错误不在 KV 区：数据修不了。先让全部设备复位，再让出事的 DP 的工作进程退出；其余引擎留在隔离状态
      runRound('retry', id, targets, [...head, ['全部设备复位（修好以后出事的 DP 才退出）', T.reset]], () => {}, head.length, () => {
        cur = null; roundGen++; uce = null;
        workerDead(u.rank, '内存错误落在权重区：工作进程退出');
        for (const r of targets) if (r !== u.rank && eng[r].state === 'recovering') { eng[r].ftState = 'failed'; eng[r].ftError = 'Peer DP has non-KV UCE; this worker remains quarantined'; setState(r, 'unhealthy', '隔离中：别的 DP 有权重区内存错误'); }
        statusNote(targets, `分类结论 non_kv：rank ${u.rank} dead，其余 unhealthy（隔离）`);
        log(u.rank, 'bad', `内存错误落在权重区：rank ${u.rank} 的工作进程退出，其余引擎保持隔离，等 scale_down`);
      });
      return;
    }
    let failAt = -1, msg = '', steps = head;
    if (u && u.cls === 'kv' && removed.size) { failAt = 3; msg = `HBM retry classification failed: Worker ${u.rank}/0: HBM UCE recovery after scale-down requires engine restart`; }
    else if (u && u.cls === 'kv' && !abort) { failAt = 3; msg = 'HBM retry classification failed: HBM prefix recovery requires retry with abort=True on every worker'; }
    else if (linkBad >= 0 && targets.includes(linkBad)) {
      // 假设：重建集合通信组时要和每张卡握手，坏端口连不上，等到算子超时
      steps = [...head, [`设备复位、集合通信组重建：连不上 rank ${linkBad}，等 NPU 算子超时`, T.reset + c.npuOpTimeout]]; failAt = steps.length - 1; msg = '[FT] Recovery vote failed';
    }
    if (failAt >= 0) {
      runRound('retry', id, targets, steps, () => {}, failAt, () => {
        if (msg === '[FT] Recovery vote failed') failedRetries++;
        failRound(targets, msg, false);
        statusNote(targets, `仍然 unhealthy：${msg}`);
        log(-1, 'warn', /abort=True/.test(msg) ? '内存错误落在 KV 区：要求每个引擎都带 abort=true 重试' : /requires engine restart/.test(msg) ? '已经缩过容的实例做不了 KV 区的内存错误恢复，只能重启' : `retry 失败（不是终态）：${msg}`);
      });
      return;
    }
    steps = [...head, ['设备复位、进程组重建', T.reset], ['清收发缓冲、重放掩码', T.clean]];
    if (u) steps.push(['把坏的存储标记为可用、清前缀缓存、全部 rank 重捕获图、重建 MC2 通信器', T.graph]);
    steps.push(['全体投票', T.vote]);
    if (abort) for (const r of targets) aborted(eng[r].sched.abortAll());
    runRound('retry', id, targets, steps, () => {
      cur = null; uce = null;
      for (const r of targets) heal(r);
      statusNote(targets, '全部 healthy，容量不变');
      log(-1, 'good', '重试恢复完成，容量不变');
      incident!.outcome = u ? '原样恢复（retry + abort，重捕获图）' : '原样恢复（retry）';
      serve();
    });
  };

  const pause = (list: Eng[]) => {
    const id = `ft-pause-${++pauseN}`;
    orch.push({ t, method: 'POST', path: '/v1/fault_tolerance/apply', to: list.map((e) => e.rank), body: { instruction: 'pause', params: {}, request_id: id }, status: '202', note: '有引擎已经出事，这几个还报健康：先 pause。准入马上关掉；空闲的很快停下进 UNHEALTHY，卡在收发上的要等到超时' });
    incident!.chain.push('pause');
    log(-1, 'info', `编排器对还报健康的 rank ${list.map((e) => e.rank).join('、')} 下发 pause`);
    latent = null;
    for (const e of list) {
      e.paused = true;
      if (e.stuck) { setState(e.rank, 'diagnosing', 'pause 已收到，准入关闭；还卡在收发上，要等超时'); continue; }
      setState(e.rank, 'diagnosing', 'pause：等设备上的活干完');
      const ep = e.epoch;
      at(t + T.pause, () => { if (e.epoch === ep && e.state === 'diagnosing' && !e.stuck) raise(e.rank, 'FaultTolerancePause', 'FaultTolerancePause（按指令停下）'); });
    }
  };

  /** retry 一直不成：有带外告警就结束坏卡所在的引擎，转 scale_down；没有就整实例重启。 */
  const escalate = () => {
    const sus = c.oobLocate && linkBad >= 0 && eng[linkBad].state === 'unhealthy' ? linkBad : -1;
    if (sus < 0) { restart(c.oobLocate ? `retry 失败 ${failedRetries} 次，带外告警也没有指出坏卡` : `retry 失败 ${failedRetries} 次，从状态接口看不出坏的是哪张卡`); return; }
    orch.push({ t, method: '—', path: '结束进程', to: [sus], status: '', note: `带外告警（设备管理面）指出 rank ${sus} 的互联端口故障：结束它的引擎进程，下一步按失联走 scale_down` });
    incident!.chain.push('带外定位、结束进程');
    log(sus, 'warn', `retry 失败 ${failedRetries} 次。带外告警指出 rank ${sus} 的互联端口故障，编排器结束它的进程`);
    busyUntil = t + T.kill;
    const ep = eng[sus].epoch;
    at(t + T.kill, () => { if (eng[sus].epoch === ep) exit(sus, '被编排器结束（互联端口故障）'); });
  };

  const NAME: Record<string, string> = { healthy: 'healthy', diagnosing: 'diagnosing', unhealthy: 'unhealthy', dead: 'dead', unreachable: '连不上' };
  const poll = () => {
    if (phase !== 'faulted') return;
    const grp = inGroup();
    // 平台的看门狗：没开容错时，一个进程退出就重建整个实例；开了容错，全部引擎都没救了才重建
    if (c.strategy === 'restart') { if (grp.some((e) => e.unreachable)) restart('有引擎进程退出，平台重建整个实例'); return; }
    if (grp.every((e) => e.state === 'dead')) { restart(c.strategy === 'wait' ? '全部引擎进程都退出了' : grp.every((e) => e.unreachable) ? '全部引擎都连不上' : '没有可恢复的引擎'); return; }
    if (c.strategy !== 'ft' || cur || t < busyUntil) return;
    const resp = grp.map(statusOf), st = grp.map(apiStatus), sig = sigOf(grp);
    if (sig !== lastSig) { lastSig = sig; orch.push({ t, method: 'GET', path: '/v1/fault_tolerance/status', to: grp.map((e) => e.rank), resp, status: '200', note: grp.map((e, i) => `rank ${e.rank} ${NAME[st[i]] ?? st[i]}`).join('，') }); }
    const healthy = grp.filter((_, i) => st[i] === 'healthy');
    if (healthy.length) {
      // 指令只在 UNHEALTHY 时才收；还报健康的引擎先让它停下来
      const todo = healthy.filter((e) => !e.paused);
      if (c.proactivePause && healthy.length < grp.length && todo.length) pause(todo);
      return;
    }
    if (st.includes('diagnosing')) return;
    const survivors = grp.filter((e) => e.state === 'unhealthy').map((e) => e.rank), dead = grp.filter((e) => e.state === 'dead').map((e) => e.rank);
    if (dead.length) { scaleDown(survivors, dead); return; }
    const err = grp.map((e) => e.ftError).find(Boolean) ?? '';
    if (/abort=True/.test(err)) { retry(survivors, true); return; }
    if (/requires engine restart|restart required/.test(err)) { restart('引擎报告只能重启：' + err.replace(/^.*: /, '')); return; }
    if (failedRetries >= Math.max(1, c.maxRetry)) { escalate(); return; }
    retry(survivors, false);
  };

  const manifest = (kind: FaultKind, r: number, fromIdle: boolean) => {
    phase = 'faulted'; lastSig = ''; failedRetries = 0; orchBugLeft = c.orchBug !== 'none';
    const P = PATH[pathOf(kind, fromIdle)], node = nodeOf(cardMap[r][0]);
    const victims = kind === 'node' ? inGroup().filter((e) => cardMap[e.rank].some((cd) => nodeOf(cd) === node)).map((e) => e.rank) : [r];
    const short = kind === 'slow' && c.slowSec < P.sec;
    const peers = eng.filter((e) => e.state === 'healthy' && !victims.includes(e.rank)).map((e) => e.rank);
    const inc: Incident = { kind, rank: r, ranks: [...victims], t0: t, path: short ? `卡顿 ${c.slowSec} s，没到超时` : !peers.length ? '没有存活的同伴' : proc(kind) && fromIdle ? '空闲，没有步在跑' : P.name, detected: null, acted: null, action: '', chain: [], recovered: null, outcome: '' };
    incident = inc; incidents.push(inc);
    log(r, 'bad', `rank ${victims.join('、')}：${FAULTS[kind].name}`);
    const peersHang = () => {
      if (!peers.length) return;
      for (const p of peers) hang(p, P.sec, P.hang, P.raise);
      at(t + P.sec, () => { if (incident === inc && phase === 'faulted') log(-1, 'warn', `其余 ${peers.length} 个引擎等到了${P.name}，抛异常${c.strategy === 'restart' ? '；没开容错，进程退出' : `，进入 UNHEALTHY；${c.policy === 'recompute' ? '在跑的请求抢占回队列' : '未完成的请求全部中止'}`}`); });
    };
    /** 进程类故障：同伴只有在跑步的时候才会卡住。 */
    const later = () => { if (!fromIdle) { peersHang(); return; } latent = peersHang; if (peers.length) log(-1, 'info', '全部引擎空闲，没有步在跑：其余引擎发现不了，继续报健康'); };
    switch (kind) {
      case 'kill':
        hurt([cardMap[r][0]]);
        setState(r, 'hung', '工作进程没了，引擎还没发现');
        at(t + T.execFail, () => { if (eng[r].state !== 'hung' || incident !== inc) return; workerDead(r, 'RuntimeError: Executor failed.'); log(r, 'bad', `rank ${r} 的引擎发现工作进程退出：${c.strategy === 'restart' ? '进程退出' : '状态 DEAD，上面的请求全部中止'}`); });
        later(); break;
      case 'engine':
        exit(r, '引擎进程退出，状态接口连不上'); later(); break;
      case 'node':
        hurt(Array.from({ length: nCards + c.spare }, (_, i) => i).filter((cd) => nodeOf(cd) === node));
        for (const v of victims) exit(v, `节点 ${node} 掉电，状态接口连不上`);
        later(); break;
      case 'transient':
        raise(r, 'RuntimeError', 'RuntimeError（这一步里抛了异常）'); peersHang(); break;
      case 'uce-kv': case 'uce-nonkv':
        uce = { rank: r, cls: kind === 'uce-kv' ? 'kv' : 'non_kv' };
        if (kind === 'uce-nonkv') hurt([cardMap[r][0]]);
        raise(r, 'RuntimeError', 'RuntimeError（设备上报内存多比特错误）'); peersHang(); break;
      case 'optimeout':
        hang(r, c.npuOpTimeout, '算子不返回，等自己的 NPU 算子超时', 'RuntimeError（NPU 算子超时）'); peersHang(); break;
      case 'link':
        linkBad = r; hurt([cardMap[r][0]]);
        hang(r, c.npuOpTimeout, '互联端口不通，卡在 MoE 收发', P.raise); peersHang(); break;
      case 'slow': {
        const e = eng[r], id = ++stuckSeq, S = c.slowSec;
        e.stuck = id; setState(r, 'hung', `卡顿 ${S} s（没坏）`);
        if (short) {
          // 比超时短：全体跟着停一会儿，谁也不抛异常
          for (const p of peers) { eng[p].stuck = ++stuckSeq; setState(p, 'hung', '等慢的那个 rank'); }
          at(t + S, () => {
            if (incident !== inc || phase !== 'faulted') return;
            for (const x of [r, ...peers]) if (eng[x].state === 'hung') heal(x);
            log(r, 'info', `rank ${r} 卡了 ${S} s 后恢复：比超时短，没有触发故障处理`);
            inc.outcome = `只是卡了 ${S} s，没有触发故障处理`; serve();
          });
        } else {
          // 比超时长：同伴按超时报故障（误判）。慢的那个回来以后等不到同伴，再等一个超时
          peersHang();
          at(t + S, () => { if (e.stuck === id) setState(r, e.state, '卡顿结束，但同伴已经放弃这一步：等超时'); });
          at(t + S + P.sec, () => { if (e.stuck === id) raise(r, 'RuntimeError', P.raise); });
        }
        break;
      }
    }
  };

  const cancelDrain = () => {
    draining = false;
    for (const e of eng) if (e.state === 'draining') setState(e.rank, 'healthy');
    if (incident && incident.kind === 'planned' && incident.recovered == null) { incident.recovered = t; incident.outcome = '排空被故障打断，改期'; }
    at(t + 1, planned);
  };
  const onFault = (kind: FaultKind, r: number) => {
    if (phase === 'down') return;
    if (phase === 'restarting') { at(t + 1, () => onFault(kind, r), true); return; }   // 重启中，排到后面
    if (r < 0 || r >= eng.length) { log(-1, 'info', `rank ${r} 不存在，这次故障注入被忽略`); return; }
    const e = eng[r];
    if (phase === 'faulted') {
      // 上一次故障还在处置。恢复期间没有步在跑，只有进程和整机类的故障会马上表现出来，其余排到后面
      if (!proc(kind)) { at(t + 1, () => onFault(kind, r), true); return; }
      const node = nodeOf(cardMap[r][0]);
      const vs = (kind === 'node' ? inGroup().filter((x) => cardMap[x.rank].some((cd) => nodeOf(cd) === node)) : [e]).filter((x) => x.state !== 'removed' && x.state !== 'dead').map((x) => x.rank);
      if (!vs.length) { log(r, 'info', `rank ${r} 已经不在服务中，这次故障注入被忽略`); return; }
      log(r, 'bad', `处置过程中又出事：rank ${vs.join('、')} ${FAULTS[kind].name}`);
      incident!.ranks.push(...vs); incident!.chain.push(`处置中 rank ${vs.join('、')} 又失联`); lastSig = '';
      if (kind === 'kill') { hurt([cardMap[r][0]]); workerDead(r, 'RuntimeError: Executor failed.'); }
      else if (kind === 'engine') exit(r, '引擎进程退出，状态接口连不上');
      else { hurt(Array.from({ length: nCards + c.spare }, (_, i) => i).filter((cd) => nodeOf(cd) === node)); for (const v of vs) exit(v, `节点 ${node} 掉电，状态接口连不上`); }
      return;
    }
    if (e.state !== 'healthy' && e.state !== 'draining') { log(r, 'info', `rank ${r} 不在服务中，这次故障注入被忽略`); return; }
    if (draining) cancelDrain();
    const idle = !stepping();
    if (!proc(kind) && idle) {
      // 设备、链路、内存类的故障要有步在跑才会暴露
      log(r, 'info', `rank ${r} 上有了「${FAULTS[kind].name}」，但全部引擎空闲、没有步在跑：要等下一个请求进来才暴露`);
      latent = () => { if (eng[r].state === 'healthy') manifest(kind, r, false); };
      return;
    }
    manifest(kind, r, idle);
  };

  /** 计划内恢复满配：摘流、排空、换件、重启。 */
  function planned() {
    if (phase === 'faulted' || phase === 'restarting') { at(t + 1, planned); return; }
    if (phase === 'serving' && !badCards.size && eng.every((e) => e.state === 'healthy')) { log(-1, 'info', '计划内恢复：已经是满配，不用做'); return; }
    const inc: Incident = { kind: 'planned', rank: -1, ranks: [], t0: t, path: '', detected: null, acted: null, action: '', chain: [], recovered: null, outcome: '' };
    incident = inc; incidents.push(inc);
    const why = `计划内恢复满配（DP=${c.dp}）`;
    if (phase === 'down') { restart(why, true); return; }
    draining = true; inc.chain.push('摘流、排空');
    const live = eng.filter((e) => e.state === 'healthy');
    orch.push({ t, method: '—', path: '摘流、排空', to: live.map((e) => e.rank), status: '', note: `负载均衡不再发新请求；最多等 ${c.drainSec} s 让引擎里的请求跑完` });
    log(-1, 'info', `计划内恢复满配：先摘流，最多等 ${c.drainSec} s 排空`);
    for (const e of live) setState(e.rank, 'draining', '排空：不接新请求，手上的跑完');
    const t0 = t;
    const tick = () => {
      if (!draining || incident !== inc) return;
      const left = eng.reduce((a, e) => a + (e.state === 'draining' ? e.sched.unfinished : 0), 0);
      if (left && t - t0 < c.drainSec) { at(t + 0.5, tick); return; }
      log(-1, left ? 'warn' : 'info', left ? `排空到时限，还有 ${left} 个请求没跑完，中止` : `排空完成，用了 ${(t - t0).toFixed(1)} s`);
      restart(why, true);
    };
    at(t + 0.5, tick);
  }

  at(c.faultAt, () => onFault(c.faultKind, c.faultRank), true);
  if (c.fault2) at(c.fault2At, () => onFault(c.fault2Kind, c.fault2Rank), true);
  if (c.restoreAt > 0) at(c.restoreAt, planned);
  every(c.pollSec, poll);
  every(c.retrySec, retryGw);

  // ── 主循环 ──
  let tokBefore = 0, tokAfter = 0, tAfter0 = -1;
  while (t < D) {
    while (timers.length && timers[0].t <= t) timers.shift()!.fn();
    while (ai < all.length && all[ai].arrival <= t) { const r = all[ai++]; if (!route(r)) gw.push(r); }
    if (latent && stepping()) { const f = latent; latent = null; f(); }
    const act = phase === 'serving' ? eng.filter((e) => e.state === 'healthy' || e.state === 'draining') : [];
    const next = Math.min(timers.length ? timers[0].t : Infinity, ai < all.length ? all[ai].arrival : Infinity, D);
    if (!act.some((e) => e.sched.unfinished > 0)) {
      if (phase !== 'serving') outage += next - t;   // 从故障发生到重新出 token：卡住还没报出来的那一段也算
      stepOff = 0; advance(next); continue;
    }
    const plans: StepPlan[] = act.map((e) => e.sched.schedule());
    const dt = stepMs(c, plans.map((p) => c.preMs * p.prefillTokens + c.decMs * p.decodeSeqs), act.map((e) => qMaxOf(e.rank))) / 1000;
    const f = timers.find((x) => x.fault);
    if (f && f.t < t + dt && f.t >= t) { stepOff = f.t - t; advance(Math.min(f.t, D)); continue; }   // 这一步被故障打断，没有产出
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
    engines0: c.dp, engines1: servingEnd ? eng.filter((e) => e.state === 'healthy' || e.state === 'draining').length : 0,
    reloadGB: reloadTotal, reassigned, restartSec: restartSecUsed,
  };
  return { cfg: c, segs, orch, events, series, reqs: R, placements, incidents, preconds, flags, cards, summary };
}

/** 同一份业务、同一次故障，三种处置方式各跑一遍。 */
export function compare(c: ServeConfig): { strategy: Strategy; label: string; r: ServeResult }[] {
  const L: [Strategy, string][] = [['ft', '容错 + 编排器'], ['restart', '不开容错，整实例重启'], ['wait', '开了容错但没人发指令']];
  return L.map(([strategy, label]) => ({ strategy, label, r: simulate({ ...c, strategy }) }));
}

export interface FmeaRow {
  kind: FaultKind;
  /** 从故障发生到全部引擎都报出来，秒。没有触发故障处理时是 null。 */
  detect: number | null;
  path: string; chain: string[]; outcome: string;
  outage: number; engines1: number; failed: number; slo: number;
}
/** 当前配置下，每一种故障各注入一次（同一时刻、同一个 rank），看各自怎么收场。 */
export function fmea(c: ServeConfig): FmeaRow[] {
  return FAULT_KINDS.map((kind) => {
    const r = simulate({ ...c, faultKind: kind, fault2: false, restoreAt: 0 }), x = r.incidents[0], s = r.summary;
    return { kind, detect: x && x.detected != null ? x.detected - x.t0 : null, path: x?.path ?? '', chain: x?.chain ?? [], outcome: x ? x.outcome || '到结束还没恢复' : '没有暴露', outage: s.outage, engines1: s.engines1, failed: s.failedStream + s.failedTimeout, slo: s.slo };
  });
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
/** t 时刻卡的归属。 */
export function cardsAt(r: ServeResult, t: number): CardSnap {
  let cur = r.cards[0];
  for (const s of r.cards) if (s.t <= t) cur = s;
  return cur;
}

export const STATE_NAME: Record<EState, string> = { healthy: '健康', hung: '卡住（仍报健康）', diagnosing: '诊断中', unhealthy: '不健康，等指令', recovering: '恢复中', dead: '已死', removed: '已摘除', restarting: '重启中', draining: '排空中' };
