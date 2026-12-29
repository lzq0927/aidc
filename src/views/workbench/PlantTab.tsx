// 冷却系统图（P&ID）和供电单线图（SLD）：一个 POD 里每根管、每条线从源头到机柜是怎么接的。
// 图上的设备就是 3D 里的那一批，状态直接读正在运行的仿真：3D 里注入的故障这里立刻看得到，这里注入的 3D 里也一样。
// 点任意设备：高亮它的水 / 电从哪里来、供给谁、回水走哪条路；"在 3D 里看"跳回 3D 定位到同一台设备。
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useMemo, useReducer, useRef } from 'react';
import { coolingDiagram, plantReadings, plantState, powerDiagram, trace, type Diagram, type Medium, type PEdge, type PNode, type SegState } from '../../model/plant.ts';
import { exportSvg } from './TopologyTab.tsx';
import { hooks, setState, useStore } from './store.ts';

const M_COLOR: Record<Medium, string> = { cws: '#1fa870', cwr: '#6cc9a3', chs: '#1490d6', chr: '#e8691c', secS: '#1490d6', secR: '#e8691c', hv: '#5b6570', mv: '#b98a12', gen: '#9a6a00', aux: '#8a949e', A: '#d99a00', B: '#7a4fe0', bat: '#f08a00' };
const M_NAME: Record<Medium, string> = { cws: '冷却水供水（塔 → 冷凝器）', cwr: '冷却水回水（冷凝器 → 塔）', chs: '一次侧冷冻水供水', chr: '一次侧冷冻水回水', secS: '二次侧冷却液供液', secR: '二次侧冷却液回液', hv: '110kV', mv: '10kV', gen: '10kV 柴发', aux: '冷站动力', A: 'A 路 0.4kV', B: 'B 路 0.4kV', bat: '锂电直流' };
const OFF = '#b9c0c7', BAD = '#d93a3a', WARM = '#e0941a';
const ST_COLOR: Record<string, string> = { ok: '#2f9e5b', warn: '#e0941a', fault: '#d93a3a', standby: '#8fa0b3', active: '#2f8cf0', off: '#596370' };
const ST_TEXT: Record<string, string> = { ok: '正常', warn: '降级', fault: '故障', standby: '备用', active: '动作中', off: '停机' };
const MODE: Record<string, string> = { online: '在线', battery: '锂电放电', bypass: '旁路', unstable: '输出不稳', fault: '故障隔离', dead: '输出中断', standby: '备用', starting: '启动中', running: '运行', cooldown: '停机中', nopower: '失电' };
const mw = (kw: number) => `${(kw / 1000).toFixed(2)} MW`;
const pct = (v: number) => `${Math.round(v * 100)}%`;
/** 结温 → 颜色：45°C 以下偏蓝，85°C 降频线变橙，105°C 保护线变红。 */
const heat = (t: number) => (t >= 100 ? '#d93a3a' : t >= 85 ? '#e8691c' : t >= 70 ? '#e0b030' : t >= 55 ? '#7cc48f' : '#8ec3e6');
const segColor = (m: Medium, s: SegState | undefined) => (!s?.on ? OFF : s.tone === 'bad' ? BAD : s.tone === 'warm' && (m === 'chs' || m === 'secS') ? WARM : M_COLOR[m]);

function Edge({ e, s, dim, hot, thin }: { e: PEdge; s?: SegState; dim: boolean; hot: boolean; thin: boolean }) {
  const d = e.pts.map((p) => p.join(',')).join(' '), w = thin ? 1.2 : e.m === 'secS' || e.m === 'secR' ? 1.8 : 2.4, col = segColor(e.m, s), power = !['cws', 'cwr', 'chs', 'chr', 'secS', 'secR'].includes(e.m);
  return <g opacity={dim ? 0.16 : 1}>
    <polyline points={d} fill="none" stroke="#fff" strokeWidth={w + 3} />
    <polyline points={d} fill="none" stroke={col} strokeWidth={hot ? w + 1.2 : w} strokeDasharray={s?.on ? undefined : '4 3'} strokeLinejoin="round" />
    {s?.on && !thin && <polyline points={d} fill="none" className={`pl-flow${s.tone === 'bad' && power ? ' pl-flick' : ''}`} strokeWidth={Math.max(1, w - 1.2)} />}
    {e.marks?.map(([x, y], i) => (power
      ? <rect key={i} x={x - 4.5} y={y - 4.5} width={9} height={9} fill={s?.on ? col : '#fff'} stroke={s?.on ? col : '#7b858f'} strokeWidth={1.4}><title>{s?.on ? '断路器：合' : '断路器：分 / 无电'}</title></rect>
      : <path key={i} d={`M${x - 5} ${y - 4}L${x + 5} ${y + 4}L${x + 5} ${y - 4}L${x - 5} ${y + 4}Z`} transform={`rotate(90 ${x} ${y})`} fill="#fff" stroke="#4a545e" strokeWidth={1.1}><title>关断阀</title></path>))}
  </g>;
}

