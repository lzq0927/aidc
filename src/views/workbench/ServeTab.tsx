// 推理容错：推理服务出了故障以后怎么发现、怎么处置、业务受多大影响。九种故障，三种处置方式。
// 左边改部署、业务、故障和处置方式；中间按时间看引擎状态、编排器指令、专家怎么搬、业务指标怎么变；
// 下面把三种处置方式、九种故障各跑一遍放在一起比。机制照 vLLM / vllm-ascend 的容错实现（docs/design/10），内核在 src/sim/serve。
import { useEffect, useMemo, useState } from 'react';
import { CHECKIN_TIMEOUT, FAULTS, FAULT_KINDS, FT_REQUIREMENTS, MODELS, STATE_NAME, cardsAt, fitRedundant, incidentAt, placementAt, segAt, type FaultKind, type ServeConfig, type ServeResult, type Strategy } from '../../sim/serve/serve.ts';
import { minRedundant } from '../../sim/serve/eplb.ts';
import { cardNow, cardOf, getCompare, getFmea, getResult, nowText, seek, setCfg, setPlay, strategyName, usePlay } from './serveplay.ts';
import { BLUE, Chart, Matrix, RED, STATE_COLOR, StateLegend, Timeline, TtftChart, incName, sec, type Win } from './ServeViz.tsx';
import { hooks } from './store.ts';

const fmtN = (n: number) => Math.round(n).toLocaleString('en-US');
const pct = (x: number, d = 1) => (Number.isFinite(x) ? `${(100 * x).toFixed(d)}%` : '—');
const dur = (s: number) => (s >= 120 ? `${(s / 60).toFixed(1)} 分钟` : `${s.toFixed(1)} 秒`);
const Tag = ({ k }: { k: '上游' | '假设' | '估算' | '实测' }) => <i className="src" data-tag={k === '上游' ? 'ReMAP' : k === '估算' ? '推算' : k}>{k}</i>;

const model = (k: string): Partial<ServeConfig> => { const m = MODELS[k]; return { model: k, nLogical: m.nLogical, moeLayers: m.moeLayers, expertMB: m.expertMB, denseGB: m.denseGB, baseMs: m.baseMs, decMs: m.decMs, preMs: m.preMs, kvBlocks: m.kvBlocks }; };
const PRESETS: [string, string, Partial<ServeConfig>][] = [
  ['e2e', '4 卡 · Qwen3-30B-A3B · DP4（上游端到端用例的配置）', { ...model('qwen3-30b-a3b'), dp: 4, tp: 1, nRedundant: 48, maxNumSeqs: 128, maxBatchedTokens: 512, qps: 10, faultRank: 1, sloTpot: 100, fault2: false }],
  ['node8', '8 卡（一个节点）· Qwen3-30B-A3B · DP8', { ...model('qwen3-30b-a3b'), dp: 8, tp: 1, nRedundant: 32, maxNumSeqs: 128, maxBatchedTokens: 512, qps: 22, faultRank: 3, sloTpot: 100, fault2: false }],
  ['ds16', '16 卡（两个节点）· DeepSeek-V3 · DP16', { ...model('deepseek-v3'), dp: 16, tp: 1, nRedundant: 32, maxNumSeqs: 48, maxBatchedTokens: 512, qps: 11, faultRank: 5, sloTpot: 150, fault2: false }],
  ['ds8x2', '16 卡 · DeepSeek-V3 · DP8 × TP2 · 冗余 32（不够）', { ...model('deepseek-v3'), dp: 8, tp: 2, nRedundant: 32, maxNumSeqs: 48, maxBatchedTokens: 1024, qps: 5, faultRank: 2, sloTpot: 150, fault2: false }],
  ['ds8x2ok', '16 卡 · DeepSeek-V3 · DP8 × TP2 · 冗余 64（够）', { ...model('deepseek-v3'), dp: 8, tp: 2, nRedundant: 64, maxNumSeqs: 48, maxBatchedTokens: 1024, qps: 5, faultRank: 2, sloTpot: 150, fault2: false }],
  ['two', '4 卡 · Qwen3-30B-A3B · 先后坏两张（第二次冗余不够）', { ...model('qwen3-30b-a3b'), dp: 4, tp: 1, nRedundant: 48, maxNumSeqs: 128, maxBatchedTokens: 512, qps: 7, faultRank: 1, sloTpot: 100, fault2: true, fault2At: 150, fault2Rank: 2 }],
];
/** 故障剧本：一键摆好一种故障和处置的组合。先把和故障、处置有关的项都复位，再套上这一个的。 */
const RESET: Partial<ServeConfig> = { faultKind: 'kill', faultAt: 60, slowSec: 25, fault2: false, fault2Kind: 'kill', strategy: 'ft', policy: 'recompute', orchBug: 'none', proactivePause: true, oobLocate: true, maxRetry: 1, spare: 0, restoreAt: 0, detectPath: 'npu', npuOpTimeout: 10, cpuTimeout: 15, recoveryTimeout: 120, pollSec: 2, workload: 'azure-conv', duration: 480 };
const SCENES: [string, string, (c: ServeConfig) => Partial<ServeConfig>][] = [
  ['kill', '卡掉线 → 减卡缩容', () => ({})],
  ['idle', '空闲时卡掉线 → 其余引擎发现不了 → pause → 缩容', () => ({ workload: 'poisson', qps: 0.03, seed: 7 })],
  ['link', '链路故障 → retry 失败 → 带外定位 → 缩容', () => ({ faultKind: 'link' })],
  ['blind', '链路故障，没有带外定位 → 整实例重启，备卡顶替', () => ({ faultKind: 'link', oobLocate: false, spare: 1 })],
  ['slow', '慢节点卡 25 秒 → 被超时误判成故障', () => ({ faultKind: 'slow' })],
  ['hang', '设备挂死 → 全部引擎同时超时 → retry', () => ({ faultKind: 'optimeout' })],
  ['ucekv', '内存错误落在 KV 区 → 两轮 retry（第二轮带 abort）', () => ({ faultKind: 'uce-kv' })],
  ['ucenk', '内存错误落在权重区 → 出事的 DP 退出 → 缩容', () => ({ faultKind: 'uce-nonkv' })],
  ['engine', '引擎进程崩溃 → 状态接口连不上 → 缩容', () => ({ faultKind: 'engine' })],
  ['rid', '编排器发错 request_id → 签到超时 → 重发', () => ({ orchBug: 'rid' })],
  ['during', '缩容到一半再坏一张 → 终态 → 整实例重启', (c) => ({ fault2: true, fault2At: 76, fault2Rank: (c.faultRank + 1) % c.dp })],
  ['restore', '缩容以后，计划内重启恢复满配', () => ({ duration: 900, restoreAt: 300 })],
  ['node', '整节点掉电（16 卡、两个节点）→ 一次摘掉半数', () => ({ ...model('qwen3-30b-a3b'), dp: 16, tp: 1, nRedundant: 128, maxNumSeqs: 128, maxBatchedTokens: 512, qps: 18, faultKind: 'node', faultRank: 1, sloTpot: 100 })],
  ['noft', '不开容错：卡掉线 → 整实例重启，备卡顶替', () => ({ strategy: 'restart', spare: 1 })],
  ['wait', '开了容错但没人发指令 → 等满恢复期限 → 退出', () => ({ strategy: 'wait' })],
];
/** 处置经过 + 结果。最后一步和结果说的是同一件事时（"整实例重启：整实例重启，DP=3"）只写结果。 */
const chainLine = (chain: string[], outcome: string) => { const c = outcome && chain.length && outcome.startsWith(chain[chain.length - 1]) ? chain.slice(0, -1) : chain; return [c.join(' → '), outcome].filter(Boolean).join(c.length && outcome ? (c === chain ? '：' : ' → ') : ''); };
const GROUPS = ['进程和整机', '设备和链路', '内存'] as const;
const FaultOptions = () => <>{GROUPS.map((g) => <optgroup key={g} label={g}>{FAULT_KINDS.filter((k) => FAULTS[k].group === g).map((k) => <option key={k} value={k}>{FAULTS[k].name}</option>)}</optgroup>)}</>;
function useDebounced<T>(v: T, ms: number): T { const [d, setD] = useState(v); useEffect(() => { const h = setTimeout(() => setD(v), ms); return () => clearTimeout(h); }, [v, ms]); return d; }

