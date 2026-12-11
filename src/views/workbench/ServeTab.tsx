// 减卡缩容：推理服务坏一张卡以后，不重启，把坏卡所在的 DP rank 摘掉，剩下的接着跑。
// 左边改部署、业务、故障和处置方式；中间按时间看引擎状态、编排器指令、专家怎么搬、业务指标怎么变；
// 和"整实例重启"放在一起比。机制照 vLLM / vllm-ascend 的容错实现（docs/design/10），内核在 src/sim/serve。
import { useMemo, useState } from 'react';
import { MODELS, STATE_NAME, fitRedundant, incidentAt, placementAt, segAt, type FaultKind, type ServeConfig, type ServeResult, type Strategy } from '../../sim/serve/serve.ts';
import { minRedundant } from '../../sim/serve/eplb.ts';
import { cardOf, getCompare, getResult, seek, setCfg, setPlay, strategyName, usePlay } from './serveplay.ts';
import { BLUE, Chart, Matrix, RED, STATE_COLOR, StateLegend, Timeline, TtftChart, sec, type Win } from './ServeViz.tsx';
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
const FAULTS: [FaultKind, string, string][] = [
  ['kill', '卡掉线（工作进程被杀）', '这张卡上的引擎直接没了。要摘掉它所在的 DP rank'],
  ['transient', '一次性异常', '一次算子异常、链路抖动。原样重试就能恢复，不用减卡'],
  ['uce-kv', '内存多比特错误，落在 KV 区', 'KV 缓存里的数据坏了：重试时全部引擎放弃在跑的请求，清前缀缓存'],
  ['uce-nonkv', '内存多比特错误，落在权重区', '权重坏了没法原地修：这个 DP 的进程退出，再走缩容'],
];

const stateBg = (s: string) => (s === 'hung' ? 'repeating-linear-gradient(45deg,#3d9a6c 0 3px,#e0b040 3px 6px)' : STATE_COLOR[s as keyof typeof STATE_COLOR]);

