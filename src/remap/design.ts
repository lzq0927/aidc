import {
  higherIsBetter,
  isScenarioParam,
  layerOf,
  pathStageOf,
  pathStages,
  readParam,
  type CoreModel,
  type EvidenceState,
  type Measure,
  type MeasureCategory,
  type MeasureLayer,
} from "./model";
import { applyMeasures, assess, createEvaluator } from "./assess";
import { goalEvaluator, goalScores, targetAtScale } from "./requirements";

const enabledIds = (model: CoreModel) =>
  model.measures.filter((m) => m.enabled).map((m) => m.id);
/** 标了“暂不优化”且没有启用的措施：不进入推荐、组合路径和潜力估算。 */
export const isHeld = (measure: Measure) => measure.hold && !measure.enabled;

/** Shapley 精确枚举的上限：2^14 个子集，每个只需一次解析评估。 */
export const exactSubsetLimit = 14;
/** 推荐方案穷举搜索允许的评估次数。 */
const searchBudget = 8000;

function mulberry(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 已启用措施的 Shapley 分摊：对所有加入顺序求平均边际收益。
 * 各措施分摊值之和恰好等于“设计后 − 现状”的可用度提升，且与措施排列顺序无关。
 */
export function shapley(
  model: CoreModel,
  ids: string[] = enabledIds(model),
  /** 始终算作已做的措施：只在 ids 之间分摊“在它们的基础上”的提升。 */
  fixed: readonly string[] = [],
) {
  const n = ids.length,
    evaluate = createEvaluator(model),
    availabilityOf = fixed.length
      ? (active: Set<string>) => evaluate(new Set([...fixed, ...active]))
      : evaluate,
    result = new Map<string, number>(ids.map((id) => [id, 0]));
  if (!n) return { values: result, exact: true };
  if (n <= exactSubsetLimit) {
    const size = 1 << n,
      value = new Float64Array(size);
    for (let mask = 0; mask < size; mask++)
      value[mask] = availabilityOf(
        new Set(ids.filter((_, i) => mask & (1 << i))),
      );
    const factorial = [1];
    for (let i = 1; i <= n; i++) factorial.push(factorial[i - 1] * i);
    for (let mask = 0; mask < size; mask++) {
      let count = 0;
      for (let bits = mask; bits; bits &= bits - 1) count++;
      const weight =
        (factorial[count] * factorial[n - count - 1]) / factorial[n];
      for (let i = 0; i < n; i++)
        if (!(mask & (1 << i)))
          result.set(
            ids[i],
            result.get(ids[i])! +
              weight * (value[mask | (1 << i)] - value[mask]),
          );
    }
    return { values: result, exact: true };
  }
  // 措施过多时改用固定种子的排列抽样，结果可复现。
  const random = mulberry(20261117),
    samples = 800;
  for (let s = 0; s < samples; s++) {
    const order = [...ids];
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const active = new Set<string>();
    let previous = availabilityOf(active);
    for (const id of order) {
      active.add(id);
      const next = availabilityOf(active);
      result.set(id, result.get(id)! + (next - previous) / samples);
      previous = next;
    }
  }
  return { values: result, exact: false };
}

export interface MeasureContribution {
  id: string;
  name: string;
  category: MeasureCategory;
  enabled: boolean;
  evidence: EvidenceState;
  /** 只启用这一项时相对现状的提升。 */
  standalone: number;
  /** 已启用：去掉它损失多少；未启用：加上它再提升多少。 */
  marginal: number;
  /** Shapley 分摊；未启用的措施为 0。 */
  shapley: number;
}

export function contributions(model: CoreModel) {
  const active = enabledIds(model),
    availabilityOf = createEvaluator(model),
    activeSet = new Set(active),
    base = availabilityOf(new Set()),
    designed = availabilityOf(activeSet),
    shares = shapley(model, active);
  const items: MeasureContribution[] = model.measures.map((measure) => {
    const toggled = new Set(activeSet);
    if (measure.enabled) toggled.delete(measure.id);
    else toggled.add(measure.id);
    const other = availabilityOf(toggled);
    return {
      id: measure.id,
      name: measure.name,
      category: measure.category,
      enabled: measure.enabled,
      evidence: measure.evidence,
      standalone: availabilityOf(new Set([measure.id])) - base,
      marginal: measure.enabled ? designed - other : other - designed,
      shapley: shares.values.get(measure.id) ?? 0,
    };
  });
  return { items, exact: shares.exact, base, designed };
}

const evidenceRank: Record<EvidenceState, number> = {
  verified: 0,
  planned: 1,
  assumed: 2,
};

export interface Recommendation {
  /**
   * met：现有设计已达标；tune：不加措施，把已启用措施的参数加码即可达标；
   * add：补充这些措施即可达标；short：措施库用尽仍不达标。
   */
  kind: "met" | "tune" | "add" | "short";
  /** kind 为 tune 时：要调整的参数，以及调整之后的措施清单（可直接作为新方案）。 */
  tune: SweetMove[];
  measures?: Measure[];
  /** 在已启用措施之外建议补充的措施。 */
  add: string[];
  availability: number;
  /** 措施库能达到的最高可用度（逐步加入有提升的措施得到）。 */
  ceiling: number;
  /** 仍差多少可用度（kind 为 short 时大于 0）。 */
  shortfall: number;
  /** 不达标时：全部故障率或全部单次损失还需再降低的比例。 */
  furtherReduction: number;
  /** 已启用但去掉后仍达标的措施。 */
  removable: string[];
  /** 推荐的补充措施是否经穷举确认为数量最少；否则为逐步选取的结果。 */
  minimal: boolean;
  /** 标了“暂不优化”、没有参与搜索的措施。 */
  held: string[];
  /** 在上面这组结果之上，把暂不优化的措施也都做了还能再提升多少。 */
  heldGain: number;
}

/**
 * 给出达标建议。先不加措施：只把已启用措施的参数在计划值上加码（幅度不超过“计划值到理想极限”的一半，
 * 标了“参数不改进”的措施不动），能达标就建议调参数；调参数到不了，再在已启用措施的基础上找需要补充的最少措施。
 * 补充措施时数量相同优先证据更充分的组合，其次优先可用度更高的组合。
 */
export function recommend(model: CoreModel): Recommendation {
  const target = targetAtScale(model, model.scenario.cards),
    availabilityOf = createEvaluator(model),
    // 达标与否看综合得分：系统目标和每个固定域目标都满足时不小于 1。
    score = goalEvaluator(model),
    active = new Set(enabledIds(model)),
    current = availabilityOf(active),
    held = model.measures.filter(isHeld).map((m) => m.id),
    all = new Set(model.measures.filter((m) => !isHeld(m)).map((m) => m.id)),
    ceiling = availabilityOf(all),
    candidates = model.measures.filter((m) => !m.enabled && !m.hold),
    // 暂不优化的措施如果也做，在某一组措施之上还能再提升多少
    heldGainOver = (ids: Iterable<string>) => {
      const set = new Set(ids);
      return held.length
        ? availabilityOf(new Set([...set, ...held])) - availabilityOf(set)
        : 0;
    };
  const removable =
    score(active) >= 1
      ? model.measures
          .filter((m) => {
            if (!m.enabled) return false;
            const rest = new Set(active);
            rest.delete(m.id);
            return score(rest) >= 1;
          })
          .map((m) => m.id)
      : [];
  if (score(active) >= 1)
    return {
      kind: "met",
      add: [],
      availability: current,
      ceiling,
      shortfall: 0,
      furtherReduction: 0,
      removable,
      minimal: true,
      held,
      heldGain: heldGainOver(active),
      tune: [],
    };
  // 先试只调参数：不启用新的措施
  const tuned = sweetRoute(model, 0, { tuneOnly: true });
  if (tuned.reached && tuned.moves.length) {
    const next = { ...model, measures: tuned.measures };
    if (goalEvaluator(next)(new Set(enabledIds(next))) >= 1)
      return {
        kind: "tune",
        add: [],
        availability: tuned.availability,
        ceiling: Math.max(ceiling, tuned.availability),
        shortfall: 0,
        furtherReduction: 0,
        removable: [],
        minimal: false,
        held,
        heldGain: 0,
        tune: tuned.moves,
        measures: tuned.measures,
      };
  }
  const withAdded = (picked: Measure[]) =>
    availabilityOf(new Set([...active, ...picked.map((m) => m.id)]));
  const scoreAdded = (picked: Measure[]) =>
    score(new Set([...active, ...picked.map((m) => m.id)]));
  let best: { ids: string[]; rank: number; availability: number } | null = null;
  // 先按数量从少到多穷举，找到即为“最少补充”；组合数超出预算时改用逐步加入。
  let budget = searchBudget;
  for (let size = 1; size <= candidates.length && !best; size++) {
    let combos = 1;
    for (let i = 0; i < size; i++)
      combos = (combos * (candidates.length - i)) / (i + 1);
    if (combos > budget) break;
    budget -= combos;
    const index = Array.from({ length: size }, (_, i) => i);
    for (;;) {
      const picked = index.map((i) => candidates[i]),
        value = withAdded(picked);
      if (scoreAdded(picked) >= 1) {
        const rank = picked.reduce(
          (sum, m) => sum + evidenceRank[m.evidence],
          0,
        );
        if (
          !best ||
          rank < best.rank ||
          (rank === best.rank && value > best.availability)
        )
          best = { ids: picked.map((m) => m.id), rank, availability: value };
      }
      let at = size - 1;
      while (at >= 0 && index[at] === candidates.length - size + at) at--;
      if (at < 0) break;
      index[at]++;
      for (let k = at + 1; k < size; k++) index[k] = index[k - 1] + 1;
    }
  }
  const minimal = !!best;
  let reach: Measure[] = [];
  if (!best) {
    // 逐步加入边际收益最大的措施；有些措施带代价，所以只在确有提升时加入。
    let value = score(active);
    for (;;) {
      let pick: { measure: Measure; value: number } | null = null;
      for (const measure of candidates) {
        if (reach.includes(measure)) continue;
        const next = scoreAdded([...reach, measure]);
        if (!pick || next > pick.value) pick = { measure, value: next };
      }
      if (!pick || pick.value <= value + 1e-12) break;
      reach.push(pick.measure);
      value = pick.value;
      if (value >= 1) break;
    }
    if (value >= 1) {
      // 达标后剔除去掉也不影响达标的项。
      for (const measure of [...reach].reverse()) {
        const fewer = reach.filter((m) => m !== measure);
        if (scoreAdded(fewer) >= 1) reach = fewer;
      }
      best = {
        ids: reach.map((m) => m.id),
        rank: 0,
        availability: withAdded(reach),
      };
    }
  }
  if (best)
    return {
      kind: "add",
      add: best.ids,
      availability: best.availability,
      ceiling: Math.max(ceiling, best.availability),
      shortfall: 0,
      furtherReduction: 0,
      removable: [],
      minimal,
      held,
      heldGain: heldGainOver([...active, ...best.ids]),
      tune: [],
    };
  const reachIds = new Set([...active, ...reach.map((m) => m.id)]),
    full = assess(model, applyMeasures(model, reachIds)).system,
    allowed = (1 - full.overhead) / target - 1;
  return {
    kind: "short",
    add: reach.map((m) => m.id),
    availability: full.availability,
    ceiling: full.availability,
    shortfall: Math.max(0, target - full.availability),
    furtherReduction:
      full.load > 0 ? Math.min(1, Math.max(0, 1 - allowed / full.load)) : 0,
    removable: [],
    minimal: false,
    held,
    heldGain: heldGainOver(reachIds),
    tune: [],
  };
}

/**
 * 参数反推：其余措施保持不变，求某项措施的某个参数取多少才能刚好达标。
 * 可用度对每个参数单调，用二分法求解；返回 null 表示把该参数做到极限也不够。
 */
export function solveEffect(
  model: CoreModel,
  measureId: string,
  effectIndex = 0,
): { value: number; reachable: boolean } | null {
  const measure = model.measures.find((m) => m.id === measureId),
    effect = measure?.effects[effectIndex];
  if (!measure || !effect) return null;
  // 综合得分不小于 1 即系统目标和各固定域目标都满足。
  const target = 1;
  const evaluate = (value: number) => {
    const trial: CoreModel = {
      ...model,
      measures: model.measures.map((m) =>
        m.id === measureId
          ? {
              ...m,
              enabled: true,
              effects: m.effects.map((e, i) =>
                i === effectIndex ? { ...e, value } : e,
              ),
            }
          : m,
      ),
    };
    return goalEvaluator(trial)(
      new Set(trial.measures.filter((m) => m.enabled).map((m) => m.id)),
    );
  };
  // 比例降低、绝对节省和越大越好的参数取大值，其余目标值越小越好。
  const best =
    effect.op === "subtract"
      ? largestBase(model, measure, effect.param)
      : effect.op === "reduce" || higherIsBetter(effect.param)
        ? 1
        : 0;
  if (evaluate(best) < target) return { value: best, reachable: false };
  if (evaluate(effect.value) >= target)
    return { value: effect.value, reachable: true };
  let good = best,
    bad = effect.value;
  for (let i = 0; i < 60; i++) {
    const middle = (good + bad) / 2;
    if (evaluate(middle) >= target) good = middle;
    else bad = middle;
  }
  return { value: good, reachable: true };
}

/** 措施作用对象里某个参数的最大现值：绝对节省最多只能省到这么多。 */
const largestBase = (
  model: CoreModel,
  measure: Measure,
  param: Measure["effects"][number]["param"],
) =>
  isScenarioParam(param)
    ? model.scenario[param]
    : Math.max(
        0,
        ...model.modes
          .filter((mode) => measure.modeIds.includes(mode.id))
          .map((mode) => readParam(mode, param)),
      );
/**
 * 措施主要参数的理想极限：按比例降低的做到 100%，绝对节省的省掉全部现值，
 * 越大越好的做到 1，其余做到 0。
 */
const limitOf = (model: CoreModel, measure: Measure) => {
  const effect = measure.effects[0];
  return effect.op === "subtract"
    ? largestBase(model, measure, effect.param)
    : effect.op === "reduce" || higherIsBetter(effect.param)
      ? 1
      : 0;
};
/** 措施主要参数的现值：作用对象里离极限最远的那个，作为“改进程度”的起点。 */
function startOf(model: CoreModel, measure: Measure) {
  const effect = measure.effects[0];
  if (effect.op === "reduce" || effect.op === "subtract") return 0;
  if (isScenarioParam(effect.param)) return model.scenario[effect.param];
  const param = effect.param,
    values = model.modes
      .filter((mode) => measure.modeIds.includes(mode.id))
      .map((mode) => readParam(mode, param));
  if (!values.length) return effect.value;
  return higherIsBetter(param) ? Math.min(...values) : Math.max(...values);
}

export interface DoseResponse {
  id: string;
  name: string;
  /** 计划取值相当于走到了多大的改进程度（0–1）。 */
  planned: number;
  /** 计划取值下相对“不做这项措施”的可用度提升。 */
  plannedGain: number;
  points: Array<{
    /** 改进程度：0 为现状，1 为理想极限。 */
    degree: number;
    /** 这一程度下主要参数的取值。 */
    value: number;
    /** 相对“不做这项措施”的可用度提升。 */
    gain: number;
  }>;
}
/**
 * 改进程度—收益曲线：把一项措施从“不做”（0）逐步推到主要参数的理想极限（1），
 * 其余措施保持当前的启用状态，看系统可用度提升多少。
 * 计划点之前，措施的全部参数按同一比例从现状走向计划值；计划点之后，主要参数（第一项
 * 参数变化）继续走向极限，其余参数停在计划值。“增加”类的代价项不作为主要参数。
 */
export function doseResponse(
  model: CoreModel,
  measureId: string,
  steps = 10,
): DoseResponse | null {
  const measure = model.measures.find((m) => m.id === measureId);
  if (!measure || measure.effects[0].op === "add") return null;
  const start = startOf(model, measure),
    limit = limitOf(model, measure),
    span = limit - start;
  if (Math.abs(span) < 1e-15) return null;
  const others = new Set(
    model.measures
      .filter((m) => m.enabled && m.id !== measureId)
      .map((m) => m.id),
  );
  const without = createEvaluator(model)(others),
    withMeasure = new Set([...others, measureId]),
    trial = (change: Partial<Measure>): CoreModel => ({
      ...model,
      measures: model.measures.map((m) =>
        m.id === measureId ? { ...m, ...change } : m,
      ),
    });
  const planned = Math.min(
    1,
    Math.max(0, (measure.effects[0].value - start) / span),
  );
  const gainAt = (degree: number) => {
    if (degree <= 0) return 0;
    const scaled =
      degree < planned
        ? // 还没做到计划：全部参数按同一比例打折
          trial({
            applicability: measure.applicability * (degree / planned),
          })
        : trial({
            effects: measure.effects.map((e, i) =>
              i === 0 ? { ...e, value: start + degree * span } : e,
            ),
          });
    return createEvaluator(scaled)(withMeasure) - without;
  };
  return {
    id: measure.id,
    name: measure.name,
    planned,
    plannedGain: createEvaluator(model)(withMeasure) - without,
    points: Array.from({ length: steps + 1 }, (_, i) => {
      const degree = i / steps;
      return { degree, value: start + degree * span, gain: gainAt(degree) };
    }),
  };
}

export interface EffectSweep {
  param: Measure["effects"][number]["param"];
  op: Measure["effects"][number]["op"];
  /** 扫描起点（不改这个参数时的取值）与理想极限。 */
  start: number;
  limit: number;
  /** 计划取值，以及计划取值下的系统可用度。 */
  planned: number;
  plannedAvailability: number;
  /** 不做这项措施时的系统可用度。 */
  without: number;
  points: Array<{ value: number; availability: number }>;
}
/**
 * 单个参数的取值—收益曲线：措施的其余参数停在计划值、其余措施保持当前启用状态，
 * 把这一个参数从“不改”一路推到理想极限，逐点给出系统可用度。
 * “增加”类的代价项没有极限，扫到计划值的两倍。
 */
export function effectSweep(
  model: CoreModel,
  measureId: string,
  effectIndex = 0,
  steps = 20,
): EffectSweep | null {
  const measure = model.measures.find((m) => m.id === measureId),
    effect = measure?.effects[effectIndex];
  if (!measure || !effect) return null;
  const { param, op } = effect,
    values = isScenarioParam(param)
      ? [model.scenario[param]]
      : model.modes
          .filter((mode) => measure.modeIds.includes(mode.id))
          .map((mode) => readParam(mode, param)),
    start =
      op !== "set" || !values.length
        ? op === "set"
          ? effect.value
          : 0
        : higherIsBetter(param)
          ? Math.min(...values)
          : Math.max(...values),
    limit =
      op === "add"
        ? Math.max(effect.value * 2, 1e-6)
        : op === "subtract"
          ? largestBase(model, measure, param)
          : op === "reduce" || higherIsBetter(param)
            ? 1
            : 0;
  if (Math.abs(limit - start) < 1e-15) return null;
  const others = model.measures
      .filter((m) => m.enabled && m.id !== measureId)
      .map((m) => m.id),
    active = new Set([...others, measureId]),
    at = (value: number) =>
      createEvaluator({
        ...model,
        measures: model.measures.map((m) =>
          m.id === measureId
            ? {
                ...m,
                effects: m.effects.map((e, i) =>
                  i === effectIndex ? { ...e, value } : e,
                ),
              }
            : m,
        ),
      })(active);
  return {
    param,
    op,
    start,
    limit,
    planned: effect.value,
    plannedAvailability: at(effect.value),
    without: createEvaluator(model)(new Set(others)),
    points: Array.from({ length: steps + 1 }, (_, i) => {
      const value = start + (i / steps) * (limit - start);
      return { value, availability: at(value) };
    }),
  };
}

export type PathOrder = "gain" | "layer" | "equal";
export interface PathStep {
  id: string;
  name: string;
  category: MeasureCategory;
  /** 加入这一项带来的提升。 */
  gain: number;
  /** 只做这一项（其余都不做）时的提升。 */
  standalone: number;
  /** 加入后的系统可用度。 */
  availability: number;
  /** 当前设计里是否已启用。 */
  enabled: boolean;
  /**
   * 与这一步的收益关系最大的前序措施。
   * overlap：有它在，这一步的收益变小（两者省的是同一段损失）；
   * boost：有它在，这一步的收益变大（它让更多故障走到这一步改进的环节，或削掉了别的损失）。
   * gainWithout 是把它从前序措施里拿掉后，这一步能带来的提升。
   */
  partner: {
    id: string;
    name: string;
    kind: "overlap" | "boost";
    gainWithout: number;
  } | null;
}
/**
 * 组合收益路径：从现状出发，每一步加入“在已选措施基础上提升最大”的那一项。
 * 排在前面的就是考虑了相互重叠之后最值得先做的措施；没有提升的不再加入（complete 为真时除外）。
 * 标了“暂不优化”的措施不参与排序。
 */
export function priorityPath(
  model: CoreModel,
  limit = 30,
  /** 只在这些措施里排序（如只看已启用的措施）；不给则用措施库里全部参与设计的措施。 */
  only?: ReadonlySet<string>,
  /**
   * gain：所有措施放在一起，每一步取提升最大的；
   * layer：先把组件级措施（升 MTBF）排完，再排系统级措施（降 MTTR、减少备卡冗余），各自内部仍按提升大小。
   * equal：同样分两段，但段内不分先后——这一段的提升按 Shapley 值分摊给段内各项（对所有先后顺序取平均），
   *   系统级那一段在组件级全部做完的基础上分摊；各项相加等于这一段的提升，列出的顺序按分摊值从大到小。
   *   只改检查点公共开销的措施（见 pathStageOf）另成第三段，在前两段全部做完的基础上算。
   */
  order: PathOrder = "gain",
  /**
   * 为真时把没有提升的措施也排进去（排在它那一段的最后）：路径的终点就是这组措施全做的结果，
   * 列出来的措施与给定的那一组一一对应。
   */
  complete = false,
) {
  const evaluate = createEvaluator(model),
    chosen = new Set<string>(),
    base = evaluate(chosen),
    steps: PathStep[] = [],
    pool = model.measures.filter((m) => (only ? only.has(m.id) : !isHeld(m))),
    stages: MeasureLayer[][] =
      order === "layer"
        ? [["component"], ["system"]]
        : [["component", "system"]];
  if (order === "equal") {
    const done: string[] = [];
    let level = base;
    for (const stage of pathStages) {
      const group = pool.filter((m) => pathStageOf(m) === stage),
        ids = group.map((m) => m.id),
        share = shapley(model, ids, done).values;
      for (const measure of [...group].sort(
        (a, b) => share.get(b.id)! - share.get(a.id)!,
      )) {
        const gain = share.get(measure.id)!;
        level += gain;
        steps.push({
          id: measure.id,
          name: measure.name,
          category: measure.category,
          gain,
          standalone: evaluate(new Set([measure.id])) - base,
          availability: level,
          enabled: measure.enabled,
          partner: null,
        });
      }
      done.push(...ids);
    }
    return {
      base,
      steps,
      // 段内不分先后，没有“做到第几项达标”
      reachedAt: null,
      held: model.measures.filter(isHeld).map((m) => m.id),
    };
  }
  let current = base,
    stage = 0;
  while (steps.length < limit && stage < stages.length) {
    let pick: { measure: Measure; value: number } | null = null;
    for (const measure of pool) {
      if (chosen.has(measure.id)) continue;
      if (!stages[stage].includes(layerOf(measure.category))) continue;
      chosen.add(measure.id);
      const value = evaluate(chosen);
      chosen.delete(measure.id);
      if (!pick || value > pick.value) pick = { measure, value };
    }
    // 这一段里没有还能提升的措施了：进入下一段
    if (!pick || (!complete && pick.value <= current + 1e-9)) {
      stage++;
      continue;
    }
    const gain = pick.value - current,
      standalone = evaluate(new Set([pick.measure.id])) - base;
    // 单独做与排在这一步的收益差得明显时，找出造成差别最大的那项前序措施
    let partner: PathStep["partner"] = null;
    const shift = gain - standalone;
    if (Math.abs(shift) > Math.max(0.001, 0.1 * Math.abs(standalone))) {
      for (const earlier of steps) {
        const rest = new Set(chosen);
        rest.delete(earlier.id);
        const before = evaluate(rest);
        rest.add(pick.measure.id);
        const gainWithout = evaluate(rest) - before,
          // 拿掉它之后收益往“单独做”的方向回去多少
          explained = shift < 0 ? gainWithout - gain : gain - gainWithout;
        if (
          explained > 1e-9 &&
          (!partner ||
            explained >
              (shift < 0
                ? partner.gainWithout - gain
                : gain - partner.gainWithout))
        )
          partner = {
            id: earlier.id,
            name: earlier.name,
            kind: shift < 0 ? "overlap" : "boost",
            gainWithout,
          };
      }
    }
    chosen.add(pick.measure.id);
    steps.push({
      id: pick.measure.id,
      name: pick.measure.name,
      category: pick.measure.category,
      gain,
      standalone,
      availability: pick.value,
      enabled: pick.measure.enabled,
      partner,
    });
    current = pick.value;
  }
  // 达标看综合得分：系统目标和各固定域目标都满足。
  const score = goalEvaluator(model),
    picked = new Set<string>(),
    reached = steps.findIndex((step) => {
      picked.add(step.id);
      return score(picked) >= 1;
    });
  return {
    base,
    steps,
    reachedAt: reached < 0 ? null : reached + 1,
    held: model.measures.filter(isHeld).map((m) => m.id),
  };
}

/**
 * “至少做到什么程度”：在给定的一组措施里，其余各项按计划做足，
 * 求某一项最少要兑现计划的百分之几，系统才刚好达标。
 * 返回 0 表示这一项可以不做，1 表示必须做足；整组做足也不达标时返回 null。
 */
export function minimumDegrees(model: CoreModel, ids: string[]) {
  // 达标看综合得分：系统目标和各固定域目标都满足时不小于 1。
  const target = 1,
    set = new Set(ids),
    result = new Map<string, number | null>();
  const full = goalEvaluator(model)(set);
  for (const id of ids) {
    if (full < target) {
      result.set(id, null);
      continue;
    }
    const scaled = (share: number) =>
      goalEvaluator({
        ...model,
        measures: model.measures.map((m) =>
          m.id === id ? { ...m, applicability: m.applicability * share } : m,
        ),
      })(set);
    if (scaled(0) >= target) {
      result.set(id, 0);
      continue;
    }
    let low = 0,
      high = 1;
    for (let i = 0; i < 40; i++) {
      const middle = (low + high) / 2;
      if (scaled(middle) >= target) high = middle;
      else low = middle;
    }
    result.set(id, high);
  }
  return result;
}

/** 去掉后可用度下降不到这么多的，视为去掉也没有影响（0.05 个百分点，即一位小数下看不出来）。 */
export const NEGLIGIBLE_DROP = 0.0005;
/**
 * 默认的稳健余量（1 个百分点）：方案的均值要高出目标这么多，才算留足了窗口间波动的余地。
 * 设计甜点在没有仿真结果时用它，“哪些必须做”固定用它。
 */
export const ROBUST_MARGIN = 0.01;
/** 稳健目标 = 目标 + 稳健余量。 */
export const robustTarget = (target: number, margin = ROBUST_MARGIN) =>
  Math.min(0.999999, target + margin);
export type Necessity = {
  id: string;
  /** 只去掉这一项、其余照做时的系统可用度。 */
  without: number;
  /** 去掉这一项后系统可用度下降多少。 */
  drop: number;
  /** 是否必须做。 */
  must: boolean;
  /**
   * 判断依据：target 去掉后跌破目标；robust 去掉后仍达标，但留不足稳健余量；
   * gap 方案本身未达标、没有余量，去掉后差距拉大；margin 去掉后仍留有稳健余量；none 去掉后几乎不变。
   */
  reason: "target" | "robust" | "gap" | "margin" | "none";
};
/**
 * 哪些措施必须做：逐项“只去掉这一项、其余照做”重新评估，对照稳健目标（目标 + 稳健余量）判断。
 * - 这组措施做足能达标（系统目标和各固定域目标都满足）：去掉后不再达标的必须做；
 *   去掉后仍达标、但到不了稳健目标的也必须做；仍在稳健目标之上的是余量。
 *   方案本身就没有多出稳健目标的余量时，去掉后下降不到 0.05 个百分点的不算。
 * - 这组措施做足也不达标：方案本身没有余量，去掉后会让系统可用度下降或让原本达标的固定域不再达标的都必须做，
 *   下降不到 0.05 个百分点的不算。
 */
export function necessity(
  model: CoreModel,
  ids: string[],
  margin = ROBUST_MARGIN,
): Necessity[] {
  const scores = goalScores(model),
    system = createEvaluator(model),
    set = new Set(ids),
    full = system(set),
    fullScores = scores(set),
    met = fullScores.system >= 1 && fullScores.domains >= 1,
    robust = robustTarget(targetAtScale(model, model.scenario.cards), margin);
  return ids.map((id) => {
    const rest = new Set(set);
    rest.delete(id);
    const without = system(rest),
      drop = full - without,
      restScores = scores(rest);
    if (met) {
      if (restScores.system < 1 || restScores.domains < 1)
        return { id, without, drop, must: true, reason: "target" };
      // 方案高于稳健目标：去掉后还在稳健目标之上的才是余量
      if (full >= robust)
        return without < robust
          ? { id, without, drop, must: true, reason: "robust" }
          : { id, without, drop, must: false, reason: "margin" };
      // 方案达标但没有多出稳健目标的余量：去掉后会下降的都必须做
      return drop >= NEGLIGIBLE_DROP
        ? { id, without, drop, must: true, reason: "robust" }
        : { id, without, drop, must: false, reason: "none" };
    }
    const must =
      drop >= NEGLIGIBLE_DROP ||
      (fullScores.domains >= 1 && restScores.domains < 1);
    return { id, without, drop, must, reason: must ? "gap" : "none" };
  });
}

/**
 * 两个方向各能补多少：只启用措施库里全部组件级措施、只启用全部系统级措施、或两边都启用时，
 * 每个模块的损失负荷相对现状能降低多少（0–1）。用来判断差距该优先从哪边补。
 * 标了“暂不优化”的措施不计入。
 */
export function layerPotential(model: CoreModel) {
  const loadsWith = (ids: string[]) =>
      new Map(
        assess(model, applyMeasures(model, new Set(ids))).modules.map((m) => [
          m.id,
          m.load,
        ]),
      ),
    idsOf = (layer: MeasureLayer) =>
      model.measures
        .filter((m) => layerOf(m.category) === layer && !isHeld(m))
        .map((m) => m.id),
    base = loadsWith([]),
    component = loadsWith(idsOf("component")),
    system = loadsWith(idsOf("system")),
    both = loadsWith([...idsOf("component"), ...idsOf("system")]),
    cut = (after: number | undefined, before: number) =>
      before > 0 ? Math.max(0, 1 - (after ?? before) / before) : 0;
  return new Map(
    [...base].map(([id, load]) => [
      id,
      {
        component: cut(component.get(id), load),
        system: cut(system.get(id), load),
        both: cut(both.get(id), load),
      },
    ]),
  );
}

export interface ShapleyInteraction {
  a: string;
  b: string;
  /**
   * Shapley 交互指数：两项措施放在一起，比各自单独的边际贡献之和多（正，互补）
   * 或少（负，重叠）多少可用度；对其余措施的各种组合取 Shapley 权重的平均。
   */
  value: number;
}
/**
 * 已启用措施两两之间的相互作用。负值说明两项省的是同一段损失（重叠），
 * 正值说明一项让另一项更有用（互补，例如弹性恢复之后才走得到的 CKPT 回滚优化）。
 * 措施超过精确枚举上限时不计算。
 */
export function shapleyInteractions(
  model: CoreModel,
  ids: string[] = enabledIds(model),
): { pairs: ShapleyInteraction[]; exact: boolean } {
  const n = ids.length;
  if (n < 2) return { pairs: [], exact: true };
  if (n > exactSubsetLimit) return { pairs: [], exact: false };
  const availabilityOf = createEvaluator(model),
    size = 1 << n,
    value = new Float64Array(size);
  for (let mask = 0; mask < size; mask++)
    value[mask] = availabilityOf(
      new Set(ids.filter((_, i) => mask & (1 << i))),
    );
  const factorial = [1];
  for (let i = 1; i <= n; i++) factorial.push(factorial[i - 1] * i);
  const pairs: ShapleyInteraction[] = [];
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const both = (1 << i) | (1 << j);
      let total = 0;
      for (let mask = 0; mask < size; mask++) {
        if (mask & both) continue;
        let count = 0;
        for (let bits = mask; bits; bits &= bits - 1) count++;
        total +=
          ((factorial[count] * factorial[n - count - 2]) / factorial[n - 1]) *
          (value[mask | both] -
            value[mask | (1 << i)] -
            value[mask | (1 << j)] +
            value[mask]);
      }
      pairs.push({ a: ids[i], b: ids[j], value: total });
    }
  return {
    pairs: pairs.sort((x, y) => Math.abs(y.value) - Math.abs(x.value)),
    exact: true,
  };
}

