// 可靠性四步：目标分解 → 评估 → 设计 → 验证。计算核心是从 ReMAP 迁入的（src/remap），这里只负责呈现。
// scope = compute：计算侧，ReMAP 的“组网口径”原样搬过来，可以换典型组网和万卡档位。
// scope = aidc：整座 AIDC，从外电到卡一层层拆开，设施侧的取值是本项目的假设。
import { useMemo, useState } from 'react';
import * as R from '../../remap/index';
import { aidcScenario, FACILITY, FACILITY_GROUPS, eqHours, layerOfGroup } from '../../remap/aidc-scenario';

type Scope = 'compute' | 'aidc';
const STEPS = [['alloc', '1 目标分解'], ['assess', '2 评估（现状）'], ['design', '3 设计'], ['verify', '4 验证']] as const;
type Step = (typeof STEPS)[number][0];
const pct = (v: number, d = 2) => (v * 100).toFixed(d) + '%';
/** 可用度接近 1 时多给几位，否则都显示成 100%。 */
const av = (v: number) => (v > 0.99995 ? (v * 100).toFixed(4) + '%' : v > 0.999 ? (v * 100).toFixed(3) + '%' : pct(v));
const num = (v: number | null | undefined, d = 2) => (v == null || !isFinite(v) ? '—' : Math.abs(v) >= 1000 ? Math.round(v).toLocaleString() : v.toFixed(d));
const dur = (h: number | null | undefined) => (h == null || !isFinite(h) ? '—' : h >= 48 ? `${num(h / 24, 1)} 天` : h >= 1 ? `${num(h, 1)} 小时` : h >= 1 / 60 ? `${num(h * 60, 1)} 分钟` : `${num(h * 3600, 0)} 秒`);
const LV_COL: Record<string, string> = { quiet: '#127a3d', replay: '#3f9a72', process: '#1a6fe0', elastic: '#7c5cd6', restart: '#d99a00', manual: '#b3261e' };
const KIND: Record<string, string> = { hard: '中断', slow: '亚健康', sdc: '静默' };

function Mix({ model, params, title }: { model: R.CoreModel; params: ReturnType<typeof R.applyMeasures>; title: string }) {
  const mix = R.recoveryMix(model, params), names = R.levelNamesOf(model) as Record<string, string>;
  let x = 0;
  return <div className="rl-box"><h4>{title}</h4>
    <svg viewBox="0 0 1000 34" className="rl-bar" preserveAspectRatio="none">{mix.levels.map((l) => { const w = l.share * 1000, r = <rect key={l.level} x={x} y={2} width={Math.max(0, w)} height={30} fill={LV_COL[l.level]}><title>{`${l.level === 'quiet' ? R.quietName : names[l.level]} ${pct(l.share, 1)}`}</title></rect>; x += w; return r; })}</svg>
    <table className="wb-t"><thead><tr><th>恢复方式</th><th>占故障次数</th><th>占损失</th><th>平均一次多久</th></tr></thead>
      <tbody>{mix.levels.map((l) => <tr key={l.level}><td><i className="rl-dot" style={{ background: LV_COL[l.level] }} />{l.level === 'quiet' ? R.quietName : names[l.level]}</td><td>{pct(l.share, 1)}</td><td>{pct(l.lossShare, 1)}</td><td>{dur(l.mttrHours)}</td></tr>)}</tbody></table>
  </div>;
}

