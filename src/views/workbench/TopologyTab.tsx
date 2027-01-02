// 组网详图：由超节点形态生成。上面是互联柜和互联设备（L2），下面是计算柜（L1 在柜内的互联刀片上），线是出柜光链路，颜色区分平面。
// "外部网"展开后在计算柜下面画参数面（IO 转换刀片上的 UB 网卡出柜）和业务面 / 存储面；点 IO 转换刀片也可以标失效。
// 悬停高亮相关连线；点互联柜、互联设备、互联刀片把它标成失效，图上立即显示每个柜剩余的出柜带宽。失效集合会带到"检查点流量"和"训练通信"两页。
import { useMemo, useRef, useState } from 'react';
import { Diagram } from './Diagram.tsx';
import { sceneLabel } from '../shell/scene-switch.ts';
import { derive, topology } from '../../model/profile.ts';
import { commStep } from '../../sim/flow/comm.ts';
import { failedCount, hooks, profileOf, setState, toggleFailed, useStore } from './store.ts';

const PLANE = ['#2b7fd9', '#6aa7e6', '#1f9e8f', '#5fc0b4', '#d98613', '#e6ae58', '#7a5bd0', '#a692e0'];
const pct = (v: number) => `${Math.round(v * 100)}%`;

/** 把图存成独立的 SVG 文件：样式表里的样式逐个写到元素上，离开页面也能正常显示。 */
export function exportSvg(svg: SVGSVGElement, name: string) {
  const clone = svg.cloneNode(true) as SVGSVGElement, src = svg.querySelectorAll('*'), dst = clone.querySelectorAll('*');
  // 样式表里的样式导出后就没有了，所以把用到的计算值写进每个元素：SVG 图元一组，foreignObject 里的 HTML 文字另一组（居中、行高、颜色）。
  const PROPS = ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-linejoin', 'stroke-linecap', 'paint-order', 'opacity', 'font-size', 'font-family', 'font-weight', 'text-anchor', 'letter-spacing', 'white-space'];
  const HTML_PROPS = ['color', 'font-size', 'font-family', 'font-weight', 'line-height', 'text-align', 'padding', 'margin', 'display', 'align-items', 'height', 'box-sizing'];
  src.forEach((el, i) => { const cs = getComputedStyle(el), t = dst[i] as SVGElement; for (const k of el instanceof HTMLElement ? HTML_PROPS : PROPS) t.style.setProperty(k, cs.getPropertyValue(k)); t.removeAttribute('class'); t.style.removeProperty('cursor'); });
  const [, , w, h] = (svg.getAttribute('viewBox') ?? '0 0 1200 640').split(' ').map(Number);
  clone.removeAttribute('style');
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg'); clone.setAttribute('width', String(w)); clone.setAttribute('height', String(h)); clone.removeAttribute('class');
  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); bg.setAttribute('width', String(w)); bg.setAttribute('height', String(h)); bg.setAttribute('fill', '#ffffff'); clone.insertBefore(bg, clone.firstChild);
  const desc = document.createElementNS('http://www.w3.org/2000/svg', 'desc');
  desc.textContent = ['ReMAP-AIDC',sceneLabel(),name,new Date().toISOString(),'当前视图的模型快照，含假设。详见平台信息来源与 docs/design/14、15、18。'].join(' · ');
  clone.prepend(desc);
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function TopologyTab() {
  const cabinets = useStore((s) => s.cabinets), l2PerIcab = useStore((s) => s.l2PerIcab), flow = useStore((s) => s.flow), failed = useStore((s) => s.failed), comm = useStore((s) => s.comm);
  const [hover, setHover] = useState<string | null>(null), [ext, setExt] = useState(false), svgRef = useRef<SVGSVGElement>(null);
  const p = useMemo(() => profileOf({ cabinets, l2PerIcab, flow }), [cabinets, l2PerIcab, flow.nic]);
  const t = useMemo(() => topology(p), [p]), d = derive(p), u = p.scaleUp;
  const health = useMemo(() => t.health(failed), [t, failed]);
  const speed = useMemo(() => commStep(p, comm, failed), [p, comm, failed]);
  const F = { icab: new Set(failed.icab), l2: new Set(failed.l2), blade: new Set(failed.blade), io: new Set(failed.io) };
  const so = p.scaleOut, H = ext ? 800 : 640, pnY = 664, svY = 736;   // 参数面、业务面两条横带的位置

  // 布局：计算柜一排在下，互联柜一排在上
  const W = 1200, cw = Math.min(62, (W - 88 - (cabinets - 1) * 8) / cabinets), cx0 = (W - (cabinets * cw + (cabinets - 1) * 8)) / 2, cabX = (c: number) => cx0 + (c - 1) * (cw + 8), cabY = 410, cabH = 150;
  const nIc = d.interconnectCabinets, perIc = u.l2PerInterconnectCabinet, devW = 52, icW = perIc * (devW + 7) + 11, ix0 = (W - (nIc * icW + (nIc - 1) * 20)) / 2, icX = (i: number) => ix0 + (i - 1) * (icW + 20);
  const devX = (dev: number) => icX(t.icabOfL2(dev)) + 9 + ((dev - 1) % perIc) * (devW + 7), devY = 66, devH = 46;
  const deadLink = (c: number, dev: number, blade: number) => F.l2.has(dev) || F.icab.has(t.icabOfL2(dev)) || F.blade.has(`${c}-${blade}`);
  const lit = (tokens: string[]) => !hover || tokens.includes(hover);

  const links = [];
  if (d.links) for (let c = 1; c <= cabinets; c++) for (let pl = 1; pl <= d.planes; pl++) for (let k = 1; k <= u.l2PerPlane; k++) {
    const dev = t.l2Of(pl, k), blade = t.bladeOfPlane(pl), lg = (pl - 1) * u.l2PerPlane + (k - 1), slot = lg % d.l2Share;
    const x1 = cabX(c) + 4 + (pl - 0.5) * ((cw - 8) / d.planes), y1 = cabY - 3, x2 = devX(dev) + 5 + (slot * cabinets + c - 0.5) * ((devW - 10) / (d.l2Share * cabinets)), y2 = devY + devH;
    const dead = deadLink(c, dev, blade), on = lit([`c${c}`, `p${pl}`, `d${dev}`, `ic${t.icabOfL2(dev)}`, `b${c}-${blade}`]);
    links.push(<path key={`${c}-${pl}-${k}`} d={`M${x1} ${y1} C${x1} ${y1 - 130} ${x2} ${y2 + 150} ${x2} ${y2}`} fill="none" stroke={dead ? '#b3bac2' : PLANE[(pl - 1) % 8]} strokeDasharray={dead ? '3 3' : undefined}
      strokeWidth={hover && on ? 1.7 : 1} opacity={hover ? (on ? 1 : 0.04) : dead ? 0.35 : 0.45} />);
  }

  const info = (() => {
    const m = /^([a-z]+)(.*)$/.exec(hover ?? '') ?? [], k = m[1], id = m[2];
    if (k === 'c') { const h = health.cabinets[+id - 1]; return { title: `计算柜 ${id}`, sub: cabinets === 16 && hooks.locate ? '调度层级 Slice（tier 1）· 点击在 3D 里定位' : '调度层级 Slice（tier 1）', rows: [['NPU / CPU', `${d.npusPerCabinet} / ${p.nodesPerCabinet * p.cpusPerNode}`], ['出柜光链路', `${h.uplinks} / ${d.cabinetUplinks} 条在线`], ['在线平面', `${h.planes} / ${d.planes}`], ['出柜带宽', `${(h.uplinks * u.portGbps) / 8000} TB/s（${pct(h.fraction)}）`], ['失效的保护组', `${h.groupsDown} / ${d.planes * u.picsPerPlane}`], ['参数面出口', `${h.paramPorts} 个 ${p.scaleOut.portGbps}G`]] }; }
    if (k === 'ic') return { title: `灵衢互联柜 ${id}`, sub: F.icab.has(+id) ? '已标为失效，点击恢复' : '点击标为失效', rows: [['互联设备', `${perIc} 台，每台 ${d.l2Ports} 个 ${u.portGbps}G 光口`], ['整柜失效的影响', `每个计算柜少 ${Math.round((perIc * d.l2Ports) / cabinets)} 条出柜链路`]] };
    if (k === 'd') { const f = t.l2Info(+id); return { title: `互联柜 ${f.icab} · 设备 ${f.slot}`, sub: F.l2.has(+id) ? '已标为失效，点击恢复' : '点击标为失效', rows: [['承担', f.slots.map((s) => `平面 ${s.plane} 第 ${s.k} 台`).join('、')], ['端口', `${d.l2Ports} × ${u.portGbps}G`], ['每个计算柜', `${(d.l2Ports / cabinets) | 0} 条链路`], ['失效影响（官方）', '超节点内网络闪断约 2 秒，带宽下降；作业不失败就继续运行']] }; }
    if (k === 'b') { const [c, b] = id.split('-'); return { title: `计算柜 ${c} · 互联刀片 ${b}`, sub: F.blade.has(id) ? '已标为失效，点击恢复' : '点击标为失效', rows: [['平面', t.planesOfBlade(+b).join('、')], ['光口', `${d.bladePorts} × ${u.portGbps}G`], ['整板失效（官方）', '超过 5 秒整柜上报不健康，隔离整柜节点并重调度']] }; }
    if (k === 'io') { const [c, b] = id.split('-'), h = health.cabinets[+c - 1]; return { title: `计算柜 ${c} · IO 转换刀片 ${b}`, sub: F.io.has(id) ? '已标为失效，点击恢复' : '点击标为失效', rows: [['UB 网卡', `${so.nicsPerIoBlade} 张，每张 1 个 ${so.portGbps}G 口`], ['服务的节点', `${so.nodesPerIoBlade} 个`], ['作用', '把柜内的 UB 转成以太（RoCE），出柜接参数面'], ['整板失效', `这 ${so.nodesPerIoBlade} 个节点失去参数面出口`], ['本柜参数面出口', `${h.paramPorts} / ${d.paramPortsPerCabinet} 个在线`]] }; }
    if (k === 'pn') return { title: '参数面（Scale-Out）', sub: '超节点之间、超节点到存储的大流量通道', rows: [['出口', `每柜 ${d.paramPortsPerCabinet} 个 ${so.portGbps}G，全机 ${cabinets * d.paramPortsPerCabinet} 个`], ['协议', 'RoCE（以太）'], ['每柜出口带宽', `${(d.paramPortsPerCabinet * so.portGbps) / 8000} TB/s`], ['在线出口', `${health.cabinets.reduce((s, c) => s + c.paramPorts, 0)} / ${cabinets * d.paramPortsPerCabinet}`], ['交换机', '在超节点之外，这张图不展开']] };
    if (k === 'sv') return { title: '业务面 / 存储面', sub: '每个节点自带的以太口', rows: [['端口', `每节点 ${p.service.portsPerNode} 个 ${p.service.portGbps}G，全机 ${d.nodes * p.service.portsPerNode} 个`], ['每节点带宽', `${(p.service.portsPerNode * p.service.portGbps) / 8} GB/s`], ['用途', '业务接入、带内管理、读写远端存储（"检查点流量"页里落盘默认走这里）']] };
    if (k === 'p') return { title: `平面 ${id}`, sub: '超平面 · 灵衢 UB 2.0', rows: [['互联刀片', `每个计算柜的刀片 ${t.bladeOfPlane(+id)}`], ['互联设备', [1, 2].map((x) => `设备 ${t.l2Of(+id, x)}`).join('、')], ['光链路', `${cabinets * u.picsPerPlane * u.portsPerPic} 条`], ['保护', '每个 PIC 的 4 个口是一组 2+2 保护']] };
    return null;
  })();

  return <div className="body"><div className="stage"><Diagram title="超节点互联拓扑"><svg ref={svgRef} viewBox={`0 0 ${W} ${H}`} className="draw" onMouseLeave={() => setHover(null)}>
    {d.links ? <text x={W / 2} y={22} textAnchor="middle" className="note">L1 → L2：每个计算柜每个平面 {u.picsPerPlane * u.portsPerPic} 条 {u.portGbps}G 光链路，分到这个平面的 {u.l2PerPlane} 台互联设备；全机 {d.links} 条</text>
      : <text x={W / 2} y={200} textAnchor="middle" className="note">单柜 64 卡：柜内全电互连，不需要互联柜，也没有出柜光链路</text>}
    <g>{links}</g>
    {Array.from({ length: nIc }, (_, i) => i + 1).map((i) => <g key={`ic${i}`} onMouseEnter={() => setHover(`ic${i}`)} onClick={() => toggleFailed('icab', i)} style={{ cursor: 'pointer' }}>
      <rect x={icX(i)} y={36} width={icW} height={94} rx={3} className="box" stroke={F.icab.has(i) ? '#d93a3a' : undefined} strokeWidth={F.icab.has(i) ? 2 : undefined} fill={F.icab.has(i) ? '#fbeaea' : undefined} />
      <text x={icX(i) + icW / 2} y={54} textAnchor="middle" className="cap">灵衢互联柜 {i}{F.icab.has(i) ? ' · 失效' : ''}</text></g>)}
    {Array.from({ length: d.l2Devices }, (_, i) => i + 1).map((dev) => { const f = t.l2Info(dev), bad = F.l2.has(dev) || F.icab.has(f.icab); return <g key={`d${dev}`} onMouseEnter={(e) => { e.stopPropagation(); setHover(`d${dev}`); }} onClick={(e) => { e.stopPropagation(); toggleFailed('l2', dev); }} style={{ cursor: 'pointer' }}>
      <rect x={devX(dev)} y={devY} width={devW} height={devH} rx={3} className="dev" fill={bad ? '#f3c9c9' : undefined} stroke={hover === `d${dev}` ? '#171b20' : bad ? '#d93a3a' : undefined} />
      <text x={devX(dev) + devW / 2} y={devY + 19} textAnchor="middle">设备 {f.slot}</text><text x={devX(dev) + devW / 2} y={devY + 34} textAnchor="middle" className="xs">{f.planes.length > 2 ? `平面 ${f.planes[0]}–${f.planes[f.planes.length - 1]}` : `平面 ${f.planes.join('、')}`}</text></g>; })}
    {Array.from({ length: cabinets }, (_, i) => i + 1).map((c) => { const x = cabX(c), h = health.cabinets[c - 1], bw = (cw - 6 - (u.bladesPerCabinet - 1)) / u.bladesPerCabinet; return <g key={`c${c}`} onMouseEnter={() => setHover(`c${c}`)} onClick={(e) => { if (/sfu|io/.test((e.target as Element).getAttribute('class') ?? '')) return; if (cabinets === 16) hooks.locate?.('rack', c); }} style={{ cursor: cabinets === 16 && hooks.locate ? 'pointer' : undefined }}>
      <rect x={x} y={cabY} width={cw} height={cabH} rx={3} className="box" stroke={hover === `c${c}` ? '#171b20' : undefined} />
      {Array.from({ length: u.bladesPerCabinet }, (_, b) => b + 1).map((b) => <rect key={b} x={x + 3 + (b - 1) * (bw + 1)} y={cabY + 4} width={bw} height={20} rx={2} className="sfu" fill={F.blade.has(`${c}-${b}`) ? '#e58b8b' : undefined} style={{ cursor: 'pointer' }}
        onMouseEnter={(e) => { e.stopPropagation(); setHover(`b${c}-${b}`); }} onClick={() => toggleFailed('blade', `${c}-${b}`)} />)}
      {Array.from({ length: d.planes }, (_, pl) => <rect key={pl} x={x + 4 + pl * ((cw - 8) / d.planes)} y={cabY - 3} width={Math.max(2, (cw - 8) / d.planes - 2)} height={6} fill={PLANE[pl % 8]} onMouseEnter={(e) => { e.stopPropagation(); setHover(`p${pl + 1}`); }} />)}
      {Array.from({ length: p.nodesPerCabinet }, (_, n) => <rect key={n} x={x + 5} y={cabY + 30 + n * 11.5} width={cw - 10} height={8.5} rx={2} className="node" />)}
      {Array.from({ length: so.ioBladesPerCabinet }, (_, io) => <rect key={io} x={x + 5 + io * ((cw - 10) / 2 + 1)} y={cabY + 126} width={(cw - 12) / 2} height={12} rx={2} className="io" fill={F.io.has(`${c}-${io + 1}`) ? '#e58b8b' : undefined} style={{ cursor: 'pointer' }}
        onMouseEnter={(e) => { e.stopPropagation(); setHover(`io${c}-${io + 1}`); }} onClick={() => toggleFailed('io', `${c}-${io + 1}`)} />)}
      <text x={x + cw / 2} y={cabY + cabH + 15} textAnchor="middle">计算柜 {c}</text>
      {d.links > 0 && <><rect x={x} y={cabY + cabH + 22} width={cw} height={5} rx={2} fill="#e6eaee" /><rect x={x} y={cabY + cabH + 22} width={cw * h.fraction} height={5} rx={2} fill={h.fraction >= 1 ? '#2f9e5b' : h.fraction > 0.5 ? '#d98613' : '#d93a3a'} />
        <text x={x + cw / 2} y={cabY + cabH + 39} textAnchor="middle" className="xs">{h.uplinks}/{d.cabinetUplinks}</text></>}</g>; })}
    {ext && <g>
      {Array.from({ length: cabinets }, (_, i) => i + 1).flatMap((c) => { const x = cabX(c), h = health.cabinets[c - 1]; return [
        ...Array.from({ length: so.ioBladesPerCabinet }, (_, io) => { const bad = F.io.has(`${c}-${io + 1}`), lx = io === 0 ? x + 2 : x + cw - 2, on = lit([`c${c}`, `io${c}-${io + 1}`, 'pn']);
          return <path key={`pn${c}-${io}`} d={`M${lx} ${cabY + cabH} V${pnY}`} fill="none" stroke={bad ? '#b3bac2' : '#c2410c'} strokeDasharray={bad ? '3 3' : undefined} strokeWidth={hover && on ? 2.6 : 2} opacity={hover ? (on ? 1 : 0.12) : bad ? 0.5 : 0.8} />; }),
        <path key={`sv${c}`} d={`M${x + cw / 2} ${cabY + cabH + 44} V${svY}`} fill="none" stroke="#6b7280" strokeWidth={1.2} strokeDasharray="1 3" opacity={hover ? (lit([`c${c}`, 'sv']) ? 1 : 0.12) : 0.7} />,
        <text key={`pt${c}`} x={x + cw / 2} y={pnY - 26} textAnchor="middle" className="xs" opacity={hover && !lit([`c${c}`, 'pn']) ? 0.2 : 1}>{h.paramPorts}/{d.paramPortsPerCabinet}</text>,
      ]; })}
      <g onMouseEnter={() => setHover('pn')}><rect x={cx0 - 14} y={pnY} width={W - 2 * (cx0 - 14)} height={30} rx={3} className="box" stroke={hover === 'pn' ? '#171b20' : '#c2410c'} />
        <text x={W / 2} y={pnY + 19} textAnchor="middle" className="cap">参数面（Scale-Out · RoCE）：每柜 {so.ioBladesPerCabinet} 块 IO 转换刀片 × {so.nicsPerIoBlade} 张 UB 网卡 = {d.paramPortsPerCabinet} 个 {so.portGbps}G 出口</text></g>
      <g onMouseEnter={() => setHover('sv')}><rect x={cx0 - 14} y={svY} width={W - 2 * (cx0 - 14)} height={30} rx={3} className="box" stroke={hover === 'sv' ? '#171b20' : undefined} />
        <text x={W / 2} y={svY + 19} textAnchor="middle" className="cap">业务面 / 存储面：每节点 {p.service.portsPerNode} 个 {p.service.portGbps}G 以太口，接业务网和远端存储</text></g>
    </g>}
  </svg></Diagram></div>
  <aside className="info">
    {info ? <><b className="t">{info.title}</b><span className="s">{info.sub}</span><table><tbody>{info.rows.map(([k, v]) => <tr key={k}><td>{k}</td><td>{v}</td></tr>)}</tbody></table></>
      : <><b className="t">{p.name}</b><span className="s">悬停看连线；点互联柜、互联设备、互联刀片、IO 转换刀片可以标成失效</span>
        <table><tbody>
          <tr><td>NPU / CPU</td><td>{d.npus} / {d.cpus}</td></tr><tr><td>计算柜 / 互联柜</td><td>{cabinets} / {nIc}</td></tr>
          <tr><td>互联设备</td><td>{d.l2Devices} 台{d.l2Share > 1 ? `，每台承担 ${d.l2Share} 个平面内的位置` : ''}</td></tr>
          <tr><td>出柜光链路</td><td>{d.links} 条 {u.portGbps}G，{d.optics} 只光模块</td></tr><tr><td>2+2 保护组</td><td>{d.groups} 个</td></tr>
        </tbody></table>
        {cabinets < 16 && cabinets > 1 && <p>小于 1024 卡时官方没有给连线表。这里按同一个公式推算：互联设备台数 = 出柜光口总数 ÷ 每台 128 口，一台设备承担多个平面内的位置。</p>}</>}
    <h5>失效以后</h5>
    <table><tbody>
      <tr><td>已标失效</td><td>{failedCount(failed) ? <>{failedCount(failed)} 项 <button className="link" onClick={() => setState({ failed: {} })}>清除</button></> : '没有'}</td></tr>
      <tr><td>最紧的计算柜</td><td>出柜带宽剩 {pct(health.minFraction)}，在线平面 {health.minPlanes} / {d.planes}</td></tr>
      <tr><td>训练速度</td><td>{speed.bottleneck === 'broken' ? '跨柜通信中断' : `${(speed.speed * 100).toFixed(2)}%`}<span className="sub">按"训练通信"页的参数：每 step {comm.volumeGB} GB、计算 {comm.computeSec} 秒</span></td></tr>
    </tbody></table>
    <p className="hint">失效集合会带到"检查点流量"和"训练通信"两页，也会随方案一起保存。</p>
    <p className="wb-acts"><button onClick={() => setExt(!ext)}>{ext ? '收起外部网' : '展开参数面和业务面'}</button> <button onClick={() => svgRef.current && exportSvg(svgRef.current, `atlas950-${d.npus}-topology.svg`)}>导出 SVG</button></p>
  </aside></div>;
}