const stateBg = (s: string) => (s === 'hung' ? 'repeating-linear-gradient(45deg,#3d9a6c 0 3px,#e0b040 3px 6px)' : STATE_COLOR[s as keyof typeof STATE_COLOR]);

function Params({ c, r }: { c: ServeConfig; r: ServeResult }) {
  const ep = c.dp * c.tp, redOpts = useMemo(() => { const base = minRedundant(c.nLogical, ep), out: number[] = []; for (let x = base; out.length < 10 && x <= c.nLogical; x += ep) out.push(x); if (!out.includes(r.cfg.nRedundant)) out.push(r.cfg.nRedundant); return out.sort((a, b) => a - b); }, [c.nLogical, ep, r.cfg.nRedundant]);
  const noFault = c.faultAt > c.duration, nLocal = (c.nLogical + r.cfg.nRedundant) / ep, ft = c.strategy === 'ft';
  const sel = <K extends keyof ServeConfig>(k: K, opts: [ServeConfig[K], string][]) => <select value={String(c[k])} onChange={(e) => { const v = opts.find(([x]) => String(x) === e.target.value)![0]; setCfg({ [k]: v } as Partial<ServeConfig>); }}>{opts.map(([v, t]) => <option key={String(v)} value={String(v)}>{t}</option>)}</select>;
  const rng = <K extends keyof ServeConfig>(k: K, min: number, max: number, step: number, show: (v: number) => string) => <div className="rng"><input type="range" min={min} max={max} step={step} value={c[k] as number} onChange={(e) => setCfg({ [k]: +e.target.value } as Partial<ServeConfig>)} /><em>{show(c[k] as number)}</em></div>;
  const ranks = Array.from({ length: c.dp }, (_, i) => [i, `DP rank ${i}（卡 ${c.tp > 1 ? `${i * c.tp}–${i * c.tp + c.tp - 1}` : i}）`] as [number, string]);
  return <aside className="ck-par">
    <h4>场景</h4>
    <label title="一键换成一组部署和业务参数；之后每一项都还能单独改"><span>预设</span>
      <select value="" onChange={(e) => { const p = PRESETS.find((x) => x[0] === e.target.value); if (p) { setCfg(p[2]); seek(0); } }}><option value="">选一个部署…</option>{PRESETS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
    <label title="一键摆好一种故障和处置的组合：故障类型、时刻、处置方式、编排器行为。部署不动（整节点掉电那一个除外）"><span>故障剧本</span>
      <select value="" onChange={(e) => { const p = SCENES.find((x) => x[0] === e.target.value); if (p) { setCfg({ ...RESET, ...p[2](c) }); seek(0); } }}><option value="">选一个剧本…</option>{SCENES.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
    <h4>部署</h4>
    <label title="模型的专家数、MoE 层数、每个专家的权重大小按公开结构估算（W8A8 量化）"><span>模型<Tag k="估算" /></span>
      <select value={c.model} onChange={(e) => setCfg({ ...model(e.target.value), nRedundant: fitRedundant(MODELS[e.target.value].nLogical, c.nRedundant, ep) })}>{Object.entries(MODELS).map(([k, m]) => <option key={k} value={k}>{m.name} · {m.nLogical} 专家 × {m.moeLayers} 层</option>)}</select></label>
    <label title="数据并行：几个引擎。每个引擎一个 API 服务，前面一个负载均衡。减卡缩容摘掉的单位是一个 DP rank"><span>DP（引擎数）</span>{sel('dp', [2, 4, 8, 16].filter((d) => d * c.tp <= 64).map((d) => [d, `${d} 个`]))}</label>
    <label title="张量并行：一个引擎占几张卡。摘一个 DP rank 就是摘这么多张"><span>TP（每个引擎几张卡）</span>{sel('tp', [1, 2, 4].filter((x) => c.dp * x <= 64).map((x) => [x, `${x} 张`]))}</label>
    <label title={`冗余专家槽位数。槽位总数要能被卡数整除；摘掉一个 DP rank 以后，剩下的槽位要放得下全部 ${c.nLogical} 个专家。现在每张卡 ${nLocal} 个槽位`}><span>冗余专家数<Tag k="上游" /></span>
      <select value={r.cfg.nRedundant} onChange={(e) => setCfg({ nRedundant: +e.target.value })}>{redOpts.map((x) => { const nl = (c.nLogical + x) / ep, ok = (ep - c.tp) * nl >= c.nLogical; return <option key={x} value={x}>{x} 个 · 每卡 {nl} 槽{x === 0 ? '（不开冗余）' : ok ? '' : '（摘一个 rank 后不够）'}</option>; })}</select></label>
    <label title="开：故障前 EPLB 已经按负载把专家副本排匀。关：还是启动时的顺序放置，各卡负载本来就不均"><span>故障前的放置</span>{sel('eplbWarm', [[true, 'EPLB 已经重平衡'], [false, '启动时的顺序放置']])}</label>
    <label title="专家被路由到的概率有多不均匀（齐夫指数）。0 是完全均匀"><span>专家热度偏斜<Tag k="假设" /></span>{rng('skew', 0, 1.2, 0.05, (v) => v.toFixed(2))}</label>
    <h4>平台</h4>
    <label title="vllm-ascend 目前只在 A3 上放开了减卡缩容；在昇腾 950 上直接报错，等 CANN 支持 rank 掩码"><span>芯片<Tag k="上游" /></span>{sel('platform', [['950', '昇腾 950（本孪生的型号）'], ['a3', '昇腾 A3（上游已支持）']])}</label>
    {c.platform === '950' && <label title={'上游现状：scale_down 在 950 上被前置检查拒绝，只能整实例重启。这里默认按"将来支持了会怎样"演示'}><span>950 上的口径</span>{sel('assume950', [[true, '按"已支持"演示'], [false, '按上游现状（拒绝）']])}</label>}
    <label title="每一步最多算多少 token。缩容要求每一步都走 MC2 通信，所以不能超过 MC2 的 token 容量（上游用例是每个 TP rank 512）"><span>max-num-batched-tokens<Tag k="上游" /></span>{sel('maxBatchedTokens', [512, 1024, 2048, 4096].map((x) => [x, `${x}${x > c.mc2Tokens * c.tp ? '（超过 MC2 容量）' : ''}`]))}</label>
    <label title="每个引擎同时在跑的请求数上限"><span>max-num-seqs</span>{sel('maxNumSeqs', [32, 48, 64, 128, 256].map((x) => [x, `${x}`]))}</label>
    <h4>业务</h4>
    <label title="Azure 轨迹是微软公开的线上推理业务记录（2023 年 11 月，CC-BY）：每个请求的到达时刻、输入和输出 token 数。到达间隔整体缩放到下面的请求率"><span>负载<Tag k={c.workload === 'poisson' ? '假设' : '实测'} /></span>{sel('workload', [['azure-conv', 'Azure 对话业务轨迹'], ['azure-code', 'Azure 代码补全轨迹'], ['poisson', '泊松到达 + 对数正态长度']])}</label>
    <label title="每秒多少个新请求。拉到很低，引擎大部分时间空闲：空闲时出的故障，其余引擎发现不了"><span>请求率</span>{rng('qps', 0.01, 40, 0.01, (v) => `${v < 1 ? v.toFixed(2) : v.toFixed(1)} 个/秒`)}</label>
    {c.workload === 'poisson' && <><label><span>平均输入长度</span>{sel('promptMean', [128, 512, 1024, 2048, 4096].map((x) => [x, `${x} token`]))}</label><label><span>平均输出长度</span>{sel('outMean', [50, 100, 200, 400, 800].map((x) => [x, `${x} token`]))}</label></>}
    <label><span>仿真时长</span>{sel('duration', [[240, '4 分钟'], [480, '8 分钟'], [900, '15 分钟']])}</label>
    <label title="换一个种子，请求序列和专家热度会不同"><span>随机种子</span>{sel('seed', [1, 2, 3, 7, 11, 42].map((x) => [x, `${x}`]))}</label>
    <h4>故障</h4>
    <label title={FAULTS[c.faultKind].what}><span>故障类型</span>
      <select value={noFault ? 'none' : c.faultKind} onChange={(e) => (e.target.value === 'none' ? setCfg({ faultAt: 1e9, fault2: false }) : setCfg({ faultKind: e.target.value as FaultKind, faultAt: noFault ? 60 : c.faultAt }))}><FaultOptions /><option value="none">不注入故障</option></select></label>
    {!noFault && <><label><span>发生时刻</span>{rng('faultAt', 10, c.duration - 30, 5, (v) => `${v} s`)}</label>
      <label title="rank 0 上有 DP 协调用的 store：摘它的时候指令里要带新的 store 地址。整节点掉电时，这个 rank 所在节点上的卡一起没"><span>坏在哪</span>{sel('faultRank', ranks)}</label>
      {c.faultKind === 'slow' && <label title="这个 rank 卡多久。比超时短，全体跟着停一会儿；比超时长，其余引擎按超时报故障"><span>卡顿多久<Tag k="假设" /></span>{sel('slowSec', [3, 6, 15, 25, 45, 90].map((x) => [x, `${x} 秒`]))}</label>}
      <label title="再来一次故障。落在上一次的处置过程中：进程和整机类的会让正在跑的那一轮恢复失败；其余类型排到恢复之后"><span>第二次故障</span>{sel('fault2', [[false, '没有'], [true, '有']])}</label>
      {c.fault2 && <><label title={FAULTS[c.fault2Kind].what}><span>第二次的类型</span><select value={c.fault2Kind} onChange={(e) => setCfg({ fault2Kind: e.target.value as FaultKind })}><FaultOptions /></select></label>
        <label><span>第二次的时刻</span>{rng('fault2At', Math.min(c.faultAt + 1, c.duration - 20), c.duration - 20, 1, (v) => `${v} s`)}</label><label><span>第二次坏在哪</span>{sel('fault2Rank', ranks.filter(([i]) => i !== c.faultRank))}</label></>}</>}
    <h4>处置</h4>
    <label title="容错框架只负责让引擎停在可恢复的状态；发 pause / retry / scale_down 的是外面的编排器。没人发指令，引擎等满恢复期限就退出"><span>处置方式</span>{sel('strategy', (['ft', 'restart', 'wait'] as Strategy[]).map((s) => [s, strategyName(s)]))}</label>
    {c.strategy !== 'restart' && <label title="出故障时在跑的请求怎么办。recompute：抢占回队列，恢复后从提示词和已生成的 token 重算，接着输出；fail：全部中止（上游默认）"><span>request_failure_policy<Tag k="上游" /></span>{sel('policy', [['recompute', 'recompute：恢复后重算续上'], ['fail', 'fail：全部中止']])}</label>}
    <label title="卡在设备侧的 MoE 收发上，等这个超时才抛异常。对应 npu_op_timeout_seconds（同时派生 HCCL_EXEC_TIMEOUT）：上游默认 60 秒，端到端用例设 10 秒。设短了，慢一点的节点也会被当成故障"><span>NPU 算子超时<Tag k="上游" /></span>{sel('npuOpTimeout', [5, 10, 30, 60].map((x) => [x, `${x} 秒`]))}</label>
    <label title="卡在主机侧的 DP 同步（CPU 组）上，等这个超时。对应 --cpu-distributed-timeout-seconds：不设就是 PyTorch 默认的 1800 秒；端到端用例设 15 秒。恢复进行到一半有引擎失联，等的也是它"><span>CPU 组超时<Tag k="上游" /></span>{sel('cpuTimeout', [5, 15, 30, 60, 1800].map((x) => [x, x === 1800 ? '1800 秒（不设时的默认）' : `${x} 秒`]))}</label>
    <label title="进程死掉的那一刻，同伴卡在哪。每一步先在主机上做 DP 同步，再进前向做 MoE 收发。自动：按故障落在一步里的位置定，空闲时起步先碰到的是 DP 同步。设备挂死和链路故障一定卡在设备侧"><span>同伴卡在哪<Tag k="假设" /></span>{sel('detectPath', [['npu', '设备侧的 MoE 收发'], ['cpu', '主机侧的 DP 同步'], ['auto', '自动：看故障落在一步的哪里']])}</label>
    {c.strategy !== 'restart' && <label title="引擎报出故障以后最多等多久，到点还没恢复就把异常重新抛出、进程退出。失败的恢复轮次不会让它重新计。上游默认 120 秒"><span>engine_recovery_timeout_sec<Tag k="上游" /></span>{sel('recoveryTimeout', [15, 30, 60, 120, 300].map((x) => [x, `${x} 秒`]))}</label>}
    <label title={ft ? '编排器多久查一次各引擎的 /v1/fault_tolerance/status' : '平台多久查一次进程还在不在'}><span>{ft ? '编排器轮询间隔' : '平台探测间隔'}<Tag k="假设" /></span>{sel('pollSec', [0.5, 1, 2, 5, 10].map((x) => [x, `${x} 秒`]))}</label>
    {ft && <><label title="有引擎已经出事、其余还报健康时，先对它们发 pause。恢复指令只在 UNHEALTHY 时才收：空闲的引擎没有步在跑，自己发现不了故障，不 pause 就要等下一个请求进来、卡住、超时"><span>先 pause 还报健康的<Tag k="上游" /></span>{sel('proactivePause', [[true, '是'], [false, '否：等它们自己超时']])}</label>
      <label title={`一轮恢复要求每个存活引擎收到同一个 request_id。发得不一致或者漏发，收到的引擎在签到阶段等 ${CHECKIN_TIMEOUT} 秒后超时，这一轮作废（不是终态），要重发`}><span>编排器的毛病<Tag k="假设" /></span>{sel('orchBug', [['none', '没有'], ['rid', '第一轮各引擎的 request_id 不一样'], ['partial', '第一轮漏发一个引擎']])}</label>
      <label title="retry 失败不是终态，可以再试。失败够这么多次，就不再试：能定位坏卡就结束它、转 scale_down，定位不了就整实例重启"><span>retry 失败几次后升级<Tag k="假设" /></span>{sel('maxRetry', [1, 2, 3].map((x) => [x, `${x} 次`]))}</label>
      <label title="链路故障时，全部引擎都只是超时，从状态接口看不出坏的是哪张卡（昇腾的 MC2 算子自己不标记谁没到）。有带外告警（设备管理面的端口、光模块告警）才能定位"><span>带外告警能定位坏卡<Tag k="假设" /></span>{sel('oobLocate', [[true, '能'], [false, '不能']])}</label></>}
    <label title="一个请求一直进不了引擎，客户端等多久放弃"><span>客户端放弃等待<Tag k="假设" /></span>{sel('clientTimeout', [10, 30, 60, 120].map((x) => [x, `${x} 秒`]))}</label>
    <h4>恢复容量</h4>
    <label title="同一个柜里、紧跟在业务卡后面的待命卡。减卡缩容用不上它（上游没有在线加卡回去的路径）；整实例重启时顶替坏卡，回到满配。整节点掉电时，同节点的备卡一起没"><span>备卡<Tag k="假设" /></span>{sel('spare', [0, 1, 2].map((x) => [x, x ? `${x} 张` : '没有']))}</label>
    <label title="减卡缩容以后容量不会自己恢复。到这个时刻做一次计划内的重启：先从负载均衡上摘掉、等引擎里的请求跑完，坏件换新，按满配拉起。只有一个实例时，重启这段时间没有引擎接业务"><span>计划内恢复满配<Tag k="假设" /></span>{sel('restoreAt', [[0, '不做'], ...[150, 240, 300, 420, 600].filter((x) => x < c.duration - 30).map((x) => [x, `第 ${x} 秒开始`] as [number, string])])}</label>
    {c.restoreAt > 0 && <label title="摘流以后最多等多久让引擎里的请求跑完；到点还没完的中止"><span>排空最多等</span>{sel('drainSec', [10, 30, 60, 120].map((x) => [x, `${x} 秒`]))}</label>}
    <h4>性能模型</h4>
    <label title="每一步不随批大小变的开销"><span>每步固定开销<Tag k="假设" /></span>{rng('baseMs', 5, 60, 1, (v) => `${v} ms`)}</label>
    <label title="每多一个在解码的请求，一步多花多少"><span>每个并发<Tag k="假设" /></span>{rng('decMs', 0.05, 3, 0.05, (v) => `${v.toFixed(2)} ms`)}</label>
    <label title="一步的计算量里 MoE 专家部分占多少。这部分按各卡分到的专家负载放大：缩容以后专家挤到剩下的卡上，负载越不均，这一项越大"><span>MoE 占比<Tag k="假设" /></span>{rng('moeShare', 0, 0.9, 0.05, (v) => pct(v, 0))}</label>
    <label title="每张卡从磁盘读权重的速度。决定缩容时重载专家要多久，也决定整实例重启要多久"><span>权重读取速度<Tag k="假设" /></span>{sel('diskMBps', [200, 500, 1000, 2000].map((x) => [x, `${x} MB/s`]))}</label>
    <label title="整实例重启里和权重大小无关的部分：拉进程、初始化设备和通信组、编译图、预热"><span>重启固定耗时<Tag k="假设" /></span>{sel('restartFixedSec', [60, 120, 180, 300, 600].map((x) => [x, dur(x)]))}</label>
    <p className="hint">标"上游"的取值或规则来自 vLLM / vllm-ascend 的代码和用例；标"假设"的没有昇腾实测数据，或者是上游没有定义、这里补上的做法（编排器的策略、带外定位、备卡、计划内重启）；标"估算"的按公开的模型结构算出。恢复各阶段的耗时也是假设，见设计文档 10。</p>
  </aside>;
}

export function ServeTab() {
  const c = usePlay((s) => s.cfg), t = usePlay((s) => s.t), playing = usePlay((s) => s.playing), speed = usePlay((s) => s.speed);
  const r = useMemo(() => getResult(), [c]), cmp = useMemo(() => getCompare(), [c]);
  const [hover, setHover] = useState<number | null>(null), [zoom, setZoom] = useState<'all' | number>('all'), [layer, setLayer] = useState(0), [pin, setPin] = useState<number | null>(null);
  const dc = useDebounced(c, 350), fm = useMemo(() => getFmea(dc), [dc]);
  const D = r.cfg.duration, s = r.summary, inc = r.incidents[0], incNow = incidentAt(r, t), spec = FAULTS[r.cfg.faultKind], cs = cardsAt(r, t);
  const win: Win = zoom === 'all' || !r.incidents[zoom] ? [0, D] : [Math.max(0, r.incidents[zoom].t0 - 8), Math.min(D, (r.incidents[zoom].recovered ?? D) + 12)];
  const shared = { r, win, t, hover, onHover: setHover, onSeek: seek };
  const pl = pin != null && r.placements[pin] ? r.placements[pin] : placementAt(r, t), plBase = r.placements[0];
  const expertGB = r.cfg.nLogical * r.cfg.moeLayers * r.cfg.expertMB / 1024, ep = r.cfg.dp * r.cfg.tp, b = Math.min(r.series.tps.length - 1, Math.floor(t));
  const incLine = (k: number) => { const i = r.incidents[k]; return i.recovered == null ? i.outcome || '到结束还没恢复' : i.detected == null || i.kind === 'planned' ? `${dur(i.recovered - i.t0)}，${i.outcome}` : `发现 ${sec(i.detected - i.t0)} · 处置 ${sec(i.recovered - i.detected)}；${i.outcome}`; };
  const to3d = (e: number | null) => hooks.serve3d?.(e);
  const lost = s.failedStream + s.failedTimeout, badPre = r.preconds.filter((p) => !p.ok && p.key !== 'ft');
  const noFault = !inc;

  return <div className="wb-two">
    <Params c={c} r={r} />
    <main className="wb-main sv">
      {r.cfg.platform === '950' && <p className="sv-note" data-k={r.cfg.assume950 ? 'info' : 'warn'}><b>{r.cfg.assume950 ? '演示口径' : '上游现状'}</b>{r.cfg.assume950
        ? <>vllm-ascend 目前只在昇腾 A3 上放开了减卡缩容，在昇腾 950 上会直接拒绝（等 CANN 支持 rank 掩码）。这一页默认把 A3 上已经实现的流程放到 950 超节点上演示。<button className="link" onClick={() => setCfg({ assume950: false })}>按上游现状看</button></>
        : <>昇腾 950 上 scale_down 被前置检查拒绝，存活的引擎全部转为 DEAD，只能整实例重启。<button className="link" onClick={() => setCfg({ assume950: true })}>按"已支持"演示</button></>}</p>}
      {badPre.length > 0 && !(badPre.length === 1 && badPre[0].key === 'a5') && <p className="sv-note" data-k="warn"><b>缩容做不成</b>这几项前置条件不满足：{badPre.filter((p) => p.key !== 'a5').map((p) => `"${p.label}"`).join('、')}。页面下方"缩容的前置条件"里有每一项的取值和上游的报错。</p>}

      {!noFault && <div className="sv-fault"><p><b>{spec.name}</b><i>{spec.group}</i>{spec.hw && <i data-k="hw">硬件坏了：重启也回不来，要备卡顶替或换件</i>}{inc && inc.kind !== 'planned' && <span>{sec(inc.t0, 0)} · rank {inc.ranks.join('、')}{inc.path ? ` · 其余引擎：${inc.path}` : ''}</span>}</p>
        <dl><dt>现象</dt><dd>{spec.what}</dd><dt>怎么被发现</dt><dd>{spec.detect}</dd><dt>处置</dt><dd>{spec.action}</dd><dt>这一次</dt><dd>{inc && inc.kind !== 'planned' ? chainLine(inc.chain, inc.outcome) || '没有动作' : '还没发生（引擎空闲时，设备、链路、内存类的故障要等有请求进来才暴露）'}</dd><dt>上游代码</dt><dd><code>{spec.src}</code></dd></dl></div>}

      <div className="wb-cards">
        <div><b>业务中断</b><em>{noFault ? '没有故障' : dur(s.outage)}</em><span>{noFault ? '全程 ' + r.cfg.dp + ' 个引擎' : r.incidents.length > 1 ? r.incidents.map((_, k) => `${incName(r, k)}：${incLine(k)}`).join('；') : incLine(0)}</span></div>
        <div><b>请求</b><em>{pct(s.slo)} 达标</em><span>共 {fmtN(s.total)} 个，完成 {fmtN(s.done)}，失败 {fmtN(lost)}（输出到一半断了 {fmtN(s.failedStream)}，等到放弃 {fmtN(s.failedTimeout)}）</span></div>
        <div><b>容量</b><em>{s.engines0} → {s.engines1} 个引擎</em><span>{s.engines1 && Number.isFinite(s.capAfter) && s.capAfter > 0 ? `解码吞吐上限 ${s.capAfter < s.capBefore ? '−' : '+'}${pct(Math.abs(1 - s.capAfter / s.capBefore))}；最重的卡是均分的 ${s.imbalanceAfter.toFixed(2)} 倍` : '结束时没有引擎在接业务'}</span></div>
        <div><b>重载的权重</b><em>{s.restartSec > 0 ? '全部重读' : s.reloadGB > 0 ? `${s.reloadGB.toFixed(1)} GB` : '0'}</em><span>{s.restartSec > 0 ? `重启 ${dur(s.restartSec)}，每张卡读自己那份权重${s.reloadGB > 0 ? `；之前缩容时只读了 ${s.reloadGB.toFixed(1)} GB` : ''}` : s.reloadGB > 0 ? `只读了死 rank 上的专家：占全部专家权重 ${pct(s.reloadGB / expertGB)}，${fmtN(s.reassigned)} 个（层，专家）换了位置` : '没有搬专家'}</span></div>
      </div>

      <div className="sv-ctl">
        <button className="sv-play" onClick={() => setPlay({ playing: !playing })}>{playing ? '暂停' : t >= D ? '重放' : '播放'}</button>
        <input type="range" min={0} max={D} step={0.1} value={t} onChange={(e) => seek(+e.target.value)} aria-label="播放进度" />
        <span className="sv-time">{sec(t)} / {D} s</span>
        <select value={speed} onChange={(e) => setPlay({ speed: +e.target.value })} title="每秒钟走多少仿真秒">{[1, 2, 5, 10, 30].map((x) => <option key={x} value={x}>{x}×</option>)}</select>
        {r.incidents.map((i, k) => <button key={k} onClick={() => { seek(Math.max(0, i.t0 - 2)); setZoom(k); }} title="跳到它之前 2 秒，时间轴放大到这一段">看{incName(r, k)}</button>)}
        {zoom !== 'all' && <button onClick={() => setZoom('all')}>看全程</button>}
        <span className="grow" />
        <button className="primary" onClick={() => to3d(null)} title="回到 3D 机房，在机柜里看同一时刻各张卡的状态；播放进度两边共用">在 3D 里看</button>
      </div>

      <h4>引擎时间线<small>点一下或拖动跳到那个时刻</small></h4>
      <Timeline {...shared} />
      <StateLegend />
      {incNow && <p className="sv-now"><b>此刻</b>{nowText(r, t)}</p>}

      <h4>卡和引擎<small>{sec(t)} 时的状态；点一张卡到 3D 里看它</small></h4>
      <div className="sv-cardgrid" data-n={ep + r.cfg.spare > 16 ? 'many' : ''}>{Array.from({ length: ep + r.cfg.spare }, (_, card) => { const cn = cardNow(r, t, card)!, { node, npu } = cardOf(card), where = `节点 ${node + 1} · NPU ${npu + 1}`;
        if (cn.role !== 'serve') return <button key={card} className="sv-card" data-st={cn.bad ? 'dead' : 'spare'} onClick={() => to3d(card)} title={`卡 ${card} = ${where}\n${cn.role === 'spare' ? '备卡：待命。整实例重启时顶替坏卡' : cn.bad ? '坏卡：已经被备卡顶替，等人来换' : '不在服务里'}`}>
          <i style={{ background: cn.bad ? STATE_COLOR.dead : '#fff', border: cn.bad ? 'none' : '1.5px dashed #8c9ba6' }} /><b>卡 {card}</b><span>{where}</span><em>{cn.role === 'spare' ? '备卡，待命' : cn.bad ? '坏卡，已换下' : '空闲'}</em><span className="num">—</span><span className="num">不承担专家</span></button>;
        const dp = cn.dp, g = segAt(r.segs[dp], t), pos = pl.ranks.indexOf(dp), q = pos >= 0 ? pl.q[pos * r.cfg.tp + cn.tp] ?? 0 : 0, alive = pl.q.filter((x) => x > 0).length || 1, gone = g.state === 'removed' || g.state === 'dead' || g.state === 'restarting';
        return <button key={card} className="sv-card" data-st={g.state} onClick={() => to3d(card)} title={`卡 ${card} = ${where}；DP rank ${dp}${r.cfg.tp > 1 ? `，TP ${cn.tp}` : ''}\n${STATE_NAME[g.state]}${g.label ? `：${g.label}` : ''}${cn.bad ? '\n这张卡坏了' : cn.dragged ? '\n这张卡没坏，跟着引擎一起停用' : ''}`}>
          <i style={{ background: stateBg(g.state) }} /><b>卡 {card}{cn.bad && <u>坏卡</u>}{card >= ep && <u data-k="spare">备卡顶上</u>}</b><span>{where} · DP {dp}</span>
          <em>{STATE_NAME[g.state]}{cn.dragged ? '（卡没坏）' : ''}</em>
          <span className="num">{gone ? '—' : `在跑 ${r.series.engRun[dp][b]} · 排队 ${r.series.engWait[dp][b]}`}</span>
          <span className="num">{q > 0 && !gone ? `专家负载 ${(q * alive).toFixed(2)}×` : '不承担专家'}</span>
        </button>; })}</div>
      {(cs.bad.length > 0 || r.cfg.spare > 0) && <p className="hint">{cs.bad.length ? `坏卡：${cs.bad.join('、')}。` : ''}{r.cfg.spare ? `备卡 ${r.cfg.spare} 张${cs.spare.length < r.cfg.spare ? `，已经用掉或损失 ${r.cfg.spare - cs.spare.length} 张` : '，都在待命'}。减卡缩容不会用到备卡，只有整实例重启时才顶上。` : ''}</p>}

      <h4>专家放置<small>一行一张卡，一格一个槽位。深蓝：这次缩容改写、从磁盘重载；浅蓝：有多个副本；斜纹：已摘除</small></h4>
      <div className="sv-ctl sub">
        <span>看哪一次</span>
        <button className={pin == null ? 'on' : ''} onClick={() => setPin(null)}>跟着时间走</button>
        {r.placements.map((p, i) => <button key={i} className={pin === i ? 'on' : ''} onClick={() => setPin(i)} title={p.label}>{sec(p.t, 0)} {p.kind === 'init' ? '启动后' : p.kind === 'scale_down' ? '缩容后' : p.kind === 'failed' ? '缩容失败' : '重启后'}</button>)}
        <span className="grow" />
        <label>层 <select value={Math.min(layer, r.cfg.moeLayers - 1)} onChange={(e) => setLayer(+e.target.value)}>{Array.from({ length: r.cfg.moeLayers }, (_, i) => <option key={i} value={i}>{i}</option>)}</select></label>
      </div>
      <p className="sv-cap"><b>{pl.label}</b>{pl.error ? <code className="err">{pl.error}</code> : pl.kind === 'scale_down' ? ` 这一层有 ${pl.changed[Math.min(layer, pl.changed.length - 1)].length} 个槽位被改写；全部 ${r.cfg.moeLayers} 层共 ${pl.changed.reduce((a, x) => a + x.length, 0)} 个，重载 ${pl.reloadGB.reduce((a, x) => a + x, 0).toFixed(1)} GB。` : ''}</p>
      <Matrix p={pl} layer={layer} nLogical={r.cfg.nLogical} tp={r.cfg.tp} cards={cardsAt(r, pl.t).map} onCard={to3d} />
      {pl.elastic && <div className="sv-elastic"><b>elastic_info</b><span>每次 MC2 的 dispatch / combine 都带上这张表。死 rank 留在设备的 EP 组里，靠它被跳过</span>
        <code>[<u title="是否处于缩容状态">{pl.elastic[0]}</u>, <u title="存活的 EP rank 数">{pl.elastic[1]}</u>, <u title="共享专家 rank 数">{pl.elastic[2]}</u>, <u title="存活的物理专家槽位数">{pl.elastic[3]}</u> ｜ <u title="原始 rank → 压缩后的 rank；-1 是死 rank">{pl.elastic.slice(4, 4 + ep).join(', ')}</u> ｜ <u title="压缩后的 rank → 原始 rank；末尾用 -1 补齐">{pl.elastic.slice(4 + ep).join(', ')}</u>]</code></div>}
      {pl !== plBase && pl.kind === 'scale_down' && <p className="hint">缩容以后 EPLB 的重平衡被停用，这个放置会一直用到下次重启；DP 协调器也停用，引擎空闲时不再暂停，而是一直跑空批。</p>}

      <h4>业务指标<small>浅红底是从故障发生到恢复接业务的那一段；浅蓝底是计划内的摘流和重启</small></h4>
      <Chart {...shared} title="输出吞吐" unit="token / 秒" lines={[{ name: '吞吐', color: BLUE, data: r.series.tps }]} fmt={fmtN} />
      <TtftChart {...shared} />
      <Chart {...shared} title="在跑和排队" unit="请求数；排队含网关上等着重试的" lines={[{ name: '在跑', color: BLUE, data: r.series.running }, { name: '排队', color: RED, data: r.series.queue }]} fmt={fmtN} />
      <Chart {...shared} title="每步时长" unit="毫秒；解码阶段每个请求每步出一个 token" lines={[{ name: '每步', color: BLUE, data: r.series.stepMs }]} fmt={(v) => v.toFixed(0)} ref0={{ v: r.cfg.sloTpot, name: `每 token 时延目标 ${r.cfg.sloTpot} ms` }} />

      <div className="sv-two">
        <section><h4>编排器调用记录<small>点一行跳到那个时刻；查状态的行可以展开看各引擎的回复</small></h4>
          {r.orch.length ? <table className="wb-t sv-log"><thead><tr><th>时刻</th><th>调用</th><th>发给</th><th>说明</th></tr></thead><tbody>
            {r.orch.map((o, i) => <tr key={i} className={`pick${o.t > t ? ' fut' : ''}`} onClick={() => seek(o.t)}><td>{sec(o.t)}</td>
              <td><b>{o.method === '—' ? o.path : `${o.method} ${o.path}`}</b>{o.body != null && <code>{JSON.stringify(o.body)}</code>}{o.status && <span className="sub">→ {o.status}{o.status === '202' ? '（已接受，异步执行）' : ''}</span>}
                {Array.isArray(o.resp) && <details onClick={(e) => e.stopPropagation()}><summary>各引擎的回复</summary>{(o.resp as Record<string, unknown>[]).map((x, k) => { const { rank, ...rest } = x; return <code key={k}>rank {String(rank)}　{rest.error ? `连不上（${String(rest.error)}）` : JSON.stringify(rest)}</code>; })}</details>}</td>
              <td>{o.to.length === r.cfg.dp ? '全部' : o.to.length ? `rank ${o.to.join('、')}` : '—'}</td><td>{o.note}</td></tr>)}
          </tbody></table> : <p className="hint">{r.cfg.strategy === 'ft' ? '没有故障，编排器只是在轮询。' : r.cfg.strategy === 'wait' ? '没有编排器。' : '没开容错，没有可调用的接口。'}</p>}
        </section>
        <section><h4>缩容的前置条件<small>不满足就失败，失败是终态</small></h4>
          <table className="wb-t sv-pre"><tbody>{r.preconds.map((p) => <tr key={p.key} data-ok={p.ok}><td><i>{p.ok ? '✓' : '✗'}</i>{p.label}</td><td>{p.detail}{!p.ok && p.error && <code className="err">{p.error}</code>}</td></tr>)}</tbody></table>
          <h4>开容错的启动要求<small>上游启动时的校验和强制设置；这里按都满足算</small></h4>
          <table className="wb-t sv-pre"><tbody>{FT_REQUIREMENTS.map((x) => <tr key={x.label} data-ok="true"><td><i>✓</i>{x.label}</td><td>{x.why}</td></tr>)}</tbody></table>
        </section>
      </div>

      <h4>三种处置方式对照<small>同一份业务、同一次故障；点一行切过去</small></h4>
      <table className="wb-t sv-cmp"><thead><tr><th>处置方式</th><th>业务中断</th><th></th><th>完成</th><th>输出到一半断了</th><th>等到放弃</th><th>达标率</th><th>首 token P95</th><th>结束时</th></tr></thead><tbody>
        {cmp.map(({ strategy, r: x }) => { const m = Math.max(...cmp.map((y) => y.r.summary.outage), 1); return <tr key={strategy} className={`pick${strategy === r.cfg.strategy ? ' on' : ''}`} onClick={() => setCfg({ strategy })}>
          <td>{strategyName(strategy)}<span className="sub">{x.incidents.map((i) => chainLine(i.chain, i.outcome || (i.recovered == null ? '到结束还没恢复' : ''))).filter(Boolean).join('；') || '没有故障'}</span></td>
          <td>{dur(x.summary.outage)}</td><td className="barcell"><span className="wb-bar" style={{ width: `${(100 * x.summary.outage) / m}%`, background: strategy === r.cfg.strategy ? BLUE : '#8c9ba6' }} /></td>
          <td>{fmtN(x.summary.done)}</td><td>{fmtN(x.summary.failedStream)}</td><td>{fmtN(x.summary.failedTimeout)}</td><td>{pct(x.summary.slo)}</td><td>{Number.isFinite(x.summary.ttftP95) ? sec(x.summary.ttftP95, 2) : '—'}</td><td>{x.summary.engines1} 个引擎</td></tr>; })}
      </tbody></table>
      <p className="hint">达标：完成，首 token 不超过 {r.cfg.sloTtft} 秒，每 token 不超过 {r.cfg.sloTpot} 毫秒。分母是已经有结果的请求，加上到结束时已经超过首 token 时限的。减卡缩容之后容量不会自己恢复：要回到满配，得做一次整实例重启（左边"恢复容量"里的备卡和计划内恢复满配）。</p>

      <h4>故障模式总览<small>当前的部署、业务和处置方式下，九种故障各注入一次（同一时刻、同一个 rank）；点一行切过去</small></h4>
      <table className="wb-t sv-fmea" data-stale={dc !== c}><thead><tr><th>故障</th><th>其余引擎靠什么发现</th><th>全部报出</th><th>处置经过</th><th>业务中断</th><th></th><th>失败请求</th><th>达标率</th><th>结束时</th></tr></thead><tbody>
        {GROUPS.map((g) => [<tr key={g} className="grp"><td colSpan={9}>{g}</td></tr>, ...fm.filter((x) => FAULTS[x.kind].group === g).map((x) => { const m = Math.max(...fm.map((y) => y.outage), 1), on = x.kind === r.cfg.faultKind && !noFault;
          return <tr key={x.kind} className={`pick${on ? ' on' : ''}`} onClick={() => setCfg({ faultKind: x.kind, faultAt: noFault ? 60 : c.faultAt })} title={FAULTS[x.kind].what}>
            <td>{FAULTS[x.kind].name}{FAULTS[x.kind].hw && <i title="硬件坏了：重启也回不来，要备卡顶替或换件">硬件</i>}</td><td>{x.path}</td><td>{x.detect == null ? '—' : sec(x.detect)}</td>
            <td>{x.chain.length ? x.chain.join(' → ') : '没有动作'}<span className="sub">{x.outcome}</span></td>
            <td>{dur(x.outage)}</td><td className="barcell"><span className="wb-bar" style={{ width: `${(100 * x.outage) / m}%`, background: on ? BLUE : '#8c9ba6' }} /></td>
            <td>{fmtN(x.failed)}</td><td>{pct(x.slo)}</td><td>{x.engines1} 个引擎</td></tr>; })])}
      </tbody></table>
      <p className="hint">"全部报出"是从故障发生到每个还在的引擎都不再报健康的时间。Runtime Guard（输出重复、乱码、logits 非有限值的检测和取证）、前缀缓存、P/D 分离时 KV 传输的释放和重建、计划内的弹性扩缩（Elastic EP）没有仿真，见设计文档 10。</p>
    </main>
  </div>;
}
