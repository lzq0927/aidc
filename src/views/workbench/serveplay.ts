// 减卡缩容演示的参数、仿真结果和播放进度。2D 页签和 3D 里的浮层共用这一份，所以两边看到的是同一时刻。
import { useSyncExternalStore } from 'react';
import { DEFAULTS, simulate, compare, type ServeConfig, type ServeResult, type Strategy } from '../../sim/serve/serve.ts';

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

/** 服务在数字孪生里的位置：一个计算柜，EP rank 按节点、卡的顺序排。 */
export const cardOf = (ep: number) => ({ node: Math.floor(ep / 8), npu: ep % 8 });
