// 可靠性四步：目标分解 → 评估 → 设计 → 验证。计算核心是从 ReMAP 迁入的（src/remap），这里只负责呈现。
// scope = compute：计算侧，ReMAP 的“组网口径”原样搬过来，可以换典型组网和万卡档位。
// scope = aidc：整座 AIDC，从外电到卡一层层拆开。设施侧的取值来自设施可靠性数据表（src/data/field-data.ts：公开文献 / 换算 / 假设），每个数旁边挂出处角标。
import { useMemo, useState } from 'react';
import { GEN1, GEN2, backupRelay, heatDay, DRY } from '../../model/generation.ts';
import * as R from '../../remap/index';
import { CAMPUS } from '../../model/campus.ts';
import { aidcScenario, facilityOf, facilityGroupsOf, facilityLoss, facilityMeasures, provenanceOf, GEN2_RISKS, LOGISTICS_HOURS, presetOf, eqHours, layerOfGroup, type GenId, type FacilitySpec } from '../../remap/aidc-scenario';
import { citeOf, recoveryOf } from '../../data/field-data.ts';
import { genNow } from '../shell/scene-switch.ts';
import { ImpactStrip } from '../stage/ImpactTab.tsx';
import { Cite } from './Cite.tsx';

type Scope = 'compute' | 'aidc';
const STEPS = [['alloc', '1 目标分解'], ['assess', '2 评估（现状）'], ['design', '3 设计'], ['verify', '4 验证'], ['gens', '5 两代对比与下一代风险']] as const;
type Step = (typeof STEPS)[number][0];
const pct = (v: number, d = 2) => (v * 100).toFixed(d) + '%';
/** 可用度接近 1 时多给几位，否则都显示成 100%。 */
const av = (v: number) => (v > 0.99995 ? (v * 100).toFixed(4) + '%' : v > 0.999 ? (v * 100).toFixed(3) + '%' : pct(v));
const num = (v: number | null | undefined, d = 2) => (v == null || !isFinite(v) ? '—' : Math.abs(v) >= 1000 ? Math.round(v).toLocaleString() : v.toFixed(d));
const dur = (h: number | null | undefined) => (h == null || !isFinite(h) ? '—' : h >= 48 ? `${num(h / 24, 1)} 天` : h >= 1 ? `${num(h, 1)} 小时` : h >= 1 / 60 ? `${num(h * 60, 1)} 分钟` : `${num(h * 3600, 0)} 秒`);
const LV_COL: Record<string, string> = { quiet: '#127a3d', replay: '#3f9a72', process: '#1a6fe0', elastic: '#7c5cd6', restart: '#d99a00', manual: '#b3261e' };
const KIND: Record<string, string> = { hard: '中断', slow: '亚健康', sdc: '静默' };
const DRAWING_SRC = '华为公开的《3D数据中心概要设计图库》强电、暖通动力两册，读图记录见 docs/design/14；只抽查了三处，没有全部复核';
const yearsText = (v: number) => (v >= 100 ? `${Math.round(v).toLocaleString('en-US')} 年` : v >= 10 ? `${v.toFixed(1)} 年` : `${+v.toFixed(2)} 年`);
/** 设施项的三个数各自的出处：故障率、冗余接住的比例、修复时间。数据表里有对应行的，把那一行的文献和说明带上。 */
const rateCite = (f: FacilitySpec) => <Cite level={f.level} text={`${f.rateNote}${f.field ? `。数据表：${citeOf(f.field)}` : ''}`} />;
const absorbCite = (f: FacilitySpec) => <Cite level={f.absorbLevel} text={`${f.absorbNote}${f.absorbField ? `。数据表：${citeOf(f.absorbField)}` : ''}`} />;
const repairCite = (f: FacilitySpec) => <Cite level={f.repairLevel} text={f.repairNote} />;
const unitCite = (f: FacilitySpec) => <Cite level={f.basis === 'drawing' ? 'drawing' : 'assumed'} text={f.basis === 'drawing' ? `台数和分区读自图纸：${DRAWING_SRC}` : '图纸上没有或定不了，台数和分区是本项目的假设'} />;

