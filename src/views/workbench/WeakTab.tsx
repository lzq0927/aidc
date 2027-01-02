// 薄弱点排序：把“整座可靠性结论”里的损失拆到模块，从大到小排出来，回答“先改哪里”。
// 三张表：① 整座（计算 + 设施）按损失排；② 只看设施侧（假设计算侧不出故障）；③ 平均损失不大、但一次就吃掉大半窗口预算的少见事件。
// 数全部来自 src/remap：analyze(aidcScenario(gen)) 和 facilityLoss(gen)，这里只排序和排版，不另算数。
import { useMemo, useState } from 'react';
import { analyze } from '../../remap/index.ts';
import { genNow } from '../shell/scene-switch.ts';
import { ImpactStrip } from '../stage/ImpactTab.tsx';
import { facilityOf, facilityGroupsOf, aidcScenario, facilityLoss, layerOfGroup } from '../../remap/aidc-scenario.ts';
import { Cite } from './Cite.tsx';
import { setState, type Tab } from './store.ts';

const pct = (v: number, d = 1) => `${(v * 100).toFixed(d)}%`;
const share = (v: number) => (v > 0.999 && v < 1 ? '> 99.9%' : v >= 0.0995 ? pct(v, 0) : v >= 0.001 ? pct(v, 1) : v > 0 ? '< 0.1%' : '0');
const num = (v: number, d = 1) => v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
/** 小时数：大于 1 小时写小时，否则写分钟。 */
const dur = (h: number) => (h >= 1 ? `${num(h, h >= 10 ? 0 : 1)} 小时` : h * 60 >= 1 ? `${num(h * 60, h * 60 >= 10 ? 0 : 1)} 分钟` : h > 0 ? `${num(h * 3600, 0)} 秒` : '0');
/** 一年几次：不到一次写成“多少年一遇”。 */
const freq = (perYear: number) => (perYear >= 1 ? `每年 ${num(perYear, perYear >= 10 ? 0 : 1)} 次` : perYear > 0 ? `约 ${num(1 / perYear, 1 / perYear >= 10 ? 0 : 1)} 年一遇` : '不发生');
/** 每周几次：不到一次写成多久一次。 */
const perWeek = (w: number) => (w >= 1 ? `每周 ${num(w, w >= 10 ? 0 : 1)} 次` : w * 52 >= 1 ? `每年 ${num(w * 52, 1)} 次` : w > 0 ? `约 ${num(1 / (w * 52), 0)} 年一遇` : '不发生');
/** 模块属于哪个主页签下的哪个子页：设施四层去供电 / 制冷的可靠性页，其余去计算侧可靠性。 */
const pageOf = (groupId: string): [Tab, string] => (groupId === 'fac-cooling' ? ['crel', '制冷可靠性'] : groupId.startsWith('fac-') ? ['prel', '供电可靠性'] : ['relc', '计算侧可靠性']);
const LAYER_COLOR = ['', '#5b6570', '#8a6d1d', '#d99a00', '#1490d6', '#2b7fd9'];   // 设施四层 + 计算侧，和“指标分解”页的分层一致
const Bar = ({ v, max, color }: { v: number; max: number; color: string }) => <i className="wb-bar" style={{ width: `${Math.max(0.5, (v / max) * 100)}%`, background: color }} />;

