// 训练容错页：一个 step 到底在执行哪些算子、故障怎么影响业务、可靠性措施怎么把它救回来。
// 上半部分是"算子级"：按算子表把一个 step 拆开，播放时能看到此刻在跑哪一个算子、对应哪个 CANN 接口。
// 中间是"代码级"：故障恢复的每一段对应上游哪一次调用、哪个文件里的哪个函数。
// 下半部分是"数值级"：后台真的在跑一个微型 Transformer，恢复完能判断参数和没出故障那一遍是不是按位一致。
import { useEffect, useMemo, useState } from 'react';
import { JOB_300B, breakdown, mfu, paramCount, paramsPerRank, ranksOf, schedule, type Op } from '../../sim/train/ops.ts';
import { LEVEL_CN, RECOVERY_CN, STATE_CN, TFT_ENV, TRAIN_FAULTS, bestCkptPeriod, effectiveRatio, pickRecovery, recoverPhases, totalSec, type FaultKind, type Recovery } from '../../sim/train/ft.ts';
import { getJob, inject, reset, runSteps, setCfg, setCkptPeriod, setPlay, setSpeed, usePlay } from './trainplay.ts';
import { hooks } from './store.ts';

const pct = (x: number, d = 1) => `${(100 * x).toFixed(d)}%`;
const dur = (s: number) => (s >= 120 ? `${(s / 60).toFixed(1)} 分钟` : s >= 1 ? `${s.toFixed(1)} 秒` : `${(s * 1000).toFixed(1)} 毫秒`);
const big = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : n.toLocaleString('en-US'));
const Tag = ({ k }: { k: '上游' | '假设' | '估算' }) => <i className="src" data-tag={k === '估算' ? '推算' : k}>{k}</i>;

const KIND_COLOR: Record<string, string> = { cube: '#2b7fd9', vector: '#49a08a', comm: '#d98613', mem: '#8f8aa8' };
const KIND_CN: Record<string, string> = { cube: '矩阵计算（Cube）', vector: '向量 / 访存（Vector）', comm: '集合通信（HCCL）', mem: '搬运与上报' };

/** 一个 step 的算子时间线：按时间占比横向铺开，当前执行到哪一项用游标标出来。 */
function OpBar({ ops, cur, stepSec, onPick }: { ops: Op[]; cur: number; stepSec: number; onPick: (i: number) => void }) {
  let acc = 0;
  const W = 980, H = 34;
  const segs = ops.map((o, i) => { const x = acc / stepSec, w = o.sec / stepSec; acc += o.sec; return { o, i, x, w }; });
  return <svg viewBox={`0 0 ${W} ${H + 18}`} className="wb-chart tr-bar" role="img" aria-label="一个 step 的算子时间线">
    {segs.map(({ o, i, x, w }) => <g key={i} onClick={() => onPick(i)} style={{ cursor: 'pointer' }}>
      <title>{`${o.name}（${o.api}）\n${dur(o.sec)} · 占 ${pct(o.sec / stepSec)} · ${KIND_CN[o.kind]} · 重复 ${o.repeat} 次`}</title>
      <rect x={x * W} y={0} width={Math.max(0.6, w * W - 2)} height={H} rx={2} fill={KIND_COLOR[o.kind]} opacity={i === cur ? 1 : 0.62} />
    </g>)}
    {segs.filter((s) => s.w > 0.05).map(({ o, i, x, w }) => <text key={`t${i}`} x={(x + w / 2) * W} y={H / 2 + 4} textAnchor="middle" fill="#fff" className="xs">{o.name.length > 7 ? `${o.name.slice(0, 6)}…` : o.name}</text>)}
    {[0, 0.25, 0.5, 0.75, 1].map((f) => <text key={f} x={f * W} y={H + 14} textAnchor={f === 0 ? 'start' : f === 1 ? 'end' : 'middle'} className="xs">{(f * stepSec).toFixed(1)}s</text>)}
    <line x1={(segs[cur]?.x ?? 0) * W} x2={(segs[cur]?.x ?? 0) * W} y1={-2} y2={H + 2} stroke="#1b2733" strokeWidth={1.5} />
  </svg>;
}

