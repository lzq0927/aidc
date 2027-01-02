// 总体架构：从最外层的园区一层一层讲到机柜，每一层有几个、多少卡、多少功率，供电和制冷在这一层长什么样。
// 数量和位置取自 model/campus.ts（3D 的园区布局也用它），所以这张图和 3D 是同一个规模。
// 园区有两种布局（src/sim/layout.js）：wuhu = 华为公开图纸的象限，pod = 本项目原来的 POD。③ 楼、④ 分区剖面和容量表按布局画；页面上可以切换（切换要重新加载）。
import { switchScene } from '../shell/scene-switch.ts';
import { CAMPUS, LAYOUTS, campusOf, type Layout, HV_SITES, capacity, groupOrigin, levels, DC_SITES, GEN_SITES } from '../../model/campus.ts';
import { Diagram } from './Diagram.tsx';
import { exportSvg } from './TopologyTab.tsx';
import { Cite } from './Cite.tsx';
import { hooks, setState } from './store.ts';
import { useLayoutEffect, useRef, useState } from 'react';

const C = { A: '#d99a00', B: '#7a4fe0', mv: '#b98a12', hv: '#5b6570', chs: '#1490d6', chr: '#e8691c', cw: '#1fa870', bat: '#f08a00', ink: '#27313b', line: '#8a949e' };
const num = (n: number) => n.toLocaleString('en-US');
/** 换布局：写进本地存储后重新加载（布局在加载时定，仿真、3D、这些图一起换）。 */
const switchLayout = (v: Layout) => switchScene('aidc.layout', v);
/** N 台里留 1 台备用的说法：4 → “3 用 1 备”。 */
const P0 = (n: number) => `${n - 1} 用 1 备`;
const mwText = (mw: number) => (mw >= 1000 ? `${(mw / 1000).toFixed(2)} GW` : mw >= 10 ? `${Math.round(mw)} MW` : mw >= 1 ? `${mw.toFixed(1)} MW` : `${Math.round(mw * 1000)} kW`);

/** 带标签的方块。 */
function Box({ x, y, w, h, t, s, fill = '#fff', stroke = C.line, bold = false, dash = false }: { x: number; y: number; w: number; h: number; t?: string; s?: string; fill?: string; stroke?: string; bold?: boolean; dash?: boolean }) {
  return <g><rect x={x} y={y} width={w} height={h} rx={3} fill={fill} stroke={stroke} strokeWidth={bold ? 1.8 : 1} strokeDasharray={dash ? '4 3' : undefined} />
    {t && <text x={x + w / 2} y={y + h / 2 + (s ? -2 : 4)} textAnchor="middle" className="ar-t">{t}</text>}
    {s && <text x={x + w / 2} y={y + h / 2 + 11} textAnchor="middle" className="ar-s">{s}</text>}</g>;
}
/** 框放不下的名称写在框外（上或下），带白色描边，压在线上也看得清。 */
const Out = ({ x, y, t, s }: { x: number; y: number; t: string; s?: string }) => <g className="ar-halo"><text x={x} y={y} textAnchor="middle" className="ar-t">{t}</text>{s && <text x={x} y={y + 13} textAnchor="middle" className="ar-s">{s}</text>}</g>;
const Ln = ({ p, c, w = 2, dash = false }: { p: number[][]; c: string; w?: number; dash?: boolean }) => <polyline points={p.map((q) => q.join(',')).join(' ')} fill="none" stroke={c} strokeWidth={w} strokeDasharray={dash ? '5 3' : undefined} strokeLinejoin="round" />;
/** 每一层左边的说明：层名、数量、卡数、功率、这一层的供电和制冷。 */
function Side({ y, n, name, lines, onGo, go }: { y: number; n: number; name: string; lines: string[]; onGo?: () => void; go?: string }) {
  return <g>
    <circle cx={34} cy={y + 20} r={13} fill={C.ink} /><text x={34} y={y + 25} textAnchor="middle" fill="#fff" className="ar-n">{n}</text>
    <text x={56} y={y + 26} className="ar-h">{name}</text>
    {lines.map((l, i) => <text key={i} x={22} y={y + 52 + i * 17} className="ar-p">{l}</text>)}
    {onGo && <g className="ar-go" onClick={onGo}><rect x={22} y={y + 58 + lines.length * 17} width={go!.length * 12 + 18} height={22} rx={6} fill="#fff" stroke="#9aa3ad" /><text x={31} y={y + 73 + lines.length * 17} className="ar-p" fill="#1a5ba6">{go}</text></g>}
  </g>;
}

/** 下一代设施下，图上的用语怎么换。整句的替换排在前面，单个词排在后面。
 *  结构不一样的地方（POD 剖面、容量表、楼层说明）在下面直接按 g2 分开写，不靠这张表；这张表只管两代共用的句子里的名词。 */
const G2_TERMS: [RegExp, string][] = [
  [/起机这段时间（仿真里约 30 秒）靠各超节点的 UPS 电池柜/, '失压约 1 秒后园区构网型储能带载；这 1 秒和起机期间靠侧柜的 CBU / BBU'],
  [/冷却塔、水泵、TMU 由冷源 UPS 供电，中压失电时不停（电池约 10 分钟，假设）/, '干冷器风机、补冷冷机、一次泵从中压取电，不经过直流电源；中压失电时靠蓄冷罐'],
  [/16 计算柜 \+ 4 互联柜/, '16+4 柜 · 2 侧柜 CBU/BBU'],
  [/冷却塔 CT-/, '干冷器 DRY-'], [/^CT-/, 'DRY-'], [/冷却塔/g, '干冷器'], [/(?<!补冷)冷机/g, '补冷冷机'],
  [/变压器 TX-/, 'SST-'], [/10 \/ 0\.4kV/, '10kV / 800V DC'], [/(?<!固态)变压器/g, '固态变压器'],
  [/UPS-/, '直流电源 DC-'], [/UPS/g, '800V 直流电源'], [/电池间/g, '储能电池'], [/锂电/g, '储能电池'],
  [/TMU（CDU）/g, 'TMU'], [/CDU/g, 'TMU'], [/电源框/g, 'DC/DC 框'],
];