export interface SweetSpot {
  id: string;
  name: string;
  category: MeasureCategory;
  param: Measure["effects"][number]["param"];
  op: Measure["effects"][number]["op"];
  /** 参数的起点（不改时的取值）、理想极限和计划取值。 */
  start: number;
  limit: number;
  planned: number;
  /** 计划取值相当于走了多少改进程度（0 = 不改，1 = 理想极限）。 */
  plannedDegree: number;
  /** 做到理想极限时的系统可用度。 */
  limitAvailability: number;
  /**
   * 达标线：其余措施按计划，这个参数至少做到多少，系统刚好达到目标。
   * null 表示做到极限也不够。
   */
  floor: number | null;
  floorDegree: number | null;
  /** 甜点（稳健线）：其余措施按计划，这个参数做到多少，系统达到“目标 + 稳健余量”。 */
  sweet: number | null;
  sweetDegree: number | null;
  /**
   * 计划相对甜点的位置：
   * unreachable 做到极限也到不了目标；short 低于达标线；thin 达标但余量不足；
   * sweet 在甜点上；ample 高于甜点，可以放宽。
   */
  position: "unreachable" | "short" | "thin" | "sweet" | "ample";
  /** 在计划的基础上再往极限推进 10% 的改进程度，系统可用度提升多少。 */
  marginal: number;
  /** 从计划往回退 10% 的改进程度，系统可用度损失多少。 */
  backoff: number;
}
/**
 * 设计甜点：每项已启用措施的主要参数做到哪里合适。
 * 其余措施保持计划值，把这一个参数从“不改”推到理想极限：刚好达到目标的位置是达标线，
 * 达到“目标 + 稳健余量”的位置是甜点；计划低于达标线是欠设计，明显高于甜点则可以放宽。
 * 各参数的甜点是在“其余按计划”下分别算的，几项同时放宽时不能各自都取甜点；
 * 整体能打几折由 jointSweet 给出。
 */
