// 训练页的播放器：持有一个真的在跑的 TrainJob，按真实时间推进（可调倍速），供 React 订阅。
// 和推理页的 serveplay 一样，模型只有一份，页面切走再回来接着看。
import { useSyncExternalStore } from 'react';
import { JOB_300B, NPU950, type TrainCfg } from '../../sim/train/ops.ts';
import { TrainJob } from '../../sim/train/job.ts';

export interface PlayState { playing: boolean; speed: number; tick: number; cfg: TrainCfg; ckptPeriod: number }

let job = new TrainJob({ cfg: JOB_300B, dev: NPU950, dpRanks: 4, ckptPeriod: 40, ctx: { ckptPeriodSteps: 40 } });
let st: PlayState = { playing: false, speed: 4, tick: 0, cfg: JOB_300B, ckptPeriod: 40 };
const subs = new Set<() => void>();
const emit = () => { st = { ...st, tick: st.tick + 1 }; subs.forEach((f) => f()); };

export const getJob = () => job;
export const getPlay = () => st;
export const usePlay = <T,>(sel: (s: PlayState) => T): T => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => sel(st));

let raf = 0, last = 0;
function loop(now: number) {
  raf = 0;
  if (!st.playing) return;
  const dt = Math.min(0.25, (now - last) / 1000); last = now;
  job.tick(dt * st.speed);
  emit();
  raf = requestAnimationFrame(loop);
}
export function setPlay(on: boolean) {
  st = { ...st, playing: on };
  if (on && !raf) { last = performance.now(); raf = requestAnimationFrame(loop); }
  emit();
}
export function setSpeed(v: number) { st = { ...st, speed: v }; emit(); }

export function reset(cfg: TrainCfg = st.cfg, ckptPeriod = st.ckptPeriod) {
  job = new TrainJob({ cfg, dev: NPU950, dpRanks: 4, ckptPeriod, ctx: { ckptPeriodSteps: ckptPeriod } });
  st = { ...st, cfg, ckptPeriod, playing: false };
  if (raf) { cancelAnimationFrame(raf); raf = 0; }
  emit();
}
export function setCfg(patch: Partial<TrainCfg>) { reset({ ...st.cfg, ...patch }, st.ckptPeriod); }
export function setCkptPeriod(n: number) { reset(st.cfg, n); }

/** 注入一个故障；没在播放时自动开播，好让恢复过程能走下去。 */
export function inject(id: string, rank?: number) {
  const inc = job.inject(id, rank);
  if (inc && !st.playing) setPlay(true); else emit();
  return inc;
}
/** 手动跑若干步（不等时间），用来快速把 loss 跑下来。 */
export function runSteps(n: number) { for (let i = 0; i < n; i++) { job.runStep(); job.time += job.stepSec; job.trainedSec += job.stepSec; } emit(); }
