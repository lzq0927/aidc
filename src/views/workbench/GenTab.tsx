// 两代架构：当前一代（仿真里实现的）和调研出来的下一代并排画，讲清楚供电链、备电分层、制冷链各换了什么。
// 取值来自 model/generation.ts，每一项标了是公开报道的说法还是本项目的假设。
import { useRef } from 'react';
import { GENERATIONS, OTHER_CHANGES, backupGaps, cabsFor, chainEff, pueOf, type Conf, type Generation } from '../../model/generation.ts';
import { CAMPUS } from '../../model/campus.ts';
import { exportSvg } from './TopologyTab.tsx';
import { Cite } from './Cite.tsx';

const COL = { gen1: '#5b6570', gen2: '#1a6fe0', pw: '#d99a00', dc: '#c2410c', cool: '#1490d6', gone: '#b3261e', add: '#127a3d' };
/** 要着重标出来的：当前一代里下一代不再有的，和下一代里新出现的。其余是同一个位置换了做法。 */
const MARK = new Set(['ups', 'ct', 'sst', 'sidecar', 'island']);   // TMU 两代都有（下一代是升级），不算取消也不算新增
const pct = (v: number) => (v * 100).toFixed(1) + '%';
const tag = (c: Conf) => (c === 'reported' ? '公开报道' : '假设');
const dur = (s: number) => (!isFinite(s) ? '持续' : s < 1 ? `${Math.round(s * 1000)} 毫秒` : s < 120 ? `${s} 秒` : `${Math.round(s / 60)} 分钟`);
const FLOORS: [keyof Generation['floors'], string][] = [['roof', '屋面'], ['f3', '3F'], ['f2', '2F'], ['f1', '1F']];
/** 时间轴用对数刻度：10 毫秒 ~ 1 小时。 */
const TICKS = [0.01, 0.1, 1, 10, 60, 600, 3600];
const tx = (s: number, x0: number, w: number) => x0 + (w * (Math.log10(Math.min(3600, Math.max(0.01, s))) + 2)) / (Math.log10(3600) + 2);

