// 冷却系统图（P&ID）和供电单线图（SLD）：一个冷源分区（象限 / POD）里每根管、每条线从源头到机柜是怎么接的。画的是当前一代（按华为公开图纸的结构，见 docs/design/14）。
// 两种园区布局共用一套两级的图：上半张是分区总图（源头 → 每个超节点一个方块），下半张是选中超节点的放大图（供电单元或 TMU 组 → 20 台机柜）。
// 图上的设备就是 3D 里的那一批，状态直接读正在运行的仿真：3D 里注入的故障这里立刻看得到，这里注入的 3D 里也一样。
// 点任意设备：高亮它的水 / 电从哪里来、供给谁、回水走哪条路；"在 3D 里看"跳回 3D 定位到同一台设备。
/* eslint-disable @typescript-eslint/no-explicit-any */
import { Diagram } from './Diagram.tsx';
import { NextPlant } from './NextPlant.tsx';
import { useEffect, useState, useMemo, useReducer, useRef } from 'react';
import { CAMPUS } from '../../model/campus.ts';
import { FAN_WALLS, HM_SETS, TMU_PER_SN, coolingDiagram, genOf, mvGroupsOf, plantReadings, plantState, powerDiagram, trace, type Diagram as PlantDiagram, type Medium, type PEdge, type PNode, type SegState, type Sym } from '../../model/plant.ts';
import { exportSvg } from './TopologyTab.tsx';
import { Cite } from './Cite.tsx';
import { hooks, setState, useStore } from './store.ts';