/** 一个设备的图形。st 是仿真里的运行状态，sub 是图形下面那行实时读数。 */
function Node({ n, st, seg, sub, sel, dim, fill, split, onPick }: { n: PNode; st: string; seg?: SegState; sub?: string; sel: boolean; dim: boolean; fill?: string; split?: [boolean, boolean]; onPick: () => void }) {
  const { x, y, w, h } = n, cx = x + w / 2, cy = y + h / 2, c = ST_COLOR[st] ?? ST_COLOR.ok, ink = '#27313b';
  const body = (() => {
    switch (n.sym) {
      case 'header': case 'bus': case 'main': return <rect x={x} y={y} width={w} height={h} rx={n.sym === 'main' ? 1 : 2} fill={segColor(n.m!, seg)} />;
      case 'tower': return <><path d={`M${x + 6} ${y + 16}L${x + w - 6} ${y + 16}L${x + w} ${y + h}L${x} ${y + h}Z`} fill="#fff" stroke={c} strokeWidth={1.8} />
        <ellipse cx={cx} cy={y + 9} rx={17} ry={6} fill="#fff" stroke={c} strokeWidth={1.6} /><path d={`M${cx - 13} ${y + 9}L${cx + 13} ${y + 9}`} stroke={c} strokeWidth={1.4} className={st === 'ok' ? 'pl-spin' : ''} style={{ transformOrigin: `${cx}px ${y + 9}px` }} />
        {[0, 1, 2].map((k) => <path key={k} d={`M${x + 8} ${y + 26 + k * 8}L${x + w - 8} ${y + 26 + k * 8}`} stroke={c} strokeWidth={0.9} opacity={0.6} />)}</>;
      case 'chiller': return <><rect x={x} y={y} width={w} height={h} rx={5} fill="#fff" stroke={c} strokeWidth={1.8} /><path d={`M${x} ${cy}L${x + w} ${cy}`} stroke={c} strokeWidth={1} strokeDasharray="3 2" />
        <text x={cx} y={y + 19} textAnchor="middle" className="pl-s">冷凝器</text><text x={cx} y={y + h - 11} textAnchor="middle" className="pl-s">蒸发器</text>
        <circle cx={cx} cy={cy} r={9} fill="#fff" stroke={c} strokeWidth={1.4} /><text x={cx} y={cy + 3} textAnchor="middle" className="pl-s" fill={ink}>压</text></>;
      case 'pump': { const down = n.id.startsWith('pp'); return <><circle cx={cx} cy={cy} r={w / 2} fill="#fff" stroke={c} strokeWidth={1.8} /><path d={down ? `M${cx - 6} ${cy - 3}L${cx + 6} ${cy - 3}L${cx} ${cy + 8}Z` : `M${cx - 3} ${cy - 6}L${cx - 3} ${cy + 6}L${cx + 8} ${cy}Z`} fill={c} /></>; }
      case 'tank': return <><rect x={x} y={y} width={w} height={h} rx={w / 2.4} fill="#fff" stroke={seg?.on ? M_COLOR.chs : '#7b858f'} strokeWidth={1.8} /><text x={cx} y={cy - 2} textAnchor="middle" className="pl-t">蓄冷罐</text><text x={cx} y={cy + 12} textAnchor="middle" className="pl-s">{seg?.on ? '放冷中' : '待命'}</text></>;
      case 'cdu': return <><rect x={x} y={y} width={w} height={h} rx={5} fill="#fff" stroke={c} strokeWidth={1.8} />
        <path d={`M${x + 14} ${y + 14}${[0, 1, 2, 3, 4, 5].map((k) => `L${x + 26 + k * 16} ${y + (k % 2 ? 14 : 30)}`).join('')}`} fill="none" stroke={M_COLOR.chs} strokeWidth={1.3} />
        <path d={`M${x + 14} ${y + 56}${[0, 1, 2, 3, 4, 5].map((k) => `L${x + 26 + k * 16} ${y + (k % 2 ? 56 : 40)}`).join('')}`} fill="none" stroke={M_COLOR.secR} strokeWidth={1.3} />
        <text x={x + w - 6} y={y + h / 2 + 3} textAnchor="end" className="pl-s">板换</text></>;
      case 'cab': return split
        ? <><rect x={x} y={y} width={w} height={h / 2} fill={split[0] ? '#f6dc94' : '#e3e7ea'} /><rect x={x} y={cy} width={w} height={h / 2} fill={split[1] ? '#cdbcf5' : '#e3e7ea'} /><rect x={x} y={y} width={w} height={h} rx={2} fill="none" stroke={st === 'ok' ? '#5b6570' : c} strokeWidth={st === 'ok' ? 1 : 2} /><text x={cx} y={cy + 3} textAnchor="middle" className="pl-c">{n.tag}</text></>
        : <><rect x={x} y={y} width={w} height={h} rx={2} fill={fill ?? '#eef1f4'} stroke={st === 'ok' || st === 'standby' ? '#5b6570' : c} strokeWidth={st === 'ok' || st === 'standby' ? 1 : 2} /><text x={cx} y={cy + 3} textAnchor="middle" className="pl-c">{n.tag}</text></>;
      case 'grid': return <><path d={`M${cx - 14} ${y + 4}L${cx} ${y + 22}L${cx + 14} ${y + 4}`} fill="none" stroke={c} strokeWidth={2} /><path d={`M${cx} ${y + 22}L${cx} ${y + h}`} stroke={c} strokeWidth={2} /></>;
      case 'tx': return <><circle cx={cx} cy={y + 18} r={15} fill="#fff" stroke={c} strokeWidth={1.8} /><circle cx={cx} cy={y + h - 18} r={15} fill="none" stroke={c} strokeWidth={1.8} /></>;
      case 'gen': return <><circle cx={cx} cy={cy} r={w / 2} fill="#fff" stroke={c} strokeWidth={1.8} /><text x={cx} y={cy + 5} textAnchor="middle" className="pl-g" fill={c}>G</text></>;
      case 'ups': return <><rect x={x} y={y} width={w} height={h} rx={5} fill="#fff" stroke={c} strokeWidth={1.8} />
        {[[x + 10, '~', '='], [x + w - 46, '=', '~']].map(([bx, a, b], i) => <g key={i}><rect x={bx as number} y={y + 10} width={36} height={26} fill="#fff" stroke={ink} strokeWidth={1} /><path d={`M${bx} ${y + 36}L${(bx as number) + 36} ${y + 10}`} stroke={ink} strokeWidth={0.8} /><text x={(bx as number) + 9} y={y + 22} textAnchor="middle" className="pl-s" fill={ink}>{a}</text><text x={(bx as number) + 27} y={y + 33} textAnchor="middle" className="pl-s" fill={ink}>{b}</text></g>)}
        <path d={`M${x + 46} ${y + 23}L${x + w - 46} ${y + 23}`} stroke={ink} strokeWidth={1} /><text x={cx} y={y + h - 8} textAnchor="middle" className="pl-s">整流 · 直流母线 · 逆变</text></>;
      case 'bat': return <><rect x={x} y={y} width={w} height={h} rx={4} fill="#fff" stroke={c} strokeWidth={1.8} />{[0, 1, 2].map((k) => <g key={k}><path d={`M${x + 20 + k * 16} ${y + 9}L${x + 20 + k * 16} ${y + h - 9}`} stroke={ink} strokeWidth={1.6} /><path d={`M${x + 26 + k * 16} ${y + 14}L${x + 26 + k * 16} ${y + h - 14}`} stroke={ink} strokeWidth={3} /></g>)}</>;
      case 'panel': case 'load': return <><rect x={x} y={y} width={w} height={h} rx={n.sym === 'load' ? 8 : 2} fill="#fff" stroke={seg?.on === false ? OFF : '#5b6570'} strokeWidth={1.5} strokeDasharray={n.sym === 'load' ? '5 3' : undefined} /><text x={cx} y={cy + 4} textAnchor="middle" className="pl-t">{n.sym === 'load' ? n.name : n.tag}</text></>;
      case 'tap': return <rect x={x} y={y} width={w} height={h} rx={2} fill="#fff" stroke={segColor(n.id.startsWith('tapA') ? 'A' : 'B', seg)} strokeWidth={1.8} />;
      case 'inst': { const [a, b] = n.tag.split(' '); return <><path d={`M${cx} ${cy}L${n.inst!.lead[0]} ${n.inst!.lead[1]}`} stroke="#6b757f" strokeWidth={0.9} strokeDasharray="2 2" /><circle cx={cx} cy={cy} r={12} fill="#fff" stroke="#27313b" strokeWidth={1.2} /><path d={`M${cx - 12} ${cy}L${cx + 12} ${cy}`} stroke="#27313b" strokeWidth={0.8} /><text x={cx} y={cy - 2.5} textAnchor="middle" className="pl-i">{a}</text><text x={cx} y={cy + 8.5} textAnchor="middle" className="pl-i">{b}</text></>; }
    }
  })();
  const bare = ['header', 'bus', 'main', 'tap', 'cab', 'panel', 'load', 'tank', 'inst'].includes(n.sym);
  return <g className="pl-n" opacity={dim ? 0.22 : 1} onClick={(e) => { e.stopPropagation(); onPick(); }}>
    <title>{`${n.tag ? `${n.tag} · ` : ''}${n.name}${n.comp ? `\n${ST_TEXT[st] ?? st}` : ''}${n.desc ? `\n${n.desc}` : ''}`}</title>
    {sel && <rect x={x - 5} y={y - 5} width={w + 10} height={h + 10} rx={6} fill="rgba(43,127,217,0.10)" stroke="#2b7fd9" strokeWidth={1.6} strokeDasharray="5 3" />}
    {(n.sym === 'header' || n.sym === 'bus' || n.sym === 'main' || n.sym === 'tap') && <rect x={x - 3} y={y - 5} width={w + 6} height={h + 10} fill="transparent" />}
    {body}
    {!bare && (() => {
      // 位号和实时读数放在哪：避开从设备上下穿过的管线
      const two = (tx: number, ty: number, anchor: 'start' | 'middle' | 'end', gap = 11) => <><text x={tx} y={ty} textAnchor={anchor} className="pl-t">{n.tag}</text><text x={tx} y={ty + gap} textAnchor={anchor} className="pl-s" fill={c}>{sub}</text></>;
      switch (n.sym) {
        case 'tower': case 'gen': case 'bat': return two(cx, y - 16, 'middle');
        case 'chiller': return two(x - 7, y + 14, 'end', 12);
        case 'cdu': return <text x={x + w} y={y - 5} textAnchor="end" className="pl-t">{n.tag}</text>;
        case 'ups': return n.id.endsWith('A') ? two(x + w + 8, y + 18, 'start', 13) : two(x - 8, y + 18, 'end', 13);
        default: return two(x + w + 6, cy - 1, 'start');
      }
    })()}
    {n.sym === 'inst' && <text x={x + w + 3} y={cy + 4} className="pl-v">{sub}</text>}
  </g>;
}