function Chain({ g, x, y, w }: { g: Generation; x: number; y: number; w: number }) {
  const n = g.power.length, bw = (w - (n - 1) * 26) / n;
  return <g>
    <text x={x} y={y - 12} className="gn-h" fill={COL[g.id]}>{g.name} · 供电链</text>
    <text x={x + w} y={y - 12} textAnchor="end" className="gn-s">中压到芯片前一级的效率 {pct(chainEff(g))}</text>
    {g.power.map((s, i) => { const bx = x + i * (bw + 26), isNew = MARK.has(s.id), dc = s.out.includes('直流') && !s.out.startsWith('交流');
      return <g key={s.id}>
        {i > 0 && <path d={`M${bx - 26} ${y + 34}L${bx - 4} ${y + 34}m-6 -5l6 5l-6 5`} fill="none" stroke={dc ? COL.dc : COL.pw} strokeWidth={2.2} />}
        <rect x={bx} y={y} width={bw} height={68} rx={5} fill="#fff" stroke={isNew ? (g.id === 'gen1' ? COL.gone : COL.add) : '#8a949e'} strokeWidth={isNew ? 2 : 1} strokeDasharray={isNew && g.id === 'gen1' ? '5 3' : undefined} />
        <text x={bx + bw / 2} y={y + 20} textAnchor="middle" className="gn-t">{s.name}</text>
        <text x={bx + bw / 2} y={y + 36} textAnchor="middle" className="gn-s">{s.where} · {s.out}</text>
        <text x={bx + bw / 2} y={y + 52} textAnchor="middle" className="gn-s">效率 {pct(s.eff)}（{tag(s.conf)}）</text>
        <foreignObject x={bx} y={y + 72} width={bw} height={58}><div className="gn-note">{s.note}</div></foreignObject>
        {isNew && <text x={bx + bw - 8} y={y + 4} textAnchor="end" className="gn-x gn-flag" style={{ fill: g.id === 'gen1' ? COL.gone : COL.add }}>{g.id === 'gen1' ? '下一代取消' : '新增'}</text>}
      </g>; })}
  </g>;
}
function Backups({ g, x, y, w }: { g: Generation; x: number; y: number; w: number }) {
  // 左边 172 留给名称；时间轴右端留 16，最后一个刻度靠右对齐，不伸到另一列去。
  const gaps = backupGaps(g), x0 = x + 172, aw = w - 172 - 16, x1 = x0 + aw, rows = g.backup.length;
  return <g>
    <text x={x} y={y - 12} className="gn-h" fill={COL[g.id]}>{g.name} · 市电失压以后谁在顶</text>
    <text x={x + w} y={y - 12} textAnchor="end" className="gn-s">{gaps.length ? '有断档' : '从 0 秒到柴发接上没有断档'}（横轴是对数刻度）</text>
    {TICKS.map((s, i) => <g key={s}><path d={`M${tx(s, x0, aw)} ${y}V${y + rows * 30 + 4}`} stroke="#d5dae0" strokeDasharray="2 4" />
      <text x={tx(s, x0, aw)} y={y + rows * 30 + 17} textAnchor={i === 0 ? 'start' : i === TICKS.length - 1 ? 'end' : 'middle'} className="gn-x">{dur(s)}</text></g>)}
    {g.backup.map((b, i) => { const a = tx(b.from, x0, aw), e = tx(b.to, x0, aw), label = `${b.from === 0 ? '0 秒' : dur(b.from)}起 · ${isFinite(b.to) ? `到 ${dur(b.to)}` : '一直带到市电恢复'}`;
      // 条的右边放得下就写在条外面，放不下就写进条里（白字、靠右）。
      const inside = e + 8 + label.length * 10.5 > x1;
      return <g key={b.id}>
        <text x={x} y={y + 15 + i * 30} className="gn-t">{b.name}</text><text x={x} y={y + 27 + i * 30} className="gn-x">{b.where} · {tag(b.conf)}</text>
        <rect x={a} y={y + 5 + i * 30} width={Math.max(4, e - a)} height={16} rx={3} fill={b.id === 'cbu' ? '#7c3aed' : b.id === 'gen' ? '#6b7580' : '#f08a00'} opacity={0.88} />
        <text x={inside ? e - 6 : e + 6} y={y + 17 + i * 30} textAnchor={inside ? 'end' : 'start'} className="gn-x" style={inside ? { fill: '#fff', fontWeight: 600 } : undefined}>{label}</text>
      </g>; })}
  </g>;
}
function Cooling({ g, x, y, w }: { g: Generation; x: number; y: number; w: number }) {
  const n = g.cooling.length, bw = (w - (n - 1) * 26) / n;
  return <g>
    <text x={x} y={y - 12} className="gn-h" fill={COL[g.id]}>{g.name} · 制冷链（从室外到机柜）</text>
    <text x={x + w} y={y - 12} textAnchor="end" className="gn-s">一次侧供水约 {g.supplyC}℃（{tag(g.conf.supplyC)}）</text>
    {g.cooling.map((s, i) => { const bx = x + i * (bw + 26), isNew = MARK.has(s.id);
      return <g key={s.id}>
        {i > 0 && <path d={`M${bx - 26} ${y + 26}L${bx - 4} ${y + 26}m-6 -5l6 5l-6 5`} fill="none" stroke={COL.cool} strokeWidth={2.2} />}
        <rect x={bx} y={y} width={bw} height={52} rx={5} fill="#fff" stroke={isNew ? (g.id === 'gen1' ? COL.gone : COL.add) : '#8a949e'} strokeWidth={isNew ? 2 : 1} strokeDasharray={isNew && g.id === 'gen1' ? '5 3' : undefined} />
        <text x={bx + bw / 2} y={y + 21} textAnchor="middle" className="gn-t">{s.name}</text>
        <text x={bx + bw / 2} y={y + 38} textAnchor="middle" className="gn-s">{s.where} · {tag(s.conf)}</text>
        <foreignObject x={bx} y={y + 56} width={bw} height={118}><div className="gn-note">{s.note}</div></foreignObject>
        {isNew && <text x={bx + bw - 8} y={y + 4} textAnchor="end" className="gn-x gn-flag" style={{ fill: g.id === 'gen1' ? COL.gone : COL.add }}>{g.id === 'gen1' ? '下一代取消' : '新增'}</text>}
      </g>; })}
  </g>;
}