export function sweetSpots(model: CoreModel, margin = 0.01): SweetSpot[] {
  const target = targetAtScale(model, model.scenario.cards),
    robust = Math.min(0.999999, target + margin),
    active = new Set(enabledIds(model));
  return model.measures.flatMap((measure): SweetSpot[] => {
    const effect = measure.effects[0];
    if (!measure.enabled || effect.op === "add") return [];
    const sweep = effectSweep(model, measure.id, 0, 1);
    if (!sweep) return [];
    const { start, limit } = sweep,
      span = limit - start,
      at = (degree: number) =>
        createEvaluator({
          ...model,
          measures: model.measures.map((m) =>
            m.id === measure.id
              ? {
                  ...m,
                  effects: m.effects.map((e, i) =>
                    i === 0 ? { ...e, value: start + degree * span } : e,
                  ),
                }
              : m,
          ),
        })(active),
      plannedDegree = Math.min(1, Math.max(0, (effect.value - start) / span)),
      full = at(1),
      // 可用度随改进程度单调上升：二分求刚好达到某个水平的改进程度
      degreeFor = (level: number) => {
        if (full < level) return null;
        if (at(0) >= level) return 0;
        let low = 0,
          high = 1;
        for (let i = 0; i < 40; i++) {
          const middle = (low + high) / 2;
          if (at(middle) >= level) high = middle;
          else low = middle;
        }
        return high;
      },
      floorDegree = degreeFor(target),
      sweetDegree = degreeFor(robust),
      now = at(plannedDegree),
      tolerance = 0.02;
    return [
      {
        id: measure.id,
        name: measure.name,
        category: measure.category,
        param: effect.param,
        op: effect.op,
        start,
        limit,
        planned: effect.value,
        plannedDegree,
        limitAvailability: full,
        floor: floorDegree === null ? null : start + floorDegree * span,
        floorDegree,
        sweet: sweetDegree === null ? null : start + sweetDegree * span,
        sweetDegree,
        position:
          floorDegree === null
            ? "unreachable"
            : plannedDegree < floorDegree - 1e-9
              ? "short"
              : sweetDegree === null || plannedDegree < sweetDegree - tolerance
                ? "thin"
                : plannedDegree <= sweetDegree + tolerance
                  ? "sweet"
                  : "ample",
        marginal: at(Math.min(1, plannedDegree + 0.1)) - now,
        backoff: now - at(Math.max(0, plannedDegree - 0.1)),
      },
    ];
  });
}

