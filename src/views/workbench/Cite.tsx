// 出处标记：数值或说明旁边一个不显眼的小角标，悬停或点开能看到这条信息从哪来、核实到什么程度。
// 另有“来源清单”页（整体 → 来源清单）把全部出处列在一起。
import { sources } from '../../platform/source.ts';
import { useState } from 'react';
import { FIELD, FIELD_ROWS, INCIDENTS, LEVEL_NAME, LOGISTICS_HOURS, OUTAGE_STATS, OVERRIDE_PROBLEMS, SOURCE, SOURCES, TEST_INTERVAL_HOURS, citeOf, recoveryOf, repairHoursOf, type Level } from '../../data/field-data.ts';

/** 角标上的一个字：文 = 公开文献原文，引 = 转引，算 = 换算，设 = 假设，网 = 现网数据，图 = 华为公开图纸。 */
const MARK: Record<Level | 'remap' | 'official', string> = { original: '文', secondary: '引', derived: '算', assumed: '设', user: '网', drawing: '图', remap: 'R', official: '官' };
const TITLE: Record<string, string> = { ...LEVEL_NAME, remap: 'ReMAP 故障与措施库', official: '厂商官方公开资料' };

/** 出处角标。level 决定角标上的字；text 是悬停和点开时显示的完整出处。 */
export function Cite({ level, text }: { level: Level | 'remap' | 'official'; text: string }) {
  const open = () => import('../shared/Provenance.tsx').then(m=>m.showSources({label:TITLE[level],text}));
  return <span className={`cite cite-${level}`} tabIndex={0} role="button" aria-label={'查看来源 · '+TITLE[level]} aria-haspopup="dialog"
    title={TITLE[level]+' · '+text} onClick={e=>{e.stopPropagation();open();}}
    onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.stopPropagation();e.preventDefault();open();}}}>{MARK[level]}</span>;
}
/** 数据表里某种设备取值的出处角标。 */
export const FieldCite = ({ id }: { id: string }) => (FIELD[id] ? <Cite level={FIELD[id].level} text={citeOf(id).replace(/^[^：。]+[：。]?/, '') || FIELD[id].note} /> : null);

const rate = (v: number | null) => (v == null ? '—' : v >= 0.1 ? `${v.toFixed(2)} 次/年` : `${(1 / v).toFixed(0)} 年一遇`);
const pct = (v: number | null) => (v == null ? '—' : `${(v * 100).toFixed(v < 0.01 ? 2 : 1)}%`);
const hrs = (v: number | null) => (v == null ? '—' : `${+v.toFixed(1)} 小时`);
const CAT: Record<string, string> = { cooling: '制冷', power: '供电', fire: '火灾', other: '其他' };

