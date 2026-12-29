// 训练任务的推进器：把"真算的微型模型"（exec.ts）、"目标规模的算子时间表"（ops.ts）
// 和"昇腾的故障分级与恢复阶梯"（ft.ts）串起来。
//
// 一步训练在这里同时发生两件事：
//   1. 数值上：每个存活 rank 真的算一遍前向反向，真的做梯度 AllReduce，真的更新参数；
//   2. 时间上：这一步按算子表耗 stepSec 秒，故障和恢复按 ft.ts 的阶段逐段推进。
// 因此"恢复有没有把精度救回来"是可以按位验证的，不是界面上写一句话。

import { TINY, type ModelCfg, adamw, initParams, layout, lossAndGrad, shard, type AdamCfg, ADAM } from './exec.ts';
import { JOB_300B, NPU950, ranksOf, schedule, type Device, type Op, type TrainCfg } from './ops.ts';
import { DEFAULT_CTX, pickRecovery, recoverPhases, TRAIN_FAULTS, type FaultKind, type Phase, type RecoverCtx, type Recovery, type TftState } from './ft.ts';

export interface RankState {
  id: number;
  dp: number;            // 属于哪个 DP 域
  P: Float64Array; M: Float64Array; V: Float64Array; G: Float64Array;
  alive: boolean;        // 进程在不在
  healthy: boolean;      // 参数可不可信（UCE 污染过就不可信，要从副本收回来）
  isolated: boolean;     // 被摘出通信域（弹性缩容）
  corrupted: number;     // 被改坏的元素个数，用于界面展示
}

export interface TraceEvent { t: number; step: number; kind: 'fault' | 'phase' | 'recovered' | 'ckpt' | 'note'; text: string; api?: string; code?: string; state?: TftState }

export interface JobOpts {
  cfg?: TrainCfg; dev?: Device; model?: ModelCfg; seed?: number;
  dpRanks?: number;              // 真算的 DP rank 数（界面演示用 4，和目标规模的 dp 解耦）
  ckptPeriod?: number;           // 多少步存一次
  ctx?: Partial<RecoverCtx>;
  adam?: AdamCfg;
}

/** 一次故障的完整经过，界面按它画时间线。 */
export interface Incident {
  fault: FaultKind; rank: number; atStep: number; atTime: number;
  recovery: Recovery; phases: Phase[]; idx: number; elapsed: number;
  done: boolean; lostSteps: number; exact: boolean | null;   // exact：恢复后参数是否和无故障那一遍按位一致
}

export class TrainJob {
  cfg: TrainCfg; dev: Device; model: ModelCfg; ctx: RecoverCtx; adam: AdamCfg;
  sched: { ops: Op[]; stepSec: number; tokens: number };
  ranks: RankState[] = [];
  step = 0; time = 0; loss = NaN;
  state: TftState = 'NORMAL';
  hist: { step: number; loss: number; ok: boolean }[] = [];
  trace: TraceEvent[] = [];
  incident: Incident | null = null;
  incidents: Incident[] = [];
  ckpt: { step: number; P: Float64Array; M: Float64Array; V: Float64Array } | null = null;
  ckptPeriod: number;
  savingUntil = 0;
  stepAcc = 0;            // 当前 step 已经算了多久
  opIdx = 0;              // 当前走到算子表的第几项
  trainedSec = 0;         // 真正用在训练上的时间
  lostSec = 0;            // 花在故障恢复上的时间
  scaleDown = 0;          // 已经摘掉几个 DP 域

  constructor(o: JobOpts = {}) {
    this.cfg = o.cfg ?? JOB_300B;
    this.dev = o.dev ?? NPU950;
    this.model = o.model ?? TINY;
    this.adam = o.adam ?? ADAM;
    this.ctx = { ...DEFAULT_CTX, ...o.ctx };
    this.sched = schedule(this.cfg, this.dev);
    this.ctx.stepSec = this.sched.stepSec;
    this.ckptPeriod = o.ckptPeriod ?? this.ctx.ckptPeriodSteps;
    const { size } = layout(this.model), P0 = initParams(this.model, o.seed ?? 1);
    const n = o.dpRanks ?? 4;
    for (let i = 0; i < n; i++) {
      this.ranks.push({ id: i, dp: i, P: Float64Array.from(P0), M: new Float64Array(size), V: new Float64Array(size), G: new Float64Array(size), alive: true, healthy: true, isolated: false, corrupted: 0 });
    }
  }

  get active() { return this.ranks.filter((r) => r.alive && !r.isolated); }
  get stepSec() { return this.sched.stepSec; }