export function ArchTab({ gen: fixed }: { gen?: 'gen1' | 'gen2' } = {}) {
  const ref = useRef<SVGSVGElement>(null), root = useRef<HTMLDivElement>(null);
  // 设施架构默认跟 3D 顶栏的选择一致；这里切换只影响这张图
  const [gen, setGen] = useState<'gen1' | 'gen2'>(() => { if (fixed) return fixed; try { return localStorage.getItem('aidc.gen') === 'gen2' ? 'gen2' : 'gen1'; } catch { return 'gen1'; } });
  const g2 = gen === 'gen2';
  // 下一代：整张图渲染完以后统一换用语（整棵子树按 gen 重新挂载，所以换回当前一代时文字是原样）
  useLayoutEffect(() => {
    if (!g2 || !root.current) return;
    const w = document.createTreeWalker(root.current, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) { let t = n.nodeValue || ''; for (const [re, to] of G2_TERMS) t = t.replace(re, to); if (t !== n.nodeValue) n.nodeValue = t; }
  }, [g2]);
  const L = Object.fromEntries(levels().map((l) => [l.id, l])), cap = capacity(), c = CAMPUS, go = hooks.arch, Z = c.zoneWord, wuhu = c.layout === 'wuhu', zone1 = wuhu ? '象限 1' : 'POD-1';
  // 分区的叫法夹在中文里时，拉丁字母的（POD）两边留空格
  const ZL = wuhu ? Z : ` ${Z}`, ZR = wuhu ? Z : `${Z} `, ZP = wuhu ? Z : ` ${Z} `;
  const other = campusOf(wuhu ? 'pod' : 'wuhu'), LO = Object.fromEntries(levels(other).map((l) => [l.id, l])), spare = P0(c.pod.towers);
  const X0 = 270, W = 1500;
  // 第 1 层：园区平面（米 → 像素）
  const s1 = 0.3, px = (x: number) => X0 + 60 + (x + 700) * s1, pz = (z: number) => 46 + (z + 870) * s1;
  // 第 2 层：一个组团的平面
  const Y2 = 400, s2 = 1.25, gx = (x: number) => X0 + 290 + x * s2, gz = (z: number) => Y2 + 152 + z * s2;
  const Y3 = 790, Y4 = 1060, Y5 = 1580, podW = 135, fx = (i: number) => X0 + 70 + i * (podW + 4);
  // 四层楼各放什么。当前一代按华为公开图纸：屋面是冷却塔和电池间，1F 是水力模块（板换 + 泵），没有冷机
  const FL = [['屋面', g2 ? '储能电池 · 干冷器' : '电池间 · 冷却塔', '#f1f3f5'], ['3F', '供电', '#fdf4dd'], ['2F', 'IT 机房', '#eaf1f8'], ['1F', g2 ? '冷源' : '水力模块', '#e3f4f1']] as const;
  // ④ 左边说明的行数（下一代少一行，图纸布局多一行“中压”），两个跳转按钮跟在“在 3D 里看”按钮下面
  const YL = Y4 + 58 + (9 + (g2 ? 0 : 1) + (wuhu ? 1 : 0)) * 17 + 32;
  const P = c.pod, towerMw = ((P.towers - 1) * P.chillerKw) / 1000, upsMw = mwText(P.upsKw / 1000), nU = 2 * c.snPerPod;

  return <div className="wb-two ar" ref={root} key={gen}>
    <aside className="ck-par">
      <h4>总体架构</h4>
      <p className="hint">现在是<b>{wuhu ? '芜湖图纸布局（象限）' : 'POD 布局'}</b>。从园区到一张卡共六层，右边分五张图画（最后一张把超节点、机柜、卡画在一起）：每一层里面有什么、供电和制冷在这一层怎么走。下面的表是每一层的数量。</p>
      <table className="pl-rows ar-tab"><thead><tr><th>层级<Cite level="drawing" text="一栋楼里的数量按华为公开的《3D数据中心概要设计图库》：每栋 52 个供电单元（这里一个供电单元带一个超节点，假设）、4 个象限。园区 12 栋楼、6 个组团的划分是本项目的假设。超节点 1,024 卡、16 计算柜 + 4 互联柜是 Atlas 950 的官方规格。" /></th><th>全园区</th><th>每个含卡</th><th>峰值 IT<Cite level="assumed" text="按计算柜峰值 140 kW、互联柜 20 kW 折算（本项目的假设），没有实测。" /></th></tr></thead>
        <tbody>{levels().map((l) => <tr key={l.id}><td>{l.name}</td><td>{num(l.count)}</td><td>{num(l.cards)}</td><td>{mwText(l.itMw)}</td></tr>)}</tbody></table>
      <h4>容量核算（峰值口径）<Cite level="derived" text="由上表的峰值 IT 功率和设备台数推算：PUE、220kV 主变容量、柴发和降压站的单机容量都是本项目的假设或按台数倒推的，不是选型结果。" /></h4>
      <table className="pl-rows"><tbody>
        <tr><td>IT 负载</td><td>{mwText(cap.itMw)}</td></tr>
        <tr><td>含制冷和损耗</td><td>{mwText(cap.totalMw)}（PUE {c.pue}）</td></tr>
        <tr><td>220kV 主变</td><td>{c.hv.stations} 座 × {c.hv.txPerStation} 台 × {c.hv.txMva} MVA = {num(cap.hvMva)} MVA；每站坏一台剩 {num(cap.hvN1Mva)} MVA，{cap.hvOk ? '够用' : '不够'}</td></tr>
        <tr><td>组团降压站</td><td>{c.stepDown.tx} 台主变 2 用 1 备，倒推每台约 {Math.round(cap.stepDownMvaEach)} MVA</td></tr>
        <tr><td>组团柴发</td><td>{c.gens.sets} 组 × {c.gens.perSet} 台，{c.gens.sets - 1} 用 1 备，倒推单机约 {cap.genMwEach.toFixed(1)} MW</td></tr>
        {g2 ? <>
          <tr><td>超节点供电</td><td>每个超节点一套：A / B 两侧各一台 SST + 直流电源，单侧 {upsMw}（2N，假设）；超节点峰值 {mwText(cap.snPeakKw / 1000)}，{cap.upsSingleOk ? '单侧带得动' : '单侧带不动，剩一侧时要功率封顶'}</td></tr>
          <tr><td>{ZR}制冷</td><td>{P.towers} 台干冷器 {spare}，设计点（32°C）下 {P.towers - 1} 台共 {mwText(towerMw)}；高温天 {P.chillers} 台补冷冷机投入，有蓄冷罐（都是假设）</td></tr>
        </> : <>
          <tr><td>超节点供电</td><td>每个超节点一个供电单元：A / B 两侧各一台变压器 + {P.upsPerSide} 台 600kVA UPS，单侧 {upsMw}（2N；kVA 按 kW 算是假设）；超节点峰值 {mwText(cap.snPeakKw / 1000)}，{cap.upsSingleOk ? '单侧带得动，剩一侧时不用功率封顶' : '单侧带不动，剩一侧时要功率封顶'}</td></tr>
          <tr><td>{ZR}制冷</td><td>{P.towers} 台冷却塔 {spare}，{P.towers - 1} 台共 {mwText(cap.podTowerKw / 1000)}；水力模块 {P.pumpSets} 组泵 2 用 1 备，2 组共 {mwText(cap.podPumpKw / 1000)}；两者取小 {mwText(cap.podCoolKw / 1000)}，{ZR}峰值 {mwText(cap.podIt)}（{c.snPerPod} 个超节点）。没有冷机和蓄冷罐。几用几备、单台和单组的容量是假设</td></tr>
        </>}
      </tbody></table>
      <h4>两种布局的来历</h4>
      <p className="hint"><b>芜湖图纸</b>：华为公开的《3D数据中心概要设计图库》里的分区。一栋楼 4 个象限，每个象限 13 个供电单元（本项目按一个供电单元带一个 1024 卡的超节点，这个对应是假设）、13 台冷却塔、3 个水力模块撬块，象限内共用、象限之间不连。全园区 {num((wuhu ? L : LO).sn.count)} 个超节点、{num((wuhu ? L : LO).campus.cards)} 张卡。</p>
      <p className="hint"><b>POD</b>：本项目原来的划分。一栋楼 12 个 POD，每个 POD 4 个超节点、自带 4 台冷却塔和一个水力模块。全园区 {num((wuhu ? LO : L).sn.count)} 个超节点、{num((wuhu ? LO : L).campus.cards)} 张卡。<b>图纸里没有 POD 这个词</b>，也没有超节点；POD 是本项目的叫法和分法。</p>
      <p className="hint">右上角可以换布局。换了以后页面重新加载，仿真、3D 和这里的图一起换。</p>
      <h4>参照和假设</h4>
      <p className="hint">四层堆叠（供冷 / IT / 供电 / 备电，电池间和冷却塔在屋面）、楼内机电预制、园区配 220kV 变电站，参照的是华为 2026 年 9 月在芜湖发布的 3D 数据中心的公开报道。</p>
      {g2 ? <p className="hint"><b>下一代的楼内结构</b>公开图纸里没有：固态变压器、800V 直流、侧柜、干冷器、补冷冷机和蓄冷罐的台数和容量，是在当前一代的分区上换设备推演出来的，全部算假设。</p>
        : <p className="hint"><b>楼内供电和冷却的结构</b>按华为公开的《3D数据中心概要设计图库》强电、暖通动力两册：一个供电单元 2 台变压器、每侧 5 台 600kVA UPS 各带电池柜，低压侧有母联；冷却塔 + 水力模块（板换 + 泵），没有冷机和蓄冷罐；TMU（图名叫 CDU）在一层平台上。{wuhu ? '图纸上没有超节点，这里按一个供电单元带一个超节点处理；哪几个供电单元接哪一对中压母线是按序号排的。' : '图纸上没有 POD 和超节点，这里按一个供电单元带一个超节点处理；冷却塔和水力模块在图纸上按象限共用，这里摊到每个 POD。'}几用几备、电池备电时间、泵组和冷却塔的容量图纸上没有，是假设。</p>}
      <p className="hint"><b>和官方口径不一样的</b>：官方单栋 168 MW、承载十万卡；这里一栋楼 {num(L.building.cards)} 卡、峰值 {mwText(L.building.itMw)}，同样的规模拆成了更多栋。楼的尺寸、组团划分、降压站和柴发的配置官方没有公开，是本项目的假设；柴发单机和降压站主变的容量是按台数倒推的，不是选型（倒推出的柴发单机偏大，说明台数还要加）。</p>
      <p className="hint"><b>仿真范围</b>：{wuhu ? `只有 1 号楼（4 个象限、${c.simulatedPods * c.snPerPod} 个超节点、${num(L.building.cards)} 卡）逐柜仿真` : `只有 1 号楼整栋和 2 号楼南排（${c.simulatedPods} 个 POD、${num(c.simulatedPods * L.pod.cards)} 卡）逐柜仿真`}，3D 里其余的楼和 220kV 变电站只有外观。功率是按机柜峰值 {c.cabPeakKw} kW 算的设计值，没有实测。</p>
    </aside>
    <main className="wb-main">
      <div className="pl-bar"><span className="hint">每一层左边的按钮跳到 3D 里对应的位置；{ZR}那一层可以跳到冷却系统图和供电单线图看每一根管线。</span><span className="grow" /><span className="hint">布局</span><span className="seg" title="芜湖图纸 = 华为公开图纸的分区（象限）；POD = 本项目原来的划分。切换后页面重新加载">{LAYOUTS.map((v) => <button key={v} className={c.layout === v ? 'on' : ''} onClick={() => v !== c.layout && switchLayout(v)}>{campusOf(v).layoutName}</button>)}</span><span className="seg" hidden={!!fixed}>{(['gen1', 'gen2'] as const).map((g) => <button key={g} className={gen === g ? 'on' : ''} onClick={() => setGen(g)}>{g === 'gen1' ? '当前一代' : '下一代'}</button>)}</span><button onClick={() => ref.current && exportSvg(ref.current, `aidc-architecture-${gen}.svg`)}>导出 SVG</button></div>
      <Diagram title="分层架构 · 园区到算力卡"><svg ref={ref} viewBox={`0 0 ${W} 1800`} className="wb-chart ar-svg" role="img" aria-label="总体分层架构">
        {[390, 780, 1050, 1570].map((y) => <path key={y} d={`M12 ${y}L${W - 12} ${y}`} stroke="#d5dae0" strokeDasharray="2 5" />)}

        {/* ① 园区 */}
        <Side y={20} n={1} name="园区" lines={[`${L.building.count} 栋机房楼 + ${c.genBuildings} 栋柴发楼 · ${L.pod.count} 个${ZL}`, `${num(L.campus.cards)} 张 NPU 卡`, `峰值 IT ${mwText(cap.itMw)}，总用电 ${mwText(cap.totalMw)}`, `供电：${c.hv.stations} 座 220kV 站，110kV 送各组团`, `制冷：不设集中冷站，每个${ZP}自带`]} go="在 3D 里看整个园区" onGo={go ? () => go('park') : undefined} />
        <rect x={px(-720)} y={pz(200) - 4} width={1900 * s1} height={8} fill="#c9ced3" /><text x={px(1180)} y={pz(200) + 18} textAnchor="end" className="ar-s">市政道路 · 园区大门</text>
        {HV_SITES.map((h) => <g key={h.id}><Box x={px(h.x - 75)} y={pz(h.z - 65)} w={150 * s1} h={130 * s1} t={h.id} fill="#eef0f2" stroke={C.hv} bold /><Out x={px(h.x)} y={h.id === 'B' ? pz(h.z - 65) + 130 * s1 + 15 : pz(h.z - 65) - 19} t={`220kV 站 ${h.id}`} s={`${c.hv.txPerStation} × ${c.hv.txMva} MVA`} /></g>)}
        {Array.from({ length: c.groups }, (_, g) => { const o = groupOrigin(g), hv = HV_SITES.reduce((a, b) => (Math.hypot(b.x - o.x, b.z - o.z) < Math.hypot(a.x - o.x, a.z - o.z) ? b : a));
          return <g key={g}>
            <Ln p={[[px(hv.x), pz(hv.z)], [px(hv.x), pz(o.z - 100)], [px(o.x - 124), pz(o.z - 100)], [px(o.x - 124), pz(o.z)]]} c={C.hv} w={1.2} dash />
            <rect x={px(o.x - 150)} y={pz(o.z - 26)} width={52 * s1} height={52 * s1} fill="#eef0f2" stroke={C.hv} />
            <rect x={px(o.x - 94)} y={pz(o.z - 11)} width={16 * s1} height={22 * s1} fill="#fbf3d6" stroke={C.mv} />
          </g>; })}
        {DC_SITES.map((d) => { const h = c.dcSize / 2, sim = d.id === 1;
          return <g key={d.id}>
            <rect x={px(d.x - h)} y={pz(d.z - h)} width={c.dcSize * s1} height={c.dcSize * s1} fill={sim ? '#cfe2f7' : '#cfd6dd'} stroke={sim ? '#2b7fd9' : '#5b6570'} strokeWidth={sim ? 1.8 : 0.8} />
            <text x={px(d.x)} y={pz(d.z) + 4} textAnchor="middle" className="ar-t">{d.id} 号楼</text>
          </g>; })}
        {GEN_SITES.map((g) => <g key={g.id}><rect x={px(g.x - c.genBldW / 2)} y={pz(g.z - c.genBldD / 2)} width={c.genBldW * s1} height={c.genBldD * s1} fill="#f3e6bf" stroke="#a8842a" strokeWidth={0.8} /><text x={px(g.x)} y={pz(g.z) + 4} textAnchor="middle" className="ar-s">G{g.id}</text></g>)}
        <text x={px(700)} y={pz(-560)} className="ar-s">方块 = 机房楼（12 栋，3 排 × 4 栋，实心方形，屋面有电池间和冷却塔）</text>
        <text x={px(700)} y={pz(-510)} className="ar-s">黄块 = 柴发楼（北端 4 栋、南端 4 栋，长方形）</text>
        <text x={px(700)} y={pz(-460)} className="ar-s">小方块 = 110kV 降压站，各带东边两栋楼；虚线 = 110kV 进线（示意）</text>
        <text x={px(700)} y={pz(-410)} className="ar-s">蓝色 = 逐柜仿真的范围（{wuhu ? '1 号楼整栋，4 个象限' : '1 号楼整栋 + 2 号楼南排，16 个 POD'}）。北 ↑</text>
        {g2 && <text x={px(700)} y={pz(-360)} className="ar-s" fill="#b25e00">下一代：每座降压站旁有构网型储能的变流升压舱（橙点），电池在各楼屋面；屋面是空冷岛</text>}
        {g2 && Array.from({ length: c.groups }, (_, g) => { const o = groupOrigin(g); return <circle key={g} cx={px(o.x - 141)} cy={pz(o.z + 54)} r={4} fill="#f08a00" />; })}

        {/* ② 组团 */}
        <Side y={Y2} n={2} name="组团" lines={[`每个园区 ${c.groups} 个；一座降压站带 ${c.buildingsPerGroup} 栋方形楼`, `${num(L.group.cards)} 张卡 · 峰值 IT ${mwText(L.group.itMw)}`, `供电：110kV 降压站（${c.stepDown.tx} 台主变）→ 10kV`, `　　　${c.gens.sets} 组柴发（每组 ${c.gens.perSet} 台，在柴发楼里）经 ATS 切换`, wuhu ? '　　　10kV 进楼后分到各象限的中压组（每象限 3 组）' : '　　　A、B 两条中压干线沿每排 POD 背面的夹层进楼', '制冷：没有组团级设备']} go="在 3D 里看 1 号组团" onGo={go ? () => go('group') : undefined} />
        <rect x={gx(-170)} y={gz(-106)} width={420 * s2} height={282 * s2} rx={6} fill="#f7f8f9" stroke={C.line} />
        {c.dcX.map((dx, k) => <g key={k}>
          <rect x={gx(dx - 67)} y={gz(-66)} width={134 * s2} height={132 * s2} fill="#eef0f2" stroke="#5b6570" strokeWidth={1} />
          {wuhu ? <>{[32, -32].map((z) => [0, 1].map((i) => <rect key={`${z}${i}`} x={gx(dx - 60 + i * 60)} y={gz(z - 24)} width={60 * s2} height={48 * s2} fill={k === 0 ? '#cfe2f7' : '#dfe5ea'} stroke={k === 0 ? '#2b7fd9' : '#5b6570'} strokeWidth={0.8} />))}
            <text x={gx(dx)} y={gz(0) + 4} textAnchor="middle" className="ar-t">{k + 1} 号楼 · 4 个象限</text></>
            : <>{[54, 0, -54].map((z) => Array.from({ length: 4 }, (_, i) => { const sim = k === 0 || z === 54; return <rect key={`${z}${i}`} x={gx(dx - 60 + i * 30)} y={gz(z - 12)} width={30 * s2} height={24 * s2} fill={sim ? '#cfe2f7' : '#dfe5ea'} stroke={sim ? '#2b7fd9' : '#5b6570'} strokeWidth={0.8} />; }))}
              <text x={gx(dx)} y={gz(27) + 1} textAnchor="middle" className="ar-t">{k + 1} 号楼</text><text x={gx(dx)} y={gz(-27) + 4} textAnchor="middle" className="ar-s">南、中、北三排各 4 个 POD</text></>}
          <Box x={gx(dx - 35)} y={gz(c.genBldSouthZ - c.genBldD / 2)} w={70 * s2} h={c.genBldD * s2} t={`柴发楼 G${k + 1}`} s={`${c.genSetsPerBuilding} 组 × ${c.gens.perSet} 台`} fill="#fbf3d6" stroke="#a8842a" />
          <Ln p={[[gx(dx - 35), gz(118 + k * 8)], [gx(-82 - k * 4), gz(118 + k * 8)], [gx(-82 - k * 4), gz(14)]]} c={C.mv} w={2} dash />
        </g>)}
        <Box x={gx(-150)} y={gz(-26)} w={52 * s2} h={52 * s2} t="降压站" s={`${c.stepDown.tx} 台主变`} fill="#eef0f2" stroke={C.hv} bold /><Out x={gx(-150) + 26 * s2} y={Math.min(gz(-26), gz(26)) - 8} t="110kV / 10kV" />
        <Box x={gx(-96)} y={gz(-14)} w={20 * s2} h={28 * s2} t="中压" s="ATS" fill="#fbf3d6" stroke={C.mv} bold />
        {g2 && <g><Box x={gx(-160)} y={gz(42)} w={38 * s2} h={24 * s2} t="储能" fill="#fde9cf" stroke={C.bat} bold /><Out x={gx(-160) + 19 * s2} y={Math.max(gz(42), gz(42) + 24 * s2) + 15} t="构网型储能" s="变流升压舱" /><Ln p={[[gx(-122), gz(54)], [gx(-90), gz(54)], [gx(-90), gz(14)]]} c={C.bat} w={2.4} /></g>}
        <Box x={gx(77)} y={gz(126)} w={16 * s2} h={34 * s2} t="油罐" />
        <Ln p={[[gx(-98), gz(0)], [gx(-96), gz(0)]]} c={C.mv} w={3} />
        {([[C.A, -74, 40.5, -13], [C.B, -70, 38, -15.5]] as const).map(([col, x, zo, zm]) => <g key={col}>{[1, -1].map((s) => <Ln key={s} p={[[gx(-76), gz(s * 3)], [gx(x), gz(s * 3)], [gx(x), gz(s * zo)], [gx(219), gz(s * zo)]]} c={col} w={2} />)}<Ln p={[[gx(x), gz(zm)], [gx(219), gz(zm)]]} c={col} w={2} /></g>)}
        <text x={gx(-170) + 8} y={gz(176) - 8} className="ar-s">{wuhu ? '蓝色的象限逐柜仿真（1 号楼整栋）' : '蓝色的 POD 逐柜仿真（1 号楼三排 + 2 号楼南排）'}</text>
        <g transform={`translate(${gx(275)} ${Y2 + 40})`}>
          <text className="ar-t" y={0}>一个组团的电是这样来的</text>
          {['220kV 站 → 110kV 线路 → 组团降压站', `降压站 ${c.stepDown.tx} 台主变（2 用 1 备）→ 10kV 中压母线`, `市电失压：${c.gens.sets} 组柴发起机并机（${c.gens.sets - 1} 用 1 备），ATS 切到柴发`, '起机这段时间（仿真里约 30 秒）靠各超节点的 UPS 电池柜', `中压母线 → ${ZR}里的中压组（A 黄、B 紫两段母线，中间有母联）→ 每个超节点的两台变压器`, '冷却塔、水泵、TMU 由冷源 UPS 供电，中压失电时不停（电池约 10 分钟，假设）'].map((t, i) => <text key={i} y={24 + i * 20} className="ar-p">{i + 1}. {t}</text>)}
          <Ln p={[[0, 160], [26, 160]]} c={C.mv} w={3} /><text x={32} y={164} className="ar-s">10kV</text><Ln p={[[80, 160], [106, 160]]} c={C.A} w={3} /><text x={112} y={164} className="ar-s">A 路</text><Ln p={[[150, 160], [176, 160]]} c={C.B} w={3} /><text x={182} y={164} className="ar-s">B 路</text><Ln p={[[220, 160], [246, 160]]} c={C.mv} w={2} dash /><text x={252} y={164} className="ar-s">柴发</text>
        </g>

        {/* ③ 机房楼 */}
        <Side y={Y3} n={3} name="机房楼（剖面）" lines={wuhu ? [`方形楼，${c.podsPerBuilding} 个象限，各一个主机房`, '（左边把四个象限并排画成剖面，示意）', `${num(L.building.cards)} 张卡 · 峰值 IT ${mwText(L.building.itMw)}`, '四层垂直堆叠，每个象限是一个冷源分区：', '　冷却塔和水力模块象限内共用，象限之间不连', '供电从上往下，冷量从下往上，路径都很短']
          : [`实心方形楼，${c.podsPerBuilding} 个 POD 分南、中、北三排`, '（左边画的是其中一排的剖面，三排相同）', `${num(L.building.cards)} 张卡 · 峰值 IT ${mwText(L.building.itMw)}`, '四层垂直堆叠，每个 POD 是一根独立的"柱子"：', '　上下四层只服务自己，坏一个不牵连邻居', '供电从上往下，冷量从下往上，路径都很短']} go="在 3D 里看 1 号楼" onGo={go ? () => go('building') : undefined} />
        {FL.map(([f, what, fill], r) => <g key={f}><text x={X0 + 60} y={Y3 + 44 + r * 52} textAnchor="end" className="ar-t">{f}</text><text x={X0 + 60} y={Y3 + 57 + r * 52} textAnchor="end" className="ar-s">{wuhu && r === 3 && !g2 ? '水力模块 · TMU' : what}</text>
          {Array.from({ length: 4 }, (_, i) => <rect key={i} x={fx(i)} y={Y3 + 22 + r * 52} width={podW} height={48} fill={fill} stroke={i === 0 ? '#2b7fd9' : C.line} strokeWidth={i === 0 ? 1.8 : 0.8} />)}</g>)}
        {Array.from({ length: 4 }, (_, i) => <g key={i}><text x={fx(i) + podW / 2} y={Y3 + 14} textAnchor="middle" className="ar-t">{wuhu ? `象限 ${i + 1}` : `POD-${i + 1}`}</text>
          <text x={fx(i) + podW / 2} y={Y3 + 51} textAnchor="middle" className="ar-s">{g2 ? `${P.towers} 干冷器 · 储能电池` : `${P.towers} 冷却塔 · 电池间`}</text><text x={fx(i) + podW / 2} y={Y3 + 103} textAnchor="middle" className="ar-s">{g2 ? `${nU} 台 SST · 800V 直流` : `${nU} 变压器 · ${nU} 组 UPS`}</text>
          <text x={fx(i) + podW / 2} y={Y3 + 155} textAnchor="middle" className="ar-s">{c.snPerPod} 超节点 · {num(L.pod.cards)} 卡</text><text x={fx(i) + podW / 2} y={Y3 + 207} textAnchor="middle" className="ar-s">{g2 ? `补冷冷机 × ${P.chillers} · 蓄冷罐` : wuhu ? `${P.pumpSets} 撬块 · ${c.snPerPod} 组 TMU` : `水力模块 · ${P.pumpSets} 组泵`}</text></g>)}
        <text x={fx(0)} y={Y3 + 248} className="ar-s">蓝框的这一{wuhu ? '个象限' : '根柱子'}在下一层放大。3F 的供电是每个超节点一套（一个{ZL} {c.snPerPod} 套）。</text>
        {(() => { const x0 = fx(4) + 90, y0 = Y3 + 30, k = 1.45, bx = (x: number) => x0 + (x + 67) * k, bz = (z: number) => y0 + (66 - z) * k;
          return <g>
            <text x={x0} y={Y3 + 14} className="ar-t">一栋楼的平面（约 134 × 132 米，实心方形）</text>
            <rect x={bx(-67)} y={bz(66)} width={134 * k} height={132 * k} fill="#eef0f2" stroke="#5b6570" />
            {wuhu ? <>{([[32, 0], [-32, 2]] as const).map(([z, q]) => [0, 1].map((i) => <g key={`${z}${i}`}><rect x={bx(-60 + i * 60)} y={bz(-z + 24)} width={60 * k} height={48 * k} fill="#dfe5ea" stroke="#5b6570" strokeWidth={0.8} />
                <text x={bx(-30 + i * 60)} y={bz(-z) - 2} textAnchor="middle" className="ar-t">象限 {q + i + 1}</text><text x={bx(-30 + i * 60)} y={bz(-z) + 12} textAnchor="middle" className="ar-s">主机房 · {c.snPerPod} 超节点</text></g>))}
              <text x={bx(0)} y={bz(0) + 4} textAnchor="middle" className="ar-s">楼内通道 · 风墙间在主机房两侧</text>
              <text x={x0} y={bz(-66) + 16} className="ar-s">每个象限屋面：{g2 ? '干冷器（空冷岛）+ 储能电池' : `${P.towers} 台冷却塔 + 电池间`}。象限的编号和位置是示意</text></>
              : <>{([[54, '南排'], [0, '中排'], [-54, '北排']] as const).map(([z, n], r) => <g key={n}>{Array.from({ length: 4 }, (_, i) => <g key={i}><rect x={bx(-60 + i * 30)} y={bz(-z + 12)} width={30 * k} height={24 * k} fill="#dfe5ea" stroke="#5b6570" strokeWidth={0.8} /><text x={bx(-45 + i * 30)} y={bz(-z) + 4} textAnchor="middle" className="ar-s">POD-{r * 4 + i + 1}</text></g>)}<text x={bx(67) + 8} y={bz(-z) + 4} className="ar-s">{n}</text></g>)}
                {[27, -27].map((z) => <text key={z} x={bx(0)} y={bz(z) + 4} textAnchor="middle" className="ar-s">楼内通道 · 电缆和管线夹层</text>)}
                <text x={x0} y={bz(-66) + 16} className="ar-s">每排屋面：{g2 ? '干冷器（空冷岛）+ 储能电池' : '冷却塔 + 电池间'}</text></>}
          </g>; })()}

        {/* ④ 分区（象限 / POD）。当前一代按华为公开图纸：每个超节点一个供电单元；冷却塔 → 水力模块（板换 + 泵）→ TMU，没有冷机和蓄冷罐 */}
        <Side y={Y4} n={4} name={`${Z}（剖面放大）`} lines={[wuhu ? `每栋楼 ${c.podsPerBuilding} 个；一个冷源分区，${c.snPerPod} 个超节点` : `每栋楼 ${c.podsPerBuilding} 个；独立的供电和冷源单元`, `${num(L.pod.cards)} 张卡 · 峰值 IT ${mwText(L.pod.itMw)}`,
          ...(g2 ? ['供电 2N：每个超节点一套，A、B 各一台', '　　　SST + 直流电源（单侧 ' + upsMw + '）', '　　　+ 2F 侧柜 CBU / BBU', `制冷：屋面 ${P.towers} 台干冷器（空冷岛）`, `　　　${spare}；高温天补冷冷机投入，`, `　　　有蓄冷罐；${P.cdus} 组 TMU 隔开一、二次侧`]
            : ['供电 2N：每个超节点一个供电单元，', `　　　A、B 各一台变压器 + ${P.upsPerSide} 台 600kVA`, `　　　UPS（单侧 ${upsMw}）+ 屋面电池柜`, `制冷：${P.towers} 台冷却塔 ${spare} → 水力模块`, `　　　（板换 + ${P.pumpSets} 组泵 2 用 1 备）→ ${P.cdus} 组`, `　　　TMU（各 ${P.tmuPerSn} 台）。没有冷机、蓄冷罐`, '　　　几用几备是假设']),
          ...(wuhu ? [`中压：${c.mvGroups.length} 个中压组，各带 ${c.mvGroups.join(' / ')} 个超节点`] : []),
          `另有 4 个存储柜 + 2 个管理柜`]} go={wuhu ? '在 3D 里看象限 1' : '在 3D 里看 POD-1'} onGo={go ? () => go('pod') : undefined} />
        {/* ④ 图纸布局：一个象限的剖面。13 个供电单元（= 超节点）并排，屋面 13 台冷却塔，1F 是 TMU 平台和 3 个水力模块撬块。位置和连线是示意 */}
        {wuhu && (() => { const x0 = X0 + 110, w = 1040, fh = 112, y0 = Y4 + 24, fy = (r: number) => y0 + r * fh, n = c.snPerPod, cw = 76, cx = (k: number) => x0 + 38 + k * cw, bw = 70, rx = x0 + 16;
          let k0 = 0; const grp = c.mvGroups.map((m, i) => { const a = k0; k0 += m; return { g: i + 1, a, b: k0 - 1 }; });
          const skid = (i: number) => x0 + 60 + i * 150;
          return <g>
            {FL.map(([f, what, fill], r) => <g key={f}><rect x={x0} y={fy(r)} width={w} height={fh - 6} fill={fill} stroke={C.line} /><text x={x0 - 10} y={fy(r) + 48} textAnchor="end" className="ar-t">{f}</text><text x={x0 - 10} y={fy(r) + 62} textAnchor="end" className="ar-s">{r === 3 ? 'TMU 平台 · 水力模块' : what}</text></g>)}
            {/* 冷却水（绿）：屋面 13 台冷却塔共用集管 ↔ 立管 ↔ 1F 的 3 个水力模块撬块 */}
            <Ln p={[[rx, fy(0) + 40], [cx(n - 1) + bw / 2, fy(0) + 40]]} c={C.cw} w={3} /><Ln p={[[rx, fy(0) + 40], [rx, fy(3) + 85], [skid(0), fy(3) + 85]]} c={C.cw} w={3} />
            {Array.from({ length: P.pumpSets }, (_, i) => <g key={i}>
              {i > 0 && <Ln p={[[skid(i - 1) + 120, fy(3) + 85], [skid(i), fy(3) + 85]]} c={C.cw} w={3} />}
              <Ln p={[[skid(i) + 60, fy(3) + 56], [skid(i) + 60, fy(3) + 68]]} c={C.chs} />
              <Box x={skid(i)} y={fy(3) + 68} w={120} h={34} t={`水力模块 HM-${i + 1}`} s="撬块：板换 + 泵" />
            </g>)}
            <text x={skid(P.pumpSets) + 10} y={fy(3) + 82} className="ar-s">3 个撬块 2 用 1 备（假设）；没有冷机和蓄冷罐。</text>
            <text x={skid(P.pumpSets) + 10} y={fy(3) + 96} className="ar-s">风墙（带约 10% 的风冷热量）和补水这里没有画，见冷却系统图。</text>
            {/* 一次侧：分 / 集水器沿 TMU 平台贯通 */}
            <Ln p={[[x0 + 34, fy(3) + 44], [cx(n - 1) + bw, fy(3) + 44]]} c={C.chs} w={4} /><Ln p={[[x0 + 34, fy(3) + 54], [cx(n - 1) + bw, fy(3) + 54]]} c={C.chr} w={4} />
            {/* 3F：中压组（每组一对 A / B 母线段，中间有母联） */}
            {grp.map(({ g, a, b }) => <g key={g}><rect x={cx(a)} y={fy(1) + 5} width={cx(b) + bw - cx(a)} height={17} rx={3} fill="#fbf3d6" stroke={C.mv} />
              <text x={(cx(a) + cx(b) + bw) / 2} y={fy(1) + 17} textAnchor="middle" className="ar-s" fill={C.ink}>中压组 {g}：10kV 进线 A / B → 母线段 A / B（有母联）</text></g>)}
            {Array.from({ length: n }, (_, k) => { const x = cx(k), spare = k >= n - c.standbyPerPod;
              return <g key={k}>
                <Ln p={[[x + bw / 2, fy(0) + 40], [x + bw / 2, fy(0) + 32]]} c={C.cw} /><Box x={x + 3} y={fy(0) + 8} w={64} h={24} t={`CT-${k + 1}`} />
                <Box x={x} y={fy(0) + 58} w={bw} h={36} t="电池柜" s="A 5 · B 5" stroke={C.bat} bold />
                {([['A', 0, C.A], ['B', 37, C.B]] as const).map(([S, dx, col]) => <g key={S}>
                  <Ln p={[[x + dx + 16, fy(1) + 22], [x + dx + 16, fy(1) + 32]]} c={col} w={2.2} />
                  <Box x={x + dx} y={fy(1) + 32} w={33} h={44} t={g2 ? 'SST' : `TX-${S}`} s={g2 ? `DC-${S}` : 'UPS'} stroke={col} bold />
                  <Ln p={[[x + dx + 16, fy(1) + 76], [x + dx + 16, fy(2) + 26]]} c={col} w={2.2} />
                </g>)}
                <Box x={x} y={fy(2) + 26} w={bw} h={48} t={`超节点 ${k + 1}`} s={spare ? '热备' : '16+4 柜'} fill={spare ? '#f1f4f7' : '#fff'} stroke={C.ink} bold dash={spare} />
                <Ln p={[[x + 24, fy(3) + 6], [x + 24, fy(2) + 74]]} c={C.chs} /><Ln p={[[x + 46, fy(2) + 74], [x + 46, fy(3) + 6]]} c={C.chr} />
                <Box x={x} y={fy(3) + 6} w={bw} h={26} t="TMU ×4" fill="#fff" stroke={C.chs} bold />
                <Ln p={[[x + 24, fy(3) + 32], [x + 24, fy(3) + 44]]} c={C.chs} /><Ln p={[[x + 46, fy(3) + 54], [x + 46, fy(3) + 32]]} c={C.chr} />
              </g>; })}
            {!g2 && <text x={x0} y={fy(3) + 122} className="ar-s">每个供电单元：TX-A / TX-B（3150kVA，低压侧有母联、电气联锁）→ 每侧 5 台 600kVA UPS ← 屋面电池柜 → A / B 母线槽下到 2F。冷源 UPS 从中压引出，带冷却塔、水泵、TMU。</text>}
            {!g2 && <text x={x0} y={fy(3) + 137} className="ar-s">2F 一个象限一个主机房；每个超节点 16 计算柜 + 4 互联柜。{n - c.standbyPerPod + 1} ~ {n} 号是热备。TMU 在 1F 平台上，二次侧立管穿楼板上来（图纸）。设备在图上的位置是示意。</text>}
            {g2 && <text x={x0} y={fy(3) + 122} className="ar-s" fill="#b25e00">下一代在图纸布局下没有单独画：沿用这张剖面，只把设备名称换成下一代的；补冷冷机、蓄冷罐、储能电池、侧柜没有画出来。</text>}
          </g>; })()}
        {!wuhu && (() => { const x0 = X0 + 110, w = 1040, fh = 112, y0 = Y4 + 24, fy = (r: number) => y0 + r * fh, R = x0 + w;
          const snx = (k: number) => x0 + 50 + k * 232 + (k > 1 ? 90 : 0), ux = (k: number) => snx(k) - 8, cwx = x0 + 570;   // ux = 供电单元左边；cwx = 冷却水立管（走 2、3 号超节点之间的空处）
          const ct = (i: number) => x0 + 330 + i * 110;
          // 1F 的冷源设备：当前一代是水力模块的 3 组泵（各带板换），下一代是 4 台补冷冷机
          const src = g2 ? [110, 200, 320, 410].map((o, i) => ({ x: x0 + o, w: 80, t: `补冷 CH-${i + 1}`, s: '高温天投入' })) : [320, 406, 492].slice(0, P.pumpSets).map((o, i) => ({ x: x0 + o, w: 76, t: `泵组 HM-${i + 1}`, s: '板换 + 泵' }));
          return <g>
            {FL.map(([f, what, fill], r) => <g key={f}><rect x={x0} y={fy(r)} width={w} height={fh - 6} fill={fill} stroke={C.line} /><text x={x0 - 10} y={fy(r) + 48} textAnchor="end" className="ar-t">{f}</text><text x={x0 - 10} y={fy(r) + 62} textAnchor="end" className="ar-s">{what}</text></g>)}
            {/* 冷却水（绿）：屋面冷却塔 ↔ 1F 水力模块的板换 */}
            <Ln p={[[ct(0) + 40, fy(0) + 46], [ct(3) + 40, fy(0) + 46]]} c={C.cw} w={3} /><Ln p={[[cwx, fy(0) + 46], [cwx, fy(3) + 30], [src[0].x + src[0].w / 2, fy(3) + 30]]} c={C.cw} w={3} />
            {[0, 1, 2, 3].map((i) => <g key={i}><Ln p={[[ct(i) + 40, fy(0) + 46], [ct(i) + 40, fy(0) + 36]]} c={C.cw} /><Box x={ct(i)} y={fy(0) + 6} w={80} h={30} t={`冷却塔 CT-${i + 1}`} /></g>)}
            {src.map((b, i) => <g key={i}><Ln p={[[b.x + b.w / 2, fy(3) + 30], [b.x + b.w / 2, fy(3) + 42]]} c={C.cw} /><Box x={b.x} y={fy(3) + 42} w={b.w} h={34} t={b.t} s={b.s} /><Ln p={[[b.x + b.w / 2, fy(3) + 76], [b.x + b.w / 2, fy(3) + 86]]} c={C.chs} /></g>)}
            {/* 一次侧：分 / 集水器 → 立管到 2F 的 CDU */}
            <Ln p={[[x0 + 50, fy(3) + 86], [R - 150, fy(3) + 86]]} c={C.chs} w={5} /><Ln p={[[x0 + 50, fy(3) + 96], [R - 150, fy(3) + 96]]} c={C.chr} w={5} />
            <text x={R - 144} y={fy(3) + 90} className="ar-s">分水器（供）</text><text x={R - 144} y={fy(3) + 101} className="ar-s">集水器（回）</text>
            {g2 && <g><Box x={x0 + 660} y={fy(3) + 36} w={70} h={40} t="蓄冷罐" /><Ln p={[[x0 + 695, fy(3) + 76], [x0 + 695, fy(3) + 86]]} c={C.chs} /></g>}
            {!g2 && <text x={x0 + 660} y={fy(3) + 62} className="ar-s">没有冷机和蓄冷罐</text>}
            {[0, 1, 2, 3].map((k) => <g key={k}>
              <Ln p={[[snx(k) + 12, fy(3) + 86], [snx(k) + 12, fy(2) + 84]]} c={C.chs} w={2.4} /><Ln p={[[snx(k) + 26, fy(2) + 84], [snx(k) + 26, fy(3) + 96]]} c={C.chr} w={2.4} />
              <Box x={snx(k)} y={fy(2) + 44} w={46} h={40} t="TMU" s="×4" fill="#fff" stroke={C.chs} bold />
              <Ln p={[[snx(k) + 46, fy(2) + 56], [snx(k) + 62, fy(2) + 56]]} c={C.chs} /><Ln p={[[snx(k) + 62, fy(2) + 72], [snx(k) + 46, fy(2) + 72]]} c={C.chr} />
              <Box x={snx(k) + 62} y={fy(2) + 40} w={130} h={48} t={`超节点 ${k + 1}`} s="16 计算柜 + 4 互联柜" fill="#fff" stroke={C.ink} bold />
              {/* 这个超节点自己的 A / B 配电母线 */}
              <Ln p={[[ux(k) + 30, fy(2) + 18], [snx(k) + 192, fy(2) + 18]]} c={C.A} w={4} /><Ln p={[[ux(k) + 30, fy(2) + 28], [snx(k) + 192, fy(2) + 28]]} c={C.B} w={4} />
              <Ln p={[[snx(k) + 100, fy(2) + 18], [snx(k) + 100, fy(2) + 40]]} c={C.A} /><Ln p={[[snx(k) + 120, fy(2) + 28], [snx(k) + 120, fy(2) + 40]]} c={C.B} />
            </g>)}
            <Box x={x0 + 486} y={fy(2) + 44} w={68} h={40} t="存储 4" s="管理 2" />
            {/* 供电：10kV A / B 干线上 3F → 每个超节点一个供电单元（变压器 → UPS ← 屋面电池柜）→ 这个超节点的配电母线 */}
            {([['A', 1, C.A, 4, 48], ['B', -1, C.B, 10, 152]] as const).map(([S, d, col, ty, cxo]) => { const tx = d > 0 ? x0 - 84 : R + 24, far = d > 0 ? ux(3) + cxo : ux(0) + cxo;
              return <g key={S}>
                <Ln p={[[tx, fy(3) + 100], [tx, fy(1) + ty], [far, fy(1) + ty]]} c={col} w={3} /><text x={tx} y={fy(3) + 116} textAnchor="middle" className="ar-s">10kV {S} 干线</text>
                {[0, 1, 2, 3].map((k) => { const bx = ux(k) + cxo - 48, cx = ux(k) + cxo, bl = d > 0 ? ux(k) - 4 : ux(k) + 204;
                  return <g key={k}>
                    <Ln p={[[cx, fy(1) + ty], [cx, fy(1) + 16]]} c={col} w={2.4} />
                    <Box x={bx} y={fy(1) + 16} w={96} h={30} t={`变压器 TX-${S}`} s="10 / 0.4kV" stroke={col} bold />
                    <Ln p={[[cx, fy(1) + 46], [cx, fy(1) + 58]]} c={col} w={2.4} />
                    <Box x={bx} y={fy(1) + 58} w={96} h={30} t={`UPS-${S}`} s={g2 ? upsMw : `${P.upsPerSide} × 600kVA`} stroke={col} bold />
                    <Ln p={[[cx, fy(1) + 88], [cx, fy(2) + (S === 'A' ? 18 : 28)]]} c={col} w={2.4} />
                    {!g2 && <g><Ln p={[[bl, fy(0) + 92], [bl, fy(1) + 73], [d > 0 ? ux(k) : ux(k) + 200, fy(1) + 73]]} c={C.bat} w={2} />
                      <Box x={d > 0 ? ux(k) - 8 : ux(k) + 110} y={fy(0) + 60} w={98} h={32} t={`电池柜 ${S}`} s={`${P.upsPerSide} 个`} stroke={C.bat} bold /></g>}
                  </g>; })}
              </g>; })}
            {/* 低压母联：图纸上 A、B 变压器低压侧之间有一台，标"电气联锁"。平时分，一台变压器失电时合上 */}
            {!g2 && [0, 1, 2, 3].map((k) => <g key={k}><Ln p={[[ux(k) + 48, fy(1) + 52], [ux(k) + 86, fy(1) + 52]]} c={C.line} w={1.4} dash /><Ln p={[[ux(k) + 114, fy(1) + 52], [ux(k) + 152, fy(1) + 52]]} c={C.line} w={1.4} dash /><text x={ux(k) + 100} y={fy(1) + 55} textAnchor="middle" className="ar-x">母联</text></g>)}
            {!g2 && <text x={ux(1) + 212} y={fy(1) + 55} className="ar-x">母联：电气联锁，</text>}
            {!g2 && <text x={ux(1) + 212} y={fy(1) + 67} className="ar-x">变压器失电时合上</text>}
            {g2 && <Box x={x0 + 20} y={fy(0) + 60} w={110} h={32} t="储能电池" s="属园区构网型储能" stroke={C.bat} bold />}
          </g>; })()}
        <g className="ar-go" onClick={() => setState({ tab: 'cool' })}><rect x={22} y={YL} width={150} height={22} rx={6} fill="#fff" stroke="#9aa3ad" /><text x={31} y={YL + 15} className="ar-p" fill="#1a5ba6">冷却系统图：每一根管</text></g>
        <g className="ar-go" onClick={() => setState({ tab: 'power' })}><rect x={22} y={YL + 28} width={150} height={22} rx={6} fill="#fff" stroke="#9aa3ad" /><text x={31} y={YL + 43} className="ar-p" fill="#1a5ba6">供电单线图：每一条线</text></g>

        {/* ⑤⑥ 超节点和机柜 */}
        <Side y={Y5} n={5} name="超节点 → 机柜 → 卡" lines={[`每个${ZL} ${c.snPerPod} 个超节点，各 ${num(L.sn.cards)} 张卡、峰值 ${mwText(L.sn.itMw)}`, `计算柜：${c.nodesPerCab} 节点 × ${c.npusPerNode} 张 NPU，峰值 ${c.cabPeakKw} kW`, '供电：柜顶 A / B 母排 → 柜底两个电源框', '制冷：柜顶分水管 → 竖向分集水器 → 冷板', '柜间互联见"组网详图"页']} go="在 3D 里看超节点 1-1" onGo={go ? () => go('sn') : undefined} />
        {(() => { const x0 = X0 + 70, y0 = Y5 + 40;
          return <g>
            <text x={x0} y={y0 - 12} className="ar-t">超节点平面：两排面对面，互联柜居中</text>
            <Box x={x0} y={y0 + 20} w={46} h={70} t="TMU" s="4 台" stroke={C.chs} bold />
            {[0, 1].map((r) => <g key={r}>
              <Ln p={[[x0 + 46, y0 + 6 + r * 104], [x0 + 400, y0 + 6 + r * 104]]} c={C.chs} /><Ln p={[[x0 + 46, y0 + 12 + r * 92], [x0 + 400, y0 + 12 + r * 92]]} c={C.chr} />
              {Array.from({ length: 10 }, (_, i) => <rect key={i} x={x0 + 70 + i * 33} y={y0 + 20 + r * 44} width={29} height={32} rx={2} fill={i === 4 || i === 5 ? '#cfe0ea' : '#3d454e'} stroke="#27313b" />)}
            </g>)}
            <Ln p={[[x0 + 46, y0 + 40], [x0 + 56, y0 + 40], [x0 + 56, y0 + 6], [x0 + 60, y0 + 6]]} c={C.chs} /><Ln p={[[x0 + 56, y0 + 40], [x0 + 56, y0 + 110], [x0 + 60, y0 + 110]]} c={C.chs} />
            <text x={x0 + 408} y={y0 + 64} className="ar-s">通道 1.2 米</text>
            {g2 && [0, 1].map((r) => <rect key={r} x={x0 + 70 + 10 * 33} y={y0 + 20 + r * 44} width={34} height={32} rx={2} fill="#f6dc94" stroke="#a8842a" />)}
            {g2 && <text x={x0 + 70} y={y0 + 148} className="ar-s" fill="#8a6d1a">黄色 = 侧柜（sidecar）：800V 直流进线和配电，内置 CBU（超级电容）和 BBU（电池），每排列头一台</text>}
            <text x={x0 + 70} y={y0 + 134} className="ar-s">深色 = 计算柜（16），浅色 = 互联柜（4）；蓝 / 橙 = 每排上方的供回主管</text>

            <text x={x0 + 480} y={y0 - 12} className="ar-t">计算柜正面</text>
            <rect x={x0 + 480} y={y0} width={120} height={150} rx={3} fill="#3d454e" stroke="#27313b" />
            <Ln p={[[x0 + 474, y0 - 2], [x0 + 474, y0 + 120]]} c={C.chs} w={3} /><Ln p={[[x0 + 606, y0 - 2], [x0 + 606, y0 + 120]]} c={C.chr} w={3} />
            {Array.from({ length: 8 }, (_, n) => <g key={n}><rect x={x0 + 488} y={y0 + 6 + n * 14.5} width={104} height={11} fill="#b4bcc3" /><text x={x0 + 540} y={y0 + 15 + n * 14.5} textAnchor="middle" className="ar-x">节点 {8 - n} · 8 NPU</text></g>)}
            <rect x={x0 + 488} y={y0 + 126} width={50} height={18} fill="#f6dc94" /><rect x={x0 + 542} y={y0 + 126} width={50} height={18} fill="#cdbcf5" />
            <text x={x0 + 513} y={y0 + 139} textAnchor="middle" className="ar-x">电源框 A</text><text x={x0 + 567} y={y0 + 139} textAnchor="middle" className="ar-x">电源框 B</text>

            <text x={x0 + 680} y={y0 - 12} className="ar-t">一个节点</text>
            <rect x={x0 + 680} y={y0} width={330} height={70} rx={3} fill="#f7f8f9" stroke={C.line} />
            {Array.from({ length: 8 }, (_, u) => <g key={u}><rect x={x0 + 690 + u * 32} y={y0 + 10} width={27} height={34} rx={2} fill="#cfe3f3" stroke={C.chs} /><text x={x0 + 703.5 + u * 32} y={y0 + 31} textAnchor="middle" className="ar-x">NPU</text></g>)}
            {[0, 1].map((u) => <g key={u}><rect x={x0 + 950 + u * 28} y={y0 + 10} width={24} height={34} rx={2} fill="#e9ecef" stroke={C.line} /><text x={x0 + 962 + u * 28} y={y0 + 31} textAnchor="middle" className="ar-x">CPU</text></g>)}
            <text x={x0 + 690} y={y0 + 60} className="ar-s">8 张 NPU（每张一块冷板）+ 2 个 CPU；点 3D 里的 NPU 可以看到 AICore</text>
            <text x={x0 + 680} y={y0 + 96} className="ar-p">从一张卡往外数：卡 → 节点（8 卡）→ 计算柜（64 卡）→ 超节点（1,024 卡）</text>
            <text x={x0 + 680} y={y0 + 116} className="ar-p">→ {Z}（{num(L.pod.cards)} 卡）→ 机房楼（{num(L.building.cards)} 卡）→ 组团（{num(L.group.cards)} 卡）→ 园区（{num(L.campus.cards)} 卡）</text>
          </g>; })()}
      </svg></Diagram>
    </main>
  </div>;
}
