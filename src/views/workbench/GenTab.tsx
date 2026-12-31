// 两代架构：当前一代（仿真里实现的）和调研出来的下一代并排画，讲清楚供电链、备电分层、制冷链各换了什么。
// 取值来自 model/generation.ts，每一项标了是公开报道的说法还是本项目的假设。
import { useRef } from 'react';
import { GENERATIONS, OTHER_CHANGES, backupGaps, cabsFor, chainEff, pueOf, type Conf, type Generation } from '../../model/generation.ts';
import { CAMPUS } from '../../model/campus.ts';
import { exportSvg } from './TopologyTab.tsx';

const COL = { gen1: '#5b6570', gen2: '#1a6fe0', pw: '#d99a00', dc: '#c2410c', cool: '#1490d6', gone: '#b3261e', add: '#127a3d' };
/** 要着重标出来的：当前一代里下一代不再有的，和下一代里新出现的。其余是同一个位置换了做法。 */
const MARK = new Set(['ups', 'ct', 'cdu', 'sst', 'sidecar', 'island', 'tmu']);
const pct = (v: number) => (v * 100).toFixed(1) + '%';
const tag = (c: Conf) => (c === 'reported' ? '公开报道' : '假设');
const dur = (s: number) => (!isFinite(s) ? '持续' : s < 1 ? `${Math.round(s * 1000)} 毫秒` : s < 120 ? `${s} 秒` : `${Math.round(s / 60)} 分钟`);
/** 时间轴用对数刻度：10 毫秒 ~ 1 小时。 */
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
        {isNew && <text x={bx + bw - 6} y={y + 12} textAnchor="end" className="gn-x" fill={g.id === 'gen1' ? COL.gone : COL.add}>{g.id === 'gen1' ? '下一代取消' : '新增'}</text>}
      </g>; })}
  </g>;
}
function Backups({ g, x, y, w }: { g: Generation; x: number; y: number; w: number }) {
  const gaps = backupGaps(g);
  return <g>
    <text x={x} y={y - 12} className="gn-h" fill={COL[g.id]}>{g.name} · 市电失压以后谁在顶</text>
    <text x={x + w} y={y - 12} textAnchor="end" className="gn-s">{gaps.length ? '有断档' : '从 0 秒到柴发接上没有断档'}</text>
    {g.backup.map((b, i) => { const a = tx(b.from, x + 150, w - 150), e = tx(b.to, x + 150, w - 150);
      return <g key={b.id}>
        <text x={x} y={y + 16 + i * 26} className="gn-t">{b.name}</text><text x={x} y={y + 27 + i * 26} className="gn-x">{b.where} · {tag(b.conf)}</text>
        <rect x={a} y={y + 5 + i * 26} width={Math.max(4, e - a)} height={16} rx={3} fill={b.id === 'cbu' ? '#7c3aed' : b.id === 'gen' ? '#6b7580' : '#f08a00'} opacity={0.85} />
        <text x={Math.min(e + 6, x + w - 4)} y={y + 17 + i * 26} textAnchor={e + 90 > x + w ? 'end' : 'start'} className="gn-x" fill={e + 90 > x + w ? '#fff' : undefined}>{dur(b.from)} 起 · 到 {dur(b.to)}</text>
      </g>; })}
    {[0.01, 0.1, 1, 10, 60, 600, 3600].map((s) => <g key={s}><path d={`M${tx(s, x + 150, w - 150)} ${y}V${y + g.backup.length * 26 + 4}`} stroke="#d5dae0" strokeDasharray="2 4" /><text x={tx(s, x + 150, w - 150)} y={y + g.backup.length * 26 + 16} textAnchor="middle" className="gn-x">{dur(s)}</text></g>)}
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
        <foreignObject x={bx} y={y + 56} width={bw} height={84}><div className="gn-note">{s.note}</div></foreignObject>
        {isNew && <text x={bx + bw - 6} y={y + 12} textAnchor="end" className="gn-x" fill={g.id === 'gen1' ? COL.gone : COL.add}>{g.id === 'gen1' ? '下一代取消' : '新增'}</text>}
      </g>; })}
  </g>;
}

