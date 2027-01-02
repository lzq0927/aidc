// 评测环的跑法：在一份独立的仿真里注入一条故障，机制开一遍、关一遍，比较结果。
// 和 3D 里正在跑的那份仿真互不影响；同一个种子，同样的输入每次结果一样。
import { SC_START, PRESETS, PRESETS_GEN2, Sim } from '../sim/sim.js';
import { buildSteps, type Step } from '../sim/story.ts';
import { MECH, MODE, type GenId } from '../data/catalog.ts';

/** 一次注入跑完以后的结果。 */
export interface Exposure {
  peakC: number|null;
  maxUnpowered:number;
  maxThermalOff:number;
  unpoweredSeconds:number;
  hotSeconds:number;
  firstTrip:number|null;
}
export interface Run {
  exposure: Exposure;
  /** 仿真给这次事件的结论：recovered 完全恢复 / contained 已处置（不再扩大）/ ongoing 还在发展。 */
  state: string;
  steps: Step[];
  start: number;
  /** 注入到哪个部件。 */
  target: string;
  /** 受影响的超节点数。 */
  sns: number;
  /** 过程中最低的 SLA。 */
  minSla: number;
  /** 累计损失的算力（吞吐缺口 × 时间，秒）。同一条故障下它比"受影响几个超节点"更能分出轻重。 */
  lost: number;
  /** 业务受影响持续了多少秒。 */
  degr: number;
  /** 冗余接管那一步出现在第几秒（没有就是 null）。 */
  protectAt: number | null;
  /** 有没有出现业务影响那一类的步骤。 */
  impacted: boolean;
  /** 走到"已处置 / 完全恢复"用了多久（秒），没走到就是 null。 */
  settleSec: number | null;
  /** 关心的那几条机制各触发了几次、成功几次。最终结论一样时，靠它看出机制到底动没动。 */
  mech: Record<string, { n: number; ok: number }>;
}

interface Preset { id: string; title: string; gen?: string; pod: string | null; ambient?: number; faults: unknown[] }
/** 这一代能跑的组合场景。 */
export const presetsOf = (gen: GenId): Preset[] => (gen === 'gen2' ? (PRESETS_GEN2 as Preset[]) : (PRESETS as Preset[]));
export const presetById = (id: string, gen: GenId) => presetsOf(gen).find((p) => p.id === id);

export interface VerifyProgress { phase:'on'|'off'; percent:number }
interface SimLike {
  joinEpisodes: boolean;
  mech: Record<string, boolean>;
  ep: { exposure:Exposure; state: string; start: number; sns: Set<string>; minSla: number; lost: number; degr: number; conRec: number | null; redRec: number | null };
  comps: Record<string, { name?: string }>;
  mstat: Record<string, { n: number; ok: number } | undefined>;
  advance(sec: number, stop?:boolean, progress?:(percent:number)=>void): void;
  inject(target: string, mode: string): unknown;
  pickTarget(mode: string, o: { pod: string }): string;
  forceFail(id: string, n: number): void;
  runPreset(p: unknown): void;
}

/**
 * 跑一条用例。modeId 以 `preset:<id>` 开头时跑的是组合场景，否则是单条故障注入。
 * off = 关掉哪些机制，fail = 指定哪些按需动作这一次失败。
 */