const Z = CAMPUS.zoneWord, SIDES = ['A', 'B'] as const;
/** 分区的叫法夹在中文里时，拉丁字母的（POD）两边留空格：ZL 左边留、ZR 右边留、ZP 两边都留。 */
const LAT = /^[A-Za-z]/.test(Z), ZL = LAT ? ` ${Z}` : Z, ZR = LAT ? `${Z} ` : Z, ZP = LAT ? ` ${Z} ` : Z;
/** 管道 / 母线类的节点：画在连线下面。 */
const LINES: Sym[] = ['header', 'bus', 'main'];
const M_COLOR: Record<Medium, string> = { mu: '#3aa7c9', cws: '#1fa870', cwr: '#6cc9a3', chs: '#1490d6', chr: '#e8691c', secS: '#1490d6', secR: '#e8691c', hv: '#5b6570', mv: '#b98a12', gen: '#9a6a00', aux: '#8a949e', A: '#d99a00', B: '#7a4fe0', bat: '#f08a00' };
const M_NAME: Record<Medium, string> = { mu: '补水', cws: '冷却水供水（塔 → 板换）', cwr: '冷却水回水（板换 → 塔）', chs: '一次侧供水（板换 → TMU）', chr: '一次侧回水（TMU → 板换）', secS: '二次侧冷却液供液', secR: '二次侧冷却液回液', hv: '110kV', mv: '10kV', gen: '10kV 柴发', aux: '冷源 UPS 进出线', A: 'A 路（中压 A 段 → 0.4kV）', B: 'B 路（中压 B 段 → 0.4kV）', bat: '电池直流' };
const OFF = '#b9c0c7', BAD = '#d93a3a', WARM = '#e0941a', INK = '#27313b';
const ST_COLOR: Record<string, string> = { ok: '#2f9e5b', warn: '#e0941a', fault: '#d93a3a', standby: '#8fa0b3', active: '#2f8cf0', off: '#596370' };
const ST_TEXT: Record<string, string> = { ok: '正常', warn: '降级', fault: '故障', standby: '备用', active: '动作中', off: '停机' };
const MODE: Record<string, string> = { online: '在线', battery: '电池放电', bypass: '旁路', unstable: '输出不稳', fault: '故障隔离', dead: '输出中断', standby: '备用', starting: '启动中', running: '运行', cooldown: '停机中', nopower: '失电' };
const UPS_KW = CAMPUS.pod.upsKw;   // 一个超节点单侧 UPS 的容量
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
      case 'header': case 'bus': case 'main': return <rect x={x} y={y} width={w} height={h} rx={n.sym === 'main' ? 1 : 2} fill={st === 'fault' ? BAD : segColor(n.m!, seg)} />;
      case 'tower': return <><path d={`M${x + 6} ${y + 16}L${x + w - 6} ${y + 16}L${x + w} ${y + h}L${x} ${y + h}Z`} fill="#fff" stroke={c} strokeWidth={1.8} />
        <ellipse cx={cx} cy={y + 9} rx={17} ry={6} fill="#fff" stroke={c} strokeWidth={1.6} /><path d={`M${cx - 13} ${y + 9}L${cx + 13} ${y + 9}`} stroke={c} strokeWidth={1.4} className={st === 'ok' ? 'pl-spin' : ''} style={{ transformOrigin: `${cx}px ${y + 9}px` }} />
        {[0, 1, 2].map((k) => <path key={k} d={`M${x + 8} ${y + 26 + k * 8}L${x + w - 8} ${y + 26 + k * 8}`} stroke={c} strokeWidth={0.9} opacity={0.6} />)}</>;
      case 'hx': return <><rect x={x} y={y} width={w} height={h} rx={3} fill="#fff" stroke={c} strokeWidth={1.8} />
        {Array.from({ length: 9 }, (_, k) => <path key={k} d={`M${x + 15 + k * 10} ${y + 6}L${x + 15 + k * 10} ${y + h - 6}`} stroke={k % 2 ? M_COLOR.chs : M_COLOR.cws} strokeWidth={1.6} opacity={0.75} />)}
        <rect x={cx - 15} y={cy - 8} width={30} height={16} rx={3} fill="#fff" stroke={c} strokeWidth={1} /><text x={cx} y={cy + 3.5} textAnchor="middle" className="pl-s" fill={ink}>板换</text></>;
      case 'pump': { const down = /^[cp]p/.test(n.id); return <><circle cx={cx} cy={cy} r={w / 2} fill="#fff" stroke={c} strokeWidth={1.8} /><path d={down ? `M${cx - 6} ${cy - 3}L${cx + 6} ${cy - 3}L${cx} ${cy + 8}Z` : `M${cx - 3} ${cy - 6}L${cx - 3} ${cy + 6}L${cx + 8} ${cy}Z`} fill={c} /></>; }
      case 'tmu': return <><rect x={x} y={y} width={w} height={h} rx={5} fill="#fff" stroke={c} strokeWidth={1.8} />
        <text x={cx} y={y + 14} textAnchor="middle" className="pl-t">{n.tag}</text>
        <circle cx={cx} cy={cy + 4} r={8} fill="#fff" stroke={c} strokeWidth={1.4} /><path d={`M${cx - 4} ${cy}L${cx + 4} ${cy}L${cx} ${cy + 9}Z`} fill={c} />
        <text x={cx} y={y + h - 5} textAnchor="middle" className="pl-s" fill={c}>{sub}</text></>;
      case 'ctl': case 'cups': case 'water': case 'fw': case 'box': return <><rect x={x} y={y} width={w} height={h} rx={5} fill="#fff" stroke={n.sym === 'box' ? '#7b858f' : c} strokeWidth={n.sym === 'box' ? 1.2 : 1.8} strokeDasharray={n.sym === 'box' ? '5 3' : undefined} />
        <text x={cx} y={sub ? cy - 2 : cy + 4} textAnchor="middle" className={n.sym === 'box' || n.sym === 'fw' ? 'pl-s' : 'pl-t'} fill={ink}>{n.tag}</text>
        <text x={cx} y={cy + 11} textAnchor="middle" className="pl-s" fill={c}>{sub}</text></>;
      case 'fdr': return <><rect x={x + 2} y={y + 2} width={w - 4} height={h - 4} fill={seg?.on ? M_COLOR.mv : '#fff'} stroke={st === 'ok' ? (seg?.on ? M_COLOR.mv : '#7b858f') : c} strokeWidth={1.6} /><path d={`M${x + 4} ${y + 4}L${x + w - 4} ${y + h - 4}M${x + w - 4} ${y + 4}L${x + 4} ${y + h - 4}`} stroke={seg?.on ? '#fff' : '#7b858f'} strokeWidth={1} /></>;
      case 'snb': return <><rect x={x} y={y} width={w} height={h} rx={5} fill={sel ? '#e3efff' : '#fff'} stroke={st === 'ok' ? (sel ? '#2b7fd9' : '#5b6570') : c} strokeWidth={sel || st !== 'ok' ? 2.2 : 1.2} />
        <text x={cx} y={y + 15} textAnchor="middle" className="pl-t">{w >= 74 ? '超节点 ' : ''}{n.tag}</text>
        <text x={cx} y={y + 29} textAnchor="middle" className="pl-s" fill={st === 'ok' ? '#3a434c' : c}>{sub}</text>
        {split ? <><rect x={x + 8} y={y + h - 14} width={w / 2 - 11} height={7} rx={2} fill={split[0] ? M_COLOR.A : '#d5dae0'} /><rect x={cx + 3} y={y + h - 14} width={w / 2 - 11} height={7} rx={2} fill={split[1] ? M_COLOR.B : '#d5dae0'} /></>
          : <rect x={x + 8} y={y + h - 14} width={w - 16} height={7} rx={2} fill={fill ?? '#d5dae0'} />}</>;
      case 'cab': return split
        ? <><rect x={x} y={y} width={w} height={h / 2} fill={split[0] ? '#f6dc94' : '#e3e7ea'} /><rect x={x} y={cy} width={w} height={h / 2} fill={split[1] ? '#cdbcf5' : '#e3e7ea'} /><rect x={x} y={y} width={w} height={h} rx={2} fill="none" stroke={st === 'ok' ? '#5b6570' : c} strokeWidth={st === 'ok' ? 1 : 2} /><text x={cx} y={cy + 3} textAnchor="middle" className="pl-c">{n.tag}</text></>
        : <><rect x={x} y={y} width={w} height={h} rx={2} fill={fill ?? '#eef1f4'} stroke={st === 'ok' || st === 'standby' ? '#5b6570' : c} strokeWidth={st === 'ok' || st === 'standby' ? 1 : 2} /><text x={cx} y={cy + 3} textAnchor="middle" className="pl-c">{n.tag}</text></>;
      case 'grid': return <><path d={`M${cx - 14} ${y + 4}L${cx} ${y + 22}L${cx + 14} ${y + 4}`} fill="none" stroke={c} strokeWidth={2} /><path d={`M${cx} ${y + 22}L${cx} ${y + h}`} stroke={c} strokeWidth={2} /></>;
      case 'tx': return <><circle cx={cx} cy={y + 18} r={15} fill="#fff" stroke={c} strokeWidth={1.8} /><circle cx={cx} cy={y + h - 18} r={15} fill="none" stroke={c} strokeWidth={1.8} /></>;
      case 'gen': return <><circle cx={cx} cy={cy} r={w / 2} fill="#fff" stroke={c} strokeWidth={1.8} /><text x={cx} y={cy + 5} textAnchor="middle" className="pl-g" fill={c}>G</text></>;
      case 'ups': return <><rect x={x} y={y} width={w} height={h} rx={5} fill="#fff" stroke={c} strokeWidth={1.8} />
        {[[x + 10, '~', '='], [x + w - 46, '=', '~']].map(([bx, a, b], i) => <g key={i}><rect x={bx as number} y={y + 7} width={36} height={24} fill="#fff" stroke={ink} strokeWidth={1} /><path d={`M${bx} ${y + 31}L${(bx as number) + 36} ${y + 7}`} stroke={ink} strokeWidth={0.8} /><text x={(bx as number) + 9} y={y + 18} textAnchor="middle" className="pl-s" fill={ink}>{a}</text><text x={(bx as number) + 27} y={y + 28} textAnchor="middle" className="pl-s" fill={ink}>{b}</text></g>)}
        <path d={`M${x + 46} ${y + 19}L${x + w - 46} ${y + 19}`} stroke={ink} strokeWidth={1} /><text x={cx} y={y + h - 8} textAnchor="middle" className="pl-s" fill={c}>{sub}</text></>;
      case 'bat': { const nc = w < 60 ? 2 : 3, x0 = cx - ((nc - 1) * 16 + 6) / 2; return <><rect x={x} y={y} width={w} height={h} rx={4} fill="#fff" stroke={c} strokeWidth={1.8} />{Array.from({ length: nc }, (_, k) => <g key={k}><path d={`M${x0 + k * 16} ${y + 8}L${x0 + k * 16} ${y + h - 8}`} stroke={ink} strokeWidth={1.6} /><path d={`M${x0 + 6 + k * 16} ${y + 13}L${x0 + 6 + k * 16} ${y + h - 13}`} stroke={ink} strokeWidth={3} /></g>)}</>; }
      case 'tie': { const on = !!seg?.on, col = st === 'fault' ? BAD : on ? M_COLOR.mv : '#7b858f', hz = w > h;   // 母联：平时分（空心、虚线），合上以后实心
        return <><path d={hz ? `M${x} ${cy}L${cx - 6} ${cy}M${cx + 6} ${cy}L${x + w} ${cy}` : `M${cx} ${y}L${cx} ${cy - 6}M${cx} ${cy + 6}L${cx} ${y + h}`} stroke={col} strokeWidth={1.6} strokeDasharray={on ? undefined : '3 2'} />
          <rect x={cx - 5} y={cy - 5} width={10} height={10} fill={on ? col : '#fff'} stroke={col} strokeWidth={1.4} />
          {hz && <text x={cx} y={y + h + 11} textAnchor="middle" className="pl-s" fill={st === 'ok' || st === 'standby' ? undefined : c}>母联（电气联锁）{sub ? ` · ${sub}` : ''}</text>}</>; }
      case 'load': return <><rect x={x} y={y} width={w} height={h} rx={8} fill="#fff" stroke={seg?.on === false ? OFF : '#5b6570'} strokeWidth={1.5} strokeDasharray="5 3" /><text x={cx} y={cy + 4} textAnchor="middle" className="pl-t">{n.name}</text></>;
      case 'inst': { const [a, b] = n.tag.split(' '); return <><path d={`M${cx} ${cy}L${n.inst!.lead[0]} ${n.inst!.lead[1]}`} stroke="#6b757f" strokeWidth={0.9} strokeDasharray="2 2" /><circle cx={cx} cy={cy} r={12} fill="#fff" stroke="#27313b" strokeWidth={1.2} /><path d={`M${cx - 12} ${cy}L${cx + 12} ${cy}`} stroke="#27313b" strokeWidth={0.8} /><text x={cx} y={cy - 2.5} textAnchor="middle" className="pl-i">{a}</text><text x={cx} y={cy + 8.5} textAnchor="middle" className="pl-i">{b}</text></>; }
    }
  })();
  const bare = ['header', 'bus', 'main', 'tie', 'cab', 'load', 'inst', 'tmu', 'ctl', 'cups', 'water', 'fw', 'box', 'fdr', 'snb'].includes(n.sym);
  return <g className="pl-n" role="button" tabIndex={0} aria-label={n.name} data-device={n.comp||n.id} onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();onPick();}}} opacity={dim ? 0.22 : 1} onClick={(e) => { e.stopPropagation(); onPick(); }}>
    <title>{`${n.tag ? `${n.tag} · ` : ''}${n.name}${n.comp ? `\n${ST_TEXT[st] ?? st}` : ''}${n.desc ? `\n${n.desc}` : ''}`}</title>
    {sel && <rect x={x - 5} y={y - 5} width={w + 10} height={h + 10} rx={6} fill="rgba(43,127,217,0.10)" stroke="#2b7fd9" strokeWidth={1.6} strokeDasharray="5 3" />}
    {(n.sym === 'header' || n.sym === 'bus' || n.sym === 'main' || n.sym === 'tie') && <rect x={x - 3} y={y - 5} width={w + 6} height={h + 10} fill="transparent" />}
    {body}
    {!bare && (() => {
      // 位号和实时读数放在哪：避开从设备上下穿过的管线
      const two = (tx: number, ty: number, anchor: 'start' | 'middle' | 'end', gap = 11) => <><text x={tx} y={ty} textAnchor={anchor} className="pl-t">{n.tag}</text><text x={tx} y={ty + gap} textAnchor={anchor} className="pl-s" fill={c}>{sub}</text></>;
      switch (n.sym) {
        case 'tower': case 'gen': case 'bat': return two(cx, y - 16, 'middle');
        case 'tx': return x < 700 ? two(x - 6, cy - 1, 'end') : two(x + w + 6, cy - 1, 'start');
        case 'hx': return two(x - 7, y + 14, 'end', 12);
        case 'pump': return /^[cp]p/.test(n.id) ? two(x - 6, cy - 1, 'end') : two(x + w + 6, cy - 1, 'start');
        case 'ups': return <><text x={x} y={y - 5} className="pl-t">{n.tag}</text><text x={x + w} y={y - 5} textAnchor="end" className="pl-s">5×600kVA</text></>;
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
  cooling: ['冷却塔 CT（补水接在冷却水系统上）', '冷却水集管与立管', '水力模块：冷却泵 P-0x', '板换（冷却水 ⇄ 一次侧，没有冷机）', '冷冻泵 P-10x', '分水器 CHS', '这个超节点的一次侧支管', 'TMU（图纸上在 1F 平台，4 台，板换 + 二次泵）', 'TMU 组的二次侧集管', '立管上到 2F，每排机柜的供液主管', '每柜支管（关断阀 + 快速接头）', '柜顶分水管', '柜内竖向分水器', '节点软管', 'NPU 冷板'],
  power: ['110kV 进线', '主变 110 / 10kV', '10kV 市电进线段；市电中断时换成柴发组 → 并机母线', '中压组：进线回路 A / B → 母线段 A / B（中间有母联）', '超节点的供电单元：变压器 TX-A / TX-B（10 / 0.4kV）', '低压进线段 A / B（中间有母联，电气联锁）', 'UPS-A / UPS-B（每侧 5 台 600kVA 并联，屋面电池柜接直流母线）', '这个超节点的 A / B 母线槽', '每排机柜上方的小母线', '每柜插接箱和下引线', '柜顶 A / B 母排', '柜底电源框 A / B', '节点'],
};
const RANK = ['ok', 'standby', 'active', 'warn', 'off', 'fault'];
/** 一组部件里最差的状态。“备用”不算异常（母联平时就是分开的）。 */
const worst = (list: (string | undefined)[]) => list.reduce<string>((a, b) => (b && b !== 'standby' && RANK.indexOf(b) > RANK.indexOf(a) ? b : a), 'ok');

export function PlantTab({sys}:{sys:'cooling'|'power'}) {
  return hooks.plant?.sim.gen==='gen2'? <NextPlant sys={sys}/> : <CurrentPlant sys={sys}/>;
}

function CurrentPlant({ sys }: { sys: 'cooling' | 'power' }) {
  const [query,search]=useState('');
  const plant = useStore((s) => s.plant), H = hooks.plant, sim = H?.sim;
  const [, force] = useReducer((x: number) => x + 1, 0), svgRef = useRef<SVGSVGElement>(null);
  useEffect(() => { const t = setInterval(force, 300); return () => clearInterval(t); }, []);
  const pod = sim && !sim.pods[plant.pod] ? Object.keys(sim.pods)[0] : plant.pod;
  // 放大哪个超节点：选中的是某个超节点里的设备（例如从 3D 跳过来）就跟着它，否则用上次点的方块
  const selSn = plant.sel && sim?.comps[plant.sel]?.pod === pod ? String(sim.comps[plant.sel].sn ?? '').split('-')[1] : undefined;
  const focus = Math.min(Math.max(1, +(selSn ?? plant.focus ?? 1) || 1), CAMPUS.snPerPod);
  const d: PlantDiagram = useMemo(() => (sys === 'cooling' ? coolingDiagram(pod, focus) : powerDiagram(pod, focus)), [sys, pod, focus]);
  const selNode = plant.sel ? d.byId[plant.sel] ?? d.nodes.find((n) => n.comp === plant.sel) ?? null : null;
  const tr = useMemo(() => (selNode ? trace(d, selNode.id) : null), [d, selNode?.id]);
  if (!H) return <div className="wb-page"><p className="hint">这一页要读正在运行的仿真，请从主界面打开工作台。</p></div>;
  const P = sim.pods[pod], st = plantState(sim, pod), rd = plantReadings(sim, pod), cool = sys === 'cooling', C = sim.comps;
  const fsn = P.sns[focus - 1], fid = `${pod}-${focus}`;
  const pick = (id: string | null) => setState({ plant: { pod, sel: id, focus } });
  const zoomTo = (k: number) => setState({ plant: { pod, sel: null, focus: k } });
  const comp = (n: PNode) => (n.comp ? C[n.comp] : null);
  /** 图上有编号、仿真里还没有的部件（另一路正在加）：不报错，画成灰色。 */
  const pending = (n: PNode) => !!n.comp && !C[n.comp];
  const snStatus = (k: number) => {
    const sn = P.sns[k - 1]; if (!sn) return 'ok';
    return cool ? worst([sn.cdu?.status, ...(sn.pumps ?? []).map((p: any) => p.status), sn.temp > 85 ? 'warn' : undefined])
      : worst([...SIDES.flatMap((S) => [sn.txs?.[S]?.status, C[`bw_${pod}_${k}_${S}`]?.status, C[`bat_${pod}_${k}_${S}`]?.status]), ...(sn.upss ?? []).map((u: any) => u.status), C[`lvt_${pod}_${k}`]?.status, sn.feeds === 0 ? 'fault' : sn.feeds === 1 ? 'warn' : undefined]);
  };
  const status = (n: PNode) => (n.sym === 'snb' ? snStatus(n.sn!) : pending(n) ? 'standby' : comp(n)?.status ?? 'ok');
  const feedOf = (k: number) => ({ A: !!st[`bwA${k}`]?.on, B: !!st[`bwB${k}`]?.on });
  const sub = (n: PNode): string => {
    const c = comp(n);
    if (n.sym === 'inst') return rd[n.inst!.read];
    if (n.sym === 'snb') { const sn = P.sns[n.sn! - 1]; return !sn ? '' : cool ? `${pct(sn.cdu.flow)} · ${sn.temp.toFixed(0)}°C` : sn.power ? mw(sn.power) : ''; }
    if (pending(n)) return '仿真里还没有';
    if (!c) return n.sym === 'pump' ? (st[n.k!]?.on ? '运行' : '停') : '';
    switch (c.type) {
      case 'chiller': case 'tower': case 'gen': return (MODE[c.mode] ?? c.mode) + (c.setsOut ? ` · 坏 ${c.setsOut} 台` : '');   // 当前一代里 chiller 类型的部件是水力模块泵组
      case 'pump': return c.fault ? '故障' : pct(c.speed);
      case 'cdu': return `流量 ${pct(c.flow)}`;
      case 'ups': return `${MODE[c.mode] ?? c.mode} · ${pct(c.load / UPS_KW)}${c.modsOut ? ` · 退 ${c.modsOut} 台` : ''}`;
      case 'bat': { const u = C[c.ups]; return (u ? `${u.mode === 'battery' ? '放电' : 'SOC'} ${pct(u.soc)}` : '') + (c.cabsOut ? ` · 坏 ${c.cabsOut} 柜` : ''); }
      case 'tx': return c.live ? '带电' : '失电';
      case 'utility': return n.sym === 'grid' ? (c.fault ? '失压' : '正常供电') : '';
      case 'cups': return c.fault ? '故障' : c.mode && c.mode !== 'online' ? `${MODE[c.mode] ?? c.mode} ${pct(c.soc ?? 0)}` : `在线 · 电池 ${pct(c.soc ?? 1)}`;
      case 'fw': return c.fault ? '故障' : MODE[c.mode] ?? c.mode ?? '运行';
      case 'water': return (c.fault ? '中断' : '正常') + (typeof c.level === 'number' && c.level < 0.999 ? ` · 蓄水 ${pct(c.level)}` : '');
      case 'mvt': case 'lvt': return c.fault ? '拒动' : c.closed ? '合' : '分';
      default: return '';
    }
  };
  const selComp = selNode && comp(selNode), desc = selComp ? H.describe(selNode!.comp!) : null, faulty = !!selComp && H.hasFault(selNode!.comp!);
  const selRack = selComp?.type === 'rack' ? selComp : null;
  const mvLive = !!(P.mvLive ?? C.mv.live), mvSrc = P.mvSrc ?? C.mv.source, cups = C[`cups_${pod}`], coolSoc = typeof cups?.soc === 'number' ? cups.soc : typeof sim.coolSoc === 'number' ? sim.coolSoc : 1;
  const coolUps = cups?.fault ? '故障' : mvLive ? '市电 / 柴发供电' : coolSoc > 0 ? `电池放电 ${pct(coolSoc)}` : '电池放空';
  const hm = P.chillers.slice(0, HM_SETS), nCT = P.towers.length, nSN = P.sns.length;
  const cnt = (list: any[], m: string) => list.filter((x) => x.mode === m).length;
  const srcs = tr?.sources.map((id) => d.byId[id].tag || d.byId[id].name) ?? [], loads = tr?.loads ?? [];
  const nCabs = loads.filter((id) => d.byId[id].sym === 'cab').length, nBlocks = loads.filter((id) => d.byId[id].sym === 'snb').length;
  const media = (cool ? ['cws', 'cwr', 'chs', 'chr', 'secS', 'secR', 'mu'] : ['hv', 'mv', 'gen', 'A', 'B', 'bat', 'aux']) as Medium[];
  const fb = d.byId[`sn${focus}`], zm = d.zoom, gi = genOf(pod), gen = C[`gen${gi}`], groups = mvGroupsOf(), myG = groups.find((x) => x.ks.includes(focus))!;
  const feedsCount = [2, 1, 0].map((f) => P.sns.filter((s: any) => s.feeds === f).length);
  const word = (id: string, yes: string, no: string) => (C[id] ? (C[id].fault ? '故障' : yes) : no);
  const insetLines: string[] = cool ? [
    `水力模块泵组：${hm.map((c: any, i: number) => `HM-${i + 1} ${MODE[c.mode] ?? c.mode}`).join(' · ')}`,
    `冷却塔 ${nCT} 台：运行 ${cnt(P.towers, 'running')} · 备用 ${cnt(P.towers, 'standby')} · 故障 ${P.towers.filter((t: any) => t.fault).length}`,
    `冷源 UPS：${coolUps} · 一次侧供水 ${P.tfws.toFixed(1)} °C`,
    `风墙：${Array.from({ length: FAN_WALLS }, (_, i) => C[`fw_${pod}_${i + 1}`]).map((c: any, i: number) => `FW-${i + 1} ${c ? (c.fault ? '故障' : MODE[c.mode] ?? '运行') : '—'}`).join(' · ')} · 送风 ${rd.tair}`,
    `补水：${word('water', '正常', '—（仿真里还没有）')}`,
    `TMU 组 ${fid}：流量 ${pct(fsn.cdu.flow)} · ${Array.from({ length: TMU_PER_SN }, (_, j) => { const p = C[`cdu_${pod}_${focus}_p${j + 1}`]; return p ? (p.fault ? '故障' : pct(p.speed)) : '—'; }).join(' / ')}`,
    `超节点 ${fid} 最高结温 ${fsn.temp.toFixed(0)} °C`,
  ] : [
    `中压组 ${myG.g}（带超节点 ${pod}-${myG.ks[0]} ~ ${pod}-${myG.ks[myG.ks.length - 1]}）`,
    `　进线 A / B：${SIDES.map((S) => word(`mvf_${pod}_${myG.g}_${S}`, st[`mvf${S}${myG.g}`].on ? '带电' : '无电', '—')).join(' / ')} · 母线段 A / B：${SIDES.map((S) => (st[`mvb${S}${myG.g}`].on ? '带电' : '失电')).join(' / ')} · 母联：${word(`mvt_${pod}_${myG.g}`, st[`mvt${myG.g}`].on ? '合' : '分', '—')}`,
    `柴发 G${gi}：${gen ? MODE[gen.mode] ?? gen.mode : '—'}${gen?.setsOut ? `（坏 ${gen.setsOut} 台）` : ''} · 并机母线：${word(`genbus${gi}`, '正常', '—')}`,
    `超节点 ${fid}：${fsn.power ? mw(fsn.power) : ''}${fsn.capFreq < 0.999 ? ` · 功率封顶 ${pct(fsn.capFreq)}` : ''}`,
    `　变压器 A / B：${SIDES.map((S) => (fsn.txs?.[S]?.live ? '带电' : '失电')).join(' / ')} · 低压母联：${word(`lvt_${pod}_${focus}`, st[`lvt${focus}`].on ? '合' : '分', '—')}`,
    ...(fsn.upss ?? []).map((u: any) => `　UPS-${u.side}：${MODE[u.mode] ?? u.mode} · ${mw(u.load)}（${pct(u.load / UPS_KW)}）${u.modsOut ? ` · 退出 ${u.modsOut} 台` : ''} · 电池 ${pct(u.soc)}${C[`bat_${pod}_${focus}_${u.side}`]?.cabsOut ? `（坏 ${C[`bat_${pod}_${focus}_${u.side}`].cabsOut} 柜）` : ''}`),
    `　母线槽 A / B：${SIDES.map((S) => word(`bw_${pod}_${focus}_${S}`, st[`bw${S}${focus}`].on ? '有电' : '无电', '—')).join(' / ')}`,
  ];

  return <div className="wb-two pl">
    <aside className="ck-par">
      <h4>{cool ? '冷却系统图' : '供电单线图'}</h4>
      <label><span>看哪个{ZL}</span>
        <select value={pod} onChange={(e) => setState({ plant: { pod: e.target.value, sel: null, focus: 1 } })}>{Object.keys(sim.pods).map((p) => <option key={p} value={p}>{sim.pods[p].name ?? `${Z} ${p}`}（{CAMPUS.layout === 'wuhu' || +p <= 12 ? '1' : '2'} 号楼）{sim.pods[p].health !== 'ok' ? ' · 有告警' : ''}</option>)}</select></label>
      <label><span>放大哪个超节点</span>
        <select value={focus} onChange={(e) => zoomTo(+e.target.value)}>{P.sns.map((s: any) => <option key={s.k} value={s.k}>超节点 {s.id}{s.job ? '' : '（空闲 / 热备）'}{snStatus(s.k) !== 'ok' ? ` · ${ST_TEXT[snStatus(s.k)] ?? ''}` : ''}</option>)}</select></label>
      <div className="tr-btns"><button onClick={() => H.locate(null, pod, sys)}>在 3D 里看这个{ZL}</button></div>
      <p className="hint">图分两级：上面是这个{ZP}的总图，从源头画到每个超节点的一个方块（{nSN} 个）；下面是选中超节点的放大图，画到 20 台机柜。点方块换放大的超节点。</p>

      <h4>查找与定位</h4>
      <input className="pl-search" type="search" placeholder="设备名、图号或组件 ID" aria-label="查找设备" value={query} onChange={e=>search(e.target.value)}/>
      {query.trim() && <div className="pl-match">{d.nodes.filter(n=>[n.name,n.tag,n.comp,n.id].join(' ').toLowerCase().includes(query.trim().toLowerCase())).map(n=>
        <button key={n.id} onClick={()=>{pick(n.id);search('');svgRef.current?.querySelector('[data-device="'+CSS.escape(n.comp||n.id)+'"]')?.scrollIntoView({block:'center',inline:'center'})}}>{n.tag||n.comp||n.id} · {n.name}</button>)}</div>}
      <h4>选中的设备</h4>
      {selNode ? <>
        <p className="pl-sel"><b>{selNode.tag ? `${selNode.tag} · ` : ''}{selNode.name}</b>{(selNode.comp || selNode.sym === 'snb') && <i className="pill" data-st={status(selNode)}>{pending(selNode) ? '仿真里还没有' : ST_TEXT[status(selNode)] ?? status(selNode)}</i>}</p>
        {desc && <table className="pl-rows"><tbody>{desc.rows.map(([k, v]: [string, string]) => <tr key={k}><td>{k}</td><td>{v}</td></tr>)}</tbody></table>}
        {selNode.desc && <p className="hint">{selNode.desc}</p>}
        {tr && <p className="hint">{!tr.edges.size ? <>图上它没有接线。</> : srcs.length ? <>{cool ? '冷量来自' : '电来自'}：<b>{srcs.join('、')}</b>。</> : <>它是源头。</>}{nCabs || nBlocks ? <> 它下游有{nCabs ? <>放大图里的 <b>{nCabs}</b> 台机柜</> : null}{nCabs && nBlocks ? '，以及' : ''}{nBlocks ? <>另外 <b>{nBlocks}</b> 个超节点（各 20 台机柜）</> : null}{loads.some((id) => d.byId[id].sym === 'load') ? '，还有图上虚线框里的负载' : ''}。</> : null} 图上加粗的是相关的管线，其余淡出。</p>}
        <div className="tr-btns">
          <button onClick={() => H.locate(selComp ? selNode.comp! : null, pod, sys)}>{selComp ? '在 3D 里看这台设备' : `在 3D 里看它所在的${ZL}`}</button>
          {selComp && desc && (faulty ? <button onClick={() => { H.repair(selNode.comp!); force(); }}>修复</button> : desc.injectable && selComp.type !== 'rack' && selComp.type !== 'ic' ? <button className="danger" onClick={() => { H.inject(selNode.comp!); force(); }}>注入故障</button> : null)}
        </div>
        {pending(selNode) ? <p className="hint">这是按图纸新加的部件（编号 {selNode.comp}），仿真里暂时还没有，所以现在没有状态、不能注入；仿真加上以后这里自动接上。</p>
          : !selNode.comp && selNode.sym !== 'snb' && <p className="hint">仿真里它没有单独的状态和故障模式，所以这里不能注入。</p>}
        <button className="link" onClick={() => pick(null)}>取消选中</button>
      </> : <p className="hint">点图上任意一台设备或一段管线：会标出它的{cool ? '水' : '电'}从哪里来、供给哪些机柜{cool ? '、回水走哪条路' : ''}。设施设备可以直接在这里注入故障，图和 3D 同时变化。</p>}

      <h4>图例</h4>
      <div className="pl-legend">
        {media.map((m) => <span key={m}><i style={{ background: M_COLOR[m] }} />{M_NAME[m]}</span>)}
        <span><i style={{ background: OFF }} />虚线灰色：没有流量 / 没有电（或仿真里还没有这个部件）</span>
        <span><i style={{ background: BAD }} />红色：{cool ? '回液超过 85°C 降频线' : 'UPS 输出不稳定'}</span>
        {cool ? <span>机柜格子的颜色 = NPU 结温；方块里是二次侧流量和最高结温</span> : <span>机柜格子上半 = A 路有电，下半 = B 路有电；方块底下两条 = 这个超节点的 A / B</span>}
      </div>

      <h4>图形符号</h4>
      <div className="pl-legend pl-syms">
        {cool ? <>
          <span><svg width="26" height="20" viewBox="0 0 26 20"><path d="M5 7L21 7L25 19L1 19Z" fill="#fff" stroke={INK} strokeWidth="1.4" /><ellipse cx="13" cy="4" rx="7" ry="2.4" fill="#fff" stroke={INK} strokeWidth="1.2" /></svg>冷却塔（开式，蒸发散热）</span>
          <span><svg width="26" height="20" viewBox="0 0 26 20"><circle cx="13" cy="10" r="8" fill="#fff" stroke={INK} strokeWidth="1.4" /><path d="M9 6L9 14L18 10Z" fill={INK} /></svg>水泵（三角指流向）</span>
          <span><svg width="26" height="20" viewBox="0 0 26 20"><rect x="2" y="2" width="22" height="16" rx="2" fill="#fff" stroke={INK} strokeWidth="1.4" /><path d="M7 4V16M11 4V16M15 4V16M19 4V16" stroke={INK} strokeWidth="1" /></svg>板式换热器（两侧的水不混）</span>
          <span><svg width="26" height="20" viewBox="0 0 26 20"><path d="M5 5L21 15L21 5L5 15Z" fill="#fff" stroke={INK} strokeWidth="1.4" /></svg>关断阀</span>
          <span><svg width="26" height="20" viewBox="0 0 26 20"><circle cx="13" cy="10" r="8" fill="#fff" stroke={INK} strokeWidth="1.2" /><path d="M5 10L21 10" stroke={INK} strokeWidth="0.8" /><text x="13" y="8.5" textAnchor="middle" fontSize="6" fill={INK}>TT</text></svg>仪表：TT 温度 · FT 流量 · TI 结温</span>
          <span><svg width="26" height="20" viewBox="0 0 26 20"><rect x="2" y="2" width="22" height="16" rx="4" fill="#fff" stroke={INK} strokeWidth="1.4" /><circle cx="13" cy="11" r="4" fill="none" stroke={INK} /><path d="M11 9L15 9L13 13Z" fill={INK} /></svg>TMU（CDU）：板换 + 二次泵</span>
          <span><svg width="26" height="20" viewBox="0 0 26 20"><rect x="2" y="3" width="22" height="14" rx="3" fill="#fff" stroke="#7b858f" strokeDasharray="4 2.5" /></svg>虚线框：图上没有展开的部分</span>
        </> : <>
          <span><svg width="26" height="20" viewBox="0 0 26 20"><path d="M7 1L13 8L19 1M13 8V19" fill="none" stroke={INK} strokeWidth="1.5" /></svg>电网进线（110kV）</span>
          <span><svg width="26" height="20" viewBox="0 0 26 20"><circle cx="13" cy="7" r="5.5" fill="#fff" stroke={INK} strokeWidth="1.4" /><circle cx="13" cy="13" r="5.5" fill="none" stroke={INK} strokeWidth="1.4" /></svg>变压器（双圈）</span>
          <span><svg width="26" height="20" viewBox="0 0 26 20"><circle cx="13" cy="10" r="8" fill="#fff" stroke={INK} strokeWidth="1.4" /><text x="13" y="13.5" textAnchor="middle" fontSize="10" fontWeight="700" fill={INK}>G</text></svg>柴油发电机组</span>
          <span><svg width="26" height="20" viewBox="0 0 26 20"><rect x="2" y="5" width="9" height="9" fill="#d99a00" /><rect x="15" y="5" width="9" height="9" fill="#fff" stroke="#7b858f" strokeWidth="1.3" /></svg>断路器：实心 = 合，空心 = 分</span>
          <span><svg width="26" height="20" viewBox="0 0 26 20"><rect x="7" y="4" width="12" height="12" fill="#fff" stroke="#7b858f" strokeWidth="1.3" strokeDasharray="3 2" /><path d="M1 10H7M19 10H25" stroke="#7b858f" strokeDasharray="3 2" /></svg>母联（平时分开，A、B 两段之间）</span>
          <span><svg width="26" height="20" viewBox="0 0 26 20"><rect x="6" y="3" width="14" height="14" fill="#fff" stroke={INK} strokeWidth="1.3" /><path d="M8 5L18 15M18 5L8 15" stroke={INK} strokeWidth="1.1" /></svg>中压进线开关（市电 / 柴发二选一）</span>
          <span><svg width="26" height="20" viewBox="0 0 26 20"><rect x="2" y="3" width="22" height="14" rx="3" fill="#fff" stroke={INK} strokeWidth="1.4" /><path d="M13 3V17M4 15L11 5M15 15L22 5" stroke={INK} strokeWidth="0.9" /><text x="6" y="9" fontSize="6" fill={INK}>~</text><text x="18" y="16" fontSize="6" fill={INK}>~</text></svg>UPS（整流 + 逆变，双变换）</span>
          <span><svg width="26" height="20" viewBox="0 0 26 20"><rect x="2" y="3" width="22" height="14" rx="3" fill="#fff" stroke={INK} strokeWidth="1.4" /><path d="M8 5V15M18 5V15" stroke={INK} strokeWidth="1.5" /><path d="M12 7.5V12.5M22 7.5V12.5" stroke={INK} strokeWidth="2.6" /></svg>电池柜</span>
          <span><svg width="26" height="20" viewBox="0 0 26 20"><rect x="2" y="3" width="22" height="14" rx="5" fill="#fff" stroke="#5b6570" strokeDasharray="4 2.5" /></svg>虚线框：图上没有展开的负载</span>
        </>}
      </div>
      <p className="hint">{cool ? '符号参照暖通系统流程图（P&ID）的常用画法，做了简化。' : '符号参照电气单线图的常用画法（GB/T 4728、IEC 60617），做了简化：没有画隔离开关、接地开关、互感器和保护。'}</p>

      <h4>从源头到{cool ? '冷板' : '节点'}，一共这几段</h4>
      <ol className="pl-chain">{CHAIN[sys].map((s) => <li key={s}>{s}</li>)}</ol>
      <p className="hint">这是示意性的系统图，用来说明连接关系和故障时哪一段受影响，不是施工图：管径、阀门数量、开关柜回路数没有按工程设计展开，设备在图上的位置是示意。结构按华为公开的 3D 数据中心概要设计图（强电、暖通动力两册）。
        {CAMPUS.layout === 'wuhu' ? '图纸上没有超节点，这里按一个供电单元带一个超节点处理（假设）。' : '图纸上没有 POD 和超节点：这里按一个供电单元带一个超节点处理；图纸上按象限共用的冷却塔和水力模块，摊到每个 POD 画成 4 台塔、3 组泵（假设）。'}
        {cool ? `几用几备（冷却塔留 1 台、泵组 2 用 1 备、TMU 和风墙 3 用 1 备）、每台带多少热量、蓄水池能撑多久都是假设；风墙的冷冻水在图纸上来自单独的风冷水力模块，仿真里没有单独建模。流量和温度来自仿真的简化模型（一次侧按整个${ZP}一个水温、二次侧按每个超节点一个流量），不是 CFD 或水力计算，也没有实测。`
          : `哪几个供电单元接哪一对中压母线是按序号排的（假设）；柴发每组 ${CAMPUS.simGens.perSet} 台 ${CAMPUS.simGens.perSet - 1} 用 1 备（图纸：7 ~ 9 用 1 备）；电池和冷源 UPS 的备电时间（各 10 分钟）是假设；冷源专用的中压母线没有建模。负载和电池电量来自仿真的简化模型，没有做潮流和短路计算，也没有实测。存储柜和管理柜的配电在 3D 和这张图里都没有画。`}</p>
    </aside>

    <main className="wb-main">
      <div className="wb-cards">
        {cool ? <>
          <div><b>一次侧供水温度<Cite level="assumed" text="设定 25 ℃ 是事件仿真的取值（假设），图纸上没有。读数来自仿真的简化模型（整个分区一个水温），不是实测。" /></b><em style={{ color: P.tfws > 25.8 ? '#d98613' : undefined }}>{P.tfws.toFixed(1)} °C</em><span>设定 25 °C · 没有蓄冷罐，冷源全停后只靠管路里的水</span></div>
          <div><b>散热能力 / 热负荷<Cite level="assumed" text="冷却塔和水力模块的台数按华为公开图纸（暖通动力册）；单台冷却塔、单组泵带多少热量图纸上没有，是本项目按“留一台备用仍够用”反推的假设。热负荷 = 仿真里这个分区的 IT 功率。" /></b><em>{(P.capacity / 1000).toFixed(1)} / {(P.heat / 1000).toFixed(1)} MW</em><span>单台冷却塔 {(CAMPUS.pod.chillerKw / 1000).toFixed(1)} MW · 单组泵 {(CAMPUS.pod.pumpSetKw / 1000).toFixed(1)} MW（都是假设）</span></div>
          <div><b>在运行的泵组 / 冷却塔<Cite level="drawing" text="台数按华为公开图纸：每栋楼屋面 52 台冷却塔、1F 12 个水力模块撬块，按象限共用。几用几备图纸上没有，是假设。" /></b><em>{P.nCH} / {P.nCT}</em><span>泵组 {HM_SETS} 组 2 用 1 备 · 冷却塔 {nCT} 台 {nCT - 1} 用 1 备（假设）· 冗余 {P.coolRed}</span></div>
          <div><b>最热的超节点<Cite level="assumed" text="结温来自仿真的简化热模型；85 ℃ 降频、105 ℃ 保护下电是本项目的假设阈值，没有实测。" /></b><em style={{ color: Math.max(...P.sns.map((s: any) => s.temp)) > 85 ? '#c0392b' : undefined }}>{Math.max(...P.sns.map((s: any) => s.temp)).toFixed(0)} °C</em><span>85 °C 降频 · 105 °C 保护下电 · 冷源 UPS：{coolUps}</span></div>
        </> : <>
          <div><b>中压电源</b><em style={{ color: mvLive ? undefined : '#c0392b' }}>{({ utility: '市电', gen: '柴发', bess: '园区储能', none: '无' } as any)[mvSrc] ?? mvSrc}</em><span>{mvLive ? '母线带电' : '母线失电'} · 带这个{ZP}的柴发 G{gi}：{gen ? MODE[gen.mode] ?? gen.mode : '—'}</span></div>
          <div><b>{ZR}功率</b><em>{mw(P.power)}</em><span>{nSN} 个超节点：双路 {feedsCount[0]} · 单路 {feedsCount[1]} · 失电 {feedsCount[2]}{P.capFreq < 0.999 ? ` · 功率封顶 ${pct(P.capFreq)}` : ''}</span></div>
          <div><b>单侧 UPS 容量<Cite level="drawing" text="华为公开图纸（强电册）：每个供电单元 A、B 两侧各 5 台 600kVA UPS 并联、2 台 3150kVA 变压器。kVA 按 kW 算、5 台全用是假设。" /></b><em>{mw(UPS_KW)}</em><span>{CAMPUS.pod.upsPerSide} × 600kVA（kVA 按 kW 算，假设）· 超节点峰值约 {mw((CAMPUS.cabsPerSn * CAMPUS.cabPeakKw + CAMPUS.icabsPerSn * CAMPUS.icabKw))}，单侧带得动</span></div>
          <div><b>冷源 UPS<Cite level="assumed" text="图纸上冷却塔、水泵、TMU 接在 UPS 输出上；冷源 UPS 的容量、位置和电池时间（10 分钟）图纸上没有，是假设，和事件仿真一致。" /></b><em style={{ color: (mvLive && !cups?.fault) ? undefined : coolSoc > 0 && !cups?.fault ? '#d98613' : '#c0392b' }}>{coolUps}</em><span>冷却塔、水泵、TMU 由它供电；电池约 10 分钟（假设）</span></div>
          {(() => { const up: any[] = fsn.upss ?? []; return <div><b>超节点 {fid} 供电单元（放大的这个）</b>
            <em className="sm" style={{ color: up.every((u) => u.mode === 'online') ? undefined : up.some((u) => u.feedOK) ? '#d98613' : '#c0392b' }}>{up.map((u) => `${u.side} ${MODE[u.mode] ?? u.mode}`).join(' · ')}</em>
            <span>{up.map((u) => `${u.side} ${mw(u.load)}（${pct(u.load / UPS_KW)}）· 电池 ${pct(u.soc)}`).join('；')}</span></div>; })()}
        </>}
      </div>
      <div className="pl-bar"><span className="hint">{cool ? `上半张：屋面冷却塔 → 1F 水力模块（冷却泵、板换、冷冻泵）→ 分 / 集水器 → 每个超节点的 TMU 组（方块）。下半张：选中超节点的 4 台 TMU → 2F 两排机柜。没有冷机和蓄冷罐。` : `上半张：市电和柴发 → 这个${ZP}的中压组 → 每个超节点的供电单元（方块）。下半张：选中超节点的变压器、UPS、电池柜、母线槽 → 两排机柜。`}</span><span className="grow" /><button onClick={() => svgRef.current && exportSvg(svgRef.current, `aidc-${cool ? 'cooling-pid' : 'power-sld'}-${CAMPUS.layout}-${pod}-${focus}.svg`)}>导出 SVG</button></div>
      <Diagram title={(cool?'制冷系统':'供电单线')+' · 超节点 '+fid}>
      <svg ref={svgRef} viewBox={`0 0 ${d.W} ${d.H}`} className="wb-chart pl-svg" role="img" aria-label={cool ? '冷却系统流程图' : '供电单线图'} onClick={() => pick(null)}>
        {/* 放大图的外框，和它对着总图里哪个方块 */}
        <path d={`M${fb.x} ${fb.y + fb.h}L${zm.x} ${zm.y}L${zm.x + zm.w} ${zm.y}L${fb.x + fb.w} ${fb.y + fb.h}Z`} fill="#eef4fb" />
        <rect x={zm.x} y={zm.y} width={zm.w} height={zm.h} rx={8} fill="#f8fafc" stroke="#9fc0e6" strokeDasharray="6 4" />
        {cool ? <>
          <text x={20} y={30} className="pl-z">屋面</text><text x={20} y={246} className="pl-z">1F 水力模块间</text>
          <path d={`M10 175L${d.W - 10} 175`} className="pl-zl" />
          <text x={52} y={487} textAnchor="end" className="pl-s">集水器</text><text x={52} y={527} textAnchor="end" className="pl-s">分水器</text>
          <text x={1408} y={582} className="pl-s">← 1F TMU 平台：</text><text x={1408} y={595} className="pl-s">每个超节点一组</text>
          <text x={zm.x + zm.w - 10} y={zm.y + 16} textAnchor="end" className="pl-t">超节点 {fid} 的 TMU 组（放大）</text>
          <text x={zm.x + zm.w - 10} y={zm.y + 30} textAnchor="end" className="pl-s">1F TMU 平台 → 2F 两排机柜</text>
          <path d={`M${zm.x + 8} 824L${zm.x + zm.w - 8} 824`} className="pl-zl" /><text x={zm.x + 10} y={840} className="pl-z">2F IT 机房</text>
          <text x={752} y={272} className="pl-s">风墙（2F 风墙间，带约 10% 的风冷热量）</text>
        </> : <>
          <text x={20} y={30} className="pl-z">园区</text>
          <text x={496} y={62} className="pl-s">110kV 母线</text><text x={760} y={154} className="pl-s">10kV 市电进线段</text><text x={760} y={182} className="pl-s">柴发并机母线 G{gi}</text>
          <text x={94} y={270} textAnchor="end" className="pl-s">A 段</text><text x={94} y={372} textAnchor="end" className="pl-s">B 段</text><text x={94} y={318} textAnchor="end" className="pl-z">3F</text>
          {groups.map(({ g, ks }) => { const b = d.byId[`mvbB${g}`]; return <text key={g} x={b.x + b.w / 2} y={248} textAnchor="middle" className="pl-t">中压组 {g} · 带超节点 {pod}-{ks[0]} ~ {pod}-{ks[ks.length - 1]}</text>; })}
          <text x={zm.x + 10} y={zm.y + 34} className="pl-t">超节点 {fid} 的供电单元（放大）</text>
          <text x={zm.x + 10} y={zm.y + 48} className="pl-s">3F 电力室，电池柜在屋面电池间</text>
          <path d={`M${zm.x + 8} 662L${zm.x + zm.w - 8} 662`} className="pl-zl" /><text x={zm.x + 10} y={678} className="pl-z">2F IT 机房</text>
        </>}
        {d.nodes.filter((n) => LINES.includes(n.sym)).map((n) => <Node key={n.id} n={n} st={status(n)} seg={st[n.k!]} sel={selNode?.id === n.id} dim={!!tr && !tr.nodes.has(n.id)} onPick={() => pick(n.id)} />)}
        {d.edges.map((e, i) => <Edge key={i} e={e} s={st[e.k]} dim={!!tr && !tr.edges.has(i)} hot={!!tr && tr.edges.has(i)} thin={d.byId[e.a].sym === 'cab' || d.byId[e.b].sym === 'cab'} />)}
        {d.nodes.filter((n) => !LINES.includes(n.sym)).map((n) => {
          const c = comp(n), blk = n.sym === 'snb', f = blk || n.sym === 'cab' ? feedOf(blk ? n.sn! : focus) : null;
          return <Node key={n.id} n={n} st={status(n)} seg={n.k ? st[n.k] : undefined} sub={sub(n)} sel={selNode?.id === n.id || (blk && n.sn === focus)} dim={!!tr && !tr.nodes.has(n.id)} onPick={() => (blk ? zoomTo(n.sn!) : pick(n.id))}
            fill={n.sym === 'cab' && cool ? (c?.type === 'rack' ? (c.powered && !c.off ? heat(c.temp) : '#aab2ba') : '#dfe4e8') : blk && cool ? heat(P.sns[n.sn! - 1]?.temp ?? 45) : undefined}
            split={!cool && f ? [f.A && c?.powered !== false, f.B && c?.powered !== false] as [boolean, boolean] : undefined} />;
        })}
        <CabinetInset sys={sys} x={cool ? 1072 : 1296} y={cool ? 190 : 430} rack={selRack} sim={sim} />
        <g transform={`translate(16 ${cool ? 640 : 424})`} className="pl-inset">
          <rect width={400} height={30 + insetLines.length * 15} rx={8} fill="#fafbfc" stroke="#d5dae0" />
          <text x={12} y={18} className="pl-t">这一刻的状态</text>
          {insetLines.map((t, i) => <text key={i} x={12} y={36 + i * 15} className="pl-s" style={{ whiteSpace: 'pre' }}>{t}</text>)}
        </g>
      </svg></Diagram>
    </main>
  </div>;
}