export function WeakTab() {
  const gen=genNow(), FACILITY=facilityOf(gen), FACILITY_GROUPS=facilityGroupsOf(gen);
  const [phase, setPhase] = useState<'baseline' | 'design'>('baseline'), [all, setAll] = useState(false), [facSort, setFacSort] = useState<'loss' | 'blast'>('loss');
  const model = useMemo(() => aidcScenario(gen), [gen]), a = useMemo(() => analyze(model), [model]), fac = useMemo(() => facilityLoss(gen), [gen]);
  const groupName = (id: string) => model.groups.find((g) => g.id === id)?.name ?? id;
  const base = new Map(a.baseline.modules.map((m) => [m.id, m])), des = new Map(a.design.modules.map((m) => [m.id, m]));
  const ranked = [...a[phase].modules].sort((x, y) => y.lossHoursPerWeek - x.lossHoursPerWeek), shown = all ? ranked : ranked.slice(0, 12), rest = ranked.slice(shown.length);
  const maxLoss = Math.max(ranked[0]?.lossHoursPerWeek ?? 0, 1e-9);
  const facShare = (p: 'baseline' | 'design') => a[p].modules.filter((m) => m.groupId.startsWith('fac-')).reduce((s, m) => s + m.share, 0);
  const top = ranked[0], topFac = [...fac.rows].sort((x, y) => y.hoursPerYear - x.hoursPerYear)[0];
  const facRows = [...fac.rows].sort((x, y) => (facSort === 'loss' ? y.hoursPerYear - x.hoursPerYear : y.blastCards - x.blastCards || y.hoursPerYear - x.hoursPerYear)), maxFac = Math.max(...fac.rows.map((r) => r.hoursPerYear), 1e-9);
  const spec = new Map(FACILITY.map((f) => [f.id, f]));
  const rare = [...a.consequences].sort((x, y) => y.budgetShare - x.budgetShare);
  const go = (t: Tab) => setState({ tab: t });

  return <div className="wb-page rl wk">
    <h3 style={{ marginTop: 0 }}>薄弱点排序<Cite level="remap" text="整座口径：ReMAP 的解析模型（src/remap 的 analyze）算当前所选代际整座 AIDC。计算侧的失效率来自 ReMAP 组网口径；设施侧（供电、制冷）的台数按华为公开图纸，失效率、冗余接住的比例、修复时间是本项目的假设。没有现场实测。" /></h3>
    <p className="wb-note">{model.name}。“整座可靠性结论”给的是总数，这一页把损失拆到模块、从大到小排，回答“先改哪里”。排在前面不等于设备差，也可能只是数量多；每一行都可以点进对应的可靠性页看故障模式和措施。</p>

    <ImpactStrip/>
    <div className="wb-cards">
      <div><b>损失最大的模块（{phase === 'baseline' ? '不上措施' : '上措施后'}）</b><em className="sm">{top.name}</em><span>占故障损失的 {share(top.share)}，{perWeek(top.ratePerWeek)}，每次折合停 {dur(top.mttrHours)}</span></div>
      <div><b>计算侧和设施侧各占多少</b><em className="sm">计算侧 {share(1 - facShare(phase))} · 设施侧 {share(facShare(phase))}</em><span>设施侧 = 外电与中压、后备电源、供电单元、冷却四层；占比小是因为冗余接住了绝大部分故障</span></div>
      <div><b>设施侧最弱的一项</b><em className="sm">{topFac.name}</em><span>{freq(topFac.perYear)}冗余接不住，占设施侧损失的 {share(topFac.share)}；一次影响{topFac.blast}</span></div>
      <div><b>整座可用度</b><em className="sm">{pct(a.baseline.system.availability)} → {pct(a.design.system.availability)}</em><span>不上措施 → 上措施后；和“整座可靠性结论”页是同一次计算</span></div>
    </div>

    <h3>一、整座按损失排序</h3>
    <div className="wb-acts rl-pick">
      <button className={phase === 'baseline' ? 'on' : ''} onClick={() => setPhase('baseline')}>不上措施（基线）</button>
      <button className={phase === 'design' ? 'on' : ''} onClick={() => setPhase('design')}>上措施后（设计）</button>
      <span className="wb-note" style={{ margin: 0, alignSelf: 'center' }}>损失 = 故障次数 × 每次折合整个任务停多久；按每个日历周计。</span>
    </div>
    <div className="wb-scroll"><table className="wb-t wk-t">
      <thead><tr><th className="r">#</th><th>模块</th><th>所在层</th><th className="r">故障频次</th><th className="r">每次折合停</th><th className="r">每周损失</th><th>占故障损失</th><th className="r">{phase === 'baseline' ? '上措施后占比' : '不上措施时占比'}</th><th /></tr></thead>
      <tbody>
        {shown.map((m, i) => { const other = (phase === 'baseline' ? des : base).get(m.id), [tab, name] = pageOf(m.groupId), layer = layerOfGroup(m.groupId);
          return <tr key={m.id}><td className="r">{i + 1}</td><td><b>{m.name}</b></td><td><i className="rl-dot" style={{ background: LAYER_COLOR[layer] }} />{groupName(m.groupId)}</td>
            <td className="r">{perWeek(m.ratePerWeek)}</td><td className="r">{dur(m.mttrHours)}</td><td className="r">{dur(m.lossHoursPerWeek)}</td>
            <td className="wk-cell"><span className="wk-bar"><Bar v={m.lossHoursPerWeek} max={maxLoss} color={LAYER_COLOR[layer]} /><em>{share(m.share)}</em></span></td>
            <td className="r">{other ? share(other.share) : '—'}</td><td><button className="link" onClick={() => go(tab)}>{name}</button></td></tr>; })}
        {rest.length > 0 && <tr className="ref"><td /><td colSpan={4}>其余 {rest.length} 个模块合计</td><td className="r">{dur(rest.reduce((s, m) => s + m.lossHoursPerWeek, 0))}</td><td>{share(rest.reduce((s, m) => s + m.share, 0))}</td><td /><td /></tr>}
      </tbody>
    </table></div>
    <p className="wb-note"><button className="link" onClick={() => setAll(!all)}>{all ? '只看前 12 个' : `展开全部 ${ranked.length} 个模块`}</button>　圆点颜色是所在的层：灰 / 棕 / 黄 = 外电与中压 / 后备电源 / 供电单元，蓝 = 冷却，深蓝 = 计算侧（计算、网络、存储、管理面、软件）。“每次折合停”是一次故障摊到整个任务上的等效停机时间，不是那台设备的修复时间。</p>

    <h3>二、只看设施侧：哪一级冗余最容易接不住<Cite level="assumed" text="设施侧单独算（假设计算侧不出故障）：src/remap 的 facilityLoss(gen)。台数和分区标“图纸”的是从华为公开图纸上读或数出来的；多少年一遇、冗余接住的比例、修复时间全部是本项目的假设，没有实测或厂商数据。" /></h3>
    <p className="wb-note">设施侧合计：一年折合整个任务停 {dur(fac.hoursPerYear)}，可用度 {pct(fac.availability, 3)}。这里只数“冗余接不住”的那部分；接住的故障不打断任务，不计损失。</p>
    <div className="wb-acts rl-pick">
      <button className={facSort === 'loss' ? 'on' : ''} onClick={() => setFacSort('loss')}>按一年的损失排</button>
      <button className={facSort === 'blast' ? 'on' : ''} onClick={() => setFacSort('blast')}>按一次影响的范围排</button>
    </div>
    <div className="wb-scroll"><table className="wb-t wk-t">
      <thead><tr><th className="r">#</th><th>设备</th><th>所在层</th><th>台数依据</th><th className="r">冗余接不住</th><th>一次影响</th><th className="r">恢复要</th><th className="r">一年折合停</th><th>占设施侧损失</th><th /></tr></thead>
      <tbody>{facRows.map((r, i) => { const f = spec.get(r.id), layer = layerOfGroup(r.group), [tab, name] = pageOf(r.group);
        return <tr key={r.id} title={f ? `${f.unitNote}，共 ${f.units.toLocaleString('en-US')} 台套。冗余：${f.redundancy}` : undefined}><td className="r">{i + 1}</td><td><b>{r.name}</b><span className="sub">{f?.fault}</span></td>
          <td><i className="rl-dot" style={{ background: LAYER_COLOR[layer] }} />{FACILITY_GROUPS.find((g) => g.id === r.group)?.name}</td><td>{f?.basis === 'drawing' ? '图纸' : '假设'}</td>
          <td className="r">{freq(r.perYear)}</td><td>{r.blast}<span className="sub">{r.blastCards.toLocaleString('en-US', { maximumFractionDigits: 0 })} 卡</span></td><td className="r">{dur(r.repairHours)}</td><td className="r">{dur(r.hoursPerYear)}</td>
          <td className="wk-cell"><span className="wk-bar"><Bar v={r.hoursPerYear} max={maxFac} color={LAYER_COLOR[layer]} /><em>{share(r.share)}</em></span></td>
          <td><button className="link" onClick={() => go(tab)}>{name}</button></td></tr>; })}</tbody>
    </table></div>
    <p className="wb-note">“按一次影响的范围排”看的是故障域：排在前面的是一出事就带倒很多卡的设备（A、B 的耦合点、共用的并机母线、整站失电），它们平均损失不大，但要单独看。鼠标停在一行上可以看这一项的台数和冗余方式。</p>

    <h3>三、平均损失不大、但一次就很重的少见事件<Cite level="remap" text="src/remap 的 consequences：只统计少见（每个评估窗口不到一次）、且一次损失超过窗口损失预算一定比例的事件；恢复能力按当前设计（上措施后）计。" /></h3>
    {rare.length === 0 ? <p className="wb-note">按当前设计，没有一次就吃掉窗口预算大半的少见事件。</p> : <>
      <p className="wb-note">上面两张表按平均损失排；这一类事件平均下来很小，但只要在一个评估窗口（{num(model.scenario.hours, 0)} 小时）里发生一次，这个窗口就很难达标，所以要约束的是“发生的概率”。</p>
      <div className="wb-scroll"><table className="wb-t wk-t">
        <thead><tr><th>模块</th><th>所在层</th><th className="r">最坏一次折合停</th><th className="r">占一个窗口的损失预算</th><th className="r">多久一遇</th><th className="r">一个窗口里发生的概率</th><th /></tr></thead>
        <tbody>{rare.map((c) => { const m = base.get(c.id), [tab, name] = pageOf(m?.groupId ?? ''), layer = layerOfGroup(m?.groupId ?? '');
          return <tr key={c.id}><td><b>{c.name}</b></td><td><i className="rl-dot" style={{ background: LAYER_COLOR[layer] }} />{m ? groupName(m.groupId) : '—'}</td><td className="r">{dur(c.worstLossHours)}</td><td className="r">{pct(c.budgetShare, 0)}</td>
            <td className="r">{c.yearsBetween >= 1 ? `约 ${num(c.yearsBetween, c.yearsBetween >= 10 ? 0 : 1)} 年` : `约 ${num(c.yearsBetween * 12, 1)} 个月`}</td><td className="r">{c.windowRisk >= 0.001 ? pct(c.windowRisk, 1) : c.windowRisk.toExponential(1)}</td>
            <td><button className="link" onClick={() => go(tab)}>{name}</button></td></tr>; })}</tbody>
      </table></div></>}

    <h3>怎么用这张排序</h3>
    <p className="wb-note">先看第一张表的前几名：它们决定整座的可用度，措施也主要加在这里（每一项的措施在对应的可靠性页里）。再看第二张表按影响范围排的前几名：它们是故障域最大的单点或耦合点，改的是结构（拆分、解耦），而不是加措施。第三张表的事件要单独定目标。<b>这些数都是解析估算</b>：计算侧的失效率来自 ReMAP 的口径，设施侧的失效率和冗余接住的比例是本项目的假设，没有现场实测；排序的先后比数值本身更可信。各项取值的出处见 <button className="link" onClick={() => go('src')}>来源清单</button>。</p>
  </div>;
}