/** 恢复时序：每个阶段一行，宽度是耗时，右边写清楚谁在做、调了什么、对应上游哪段代码。 */
function Phases({ ph, now }: { ph: { name: string; sec: number; who: string; api?: string; code?: string; state?: string }[]; now: number }) {
  const total = ph.reduce((a, x) => a + x.sec, 0) || 1;
  let acc = 0;
  return <table className="wb-t tr-ph">
    <thead><tr><th>进度</th><th>阶段</th><th>耗时</th><th>谁在做、调了什么、对应上游哪段代码</th></tr></thead>
    <tbody>
    {ph.map((p, i) => {
      const x = acc / total, w = p.sec / total; acc += p.sec;
      const past = now > i, cur = now === i;
      return <tr key={i} className={cur ? 'on' : past ? 'past' : ''}>
        <td className="tr-ph-g"><svg viewBox="0 0 100 10" preserveAspectRatio="none"><rect x={x * 100} width={Math.max(0.8, w * 100)} y={1.5} height={7} rx={1.5} fill={cur ? '#d98613' : past ? '#8aa0b4' : '#c7d0d8'} /></svg></td>
        <td>{p.name}<span className="sub">Controller 状态：{p.state ? STATE_CN[p.state as keyof typeof STATE_CN] : '—'}</span></td>
        <td className="num">{dur(p.sec)}</td>
        <td>{p.who}<span className="sub mono">{p.api ?? '—'}</span><span className="sub mono">{p.code ?? '—'}</span></td>
      </tr>;
    })}
  </tbody></table>;
}

/** 真算出来的 loss 曲线。出故障的那几步会断开，恢复后接上。 */
function LossChart({ hist, marks }: { hist: { step: number; loss: number }[]; marks: { step: number; ok: boolean }[] }) {
  const W = 480, H = 150, L = 38, B = 20;
  if (hist.length < 2) return <p className="hint">还没开始跑。点"播放"或"快跑 40 步"。</p>;
  const lo = Math.min(...hist.map((h) => h.loss)), hi = Math.max(...hist.map((h) => h.loss));
  const s0 = hist[0].step, s1 = hist[hist.length - 1].step;
  const X = (s: number) => L + ((s - s0) / Math.max(1, s1 - s0)) * (W - L - 8);
  const Y = (v: number) => 10 + (1 - (v - lo) / Math.max(1e-9, hi - lo)) * (H - B - 10);
  return <svg viewBox={`0 0 ${W} ${H}`} className="wb-chart">
    {[hi, (hi + lo) / 2, lo].map((v, i) => <g key={i}><line x1={L} x2={W - 8} y1={Y(v)} y2={Y(v)} stroke="#dfe3e7" /><text x={L - 6} y={Y(v) + 4} textAnchor="end" className="xs">{v.toFixed(2)}</text></g>)}
    {marks.map((m, i) => <line key={i} x1={X(m.step)} x2={X(m.step)} y1={8} y2={H - B} stroke={m.ok ? '#d98613' : '#c0392b'} strokeDasharray="3 3" />)}
    <path d={hist.map((h, i) => `${i ? 'L' : 'M'}${X(h.step).toFixed(1)} ${Y(h.loss).toFixed(1)}`).join(' ')} fill="none" stroke="#2b7fd9" strokeWidth={1.8} />
    <text x={L} y={H - 4} className="xs">step {s0}</text><text x={W - 8} y={H - 4} textAnchor="end" className="xs">step {s1}</text>
  </svg>;
}