function Onion({ a, model }: { a: R.Analysis; model: R.CoreModel }) {
  const grp = (id: string) => ({ b: a.baseline.groups.find((g) => g.id === id)!, d: a.design.groups.find((g) => g.id === id)!, t: a.allocation.groups.find((g) => g.id === id)! });
  const it = model.groups.filter((g) => layerOfGroup(g.id) === 5);
  const itLoad = (k: 'baseline' | 'design') => it.reduce((s, g) => s + a[k].groups.find((x) => x.id === g.id)!.load, 0);
  const box = (x: number, y: number, w: number, h: number, name: string, sub: string, col: string, lines: string[]) => <g>
    <rect x={x} y={y} width={w} height={h} rx={8} fill="#fff" stroke={col} strokeWidth={1.6} />
    <text x={x + 12} y={y + 20} className="rl-h" fill={col}>{name}</text><text x={x + w - 12} y={y + 20} textAnchor="end" className="rl-s">{sub}</text>
    {lines.map((t, i) => <text key={i} x={x + 12} y={y + 40 + i * 16} className="rl-s">{t}</text>)}
  </g>;
  const line = (id: string) => { const g = grp(id); return [`现状 ${av(g.b.availability)} → 设计后 ${av(g.d.availability)}`, `目标 ${av(g.t.availability)} · 每周损失 ${num(g.d.lossHoursPerWeek, 3)} 小时`]; };
  const W = 1180;
  return <svg viewBox={`0 0 ${W} 470`} className="wb-chart ar-svg">
    <rect x={6} y={6} width={W - 12} height={458} rx={12} fill="#f6f8fa" stroke="#5b6570" strokeWidth={1.6} />
    <text x={22} y={30} className="rl-h">整座 AIDC · {num(model.scenario.cards, 0)} 卡</text>
    <text x={W - 22} y={30} textAnchor="end" className="rl-s">目标 {pct(model.scenario.target)} · 现状 {pct(a.baseline.system.availability)} → 设计后 {pct(a.design.system.availability)}</text>
    {box(22, 44, 360, 84, '① 园区外电', FACILITY_GROUPS[0].note, '#8a6d00', line('fac-grid'))}
    {box(400, 44, 360, 84, '② 后备电源', FACILITY_GROUPS[1].note, '#8a6d00', line('fac-backup'))}
    <rect x={22} y={140} width={W - 44} height={312} rx={10} fill="#fff" stroke="#8a949e" strokeDasharray="6 4" />
    <text x={36} y={162} className="rl-h">机房楼 → POD（128 个，各自独立的供电和冷源）</text>
    {box(36, 174, 350, 84, '③ POD 供电', '2N', '#d99a00', line('fac-power'))}
    {box(400, 174, 350, 84, '④ 冷却', 'N+1 + 蓄冷罐', '#1490d6', line('fac-cooling'))}
    <rect x={36} y={270} width={W - 72} height={170} rx={8} fill="#f3f7ff" stroke="#1a6fe0" strokeWidth={1.6} />
    <text x={48} y={292} className="rl-h" fill="#1a6fe0">⑤ 计算侧（超节点 → 计算柜 → 节点 → 卡）</text>
    <text x={W - 48} y={292} textAnchor="end" className="rl-s">现状 {av(1 / (1 + itLoad('baseline')))} → 设计后 {av(1 / (1 + itLoad('design')))}（详见“可靠性·计算侧”）</text>
    {it.map((g, i) => { const w = (W - 96 - (it.length - 1) * 10) / it.length; return <g key={g.id}>{box(48 + i * (w + 10), 304, w, 124, g.name, '', '#1a6fe0', [...line(g.id), model.modules.filter((m) => m.groupId === g.id).map((m) => m.name).join('、').slice(0, 26)])}</g>; })}
    <text x={780} y={70} className="rl-s">从外到内：越靠外，一次故障波及的范围越大、发生得越少；</text>
    <text x={780} y={88} className="rl-s">越靠内，单次影响小、次数多。损失主要在最内层。</text>
    <text x={780} y={112} className="rl-s">设施侧取值都是假设，没有实测。</text>
    <text x={780} y={200} className="rl-s">冗余接住的故障不打断任务，不计入故障次数；</text>
    <text x={780} y={218} className="rl-s">接不住的按“任务级恢复 10 分钟 + 受影响部分的产能”折算。</text>
  </svg>;
}