/** 右上角的小图：水 / 电进了机柜以后怎么分到每个节点。选中计算柜时按它的实时状态着色。 */
function CabinetInset({ sys, x, y, rack, sim }: { sys: 'cooling' | 'power'; x: number; y: number; rack: any | null; sim: any }) {
  const units = rack ? sim.rackUnits(rack) : null, cool = sys === 'cooling', W = cool ? 420 : 190, H = 250;
  const npuCol = (st: string) => ({ ok: '#7cc48f', warn: '#e0b030', standby: '#c8d0d7', off: '#596370', fault: '#d93a3a', slow: '#e0941a', sdc: '#a05ad0' }[st] ?? '#c8d0d7');
  return <g transform={`translate(${x} ${y})`} className="pl-inset">
    <rect width={W} height={H} rx={8} fill="#fafbfc" stroke="#d5dae0" />
    <text x={12} y={18} className="pl-t">{cool ? '柜内冷却回路' : '柜内配电'} · {rack ? rack.name : '典型计算柜'}</text>
    {cool ? <>
      <text x={W / 2} y={36} textAnchor="middle" className="pl-s">柜顶分水管：接上方主管下来的支管（关断阀 + 快速接头）</text>
      <path d={`M14 46L${W - 70} 46`} stroke={M_COLOR.secS} strokeWidth={2.5} /><path d={`M70 52L${W - 14} 52`} stroke={M_COLOR.secR} strokeWidth={2.5} />
      <path d={`M34 46L34 ${H - 16}`} stroke={M_COLOR.secS} strokeWidth={4} /><path d={`M${W - 34} 52L${W - 34} ${H - 16}`} stroke={M_COLOR.secR} strokeWidth={4} />
      <text x={34} y={H - 5} textAnchor="middle" className="pl-s">竖向分水器</text><text x={W - 34} y={H - 5} textAnchor="middle" className="pl-s">竖向集水器</text>
      {Array.from({ length: 8 }, (_, k) => { const n = 7 - k, yy = 70 + k * 21; return <g key={n}>
        <path d={`M34 ${yy}L62 ${yy}`} stroke={M_COLOR.secS} strokeWidth={1.4} /><path d={`M${W - 62} ${yy}L${W - 34} ${yy}`} stroke={M_COLOR.secR} strokeWidth={1.4} />
        <rect x={62} y={yy - 8} width={W - 124} height={16} rx={3} fill="#fff" stroke="#8a949e" />
        <text x={68} y={yy + 3} className="pl-s">节点 {n + 1}</text>
        {Array.from({ length: 8 }, (_, u) => <rect key={u} x={112 + u * ((W - 186) / 8)} y={yy - 5} width={(W - 186) / 8 - 4} height={10} rx={2} fill={units ? npuCol(units[n].npu[u].st) : '#cfe3f3'} stroke="#6b757f" strokeWidth={0.6}><title>{`节点 ${n + 1} · NPU ${u + 1} 冷板`}</title></rect>)}
      </g>; })}
    </> : <>
      <text x={40} y={38} textAnchor="middle" className="pl-s">柜顶 A 母排</text><text x={W - 40} y={38} textAnchor="middle" className="pl-s">柜顶 B 母排</text>
      <path d={`M40 44L40 ${H - 52}`} stroke={M_COLOR.A} strokeWidth={3.5} /><path d={`M${W - 40} 44L${W - 40} ${H - 52}`} stroke={M_COLOR.B} strokeWidth={3.5} />
      {Array.from({ length: 8 }, (_, k) => { const n = 7 - k, yy = 58 + k * 17.5; return <g key={n}><rect x={56} y={yy - 7} width={W - 112} height={14} rx={2} fill={units ? npuCol(units[n].st) : '#fff'} stroke="#8a949e" /><text x={W / 2} y={yy + 3.5} textAnchor="middle" className="pl-s">节点 {n + 1}</text></g>; })}
      <rect x={24} y={H - 50} width={W / 2 - 30} height={22} rx={3} fill="#fbeec4" stroke={M_COLOR.A} /><rect x={W / 2 + 6} y={H - 50} width={W / 2 - 30} height={22} rx={3} fill="#e6dcfb" stroke={M_COLOR.B} />
      <text x={24 + (W / 2 - 30) / 2} y={H - 35} textAnchor="middle" className="pl-s">电源框 A</text><text x={W / 2 + 6 + (W / 2 - 30) / 2} y={H - 35} textAnchor="middle" className="pl-s">电源框 B</text>
      <text x={W / 2} y={H - 12} textAnchor="middle" className="pl-s">两个电源框并联供电，任一路在即可</text>
    </>}
  </g>;
}