/** 设施侧的输入表：每一项的台数、故障率、冗余接住的比例、修复时间，各挂一个出处角标。 */
function FacTable({ gen, rows }: { gen: GenId; rows: FacilitySpec[] }) {
  const G = facilityGroupsOf(gen), c = recoveryOf('cooling'), pw = recoveryOf('power');
  const n = (k: 'level' | 'absorbLevel' | 'repairLevel') => rows.filter((f) => f[k] !== 'assumed').length;
  return <>
    <p className="wb-note">每个数旁边的小角标是它的来历，点开或悬停能看到出处：<Cite level="drawing" text={DRAWING_SRC} /> 图纸　<Cite level="original" text="公开文献，原文里看到的数" /> 公开文献　<Cite level="secondary" text="公开文献，只看到转引" /> 转引　<Cite level="derived" text="由公开数据换算，换算方法写在说明里" /> 换算　<Cite level="assumed" text="没有查到公开数据，本项目的假设" /> 假设　<Cite level="user" text="用户提供的现网数据（data/field-data.override.json）" /> 现网数据。
      这 {rows.length} 项里，故障率有公开出处或由公开数据换算的 {n('level')} 项，冗余接住的比例能由公开的按需失败概率推出来的 {n('absorbLevel')} 项，修复时间有公开出处的 {n('repairLevel')} 项；其余是假设{gen === 'gen2' ? '（下一代的新形态设备没有长期运行数据，都是假设）' : ''}。
      公开数据主要是美军 PREP 数据库和美国核电站的统计，不是数据中心专有的，更不是芜湖现场的数，全部出处见“整体 → 来源清单”。</p>
    <p className="wb-note">台数和分区：标图纸角标的是从图上读或数出来的（只抽查了三处，没有全部复核）{gen === 'gen2' ? '；下一代图纸里没有，是沿用图纸的分区、换成下一代设备的推演' : ''}。图纸一栋楼 52 个供电单元，这里按一个供电单元带一个超节点处理。
      修复时间 = 公开数据的修理时间 + 到场和备件等待 {LOGISTICS_HOURS} 小时（假设；公开数据只含修理）。对照公开的事故复盘：制冷类事故设施恢复 {c ? `${c.min} ~ ${c.max} 小时、中位数 ${c.median} 小时（${c.n} 例）` : '—'}，供电类 {pw ? `${pw.min} ~ ${pw.max} 小时（${pw.n} 例）` : '—'}；复盘里多数是把冗余设备重新起动起来，这里是换件，所以更长。
      冗余接住的比例由按需失败概率推出来的，只算了单台设备这一次动作失败，是下限：公开复盘里备用设备没接上，多数是群控逻辑、共用管路、并机控制这类共因，没有公开的概率数据，没有算进去。</p>
    <table className="wb-t"><thead><tr><th>层</th><th>设备</th><th>数量</th><th>故障</th><th>单台多久一遇</th><th>冗余接住</th><th>接不住时影响</th><th>修复</th><th>一次折合任务停</th><th>冗余方式</th></tr></thead>
      <tbody>{rows.map((f) => { const g = G.find((x) => x.id === f.group)!; return <tr key={f.id} title={provenanceOf(f)}><td>{g.layer} {g.name}</td><td>{f.name}{f.novel ? ' ●' : ''}</td><td>{num(f.units, 0)}{unitCite(f)}</td><td>{f.fault}</td>
        <td>{yearsText(f.mtbfYears)}{rateCite(f)}</td><td>{pct(f.absorbed, f.absorbed > 0.999 && f.absorbed < 1 ? 2 : 1)}{absorbCite(f)}</td><td>{f.blast}</td><td>{dur(f.repairHours)}{repairCite(f)}</td><td>{dur(eqHours(f))}</td><td className="rl-n">{f.unitNote}。{f.redundancy}</td></tr>; })}</tbody></table>
    {gen === 'gen2' && <p className="wb-note">● = 新形态设备，没有长期运行数据，取值比成熟设备更不可靠。口径：园区规模、超节点和计算侧不变，只换设施；机柜按 600 kW 算，一个超节点 4 台计算柜、每柜 256 卡。</p>}
  </>;
}

function Mix({ model, params, title }: { model: R.CoreModel; params: ReturnType<typeof R.applyMeasures>; title: string }) {
  const mix = R.recoveryMix(model, params), names = R.levelNamesOf(model) as Record<string, string>;
  let x = 0;
  return <div className="rl-box"><h4>{title}</h4>
    <svg viewBox="0 0 1000 34" className="rl-bar" preserveAspectRatio="none">{mix.levels.map((l) => { const w = l.share * 1000, r = <rect key={l.level} x={x} y={2} width={Math.max(0, w)} height={30} fill={LV_COL[l.level]}><title>{`${l.level === 'quiet' ? R.quietName : names[l.level]} ${pct(l.share, 1)}`}</title></rect>; x += w; return r; })}</svg>
    <table className="wb-t"><thead><tr><th>恢复方式</th><th>占故障次数</th><th>占损失</th><th>平均一次多久</th></tr></thead>
      <tbody>{mix.levels.map((l) => <tr key={l.level}><td><i className="rl-dot" style={{ background: LV_COL[l.level] }} />{l.level === 'quiet' ? R.quietName : names[l.level]}</td><td>{pct(l.share, 1)}</td><td>{pct(l.lossShare, 1)}</td><td>{dur(l.mttrHours)}</td></tr>)}</tbody></table>
  </div>;
}

