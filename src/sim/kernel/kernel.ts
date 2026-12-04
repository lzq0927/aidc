// 仿真内核的公共部分：可复现的随机数、定时事件队列、变步长、记录器。
// 时间一律是真实秒。事件仿真和流量仿真都用这里的东西。

// ---------- 随机数 ----------
export interface Rng {
  next(): number;                    // [0, 1)
  int(n: number): number;            // 0 … n−1
  pick<T>(list: readonly T[]): T;
  fork(tag: string): Rng;            // 给子系统一条独立的子序列：在这里多抽一次，不会改变别处的结果
}
const hashTag = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; };
export function makeRng(seed: number): Rng {
  let s = seed >>> 0;
  const next = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { next, int: (n) => Math.floor(next() * n), pick: (list) => list[Math.floor(next() * list.length)], fork: (tag) => makeRng((seed ^ hashTag(tag)) >>> 0) };
}

// ---------- 定时事件 ----------
export interface Scheduler {
  at(t: number, fn: () => void): void;
  /** 下一个定时事件的时间；没有则是 Infinity。 */
  next(): number;
  /** 执行所有到期的事件（时间 ≤ now），按时间先后、同一时间按登记先后。 */
  run(now: number): number;
  clear(): void;
}
export function makeScheduler(): Scheduler {
  let q: { t: number; n: number; fn: () => void }[] = [], seq = 0;
  return {
    at(t, fn) { q.push({ t, n: seq++, fn }); q.sort((a, b) => a.t - b.t || a.n - b.n); },
    next: () => (q.length ? q[0].t : Infinity),
    run(now) { let n = 0; while (q.length && q[0].t <= now) { q.shift()!.fn(); n++; } return n; },
    clear() { q = []; },
  };
}

// ---------- 变步长 ----------
export interface StepPolicy { min: number; max: number; ratio: number }
/** 离散事件刚发生时步长小，之后随时间放大：距上一个事件的时间 ÷ ratio，夹在 min 和 max 之间。 */
export const DEFAULT_STEP: StepPolicy = { min: 0.01, max: 30, ratio: 200 };
/**
 * 这一步走多久：不越过下一个定时事件，不越过各子系统预告的阈值时刻。
 * sinceEvent = 距上一个离散事件多久；horizon = 距最近的定时事件或阈值多久。
 */
export function nextStep(sinceEvent: number, horizon: number, policy: StepPolicy = DEFAULT_STEP): number {
  const grow = Math.min(policy.max, Math.max(policy.min, sinceEvent / policy.ratio));
  return Math.max(1e-6, Math.min(grow, horizon > 0 ? horizon : grow));
}
/** 一阶惯性量的更新，步长再大也不会发散。 */
export const relax = (x: number, target: number, dt: number, tau: number) => target + (x - target) * Math.exp(-dt / tau);

// ---------- 记录器 ----------
export interface SeriesData { t: number[]; v: number[] }
export interface Recorder<E> {
  events: E[];
  series: Record<string, SeriesData>;
  /** 记一条事件，并标记"刚发生过离散事件"。 */
  event(e: E): void;
  /** 记一个采样点。离上一个点太近时自动跳过；force 表示必须记（事件前后的那一点）。 */
  sample(key: string, t: number, v: number, force?: boolean): void;
  lastEventAt: number;
}
export function makeRecorder<E extends { t: number }>(opts: { ratio?: number; minGap?: number } = {}): Recorder<E> {
  const ratio = opts.ratio ?? 300, minGap = opts.minGap ?? 0.01;
  const rec: Recorder<E> = {
    events: [], series: {}, lastEventAt: 0,
    event(e) { rec.events.push(e); rec.lastEventAt = e.t; },
    sample(key, t, v, force = false) {
      const s = (rec.series[key] ??= { t: [], v: [] }), n = s.t.length;
      // 相邻两点的间隔不小于 max(最小间隔, 距上一个事件的时间 ÷ ratio)：事件附近密，平稳以后稀
      if (n && !force && t - s.t[n - 1] < Math.max(minGap, (t - rec.lastEventAt) / ratio)) return;
      s.t.push(t); s.v.push(v);
    },
  };
  return rec;
}
/** 取时间序列在某一时刻的值（线性插值；超出范围取端点）。 */
export function valueAt(s: SeriesData, t: number): number {
  const n = s.t.length; if (!n) return NaN; if (t <= s.t[0]) return s.v[0]; if (t >= s.t[n - 1]) return s.v[n - 1];
  let lo = 0, hi = n - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s.t[m] <= t) lo = m; else hi = m; }
  const k = (t - s.t[lo]) / (s.t[hi] - s.t[lo] || 1); return s.v[lo] + (s.v[hi] - s.v[lo]) * k;
}