  // ---------- 真算一步 ----------
  /** 每个参与的 rank 算自己那片数据的梯度 → 按固定 rank 序求和取平均（AllReduce）→ 各自 AdamW。 */
  runStep(): number {
    const act = this.active, s = this.step + 1;
    if (!act.length) return NaN;
    let loss = 0;
    for (const r of act) { r.G.fill(0); loss += lossAndGrad(this.model, r.P, shard(this.model, s, r.id), r.G); }
    loss /= act.length;
    const n = act[0].G.length, sum = new Float64Array(n);
    for (const r of act) for (let i = 0; i < n; i++) sum[i] += r.G[i];        // 求和顺序固定，重放可复现
    for (let i = 0; i < n; i++) sum[i] /= act.length;
    for (const r of act) { r.G.set(sum); adamw(r.P, r.G, r.M, r.V, s, this.adam); }
    this.step = s; this.loss = loss;
    this.hist.push({ step: s, loss, ok: true });
    return loss;
  }

  /** 全部 rank 参数的指纹，用来做"恢复后是否按位一致"的判定。 */
  hash(): string {
    let h1 = 0x811c9dc5, h2 = 0x01000193;
    for (const r of this.ranks) {
      const b = new Uint32Array(r.P.buffer, r.P.byteOffset, r.P.length * 2);
      for (let i = 0; i < b.length; i++) { h1 = Math.imul(h1 ^ b[i], 16777619) >>> 0; h2 = (h2 + Math.imul(b[i] + i, 2654435761)) >>> 0; }
    }
    return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  }

  saveCkpt() {
    const r = this.ranks.find((x) => x.alive && x.healthy) ?? this.ranks[0];
    this.ckpt = { step: this.step, P: Float64Array.from(r.P), M: Float64Array.from(r.M), V: Float64Array.from(r.V) };
    this.log('ckpt', `保存 Checkpoint：step ${this.step}`, '_save_checkpoint_on_failure / 周期保存');
  }

  log(kind: TraceEvent['kind'], text: string, api?: string, code?: string) {
    this.trace.push({ t: this.time, step: this.step, kind, text, api, code, state: this.state });
    if (this.trace.length > 400) this.trace.splice(0, this.trace.length - 400);
  }

  // ---------- 故障注入 ----------
  /** 注入一个故障。rank 省略时随机挑一个存活的。返回这次事故的记录。 */
  inject(faultId: string, rank?: number): Incident | null {
    if (this.incident) return null;
    const f = TRAIN_FAULTS.find((x) => x.id === faultId);
    if (!f) return null;
    const act = this.active;
    if (!act.length) return null;
    const r = this.ranks[rank ?? act[(this.step * 7 + 3) % act.length].id];
    const ctx: RecoverCtx = { ...this.ctx, savingCkpt: this.time < this.savingUntil };
    // 这一下真的把这个 rank 弄坏：按故障类型改参数、置不可信、或者直接把进程干掉
    this.damage(f, r);
    ctx.replicaOK = this.ranks.some((x) => x.alive && x.healthy && !x.isolated && x !== r);
    const rec = pickRecovery(f, ctx);
    const inc: Incident = { fault: f, rank: r.id, atStep: this.step, atTime: this.time, recovery: rec, phases: recoverPhases(f, rec, ctx), idx: 0, elapsed: 0, done: false, lostSteps: 0, exact: null };
    this.incident = inc; this.incidents.push(inc);
    this.state = 'NORMAL';
    this.log('fault', `${f.name}（rank ${r.id}，故障码 ${f.code}）`, f.raise ?? f.detect, CODE.detect);
    return inc;
  }

  /** 故障对数值世界的实际影响。 */
  private damage(f: FaultKind, r: RankState) {
    if (f.where === 'proc' || f.id === 'node-down') { r.alive = false; r.healthy = false; return; }
    if (f.id === 'hbm-uce' || f.id === 'sram-uce') {
      // 不可纠正错误：一段显存里的若干个数被改掉（这里按比特翻转改尾数）
      const n = r.P.length, k = Math.max(8, Math.floor(n * 0.01)), start = (this.step * 9973) % Math.max(1, n - k);
      const u = new Uint32Array(r.P.buffer, r.P.byteOffset, n * 2);
      for (let i = 0; i < k; i++) u[(start + i) * 2 + 1] ^= 1 << 20;
      r.healthy = false; r.corrupted = k;
      return;
    }
    if (f.id === 'sdc') {
      // 静默错误：结果被改了但没人报错，参数仍被当成"健康"
      const n = r.P.length;
      for (let i = 0; i < 16; i++) r.P[(this.step * 131 + i * 977) % n] *= 1.05;
      r.corrupted = 16;
      return;
    }
    if (f.where === 'npu' || f.where === 'link' || f.where === 'switch') { r.healthy = false; r.corrupted = 0; }
  }

