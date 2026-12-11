// 推理容错页的图：引擎时间线、专家放置矩阵、业务指标曲线。都是纯展示，数据来自 src/sim/serve/serve.ts 的仿真结果。
import { useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { STATE_NAME, segAt, type EState, type Placement, type ServeResult } from '../../sim/serve/serve.ts';
import { replicaCount } from '../../sim/serve/eplb.ts';

/** 状态色只用来表示状态：绿 健康，黄橙 有问题但还在，蓝 恢复中，浅蓝 计划内排空，红 死了，灰 不在了。 */
export const STATE_COLOR: Record<EState, string> = { healthy: '#3d9a6c', hung: '#3d9a6c', diagnosing: '#e0b040', unhealthy: '#d9822b', recovering: '#2a72a0', dead: '#a21e38', removed: '#c5ccd3', restarting: '#8c9ba6', draining: '#8fb9d4' };
/** 一次事件的叫法：故障按先后编号，计划内的重启单独叫。 */
export const incName = (r: ServeResult, k: number) => (r.incidents[k].kind === 'planned' ? '计划内重启' : `故障 ${r.incidents.slice(0, k + 1).filter((x) => x.kind !== 'planned').length}`);
export const BLUE = '#2a72a0', RED = '#a21e38', GRAY = '#8c9ba6';
export const sec = (t: number, d = 1) => `${t.toFixed(d)} s`;

export type Win = [number, number];
const W = 1120;
/** 鼠标位置 → 仿真时刻。 */
function timeOf(e: MouseEvent<SVGSVGElement>, L: number, R: number, [a, b]: Win): number {
  const box = e.currentTarget.getBoundingClientRect(), x = ((e.clientX - box.left) / box.width) * W;
  return Math.max(a, Math.min(b, a + ((x - L) / (W - L - R)) * (b - a)));
}
function ticksOf([a, b]: Win): number[] {
  const span = b - a, step = [1, 2, 5, 10, 20, 30, 60, 120, 300].find((s) => span / s <= 12) ?? 600, out: number[] = [];
  for (let t = Math.ceil(a / step) * step; t <= b + 1e-9; t += step) out.push(t);
  return out;
}

interface Shared { r: ServeResult; win: Win; t: number; hover: number | null; onHover: (t: number | null) => void; onSeek: (t: number) => void }

/** 时间线：编排器、网关、每个 DP rank 各一行。点一下或拖动跳到那个时刻。 */
export function Timeline({ r, win, t, hover, onHover, onSeek }: Shared) {
  const L = 96, R = 14, rowH = 24, gap = 6, top = 22, n = r.segs.length, H = top + (n + 2) * (rowH + gap) + 26;
  const [a, b] = win, X = (x: number) => L + ((Math.max(a, Math.min(b, x)) - a) / (b - a)) * (W - L - R), y = (i: number) => top + i * (rowH + gap);
  const drag = useRef(false), maxRej = Math.max(1, ...r.series.rejects), tp = r.cfg.tp;
  const move = (e: MouseEvent<SVGSVGElement>) => { const x = timeOf(e, L, R, win); onHover(x); if (drag.current) onSeek(x); };
  const tip = hover ?? t;
  return <div className="sv-tl">
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="各引擎随时间的状态" onMouseMove={move} onMouseLeave={() => { onHover(null); drag.current = false; }} onMouseDown={(e) => { drag.current = true; onSeek(timeOf(e, L, R, win)); }} onMouseUp={() => { drag.current = false; }}>
      <defs>
        <pattern id="sv-hung" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="7" height="7" fill="#3d9a6c" /><rect width="3" height="7" fill="#e0b040" /></pattern>
        <pattern id="sv-gone" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#eef0f2" /><rect width="1.5" height="6" fill="#c5ccd3" /></pattern>
      </defs>
      {ticksOf(win).map((x) => <g key={x}><line x1={X(x)} x2={X(x)} y1={top - 4} y2={H - 22} stroke="#e6e9ec" /><text x={X(x)} y={H - 8} textAnchor="middle" className="ax">{x} s</text></g>)}
      {r.incidents.map((i, k) => i.t0 >= a && i.t0 <= b && <g key={k}><path d={`M${X(i.t0) - 5} 4h10l-5 9z`} fill={i.kind === 'planned' ? BLUE : RED} /><text x={X(i.t0) + 8} y={13} className="ax ink">{incName(r, k)}{i.kind === 'planned' ? '' : ` · rank ${i.ranks.length > 1 ? `${i.ranks[0]}…${i.ranks[i.ranks.length - 1]}` : i.rank}`}</text></g>)}
      {/* 编排器：发指令是实心菱形，查状态是小竖线 */}
      <text x={L - 8} y={y(0) + 16} textAnchor="end" className="lb">编排器</text>
      <line x1={L} x2={W - R} y1={y(0) + rowH / 2} y2={y(0) + rowH / 2} stroke="#d5dade" />
      {r.orch.filter((o) => o.t >= a && o.t <= b).map((o, i) => { const x = X(o.t), c = y(0) + rowH / 2; return o.method === 'GET'
        ? <line key={i} x1={x} x2={x} y1={c - 6} y2={c + 6} stroke={GRAY} strokeWidth={2}><title>{`${sec(o.t)}  GET ${o.path}\n${o.note}`}</title></line>
        : <path key={i} d={`M${x} ${c - 8}l7 8l-7 8l-7 -8z`} fill={o.method !== 'POST' ? '#171b20' : (o.body as { instruction?: string })?.instruction === 'pause' ? '#fff' : BLUE} stroke={o.method === 'POST' && (o.body as { instruction?: string })?.instruction === 'pause' ? BLUE : '#fff'} strokeWidth={1.5}><title>{`${sec(o.t)}  ${o.method === 'POST' ? `POST ${o.path}  ${JSON.stringify(o.body)}` : o.path}\n${o.note}`}</title></path>; })}
      {/* 网关：每秒被拒的次数 */}
      <text x={L - 8} y={y(1) + 16} textAnchor="end" className="lb">网关拒绝</text>
      <rect x={L} y={y(1)} width={W - L - R} height={rowH} rx={4} fill="#f3f5f7" />
      {r.series.rejects.map((v, s) => v > 0 && s + 1 > a && s < b && <rect key={s} x={X(s)} y={y(1) + rowH - 2 - (rowH - 4) * Math.sqrt(v / maxRej)} width={Math.max(1, X(s + 1) - X(s) - 0.5)} height={(rowH - 4) * Math.sqrt(v / maxRej)} fill={RED} opacity={0.75}><title>{`第 ${s} 秒：${v} 次请求被拒`}</title></rect>)}
      {r.segs.map((segs, k) => <g key={k}>
        <text x={L - 8} y={y(k + 2) + 11} textAnchor="end" className="lb">DP rank {k}</text>
        <text x={L - 8} y={y(k + 2) + 22} textAnchor="end" className="ax">{tp > 1 ? `卡 ${k * tp}–${k * tp + tp - 1}` : `卡 ${k}`}</text>
        {segs.filter((s) => s.t1 > a && s.t0 < b).map((s, i) => { const x0 = X(s.t0), x1 = X(s.t1), w = Math.max(1.5, x1 - x0 - 1.5), txt = s.state === 'recovering' ? s.label.replace(/（.*$/, '') : s.state === 'healthy' ? '' : STATE_NAME[s.state];
          return <g key={i}><rect x={x0} y={y(k + 2)} width={w} height={rowH} rx={Math.min(4, w / 2)} fill={s.state === 'hung' ? 'url(#sv-hung)' : s.state === 'removed' ? 'url(#sv-gone)' : STATE_COLOR[s.state]} opacity={s.state === 'healthy' ? 0.85 : 1}><title>{`rank ${k}  ${sec(s.t0)} – ${sec(s.t1)}（${sec(s.t1 - s.t0)}）\n${STATE_NAME[s.state]}${s.label ? `：${s.label}` : ''}`}</title></rect>
            {txt && w > txt.length * 11 + 10 && <text x={x0 + 6} y={y(k + 2) + 16} className={`in${s.state === 'removed' || s.state === 'diagnosing' || s.state === 'draining' ? ' dk' : ''}`}>{txt}</text>}</g>; })}
      </g>)}
      {hover != null && <line x1={X(hover)} x2={X(hover)} y1={top - 4} y2={H - 22} stroke="#69727c" strokeDasharray="3 3" />}
      {t >= a && t <= b && <g><line x1={X(t)} x2={X(t)} y1={top - 8} y2={H - 22} stroke="#171b20" strokeWidth={1.5} /><circle cx={X(t)} cy={top - 8} r={4} fill="#171b20" /></g>}
    </svg>
    <div className="sv-read"><b>{sec(tip)}</b>{r.segs.map((s, k) => { const g = segAt(s, tip); return <span key={k}><i style={{ background: g.state === 'hung' ? 'repeating-linear-gradient(45deg,#3d9a6c 0 3px,#e0b040 3px 6px)' : STATE_COLOR[g.state] }} />rank {k} {STATE_NAME[g.state]}{g.state === 'recovering' ? `：${g.label}` : ''}</span>; })}</div>
  </div>;
}

/** 图例：状态色。 */
export function StateLegend() {
  const L: EState[] = ['healthy', 'hung', 'diagnosing', 'unhealthy', 'recovering', 'dead', 'removed', 'restarting', 'draining'];
  return <div className="sv-legend">{L.map((s) => <span key={s}><i style={{ background: s === 'hung' ? 'repeating-linear-gradient(45deg,#3d9a6c 0 3px,#e0b040 3px 6px)' : s === 'removed' ? 'repeating-linear-gradient(45deg,#eef0f2 0 3px,#c5ccd3 3px 4.5px)' : STATE_COLOR[s] }} />{STATE_NAME[s]}</span>)}
    <span><svg width="14" height="14" viewBox="0 0 14 14"><path d="M7 1l6 6l-6 6l-6 -6z" fill={BLUE} /></svg>恢复指令</span><span><svg width="14" height="14" viewBox="0 0 14 14"><path d="M7 1.8l5.2 5.2l-5.2 5.2l-5.2 -5.2z" fill="#fff" stroke={BLUE} strokeWidth="1.5" /></svg>pause</span><span><svg width="14" height="14" viewBox="0 0 14 14"><path d="M7 1l6 6l-6 6l-6 -6z" fill="#171b20" /></svg>平台动作（重启、结束进程、摘流）</span><span><svg width="6" height="14"><line x1="3" x2="3" y1="1" y2="13" stroke={GRAY} strokeWidth="2" /></svg>查状态</span></div>;
}

/**
 * 专家放置矩阵：一行一张卡（一个 EP rank），一格一个物理槽位，格里是逻辑专家号。
 * 深蓝是这次缩容改写、需要从磁盘重载的槽位；浅蓝是有多个副本的专家；斜纹是死 rank 的槽位。
 */
export function Matrix({ p, layer, nLogical, tp, cards, onCard }: { p: Placement; layer: number; nLogical: number; tp: number; /** 各 DP rank 占的卡。 */ cards: number[][]; onCard?: (card: number) => void }) {
  const row = p.layers[Math.min(layer, p.layers.length - 1)], nEp = row.length / p.nLocal, changed = useMemo(() => new Set(p.changed[Math.min(layer, p.changed.length - 1)] ?? []), [p, layer]);
  const cnt = useMemo(() => replicaCount(row, nLogical), [row, nLogical]), [hot, setHot] = useState<number | null>(null);
  const L = 118, RB = 216, cw = Math.min(22, (W - L - RB) / p.nLocal), ch = nEp > 16 ? 13 : 20, H = 18 + nEp * (ch + 3) + 6, qMax = Math.max(...p.q, 1e-9), alive = p.q.filter((x) => x > 0).length || 1, big = cw >= 17 && ch >= 16;
  const dead = new Set(p.deadDp);
  return <svg viewBox={`0 0 ${W} ${H}`} className="sv-mx" role="img" aria-label={`专家放置，第 ${layer} 层`} onMouseLeave={() => setHot(null)}>
    <defs><pattern id="sv-dead" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" fill="#f1f3f5" /><rect width="1.3" height="5" fill="#c5ccd3" /></pattern></defs>
    <text x={L} y={11} className="ax">槽位 0 … {p.nLocal - 1}</text><text x={L + p.nLocal * cw + 14} y={11} className="ax">专家负载（相对均分）</text><text x={W - 4} y={11} textAnchor="end" className="ax">重载</text>
    {Array.from({ length: nEp }, (_, e) => { const y = 18 + e * (ch + 3), dp = p.ranks[Math.floor(e / tp)], isDead = dead.has(dp), q = p.q[e] ?? 0, rel = q * alive, card = cards[dp]?.[e % tp] ?? e;
      return <g key={e}>
        <text x={L - 8} y={y + ch * 0.72} textAnchor="end" className={`lb${onCard ? ' pick' : ''}`} onClick={() => onCard?.(card)}>{nEp > 16 ? `卡 ${card}` : `卡 ${card} · DP ${dp}${tp > 1 ? `.${e % tp}` : ''}`}</text>
        {Array.from({ length: p.nLocal }, (_, s) => { const slot = e * p.nLocal + s, l = row[slot], isNew = changed.has(slot);
          return <g key={s} onMouseEnter={() => setHot(l >= 0 ? l : null)}>
            <rect x={L + s * cw} y={y} width={cw - 1.5} height={ch} rx={2} fill={l < 0 ? 'url(#sv-dead)' : isNew ? BLUE : cnt[l] > 1 ? '#c5d9e8' : '#e4e9ed'} stroke={hot != null && l === hot ? '#171b20' : 'none'} strokeWidth={1.5}>
              <title>{l < 0 ? `卡 ${card} 槽位 ${s}：这张卡已摘除` : `卡 ${card} 槽位 ${s}：逻辑专家 ${l}，共 ${cnt[l]} 个副本${isNew ? '；这次缩容改写，权重从磁盘重载' : ''}`}</title></rect>
            {big && l >= 0 && <text x={L + s * cw + (cw - 1.5) / 2} y={y + ch * 0.7} textAnchor="middle" className={`cell${isNew ? ' on' : ''}`}>{l}</text>}
          </g>; })}
        {!isDead && p.q.length > 0 && <g><rect x={L + p.nLocal * cw + 14} y={y + ch / 2 - 4} width={Math.max(2, 80 * (q / qMax))} height={8} rx={4} fill={rel > 1.05 ? '#d9822b' : GRAY} /><text x={L + p.nLocal * cw + 100} y={y + ch * 0.72} className="ax ink">{rel.toFixed(2)}×</text></g>}
        {isDead && <text x={L + p.nLocal * cw + 14} y={y + ch * 0.72} className="ax">已摘除</text>}
        <text x={W - 4} y={y + ch * 0.72} textAnchor="end" className="ax ink">{p.reloadGB[e] > 0 ? `${p.reloadGB[e].toFixed(2)} GB` : ''}</text>
      </g>; })}
  </svg>;
}

export interface Line { name: string; color: string; data: number[]; dash?: boolean }
/** 一张曲线图：每秒一个点，横轴和时间线对齐。右上角读数跟着光标走。 */
export function Chart({ title, unit, lines, r, win, t, hover, onHover, onSeek, fmt = (v) => v.toFixed(0), ref0, children }: Shared & { title: string; unit: string; lines: Line[]; fmt?: (v: number) => string; ref0?: { v: number; name: string }; children?: (X: (t: number) => number, Y: (v: number) => number) => ReactNode }) {
  const L = 54, R = 14, H = 168, T = 26, B = 22, [a, b] = win, s0 = Math.max(0, Math.floor(a)), s1 = Math.min(r.series.tps.length - 1, Math.ceil(b));
  let top = (ref0?.v ?? 0) * 1.25; for (const l of lines) for (let s = s0; s <= s1; s++) top = Math.max(top, l.data[s] ?? 0);
  const mag = 10 ** Math.floor(Math.log10(top || 1)), yMax = top <= 0 ? 1 : Math.ceil(top / mag / (top / mag < 2 ? 0.2 : top / mag < 5 ? 0.5 : 1)) * mag * (top / mag < 2 ? 0.2 : top / mag < 5 ? 0.5 : 1);
  const X = (x: number) => L + ((x - a) / (b - a)) * (W - L - R), Y = (v: number) => H - B - (Math.min(v, yMax) / yMax) * (H - T - B);
  const at = Math.max(0, Math.min(r.series.tps.length - 1, Math.floor(hover ?? t)));
  return <div className="sv-chart"><svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title} onMouseMove={(e) => onHover(timeOf(e, L, R, win))} onMouseLeave={() => onHover(null)} onClick={(e) => onSeek(timeOf(e, L, R, win))}>
    <text x={L} y={14} className="tt">{title}</text><text x={L + title.length * 13 + 8} y={14} className="ax">{unit}</text>
    <text x={W - R} y={14} textAnchor="end" className="ax ink">{sec(hover ?? t)}{lines.map((l) => <tspan key={l.name}>　<tspan fill={l.color}>●</tspan> {l.name} {fmt(l.data[at] ?? 0)}</tspan>)}</text>
    {r.incidents.map((i, k) => { const x0 = Math.max(a, i.t0), x1 = Math.min(b, i.recovered ?? r.cfg.duration); return x1 > x0 && <rect key={k} x={X(x0)} y={T} width={X(x1) - X(x0)} height={H - T - B} fill={i.kind === 'planned' ? 'rgba(42,114,160,0.08)' : 'rgba(162,30,56,0.07)'}><title>{`${incName(r, k)}：${sec(i.t0)} ${i.kind === 'planned' ? '开始摘流' : '发生'}，${i.recovered != null ? `${sec(i.recovered)} 恢复接业务` : '到结束还没恢复'}`}</title></rect>; })}
    {[0, 0.5, 1].map((f) => <g key={f}><line x1={L} x2={W - R} y1={Y(yMax * f)} y2={Y(yMax * f)} stroke={f ? '#e6e9ec' : '#c3cad1'} /><text x={L - 6} y={Y(yMax * f) + 4} textAnchor="end" className="ax">{fmt(yMax * f)}</text></g>)}
    {ticksOf(win).map((x) => <text key={x} x={X(x)} y={H - 6} textAnchor="middle" className="ax">{x}</text>)}
    {ref0 && <g><line x1={L} x2={W - R} y1={Y(ref0.v)} y2={Y(ref0.v)} stroke="#171b20" strokeDasharray="6 4" /><text x={L + 8} y={Y(ref0.v) - 5} className="ax ink">{ref0.name}</text></g>}
    {children?.(X, Y)}
    {lines.map((l) => <path key={l.name} d={Array.from({ length: s1 - s0 + 1 }, (_, i) => `${i ? 'L' : 'M'}${X(Math.max(a, Math.min(b, s0 + i + 0.5))).toFixed(1)} ${Y(l.data[s0 + i] ?? 0).toFixed(1)}`).join('')} fill="none" stroke={l.color} strokeWidth={2} strokeLinejoin="round" strokeDasharray={l.dash ? '5 4' : undefined} />)}
    {hover != null && <line x1={X(hover)} x2={X(hover)} y1={T} y2={H - B} stroke="#69727c" strokeDasharray="3 3" />}
    {t >= a && t <= b && <line x1={X(t)} x2={X(t)} y1={T} y2={H - B} stroke="#171b20" strokeWidth={1.5} />}
    {lines.map((l) => <circle key={l.name} cx={X(Math.max(a, Math.min(b, at + 0.5)))} cy={Y(l.data[at] ?? 0)} r={4} fill={l.color} stroke="#fff" strokeWidth={2} />)}
  </svg></div>;
}