/**
 * 整体甜点：把全部已启用措施的效果同时打折（适用比例统一乘以 s），
 * 系统刚好达到目标、达到“目标 + 稳健余量”时的 s。s 越小，方案整体的余量越大；
 * null 表示全部做足也到不了那个水平。
 */
export function jointSweet(model: CoreModel, margin = 0.01) {
  const target = targetAtScale(model, model.scenario.cards),
    active = new Set(enabledIds(model)),
    at = (share: number) =>
      createEvaluator({
        ...model,
        measures: model.measures.map((m) =>
          m.enabled ? { ...m, applicability: m.applicability * share } : m,
        ),
      })(active),
    scaleFor = (level: number) => {
      if (at(1) < level) return null;
      if (at(0) >= level) return 0;
      let low = 0,
        high = 1;
      for (let i = 0; i < 40; i++) {
        const middle = (low + high) / 2;
        if (at(middle) >= level) high = middle;
        else low = middle;
      }
      return high;
    };
  return {
    target,
    robust: Math.min(0.999999, target + margin),
    availability: at(1),
    floor: scaleFor(target),
    sweet: scaleFor(Math.min(0.999999, target + margin)),
  };
}

export interface SweetMove {
  /**
   * add：启用措施库里的一项；release：解除“暂不优化”并启用；tighten：把已启用措施的一个参数再往极限推；
   * remove：去掉一项；relax：把一个参数往现状放宽。
   */
  kind: "add" | "release" | "tighten" | "remove" | "relax";
  id: string;
  name: string;
  category: MeasureCategory;
  effectIndex?: number;
  param?: Measure["effects"][number]["param"];
  op?: Measure["effects"][number]["op"];
  from?: number;
  to?: number;
  /** 这一项动作带来的系统可用度变化：上行为正，下行为负或零。 */
  gain: number;
}
export interface SweetRoute {
  /** up：还没到稳健目标，往上补；down：高出稳健目标，可以往回收；hold：正好在甜点上。 */
  direction: "up" | "down" | "hold";
  target: number;
  robust: number;
  /** 当前方案的系统可用度，以及走完路线之后的系统可用度。 */
  from: number;
  availability: number;
  /** 路线终点是否达到（上行）或仍保持（下行）稳健目标。 */
  reached: boolean;
  moves: SweetMove[];
  /** 路线里是否用到了原本“暂不优化”的措施。 */
  usesHeld: boolean;
  /** 走完路线之后的措施清单（启用状态和参数取值），可以直接作为新的方案。 */
  measures: Measure[];
}