/** 来源清单：这套系统里每一类信息的出处，集中列在一页。 */
export function SourcesTab() {
  const [all, setAll] = useState(false);
  const c = recoveryOf('cooling'), p = recoveryOf('power');
  const used = new Set(FIELD_ROWS.flatMap((r) => r.refs));
  return <div className="wb-page ar rl">
    <h2>数据来源</h2>
    {sources().map(s=><p key={s.id} className="wb-note"><b>{s.label} {s.asOf}</b> · {s.note}</p>)}
    <p className="wb-note">页面上数值和说明旁边的小角标对应这里的分类：<Cite level="drawing" text="华为公开的《3D数据中心概要设计图库》" /> 华为公开图纸　<Cite level="official" text="华为云、华为官网公开的产品资料" /> 厂商官方资料　<Cite level="remap" text="lzq0927/remap 的故障事件库、措施库和默认参数" /> ReMAP　<Cite level="original" text="公开文献，原文里看到的数" /> 公开文献原文　<Cite level="secondary" text="公开文献，只看到转引" /> 转引　<Cite level="derived" text="由公开数据换算" /> 换算　<Cite level="assumed" text="没有查到公开数据，本项目的假设" /> 假设　<Cite level="user" text="用户提供的现网数据" /> 现网数据。没有一项是芜湖现场实测的；耗时和容量是仿真估算。</p>
    <h3>一、结构：楼、分区、设备数量</h3>
    <table className="wb-t"><thead><tr><th>信息</th><th>出处</th><th>核实程度</th></tr></thead><tbody>
      <tr><td>机房楼的楼层、供电单元的组成（2 台 3150kVA 变压器、每侧 5 台 600kVA UPS、电池柜、母线）、每栋 52 个供电单元、12 对中压母线、柴发按组并机、屋面冷却塔、一层水力模块和 TMU、风墙</td><td>华为《3D数据中心概要设计图库》强电、暖通动力两册（ccs.huaweicloud.com），读图记录见 docs/design/14</td><td>读图得到；放大复核过的只有三处（供电单元组成、一组柴发“8 用 1 备”、一组柴发带 4 个单元），其余是数出来的</td></tr>
      <tr><td>几用几备、单台设备的能力、电池备电时间、蓄水量、母联动作时间、设备在楼里的具体位置</td><td>图纸上没有</td><td>假设</td></tr>
      <tr><td>园区 12 栋机房楼三排、前后各 4 栋柴发楼、屋面是锂电池</td><td>用户给的布置 + 公开报道</td><td>没有图纸依据</td></tr>
      <tr><td>POD 布局（每栋 12 个 POD、每 POD 4 个超节点）</td><td>本项目原来的划分</td><td>图纸里没有“POD”这个词</td></tr>
      <tr><td>超节点（Atlas 950 SuperPoD：16 计算柜 + 4 互联柜、1024 卡、柜内组成、组网）</td><td>华为云文档和官网公开规格，来源逐项列在“整体 → 规格与来源”</td><td>官方公开资料；两处官方说法不一致的在该页注明</td></tr>
    </tbody></table>
    <h3>二、计算侧的故障率和恢复阶梯</h3>
    <p className="wb-note">对象划分、每卡等效 FIT、恢复阶梯每一级的成功率和耗时取自 ReMAP（lzq0927/remap）的故障事件库和默认参数；官方“故障快恢”清单里的对象没有 FIT。逐条出处在“计算 → 计算侧可靠性”的故障模式表里。</p>
    <h3>三、设施设备的故障率、修复时间、按需动作失败概率（{FIELD_ROWS.length} 项）</h3>
    <p className="wb-note">公开数据主要是美军 PREP 数据库（TM 5-698-5 附录 B，1990s–2000s 美国商业 / 工业 / 军事设施）和美国核电站的统计（INL/EXT-21-65055、NUREG/CR-6928），都不是数据中心专有的，更不是芜湖现场的数。拿到现网数据后放进 data/field-data.override.json 按编号覆盖（格式见 docs/design/15）。</p>
    <p className="wb-note">这张表是设施侧取值的唯一来源，三处在用：<b>可靠性模型</b>（供电 / 制冷 → 可靠性）的“多久一遇”= 1 ÷ 运行期故障率，靠一次按需动作接住的冗余，接住比例 = 1 − 按需失败；<b>故障库</b>（供电 / 制冷 → 故障与机制）的每台每年次数和机制的成功率；<b>事件仿真</b>里按需动作成不成按“按需失败”抽样，现场更换的时间按“用的时候”一栏。
      “用的时候”= 修理时间 + 到场和备件等待 {LOGISTICS_HOURS} 小时：公开数据的修理时间不含等备件和人员到场，等待是本项目统一加的假设；假设值、市电和市政补水（由供方恢复）不再加。备用设备（柴发并机母线）坏了平时看不出来，按每 {Math.round(TEST_INTERVAL_HOURS / 730)} 个月试验一次算（假设）。</p>
    {OVERRIDE_PROBLEMS.length > 0 && <p className="wb-note rl-bad">覆盖文件 data/field-data.override.json 里有 {OVERRIDE_PROBLEMS.length} 处没有生效：{OVERRIDE_PROBLEMS.join('；')}。</p>}
    <table className="wb-t"><thead><tr><th>编号</th><th>设备</th><th>运行期故障</th><th>修理时间</th><th>用的时候</th><th>按需失败</th><th>来历</th><th>出处和说明</th></tr></thead>
      <tbody>{FIELD_ROWS.map((r) => <tr key={r.id}><td className="rl-n">{r.id}</td><td>{r.name}</td><td>{rate(r.ratePerYear)}</td><td>{hrs(r.mttrHours)}</td><td>{r.mttrHours != null ? hrs(repairHoursOf(r.id)) : '—'}</td><td>{pct(r.failOnDemand)}</td><td>{LEVEL_NAME[r.level]}</td>
        <td className="rl-n">{r.refs.map((x) => <div key={x}><a href={SOURCE[x].url} target="_blank" rel="noreferrer">{SOURCE[x].source}</a>{SOURCE[x].sample ? `（${SOURCE[x].sample}）` : ''}</div>)}{r.note}</td></tr>)}</tbody></table>
    <h3>四、公开的事故复盘（{INCIDENTS.length} 例）</h3>
    <p className="wb-note">设施部件的修复时间取上一节的表；这些事故用来对照量级（复盘里多数是把冗余设备重新起动起来，不是换件，所以比换件快）：制冷类事故设施恢复的中位数 {c ? hrs(c.median) : '—'}（{c?.n} 例，{c ? `${hrs(c.min)} ～ ${hrs(c.max)}` : ''}），供电类 {p ? hrs(p.median) : '—'}（{p?.n} 例，{p ? `${hrs(p.min)} ～ ${hrs(p.max)}` : ''}）。多数是冗余设备切换或重启失败，不是设备本体损坏。</p>
    <table className="wb-t"><thead><tr><th>时间</th><th>运营方 / 地点</th><th>类别</th><th>经过</th><th>设施恢复</th><th>服务恢复</th><th>出处</th></tr></thead>
      <tbody>{INCIDENTS.map((i) => <tr key={i.id}><td>{i.date}</td><td>{i.operator}<div className="rl-n">{i.site}</div></td><td>{CAT[i.category]}</td><td className="rl-n">{i.cause}</td><td>{hrs(i.facilityRecoveryHours)}</td><td>{hrs(i.serviceRecoveryHours)}</td><td className="rl-n"><a href={i.url} target="_blank" rel="noreferrer">{i.source}</a>{i.verified === 'secondary' ? '（媒体报道，未见官方复盘）' : ''}</td></tr>)}</tbody></table>
    <h3>五、公开的宕机统计（{OUTAGE_STATS.length} 组）</h3>
    <table className="wb-t"><thead><tr><th>指标</th><th>年份</th><th>数值</th><th>出处</th></tr></thead>
      <tbody>{OUTAGE_STATS.map((o) => <tr key={o.id}><td>{o.metric}</td><td>{o.dataYear}</td><td className="rl-n">{Object.entries(o.values).map(([k, v]) => `${k} ${v}`).join(' · ')}<div>{o.note}</div></td><td className="rl-n"><a href={o.url} target="_blank" rel="noreferrer">{o.source}</a>{o.verified === 'secondary' ? '（转引）' : ''}</td></tr>)}</tbody></table>
    <h3>六、查到的全部公开来源（{SOURCES.length} 条，其中 {used.size} 条被采用）</h3>
    <p className="wb-note">同一种设备不同来源差别可以很大（口径、年代、维护水平不同）。没有被采用的也列在这里，方便换口径。<button className="link" onClick={() => setAll(!all)}>{all ? '收起' : '展开全部'}</button></p>
    {all && <table className="wb-t"><thead><tr><th>设备</th><th>故障率（次/年）</th><th>修复（小时）</th><th>按需失败</th><th>样本</th><th>出处</th><th>采用</th></tr></thead>
      <tbody>{SOURCES.map((s) => <tr key={s.id}><td>{s.device}</td><td>{s.failureRatePerYear ?? '—'}{s.rateBasis === 'operating' ? '（按运行时间）' : ''}</td><td>{s.mttrHours ?? '—'}</td><td>{s.failOnDemand ?? '—'}</td><td className="rl-n">{s.sample}</td><td className="rl-n"><a href={s.url} target="_blank" rel="noreferrer">{s.source}</a>{s.verified === 'secondary' ? '（转引）' : ''}<div>{s.note}</div></td><td>{used.has(s.id) ? '是' : ''}</td></tr>)}</tbody></table>}
    <h3>七、没有查到公开数据的</h3>
    <p className="wb-note">锂电池组的现场失效率；液冷 CDU / 冷板 / 快接头的泄漏率；商用设备的母联自投成功率和静态开关切换失败率（只有核电的数）；大型模块化 UPS 和并机系统的独立现场统计；插接箱、柴发并机柜、风墙整机；110 / 220kV 进线；中国 10kV 专线用户的停电统计；冗余设备一起接不上的共因概率（柴发并机控制、冷源群控、共用管路：事故复盘里这类最多，但只有个案，没有概率）；母联误合以后两段是否一起失电；机柜电源框；固态变压器、800V 直流母线、侧柜、CBU、BBU、构网型储能这些新形态设备。这些项目前都标“假设”或“换算”。</p>
  </div>;
}