export function runCase(modeId: string, o: { off?: string[]; fail?: string[]; sec?: number; gen?: GenId; watch?: string[]; progress?:(percent:number)=>void } = {}): Run {
  const { off = [], fail = [], sec = 7200, gen = 'gen1', watch = [] } = o;
  const sim = new (Sim as unknown as new (seed: number, opt: { gen: GenId }) => SimLike)(42, { gen });
  for (const id of off) sim.mech[id] = false;
  for (const id of fail) sim.forceFail(id, 1);
  let target = '';
  if (modeId.startsWith('preset:')) {
    const p = presetById(modeId.slice(7), gen);
    if (!p) throw new Error(`评测：没有这个组合场景 ${modeId}`);
    sim.runPreset(p);
    sim.joinEpisodes = true;
    target = p.title;
    sim.advance(sec + SC_START,false,o.progress);
  } else {
    sim.advance(60);
    if (!Object.hasOwn(MODE, modeId) || (MODE[modeId].gen && MODE[modeId].gen !== gen)) throw new Error('此代设施没有该故障模式');
    target = sim.pickTarget(modeId, { pod: '1' });
    if (!target || !sim.inject(target, modeId)) throw new Error('当前布局无法注入该故障');
    sim.advance(sec,false,o.progress);
  }
  const steps = buildSteps(sim as never);
  const protect = steps.find((s) => s.cls === 'protect');
  return {
    exposure: {...sim.ep.exposure}, state: sim.ep.state, steps, start: sim.ep.start,
    target: modeId.startsWith('preset:') ? target : sim.comps[String(target).split('/')[0]]?.name ?? String(target),
    sns: sim.ep.sns.size, minSla: sim.ep.minSla, lost: sim.ep.lost, degr: sim.ep.degr,
    protectAt: protect ? +(protect.t - sim.ep.start).toFixed(1) : null,
    impacted: steps.some((s) => s.cls === 'impact'),
    settleSec: sim.ep.state === 'ongoing' ? null : sim.ep.conRec ?? sim.ep.redRec ?? null,
    mech: Object.fromEntries(watch.map((id) => [id, sim.mstat[id] ?? { n: 0, ok: 0 }])),
  };
}

const RANK: Record<string, number> = { recovered: 0, contained: 1, ongoing: 2, none: 3 };
/**
 * a 比 b 更严重吗。比的顺序是按"后果的轻重"排的：
 * 结论 → 影响范围 → 累计损失 → 最低 SLA → 受影响时长 → 处置用了多久。前面的项分出胜负就不看后面的。
 * 不拿"过程里有没有业务影响那一类步骤"来比：降频保护本身就记成业务影响，关掉它反而看不到这一类步骤，方向是反的。
 * 降级和中断的区别看过程那一列，不并进这个排序。
 */
export function worse(a: Run, b: Run) {
  if ((RANK[a.state] ?? 3) !== (RANK[b.state] ?? 3)) return (RANK[a.state] ?? 3) > (RANK[b.state] ?? 3);
  if (a.sns !== b.sns) return a.sns > b.sns;
  if (Math.abs(a.lost - b.lost) > 1) return a.lost > b.lost;
  if (Math.abs(a.minSla - b.minSla) > 1e-6) return a.minSla < b.minSla;
  if (Math.abs(a.degr - b.degr) > 1) return a.degr > b.degr;
  // 前面都一样时，拖得久的更严重；没走到已处置的比走到的严重
  const sa = a.settleSec ?? Infinity, sb = b.settleSec ?? Infinity;
  if (Math.abs(sa - sb) > 1 && !(sa === Infinity && sb === Infinity)) return sa > sb;
  return false;
}

const dur = (s: number | null) => (s == null ? '没走到' : s < 60 ? `${s.toFixed(1)} 秒` : s < 3600 ? `${(s / 60).toFixed(1)} 分钟` : `${(s / 3600).toFixed(2)} 小时`);

/** 两次跑的差别在哪一项上，用于写结论。 */
export function diffText(off: Run, on: Run): string {
  if (off.state !== on.state) return `结论从"${STATE_NAME[on.state] ?? on.state}"变成"${STATE_NAME[off.state] ?? off.state}"`;
  if (off.sns !== on.sns) return `受影响的超节点从 ${on.sns} 个变成 ${off.sns} 个`;
  if (Math.abs(off.lost - on.lost) > 1) return `累计损失的算力从 ${(on.lost / 60).toFixed(1)} 变成 ${(off.lost / 60).toFixed(1)}（卡·分钟的等效量）`;
  if (Math.abs(off.minSla - on.minSla) > 1e-6) return `最低 SLA 从 ${(on.minSla * 100).toFixed(1)}% 掉到 ${(off.minSla * 100).toFixed(1)}%`;
  if (Math.abs(off.degr - on.degr) > 1) return `业务受影响的时长从 ${on.degr.toFixed(0)} 秒变成 ${off.degr.toFixed(0)} 秒`;
  if (Math.abs((off.settleSec ?? Infinity) - (on.settleSec ?? Infinity)) > 1) return `走到已处置的时间从 ${dur(on.settleSec)} 变成 ${dur(off.settleSec)}`;
  return '过程的步骤不同，但影响范围一样';
}

