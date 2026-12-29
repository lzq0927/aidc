import {
  levelNamesOf,
  recoveryLevelNames,
  recoveryLevels,
  type CoreModel,
  type FaultMode,
  type LadderLevel,
  type RecoveryLevel,
} from "./model";
import {
  applyMeasures,
  assess,
  ladderOutcomes,
  lossPerEvent,
  recoveryRoute,
  type ResolvedParameters,
} from "./assess";

type Chain = Pick<
  FaultMode,
  | "coverage"
  | "detectHours"
  | "lateDetectHours"
  | "reworkHours"
  | "impact"
  | "ladder"
>;

/** 把恢复链上某一级换成另一组取值：成功率、耗时倍数；removed 表示这一级不存在。 */
function withLevel<T extends Chain>(
  mode: T,
  level: RecoveryLevel,
  change: { success?: number; timeFactor?: number; removed?: boolean },
): T {
  const step = mode.ladder[level],
    factor = change.timeFactor ?? 1,
    scale = <S extends { success: number; hours: number; failHours: number }>(
      own: S,
    ): S => ({
      ...own,
      success: change.success ?? own.success,
      hours: own.hours * factor,
      failHours: own.failHours * factor,
    }),
    next: LadderLevel = change.removed
      ? { ...step, success: 0, gate: false, relay: undefined }
      : {
          ...scale(step),
          ...(step.relay ? { relay: scale(step.relay) } : {}),
        };
  return { ...mode, ladder: { ...mode.ladder, [level]: next } };
}

/** 二分求单调函数的零点：f(low) 与 f(high) 异号。 */
function bisect(f: (x: number) => number, low: number, high: number) {
  const rising = f(high) > f(low);
  for (let i = 0; i < 50; i++) {
    const middle = (low + high) / 2;
    if (f(middle) >= 0 === rising) high = middle;
    else low = middle;
  }
  return (low + high) / 2;
}

export interface StageValue {
  level: RecoveryLevel;
  name: string;
  /** 一次事件走到这一级的概率。 */
  reach: number;
  success: number;
  hours: number;
  /**
   * 这一级值多少：去掉它之后单次等效损失增加多少小时。
   * 负数表示先试它反而更慢；兜底的最后一级为 null。
   */
  value: number | null;
  /**
   * 盈亏平衡成功率：耗时不变，成功率至少做到多少才不亏。
   * 0 表示任何成功率都不亏；null 表示做到 100% 也不划算。
   */
  breakevenSuccess: number | null;
  /**
   * 盈亏平衡耗时：成功率不变，耗时（成功与失败耗时按同一比例）最多多长仍不亏。
   * null 表示耗时为 0 也不划算；Infinity 表示再慢也划算。
   */
  breakevenHours: number | null;
  /** 结构性负收益：就算成功率 100%、不花时间，也省不下任何时间（成功后并没有避开后面的环节）。 */
  structural: boolean;
}

/**
 * 恢复链上每一级的价值与盈亏平衡点。
 * 环节价值 = 到达概率 × [成功率 × (失败后还要花的时间 − 成功后还要花的时间 − 成功耗时) − 失败率 × 失败耗时]；
 * 失败不耗时的环节，只要成功耗时短于它避免的后续时间，任何成功率都不亏。
 * 这里用“去掉这一级再算一遍”直接得到，接力参数、影响范围和回滚重算都自动计入。
 */
export function stageValues(mode: Chain): StageValue[] {
  const outcomes = ladderOutcomes(mode),
    route = recoveryRoute(mode.ladder);
  return route.map(({ level, step, failTo }, index) => {
    const base = {
      level,
      name: recoveryLevelNames[level],
      reach: outcomes[index].reach,
      success: step.success,
      hours: step.hours,
    };
    if (failTo < 0)
      return {
        ...base,
        value: null,
        breakevenSuccess: null,
        breakevenHours: null,
        structural: false,
      };
    const without = lossPerEvent(withLevel(mode, level, { removed: true })),
      // 这一级取某个成功率、耗时倍数时比“没有这一级”省多少
      saved = (success: number | undefined, timeFactor: number) =>
        without - lossPerEvent(withLevel(mode, level, { success, timeFactor })),
      tolerance = 1e-12;
    const atFull = saved(1, 1),
      breakevenSuccess =
        atFull < -tolerance
          ? null
          : saved(1e-9, 1) >= -tolerance
            ? 0
            : bisect((p) => saved(p, 1), 1e-9, 1);
    let breakevenHours: number | null;
    if (saved(undefined, 0) < -tolerance) breakevenHours = null;
    else if (step.hours <= 0 && step.failHours <= 0) breakevenHours = Infinity;
    else {
      let high = 1;
      while (high < 1e6 && saved(undefined, high) > 0) high *= 2;
      breakevenHours =
        high >= 1e6
          ? Infinity
          : step.hours * bisect((k) => saved(undefined, k), 0, high);
    }
    return {
      ...base,
      value: saved(undefined, 1),
      breakevenSuccess,
      breakevenHours,
      structural: saved(1, 0) <= tolerance,
    };
  });
}