export function GenTab() {
  const ref = useRef<SVGSVGElement>(null), [g1, g2] = GENERATIONS, W = 1500, half = 700, snKw = CAMPUS.cabsPerSn * CAMPUS.cabPeakKw;
  return <div className="wb-two gn">
    <aside className="ck-par">
      <h4>两代架构</h4>
      <p className="hint">左列是当前一代（按华为公开图纸的结构），右列是调研出来的下一代。红色虚线框 = 下一代取消的，绿色框 = 下一代新增的，灰框 = 同一个位置换了做法。</p>
      <table className="pl-rows ar-tab gn-tab"><thead><tr><th>项</th><th>当前一代</th><th>下一代</th></tr></thead><tbody>
        <tr><td>供电效率<Cite level="derived" text="各级效率（典型值，假设）相乘：中压到芯片前一级。没有实测。" /></td><td>{pct(chainEff(g1))}</td><td>{pct(chainEff(g2))}</td></tr>
        <tr><td>估算 PUE<Cite level="derived" text="PUE = 1 / 供电效率 + 制冷系数（当前一代 0.12、下一代 0.06，都是假设）。只用来比较两代，不是设计值。" /></td><td>{pueOf(g1).toFixed(2)}</td><td>{pueOf(g2).toFixed(2)}</td></tr>
        <tr><td>变换级数</td><td>{g1.power.length} 级</td><td>{g2.power.length} 级</td></tr>
        <tr><td>计算柜峰值功率<Cite level="assumed" text="当前一代约 140 kW / 柜是本项目按整柜 64 卡折算的假设；下一代 600 kW 是公开报道里的规划口径，没有独立实测。" /></td><td>{g1.rackKw} kW</td><td>{g2.rackKw} kW</td></tr>
        <tr><td>1,024 卡超节点的计算柜</td><td>{cabsFor(g1, snKw)} 个</td><td>{cabsFor(g2, snKw)} 个</td></tr>
        <tr><td>一次侧供水温度<Cite level="assumed" text="当前一代 25 ℃ 和事件仿真的设定值一致（假设，图纸上没有）；下一代 40 ℃ 是高温水方案的典型值（假设）。" /></td><td>{g1.supplyC} ℃</td><td>{g2.supplyC} ℃</td></tr>
        <tr><td>电池撑多久（不算储能和柴发）<Cite level="assumed" text="当前一代：屋面电池柜满载 10 分钟（假设，和事件仿真一致）。下一代：侧柜 BBU 约 3 分钟，之后由园区储能接（时长都是假设）。" /></td><td>{dur(g1.backup[0].to)}</td><td>{dur(g2.backup.find((b) => b.id === 'bbu')!.to)}</td></tr>
      </tbody></table>
      <h4>怎么读这些数</h4>
      <p className="hint"><b>都是估算，没有实测。</b>效率是各级典型值相乘；PUE = 1 / 供电效率 + 制冷系数，只用来比较两代，不是设计值。标“公开报道”的来自厂商发布和行业媒体，没有独立实测；标“假设”的是本项目自己取的。</p>
      <p className="hint"><b>几个名词在这里的含义</b>：侧柜（Sidecar）= 机柜旁边的电源柜；CBU = 超级电容备电单元，管毫秒到十几秒；BBU = 锂电备电单元，管几秒到几分钟；TMU = 热管理单元，也就是行业通称的 CDU（液冷分配单元），两代都有，下一代加了双路供电和不停机补液；空冷岛 = 屋面的干冷器阵列，取代冷却塔。“空冷岛”没有查到公开定义，这里按“屋面干冷器阵列”理解（假设）。</p>
      <p className="hint"><b>当前一代的依据</b>：结构按华为公开的《3D数据中心概要设计图库》强电、暖通动力两册<Cite level="drawing" text="华为公开的《3D数据中心概要设计图库》强电、暖通动力两册：每个超节点一个供电单元（2 台 3150kVA 变压器 + 每侧 5 台 600kVA UPS）；冷却塔 + 水力模块，没有冷机和蓄冷罐。读图记录见 docs/design/14。" />（每个超节点一个供电单元；冷却塔 + 水力模块，没有冷机和蓄冷罐）。效率、备电时间、几用几备图纸上没有，是假设。</p>
      <p className="hint"><b>实现范围</b>：这一页是结构和估算的对比。下一代的分层架构、风险和可靠性在本页签的另外三个子页；冷却系统图和供电单线图只画了当前一代。</p>
    </aside>
    <main className="wb-main">
      <div className="pl-bar"><span className="hint">{g2.summary}</span><span className="grow" /><button onClick={() => ref.current && exportSvg(ref.current, 'aidc-generations.svg')}>导出 SVG</button></div>
      <svg ref={ref} viewBox={`0 0 ${W} 1130`} className="wb-chart ar-svg" role="img" aria-label="两代架构对比">
        <path d={`M${W / 2} 16V770`} stroke="#d5dae0" strokeDasharray="2 5" />
        <Chain g={g1} x={30} y={44} w={half} /><Chain g={g2} x={W / 2 + 20} y={44} w={half} />
        <Backups g={g1} x={30} y={210} w={half} /><Backups g={g2} x={W / 2 + 20} y={210} w={half} />
        <Cooling g={g1} x={30} y={384} w={half} /><Cooling g={g2} x={W / 2 + 20} y={384} w={half} />
        <g transform="translate(0 34)">
        {[g1, g2].map((g, k) => { const x = k ? W / 2 + 20 : 30;
          return <g key={g.id}><text x={x} y={560} className="gn-h" fill={COL[g.id]}>{g.name} · 四层楼里每层放什么</text>
            {FLOORS.map(([f, name], i) => <g key={f}><rect x={x} y={572 + i * 38} width={half} height={34} rx={4} fill={i % 2 ? '#f8fafb' : '#fff'} stroke="#d5dae0" />
              <text x={x + 12} y={594 + i * 38} className="gn-t">{name}</text>
              <foreignObject x={x + 64} y={574 + i * 38} width={half - 72} height={32}><div className="gn-note l mid">{g.floors[f]}</div></foreignObject></g>)}</g>; })}
        <text x={30} y={768} className="gn-h">供电和制冷以外的变化</text>
        {['方面', '当前一代', '下一代', '对模型的影响', '依据'].map((h, i) => <text key={h} x={[30, 150, 400, 800, 1400][i]} y={792} className="gn-s">{h}</text>)}
        {OTHER_CHANGES.map((c, i) => <g key={c.topic}><path d={`M30 ${802 + i * 46}H${W - 30}`} stroke="#e3e7eb" />
          <text x={30} y={822 + i * 46} className="gn-t">{c.topic}</text>
          <foreignObject x={150} y={806 + i * 46} width={235} height={42}><div className="gn-note l">{c.now}</div></foreignObject>
          <foreignObject x={400} y={806 + i * 46} width={385} height={42}><div className="gn-note l">{c.next}</div></foreignObject>
          <foreignObject x={800} y={806 + i * 46} width={585} height={42}><div className="gn-note l">{c.impact}</div></foreignObject>
          <text x={1400} y={822 + i * 46} className="gn-s">{tag(c.conf)}</text></g>)}
        <text x={30} y={1086} className="gn-x">当前一代的结构按华为公开图纸；标“公开报道”的来自厂商发布和行业媒体，没有独立实测；标“假设”的是本项目取的。完整出处见“整体 → 来源清单”。</text>
        </g>
      </svg>
    </main>
  </div>;
}