/** 措施某个参数的“不改”起点和理想极限；代价项和没有改进空间的参数返回 null。 */
function effectRange(model: CoreModel, measure: Measure, index: number) {
  const effect = measure.effects[index];
  if (!effect || effect.op === "add") return null;
  const { param, op } = effect,
    values = isScenarioParam(param)
      ? [model.scenario[param]]
      : model.modes
          .filter((mode) => measure.modeIds.includes(mode.id))
          .map((mode) => readParam(mode, param)),
    start =
      op !== "set"
        ? 0
        : !values.length
          ? effect.value
          : higherIsBetter(param)
            ? Math.min(...values)
            : Math.max(...values),
    limit =
      op === "subtract"
        ? largestBase(model, measure, param)
        : op === "reduce" || higherIsBetter(param)
          ? 1
          : 0;
  return Math.abs(limit - start) < 1e-15 ? null : { start, limit };
}

/**
 * 走到设计甜点的路线。甜点 = 目标 + 稳健余量。
 *
 * 还没到甜点时（上行）：先不加措施，只把已启用措施的参数加码——每一步把提升最大的那个参数
 * 往理想极限再推 10%，直到到达甜点；最后一步按需要的幅度截断，再往更严的方向取整到好读的刻度。
 * 参数不会一路推到“耗时为 0”这样的理想极限：措施写了“最多做到多少”（effect.cap）的按它来，
 * 没写的最多在计划值的基础上再走完“计划值到理想极限”这段的 stretch 比例（默认一半）；在方案里但标了“参数不改进”的措施不动。
 * 只调参数到不了时，每一步改在“启用一项措施”和“加码一个参数”里选提升最大的动作；
 * 还到不了，才把没启用的“暂不优化”措施放进候选。options.tuneOnly 为真时只走第一种。
 *
 * 高出甜点时（下行）：先去掉“去掉后仍在甜点之上”的措施（去掉反而更高的先去，
 * 其余先去证据最弱的），再按放宽到底损失从小到大，把参数逐个往现状放宽，直到余量刚好用完。
 *
 * 两个方向都把“往极限走 10%”当作同样的一步，没有计入各参数实际的实现成本；
 * 结果是一条可行路线，不是唯一解。
 */