export function RelTab({ scope }: { scope: Scope }) {
  const [preset, setPreset] = useState('atlas950'), [tiers, setTiers] = useState(50), [step, setStep] = useState<Step>('alloc');
  const [flip, setFlip] = useState<Record<string, boolean>>({}), [ver, setVer] = useState<{ key: string; r: R.VerificationResult } | null>(null);
  const base = useMemo(() => (scope === 'aidc' ? aidcScenario() : R.topologyScenario(preset, tiers)), [scope, preset, tiers]);
  const model = useMemo(() => ({ ...base, measures: base.measures.map((m) => (m.id in flip ? { ...m, enabled: flip[m.id] } : m)) }) as R.CoreModel, [base, flip]);
  const a = useMemo(() => R.analyze(model), [model]);
  const names = R.levelNamesOf(model) as Record<string, string>;
  const S = a.baseline.system, D = a.design.system, T = model.scenario.target, key = a.hash;
  const onIds = new Set(model.measures.filter((m) => m.enabled).map((m) => m.id));
  const compOnly = new Set(model.measures.filter((m) => m.enabled && R.layerOf(m.category) === 'component').map((m) => m.id));
  const mid = useMemo(() => R.assess(model, R.applyMeasures(model, compOnly)).system, [model]);   // 只做组件级
  const counts = model.topology ? R.topologyCounts(model.topology) : null;
  const groupsInOrder = [...model.groups].sort((x, y) => layerOfGroup(x.id) - layerOfGroup(y.id));
  const modRows = (k: 'baseline' | 'design') => groupsInOrder.flatMap((g) => {
    const gaps = (k === 'baseline' ? a.baselineGaps : a.designGaps).filter((x) => x.groupId === g.id);
    return [<tr key={g.id} className="rl-g"><td colSpan={8}>{scope === 'aidc' && layerOfGroup(g.id) < 5 ? `第 ${layerOfGroup(g.id)} 层 · ` : scope === 'aidc' ? '第 5 层 · 计算侧 · ' : ''}{g.name}</td></tr>,
      ...gaps.map((x) => { const m = a[k].modules.find((y) => y.id === x.id)!; return <tr key={x.id}><td>{x.name}</td><td>{av(x.availability)}</td><td>{av(x.targetAvailability)}</td><td>{num(m.eventsPerWeek, m.eventsPerWeek < 1 ? 3 : 1)}</td><td>{dur(m.mttrHours)}</td>
        <td>{num(x.lossHours, 3)}</td><td>{num(x.budgetHours, 3)}</td><td className={x.status === 'met' ? 'rl-ok' : x.status === 'near' ? 'rl-near' : 'rl-bad'}>{x.status === 'met' ? '达标' : `超出 ${num(x.usage, 1)} 倍 · 先${x.suggestion === 'mttr' ? '缩短单次损失' : '降故障次数'}`}</td></tr>; })];
  });

  return <div className="wb-page ar rl">
    <h2>{scope === 'aidc' ? '整座 AIDC 的可靠性：从园区往里一层层拆' : '计算侧可靠性（ReMAP 组网口径）'}</h2>
    <p className="wb-note">{scope === 'aidc'
      ? '计算侧原样沿用 ReMAP 的组网口径（Atlas 950 参考设计）；设施侧按本项目的园区模型分四层补上。设施侧的失效率、冗余能接住的比例、修复时间都是假设，没有实测或厂商数据。'
      : '计算核心、故障库、措施库从 ReMAP（lzq0927/remap，main 分支）原样迁入，这里换成本项目的呈现方式。业界组网只换结构，故障率用同一套，不是各家实测值；标了“反推”“假设”的输入见每项的说明。'}</p>
    {scope === 'compute' && <div className="wb-acts rl-pick">
      <label className="wb-sel">典型组网<select value={preset} onChange={(e) => { setPreset(e.target.value); setFlip({}); }}>{R.topologyFamilies.map((f) => <optgroup key={f} label={R.topologyFamilyNames[f]}>{R.topologyPresets.filter((p) => p.family === f).map((p) => <option key={p.preset} value={p.preset}>{p.name}</option>)}</optgroup>)}</select></label>
      <label className="wb-sel">规模<select value={tiers} onChange={(e) => { setTiers(+e.target.value); setFlip({}); }}>{R.topologyTiers.map((t) => <option key={t} value={t}>{t} 万卡档</option>)}</select></label>
    </div>}
    <div className="wb-cards">
      <div><b>规模</b><em>{num(model.scenario.cards, 0)} 卡</em><span>{model.name}</span></div>
      <div><b>目标可用度</b><em>{pct(T)}</em><span>每周最多损失 {num(a.allocation.lossHours, 1)} 小时（168 小时里）</span></div>
      <div><b>现状</b><em className={S.availability >= T ? 'rl-ok' : 'rl-bad'}>{pct(S.availability)}</em><span>MTBF {dur(S.mtbfHours)} · 单次等效损失 {dur(S.mttrHours)}</span></div>
      <div><b>设计后</b><em className={D.availability >= T ? 'rl-ok' : 'rl-bad'}>{pct(D.availability)}</em><span>MTBF {dur(D.mtbfHours)} · 单次等效损失 {dur(D.mttrHours)} · {D.availability >= T ? '达标' : `差 ${pct(T - D.availability)}`}</span></div>
    </div>
    {scope === 'aidc' && <><h3>分层拆解</h3><Onion a={a} model={model} /></>}
    <div className="wb-acts rl-steps">{STEPS.map(([id, name]) => <button key={id} className={step === id ? 'on' : ''} onClick={() => setStep(id)}>{name}</button>)}</div>

    {step === 'alloc' && <>
      {counts && model.topology && scope === 'compute' && <>
        <h3>系统组网</h3><p className="wb-note">{model.topology.layers}。每超节点 {num(counts.cardsPerSupernode, 0)} 卡，共 {num(model.topology.supernodes, 0)} 个超节点。{model.topology.note}</p>
        <div className="rl-two">
          <table className="wb-t"><thead><tr><th>部件</th><th>怎么配</th><th>每超节点</th><th>全集群</th><th>说明</th></tr></thead><tbody>{counts.parts.map((p) => <tr key={p.id}><td>{p.name}</td><td>{R.countBasisNames[p.per]} {p.count}</td><td>{num(p.perSupernode, 0)}</td><td>{num(p.total, 0)}</td><td className="rl-n">{p.note}</td></tr>)}</tbody></table>
          <table className="wb-t"><thead><tr><th>连接</th><th>介质</th><th>条数</th><th>全集群</th><th>冗余保护</th><th>怎么连</th></tr></thead><tbody>{counts.connections.map((c) => <tr key={c.id}><td>{c.name}</td><td>{R.linkMediumNames[c.medium]}</td><td>{R.countBasisNames[c.per]} {num(c.count, 0)}</td><td>{num(c.total, 0)}</td><td>{c.protected ? '有' : '无'}</td><td className="rl-n">{c.pattern}</td></tr>)}</tbody></table>
        </div></>}
      {scope === 'aidc' && <><h3>设施侧的输入（都是假设）</h3>
        <table className="wb-t"><thead><tr><th>层</th><th>设备</th><th>数量</th><th>故障</th><th>单台多久一遇</th><th>冗余接住</th><th>接不住时影响</th><th>修复</th><th>一次折合任务停</th><th>冗余方式</th></tr></thead>
          <tbody>{FACILITY.map((f) => <tr key={f.id}><td>{FACILITY_GROUPS.find((g) => g.id === f.group)!.layer} {FACILITY_GROUPS.find((g) => g.id === f.group)!.name}</td><td>{f.name}</td><td>{num(f.units, 0)}</td><td>{f.fault}</td><td>{f.mtbfYears} 年</td><td>{pct(f.absorbed, 1)}</td><td>{f.blast}</td><td>{f.repairHours} 小时</td><td>{dur(eqHours(f))}</td><td className="rl-n">{f.redundancy}</td></tr>)}</tbody></table></>}
      <h3>系统目标</h3>
      <p className="wb-note">目标随规模换算：{model.scenario.targetCurve.map((p) => `${num(p.cards / 10000, 0)} 万卡 ${pct(p.target, 1)}`).join('，')}；当前规模取 {pct(T)}。一周 168 小时里最多损失 {num(a.allocation.lossHours, 2)} 小时，其中检查点等公共开销 {num(a.allocation.overheadLossHours, 2)} 小时，留给故障的是 {num(a.allocation.failureLossHours, 2)} 小时。</p>
      <h3>分到各模块（{R.allocationMethodInfo[a.allocation.method].name}）</h3>
      <p className="wb-note">{R.allocationMethodInfo[a.allocation.method].summary} 每个模块的预算可以用两种等价的方式达成：把故障次数压到上限以内，或者把单次损失压到上限以内。</p>
      <table className="wb-t"><thead><tr><th>模块</th><th>目标可用度</th><th>每周损失预算（小时）</th><th>占比</th><th>故障次数上限（次/周）</th><th>或 MTBF 至少</th><th>或单次损失至多</th></tr></thead>
        <tbody>{groupsInOrder.flatMap((g) => [<tr key={g.id} className="rl-g"><td>{g.name}</td><td>{av(a.allocation.groups.find((x) => x.id === g.id)!.availability)}</td><td>{num(a.allocation.groups.find((x) => x.id === g.id)!.lossHours, 3)}</td><td>{pct(a.allocation.groups.find((x) => x.id === g.id)!.weight, 1)}</td><td colSpan={3} /></tr>,
          ...a.allocation.modules.filter((m) => m.groupId === g.id).map((m) => <tr key={m.id}><td>　{m.name}{m.pinned ? '（单独指定）' : ''}</td><td>{av(m.availability)}</td><td>{num(m.lossHours, 3)}</td><td>{pct(m.weight, 1)}</td><td>{num(m.maxEventsPerWeek, (m.maxEventsPerWeek ?? 9) < 1 ? 3 : 1)}</td><td>{dur(m.minMtbfHours)}</td><td>{dur(m.maxMttrHours)}</td></tr>)])}</tbody></table>
    </>}

    {step === 'assess' && <>
      <h3>现状（不加任何措施）</h3>
      <p className="wb-note">每周打断任务 {num(S.eventsPerWeek, 1)} 次，平均 {dur(S.mtbfHours)} 一次；每次等效损失 {dur(S.mttrHours)}；一周损失 {num(S.lossHoursPerWeek, 1)} 小时（故障 {num(S.failureLossHoursPerWeek, 1)} + 公共开销 {num(S.overheadLossHours, 1)}）。{S.slowRatePerWeek > 0 ? `另有亚健康 ${num(S.slowRatePerWeek, 1)} 次/周，不打断任务，按性能下降折算。` : ''}</p>
      <table className="wb-t"><thead><tr><th>模块</th><th>现状可用度</th><th>目标</th><th>故障（次/周）</th><th>单次等效损失</th><th>每周损失（小时）</th><th>预算（小时）</th><th>差距</th></tr></thead><tbody>{modRows('baseline')}</tbody></table>
      <Mix model={model} params={R.applyMeasures(model, new Set())} title="现状：故障是靠哪种方式恢复的" />
      <h3>故障模式</h3>
      <table className="wb-t"><thead><tr><th>故障模式</th><th>模块</th><th>类型</th><th>FIT / 个</th><th>次/周</th><th>单次等效损失</th><th>每周损失（小时）</th><th>占全部损失</th></tr></thead>
        <tbody>{a.baseline.modules.flatMap((m) => m.modes).sort((x, y) => y.lossHoursPerWeek - x.lossHoursPerWeek).map((x) => <tr key={x.id} title={model.modes.find((q) => q.id === x.id)?.evidence}><td>{x.name}</td><td>{a.baseline.modules.find((m) => m.id === x.moduleId)!.name}</td><td>{KIND[x.kind]}</td><td>{num(x.fit, 0)}</td><td>{num(x.ratePerWeek, x.ratePerWeek < 1 ? 3 : 1)}</td><td>{dur(x.mttrHours)}</td><td>{num(x.lossHoursPerWeek, 3)}</td>
          <td className="barcell"><i style={{ width: `${Math.min(100, x.share * 100)}%` }} />{pct(x.share, 1)}</td></tr>)}</tbody></table>
      <p className="wb-note">鼠标停在一行上能看到这个故障率的依据。</p>
    </>}

    {step === 'design' && <>
      <h3>从现状到设计后</h3>
      <svg viewBox="0 0 1000 150" className="wb-chart ar-svg">{(() => { const lo = Math.min(S.availability, 0.4), sx = (v: number) => 150 + ((v - lo) / (1 - lo)) * 820;
        const rows: [string, number, string][] = [['现状', S.availability, '#8a949e'], ['+ 组件级高可用', mid.availability, '#d99a00'], ['+ 系统级高可用机制', D.availability, '#1a6fe0']];
        return <>{rows.map(([n, v, c], i) => <g key={n}><text x={140} y={32 + i * 36} textAnchor="end" className="rl-s">{n}</text><rect x={150} y={18 + i * 36} width={sx(v) - 150} height={22} fill={c} rx={3} /><text x={sx(v) + 6} y={34 + i * 36} className="rl-t">{pct(v)}{i ? `（+${((v - rows[i - 1][1]) * 100).toFixed(2)} 个百分点）` : ''}</text></g>)}
          <line x1={sx(T)} y1={8} x2={sx(T)} y2={124} stroke="#b3261e" strokeDasharray="5 3" /><text x={sx(T)} y={140} textAnchor="middle" className="rl-s" fill="#b3261e">目标 {pct(T)}</text></>; })()}</svg>
      <p className="wb-note">{a.recommendation.kind === 'short' ? `按现有措施库全部做到位，最高到 ${pct(a.recommendation.ceiling)}，离目标还差 ${pct(a.recommendation.shortfall)}：全部故障次数或全部单次损失还要再降 ${pct(a.recommendation.furtherReduction, 0)}。` : `当前方案${D.availability >= T ? '达标' : '未达标'}。`}
        {a.recommendation.add.length > 0 && ` 建议补的措施：${a.recommendation.add.map((id) => model.measures.find((m) => m.id === id)?.name).join('、')}。`}
        {a.recommendation.removable.length > 0 && ` 去掉后仍达标的：${a.recommendation.removable.map((id) => model.measures.find((m) => m.id === id)?.name).join('、')}。`}</p>
      <h3>措施（勾选即时重算）</h3>
      <table className="wb-t"><thead><tr><th>用</th><th>措施</th><th>针对的故障</th><th>改什么</th><th>只做这一项</th><th>分摊到的贡献</th></tr></thead>
        <tbody>{R.measureLayers.flatMap((ly) => [<tr key={ly} className="rl-g"><td colSpan={6}>{R.measureLayerNames[ly]}（{ly === 'component' ? '降故障次数' : '缩短单次损失'}）</td></tr>,
          ...model.measures.filter((m) => R.layerOf(m.category) === ly).map((m) => { const c = a.contributions.items.find((x) => x.id === m.id);
            return <tr key={m.id} title={m.rationale} className={m.enabled ? '' : 'rl-off'}><td><input type="checkbox" checked={m.enabled} onChange={(e) => { setFlip({ ...flip, [m.id]: e.target.checked }); setVer(null); }} /></td><td>{m.name}</td>
              <td className="rl-n">{m.modeIds.map((id) => model.modes.find((q) => q.id === id)?.name).filter(Boolean).slice(0, 4).join('、')}{m.modeIds.length > 4 ? ` 等 ${m.modeIds.length} 种` : ''}</td>
              <td className="rl-n">{m.effects.map((e) => `${(R.paramNamesOf(model) as Record<string, string>)[e.param] ?? e.param} ${e.op === 'reduce' ? '降 ' + pct(e.value, 0) : e.op === 'set' ? '→ ' + (R.isRatioParam(e.param) ? pct(e.value, 1) : dur(e.value)) : e.op === 'add' ? '加 ' + num(e.value, 3) : '减 ' + dur(e.value)}`).join('；')}</td>
              <td>{c ? `+${(c.standalone * 100).toFixed(2)}` : '—'}</td><td>{c && m.enabled ? `+${(c.shapley * 100).toFixed(2)}` : '—'}</td></tr>; })])}</tbody></table>
      <p className="wb-note">后两列的单位是百分点。“只做这一项”是在现状上单独加它的提升；“分摊到的贡献”是已启用的措施一起做时按 Shapley 分到每一项的份额{a.contributions.exact ? '' : '（抽样估计）'}。鼠标停在一行上能看到措施的说明和依据。已启用 {onIds.size} 项，共 {model.measures.length} 项。</p>
      <Mix model={model} params={R.applyMeasures(model)} title="设计后：故障是靠哪种方式恢复的" />
      <h3>设计后各模块对照预算</h3>
      <table className="wb-t"><thead><tr><th>模块</th><th>设计后可用度</th><th>目标</th><th>故障（次/周）</th><th>单次等效损失</th><th>每周损失（小时）</th><th>预算（小时）</th><th>差距</th></tr></thead><tbody>{modRows('design')}</tbody></table>
    </>}

    {step === 'verify' && <>
      <h3>独立仿真验证</h3>
      <p className="wb-note">前三步是解析公式算的。这一步用离散事件仿真逐次模拟故障和恢复阶梯（和解析公式是两套代码），看两边是否对得上，并给出每周可用度的分布。要求 {pct(model.scenario.passRatio, 0)} 的周达到目标。</p>
      <div className="wb-acts"><button onClick={() => setVer({ key, r: R.verify(model, { trials: 2000, seed: 20261229 }) })}>运行仿真（2000 周）</button></div>
      {ver && ver.key === key && (() => { const r = ver.r, d = r.design, max = Math.max(...d.histogram.map((h) => h.count)), lo = d.histogram[0].from, hi = d.histogram[d.histogram.length - 1].to, sx = (v: number) => 40 + ((v - lo) / (hi - lo)) * 920;
        return <>
          <div className="wb-cards">
            <div><b>结论</b><em className={r.verdict === 'pass' ? 'rl-ok' : r.verdict === 'warn' ? 'rl-near' : 'rl-bad'}>{r.verdict === 'pass' ? '通过' : r.verdict === 'warn' ? '有保留' : '未通过'}</em><span>目标 {pct(r.target)}</span></div>
            <div><b>仿真均值</b><em>{pct(d.mean)}</em><span>95% 置信区间 {pct(d.interval[0])} ~ {pct(d.interval[1])}；解析值 {pct(r.analytic.design)}</span></div>
            <div><b>达标的周</b><em>{pct(d.passRatio, 1)}</em><span>要求 {pct(model.scenario.passRatio, 0)}</span></div>
            <div><b>分布</b><em>{pct(d.p50)}</em><span>中位数；5% 分位 {pct(d.p05)}，95% 分位 {pct(d.p95)}</span></div>
          </div>
          <svg viewBox="0 0 1000 190" className="wb-chart ar-svg">{d.histogram.map((h, i) => <rect key={i} x={sx(h.from)} y={150 - (h.count / max) * 130} width={Math.max(1, sx(h.to) - sx(h.from) - 1)} height={(h.count / max) * 130} fill="#1a6fe0" />)}
            {r.target >= lo && r.target <= hi && <><line x1={sx(r.target)} y1={10} x2={sx(r.target)} y2={150} stroke="#b3261e" strokeDasharray="5 3" /><text x={sx(r.target)} y={20} textAnchor="middle" className="rl-s" fill="#b3261e">目标</text></>}
            <text x={40} y={170} className="rl-s">{pct(lo)}</text><text x={960} y={170} textAnchor="end" className="rl-s">{pct(hi)}</text><text x={500} y={184} textAnchor="middle" className="rl-s">每周可用度的分布（主体部分；左侧另有 {d.histogramTail} 周在图外，是出了大故障的周）</text></svg>
          <table className="wb-t"><thead><tr><th>检查项</th><th>结果</th><th>说明</th></tr></thead><tbody>{r.checks.map((c) => <tr key={c.id}><td>{c.title}</td><td className={c.state === 'pass' ? 'rl-ok' : c.state === 'warn' ? 'rl-near' : 'rl-bad'}>{c.state === 'pass' ? '通过' : c.state === 'warn' ? '有保留' : '未通过'}</td><td className="rl-n">{c.detail}</td></tr>)}</tbody></table>
          <h3>各模块：仿真损失对照预算</h3>
          <table className="wb-t"><thead><tr><th>模块</th><th>仿真损失（小时/周）</th><th>解析值</th><th>预算</th><th>结果</th></tr></thead><tbody>{r.modules.map((m) => <tr key={m.id}><td>{m.name}</td><td>{num(m.simulatedLossHours, 3)} ± {num(m.standardError, 3)}</td><td>{num(m.analyticLossHours, 3)}</td><td>{num(m.budgetHours, 3)}</td><td className={m.withinBudget ? 'rl-ok' : m.marginal ? 'rl-near' : 'rl-bad'}>{m.withinBudget ? '预算内' : m.marginal ? '在误差范围内' : '超预算'}</td></tr>)}</tbody></table>
        </>; })()}
    </>}
  </div>;
}