export function safetyNote(e: Exposure) {
  if (e.peakC == null) return '缺少有效观测，需复核';
  const out = [];
  if (e.maxUnpowered) out.push('最多 '+e.maxUnpowered+' 个计算柜同时失电');
  if (e.maxThermalOff) out.push('最多 '+e.maxThermalOff+' 个计算柜同时过温下电');
  if (e.hotSeconds>0) out.push('结温超过模型降频线');
  return out.length ? '需复核 · '+out.join('、') : '未观测到计算柜失电或温度越限，仍需现场审核';
}
export const STATE_NAME: Record<string, string> = { recovered: '完全恢复', contained: '已处置', ongoing: '还在过程中', none: '没有形成事件' };

export interface CaseVerdict {
  modeId: string;
  mechIds: string[];
  on: Run;
  off: Run | null;
  /** 机制开着时走出来了。 */
  pass: boolean;
  /** 机制到底有没有用：worse = 关掉以后结果更差；fired = 最终结论一样，但机制确实动作过；none = 开关没有任何区别。 */
  effect: 'worse' | 'better' | 'fired' | 'none';
  why: string;
  /** 高温类场景：判据和别的不一样。 */
  heat: boolean;
}

/** 高温类场景的判据：最低 SLA 不低于这个数（降载不超过 5%）。这是本项目定的标准，不是厂商指标。 */
export const HEAT_SLA = 0.95;

/** 一条风险的用例：注入一遍，再把指定的机制关掉跑第二遍，比较两次。 */
export function verifyCase(modeId: string, candidates: string[], gen: GenId, sec = 7200, disabled: string[] = [], notify?:(p:VerifyProgress)=>void): CaseVerdict {
  const enabled = (id: string) => MECH[id]?.toggle && MECH[id].on && (!MECH[id].gen || MECH[id].gen === gen);
  const baseline = disabled.filter(enabled);
  const mechIds = candidates.filter(id => enabled(id) && !baseline.includes(id));
  function report(phase:VerifyProgress['phase']) {
    if(!notify)return;
    notify({phase,percent:0});
    return (percent:number)=>notify({phase,percent});
  }
  const on = runCase(modeId, { gen, sec, off: baseline, watch: mechIds, progress:report('on') });
  const off = mechIds.length ? runCase(modeId, { off: [...baseline, ...mechIds], gen, sec, watch: mechIds, progress:report('off') }) : null;
  // 高温类场景：气温不落，事件就一直算在过程中，拿"有没有走到已处置"判它没有意义，看的是降载幅度
  const heat = modeId.startsWith('preset:') && presetById(modeId.slice(7), gen)?.ambient != null;
  const pass = heat ? on.minSla >= HEAT_SLA : on.state === 'recovered' || on.state === 'contained';
  const fired = mechIds.filter((id) => (on.mech[id]?.n ?? 0) > 0);
  const effect: CaseVerdict['effect'] = off && worse(off, on) ? 'worse' : off && worse(on, off) ? 'better' : fired.length ? 'fired' : 'none';
  const why = !pass
    ? heat ? `当前方案最低 SLA 降至 ${(on.minSla * 100).toFixed(1)}%，超过了判据允许的 ${((1 - HEAT_SLA) * 100).toFixed(0)}% 降载——这个气温超出了空冷岛的能力。`
      : `当前方案运行 ${dur(sec)}后仍为"${STATE_NAME[on.state] ?? on.state}"，没有走到已处置。`
    : !off ? '当前方案满足处置判据，未选择可关闭的对照机制。'
      : effect === 'better' ? '关闭后部分指标改善，请核对降载保护与业务损失之间的权衡。'
      : effect === 'worse' ? `关掉 ${mechIds.join('、')} 以后结果更差：${diffText(off, on)}。`
        : effect === 'fired' ? `${fired.map((id) => `${id} 动作了 ${on.mech[id].n} 次、成功 ${on.mech[id].ok} 次`).join('，')}，但在这个观察窗口里关掉它最终结论一样。它保住的是过程中的某一段（看下面的过程），不是最终结论——要分出差别，把窗口调短到动作发生的那几分钟再看。`
          : `关掉 ${mechIds.join('、')} 以后结果一样，这几条机制在整个过程里一次都没有动作。要么兜住这条故障的不是它们，要么仿真里没有建这条路径。`;
  return { modeId, mechIds, on, off, pass, effect, why, heat };
}
