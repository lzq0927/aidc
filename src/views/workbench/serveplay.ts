// 推理容错演示的参数、仿真结果和播放进度。2D 页签和 3D 里的浮层共用这一份，所以两边看到的是同一时刻。
import { useSyncExternalStore } from 'react';
import { DEFAULTS, simulate, compare, fmea, cardsAt, incidentAt, segAt, type FmeaRow, type ServeConfig, type ServeResult, type Strategy } from '../../sim/serve/serve.ts';

export interface Play {
  cfg: ServeConfig;
  /** 播放到的仿真时刻，秒。 */
  t: number;
  playing: boolean;
  /** 每秒钟走多少仿真秒。 */
  speed: number;
  /** 3D 演示是否开着。 */
  in3d: boolean;
}
let st: Play = { cfg: { ...DEFAULTS }, t: 0, playing: false, speed: 10, in3d: false };
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export const getPlay = () => st;
export const usePlay = <T,>(sel: (s: Play) => T): T => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => sel(st));
export const subscribePlay = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

// 仿真是纯函数：同一组参数只算一次
let key = '', res: ServeResult | null = null, cmpKey = '', cmp: ReturnType<typeof compare> | null = null;
export function getResult(): ServeResult {
  const k = JSON.stringify(st.cfg);
  if (k !== key || !res) { key = k; res = simulate(st.cfg); }
  return res;
}
export function getCompare(): ReturnType<typeof compare> {
  const k = JSON.stringify({ ...st.cfg, strategy: '' });
  if (k !== cmpKey || !cmp) { cmpKey = k; cmp = compare(st.cfg).map((x) => (x.strategy === st.cfg.strategy ? { ...x, r: getResult() } : x)); }
  return cmp;
}
let fmeaKey = '', fmeaRes: FmeaRow[] | null = null;
/** 每一种故障各跑一遍。和注入哪种故障无关，所以换故障类型不用重算。 */
export function getFmea(c: ServeConfig): FmeaRow[] {
  const k = JSON.stringify({ ...c, faultKind: '', fault2: false, restoreAt: 0 });
  if (k !== fmeaKey || !fmeaRes) { fmeaKey = k; fmeaRes = fmea(c); }
  return fmeaRes;
}
export const strategyName = (s: Strategy) => (s === 'ft' ? '容错 + 编排器' : s === 'restart' ? '不开容错，整实例重启' : '开了容错但没人发指令');

let raf = 0, last = 0;
const tick = (now: number) => {
  if (!st.playing) return;
  const D = st.cfg.duration, t = Math.min(D, st.t + ((now - last) / 1000) * st.speed);
  last = now; st = { ...st, t, playing: t < D }; emit();
  if (st.playing) raf = requestAnimationFrame(tick);
};
export function setPlay(p: Partial<Play>) {
  const was = st.playing;
  st = { ...st, ...p };
  if (p.cfg) st.t = Math.min(st.t, st.cfg.duration);
  if (st.playing && st.t >= st.cfg.duration) st.t = 0;
  emit();
  if (st.playing && !was) { last = performance.now(); cancelAnimationFrame(raf); raf = requestAnimationFrame(tick); }
}
export const setCfg = (p: Partial<ServeConfig>) => setPlay({ cfg: { ...st.cfg, ...p } });
/** 跳到某个时刻并停住。 */
export const seek = (t: number) => setPlay({ t: Math.max(0, Math.min(st.cfg.duration, t)), playing: false });

/** 服务在数字孪生里的位置：一个计算柜，卡按节点、NPU 的顺序编号；备卡紧跟在业务卡后面。 */
export const cardOf = (card: number) => ({ node: Math.floor(card / 8), npu: card % 8 });

export interface CardNow { card: number; /** 占它的 DP rank；没人占是 -1。 */ dp: number; tp: number; role: 'serve' | 'spare' | 'retired'; bad: boolean; /** 自己没坏，同一个引擎里别的卡或者进程出了事。 */ dragged: boolean }
/** t 时刻一张卡的归属。不在服务范围里返回 null。 */
export function cardNow(r: ServeResult, t: number, card: number): CardNow | null {
  if (card >= r.cfg.dp * r.cfg.tp + r.cfg.spare) return null;
  const cs = cardsAt(r, t), bad = cs.bad.includes(card), dp = cs.map.findIndex((m) => m.includes(card));
  if (dp < 0) return { card, dp: -1, tp: 0, role: cs.spare.includes(card) ? 'spare' : 'retired', bad, dragged: false };
  const st = segAt(r.segs[dp], t).state;
  return { card, dp, tp: cs.map[dp].indexOf(card), role: 'serve', bad, dragged: !bad && (st === 'dead' || st === 'removed') };
}

/** 一句话说清 t 时刻在发生什么。 */
export function nowText(r: ServeResult, t: number): string {
  const g = r.segs.map((x) => segAt(x, t)), n = (s: string) => g.filter((x) => x.state === s);
  const rec = n('recovering')[0], hung = n('hung'), diag = n('diagnosing'), un = n('unhealthy'), dead = n('dead'), ok = n('healthy');
  if (n('restarting').length) return `${n('restarting')[0].label}：没有引擎接业务`;
  if (rec) return `恢复进行中：${rec.label}`;
  if (n('draining').length) return '计划内恢复满配：已经从负载均衡上摘掉，等引擎里的请求跑完';
  if (hung.length) return `${hung.length} 个引擎卡住了，但状态接口还在报健康${diag.length ? '' : '，负载均衡照常往里送请求'}：${hung[0].label}`;
  if (diag.length) return `${diag.length} 个引擎不再接新请求：${diag[0].label}`;
  if (un.length) return `${un.length} 个引擎已经报出故障、拒绝新请求，等编排器的指令${un[0].label && !un[0].label.startsWith('RuntimeError') ? `（${un[0].label}）` : ''}`;
  if (dead.length && ok.length && incidentAt(r, t)) return `${dead.length} 个引擎已经没了；其余 ${ok.length} 个空闲、没有步在跑，发现不了，还在报健康`;
  if (!ok.length) return '没有引擎能接业务';
  return `${ok.length} 个引擎在接业务`;
}