function Onion({ a, model, gen }: { a: R.Analysis; model: R.CoreModel; gen: GenId }) {
  const FACILITY_GROUPS = facilityGroupsOf(gen), g2 = gen === 'gen2';
  const grp = (id: string) => ({ b: a.baseline.groups.find((g) => g.id === id)!, d: a.design.groups.find((g) => g.id === id)!, t: a.allocation.groups.find((g) => g.id === id)! });
  const it = model.groups.filter((g) => layerOfGroup(g.id) === 5);
  const itLoad = (k: 'baseline' | 'design') => it.reduce((s, g) => s + a[k].groups.find((x) => x.id === g.id)!.load, 0);
  const box = (x: number, y: number, w: number, h: number, name: string, sub: string, col: string, lines: string[]) => <g>
    <rect x={x} y={y} width={w} height={h} rx={8} fill="#fff" stroke={col} strokeWidth={1.6} />
    <text x={x + 12} y={y + 20} className="rl-h" fill={col}>{name}</text>{sub.length <= 16 && <text x={x + w - 12} y={y + 20} textAnchor="end" className="rl-s">{sub}</text>}
    {/* 说明太长时另起一行，放不下的截断，完整的在悬停提示里 */}
    {sub.length > 16 && <text x={x + 12} y={y + 40 + lines.length * 16} className="rl-n" fontSize={10.5} fill="#6b7580"><title>{sub}</title>{sub.length > Math.floor(w / 9) ? `${sub.slice(0, Math.floor(w / 9) - 1)}…` : sub}</text>}
    {lines.map((t, i) => <text key={i} x={x + 12} y={y + 40 + i * 16} className="rl-s">{t}</text>)}
  </g>;
  const line = (id: string) => { const g = grp(id); return [`现状 ${av(g.b.availability)} → 设计后 ${av(g.d.availability)}`, `目标 ${av(g.t.availability)} · 每周损失 ${num(g.d.lossHoursPerWeek, 3)} 小时`]; };
  const W = 1180;
  return <svg viewBox={`0 0 ${W} 470`} className="wb-chart ar-svg">
    <rect x={6} y={6} width={W - 12} height={458} rx={12} fill="#f6f8fa" stroke="#5b6570" strokeWidth={1.6} />
    <text x={22} y={30} className="rl-h">整座 AIDC（{g2 ? '下一代设施' : '当前一代设施'}）· {num(model.scenario.cards, 0)} 卡</text>
    <text x={W - 22} y={30} textAnchor="end" className="rl-s">目标 {pct(model.scenario.target)} · 现状 {pct(a.baseline.system.availability)} → 设计后 {pct(a.design.system.availability)}</text>
    {box(22, 44, 360, 84, '① 园区外电', FACILITY_GROUPS[0].note, '#8a6d00', line('fac-grid'))}
    {box(400, 44, 360, 84, '② 后备电源', FACILITY_GROUPS[1].note, '#8a6d00', line('fac-backup'))}
    <rect x={22} y={140} width={W - 44} height={312} rx={10} fill="#fff" stroke="#8a949e" strokeDasharray="6 4" />
    <text x={36} y={162} className="rl-h">机房楼 → {CAMPUS.zoneWord}（{CAMPUS.groups * CAMPUS.buildingsPerGroup * CAMPUS.podsPerBuilding} 个，各自独立的冷源；供电按超节点分）</text>
    {box(36, 174, 350, 84, '③ 供电单元', g2 ? '800V 直流 · 2N · 侧柜备电' : '2N', '#d99a00', line('fac-power'))}
    {box(400, 174, 350, 84, '④ 冷却', g2 ? '空冷岛 N+1 + 补冷 + 蓄冷罐' : 'N+1（图纸上没有蓄冷罐）', '#1490d6', line('fac-cooling'))}
    <rect x={36} y={270} width={W - 72} height={170} rx={8} fill="#f3f7ff" stroke="#1a6fe0" strokeWidth={1.6} />
    <text x={48} y={292} className="rl-h" fill="#1a6fe0">⑤ 计算侧（超节点 → 计算柜 → 节点 → 卡）</text>
    <text x={W - 48} y={292} textAnchor="end" className="rl-s">现状 {av(1 / (1 + itLoad('baseline')))} → 设计后 {av(1 / (1 + itLoad('design')))}（详见“可靠性·计算侧”）</text>
    {it.map((g, i) => { const w = (W - 96 - (it.length - 1) * 10) / it.length; return <g key={g.id}>{box(48 + i * (w + 10), 304, w, 124, g.name, '', '#1a6fe0', [...line(g.id), model.modules.filter((m) => m.groupId === g.id).map((m) => m.name).join('、').slice(0, 26)])}</g>; })}
    <text x={780} y={70} className="rl-s">从外到内：越靠外，一次故障波及的范围越大、发生得越少；</text>
    <text x={780} y={88} className="rl-s">越靠内，单次影响小、次数多。损失主要在最内层。</text>
    <text x={780} y={112} className="rl-s">设施侧取值：公开文献、由它换算，或假设；没有现场实测。</text>
    <text x={780} y={200} className="rl-s">冗余接住的故障不打断任务，不计入故障次数；</text>
    <text x={780} y={218} className="rl-s">接不住的按“任务级恢复 10 分钟 + 受影响部分的产能”折算。</text>
  </svg>;
}