  /** 恢复到某一阶段时，对数值世界做对应的事。 */
  private applyPhase(inc: Incident, ph: Phase) {
    const r = this.ranks[inc.rank];
    if (ph.name.startsWith('从健康副本')) {
      const src = this.ranks.find((x) => x.alive && x.healthy && !x.isolated && x.id !== r.id);
      if (src) { r.P.set(src.P); r.M.set(src.M); r.V.set(src.V); r.alive = true; r.healthy = true; r.corrupted = 0; }
    } else if (ph.name.startsWith('从存储加载')) {
      if (this.ckpt) for (const x of this.ranks) { x.P.set(this.ckpt.P); x.M.set(this.ckpt.M); x.V.set(this.ckpt.V); x.healthy = true; x.corrupted = 0; if (!x.isolated) x.alive = true; }
      this.step = this.ckpt ? this.ckpt.step : 0;
    } else if (ph.name.startsWith('摘掉整个 DP 域')) {
      r.isolated = true; r.alive = false; this.scaleDown++;
    } else if (ph.name.startsWith('等故障节点的新进程注册') || ph.name.startsWith('删除故障 Pod')) {
      r.alive = true;    // 新进程起来了，参数还是空的，下一阶段从副本收
    }
    this.log('phase', ph.name, ph.api, ph.code);
  }

  // ---------- 时间推进 ----------
  /** 最多推进 dt 秒，返回完成了几步。一次故障恢复走完时提前返回，剩下的时间留给下一次调用。 */
  tick(dt: number): number {
    let done = 0;
    let left = dt;
    while (left > 1e-9) {
      if (this.incident && !this.incident.done) {
        const inc = this.incident, ph = inc.phases[inc.idx];
        const need = ph.sec - inc.elapsed, take = Math.min(left, need);
        inc.elapsed += take; this.time += take; this.lostSec += take; left -= take;
        if (ph.state) this.state = ph.state;
        if (inc.elapsed >= ph.sec - 1e-9) {
          this.applyPhase(inc, ph);
          inc.idx++; inc.elapsed = 0;
          if (inc.idx >= inc.phases.length) {
            inc.done = true; inc.lostSteps = Math.round((this.time - inc.atTime) / this.stepSec);
            this.state = 'NORMAL';
            if (inc.recovery !== 'dump-exit' && inc.recovery !== 'job') { this.runStep(); done++; }
            this.log('recovered', `恢复完成：${inc.fault.name} → ${inc.recovery}，共 ${(this.time - inc.atTime).toFixed(1)} 秒`, undefined, CODE.normal);
            this.incident = null;
            return done;   // 恢复刚走完就收尾，剩下的时间留给下一次 tick，避免一帧里又跑出去好几步
          }
        }
        continue;
      }
      const need = this.stepSec - this.stepAcc, take = Math.min(left, need);
      this.stepAcc += take; this.time += take; this.trainedSec += take; left -= take;
      this.opIdx = this.opAt(this.stepAcc / this.stepSec);
      if (this.stepAcc >= this.stepSec - 1e-9) {
        this.stepAcc = 0; this.runStep(); done++;
        if (this.ckptPeriod && this.step % this.ckptPeriod === 0) { this.saveCkpt(); this.savingUntil = this.time + this.ctx.ckptSaveSec; }
      }
    }
    return done;
  }

  /** 当前这一瞬间在执行算子表里的哪一项。 */
  opAt(frac: number): number {
    const tgt = frac * this.stepSec;
    let acc = 0;
    for (let i = 0; i < this.sched.ops.length; i++) { acc += this.sched.ops[i].sec; if (acc >= tgt) return i; }
    return this.sched.ops.length - 1;
  }
  get currentOp() { return this.sched.ops[this.opIdx]; }

  /** 吞吐与有效训练占比。 */
  stats() {
    const total = this.trainedSec + this.lostSec;
    return {
      step: this.step, loss: this.loss, time: this.time,
      goodput: total > 0 ? this.trainedSec / total : 1,
      tokensPerSec: this.step > 0 ? (this.step * this.sched.tokens) / Math.max(1e-9, total) : 0,
      ranks: this.active.length, scaleDown: this.scaleDown,
      incidents: this.incidents.length,
    };
  }
}

/** 恢复阶段对应的上游代码位置，界面上"代码级"那一栏显示的就是它。 */
export const CODE = {
  detect: 'mindspore/train/model.py:_handle_exception_info',
  prelock: 'mindio/tft/.../controller.cpp:Controller::DoPause → Prelock',
  stop: 'mindspore/.../_train_fault_tolerance.py:_tft_stop_callback',
  clean: 'mindspore/.../_train_fault_tolerance.py:_tft_clean_callback',
  repair: 'mindspore/.../_train_fault_tolerance.py:_tft_repair_callback',
  rebuild: 'mindspore/.../_train_fault_tolerance.py:_tft_rebuild_groups',
  replica: 'mindio/tft/.../replica_manager.cpp:RepairSelectReplica',
  dump: 'mindspore/.../_train_fault_tolerance.py:_save_checkpoint_on_failure',
  normal: 'mindspore/train/model.py:_handle_tft（while True 重入训练循环）',
};

/** 跑一遍完整的基准：n 步，不注入任何故障。测试用它作为"正确答案"。 */
export function baseline(n: number, o: JobOpts = {}): { job: TrainJob; hash: string; losses: number[] } {
  const job = new TrainJob(o), losses: number[] = [];
  for (let i = 0; i < n; i++) losses.push(job.runStep());
  return { job, hash: job.hash(), losses };
}