function Params({ c, r }: { c: ServeConfig; r: ServeResult }) {
  const ep = c.dp * c.tp, redOpts = useMemo(() => { const base = minRedundant(c.nLogical, ep), out: number[] = []; for (let x = base; out.length < 10 && x <= c.nLogical; x += ep) out.push(x); if (!out.includes(r.cfg.nRedundant)) out.push(r.cfg.nRedundant); return out.sort((a, b) => a - b); }, [c.nLogical, ep, r.cfg.nRedundant]);
  const noFault = c.faultAt > c.duration, nLocal = (c.nLogical + r.cfg.nRedundant) / ep;
  const sel = <K extends keyof ServeConfig>(k: K, opts: [ServeConfig[K], string][]) => <select value={String(c[k])} onChange={(e) => { const v = opts.find(([x]) => String(x) === e.target.value)![0]; setCfg({ [k]: v } as Partial<ServeConfig>); }}>{opts.map(([v, t]) => <option key={String(v)} value={String(v)}>{t}</option>)}</select>;
  const rng = <K extends keyof ServeConfig>(k: K, min: number, max: number, step: number, show: (v: number) => string) => <div className="rng"><input type="range" min={min} max={max} step={step} value={c[k] as number} onChange={(e) => setCfg({ [k]: +e.target.value } as Partial<ServeConfig>)} /><em>{show(c[k] as number)}</em></div>;
  const ranks = Array.from({ length: c.dp }, (_, i) => [i, `DP rank ${i}（卡 ${c.tp > 1 ? `${i * c.tp}–${i * c.tp + c.tp - 1}` : i}）`] as [number, string]);
  return <aside className="ck-par">
    <h4>场景</h4>
    <label title="一键换成一组部署和业务参数；之后每一项都还能单独改"><span>预设</span>
      <select value="" onChange={(e) => { const p = PRESETS.find((x) => x[0] === e.target.value); if (p) { setCfg(p[2]); seek(0); } }}><option value="">选一个预设…</option>{PRESETS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></label>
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
    <label title="每秒多少个新请求"><span>请求率</span>{rng('qps', 1, 40, 0.5, (v) => `${v} 个/秒`)}</label>
    {c.workload === 'poisson' && <><label><span>平均输入长度</span>{sel('promptMean', [128, 512, 1024, 2048, 4096].map((x) => [x, `${x} token`]))}</label><label><span>平均输出长度</span>{sel('outMean', [50, 100, 200, 400, 800].map((x) => [x, `${x} token`]))}</label></>}
    <label><span>仿真时长</span>{sel('duration', [[240, '4 分钟'], [480, '8 分钟'], [900, '15 分钟']])}</label>
    <label title="换一个种子，请求序列和专家热度会不同"><span>随机种子</span>{sel('seed', [1, 2, 3, 7, 11, 42].map((x) => [x, `${x}`]))}</label>
    <h4>故障</h4>
    <label title={FAULTS.find((f) => f[0] === c.faultKind)?.[2]}><span>故障类型</span>
      <select value={noFault ? 'none' : c.faultKind} onChange={(e) => (e.target.value === 'none' ? setCfg({ faultAt: 1e9, fault2: false }) : setCfg({ faultKind: e.target.value as FaultKind, faultAt: noFault ? 60 : c.faultAt }))}>{FAULTS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}<option value="none">不注入故障</option></select></label>
    {!noFault && <><label><span>发生时刻</span>{rng('faultAt', 10, c.duration - 30, 5, (v) => `${v} s`)}</label>
      <label title="rank 0 上有 DP 协调用的 store：摘它的时候指令里要带新的 store 地址"><span>坏在哪</span>{sel('faultRank', ranks)}</label>
      <label title="再坏一张卡（卡掉线）。累计摘掉的 rank 越多，对冗余槽位的要求越高"><span>第二次故障</span>{sel('fault2', [[false, '没有'], [true, '有']])}</label>
      {c.fault2 && <><label><span>第二次的时刻</span>{rng('fault2At', Math.min(c.faultAt + 30, c.duration - 20), c.duration - 20, 5, (v) => `${v} s`)}</label><label><span>第二次坏在哪</span>{sel('fault2Rank', ranks.filter(([i]) => i !== c.faultRank))}</label></>}</>}
    <h4>处置</h4>
    <label title="容错框架只负责让引擎停在可恢复的状态；发 retry / scale_down 的是外面的编排器。没人发指令，引擎等满超时就退出"><span>处置方式</span>{sel('strategy', (['ft', 'restart', 'wait'] as Strategy[]).map((s) => [s, strategyName(s)]))}</label>
    <label title="出故障时在跑的请求怎么办。recompute：抢占回队列，恢复后从提示词和已生成的 token 重算，接着输出；fail：全部中止（上游默认）"><span>request_failure_policy<Tag k="上游" /></span>{sel('policy', [['recompute', 'recompute：恢复后重算续上'], ['fail', 'fail：全部中止']])}</label>
    <label title="其余引擎卡在 MoE 的 all2all 上，要等这个超时才会抛异常、报出故障。对应 npu_op_timeout_seconds（HCCL_EXEC_TIMEOUT）：上游默认 60 秒，端到端用例设 10 秒"><span>NPU 算子超时<Tag k="上游" /></span>{sel('npuOpTimeout', [5, 10, 30, 60].map((x) => [x, `${x} 秒`]))}</label>
    <label title="编排器多久查一次各引擎的 /v1/fault_tolerance/status"><span>编排器轮询间隔<Tag k="假设" /></span>{sel('pollSec', [0.5, 1, 2, 5, 10].map((x) => [x, `${x} 秒`]))}</label>
    <label title="引擎出故障以后最多等多久的恢复指令，等不到就把异常重新抛出、进程退出。上游默认 120 秒"><span>engine_recovery_timeout_sec<Tag k="上游" /></span>{sel('recoveryTimeout', [30, 60, 120, 300].map((x) => [x, `${x} 秒`]))}</label>
    <label title="一个请求一直进不了引擎，客户端等多久放弃"><span>客户端放弃等待<Tag k="假设" /></span>{sel('clientTimeout', [10, 30, 60, 120].map((x) => [x, `${x} 秒`]))}</label>
    <h4>性能模型</h4>
    <label title="每一步不随批大小变的开销"><span>每步固定开销<Tag k="假设" /></span>{rng('baseMs', 5, 60, 1, (v) => `${v} ms`)}</label>
    <label title="每多一个在解码的请求，一步多花多少"><span>每个并发<Tag k="假设" /></span>{rng('decMs', 0.05, 3, 0.05, (v) => `${v.toFixed(2)} ms`)}</label>
    <label title="一步的计算量里 MoE 专家部分占多少。这部分按各卡分到的专家负载放大：缩容以后专家挤到剩下的卡上，负载越不均，这一项越大"><span>MoE 占比<Tag k="假设" /></span>{rng('moeShare', 0, 0.9, 0.05, (v) => pct(v, 0))}</label>
    <label title="每张卡从磁盘读权重的速度。决定缩容时重载专家要多久，也决定整实例重启要多久"><span>权重读取速度<Tag k="假设" /></span>{sel('diskMBps', [200, 500, 1000, 2000].map((x) => [x, `${x} MB/s`]))}</label>
    <label title="整实例重启里和权重大小无关的部分：拉进程、初始化设备和通信组、编译图、预热"><span>重启固定耗时<Tag k="假设" /></span>{sel('restartFixedSec', [60, 120, 180, 300, 600].map((x) => [x, dur(x)]))}</label>
    <p className="hint">标"上游"的取值或规则来自 vLLM / vllm-ascend 的代码和用例；标"假设"的没有昇腾实测数据，只是量级合理；标"估算"的按公开的模型结构算出。恢复各阶段的耗时也是假设，见设计文档 10。</p>
  </aside>;
}

export function ServeTab() {
  const c = usePlay((s) => s.cfg), t = usePlay((s) => s.t), playing = usePlay((s) => s.playing), speed = usePlay((s) => s.speed);
  const r = useMemo(() => getResult(), [c]), cmp = useMemo(() => getCompare(), [c]);
  const [hover, setHover] = useState<number | null>(null), [zoom, setZoom] = useState<'all' | number>('all'), [layer, setLayer] = useState(0), [pin, setPin] = useState<number | null>(null);
  const D = r.cfg.duration, s = r.summary, inc = r.incidents[0], incNow = incidentAt(r, t);
  const win: Win = zoom === 'all' || !r.incidents[zoom] ? [0, D] : [Math.max(0, r.incidents[zoom].t0 - 8), Math.min(D, (r.incidents[zoom].recovered ?? D) + 12)];
  const shared = { r, win, t, hover, onHover: setHover, onSeek: seek };
  const pl = pin != null && r.placements[pin] ? r.placements[pin] : placementAt(r, t), plBase = r.placements[0];
  const expertGB = r.cfg.nLogical * r.cfg.moeLayers * r.cfg.expertMB / 1024, ep = r.cfg.dp * r.cfg.tp, b = Math.min(r.series.tps.length - 1, Math.floor(t));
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

      <div className="wb-cards">
        <div><b>业务中断</b><em>{noFault ? '没有故障' : dur(s.outage)}</em><span>{noFault ? '全程 ' + r.cfg.dp + ' 个引擎' : r.incidents.length > 1 ? r.incidents.map((i, k) => `故障 ${k + 1}：${i.recovered == null ? '到结束还没恢复' : `${dur(i.recovered - i.t0)}，${i.outcome}`}`).join('；') : inc.recovered == null ? '到仿真结束还没恢复' : `发现 ${sec((inc.detected ?? inc.t0) - inc.t0)} · 处置 ${sec(inc.recovered - (inc.detected ?? inc.t0))}；${inc.outcome}`}</span></div>
        <div><b>请求</b><em>{pct(s.slo)} 达标</em><span>共 {fmtN(s.total)} 个，完成 {fmtN(s.done)}，失败 {fmtN(lost)}（输出到一半断了 {fmtN(s.failedStream)}，等到放弃 {fmtN(s.failedTimeout)}）</span></div>
        <div><b>容量</b><em>{s.engines0} → {s.engines1} 个引擎</em><span>{s.engines1 && Number.isFinite(s.capAfter) && s.capAfter > 0 ? `解码吞吐上限 ${s.capAfter < s.capBefore ? '−' : '+'}${pct(Math.abs(1 - s.capAfter / s.capBefore))}；最重的卡是均分的 ${s.imbalanceAfter.toFixed(2)} 倍` : '结束时没有引擎在接业务'}</span></div>
        <div><b>重载的权重</b><em>{s.reloadGB > 0 ? `${s.reloadGB.toFixed(1)} GB` : s.restartSec > 0 ? '全部重读' : '0'}</em><span>{s.reloadGB > 0 ? `只读了死 rank 上的专家：占全部专家权重 ${pct(s.reloadGB / expertGB)}，${fmtN(s.reassigned)} 个（层，专家）换了位置` : s.restartSec > 0 ? `整实例重启 ${dur(s.restartSec)}，每张卡读自己那份权重` : '没有搬专家'}</span></div>
      </div>

      <div className="sv-ctl">
        <button className="sv-play" onClick={() => setPlay({ playing: !playing })}>{playing ? '暂停' : t >= D ? '重放' : '播放'}</button>
        <input type="range" min={0} max={D} step={0.1} value={t} onChange={(e) => seek(+e.target.value)} aria-label="播放进度" />
        <span className="sv-time">{sec(t)} / {D} s</span>
        <select value={speed} onChange={(e) => setPlay({ speed: +e.target.value })} title="每秒钟走多少仿真秒">{[1, 2, 5, 10, 30].map((x) => <option key={x} value={x}>{x}×</option>)}</select>
        {r.incidents.map((i, k) => <button key={k} onClick={() => { seek(Math.max(0, i.t0 - 2)); setZoom(k); }} title="跳到故障前 2 秒，时间轴放大到这次故障前后">看故障 {k + 1}</button>)}
        {zoom !== 'all' && <button onClick={() => setZoom('all')}>看全程</button>}
        <span className="grow" />
        <button className="primary" onClick={() => to3d(null)} title="回到 3D 机房，在机柜里看同一时刻各张卡的状态；播放进度两边共用">在 3D 里看</button>
      </div>

      <h4>引擎时间线<small>点一下或拖动跳到那个时刻</small></h4>
      <Timeline {...shared} />
      <StateLegend />
      {incNow && <p className="sv-now"><b>此刻</b>{(() => { const g = r.segs.map((x) => segAt(x, t)), rec = g.find((x) => x.state === 'recovering'), hung = g.filter((x) => x.state === 'hung').length, un = g.filter((x) => x.state === 'unhealthy').length;
        return rec ? `恢复进行中：${rec.label}` : hung ? `${hung} 个引擎卡住了但还在报健康，负载均衡照常往里送请求；要等算子超时（${r.cfg.npuOpTimeout} 秒）才会报出故障` : un ? `${un} 个引擎已经报出故障、拒绝新请求，等编排器的指令` : g.some((x) => x.state === 'restarting') ? '整实例重启中，没有引擎接业务' : '没有引擎能接业务'; })()}</p>}

      <h4>卡和引擎<small>{sec(t)} 时的状态；点一张卡到 3D 里看它</small></h4>
      <div className="sv-cardgrid" data-n={ep > 16 ? 'many' : ''}>{Array.from({ length: ep }, (_, e) => { const dp = Math.floor(e / r.cfg.tp), g = segAt(r.segs[dp], t), { node, npu } = cardOf(e), pos = pl.ranks.indexOf(dp), q = pos >= 0 ? pl.q[pos * r.cfg.tp + (e % r.cfg.tp)] ?? 0 : 0, alive = pl.q.filter((x) => x > 0).length || 1;
        return <button key={e} className="sv-card" data-st={g.state} onClick={() => to3d(e)} title={`卡 ${e} = 节点 ${node + 1} 的 NPU ${npu + 1}；DP rank ${dp}${r.cfg.tp > 1 ? `，TP ${e % r.cfg.tp}` : ''}\n${STATE_NAME[g.state]}${g.label ? `：${g.label}` : ''}`}>
          <i style={{ background: stateBg(g.state) }} /><b>卡 {e}</b><span>节点 {node + 1} · NPU {npu + 1} · DP {dp}</span>
          <em>{STATE_NAME[g.state]}</em>
          <span className="num">{g.state === 'removed' || g.state === 'dead' || g.state === 'restarting' ? '—' : `在跑 ${r.series.engRun[dp][b]} · 排队 ${r.series.engWait[dp][b]}`}</span>
          <span className="num">{q > 0 && g.state !== 'dead' && g.state !== 'removed' ? `专家负载 ${(q * alive).toFixed(2)}×` : '不承担专家'}</span>
        </button>; })}</div>

      <h4>专家放置<small>一行一张卡，一格一个槽位。深蓝：这次缩容改写、从磁盘重载；浅蓝：有多个副本；斜纹：已摘除</small></h4>
      <div className="sv-ctl sub">
        <span>看哪一次</span>
        <button className={pin == null ? 'on' : ''} onClick={() => setPin(null)}>跟着时间走</button>
        {r.placements.map((p, i) => <button key={i} className={pin === i ? 'on' : ''} onClick={() => setPin(i)} title={p.label}>{sec(p.t, 0)} {p.kind === 'init' ? '启动后' : p.kind === 'scale_down' ? '缩容后' : p.kind === 'failed' ? '缩容失败' : '重启后'}</button>)}
        <span className="grow" />
        <label>层 <select value={Math.min(layer, r.cfg.moeLayers - 1)} onChange={(e) => setLayer(+e.target.value)}>{Array.from({ length: r.cfg.moeLayers }, (_, i) => <option key={i} value={i}>{i}</option>)}</select></label>
      </div>
      <p className="sv-cap"><b>{pl.label}</b>{pl.error ? <code className="err">{pl.error}</code> : pl.kind === 'scale_down' ? ` 这一层有 ${pl.changed[Math.min(layer, pl.changed.length - 1)].length} 个槽位被改写；全部 ${r.cfg.moeLayers} 层共 ${pl.changed.reduce((a, x) => a + x.length, 0)} 个，重载 ${pl.reloadGB.reduce((a, x) => a + x, 0).toFixed(1)} GB。` : ''}</p>
      <Matrix p={pl} layer={layer} nLogical={r.cfg.nLogical} tp={r.cfg.tp} onCard={to3d} />
      {pl.elastic && <div className="sv-elastic"><b>elastic_info</b><span>每次 MC2 的 dispatch / combine 都带上这张表。死 rank 留在设备的 EP 组里，靠它被跳过</span>
        <code>[<u title="是否处于缩容状态">{pl.elastic[0]}</u>, <u title="存活的 EP rank 数">{pl.elastic[1]}</u>, <u title="共享专家 rank 数">{pl.elastic[2]}</u>, <u title="存活的物理专家槽位数">{pl.elastic[3]}</u> ｜ <u title="原始 rank → 压缩后的 rank；-1 是死 rank">{pl.elastic.slice(4, 4 + ep).join(', ')}</u> ｜ <u title="压缩后的 rank → 原始 rank；末尾用 -1 补齐">{pl.elastic.slice(4 + ep).join(', ')}</u>]</code></div>}
      {pl !== plBase && pl.kind === 'scale_down' && <p className="hint">缩容以后 EPLB 的重平衡被停用，这个放置会一直用到下次重启；DP 协调器也停用，引擎空闲时不再暂停，而是一直跑空批。</p>}

      <h4>业务指标<small>浅红底是从故障发生到恢复接业务的那一段</small></h4>
      <Chart {...shared} title="输出吞吐" unit="token / 秒" lines={[{ name: '吞吐', color: BLUE, data: r.series.tps }]} fmt={fmtN} />
      <TtftChart {...shared} />
      <Chart {...shared} title="在跑和排队" unit="请求数；排队含网关上等着重试的" lines={[{ name: '在跑', color: BLUE, data: r.series.running }, { name: '排队', color: RED, data: r.series.queue }]} fmt={fmtN} />
      <Chart {...shared} title="每步时长" unit="毫秒；解码阶段每个请求每步出一个 token" lines={[{ name: '每步', color: BLUE, data: r.series.stepMs }]} fmt={(v) => v.toFixed(0)} ref0={{ v: r.cfg.sloTpot, name: `每 token 时延目标 ${r.cfg.sloTpot} ms` }} />

      <div className="sv-two">
        <section><h4>编排器调用记录<small>点一行跳到那个时刻</small></h4>
          {r.orch.length ? <table className="wb-t sv-log"><thead><tr><th>时刻</th><th>调用</th><th>发给</th><th>说明</th></tr></thead><tbody>
            {r.orch.map((o, i) => <tr key={i} className={`pick${o.t > t ? ' fut' : ''}`} onClick={() => seek(o.t)}><td>{sec(o.t)}</td>
              <td><b>{o.method === '—' ? o.path : `${o.method} ${o.path}`}</b>{o.body != null && <code>{JSON.stringify(o.body)}</code>}{o.status && <span className="sub">→ {o.status}{o.status === '202' ? '（已接受，异步执行）' : ''}</span>}</td>
              <td>{o.to.length === r.cfg.dp ? '全部' : `rank ${o.to.join('、')}`}</td><td>{o.note}</td></tr>)}
          </tbody></table> : <p className="hint">{r.cfg.strategy === 'ft' ? '没有故障，编排器只是在轮询。' : r.cfg.strategy === 'wait' ? '没有编排器。' : '没开容错，没有可调用的接口。'}</p>}
        </section>
        <section><h4>缩容的前置条件<small>不满足就失败，失败是终态</small></h4>
          <table className="wb-t sv-pre"><tbody>{r.preconds.map((p) => <tr key={p.key} data-ok={p.ok}><td><i>{p.ok ? '✓' : '✗'}</i>{p.label}</td><td>{p.detail}{!p.ok && p.error && <code className="err">{p.error}</code>}</td></tr>)}</tbody></table>
        </section>
      </div>

      <h4>三种处置方式对照<small>同一份业务、同一次故障；点一行切过去</small></h4>
      <table className="wb-t sv-cmp"><thead><tr><th>处置方式</th><th>业务中断</th><th></th><th>完成</th><th>输出到一半断了</th><th>等到放弃</th><th>达标率</th><th>首 token P95</th><th>结束时</th></tr></thead><tbody>
        {cmp.map(({ strategy, r: x }) => { const m = Math.max(...cmp.map((y) => y.r.summary.outage), 1); return <tr key={strategy} className={`pick${strategy === r.cfg.strategy ? ' on' : ''}`} onClick={() => setCfg({ strategy })}>
          <td>{strategyName(strategy)}<span className="sub">{x.incidents.map((i) => i.outcome || (i.recovered == null ? '到结束还没恢复' : '')).filter(Boolean).join('；') || '没有故障'}</span></td>
          <td>{dur(x.summary.outage)}</td><td className="barcell"><span className="wb-bar" style={{ width: `${(100 * x.summary.outage) / m}%`, background: strategy === r.cfg.strategy ? BLUE : '#8c9ba6' }} /></td>
          <td>{fmtN(x.summary.done)}</td><td>{fmtN(x.summary.failedStream)}</td><td>{fmtN(x.summary.failedTimeout)}</td><td>{pct(x.summary.slo)}</td><td>{Number.isFinite(x.summary.ttftP95) ? sec(x.summary.ttftP95, 2) : '—'}</td><td>{x.summary.engines1} 个引擎</td></tr>; })}
      </tbody></table>
      <p className="hint">达标：完成，首 token 不超过 {r.cfg.sloTtft} 秒，每 token 不超过 {r.cfg.sloTpot} 毫秒。分母是已经有结果的请求，加上到结束时已经超过首 token 时限的。减卡缩容之后容量不会恢复：要回到满配，得等换好卡以后做一次整实例重启，这一步这里没有仿真。</p>
    </main>
  </div>;
}