/** view：summary 只给结论和分层拆解；steps 是四步；facility 只看设施侧的几组（供电或制冷）；gens 是两代对比和下一代风险。gen 固定代际（不给就是当前一代）。 */
export function RelTab({ scope, view = 'steps', gen: fixedGen = 'gen1', groups }: { scope: Scope; view?: 'summary' | 'steps' | 'facility' | 'gens'; gen?: GenId; groups?: string[] }) {
  const [preset, setPreset] = useState('atlas950'), [tiers, setTiers] = useState(50), [step0, setStep] = useState<Step>('alloc');
  const step: Step | null = view === 'gens' ? 'gens' : view === 'steps' ? step0 : null;
  const [gen, setGen] = useState<GenId>(fixedGen); void setGen;
  const inGroups = (g: string) => !groups || groups.includes(g);
  const [aPreset, setAPreset] = useState<Record<GenId, string>>({ gen1: presetOf('gen1'), gen2: presetOf('gen2') });
  const FACILITY = facilityOf(gen), facById = new Map(FACILITY.map((f) => [f.id, f]));
  const [flip, setFlip] = useState<Record<string, boolean>>({}), [ver, setVer] = useState<{ key: string; r: R.VerificationResult } | null>(null);
  const base = useMemo(() => (scope === 'aidc' ? aidcScenario(gen, aPreset[gen]) : R.topologyScenario(preset, tiers)), [scope, preset, tiers, gen, aPreset]);
  const model = useMemo(() => ({ ...base, measures: base.measures.map((m) => (m.id in flip ? { ...m, enabled: flip[m.id] } : m)) }) as R.CoreModel, [base, flip]);
  const a = useMemo(() => R.analyze(model), [model]);
  const names = R.levelNamesOf(model) as Record<string, string>;
  const S = a.baseline.system, D = a.design.system, T = model.scenario.target, key = a.hash;
  const onIds = new Set(model.measures.filter((m) => m.enabled).map((m) => m.id));
  const compOnly = new Set(model.measures.filter((m) => m.enabled && R.layerOf(m.category) === 'component').map((m) => m.id));
  const mid = useMemo(() => R.assess(model, R.applyMeasures(model, compOnly)).system, [model]);   // 只做组件级
  const counts = model.topology ? R.topologyCounts(model.topology) : null;
  const groupsInOrder = [...model.groups].filter((g) => inGroups(g.id)).sort((x, y) => layerOfGroup(x.id) - layerOfGroup(y.id));
  const modRows = (k: 'baseline' | 'design') => groupsInOrder.flatMap((g) => {
    const gaps = (k === 'baseline' ? a.baselineGaps : a.designGaps).filter((x) => x.groupId === g.id);
    return [<tr key={`g-${g.id}`} className="rl-g"><td colSpan={8}>{scope === 'aidc' && layerOfGroup(g.id) < 5 ? `第 ${layerOfGroup(g.id)} 层 · ` : scope === 'aidc' ? '第 5 层 · 计算侧 · ' : ''}{g.name}</td></tr>,
      ...gaps.map((x) => { const m = a[k].modules.find((y) => y.id === x.id)!; return <tr key={x.id}><td>{x.name}</td><td>{av(x.availability)}</td><td>{av(x.targetAvailability)}</td><td>{num(m.eventsPerWeek, m.eventsPerWeek < 1 ? 3 : 1)}</td><td>{dur(m.mttrHours)}</td>
        <td>{num(x.lossHours, 3)}</td><td>{num(x.budgetHours, 3)}</td><td className={x.status === 'met' ? 'rl-ok' : x.status === 'near' ? 'rl-near' : 'rl-bad'}>{x.status === 'met' ? '达标' : `超出 ${num(x.usage, 1)} 倍 · 先${x.suggestion === 'mttr' ? '缩短单次损失' : '降故障次数'}`}</td></tr>; })];
  });

  return <div className="wb-page ar rl">
    <h2>{view === 'facility' ? (groups!.includes('fac-cooling') ? '制冷的可靠性' : '供电的可靠性（外电、后备电源、供电单元）') : view === 'gens' ? '两代对比与下一代风险' : scope === 'aidc' ? `整座 AIDC 的可靠性${gen === 'gen2' ? '（下一代）' : ''}：从园区往里一层层拆` : '计算侧可靠性（ReMAP 组网口径）'}</h2>
    {scope==='aidc' && gen===genNow() && view!=='gens' && <ImpactStrip groups={groups}/>}
    <p className="wb-note">{scope === 'aidc'
      ? '计算侧用 ReMAP 的组网口径；设施侧按本项目的园区模型分四层补上。设施侧的故障率、修复时间、按需动作的失败概率取设施可靠性数据表：一部分有公开出处（美军 PREP 数据库、美国核电站的统计），一部分由公开数据换算，查不到的是假设，每个数旁边的角标写了来历。公开数据不是数据中心专有的，也不是芜湖现场的数，没有现场实测。'
      : '计算核心、故障库、措施库从 ReMAP（lzq0927/remap，main 分支）原样迁入，这里换成本项目的呈现方式。业界组网只换结构，故障率用同一套，不是各家实测值；标了“反推”“假设”的输入见每项的说明。'}</p>
    {scope === 'compute' && <div className="wb-acts rl-pick">
      <label className="wb-sel">典型组网<select value={preset} onChange={(e) => { setPreset(e.target.value); setFlip({}); }}>{R.topologyFamilies.map((f) => <optgroup key={f} label={R.topologyFamilyNames[f]}>{R.topologyPresets.filter((p) => p.family === f).map((p) => <option key={p.preset} value={p.preset}>{p.name}</option>)}</optgroup>)}</select></label>
      <label className="wb-sel">规模<select value={tiers} onChange={(e) => { setTiers(+e.target.value); setFlip({}); }}>{R.topologyTiers.map((t) => <option key={t} value={t}>{t} 万卡档</option>)}</select></label>
    </div>}
    {view !== 'facility' && view !== 'gens' && <div className="wb-cards">
      <div><b>规模</b><em>{num(model.scenario.cards, 0)} 卡</em><span>{model.name}</span></div>
      <div><b>目标可用度</b><em>{pct(T)}</em><span>每周最多损失 {num(a.allocation.lossHours, 1)} 小时（168 小时里）</span></div>
      <div><b>现状</b><em className={S.availability >= T ? 'rl-ok' : 'rl-bad'}>{pct(S.availability)}</em><span>MTBF {dur(S.mtbfHours)} · 单次等效损失 {dur(S.mttrHours)}</span></div>
      <div><b>设计后</b><em className={D.availability >= T ? 'rl-ok' : 'rl-bad'}>{pct(D.availability)}</em><span>MTBF {dur(D.mtbfHours)} · 单次等效损失 {dur(D.mttrHours)} · {D.availability >= T ? '达标' : `差 ${pct(T - D.availability)}`}</span></div>
    </div>}
    {scope === 'aidc' && view !== 'facility' && view !== 'gens' && <><div className="wb-acts rl-pick"><span className="wb-note">设施架构：{gen === 'gen1' ? '当前一代（交流 + UPS，冷却塔 + 水力模块 + CDU，按华为公开图纸）' : '下一代（800V 直流 + 侧柜，TMU + 空冷岛）'}</span>
        <label className="wb-sel">集群组网和超节点<select value={aPreset[gen]} onChange={(e) => { setAPreset({ ...aPreset, [gen]: e.target.value }); setFlip({}); setVer(null); }}>{R.topologyPresets.map((p) => <option key={p.preset} value={p.preset}>{p.name}</option>)}</select></label></div>
      {gen === 'gen2' && <p className="wb-note">下一代的集群组网和超节点也会变（超节点换成 980）。980 超节点的规格没有查到公开资料，这里先用“72 卡 pod · 1152 卡超节点 · 全光互联”占位，可以在上面换成别的组网；拿到 980 的参数后再替换。园区按 12 栋机房楼、144 个 POD、576 个超节点排。</p>}
      <h3>分层拆解</h3><Onion a={a} model={model} gen={gen} /></>}
    {view === 'steps' && <div className="wb-acts rl-steps">{STEPS.filter(([id]) => id !== 'gens').map(([id, name]) => <button key={id} className={step === id ? 'on' : ''} onClick={() => setStep(id)}>{name}</button>)}</div>}

    {view === 'facility' && <>
      <h3>设施侧的输入</h3><FacTable gen={gen} rows={FACILITY.filter((f) => inGroups(f.group))} />
      <h3>现状：各模块对照预算</h3>
      <table className="wb-t"><thead><tr><th>模块</th><th>可用度</th><th>目标</th><th>故障（次/周）</th><th>单次等效损失</th><th>每周损失（小时）</th><th>预算（小时）</th><th>差距</th></tr></thead><tbody>{modRows('baseline')}</tbody></table>
      <h3>设计后：各模块对照预算</h3>
      <table className="wb-t"><thead><tr><th>模块</th><th>可用度</th><th>目标</th><th>故障（次/周）</th><th>单次等效损失</th><th>每周损失（小时）</th><th>预算（小时）</th><th>差距</th></tr></thead><tbody>{modRows('design')}</tbody></table>
      <p className="wb-note">预算怎么分、措施怎么选，在“分解”页签里看全貌；这里只列这一部分。</p>
    </>}

    {step === 'alloc' && <>
      {counts && model.topology && scope === 'compute' && <>
        <h3>系统组网</h3><p className="wb-note">{model.topology.layers}。每超节点 {num(counts.cardsPerSupernode, 0)} 卡，共 {num(model.topology.supernodes, 0)} 个超节点。{model.topology.note}</p>
        <div className="rl-two">
          <table className="wb-t"><thead><tr><th>部件</th><th>怎么配</th><th>每超节点</th><th>全集群</th><th>说明</th></tr></thead><tbody>{counts.parts.map((p) => <tr key={p.id}><td>{p.name}</td><td>{R.countBasisNames[p.per]} {p.count}</td><td>{num(p.perSupernode, 0)}</td><td>{num(p.total, 0)}</td><td className="rl-n">{p.note}</td></tr>)}</tbody></table>
          <table className="wb-t"><thead><tr><th>连接</th><th>介质</th><th>条数</th><th>全集群</th><th>冗余保护</th><th>怎么连</th></tr></thead><tbody>{counts.connections.map((c) => <tr key={c.id}><td>{c.name}</td><td>{R.linkMediumNames[c.medium]}</td><td>{R.countBasisNames[c.per]} {num(c.count, 0)}</td><td>{num(c.total, 0)}</td><td>{c.protected ? '有' : '无'}</td><td className="rl-n">{c.pattern}</td></tr>)}</tbody></table>
        </div></>}
      {scope === 'aidc' && <><h3>设施侧的输入</h3><FacTable gen={gen} rows={FACILITY.filter((f) => inGroups(f.group))} /></>}
      <h3>系统目标</h3>
      <p className="wb-note">目标随规模换算：{model.scenario.targetCurve.map((p) => `${num(p.cards / 10000, 0)} 万卡 ${pct(p.target, 1)}`).join('，')}；当前规模取 {pct(T)}。一周 168 小时里最多损失 {num(a.allocation.lossHours, 2)} 小时，其中检查点等公共开销 {num(a.allocation.overheadLossHours, 2)} 小时，留给故障的是 {num(a.allocation.failureLossHours, 2)} 小时。</p>
      <h3>分到各模块（{R.allocationMethodInfo[a.allocation.method].name}）</h3>
      <p className="wb-note">{R.allocationMethodInfo[a.allocation.method].summary} 每个模块的预算可以用两种等价的方式达成：把故障次数压到上限以内，或者把单次损失压到上限以内。</p>
      <table className="wb-t"><thead><tr><th>模块</th><th>目标可用度</th><th>每周损失预算（小时）</th><th>占比</th><th>故障次数上限（次/周）</th><th>或 MTBF 至少</th><th>或单次损失至多</th></tr></thead>
        <tbody>{groupsInOrder.flatMap((g) => [<tr key={`g-${g.id}`} className="rl-g"><td>{g.name}</td><td>{av(a.allocation.groups.find((x) => x.id === g.id)!.availability)}</td><td>{num(a.allocation.groups.find((x) => x.id === g.id)!.lossHours, 3)}</td><td>{pct(a.allocation.groups.find((x) => x.id === g.id)!.weight, 1)}</td><td colSpan={3} /></tr>,
          ...a.allocation.modules.filter((m) => m.groupId === g.id).map((m) => <tr key={m.id}><td>　{m.name}{m.pinned ? '（单独指定）' : ''}</td><td>{av(m.availability)}</td><td>{num(m.lossHours, 3)}</td><td>{pct(m.weight, 1)}</td><td>{num(m.maxEventsPerWeek, (m.maxEventsPerWeek ?? 9) < 1 ? 3 : 1)}</td><td>{dur(m.minMtbfHours)}</td><td>{dur(m.maxMttrHours)}</td></tr>)])}</tbody></table>
    </>}

    {step === 'assess' && <>
      <h3>现状（不加任何措施）</h3>
      <p className="wb-note">每周打断任务 {num(S.eventsPerWeek, 1)} 次，平均 {dur(S.mtbfHours)} 一次；每次等效损失 {dur(S.mttrHours)}；一周损失 {num(S.lossHoursPerWeek, 1)} 小时（故障 {num(S.failureLossHoursPerWeek, 1)} + 公共开销 {num(S.overheadLossHours, 1)}）。{S.slowRatePerWeek > 0 ? `另有亚健康 ${num(S.slowRatePerWeek, 1)} 次/周，不打断任务，按性能下降折算。` : ''}</p>
      <table className="wb-t"><thead><tr><th>模块</th><th>现状可用度</th><th>目标</th><th>故障（次/周）</th><th>单次等效损失</th><th>每周损失（小时）</th><th>预算（小时）</th><th>差距</th></tr></thead><tbody>{modRows('baseline')}</tbody></table>
      <Mix model={model} params={R.applyMeasures(model, new Set())} title="现状：故障是靠哪种方式恢复的" />
      <h3>故障模式</h3>
      <table className="wb-t"><thead><tr><th>故障模式</th><th>模块</th><th>类型</th><th>FIT / 个</th><th>次/周</th><th>单次等效损失</th><th>每周损失（小时）</th><th>占全部损失</th></tr></thead>
        <tbody>{a.baseline.modules.flatMap((m) => m.modes).sort((x, y) => y.lossHoursPerWeek - x.lossHoursPerWeek).map((x) => <tr key={x.id} title={model.modes.find((q) => q.id === x.id)?.evidence}><td>{x.name}</td><td>{a.baseline.modules.find((m) => m.id === x.moduleId)!.name}</td><td>{KIND[x.kind]}</td><td>{num(x.fit, x.fit < 10 ? 2 : 0)}{(() => { const f = scope === 'aidc' ? facById.get(x.moduleId) : undefined, ev = model.modes.find((q) => q.id === x.id)?.evidence ?? '';
            return f ? <Cite level={f.level} text={`由“单台 ${yearsText(f.mtbfYears)}一遇”折成 FIT。${provenanceOf(f)}`} /> : <Cite level="remap" text={ev || 'ReMAP 故障事件库'} />; })()}</td><td>{num(x.ratePerWeek, x.ratePerWeek < 1 ? 3 : 1)}</td><td>{dur(x.mttrHours)}</td><td>{num(x.lossHoursPerWeek, 3)}</td>
          <td className="barcell"><i style={{ width: `${Math.min(100, x.share * 100)}%` }} />{pct(x.share, 1)}</td></tr>)}</tbody></table>
      <p className="wb-note">FIT 旁边的角标是这个故障率的来历（R = ReMAP 故障事件库{scope === 'aidc' ? '；设施各项是由数据表的“多久一遇”折成的 FIT，来历同设施输入表' : ''}）。鼠标停在一行上能看到完整的依据。</p>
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
            return <tr key={m.id} title={m.rationale} className={m.enabled ? '' : 'rl-off'}><td><input type="checkbox" checked={m.enabled} onChange={(e) => { setFlip({ ...flip, [m.id]: e.target.checked }); setVer(null); }} /></td><td>{m.name}{/^fac-/.test(m.id) ? <Cite level="assumed" text={`设施侧的措施，效果的取值是本项目的假设。${m.rationale}`} /> : <Cite level="remap" text={`ReMAP 措施库。${m.rationale ?? ''}`} />}</td>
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
    {step === 'gens' && (() => {
      const cases = [['按假设兑现', {}], ['新设备打折', { pessimistic: true }], ['冗余都只接住 90%', { absorbCap: 0.9 }]] as const;
      const L = (g: GenId, o: object) => facilityLoss(g, o), b1 = L('gen1', {}), b2 = L('gen2', {}), p2 = L('gen2', { pessimistic: true });
      const max = Math.max(...cases.flatMap(([, o]) => [L('gen1', o).hoursPerYear, L('gen2', o).hoursPerYear])), W = 1000, sx = (v: number) => 230 + (v / max) * 520;
      const top = (r: ReturnType<typeof facilityLoss>) => [...r.rows].sort((x, y) => y.hoursPerYear - x.hoursPerYear).slice(0, 7);
      const F1 = new Map(facilityOf('gen1').map((f) => [f.id, f])), F2 = new Map(facilityOf('gen2').map((f) => [f.id, f]));
      const src = (g: GenId, id: string) => { const f = (g === 'gen1' ? F1 : F2).get(id); return f ? <Cite level={f.level === 'assumed' || f.absorbLevel === 'assumed' ? 'assumed' : f.level} text={provenanceOf(f)} /> : null; };
      const tbl = (t: string, r: ReturnType<typeof facilityLoss>, g: GenId) => <div><h4>{t}：合计 {num(r.hoursPerYear, 2)} 小时/年，可用度 {(r.availability * 100).toFixed(3)}%</h4>
        <table className="wb-t"><thead><tr><th>设备</th><th>接不住（次/年）</th><th>波及</th><th>折合停机（小时/年）</th><th>占比</th></tr></thead>
          <tbody>{top(r).map((x) => <tr key={x.id}><td>{x.name}{x.novel ? ' ●' : ''}{src(g, x.id)}</td><td>{num(x.perYear, x.perYear < 1 ? 3 : 1)}</td><td>{x.blast}</td><td>{num(x.hoursPerYear, 2)}</td><td className="barcell"><i style={{ width: `${x.share * 100}%` }} />{pct(x.share, 0)}</td></tr>)}</tbody></table></div>;
      return <>
        <h3>两代设施侧对比（只算供电和制冷，假设计算侧不出故障）</h3>
        <p className="wb-note">折合整个任务停机的小时数，越小越好。“新设备打折”= 标 ● 的新形态设备故障次数翻倍、冗余接不住的比例变成 3 倍，用来看结论对假设有多敏感；当前一代没有 ● 设备，所以不变。</p>
        <svg viewBox={`0 0 ${W} ${cases.length * 74 + 14}`} className="wb-chart ar-svg">{cases.map(([n, o], i) => { const v1 = L('gen1', o).hoursPerYear, v2 = L('gen2', o).hoursPerYear, y = 10 + i * 74;
          return <g key={n}><text x={220} y={y + 34} textAnchor="end" className="rl-t">{n}</text>
            <rect x={230} y={y + 4} width={sx(v1) - 230} height={24} fill="#8a949e" rx={3} /><text x={sx(v1) + 6} y={y + 21} className="rl-s">当前一代 {num(v1, 2)} 小时/年</text>
            <rect x={230} y={y + 32} width={sx(v2) - 230} height={24} fill={v2 > v1 ? '#b3261e' : '#127a3d'} rx={3} /><text x={sx(v2) + 6} y={y + 49} className="rl-s">下一代 {num(v2, 2)} 小时/年（{v2 > v1 ? '多' : '少'} {pct(Math.abs(v2 - v1) / v1, 0)}）</text></g>; })}</svg>
        <p className="wb-note"><b>读法：</b>假设都兑现时，下一代设施侧损失比当前一代{b2.hoursPerYear < b1.hoursPerYear ? '少' : '多'} {pct(Math.abs(1 - b2.hoursPerYear / b1.hoursPerYear), 0)}，主要因为下一代的 TMU 假设能接住 {pct(F2.get('cool-tmu')!.absorbed, 0)}（当前一代按 {pct(F1.get('cool-cdu')!.absorbed, 0)}）<Cite level="assumed" text={`${F2.get('cool-tmu')!.absorbNote}；当前一代：${F1.get('cool-cdu')!.absorbNote}`} />。新设备打折以后，下一代{p2.hoursPerYear > b1.hoursPerYear ? '反而比当前一代多' : '仍比当前一代少'} {pct(Math.abs(p2.hoursPerYear / b1.hoursPerYear - 1), 0)}。也就是说，下一代好不好取决于新设备的实际表现，现在没有数据能下结论。
          两代排在最前面的两项（二次侧漏液、TMU）的关键取值都是假设：漏液率没有查到公开数据，TMU 的故障率是用泵、变频器、换热器的公开数据拼出来的，接住的比例是假设。成熟设备（变压器、UPS、水泵、冷却塔、母联）改用公开数据以后贡献都很小。两代的设施侧损失都远小于计算侧。</p>
        <div className="rl-two">{tbl('当前一代', b1, 'gen1')}{tbl('下一代（按假设兑现）', b2, 'gen2')}</div>
        <div className="rl-two"><div />{tbl('下一代（新设备打折）', p2, 'gen2')}</div>
        <p className="wb-note">设备名旁边的角标：故障率和接住比例里只要有一个是假设就标“设”，点开能看到两个数各自的来历。</p>
        <h3>两个会随条件变化的量</h3>
        <div className="rl-two">
          <div><h4>市电失压：备电撑得到柴发并上吗</h4>
            <table className="wb-t"><thead><tr><th>情形</th><th>柴发并上</th><th>当前一代（电池约 {Math.round(GEN1.backup.find((b) => b.id === 'bat')!.to / 60)} 分钟，假设）</th><th>下一代 · 有园区储能</th><th>下一代 · 没有储能</th><th>下一代 · 没有储能、电池剩七成</th></tr></thead>
              <tbody>{[0, 1, 3, 5, 6, 9].map((n) => { const cell = (r: ReturnType<typeof backupRelay>) => <td className={r.ok ? 'rl-ok' : 'rl-bad'}>{r.ok ? `撑得住，余 ${dur(r.margin / 3600)}` : `掉电，差 ${dur(-r.margin / 3600)}`}</td>;
                return <tr key={n}><td>{n === 0 ? '一次起机成功' : `起机失败 ${n} 次`}</td><td>{backupRelay(GEN1, { startFails: n }).gensAt} 秒</td>{cell(backupRelay(GEN1, { startFails: n }))}{cell(backupRelay(GEN2, { startFails: n }))}{cell(backupRelay(GEN2, { startFails: n, bess: false }))}{cell(backupRelay(GEN2, { startFails: n, bess: false, health: 0.7 }))}</tr>; })}</tbody></table>
            <p className="wb-note">每次起机并机按 {30} 秒。下一代靠 CBU（约 15 秒）和 BBU（约 3 分钟）接力，交接比当前一代多；没有园区储能时，能容忍的起机失败次数从 {backupRelay(GEN1).maxFails} 次降到 {backupRelay(GEN2, { bess: false }).maxFails} 次。各级撑多久是假设值。</p></div>
          <div><h4>高温天：空冷岛要降多少负载</h4>
            <table className="wb-t"><thead><tr><th>室外气温</th><th>当前一代</th><th>下一代 · 喷淋之后还要补冷</th><th>下一代 · 喷淋和补冷冷机都在：降载</th><th>下一代 · 喷淋没投上：降载</th><th>下一代 · 补冷冷机没起来：降载</th></tr></thead>
              <tbody>{[30, 32, 34, 36, 38, 40, 42, 44].map((t) => { const x = heatDay(GEN2, t), z = heatDay(GEN2, t, { sprayOK: false }), y = heatDay(GEN2, t, { trimOK: false }), cell = (v: number) => <td className={v > 0 ? 'rl-bad' : 'rl-ok'}>{v > 0 ? pct(v, 0) : '不降'}</td>; return <tr key={t}><td>{t} ℃</td><td>不降</td><td>{pct(x.need, 0)}</td>{cell(x.derate)}{cell(z.derate)}{cell(y.derate)}</tr>; })}</tbody></table>
            <p className="wb-note">假设：供水 {GEN2.supplyC} ℃，干冷器出水比室外高 {DRY.approachK} ℃，供回水温差 {DRY.loopDK} ℃（所以设计点是室外 {GEN2.supplyC - DRY.approachK} ℃）；超过设计点时绝热喷淋把进风温度降 {DRY.sprayK} ℃（空冷岛有没有喷淋没有查到公开资料）；补冷冷机 3 台能带 {pct(DRY.trimShare, 0)} 的负载（备用的第 4 台没有算）。事件仿真用的是同一组数，差的部分先由蓄冷罐顶一段时间，放空以后才表现为供水温度上升和机柜过温降频。当前一代是冷却塔 + 板换（图纸上没有冷机），这里不随气温降额（冷却塔受湿球温度的影响没有算）。高温是全园区同时发生的，不是 N+1 能解决的。</p></div>
        </div>
        <h3>下一代的风险点</h3>
        <p className="wb-note">“模型里对应的项”是可用度模型里量化了的部分，给出两种假设下每年接不住的次数；“没量化的”是只做了定性判断的部分。等级是按“后果有多大、现在有多不确定”给的判断，不是算出来的。</p>
        <table className="wb-t rl-risk"><thead><tr><th>等级</th><th>方面</th><th>风险点</th><th>变了什么</th><th>为什么是风险</th><th>模型里对应的项（次/年：按假设 → 打折）</th><th>没量化的</th><th>对策</th></tr></thead>
          <tbody>{[...GEN2_RISKS].sort((x, y) => '高中低'.indexOf(x.level) - '高中低'.indexOf(y.level)).map((k) => <tr key={k.id}><td className={k.level === '高' ? 'rl-bad' : k.level === '中' ? 'rl-near' : ''}><b>{k.level}</b></td><td>{k.area}</td><td><b>{k.title}</b></td><td className="rl-n">{k.change}</td><td className="rl-n">{k.why}</td>
            <td className="rl-n">{k.modeled.length ? k.modeled.map((id) => { const x = b2.rows.find((q) => q.id === id)!, y = p2.rows.find((q) => q.id === id)!; return <div key={id}>{x.name}：{num(x.perYear, x.perYear < 1 ? 3 : 1)} → {num(y.perYear, y.perYear < 1 ? 3 : 1)}，波及{x.blast}</div>; }) : '—'}</td><td className="rl-n">{k.gap}</td><td className="rl-n">{k.mitigation}</td></tr>)}</tbody></table>
        <h3>下一代可选的设施措施</h3>
        <table className="wb-t"><thead><tr><th>措施</th><th>默认</th><th>作用</th><th>启用后设施侧合计（小时/年）</th></tr></thead>
          <tbody>{facilityMeasures('gen2').map((m) => { const on = new Set(facilityMeasures('gen2').filter((q) => q.enabled || q.id === m.id).map((q) => q.id)); return <tr key={m.id}><td>{m.name}</td><td>{m.enabled ? '已启用' : '候选'}</td><td className="rl-n">{m.rationale}</td><td>{m.enabled ? '（已计入）' : `${num(L('gen2', { on }).hoursPerYear, 2)}；打折情形 ${num(L('gen2', { on, pessimistic: true }).hoursPerYear, 2)}`}</td></tr>; })}</tbody></table>
        <p className="wb-note">措施的效果都是假设。设备的取值：沿用的成熟设备取公开数据，新形态设备是假设，逐项的来历在“供电 / 制冷 → 可靠性”的设施输入表里；没有现场实测。</p>
      </>; })()}
  </div>;
}