export function GenTab() {
  const ref = useRef<SVGSVGElement>(null), [g1, g2] = GENERATIONS, W = 1500, half = 700, snKw = CAMPUS.cabsPerSn * CAMPUS.cabPeakKw;
  return <div className="wb-two gn">
    <aside className="ck-par">
      <h4>两代架构</h4>
      <p className="hint">左列是当前一代（按华为公开图纸的结构），右列是调研出来的下一代。红色虚线框 = 下一代取消的，绿色框 = 下一代新增的。</p>
      <table className="pl-rows ar-tab"><thead><tr><th>项</th><th>当前</th><th>下一代</th></tr></thead><tbody>
        <tr><td>供电效率</td><td>{pct(chainEff(g1))}</td><td>{pct(chainEff(g2))}</td></tr>
        <tr><td>估算 PUE</td><td>{pueOf(g1).toFixed(2)}</td><td>{pueOf(g2).toFixed(2)}</td></tr>
        <tr><td>变换级数</td><td>{g1.power.length}</td><td>{g2.power.length}</td></tr>
        <tr><td>计算柜功率</td><td>{g1.rackKw} kW</td><td>{g2.rackKw} kW</td></tr>
        <tr><td>1,024 卡超节点的计算柜</td><td>{cabsFor(g1, snKw)} 个</td><td>{cabsFor(g2, snKw)} 个</td></tr>
        <tr><td>一次侧供水</td><td>{g1.supplyC}℃</td><td>{g2.supplyC}℃</td></tr>
        <tr><td>屋面</td><td>{g1.floors.roof}</td><td>{g2.floors.roof}</td></tr>
        <tr><td>3F</td><td>{g1.floors.f3}</td><td>{g2.floors.f3}</td></tr>
        <tr><td>2F</td><td>{g1.floors.f2}</td><td>{g2.floors.f2}</td></tr>
        <tr><td>1F</td><td>{g1.floors.f1}</td><td>{g2.floors.f1}</td></tr>
      </tbody></table>
      <h4>怎么读这些数</h4>
      <p className="hint"><b>都是估算，没有实测。</b>效率是各级典型值相乘；PUE = 1 / 供电效率 + 制冷系数，只用来比较两代，不是设计值。标"公开报道"的来自厂商发布和行业媒体，没有独立实测；标"假设"的是本项目自己取的。</p>
      <p className="hint"><b>几个名词在这里的含义</b>：侧柜（Sidecar）= 机柜旁边的电源柜；CBU = 超级电容备电单元，管毫秒到十几秒；BBU = 锂电备电单元，管几秒到几分钟；TMU = 热管理单元，取代 CDU；空冷岛 = 屋面的干冷器阵列，取代冷却塔。<b>"空冷岛"没有查到公开定义，这是我的理解，请确认。</b></p>
      <p className="hint"><b>当前一代的依据</b>：结构按华为公开的《3D数据中心概要设计图库》强电、暖通动力两册（每个超节点一个供电单元；冷却塔 + 水力模块，没有冷机和蓄冷罐）。效率、备电时间、几用几备图纸上没有，是假设。</p>
      <p className="hint"><b>实现范围</b>：这一页是结构和估算的对比。冷却系统图和供电单线图只画了当前一代。</p>
    </aside>
    <main className="wb-main">
      <div className="pl-bar"><span className="hint">{g2.summary}</span><span className="grow" /><button onClick={() => ref.current && exportSvg(ref.current, 'aidc-generations.svg')}>导出 SVG</button></div>
      <svg ref={ref} viewBox={`0 0 ${W} 860`} className="wb-chart ar-svg" role="img" aria-label="两代架构对比">
        <path d={`M${W / 2} 16V560`} stroke="#d5dae0" strokeDasharray="2 5" />
        <Chain g={g1} x={30} y={44} w={half} /><Chain g={g2} x={W / 2 + 20} y={44} w={half} />
        <Backups g={g1} x={30} y={200} w={half} /><Backups g={g2} x={W / 2 + 20} y={200} w={half} />
        <Cooling g={g1} x={30} y={370} w={half} /><Cooling g={g2} x={W / 2 + 20} y={370} w={half} />
        <text x={30} y={528} className="gn-h">供电和制冷以外的变化</text>
        {['方面', '当前', '下一代', '对模型的影响', '依据'].map((h, i) => <text key={h} x={[30, 150, 400, 800, 1400][i]} y={552} className="gn-s">{h}</text>)}
        {OTHER_CHANGES.map((c, i) => <g key={c.topic}><path d={`M30 ${562 + i * 46}H${W - 30}`} stroke="#e3e7eb" />
          <text x={30} y={582 + i * 46} className="gn-t">{c.topic}</text>
          <foreignObject x={150} y={566 + i * 46} width={235} height={42}><div className="gn-note l">{c.now}</div></foreignObject>
          <foreignObject x={400} y={566 + i * 46} width={385} height={42}><div className="gn-note l">{c.next}</div></foreignObject>
          <foreignObject x={800} y={566 + i * 46} width={585} height={42}><div className="gn-note l">{c.impact}</div></foreignObject>
          <text x={1400} y={582 + i * 46} className="gn-s">{tag(c.conf)}</text></g>)}
      </svg>
    </main>
  </div>;
}
