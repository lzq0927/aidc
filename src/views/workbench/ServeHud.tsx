// 减卡缩容演示在 3D 里的浮层：和 2D 页签共用播放进度，机柜里每张卡的颜色跟着同一时刻的引擎状态走。
// 这里不改仿真状态：只向外壳提供"某个节点的某张卡此刻是什么状态"，由外壳挂到 3D 读取的那一层上。
import { createRoot } from 'react-dom/client';
import { STATE_NAME, incidentAt, segAt, type EState } from '../../sim/serve/serve.ts';
import { cardOf, getPlay, getResult, seek, setPlay, strategyName, subscribePlay, usePlay } from './serveplay.ts';
import { STATE_COLOR, sec } from './ServeViz.tsx';

/** 引擎状态 → 3D 里卡的状态。 */
const ST: Record<EState, string> = { healthy: 'ok', hung: 'slow', diagnosing: 'warn', unhealthy: 'warn', recovering: 'recover', dead: 'fault', removed: 'iso', restarting: 'off' };
export interface CardOverlay { st: string; util: number; text: string; part: string | null }
/** 机柜里第 node 个节点的第 npu 张卡此刻的状态；这张卡不在服务里就返回 null。 */
export function overlayAt(node: number, npu: number): CardOverlay | null {
  const { cfg, t } = getPlay(), ep = node * 8 + npu;
  if (ep >= cfg.dp * cfg.tp) return null;
  const r = getResult(), dp = Math.floor(ep / cfg.tp), g = segAt(r.segs[dp], t), b = Math.min(r.series.tps.length - 1, Math.floor(t)), inc = incidentAt(r, t);
  const uce = !!inc && inc.rank === dp && (inc.kind === 'uce-kv' || inc.kind === 'uce-nonkv') && g.state !== 'healthy';
  return { st: ST[g.state], util: g.state === 'healthy' ? Math.min(1, 0.15 + r.series.engRun[dp][b] / cfg.maxNumSeqs) : 0, text: `推理服务 DP rank ${dp}${cfg.tp > 1 ? ` · TP ${ep % cfg.tp}` : ''}：${STATE_NAME[g.state]}${g.label ? `（${g.label}）` : ''}`, part: uce ? 'hbm' : null };
}

interface Api { back: () => void; exit: () => void; locate: (ep: number, deep: boolean) => void }

function Hud({ api }: { api: Api }) {
  const c = usePlay((s) => s.cfg), t = usePlay((s) => s.t), playing = usePlay((s) => s.playing), speed = usePlay((s) => s.speed), on = usePlay((s) => s.in3d);
  if (!on) return null;
  const r = getResult(), D = r.cfg.duration, inc = incidentAt(r, t), g = r.segs.map((x) => segAt(x, t)), rec = g.find((x) => x.state === 'recovering');
  const now = !r.incidents.length ? '这一组参数没有注入故障。' : t < r.incidents[0].t0 ? `${r.cfg.dp} 个引擎正常接业务。${sec(r.incidents[0].t0, 0)} 时 rank ${r.incidents[0].rank} 出故障。`
    : rec ? `恢复进行中：${rec.label}` : g.some((x) => x.state === 'hung') ? `其余引擎卡在 all2all 上，还在报健康；等算子超时（${r.cfg.npuOpTimeout} 秒）` : g.some((x) => x.state === 'unhealthy') ? '存活的引擎已经报出故障，拒绝新请求，等编排器的指令'
    : g.some((x) => x.state === 'restarting') ? '整实例重启中' : inc ? '没有引擎能接业务' : `${g.filter((x) => x.state === 'healthy').length} 个引擎在接业务${r.incidents.some((i) => i.outcome) ? `（${r.incidents.map((i) => i.outcome).filter(Boolean).join('；')}）` : ''}`;
  return <>
    <header><b>减卡缩容演示</b><span>{r.cfg.dp} 个引擎{r.cfg.tp > 1 ? ` × ${r.cfg.tp} 张卡` : ''} · 占这个柜的前 {r.cfg.dp * r.cfg.tp} 张卡 · {strategyName(c.strategy)}</span><span className="grow" />
      <button className="primary" onClick={api.back} title="回到工作台的减卡缩容页，播放进度不变">回到 2D</button><button onClick={api.exit} title="退出演示，机柜恢复成主仿真的状态">退出</button></header>
    <div className="row">
      <button onClick={() => setPlay({ playing: !playing })} style={{ width: 54 }}>{playing ? '暂停' : t >= D ? '重放' : '播放'}</button>
      <input type="range" min={0} max={D} step={0.1} value={t} onChange={(e) => seek(+e.target.value)} aria-label="播放进度" />
      <span className="sv-time">{sec(t)} / {D} s</span>
      <select value={speed} onChange={(e) => setPlay({ speed: +e.target.value })}>{[1, 2, 5, 10, 30].map((x) => <option key={x} value={x}>{x}×</option>)}</select>
      {r.incidents.map((i, k) => <button key={k} onClick={() => { seek(Math.max(0, i.t0 - 2)); api.locate(i.rank * r.cfg.tp, i.kind === 'uce-kv' || i.kind === 'uce-nonkv'); }} title="跳到故障前 2 秒，镜头对准出故障的卡">故障 {k + 1}</button>)}
    </div>
    <div className="strip" onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); seek(((e.clientX - b.left) / b.width) * D); }} title="红色是从故障到恢复接业务的那一段">
      {r.incidents.map((i, k) => <u key={k} style={{ left: `${(100 * i.t0) / D}%`, width: `${(100 * ((i.recovered ?? D) - i.t0)) / D}%`, background: '#a21e38' }} />)}
      <u style={{ left: `${(100 * t) / D}%`, width: 2, background: '#171b20' }} />
    </div>
    <div className="chips">{g.map((x, k) => { const { node, npu } = cardOf(k * r.cfg.tp); return <button key={k} onClick={() => api.locate(k * r.cfg.tp, false)} title={`节点 ${node + 1} 的 NPU ${npu + 1}${r.cfg.tp > 1 ? ` 起 ${r.cfg.tp} 张` : ''}。点一下把镜头对过去`}>
      <i style={{ background: x.state === 'hung' ? 'repeating-linear-gradient(45deg,#3d9a6c 0 3px,#e0b040 3px 6px)' : STATE_COLOR[x.state] }} />rank {k} {STATE_NAME[x.state]}</button>; })}</div>
    <p className="now"><b>此刻</b>{now}</p>
  </>;
}

/** 挂上浮层。enter / exit 开关演示；api.exit 由外壳负责把 3D 的状态还原。 */
export function mountServeHud(host: HTMLElement, api: Api) {
  const el = document.createElement('div'); el.className = 'glass sv-hud hidden'; host.appendChild(el);
  createRoot(el).render(<Hud api={api} />);
  subscribePlay(() => el.classList.toggle('hidden', !getPlay().in3d || el.dataset.cover === '1'));
  return {
    enter() { setPlay({ in3d: true }); },
    exit() { setPlay({ in3d: false, playing: false }); },
    /** 工作台盖在上面的时候先藏起来。 */
    cover(on: boolean) { el.dataset.cover = on ? '1' : ''; el.classList.toggle('hidden', !getPlay().in3d || on); },
    get on() { return getPlay().in3d; },
  };
}