/** 首 token 时延：一个点一个请求，横轴是它到达的时刻，纵轴对数。失败的请求画在最上面一排。 */
export function TtftChart({ r, win, t, hover, onHover, onSeek }: Shared) {
  const L = 54, R = 14, H = 214, T = 26, B = 22, [a, b] = win, lo = Math.log10(0.05), hi = Math.log10(120);
  const X = (x: number) => L + ((x - a) / (b - a)) * (W - L - R), Y = (v: number) => H - B - ((Math.log10(Math.max(0.05, Math.min(120, v))) - lo) / (hi - lo)) * (H - T - B - 26);
  const pts = useMemo(() => {
    const q = r.reqs, n = q.arrival.length, idx: number[] = [];
    for (let i = 0; i < n; i++) if (q.arrival[i] >= a && q.arrival[i] <= b) idx.push(i);
    const step = Math.max(1, Math.ceil(idx.length / 2600));
    return idx.filter((i, k) => k % step === 0 || q.state[i] >= 2);
  }, [r, a, b]);
  const q = r.reqs, slo = r.cfg.sloTtft;
  return <div className="sv-chart"><svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="每个请求的首 token 时延" onMouseMove={(e) => onHover(timeOf(e, L, R, win))} onMouseLeave={() => onHover(null)} onClick={(e) => onSeek(timeOf(e, L, R, win))}>
    <text x={L} y={14} className="tt">首 token 时延</text><text x={L + 96} y={14} className="ax">每个点一个请求，横轴是到达时刻；对数刻度</text>
    <g transform={`translate(${W - R - 330} 6)`}><circle cx={5} cy={5} r={3} fill={BLUE} /><text x={13} y={9} className="ax ink">完成</text><circle cx={55} cy={5} r={3} fill="#d9822b" /><text x={63} y={9} className="ax ink">还没结束</text>
      <path d="M130 1l8 8m0 -8l-8 8" stroke={RED} strokeWidth={2} /><text x={143} y={9} className="ax ink">输出到一半断了</text><path d="M236 2v7" stroke={RED} strokeWidth={2} /><text x={243} y={9} className="ax ink">一直没进去，放弃</text></g>
    {r.incidents.map((i, k) => { const x0 = Math.max(a, i.t0), x1 = Math.min(b, i.recovered ?? r.cfg.duration); return x1 > x0 && <rect key={k} x={X(x0)} y={T} width={X(x1) - X(x0)} height={H - T - B} fill={i.kind === 'planned' ? 'rgba(42,114,160,0.08)' : 'rgba(162,30,56,0.07)'} />; })}
    {[0.1, 1, 10, 100].map((v) => <g key={v}><line x1={L} x2={W - R} y1={Y(v)} y2={Y(v)} stroke="#e6e9ec" /><text x={L - 6} y={Y(v) + 4} textAnchor="end" className="ax">{v} s</text></g>)}
    <text x={L - 6} y={T + 10} textAnchor="end" className="ax ink">失败</text><line x1={L} x2={W - R} y1={T + 16} y2={T + 16} stroke="#e6e9ec" />
    <line x1={L} x2={W - R} y1={Y(slo)} y2={Y(slo)} stroke="#171b20" strokeDasharray="6 4" /><text x={L + 8} y={Y(slo) - 5} className="ax ink">目标 ≤ {slo} s</text>
    {ticksOf(win).map((x) => <text key={x} x={X(x)} y={H - 6} textAnchor="middle" className="ax">{x}</text>)}
    {pts.map((i) => { const x = X(q.arrival[i]), s = q.state[i], v = q.ttft[i];
      if (s === 3) return <path key={i} d={`M${x.toFixed(1)} ${T + 2}v8`} stroke={RED} strokeWidth={1.5} opacity={0.7} />;
      if (s === 2) return <path key={i} d={`M${(x - 3).toFixed(1)} ${T + 3}l6 6m0 -6l-6 6`} stroke={RED} strokeWidth={1.5} />;
      if (Number.isNaN(v)) return null;
      return <circle key={i} cx={x.toFixed(1)} cy={Y(v).toFixed(1)} r={2.2} fill={s === 1 ? BLUE : '#d9822b'} opacity={0.55} />; })}
    {hover != null && <line x1={X(hover)} x2={X(hover)} y1={T} y2={H - B} stroke="#69727c" strokeDasharray="3 3" />}
    {t >= a && t <= b && <line x1={X(t)} x2={X(t)} y1={T} y2={H - B} stroke="#171b20" strokeWidth={1.5} />}
  </svg></div>;
}