export function sweetRoute(
  model: CoreModel,
  margin = 0.01,
  options: { stretch?: number; tuneOnly?: boolean } = {},
): SweetRoute {
  const stretch = Math.min(1, Math.max(0, options.stretch ?? 0.5)),
    tuneOnly = options.tuneOnly ?? false,
    target = targetAtScale(model, model.scenario.cards),
    robust = Math.min(0.999999, target + margin),
    copy = (list: Measure[]) =>
      list.map((m) => ({ ...m, effects: m.effects.map((e) => ({ ...e })) })),
    evaluate = (list: Measure[]) =>
      createEvaluator({ ...model, measures: list })(
        new Set(list.filter((m) => m.enabled).map((m) => m.id)),
      ),
    ranges = new Map(
      model.measures.map((m) => [
        m.id,
        m.effects.map((_, i) => effectRange(model, m, i)),
      ]),
    ),
    degreeOf = (measure: Measure, index: number) => {
      const range = ranges.get(measure.id)![index]!;
      return Math.min(
        1,
        Math.max(
          0,
          (measure.effects[index].value - range.start) /
            (range.limit - range.start),
        ),
      );
    },
    valueAt = (measure: Measure, index: number, degree: number) => {
      const range = ranges.get(measure.id)![index]!;
      return range.start + degree * (range.limit - range.start);
    },
    withValue = (
      list: Measure[],
      id: string,
      index: number,
      value: number,
    ): Measure[] =>
      list.map((m) =>
        m.id === id
          ? {
              ...m,
              effects: m.effects.map((e, i) =>
                i === index ? { ...e, value } : e,
              ),
            }
          : m,
      ),
    // 每个参数的加码上限：措施自己写了“最多做到多少”的按它来（stretch 为 0 即不加码时除外）；
    // 没写的在计划值的基础上，最多再走完“计划值到理想极限”这段的 stretch 比例
    caps = new Map(
      model.measures.map((m) => [
        m.id,
        m.effects.map((effect, i) => {
          const range = ranges.get(m.id)![i];
          if (!range) return 0;
          const planned = degreeOf(m, i);
          if (effect.cap !== undefined && stretch > 0)
            return Math.max(
              planned,
              Math.min(
                1,
                (effect.cap - range.start) / (range.limit - range.start),
              ),
            );
          return planned + stretch * (1 - planned);
        }),
      ]),
    ),
    from = evaluate(model.measures),
    tolerance = 1e-9;

  /** 记一笔动作：同一措施同一参数的多步合并成一行。 */
  const note = (moves: SweetMove[], move: SweetMove) => {
    const found = moves.find(
      (m) =>
        m.kind === move.kind &&
        m.id === move.id &&
        m.effectIndex === move.effectIndex,
    );
    if (found) {
      found.to = move.to;
      found.gain += move.gain;
    } else moves.push(move);
  };

  /** 把最后一步的取值往更严的方向取整到好读的刻度，不越过加码上限。 */
  const snap = (measure: Measure, index: number, value: number) => {
    const range = ranges.get(measure.id)![index]!,
      effect = measure.effects[index],
      stricter = range.limit > range.start ? 1 : -1,
      hours = effect.param.endsWith("ours"),
      step =
        effect.op === "reduce" && value < 0.9
          ? 0.05
          : effect.op === "reduce" || !(hours || effect.param === "fit")
            ? // 公共开销这类本身就很小的比例：按万分之零点五取整，否则一步就取到了上限
              value < 0.01
              ? 0.00005
              : 0.005
            : hours
              ? value >= 1
                ? 0.25
                : value >= 1 / 6
                  ? 1 / 60
                  : 5 / 3600
              : value >= 10
                ? 1
                : 0.1,
      rounded =
        (stricter > 0
          ? Math.ceil(value / step - 1e-9)
          : Math.floor(value / step + 1e-9)) * step,
      cap = valueAt(measure, index, caps.get(measure.id)![index]);
    return stricter > 0 ? Math.min(rounded, cap) : Math.max(rounded, cap);
  };

  function climb(allowHeld: boolean, level: number, allowAdd = true) {
    let list = copy(model.measures),
      current = from;
    const moves: SweetMove[] = [],
      held = new Set(model.measures.filter(isHeld).map((m) => m.id)),
      released: SweetMove[] = [];
    // “暂不优化”的措施按计划值往往等于现状，单看启用没有收益：
    // 先把它们放进方案，后面它的参数被加码、或启用本身有收益时才记入路线
    if (allowHeld)
      for (const measure of model.measures.filter(isHeld)) {
        const next = list.map((m) =>
            m.id === measure.id ? { ...m, enabled: true, hold: false } : m,
          ),
          value = evaluate(next);
        if (value < current - 1e-9) continue;
        released.push({
          kind: "release",
          id: measure.id,
          name: measure.name,
          category: measure.category,
          gain: value - current,
        });
        list = next;
        current = value;
      }
    for (let round = 0; round < 400 && current < level - tolerance; round++) {
      let best: {
        list: Measure[];
        value: number;
        move: SweetMove;
        tighten?: { id: string; index: number; degree: number; cap: number };
      } | null = null;
      const consider = (candidate: NonNullable<typeof best>) => {
        if (!best || candidate.value > best.value) best = candidate;
      };
      for (const measure of list) {
        const base = {
          id: measure.id,
          name: measure.name,
          category: measure.category,
        };
        if (!measure.enabled) {
          if (!allowAdd) continue;
          if (held.has(measure.id) && !allowHeld) continue;
          const next = list.map((m) =>
              m.id === measure.id ? { ...m, enabled: true, hold: false } : m,
            ),
            value = evaluate(next);
          consider({
            list: next,
            value,
            move: {
              ...base,
              kind: held.has(measure.id) ? "release" : "add",
              gain: value - current,
            },
          });
          continue;
        }
        // 在方案里但标了“参数不改进”的措施：不动它的参数
        if (measure.hold) continue;
        measure.effects.forEach((effect, index) => {
          if (!ranges.get(measure.id)![index]) return;
          const degree = degreeOf(measure, index),
            cap = caps.get(measure.id)![index];
          if (degree >= cap - 1e-9) return;
          const to = valueAt(measure, index, Math.min(cap, degree + 0.1)),
            next = withValue(list, measure.id, index, to),
            value = evaluate(next);
          consider({
            list: next,
            value,
            move: {
              ...base,
              kind: "tighten",
              effectIndex: index,
              param: effect.param,
              op: effect.op,
              from: effect.value,
              to,
              gain: value - current,
            },
            tighten: { id: measure.id, index, degree, cap },
          });
        });
      }
      const chosen = best as {
        list: Measure[];
        value: number;
        move: SweetMove;
        tighten?: { id: string; index: number; degree: number; cap: number };
      } | null;
      if (!chosen || chosen.value - current <= 1e-7) break;
      // 最后一步会越过甜点：只推到刚好到达的幅度
      if (chosen.tighten && chosen.value > level) {
        const { id, index, degree, cap } = chosen.tighten,
          measure = list.find((m) => m.id === id)!;
        let low = degree,
          high = Math.min(cap, degree + 0.1);
        for (let i = 0; i < 30; i++) {
          const middle = (low + high) / 2;
          if (
            evaluate(
              withValue(list, id, index, valueAt(measure, index, middle)),
            ) >= level
          )
            high = middle;
          else low = middle;
        }
        const to = snap(measure, index, valueAt(measure, index, high));
        chosen.list = withValue(list, id, index, to);
        chosen.value = evaluate(chosen.list);
        chosen.move.to = to;
        chosen.move.gain = chosen.value - current;
      }
      note(moves, chosen.move);
      list = chosen.list;
      current = chosen.value;
    }
    // 解除暂不优化的措施：真正用上的才写进路线，排在它的参数加码之前
    const used = released.filter(
      (r) => r.gain > 1e-7 || moves.some((m) => m.id === r.id),
    );
    for (const r of [...used].reverse()) {
      const at = moves.findIndex((m) => m.id === r.id);
      moves.splice(at < 0 ? 0 : at, 0, r);
    }
    // 放进了方案但没有用上的“暂不优化”措施恢复原样
    const idle = new Set(
      released.filter((r) => !used.includes(r)).map((r) => r.id),
    );
    return {
      moves,
      availability: current,
      list: list.map((m) =>
        idle.has(m.id) ? { ...m, enabled: false, hold: true } : m,
      ),
    };
  }

  function descend(level: number) {
    let list = copy(model.measures),
      current = from;
    const moves: SweetMove[] = [];
    // 先去掉整项：去掉后仍不低于甜点的，损失最小的先去
    for (;;) {
      const options = list
        .filter((m) => m.enabled)
        .map((measure) => {
          const next = list.map((m) =>
            m.id === measure.id ? { ...m, enabled: false } : m,
          );
          return { measure, next, value: evaluate(next) };
        })
        .filter((o) => o.value >= level - tolerance)
        // 去掉反而更高的先去；其余先去证据最弱的，同档里损失小的先去
        .sort(
          (a, b) =>
            Number(b.value > current) - Number(a.value > current) ||
            evidenceRank[b.measure.evidence] -
              evidenceRank[a.measure.evidence] ||
            b.value - a.value,
        );
      if (!options.length) break;
      const { measure, next, value } = options[0];
      moves.push({
        kind: "remove",
        id: measure.id,
        name: measure.name,
        category: measure.category,
        gain: value - current,
      });
      list = next;
      current = value;
    }
    // 再放宽参数：放宽到底损失小的先放，放到余量用完为止
    const knobs = list
      .filter((m) => m.enabled)
      .flatMap((measure) =>
        measure.effects.flatMap((effect, index) => {
          if (!ranges.get(measure.id)![index]) return [];
          const degree = degreeOf(measure, index);
          if (degree <= 1e-9) return [];
          return [
            {
              measure,
              effect,
              index,
              degree,
              loss:
                current -
                evaluate(
                  withValue(
                    list,
                    measure.id,
                    index,
                    valueAt(measure, index, 0),
                  ),
                ),
            },
          ];
        }),
      )
      .sort((a, b) => a.loss - b.loss);
    for (const knob of knobs) {
      if (current <= level + 1e-7) break;
      const { measure, effect, index, degree } = knob,
        at = (d: number) =>
          evaluate(
            withValue(list, measure.id, index, valueAt(measure, index, d)),
          );
      let low = 0,
        high = degree;
      if (at(0) < level) {
        // low 不满足、high 满足：二分求还能保持甜点的最小改进程度
        for (let i = 0; i < 30; i++) {
          const middle = (low + high) / 2;
          if (at(middle) >= level) high = middle;
          else low = middle;
        }
      } else high = 0;
      if (degree - high < 0.005) continue;
      const to = valueAt(measure, index, high),
        next = withValue(list, measure.id, index, to),
        value = evaluate(next);
      moves.push({
        kind: "relax",
        id: measure.id,
        name: measure.name,
        category: measure.category,
        effectIndex: index,
        param: effect.param,
        op: effect.op,
        from: effect.value,
        to,
        gain: value - current,
      });
      list = next;
      current = value;
    }
    return { moves, availability: current, list };
  }

  const anyHeld = model.measures.some(isHeld),
    common = { target, robust, from };
  // 已经在甜点上：刚好在稳健目标上，或只高出不到 0.25 个百分点。措施是一项一项加的，
  // 走上来时难免略微越过；这点余量不值得再建议去掉措施、放宽参数。
  if (from >= robust - 5e-5 && from <= robust + 0.0025)
    return {
      ...common,
      direction: "hold",
      availability: from,
      reached: true,
      moves: [],
      usesHeld: false,
      measures: copy(model.measures),
    };
  if (from > robust) {
    const down = descend(robust);
    return {
      ...common,
      direction: "down",
      availability: down.availability,
      reached: true,
      moves: down.moves,
      usesHeld: false,
      measures: down.list,
    };
  }
  // 只调参数：不启用新的措施，只把已启用措施的参数加码
  if (tuneOnly) {
    const tuned = climb(false, robust, false);
    return {
      ...common,
      direction: "up",
      availability: tuned.availability,
      reached: tuned.availability >= robust - tolerance,
      moves: tuned.moves,
      usesHeld: false,
      measures: tuned.list,
    };
  }
  // 先只调参数；到不了再考虑启用候选措施；还到不了，才把“暂不优化”的措施放进候选
  const reaches = (r: { availability: number }) =>
      r.availability >= robust - tolerance,
    tuned = climb(false, robust, false),
    plain = reaches(tuned) ? tuned : climb(false, robust),
    up = reaches(plain) || !anyHeld ? plain : climb(true, robust);
  return {
    ...common,
    direction: "up",
    availability: up.availability,
    reached: up.availability >= robust - tolerance,
    moves: up.moves,
    usesHeld: up.moves.some((m) => m.kind === "release"),
    measures: up.list,
  };
}