const CHAIN: Record<string, string[]> = {
  cooling: ['冷却塔 CT', '冷却水集管与立管', '冷机冷凝器 ⇄ 蒸发器', '一次泵 P-10x', '分水器 CHS', '立管穿 2F 楼板', 'CDU 板换一次侧 ⇄ 二次侧', '二次泵 P-2xx（两台并联）', '每排机柜上方的供液主管', '每柜支管（关断阀 + 快速接头）', '柜顶分水管', '柜内竖向分水器', '节点软管', 'NPU 冷板'],
  power: ['110kV 进线', '主变 110 / 10kV', '10kV 中压母线（市电 / 柴发经 ATS 二选一）', 'POD 变压器 TX-A / TX-B（10 / 0.4kV）', 'UPS-A / UPS-B（屋面锂电接直流母线）', '低压配电柜 LV-A / LV-B', '2F 母线槽 A / B', '每个超节点的插接箱', '每排机柜上方的小母线', '每柜下引线', '柜顶 A / B 母排', '柜底电源框 A / B', '节点'],
};

export function PlantTab({ sys }: { sys: 'cooling' | 'power' }) {
  const plant = useStore((s) => s.plant), H = hooks.plant;
  const [, force] = useReducer((x: number) => x + 1, 0), svgRef = useRef<SVGSVGElement>(null);
  useEffect(() => { const t = setInterval(force, 300); return () => clearInterval(t); }, []);
  const pod = plant.pod, d: Diagram = useMemo(() => (sys === 'cooling' ? coolingDiagram(pod) : powerDiagram(pod)), [sys, pod]);
  const selNode = plant.sel ? d.byId[plant.sel] ?? d.nodes.find((n) => n.comp === plant.sel) ?? null : null;
  const tr = useMemo(() => (selNode ? trace(d, selNode.id) : null), [d, selNode?.id]);
  if (!H) return <div className="wb-page"><p className="hint">这一页要读正在运行的仿真，请从主界面打开工作台。</p></div>;
  const sim = H.sim, P = sim.pods[pod], st = plantState(sim, pod), rd = plantReadings(sim, pod), cool = sys === 'cooling';
  const pick = (id: string | null) => setState({ plant: { pod, sel: id } });
  const comp = (n: PNode) => (n.comp ? sim.comps[n.comp] : null);
  const status = (n: PNode) => comp(n)?.status ?? 'ok';
  const sub = (n: PNode): string => {
    const c = comp(n);
    if (n.sym === 'inst') return rd[n.inst!.read];
    if (!c) return n.sym === 'pump' ? (st[n.k!]?.on ? '运行' : '停') : '';
    switch (c.type) {
      case 'chiller': case 'tower': case 'gen': return MODE[c.mode] ?? c.mode;
      case 'pump': return c.fault ? '故障' : pct(c.speed);
      case 'cdu': return `流量 ${pct(c.flow)}`;
      case 'ups': return `${MODE[c.mode] ?? c.mode} · 负载 ${pct(c.load / 7200)}`;
      case 'bat': { const u = sim.comps[c.ups]; return `SOC ${pct(u.soc)}${u.mode === 'battery' ? ' · 放电中' : ''}`; }
      case 'tx': return c.live ? '带电' : '失电';
      case 'utility': return n.sym === 'grid' ? (c.fault ? '失压' : '正常供电') : '';
      default: return '';
    }
  };
  const selComp = selNode && comp(selNode), desc = selNode?.comp ? H.describe(selNode.comp) : null, faulty = !!selNode?.comp && H.hasFault(selNode.comp);
  const selRack = selComp?.type === 'rack' ? selComp : null;
  const feed = { A: !!P.upss.find((u: any) => u.side === 'A')?.feedOK, B: !!P.upss.find((u: any) => u.side === 'B')?.feedOK };
  const srcs = tr?.sources.map((id) => d.byId[id].tag || d.byId[id].name) ?? [], loads = tr?.loads ?? [];
  const media = (cool ? ['cws', 'cwr', 'chs', 'chr', 'secS', 'secR'] : ['hv', 'mv', 'gen', 'A', 'B', 'bat']) as Medium[];

  return <div className="wb-two pl">
    <aside className="ck-par">
      <h4>{cool ? '冷却系统图' : '供电单线图'}</h4>
      <label><span>看哪个 POD</span>
        <select value={pod} onChange={(e) => setState({ plant: { pod: e.target.value, sel: null } })}>{Object.keys(sim.pods).map((p) => <option key={p} value={p}>POD-{p}（{+p <= 8 ? '1' : '2'} 号楼）{sim.pods[p].health !== 'ok' ? ' · 有告警' : ''}</option>)}</select></label>
      <div className="tr-btns"><button onClick={() => H.locate(null, pod, sys)}>在 3D 里看这个 POD</button></div>

      <h4>选中的设备</h4>
      {selNode ? <>
        <p className="pl-sel"><b>{selNode.tag ? `${selNode.tag} · ` : ''}{selNode.name}</b>{selNode.comp && <i className="pill" data-st={status(selNode)}>{ST_TEXT[status(selNode)] ?? status(selNode)}</i>}</p>
        {desc && <table className="pl-rows"><tbody>{desc.rows.map(([k, v]: [string, string]) => <tr key={k}><td>{k}</td><td>{v}</td></tr>)}</tbody></table>}
        {selNode.desc && <p className="hint">{selNode.desc}</p>}
        {tr && <p className="hint">{srcs.length ? <>{cool ? '冷量来自' : '电来自'}：<b>{srcs.join('、')}</b>。</> : <>它是源头。</>}{loads.length ? <> 它下游有 <b>{loads.filter((id) => d.byId[id].sym === 'cab').length}</b> 台机柜{loads.some((id) => d.byId[id].sym === 'load') ? '，以及图上虚线框里的负载' : ''}。</> : null} 图上加粗的是相关的管线，其余淡出。</p>}
        <div className="tr-btns">
          <button onClick={() => H.locate(selNode.comp ?? null, pod, sys)}>{selNode.comp ? '在 3D 里看这台设备' : '在 3D 里看它所在的 POD'}</button>
          {selNode.comp && desc && (faulty ? <button onClick={() => { H.repair(selNode.comp!); force(); }}>修复</button> : desc.injectable && selComp.type !== 'rack' && selComp.type !== 'ic' ? <button className="danger" onClick={() => { H.inject(selNode.comp!); force(); }}>注入故障</button> : null)}
        </div>
        {!selNode.comp && <p className="hint">这台设备在 3D 里画了外形，但仿真里没有单独的状态和故障模式，所以这里不能注入。</p>}
        <button className="link" onClick={() => pick(null)}>取消选中</button>
      </> : <p className="hint">点图上任意一台设备或一段管线：会标出它的{cool ? '水' : '电'}从哪里来、供给哪些机柜{cool ? '、回水走哪条路' : ''}。设施设备可以直接在这里注入故障，图和 3D 同时变化。</p>}

      <h4>图例</h4>
      <div className="pl-legend">
        {media.map((m) => <span key={m}><i style={{ background: M_COLOR[m] }} />{M_NAME[m]}</span>)}
        <span><i style={{ background: OFF }} />虚线灰色：没有流量 / 没有电</span>
        <span><i style={{ background: BAD }} />红色：{cool ? '回液超过 85°C 降频线' : 'UPS 输出不稳定'}</span>
        {cool ? <span><svg width="14" height="10"><path d="M1 1L13 9L13 1L1 9Z" fill="#fff" stroke="#4a545e" /></svg>关断阀</span> : <span><svg width="14" height="10"><rect x="3" y="1" width="8" height="8" fill="#d99a00" /></svg>断路器（实心 = 合）</span>}
        {cool && <span><svg width="14" height="14"><circle cx="7" cy="7" r="6" fill="#fff" stroke="#27313b" /><path d="M1 7L13 7" stroke="#27313b" strokeWidth="0.8" /></svg>仪表（TT 温度 · FT 流量 · TI 结温）</span>}
        {cool ? <span>机柜格子的颜色 = NPU 结温</span> : <span>机柜格子上半 = A 路有电，下半 = B 路有电</span>}
      </div>

      <h4>从源头到{cool ? '冷板' : '节点'}，一共这几段</h4>
      <ol className="pl-chain">{CHAIN[sys].map((s) => <li key={s}>{s}</li>)}</ol>
      <p className="hint">这是示意性的系统图，用来说明连接关系和故障时哪一段受影响，不是施工图：管径、阀门数量、开关柜回路数没有按工程设计展开。{cool ? '流量和温度来自仿真的简化模型（一次侧按整个 POD 一个水温、二次侧按每个 CDU 一个流量），不是 CFD 或水力计算，也没有实测。' : '负载和电池电量来自仿真的简化模型，没有做潮流和短路计算，也没有实测。存储柜和管理柜的配电在 3D 和这张图里都没有画。'}</p>
    </aside>

    <main className="wb-main">
      <div className="wb-cards">
        {cool ? <>
          <div><b>一次侧供水温度</b><em style={{ color: P.tfws > 25.8 ? '#d98613' : undefined }}>{P.tfws.toFixed(1)} °C</em><span>设定 25 °C · 超过 45 °C 蓄冷罐放尽</span></div>
          <div><b>制冷量 / 热负荷</b><em>{(P.capacity / 1000).toFixed(1)} / {(P.heat / 1000).toFixed(1)} MW</em><span>单台冷机 3.3 MW</span></div>
          <div><b>在运行的冷机 / 冷却塔</b><em>{P.nCH} / {P.nCT}</em><span>各 4 台，3 用 1 备 · 冗余 {P.coolRed}</span></div>
          <div><b>最热的超节点</b><em style={{ color: Math.max(...P.sns.map((s: any) => s.temp)) > 85 ? '#c0392b' : undefined }}>{Math.max(...P.sns.map((s: any) => s.temp)).toFixed(0)} °C</em><span>85 °C 降频 · 105 °C 保护下电</span></div>
        </> : <>
          <div><b>中压母线电源</b><em style={{ color: sim.comps.mv.live ? undefined : '#c0392b' }}>{({ utility: '市电', gen: '柴发', none: '无' } as any)[sim.comps.mv.source]}</em><span>{sim.comps.mv.live ? '母线带电' : '母线失电'} · 柴发 {sim.gens.filter((g: any) => g.mode === 'running').length} / {sim.gens.length} 组在运行</span></div>
          <div><b>POD 功率</b><em>{mw(P.power)}</em><span>{['两路都断', '单路供电', 'A / B 双路'][P.feeds]}{P.capFreq < 0.999 ? ` · 功率封顶 ${pct(P.capFreq)}` : ''}</span></div>
          {P.upss.map((u: any) => <div key={u.id}><b>UPS-{u.side}</b><em style={{ color: u.mode === 'online' ? undefined : u.feedOK ? '#d98613' : '#c0392b' }}>{MODE[u.mode] ?? u.mode}</em><span>{mw(u.load)}（{pct(u.load / 7200)}）· 锂电 {pct(u.soc)}</span></div>)}
        </>}
      </div>
      <div className="pl-bar"><span className="hint">{cool ? '管线的走向和 3D 里一致：1F 冷源 → 屋面冷却塔，1F 分 / 集水器 → 2F 的 CDU → 两排机柜上方的主管。' : '线路的走向和 3D 里一致：园区变电站和柴发 → 中压配电 → 3F 变压器和 UPS → 2F 母线槽 → 两排机柜上方的小母线。'}</span><span className="grow" /><button onClick={() => svgRef.current && exportSvg(svgRef.current, `aidc-${cool ? 'cooling-pid' : 'power-sld'}-pod${pod}.svg`)}>导出 SVG</button></div>
      <svg ref={svgRef} viewBox={`0 0 ${d.W} ${d.H}`} className="wb-chart pl-svg" role="img" aria-label={cool ? '冷却系统流程图' : '供电单线图'} onClick={() => pick(null)}>
        {cool ? <>
          <text x={20} y={30} className="pl-z">屋面</text><text x={20} y={250} className="pl-z">1F 冷源</text><text x={20} y={600} className="pl-z">2F IT 机房</text>
          <path d={`M10 175L${660} 175`} className="pl-zl" /><path d={`M10 566L${d.W - 10} 566`} className="pl-zl" />
          <text x={52} y={487} textAnchor="end" className="pl-s">集水器</text><text x={52} y={527} textAnchor="end" className="pl-s">分水器</text>
        </> : <>
          <text x={20} y={30} className="pl-z">园区</text><text x={20} y={318} className="pl-z">3F 配电 · 屋面锂电</text><text x={20} y={592} className="pl-z">2F IT 机房</text>
          <path d={`M10 300L${d.W - 10} 300`} className="pl-zl" /><path d={`M10 582L${d.W - 10} 582`} className="pl-zl" />
          <text x={460} y={76} className="pl-s">110kV 母线</text><text x={460} y={196} className="pl-s">10kV 市电进线段</text><text x={1140} y={196} className="pl-s">10kV 柴发并机母线</text>
          <text x={112} y={277} textAnchor="end" className="pl-t">10kV</text><text x={1388} y={277} className="pl-s">中压配电 / ATS</text>
          <text x={52} y={606} textAnchor="end" className="pl-s">A</text><text x={52} y={630} textAnchor="end" className="pl-s">B</text>
        </>}
        {[1, 2, 3, 4].map((k) => { const bx = 60 + (k - 1) * 350, sn = P.sns[k - 1], yy = cool ? 596 : 652; return <text key={k} x={bx + (cool ? 160 : 170)} y={yy} className="pl-t" textAnchor={cool ? 'start' : 'middle'}>超节点 {pod}-{k}{cool ? '' : ` · ${sn.power ? mw(sn.power) : ''}`}</text>; })}
        {d.nodes.filter((n) => ['header', 'bus', 'main'].includes(n.sym)).map((n) => <Node key={n.id} n={n} st="ok" seg={st[n.k!]} sel={selNode?.id === n.id} dim={!!tr && !tr.nodes.has(n.id)} onPick={() => pick(n.id)} />)}
        {d.edges.map((e, i) => <Edge key={i} e={e} s={st[e.k]} dim={!!tr && !tr.edges.has(i)} hot={!!tr && tr.edges.has(i)} thin={d.byId[e.a].sym === 'cab' || d.byId[e.b].sym === 'cab'} />)}
        {d.nodes.filter((n) => !['header', 'bus', 'main'].includes(n.sym)).map((n) => {
          const c = comp(n);
          return <Node key={n.id} n={n} st={status(n)} seg={n.k ? st[n.k] : undefined} sub={sub(n)} sel={selNode?.id === n.id} dim={!!tr && !tr.nodes.has(n.id)} onPick={() => pick(n.id)}
            fill={n.sym === 'cab' && cool ? (c?.type === 'rack' ? (c.powered && !c.off ? heat(c.temp) : '#aab2ba') : '#dfe4e8') : undefined}
            split={n.sym === 'cab' && !cool ? [feed.A && c?.powered !== false, feed.B && c?.powered !== false] : undefined} />;
        })}
        <CabinetInset sys={sys} x={cool ? 900 : 570} y={cool ? 190 : 316} rack={selRack} sim={sim} />
        {cool && <g transform="translate(900 40)" className="pl-inset">
          <rect width={420} height={132} rx={8} fill="#fafbfc" stroke="#d5dae0" />
          <text x={12} y={18} className="pl-t">这一刻的状态</text>
          {[`冷机：${P.chillers.map((c: any) => `${c.short} ${MODE[c.mode]}`).join(' · ')}`, `冷却塔：${P.towers.map((c: any) => `${c.short} ${MODE[c.mode]}`).join(' · ')}`,
            `蓄冷罐：${st.tank.on ? '放冷中（冷机全停）' : '待命'} · 一次侧供水 ${P.tfws.toFixed(1)} °C`,
            ...P.sns.map((s: any) => `CDU ${s.id}：流量 ${pct(s.cdu.flow)} · 泵 ${s.pumps.map((p: any) => (p.fault ? '故障' : pct(p.speed))).join(' / ')} · 最高结温 ${s.temp.toFixed(0)} °C`)]
            .map((t, i) => <text key={i} x={12} y={36 + i * 15} className="pl-s">{t}</text>)}
        </g>}
      </svg>
    </main>
  </div>;
}