export function TrainTab() {
  usePlay((s) => s.tick);
  const play = usePlay((s) => s);
  const job = getJob();
  const cfg = play.cfg;
  const [pick, setPick] = useState<number | null>(null);
  const [faultId, setFaultId] = useState('hbm-uce');
  const sch = useMemo(() => schedule(cfg), [cfg]);
  const bd = useMemo(() => breakdown(sch.ops), [sch]);
  const fault = TRAIN_FAULTS.find((f) => f.id === faultId)!;
  const inc = job.incident ?? job.incidents[job.incidents.length - 1] ?? null;
  const opIdx = pick ?? job.opIdx;
  const op = sch.ops[opIdx];
  const st = job.stats();

  useEffect(() => () => setPlay(false), []);

  // 预览：当前这种故障在当前上下文下会走哪一级、要多久
  const ctx = { ...job.ctx, stepSec: sch.stepSec };
  const prevRec = pickRecovery(fault, ctx);
  const prevPh = recoverPhases(fault, prevRec, ctx);
  const bestP = bestCkptPeriod(ctx.ckptSaveSec, sch.stepSec, 1, 500);

  return <div className="wb-two tr">
    <aside className="ck-par">
      <h4>训练任务</h4>
      <label title="模型结构决定算子表，也决定一个 step 的时间"><span>并行切分<Tag k="假设" /></span>
        <select value={`${cfg.tp}/${cfg.pp}/${cfg.dp}/${cfg.ep}`} onChange={(e) => { const [tp, pp, dp, ep] = e.target.value.split('/').map(Number); setCfg({ tp, pp, dp, ep }); }}>
          <option value="8/8/16/8">TP8 · PP8 · DP16 · EP8（1024 卡）</option>
          <option value="4/8/32/8">TP4 · PP8 · DP32 · EP8</option>
          <option value="2/8/64/8">TP2 · PP8 · DP64 · EP8</option>
          <option value="8/4/32/8">TP8 · PP4 · DP32 · EP8</option>
        </select></label>
      <label title="全局批大小 = 微批 × 梯度累积 × DP 域数"><span>梯度累积<Tag k="假设" /></span>
        <div className="rng"><input type="range" min={16} max={256} step={16} value={cfg.gradAccum} onChange={(e) => setCfg({ gradAccum: +e.target.value })} /><em>{cfg.gradAccum}</em></div></label>
      <label title="序列长度"><span>序列长度<Tag k="假设" /></span>
        <select value={cfg.seq} onChange={(e) => setCfg({ seq: +e.target.value })}>{[4096, 8192, 16384, 32768].map((v) => <option key={v} value={v}>{v}</option>)}</select></label>
      <label title="MoE：0 表示稠密模型"><span>专家数 / 激活<Tag k="假设" /></span>
        <select value={`${cfg.experts}/${cfg.topk}`} onChange={(e) => { const [experts, topk] = e.target.value.split('/').map(Number); setCfg({ experts, topk }); }}>
          <option value="64/8">64 选 8（MoE）</option><option value="128/8">128 选 8（MoE）</option><option value="0/1">稠密</option></select></label>
      <label title="多少步存一次检查点。存得太密浪费时间，太稀故障后重跑得多"><span>检查点周期<Tag k="假设" /></span>
        <div className="rng"><input type="range" min={10} max={400} step={10} value={play.ckptPeriod} onChange={(e) => setCkptPeriod(+e.target.value)} /><em>{play.ckptPeriod} 步</em></div></label>
      <p className="hint">按 MindSpore 自适应周期（ATO）的公式，这套参数下的最优周期约 <b>{Number.isFinite(bestP) ? Math.round(bestP) : '—'}</b> 步（假设 500 步里出 1 次故障）。有效训练占比 {pct(effectiveRatio(sch.stepSec, ctx.ckptSaveSec, play.ckptPeriod, 1, 500))}。</p>

      <h4>注入故障</h4>
      <label><span>故障模式<Tag k="上游" /></span>
        <select value={faultId} onChange={(e) => setFaultId(e.target.value)}>{TRAIN_FAULTS.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select></label>
      <p className="hint">故障码 <b className="mono">{fault.code}</b> · 级别 <b>{LEVEL_CN[fault.level]}</b>{fault.cann ? <> · CANN 返回 <b className="mono">{fault.cann}</b></> : null}{fault.raise ? <> · 框架抛 <b className="mono">{fault.raise}</b></> : null}<br />{fault.detect}（约 {dur(fault.detectSec)} 发现）<br />在当前状态下会走：<b>{RECOVERY_CN[prevRec]}</b>，预计 {dur(totalSec(prevPh))}。</p>
      <div className="tr-btns">
        <button onClick={() => inject(faultId)} disabled={!!job.incident}>注入到一个 rank</button>
        <button onClick={() => { reset(); }}>重置任务</button>
      </div>
      <p className="hint">{fault.note}</p>
    </aside>

    <main className="wb-main">
      <div className="tr-head">
        <button onClick={() => setPlay(!play.playing)}>{play.playing ? '暂停' : '播放'}</button>
        <label className="wb-sel">倍速<select value={play.speed} onChange={(e) => setSpeed(+e.target.value)}>{[1, 4, 16, 64].map((v) => <option key={v} value={v}>{v}×</option>)}</select></label>
        <button onClick={() => runSteps(40)}>快跑 40 步（只算数，不走时间）</button>
        <span className="grow" />
        <span className="tr-stat">step {job.step} · 已跑 {dur(job.time)} · 状态 {STATE_CN[job.state]}</span>
        {hooks.train3d && <button onClick={() => hooks.train3d?.(inc && !inc.done ? inc.rank : null)}>{inc && !inc.done ? `在 3D 里看 rank ${inc.rank} 这张卡` : '在 3D 里看这个机柜'}</button>}
      </div>

      <div className="wb-cards">
        <div><b>一个 step</b><em>{dur(sch.stepSec)}</em><span>{big(sch.tokens)} token · {ranksOf(cfg)} 卡</span></div>
        <div><b>算力利用率 MFU</b><em>{pct(mfu(cfg))}</em><span>矩阵乘 {dur(bd.by.cube)} / 通信 {dur(bd.by.comm)}</span></div>
        <div><b>有效训练占比</b><em style={{ color: st.goodput < 0.95 ? '#d98613' : undefined }}>{pct(st.goodput)}</em><span>训练 {dur(job.trainedSec)} · 故障占用 {dur(job.lostSec)}</span></div>
        <div><b>参数量</b><em>{big(paramCount(cfg))}</em><span>每卡 {big(paramsPerRank(cfg))} · 活跃 {pct(cfg.experts ? cfg.topk / cfg.experts : 1, 0)}</span></div>
        <div><b>当前 loss</b><em>{Number.isFinite(job.loss) ? job.loss.toFixed(3) : '—'}</em><span>后台真算的微型模型，{job.active.length} 个 DP rank</span></div>
      </div>

      <h4>一个 step 执行了哪些算子</h4>
      <OpBar ops={sch.ops} cur={opIdx} stepSec={sch.stepSec} onPick={(i) => setPick(i === pick ? null : i)} />
      <div className="tr-legend">{Object.entries(KIND_CN).map(([k, n]) => <span key={k}><i style={{ background: KIND_COLOR[k] }} />{n} {dur(bd.by[k])}</span>)}</div>
      {op && <table className="wb-t tr-op"><tbody>
        <tr><td>当前算子</td><td><b>{op.name}</b></td><td className="sub">{pick != null ? '（已固定在这一项，再点一次取消）' : '随播放移动'}</td></tr>
        <tr><td>算子 / 接口名</td><td className="mono">{op.api}</td><td className="sub">名字在 MindSpore 源码里核对过（mindspore/ops/kernel/ascend、hccl_adapter）</td></tr>
        <tr><td>类型</td><td>{KIND_CN[op.kind]} · {op.phase === 'fwd' ? '前向' : op.phase === 'bwd' ? '反向' : '优化器'}</td><td className="sub">一个 step 里重复 {op.repeat} 次</td></tr>
        <tr><td>单次代价</td><td>{[op.flops ? `${(op.flops / 1e9).toFixed(1)} GFLOP` : '', op.comm ? `通信 ${(op.comm / 1e6).toFixed(1)} MB` : '', op.bytes ? `访存 ${(op.bytes / 1e6).toFixed(1)} MB` : ''].filter(Boolean).join(' · ')}</td><td className="sub">合计 {dur(op.sec)}，占一个 step 的 {pct(op.sec / sch.stepSec)}</td></tr>
      </tbody></table>}

      <h4>故障怎么影响业务、怎么被救回来</h4>
      {inc ? <>
        <p className="hint">第 {inc.atStep} 步发生 <b>{inc.fault.name}</b>（rank {inc.rank}，故障码 {inc.fault.code}）。判定走 <b>{RECOVERY_CN[inc.recovery]}</b>。
          {inc.done ? <> 全程 {dur(totalSec(inc.phases))}，相当于丢掉 {inc.lostSteps} 步的时间。</> : <> 正在第 {inc.idx + 1} / {inc.phases.length} 段。</>}</p>
        <Phases ph={inc.phases} now={inc.done ? inc.phases.length : inc.idx} />
      </> : <p className="hint">还没有注入故障。左边选一种，点"注入到一个 rank"。恢复过程会按上游的真实调用顺序一段一段走完。</p>}

      <h4>恢复到底有没有把精度救回来</h4>
      <div className="tr-two">
        <LossChart hist={job.hist.slice(-240)} marks={job.incidents.map((i) => ({ step: i.atStep, ok: i.recovery !== 'dump-exit' }))} />
        <table className="wb-t tr-rk">
          <thead><tr><th>rank</th><th>进程</th><th>参数可信</th><th>被改坏的数</th></tr></thead>
          <tbody>{job.ranks.map((r) => <tr key={r.id}>
            <td>#{r.id}{r.isolated ? '（已摘出）' : ''}</td>
            <td style={{ color: r.alive ? undefined : '#c0392b' }}>{r.alive ? '在' : '掉线'}</td>
            <td style={{ color: r.healthy ? undefined : '#c0392b' }}>{r.healthy ? '是' : '否'}</td>
            <td className="num">{r.corrupted || '—'}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <p className="hint">这张曲线不是画出来的：后台真的在跑一个微型 Transformer（2 层、32 维、{job.ranks.length} 个 DP rank 做真的梯度 AllReduce）。
        注入 HBM 不可纠正错误时，直接翻掉那个 rank 参数里若干个数的比特；走 retry / ARF 恢复时，从同 DP 组的健康副本把参数和优化器状态收回来，再回滚重跑这一步——
        单测里拿恢复后的参数和"没出故障那一遍"按位比对，<b>完全一致</b>；而静默错误（SDC）和弹性缩容<b>不一致</b>，这正是它们的代价。</p>

      <h4>十三种故障各走哪一级恢复、要多久</h4>
      <table className="wb-t">
        <thead><tr><th>故障</th><th>故障码</th><th>级别</th><th>谁发现</th><th>恢复方式</th><th>恢复耗时</th><th>相当于丢多少步</th></tr></thead>
        <tbody>{TRAIN_FAULTS.map((f) => { const r = pickRecovery(f, ctx), t = totalSec(recoverPhases(f, r, ctx)); return <tr key={f.id} className={f.id === faultId ? 'on' : ''} onClick={() => setFaultId(f.id)} style={{ cursor: 'pointer' }}>
          <td>{f.name}</td><td className="mono">{f.code}</td><td>{LEVEL_CN[f.level]}</td><td className="sub">{f.detect}</td>
          <td>{RECOVERY_CN[r].split('（')[0]}</td><td className="num">{dur(t)}</td><td className="num">{(t / sch.stepSec).toFixed(1)}</td>
        </tr>; })}</tbody>
      </table>
      <p className="hint">故障码和级别来自昇腾 Device Plugin 的 faultCode.json / faultCustomization.json；恢复阶梯和各段调用来自 MindIO TFT 源码与 MindCluster 的断点续训文档。
        心跳判超时 {TFT_ENV.heartbeatTimeout} 秒（{TFT_ENV.heartbeatInterval} 秒一次、连丢 4 次）、Controller 等 ClusterD {TFT_ENV.waitMindX} 秒、ARF 等新进程最多 {TFT_ENV.arfWait / 60} 分钟，都是上游默认值。
        每段的秒数是量级估计，不是本系统实测。</p>
    </main>
  </div>;
}