export interface SystemStageValue {
  level: RecoveryLevel;
  name: string;
  /** 全部故障事件里走到这一级的比例（按事件率加权）。 */
  reach: number;
  /** 用到这一级的故障模式数。 */
  modes: number;
  /** 各模式取值相同时的成功率与耗时；不同则为 null。 */
  success: number | null;
  hours: number | null;
  /** 去掉这一级后的系统可用度，以及这一级的价值（可用度之差）。 */
  availabilityWithout: number;
  value: number;
  /** 系统级盈亏平衡成功率：所有用到这一级的模式取同一成功率。null 表示 100% 也不划算。 */
  breakevenSuccess: number | null;
  /** 盈亏平衡耗时倍数：耗时放大（或缩小）到现在的多少倍刚好不亏。null 表示耗时为 0 也不划算。 */
  breakevenTimeFactor: number | null;
  structural: boolean;
}

/**
 * 系统层面每个恢复环节值多少：把所有故障模式的这一级同时去掉，系统可用度掉多少；
 * 以及这一级的成功率、耗时做到多少才不亏。用来横向比较落在不同环节上的机制。
 */
export function systemStageValues(
  model: CoreModel,
  parameters: ResolvedParameters = applyMeasures(model),
): SystemStageValue[] {
  const result = assess(model, parameters),
    rates = new Map(
      result.modules.flatMap((m) => m.modes).map((m) => [m.id, m.rate]),
    ),
    // 这里要的是全部故障（含亚健康）的次数：亚健康也走恢复链上的环节
    totalRate = [...rates.values()].reduce((sum, rate) => sum + rate, 0),
    availability = (modes: ResolvedParameters["modes"]) =>
      assess(model, { ...parameters, modes }).system.availability,
    current = result.system.availability,
    tolerance = 1e-12;
  return recoveryLevels.flatMap((level): SystemStageValue[] => {
    // 兜底的最后一级不算；一个模式都没用到的级别不列
    const users = parameters.modes.filter((mode) =>
      recoveryRoute(mode.ladder).some(
        (step) => step.level === level && step.failTo >= 0,
      ),
    );
    if (!users.length) return [];
    const ids = new Set(users.map((mode) => mode.id)),
      change = (value: Parameters<typeof withLevel>[2]) =>
        parameters.modes.map((mode) =>
          ids.has(mode.id) ? withLevel(mode, level, value) : mode,
        ),
      without = availability(change({ removed: true })),
      gain = (success: number | undefined, timeFactor: number) =>
        availability(change({ success, timeFactor })) - without,
      uniform = (pick: (mode: (typeof users)[number]) => number) =>
        users.every((mode) => Math.abs(pick(mode) - pick(users[0])) < 1e-12)
          ? pick(users[0])
          : null;
    const breakevenSuccess =
      gain(1, 1) < -tolerance
        ? null
        : gain(1e-9, 1) >= -tolerance
          ? 0
          : bisect((p) => gain(p, 1), 1e-9, 1);
    let breakevenTimeFactor: number | null;
    if (gain(undefined, 0) < -tolerance) breakevenTimeFactor = null;
    else {
      let high = 1;
      while (high < 1e6 && gain(undefined, high) > 0) high *= 2;
      breakevenTimeFactor =
        high >= 1e6 ? Infinity : bisect((k) => gain(undefined, k), 0, high);
    }
    return [
      {
        level,
        name: levelNamesOf(model)[level],
        reach:
          totalRate > 0
            ? users.reduce(
                (sum, mode) =>
                  sum +
                  (rates.get(mode.id) ?? 0) *
                    (ladderOutcomes(mode).find((o) => o.level === level)
                      ?.reach ?? 0),
                0,
              ) / totalRate
            : 0,
        modes: users.length,
        success: uniform((mode) => mode.ladder[level].success),
        hours: uniform((mode) => mode.ladder[level].hours),
        availabilityWithout: without,
        value: current - without,
        breakevenSuccess,
        breakevenTimeFactor,
        structural: gain(1, 0) <= tolerance,
      },
    ];
  });
}
