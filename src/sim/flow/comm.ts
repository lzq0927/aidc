// F3 / F4：训练集合通信的带宽模型。
// 回答两个问题：一个 step 里通信占多少时间；互联柜、互联设备、互联刀片、光模块失效以后，训练慢多少。
// 这是解析模型，不是逐包仿真：一个 step = 计算时间 + 通信时间；通信时间由通信量和各段带宽算。
import { topology, type FailedSet, type SupernodeProfile } from '../../model/profile.ts';

export interface CommParams {
  /** 一个 step 里全部 NPU 交换的数据总量（GB）。官方描述是"一次迭代的总通信数据量达到数百 GB"。 */
  volumeGB: number;
  /** 一个 step 的计算时间（秒），不含通信。官方未给，假设值。 */
  computeSec: number;
  /** 通信模式：all = 所有 rank 两两交换（All-to-All）；local = 只和同柜的 rank 交换（按柜划分的模型并行）。 */
  pattern: 'all' | 'local';
  /** 任务占用的计算柜（1 起）。缺省是整个超节点。 */
  cabinets?: number[];
}
export const COMM_DEFAULTS: CommParams = { volumeGB: 500, computeSec: 0.5, pattern: 'all' };

export interface CommResult {
  ranks: number; cabinets: number;
  crossShare: number;        // 通信量里要出柜的比例
  perNpuGB: number;          // 每张 NPU 一个 step 发出的数据
  npuSec: number;            // 受 NPU 自身带宽限制的通信时间
  upSec: number;             // 受出柜带宽限制的通信时间（最慢的那个柜）
  commSec: number;           // 通信时间 = 两者取大
  stepSec: number;           // 一个 step 的总时间
  commFraction: number;      // 通信占 step 的比例
  crossFraction: number;     // 其中跨柜通信占 step 的比例（事件仿真里的 c）
  bottleneck: 'compute' | 'npu' | 'uplink' | 'broken';
  worstCabinet: number;      // 出柜带宽最紧的柜
  uplinkGBs: number;         // 这个柜剩余的出柜带宽
  speed: number;             // 相对没有失效时的训练速度，1 = 不受影响
  healthyStepSec: number;
}

/** 给定形态、失效集合和任务的通信参数，算一个 step 的时间构成和训练速度。 */
export function commStep(profile: SupernodeProfile, c: CommParams, failed: FailedSet = {}): CommResult {
  const once = (f: FailedSet) => {
    const t = topology(profile), cap = t.capacity(f), per = profile.nodesPerCabinet * profile.npusPerNode;
    const cabs = c.cabinets ?? Array.from({ length: profile.cabinets }, (_, i) => i + 1), ranks = cabs.length * per;
    // 两两交换时，一张卡的对端里不在本柜的比例；只有一个柜或只和同柜交换时为 0
    const crossShare = c.pattern === 'all' && cabs.length > 1 ? (ranks - per) / (ranks - 1) : 0;
    const perNpuGB = c.volumeGB / ranks, npuSec = perNpuGB / cap.npu;
    let upSec = 0, worst = cabs[0], worstUp = Infinity;
    for (const cab of cabs) {
      const up = cap.cabinetUp[cab - 1], need = per * perNpuGB * crossShare;
      const sec = need > 0 ? (up > 0 ? need / up : Infinity) : 0;
      if (sec > upSec || (sec === upSec && up < worstUp)) { upSec = sec; worst = cab; worstUp = up; }
    }
    const commSec = Math.max(npuSec, upSec), stepSec = c.computeSec + commSec;
    return { ranks, cabinets: cabs.length, crossShare, perNpuGB, npuSec, upSec, commSec, stepSec, worst, worstUp: Number.isFinite(worstUp) ? worstUp : cap.cabinetUp[worst - 1] };
  };
  const h = once({}), d = once(failed);
  const broken = !Number.isFinite(d.stepSec);
  return {
    ranks: d.ranks, cabinets: d.cabinets, crossShare: d.crossShare, perNpuGB: d.perNpuGB, npuSec: d.npuSec, upSec: d.upSec, commSec: d.commSec, stepSec: d.stepSec,
    commFraction: broken ? 1 : d.commSec / d.stepSec, crossFraction: broken ? 1 : d.upSec > d.npuSec ? d.upSec / d.stepSec : (d.npuSec * d.crossShare) / d.stepSec,
    bottleneck: broken ? 'broken' : d.commSec < c.computeSec * 0.05 ? 'compute' : d.upSec > d.npuSec ? 'uplink' : 'npu',
    worstCabinet: d.worst, uplinkGBs: d.worstUp, speed: broken ? 0 : h.stepSec / d.stepSec, healthyStepSec: h.stepSec,
  };
}

/** 速度随出柜带宽变化的曲线：从全部在线到只剩 1/steps，用来找拐点。f 是剩余带宽比例。 */
export function speedCurve(profile: SupernodeProfile, c: CommParams, steps = 16): { f: number; speed: number }[] {
  const h = commStep(profile, c), out: { f: number; speed: number }[] = [];
  for (let i = steps; i >= 1; i--) {
    const f = i / steps, upSec = h.upSec / f, step = c.computeSec + Math.max(h.npuSec, upSec);
    out.push({ f, speed: h.stepSec / step });
  }
  return out;
}

/** demo 里用过的简化式：跨柜通信占 step 的比例为 share、出柜带宽剩 f 时的速度。保留下来和上面的模型对照。 */
export const speedByShare = (share: number, f: number) => (f <= 0 ? 0 : 1 / (1 - share + share / f));
