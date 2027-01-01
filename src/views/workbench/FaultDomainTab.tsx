// 故障域：一个部件坏了，最多带倒多大范围。
// 计算侧沿用原来的页（按官方故障清单，看一个超节点里面）；设施侧是这里新加的：供电和冷源每一级设备“冗余接不住时”影响多少张卡。
// 设施侧的分区和影响范围取自 src/remap 的 FACILITY（台数按华为公开图纸，冗余接住的比例是假设），园区各层的卡数取自 model/campus.ts。
import { useRef, useState } from 'react';
import { FACILITY, FACILITY_GROUPS, facilityLoss } from '../../remap/aidc-scenario.ts';
import { CAMPUS, levels } from '../../model/campus.ts';
import { LegacyTab } from './Tabs.tsx';
import { exportSvg } from './TopologyTab.tsx';
import { Cite } from './Cite.tsx';
import { setState } from './store.ts';

const n0 = (v: number) => Math.round(v).toLocaleString('en-US');
const LAYER = { 'fac-grid': '#5b6570', 'fac-backup': '#8a6d1d', 'fac-power': '#d99a00', 'fac-cooling': '#1490d6' } as Record<string, string>;
const freq = (perYear: number) => (perYear >= 1 ? `每年 ${perYear.toFixed(perYear >= 10 ? 0 : 1)} 次` : perYear > 0 ? `约 ${n0(1 / perYear)} 年一遇` : '—');

function Facility() {
  const ref = useRef<SVGSVGElement>(null), lv = levels(), loss = new Map(facilityLoss('gen1').rows.map((r) => [r.id, r]));
  const total = lv[0].cards, rows = [...FACILITY].sort((a, b) => b.blastCards - a.blastCards || a.group.localeCompare(b.group));
  // 横轴：影响的卡数，对数刻度，从一个节点（8 卡）到全园区。刻度线画在园区各层的卡数上。
  const W = 1500, X0 = 330, X1 = 1000, RH = 30, T = 108, H = T + rows.length * RH + 40, lo = Math.log10(8), hi = Math.log10(total);
  const X = (cards: number) => X0 + ((Math.log10(Math.max(8, cards)) - lo) / (hi - lo)) * (X1 - X0);
  const ticks = [...lv].reverse().filter((l) => l.id !== 'card' && l.cards >= 8);
  return <>
    <div className="pl-bar"><span className="hint">每一行是一种设施设备；条的长度 = 冗余接不住时影响多少张卡（对数刻度）。竖线是园区各层的规模，条伸到哪条线，故障域就是那一层。鼠标停在一行上看它的冗余方式。</span><span className="grow" /><button onClick={() => ref.current && exportSvg(ref.current, 'aidc-fault-domains.svg')}>导出 SVG</button></div>
    <svg ref={ref} viewBox={`0 0 ${W} ${H}`} className="wb-chart fd-svg" role="img" aria-label="设施侧故障域">
      <text x={24} y={28} className="fd-h">设施侧故障域 · 当前一代 · {CAMPUS.layoutName}布局</text>
      <text x={24} y={48} className="fd-s">台数和分区按华为公开图纸（标“图纸”的项）；“冗余接住的比例”“多久一遇”是本项目的假设，没有实测。</text>
      {ticks.map((l, i) => <g key={l.id}><path d={`M${X(l.cards)} ${T - 8}V${T + rows.length * RH + 4}`} stroke="#c9d0d7" strokeDasharray="2 4" />
        <text x={X(l.cards)} y={T - 26 - (i % 2 ? 0 : 16)} textAnchor="middle" className="fd-t">{l.name}<tspan className="fd-n">　{n0(l.cards)} 卡</tspan></text>{i % 2 === 0 && <path d={`M${X(l.cards)} ${T - 38}V${T - 8}`} stroke="#c9d0d7" strokeDasharray="2 4" />}</g>)}
      {['设备', '台数', '冗余接不住时影响', '接不住的频次（假设）'].map((h, i) => <text key={h} x={[42, X0 - 12, X1 + 110, W - 24][i]} y={T - 10} textAnchor={i % 2 ? 'end' : 'start'} className="fd-s">{h}</text>)}
      {rows.map((f, i) => { const y = T + i * RH, r = loss.get(f.id), single = f.absorbed === 0;
        return <g key={f.id}><title>{`${f.name}：${f.unitNote}。冗余：${f.redundancy}`}</title>{i % 2 === 0 && <rect x={12} y={y} width={W - 24} height={RH} fill="#f8fafb" />}
          <rect x={24} y={y + 10} width={10} height={10} rx={2} fill={LAYER[f.group]} />
          <text x={42} y={y + 19} className="fd-t">{f.name}</text>
          <text x={X0 - 12} y={y + 19} textAnchor="end" className="fd-s">{f.basis === 'drawing' ? '图纸' : '假设'} · {n0(f.units)} 台套</text>
          <rect x={X0} y={y + 8} width={Math.max(3, X(f.blastCards) - X0)} height={14} rx={3} fill={LAYER[f.group]} opacity={single ? 1 : 0.55} />
          {single && <path d={`M${X(f.blastCards) + 6} ${y + 9}l6 6l-6 6l-6 -6z`} fill="#d93a3a"><title>没有冗余：A、B 的耦合点或单点</title></path>}
          <text x={X(f.blastCards) + (single ? 18 : 8)} y={y + 19} className="fd-s">{n0(f.blastCards)} 卡</text>
          <text x={X1 + 110} y={y + 19} className="fd-s fd-b">{f.blast}</text>
          <text x={W - 24} y={y + 19} textAnchor="end" className="fd-s">{r ? freq(r.perYear) : '—'}</text>
        </g>; })}
      <g transform={`translate(24 ${H - 16})`}>
        {FACILITY_GROUPS.map((g, i) => <g key={g.id} transform={`translate(${i * 170} 0)`}><rect y={-9} width={10} height={10} rx={2} fill={LAYER[g.id]} /><text x={16} className="fd-s">{g.name}</text></g>)}
        <g transform="translate(700 0)"><rect y={-10} width={26} height={11} rx={3} fill="#8a949e" opacity={0.55} /><text x={32} className="fd-s">有冗余：只有接不住时才影响这么大</text></g>
        <g transform="translate(960 0)"><rect y={-10} width={26} height={11} rx={3} fill="#8a949e" /><path d="M36 -10l6 6l-6 6l-6 -6z" fill="#d93a3a" /><text x={48} className="fd-s">没有冗余（单点或 A、B 的耦合点）：一出事就是这么大</text></g>
      </g>
    </svg>
    <h4 className="fd-h4">怎么读</h4>
    <p className="wb-note">从上往下故障域越来越小。最上面几行（柴发全园区接不上、220kV 整站失电）影响最大，但有上一级冗余，多少年才一遇；<b>带红色菱形的几行没有冗余</b>（中压母联、柴发并机母线、低压母联、二次侧管路），是 A、B 两路或主备之间的耦合点，故障域虽然不一定最大，却是一出事就一定影响到位的。冷却按{CAMPUS.layout === 'wuhu' ? '象限' : ' POD '}共用：冷却塔和水力模块的故障域是一个冷源分区或它的一部分，不会跨分区。每一项一年损失多少、该先改哪个，见 <button className="link" onClick={() => setState({ tab: 'weak' })}>薄弱点排序</button>；每种故障怎么发展，见 <button className="link" onClick={() => setState({ tab: 'pfm' })}>供电故障与机制</button> 和 <button className="link" onClick={() => setState({ tab: 'cfm' })}>制冷故障与机制</button>。</p>
  </>;
}

export function FaultDomainTab() {
  const [side, setSide] = useState<'compute' | 'facility'>('compute');
  return <div className="fd">
    <div className="fd-pick wb-acts">
      <button className={side === 'compute' ? 'on' : ''} onClick={() => setSide('compute')}>计算侧：一个超节点里面</button>
      <button className={side === 'facility' ? 'on' : ''} onClick={() => setSide('facility')}>设施侧：供电和冷源的分区</button>
      <span className="fd-hint">{side === 'compute' ? <>按华为云公开的故障清单，看柜内和柜间的部件坏了影响几张卡。<Cite level="official" text="计算侧的故障项和影响范围按华为云公开的 Atlas 950 SuperPoD 故障处理说明整理；每项的出处见“整体 → 规格与来源”。" /></> : <>供电、制冷每一级设备在冗余接不住时影响多少张卡。<Cite level="drawing" text="台数和分区按华为公开的《3D数据中心概要设计图库》强电、暖通动力两册（标“图纸”的项）；冗余接住的比例、多久一遇是本项目的假设。数据来自 src/remap 的 FACILITY。" /></>}</span>
    </div>
    {side === 'compute' ? <LegacyTab tab="fault" /> : <div className="wb-page fd-page"><Facility /></div>}
  </div>;
}
