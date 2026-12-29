import { z } from "zod";

/**
 * ReMAP 四步工作台的统一模型：架构模块 → 故障模式 → 可靠性措施。
 * 目标分配、可用度评估、机制设计与机制验证都只读写这一份模型。
 */
export const coreModelVersion = "remap-core.v1";

const probability = z.number().finite().min(0).max(1);
const hoursValue = z.number().finite().min(0).max(8760);
const id = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_.-]+$/, "标识只能包含字母、数字、点、下划线和连字符");
const label = z.string().trim().min(1).max(80);
const note = z.string().max(600).default("");

export const faultKinds = ["hard", "slow", "sdc"] as const;
export type FaultKind = (typeof faultKinds)[number];
export const faultKindNames: Record<FaultKind, string> = {
  hard: "中断",
  slow: "亚健康",
  sdc: "静默",
};

/**
 * 恢复链的级别，粒度从小到大。故障被发现后从第一个可用的级别开始：
 * - 成功后或者就此恢复，或者继续走下一级（例如弹性恢复换好资源后，还要走 CKPT 回滚）；
 * - 失败后白费这一级的失败耗时，或者升到下一级，或者直接转人工。
 * 成功率为 0 的级别默认跳过；标为“必经”的级别即使成功率为 0 也留在链上，按失败处理。
 */
export const recoveryLevels = [
  "replay",
  "process",
  "elastic",
  "restart",
  "manual",
] as const;
export type RecoveryLevel = (typeof recoveryLevels)[number];
export const recoveryLevelNames: Record<RecoveryLevel, string> = {
  replay: "就地恢复",
  process: "进程重调度",
  elastic: "弹性恢复",
  restart: "CKPT 回滚",
  manual: "人工恢复",
};
export const recoveryLevelNotes: Record<RecoveryLevel, string> = {
  replay: "原地重执行、绕行或快照降载，任务不回滚",
  process: "只重新调度出错的进程",
  elastic: "隔离并替换故障资源，重建通信域",
  restart: "从最近的检查点恢复并重算",
  manual: "自动手段都失败后由人处理",
};
/**
 * 组网口径下的恢复方式，粒度从小到大：无感恢复（任务不中断，是恢复链之前的一条分支，见故障模式的 quiet），
 * 然后是恢复链的五个档位。档位的内部标识不变（replay / process / elastic / restart / manual），
 * 含义换成 step 级、弹性、进程级、任务级、人工恢复。
 */
export const gradedLevelNames: Record<RecoveryLevel, string> = {
  replay: "step 级恢复",
  process: "弹性恢复",
  elastic: "进程级恢复",
  restart: "任务级恢复",
  manual: "人工恢复",
};
export const gradedLevelNotes: Record<RecoveryLevel, string> = {
  replay: "只重做出错的这一个 step，任务不退出、不回滚",
  process: "隔离并替换故障资源（备卡、备用通路），从当前 step 继续，不回滚",
  elastic: "只重新拉起出错的进程",
  restart: "整个任务从最近的检查点恢复并重算",
  manual: "自动手段都失败后由人处理",
};
/** 无感恢复：故障被冗余、纠错、重传、降 lane 等接住，任务不中断，只有一段时间的性能损失。 */
export const quietName = "无感恢复";
export const quietNote =
  "纠错、重传、换路、降 lane、冗余切换，任务不中断，只有性能损失";
/** 恢复方式统计用的六类：无感恢复加恢复链五级。 */
export const recoveryClasses = ["quiet", ...recoveryLevels] as const;
export type RecoveryClassKey = (typeof recoveryClasses)[number];
/** 无感恢复分支的参数：能接住的比例、性能下降持续多久、期间损失多少产能。 */
export const quietSchema = z
  .object({
    success: z.number().min(0).max(1),
    hours: z.number().finite().min(0).max(8760),
    impact: z.number().min(0).max(1),
  })
  .strict();
export type QuietBranch = z.infer<typeof quietSchema>;
export const levelSchema = z
  .object({
    /** 这一级的成功率；0 表示不可用。 */
    success: probability,
    /** 成功时的耗时（小时）。 */
    hours: hoursValue,
    /** 失败时白费的时间（小时）。 */
    failHours: hoursValue,
    /** 这一级执行期间损失的任务产能比例。 */
    impact: probability,
    /** 在这一级恢复后是否还要回滚到检查点重算。 */
    rollback: z.boolean(),
    /** 成功之后：done 就此恢复；next 继续走下一级。 */
    then: z.enum(["done", "next"]).default("done"),
    /** 失败之后：next 升到下一级；manual 直接转人工。 */
    onFail: z.enum(["next", "manual"]).default("next"),
    /** 必经环节：成功率为 0 时不跳过，按失败处理。 */
    gate: z.boolean().default(false),
    /**
     * 接力参数（可选）：这一级是在上一级成功之后接着做的（如弹性恢复换好资源后再回滚）时，
     * 成功率和耗时可以与“上一级失败后直接进入”不同。不填则两种进入方式用同一组参数。
     */
    relay: z
      .object({
        success: probability,
        hours: hoursValue,
        failHours: hoursValue,
      })
      .strict()
      .optional(),
  })
  .strict();
export type LadderLevel = z.infer<typeof levelSchema>;
export const ladderSchema = z
  .object({
    replay: levelSchema,
    process: levelSchema,
    elastic: levelSchema,
    restart: levelSchema,
    manual: levelSchema,
  })
  .strict();
export type Ladder = z.infer<typeof ladderSchema>;
/** 各级别“是否需要回滚”的默认值。 */
const defaultRollback: Record<RecoveryLevel, boolean> = {
  replay: false,
  process: true,
  elastic: false,
  restart: true,
  manual: true,
};
/** 一条恢复阶梯：未列出的级别不使用。 */
export function makeLadder(
  levels: Partial<Record<RecoveryLevel, Partial<LadderLevel>>> = {},
): Ladder {
  return Object.fromEntries(
    recoveryLevels.map((level) => [
      level,
      {
        success: 0,
        hours: 0,
        failHours: 0,
        impact: 1,
        rollback: defaultRollback[level],
        then: "done" as const,
        onFail: "next" as const,
        gate: false,
        ...levels[level],
      },
    ]),
  ) as Ladder;
}

export const groupSchema = z.object({ id, name: label }).strict();
/**
 * 架构图上的位置。架构图按 Atlas 950 超节点的硬件拓扑绘制，
 * 每个模块标注在对应的硬件上；不在此列表中的模块列在图下方。
 */
export const diagramSlots = [
  "aicore",
  "npu",
  "hbm",
  "node",
  "l1",
  "l2",
  "optical",
  "hi-one",
  "storage",
  "power",
  "site-power",
  "management",
  "software",
] as const;
export type DiagramSlot = (typeof diagramSlots)[number];
export const diagramSlotNames: Record<DiagramSlot, string> = {
  aicore: "NPU 模组 · AICore",
  npu: "NPU 模组 · 其余逻辑",
  hbm: "NPU 模组 · HBM",
  node: "计算节点与板级",
  l1: "IO Die 与 L1 互联刀片",
  l2: "L2 / Leaf / Spine 与网卡",
  optical: "光模块与光链路",
  "hi-one": "Hi-ONE",
  storage: "共享存储",
  power: "柜级供电与冷却",
  "site-power": "机房供配电",
  management: "管理面",
  software: "软件栈",
};
export const moduleSchema = z
  .object({
    id,
    groupId: id,
    name: label,
    /**
     * 部件数量。scaling 为 per-card 时是每张卡对应的数量，事件率 = FIT × 数量 × 卡数；
     * 为 fixed 时是全系统的总数量（如一个机房一套供配电），事件率不随规模变化。
     */
    unitsPerCard: z.number().finite().positive().max(100000),
    scaling: z.enum(["per-card", "fixed"]).default("per-card"),
    /** 直接指定的目标可用度；为空时由分配方法给出。用于单次故障后果很大的模块。 */
    fixedTarget: z.number().finite().gt(0).lt(1).nullable().default(null),
    /** AGREE 重要度 ω：该模块失效导致任务受损的条件概率。 */
    importance: z.number().finite().gt(0).max(1),
    /** AGREE 复杂度 n 的人工取值；为空时按分配设置的口径自动取值。 */
    complexity: z.number().finite().positive().max(1e9).nullable(),
    /** 架构图上的位置（diagramSlots 之一）；为空表示不画在图上。 */
    anchor: z.string().trim().max(24).default(""),
    /**
     * 数量取自组网（可选，只在有组网数据的模型里用）：组网的部件表、连接表里绑定到本模块的各行，
     * 折合到每卡后相加，就是 unitsPerCard。
     */
    unitSource: z.enum(["topology"]).optional(),
    note,
  })
  .strict();
export const faultModeSchema = z
  .object({
    id,
    moduleId: id,
    name: label,
    kind: z.enum(faultKinds),
    /** 单个部件的失效率，FIT = 次 / 10^9 器件小时。 */
    fit: z.number().finite().min(0).max(1e7),
    /** 检出率 c：故障被在线检测及时发现的概率。 */
    coverage: probability,
    /** 检出时：从故障发生到被发现的时间（小时）。 */
    detectHours: hoursValue,
    /** 漏检时：直到被兜底手段发现的时间（小时），期间的产出作废。 */
    lateDetectHours: hoursValue,
    /** 恢复后回滚到检查点重算的时间（小时）；只在需要回滚的恢复级别成功时计入。 */
    reworkHours: hoursValue,
    /** 恢复阶梯：从小到大逐级尝试，失败才升到下一级。 */
    ladder: ladderSchema,
    /** 影响系数 κ：整条恢复链的损失再乘以它（如只影响部分任务）。 */
    impact: probability,
    /**
     * 无感恢复分支（可选，组网口径用）：这部分故障不进恢复链、不打断任务，
     * 每次损失 = 耗时 × 性能损失比例。没有这个字段时全部故障都走恢复链。
     */
    quiet: quietSchema.optional(),
    evidence: note,
  })
  .strict();

const levelFields = ["success", "hours", "failHours", "impact"] as const;
export type LevelField = (typeof levelFields)[number];
const levelFieldNames: Record<LevelField, string> = {
  success: "成功率",
  hours: "耗时",
  failHours: "失败耗时",
  impact: "影响范围",
};
const quietFieldNames: Partial<Record<LevelField, string>> = {
  success: "能接住的比例",
  hours: "性能下降持续时间",
  impact: "性能损失",
};
export type LevelParam = `${RecoveryLevel}.${LevelField}`;
/** 无感恢复分支的三个参数；写法和恢复级别的参数一样，级别名是 quiet。 */
export const quietParams = [
  "quiet.success",
  "quiet.hours",
  "quiet.impact",
] as const;
export type QuietParam = (typeof quietParams)[number];
export const isQuietParam = (param: string): param is QuietParam =>
  param.startsWith("quiet.");
const baseParams = [
  "fit",
  "coverage",
  "detectHours",
  "lateDetectHours",
  "reworkHours",
  "impact",
  "overhead",
  "reserve",
] as const;
type BaseParam = (typeof baseParams)[number];
/** 属于整个场景、不属于某个故障模式的参数：公共开销、备卡冗余。 */
export const scenarioParams = ["overhead", "reserve"] as const;
export type ScenarioParam = (typeof scenarioParams)[number];
export const isScenarioParam = (param: string): param is ScenarioParam =>
  (scenarioParams as readonly string[]).includes(param);
/** 措施可以改变的参数：故障模式的基本参数、各恢复级别的参数，以及公共开销和备卡冗余。 */
export const measureParams = [
  ...baseParams,
  ...recoveryLevels.flatMap((level) =>
    levelFields.map((field) => `${level}.${field}` as LevelParam),
  ),
  ...quietParams,
] as [
  BaseParam | LevelParam | QuietParam,
  ...(BaseParam | LevelParam | QuietParam)[],
];
export type MeasureParam = BaseParam | LevelParam | QuietParam;
const baseParamNames: Record<BaseParam, string> = {
  fit: "故障率 FIT",
  coverage: "检出率",
  detectHours: "检测时间",
  lateDetectHours: "漏检后发现时间",
  reworkHours: "回滚重算",
  impact: "影响系数",
  overhead: "公共开销",
  reserve: "备卡冗余",
};
export const measureParamNames = Object.fromEntries(
  measureParams.map((param) => {
    const [level, field] = param.split(".") as [RecoveryLevel, LevelField];
    return [
      param,
      isQuietParam(param)
        ? `${quietName} · ${quietFieldNames[field]}`
        : field
          ? `${recoveryLevelNames[level]} · ${levelFieldNames[field]}`
          : baseParamNames[param as BaseParam],
    ];
  }),
) as Record<MeasureParam, string>;
const fieldOf = (param: MeasureParam) =>
  param.split(".")[1] as LevelField | undefined;
/** 取值越大越好的参数；其余参数越小越好。 */
export const higherIsBetter = (param: MeasureParam) =>
  param === "coverage" || fieldOf(param) === "success";
/** 以比例（0–1）表示的参数。 */
export const isRatioParam = (param: MeasureParam) =>
  param === "coverage" ||
  param === "impact" ||
  param === "overhead" ||
  param === "reserve" ||
  fieldOf(param) === "success" ||
  fieldOf(param) === "impact";
/** 读取故障模式的某个参数（公共开销和备卡冗余不属于故障模式）。 */
export function readParam(mode: FaultModeShape, param: MeasureParam): number {
  const [level, field] = param.split(".") as [RecoveryLevel, LevelField];
  if (isQuietParam(param))
    return (
      mode.quiet?.[field as keyof QuietBranch] ?? (field === "impact" ? 1 : 0)
    );
  return field
    ? mode.ladder[level][field]
    : (mode[param as Exclude<BaseParam, ScenarioParam>] as number);
}
type FaultModeShape = {
  fit: number;
  coverage: number;
  detectHours: number;
  lateDetectHours: number;
  reworkHours: number;
  impact: number;
  ladder: Ladder;
  quiet?: QuietBranch;
};
export const effectSchema = z
  .object({
    param: z.enum(measureParams),
    /**
     * reduce：在现值上按比例降低；set：直接设为新值；add：在现值上增加（代价类效果）；
     * subtract：相对冻结现状减少一个绝对量（阶段节省），与 set 按替代方案取最好值，不重复叠加。
     */
    op: z.enum(["reduce", "set", "add", "subtract"]),
    value: z.number().finite().min(0).max(1e7),
    /**
     * 这个参数实际最多能做到多少（与 value 同一口径）：推荐和甜点路线加码时不越过它。
     * 不填时按“计划值到理想极限”的一个比例估上限。
     */
    cap: z.number().finite().min(0).max(1e7).optional(),
  })
  .strict()
  .superRefine((effect, ctx) => {
    if (effect.op === "subtract" && isRatioParam(effect.param))
      ctx.addIssue({
        code: "custom",
        path: ["op"],
        message: "绝对减少只用于故障率或时长参数",
      });
    const bounded = effect.op === "reduce" || isRatioParam(effect.param);
    if (bounded && effect.value > 1)
      ctx.addIssue({
        code: "custom",
        path: ["value"],
        message: "比例类参数须在 0 到 1 之间",
      });
  });
/**
 * 措施分层。按措施改变“可用度公式里的哪一项”归类，一项措施只属于一类：
 * - 组件级高可用（prevent）：让故障少发生，改故障率；
 * - 系统级高可用机制：故障发生后让损失更小，沿恢复链分为
 *   检测（detect）、隔离与弹性（contain）、恢复（recover）、检查点（checkpoint），
 *   以及备卡冗余（tolerate）：缩小降级调度的颗粒度，减少为容错预留的备卡，改备卡冗余占比。
 */
export const measureCategories = [
  "prevent",
  "detect",
  "contain",
  "recover",
  "checkpoint",
  "tolerate",
] as const;
export type MeasureCategory = (typeof measureCategories)[number];
export const measureCategoryNames: Record<MeasureCategory, string> = {
  prevent: "降低失效率",
  detect: "检测",
  contain: "隔离与弹性",
  recover: "恢复",
  checkpoint: "检查点",
  tolerate: "备卡冗余",
};
export const measureLayers = ["component", "system"] as const;
export type MeasureLayer = (typeof measureLayers)[number];
export const layerOf = (category: MeasureCategory): MeasureLayer =>
  category === "prevent" ? "component" : "system";
export const measureLayerNames: Record<MeasureLayer, string> = {
  component: "组件级高可用",
  system: "系统级高可用机制",
};
/**
 * 组合收益分段：组件级、系统级之外，只改检查点公共开销（不动任何故障参数）的措施单列一段“公共开销”。
 * 开销和别的参数写在同一项措施里的（如默认场景的 CKPT 回滚优化），仍算在系统级。
 */
export const pathStages = [...measureLayers, "overhead"] as const;
export type PathStage = (typeof pathStages)[number];
export const pathStageNames: Record<PathStage, string> = {
  ...measureLayerNames,
  overhead: "公共开销",
};
export const pathStageOf = (measure: {
  category: MeasureCategory;
  effects: readonly { param: string }[];
}): PathStage =>
  measure.effects.every((e) => e.param === "overhead")
    ? "overhead"
    : layerOf(measure.category);
/** 按措施改变的第一个参数推断它的类别。 */
export function categoryOfParam(param: MeasureParam): MeasureCategory {
  if (param === "fit") return "prevent";
  if (param === "reserve") return "tolerate";
  if (
    param === "coverage" ||
    param === "detectHours" ||
    param === "lateDetectHours"
  )
    return "detect";
  if (param === "impact" || param.startsWith("elastic.")) return "contain";
  if (param === "reworkHours" || param === "overhead") return "checkpoint";
  return "recover";
}
export const evidenceStates = ["verified", "planned", "assumed"] as const;
export type EvidenceState = (typeof evidenceStates)[number];
export const evidenceStateNames: Record<EvidenceState, string> = {
  verified: "已有实测证据",
  planned: "已立项待验证",
  assumed: "设计假设",
};
export const measureSchema = z
  .object({
    id,
    name: label,
    category: z.enum(measureCategories),
    /** 措施作用的故障模式；仅含 overhead 效果时可为空。 */
    modeIds: z.array(id).max(64),
    effects: z.array(effectSchema).min(1).max(6),
    /**
     * 适用比例：所作用的故障中，措施实际适用并成功的比例。
     * 参数按此比例在现值与目标值之间折算。
     */
    applicability: z.number().finite().min(0).max(1).default(1),
    enabled: z.boolean(),
    /**
     * 没启用时表示“暂不优化”：这项机制先保持现状，不进入推荐方案、组合路径和“各方向能补多少”的估算，
     * 但仍可单独查看它的参数与收益。已启用时表示“参数不改进”：留在方案里，推荐和甜点路线不动它的参数。
     */
    hold: z.boolean().default(false),
    evidence: z.enum(evidenceStates),
    rationale: note,
    /** 措施的出处，如现有机制库的编号。 */
    source: z.string().trim().max(120).default(""),
    /**
     * 措施依赖的组网能力（可选）：link-protection 表示要有冗余链路才能换路重传、降 lane。
     * 组网不具备时这项措施不生效，即使标成了启用。
     */
    requires: z.enum(["link-protection"]).optional(),
  })
  .strict();

export const allocationMethods = [
  "achievable",
  "agree",
  "arinc",
  "equal",
  "min-effort",
  "custom",
] as const;
export type AllocationMethod = (typeof allocationMethods)[number];
export const allocationSchema = z
  .object({
    method: z.enum(allocationMethods),
    /** AGREE 复杂度口径：固有失效率预计值，或部件数量。 */
    complexityBasis: z.enum(["fit", "units"]),
    /** 自定义权重（按模块标识）；仅 custom 方法使用。 */
    customWeights: z.record(id, z.number().finite().min(0).max(1e6)),
  })
  .strict();

/**
 * 域级要求（可选）：参考规模下的系统目标、若干责任域的独立现状与固定目标，
 * 以及按域现状反求恢复时长的校准记录。存在时，系统目标按损失负荷随规模线性折算。
 */
export const requirementsSchema = z
  .object({
    referenceCards: z.number().int().positive().max(10000000),
    systemTarget: z.number().finite().gt(0).lt(1),
    overheadBudget: z.number().finite().min(0).max(0.5),
    scaling: z.literal("linear-loss-load"),
    domains: z
      .array(
        z
          .object({
            id,
            name: label,
            moduleIds: z.array(id).min(1).max(64),
            baselineAvailability: z.number().finite().gt(0).lte(1).nullable(),
            targetAvailability: z.number().finite().gt(0).lte(1).nullable(),
            source: note,
          })
          .strict(),
      )
      .max(24),
    calibration: z
      .array(
        z
          .object({
            modeId: id,
            /** 校准前后恢复链的期望耗时（各级“到达概率 × 时间”之和，不含回滚重算）。 */
            beforeRecoveryHours: hoursValue,
            afterRecoveryHours: hoursValue,
            /** 校准前后漏检分支的总损失（漏检后发现 + 恢复 + 回滚重算）。 */
            beforeMissedHours: hoursValue,
            afterMissedHours: hoursValue,
            source: note,
          })
          .strict(),
      )
      .max(256)
      .default([]),
  })
  .strict();

/**
 * 组网（可选）。带上它的模型按“组网口径”评估：
 * - 集群规模 = 超节点数 × 每超节点 pod 数 × 每 pod 卡数；
 * - 部件和连接各列一张表：每种部件多少个、每层连接怎么连、多少条；表里的行可以绑定故障库的模块，
 *   绑定后该模块的数量由组网给出（各行折合到每卡再相加）；
 * - 系统 MTBF 只数打断任务的故障：无感恢复的（换路重传、降 lane、冗余切换、亚健康降载）不算中断，只计性能损失；
 * - 恢复方式分六类：无感恢复，以及恢复链的 step 级 / 弹性 / 进程级 / 任务级 / 人工恢复。
 */
export const countBases = ["card", "pod", "supernode"] as const;
export type CountBasis = (typeof countBases)[number];
export const countBasisNames: Record<CountBasis, string> = {
  card: "每卡",
  pod: "每 pod",
  supernode: "每超节点",
};
export const connectionScopes = ["pod", "supernode", "cluster"] as const;
export type ConnectionScope = (typeof connectionScopes)[number];
export const connectionScopeNames: Record<ConnectionScope, string> = {
  pod: "pod 内",
  supernode: "超节点内（pod 之间）",
  cluster: "超节点之间",
};
export const linkMedia = ["electrical", "optical"] as const;
export type LinkMedium = (typeof linkMedia)[number];
export const linkMediumNames: Record<LinkMedium, string> = {
  electrical: "电",
  optical: "光",
};
const quantity = z.number().finite().min(0).max(1e7);
/** 组网里的一种部件：按卡、按 pod 还是按超节点配，配多少。 */
export const topologyPartSchema = z
  .object({
    id,
    name: label,
    per: z.enum(countBases),
    count: quantity,
    /** 绑定故障库里的模块：该模块的数量取这一行（可以多行绑同一个模块，相加）。不绑则只作呈现。 */
    moduleId: id.optional(),
    note,
  })
  .strict();
export type TopologyPart = z.infer<typeof topologyPartSchema>;
/** 组网里的一层连接：连的是哪个范围、电还是光、怎么连、多少条、有没有冗余保护。 */
export const topologyConnectionSchema = z
  .object({
    id,
    name: label,
    scope: z.enum(connectionScopes),
    medium: z.enum(linkMedia),
    /** 连接方式，如“单层 Clos”“背板全互联”。 */
    pattern: z.string().trim().max(200).default(""),
    per: z.enum(countBases),
    /** 链路条数；0 表示不单独计链路故障（如背板电互联，故障算在部件上）。 */
    count: quantity,
    /** 有冗余：链路出错时可以换路重传或降 lane，任务不中断。 */
    protected: z.boolean().default(false),
    moduleId: id.optional(),
    note,
  })
  .strict();
export type TopologyConnection = z.infer<typeof topologyConnectionSchema>;
export const topologySchema = z
  .object({
    /** 取自哪个典型组网；改过参数后仍保留，用来标出处。 */
    preset: z.string().trim().max(64).default(""),
    name: label,
    /** pod 这一级在这种组网里叫什么（pod、计算柜、机柜、服务器……）。 */
    podName: z.string().trim().min(1).max(20).default("pod"),
    /** 每个 pod 的卡数（含备份卡）。 */
    cardsPerPod: z.number().int().min(1).max(4096),
    /** 其中的备份卡数。 */
    spareCardsPerPod: z.number().int().min(0).max(4095).default(0),
    /** 每个 pod 的刀片（节点）数；0 表示不分刀片。 */
    bladesPerPod: z.number().int().min(0).max(4096).default(0),
    /** 每个超节点的 pod 数。 */
    podsPerSupernode: z.number().int().min(1).max(4096),
    /** 超节点数。 */
    supernodes: z.number().int().min(1).max(100000),
    /** 每个“万卡档”对应的超节点数：10 万卡档就是它的 10 倍。 */
    supernodesPerTier: z.number().int().min(1).max(10000),
    /** 互联分几层、各层怎么连的一句话概括。 */
    layers: z.string().trim().max(200).default(""),
    parts: z.array(topologyPartSchema).max(24).default([]),
    connections: z.array(topologyConnectionSchema).max(16).default([]),
    note,
  })
  .strict()
  .superRefine((topology, ctx) => {
    if (topology.spareCardsPerPod >= topology.cardsPerPod)
      ctx.addIssue({
        code: "custom",
        path: ["spareCardsPerPod"],
        message: "备份卡数要小于每个 pod 的卡数",
      });
    for (const key of ["parts", "connections"] as const) {
      const seen = new Set<string>();
      topology[key].forEach((row, index) => {
        if (seen.has(row.id))
          ctx.addIssue({
            code: "custom",
            path: [key, index, "id"],
            message: "标识重复",
          });
        seen.add(row.id);
      });
    }
  });
export type Topology = z.infer<typeof topologySchema>;

export const coreModelSchema = z
  .object({
    schemaVersion: z.literal(coreModelVersion),
    name: label,
    scenario: z
      .object({
        cards: z.number().int().min(1).max(10000000),
        hours: z.number().finite().positive().max(8760),
        target: z.number().finite().gt(0).lt(1),
        /** 规模–目标对照：不同规模下的可用度目标，用于推算其它规模的目标。 */
        targetCurve: z
          .array(
            z
              .object({
                cards: z.number().int().min(1).max(10000000),
                target: z.number().finite().gt(0).lt(1),
              })
              .strict(),
          )
          .max(12)
          .default([]),
        /** 与故障无关的固定开销占比（检查点保存、在线检测等）。 */
        overhead: z.number().finite().min(0).max(0.5),
        /**
         * 备卡冗余占比：为了在部件故障后还能降级调度而留出、不计入有效产出的算力，
         * 等于降级调度的颗粒度 ÷ 调度域的规模（如 128 卡 ÷ 1024 卡）。
         * 有效产出占比 A = (1 − 备卡冗余)(1 − 公共开销) / (1 + ρ)。
         */
        reserve: z.number().finite().min(0).max(0.9).default(0),
        /** 窗口达标比例要求：仿真窗口中达到目标的最低比例。 */
        passRatio: probability,
      })
      .strict(),
    groups: z.array(groupSchema).min(1).max(24),
    modules: z.array(moduleSchema).min(1).max(64),
    modes: z.array(faultModeSchema).min(1).max(256),
    measures: z.array(measureSchema).max(64),
    allocation: allocationSchema,
    requirements: requirementsSchema.optional(),
    topology: topologySchema.optional(),
    source: note,
  })
  .strict()
  .superRefine((model, ctx) => {
    const unique = (items: { id: string }[], path: string) => {
      const seen = new Set<string>();
      items.forEach((item, index) => {
        if (seen.has(item.id))
          ctx.addIssue({
            code: "custom",
            path: [path, index, "id"],
            message: "标识重复：" + item.id,
          });
        seen.add(item.id);
      });
      return seen;
    };
    const groups = unique(model.groups, "groups"),
      modules = unique(model.modules, "modules"),
      modes = unique(model.modes, "modes");
    unique(model.measures, "measures");
    model.modules.forEach((module, index) => {
      if (!groups.has(module.groupId))
        ctx.addIssue({
          code: "custom",
          path: ["modules", index, "groupId"],
          message: "模块所属分组不存在",
        });
    });
    model.modes.forEach((mode, index) => {
      if (!modules.has(mode.moduleId))
        ctx.addIssue({
          code: "custom",
          path: ["modes", index, "moduleId"],
          message: "故障模式所属模块不存在",
        });
    });
    model.measures.forEach((measure, index) => {
      measure.modeIds.forEach((modeId) => {
        if (!modes.has(modeId))
          ctx.addIssue({
            code: "custom",
            path: ["measures", index, "modeIds"],
            message: "措施引用了不存在的故障模式：" + modeId,
          });
      });
      if (
        !measure.modeIds.length &&
        measure.effects.some((effect) => !isScenarioParam(effect.param))
      )
        ctx.addIssue({
          code: "custom",
          path: ["measures", index, "modeIds"],
          message: "措施至少作用于一个故障模式",
        });
    });
    const constrained = new Set<string>();
    const domainIds = new Set<string>();
    for (const [i, domain] of (model.requirements?.domains ?? []).entries()) {
      if (domainIds.has(domain.id))
        ctx.addIssue({
          code: "custom",
          path: ["requirements", "domains", i, "id"],
          message: "约束标识重复：" + domain.id,
        });
      domainIds.add(domain.id);
      if (new Set(domain.moduleIds).size !== domain.moduleIds.length)
        ctx.addIssue({
          code: "custom",
          path: ["requirements", "domains", i, "moduleIds"],
          message: "域内模块不能重复",
        });
      for (const moduleId of domain.moduleIds) {
        if (!modules.has(moduleId))
          ctx.addIssue({
            code: "custom",
            path: ["requirements", "domains", i],
            message: "约束引用了不存在的模块：" + moduleId,
          });
        if (domain.targetAvailability !== null) {
          if (constrained.has(moduleId))
            ctx.addIssue({
              code: "custom",
              path: ["requirements", "domains", i],
              message: "固定目标的责任范围不能重叠：" + moduleId,
            });
          constrained.add(moduleId);
        }
      }
    }
  });

export type CoreModel = z.infer<typeof coreModelSchema>;
export type CoreGroup = z.infer<typeof groupSchema>;
export type CoreModule = z.infer<typeof moduleSchema>;
export type FaultMode = z.infer<typeof faultModeSchema>;
export type Measure = z.infer<typeof measureSchema>;
export type MeasureEffect = z.infer<typeof effectSchema>;

/** 这份模型是否按组网口径评估。 */
export const usesTopology = (model: { topology?: unknown }) => !!model.topology;
/** 恢复级别的名称与说明：组网口径用“step 级 / 弹性 / 进程级 / 任务级 / 人工”，无感恢复另有 quietName。 */
export const levelNamesOf = (model: { topology?: unknown }) =>
  model.topology ? gradedLevelNames : recoveryLevelNames;
export const levelNotesOf = (model: { topology?: unknown }) =>
  model.topology ? gradedLevelNotes : recoveryLevelNotes;
const gradedBaseNames: Partial<Record<BaseParam, string>> = {
  impact: "性能损失系数",
};
const gradedFieldNames: Partial<Record<LevelField, string>> = {
  impact: "性能损失",
};
const gradedParamNames = Object.fromEntries(
  measureParams.map((param) => {
    const [level, field] = param.split(".") as [RecoveryLevel, LevelField];
    return [
      param,
      isQuietParam(param)
        ? `${quietName} · ${quietFieldNames[field]}`
        : field
          ? `${gradedLevelNames[level]} · ${gradedFieldNames[field] ?? levelFieldNames[field]}`
          : (gradedBaseNames[param as BaseParam] ??
            baseParamNames[param as BaseParam]),
    ];
  }),
) as Record<MeasureParam, string>;
/** 措施参数的名称：组网口径下恢复级别换成五级名称，影响范围改叫性能损失。 */
export const paramNamesOf = (model: { topology?: unknown }) =>
  model.topology ? gradedParamNames : measureParamNames;
/** 这份模型的架构图上有哪些位置：Hi-ONE 只在组网口径的图上有。 */
export const slotsOf = (model: { topology?: unknown }): DiagramSlot[] =>
  diagramSlots.filter((slot) => model.topology || slot !== "hi-one");
/** 架构图位置的名称：组网口径下光链路单列，Hi-ONE 另有位置。 */
export const slotNamesOf = (model: {
  topology?: unknown;
}): Record<DiagramSlot, string> =>
  model.topology
    ? {
        ...diagramSlotNames,
        optical: "光链路",
        l1: "IO Die",
        l2: "交换设备与网卡",
      }
    : diagramSlotNames;
/**
 * 降单次损失的措施归到哪一类：改恢复链某一级参数的归那一级，改检出率和检测时间的归检测，
 * 改回滚重算或公共开销的归检查点。只降故障率或只改备卡冗余的措施不属于这里，返回 null。
 */
export type RecoveryClass = RecoveryClassKey | "detect" | "checkpoint";
export function recoveryClassOf(measure: {
  effects: readonly { param: string }[];
}): RecoveryClass | null {
  const params = measure.effects.map((e) => e.param);
  for (const level of recoveryClasses)
    if (params.some((p) => p.startsWith(level + "."))) return level;
  if (
    params.some(
      (p) => p === "coverage" || p === "detectHours" || p === "lateDetectHours",
    )
  )
    return "detect";
  if (params.some((p) => p === "reworkHours" || p === "overhead"))
    return "checkpoint";
  return null;
}

/**
 * 组网口径下措施的分组：组件级、故障检测、六类恢复方式各一组，收益分开看。
 * 改回滚重算的归任务级恢复；什么都不属于的系统级措施归“其它”。
 */
export const measureGroups = [
  "component",
  "detect",
  ...recoveryClasses,
  "other",
] as const;
export type MeasureGroup = (typeof measureGroups)[number];
export const measureGroupNames: Record<MeasureGroup, string> = {
  component: "组件级高可用",
  detect: "故障检测",
  quiet: quietName,
  ...gradedLevelNames,
  other: "其它系统级",
};
export function measureGroupOf(measure: {
  category: MeasureCategory;
  effects: readonly { param: string }[];
}): MeasureGroup {
  if (layerOf(measure.category) === "component") return "component";
  const found = recoveryClassOf(measure);
  return found === "checkpoint" ? "restart" : (found ?? "other");
}

// 默认模块（含早期版本的标识）在架构图上的位置。
const anchorById: Record<string, DiagramSlot> = {
  aicore: "aicore",
  npu: "npu",
  hbm: "hbm",
  node: "node",
  "iod-l1": "l1",
  optical: "optical",
  "l2-fabric": "l2",
  interconnect: "l2",
  storage: "storage",
  power: "power",
  facility: "power",
  management: "management",
  software: "software",
};

/**
 * 把早期保存的模型整理成当前结构，数值结果保持不变：
 * - 去掉已废弃的画法字段，给默认模块补上架构图位置；
 * - 故障模式的“漏检分支总损失”改写成“漏检后发现时间”（扣掉其后的恢复与回滚）；
 * - 措施的“方向”改写成分层类别。
 * 不认识的内容原样保留，交给校验处理。
 */
export function upgradeCoreModel(input: unknown): unknown {
  if (!input || typeof input !== "object") return input;
  const model = structuredClone(input) as Record<string, any>;
  if (Array.isArray(model.groups))
    for (const group of model.groups)
      if (group && typeof group === "object") delete group.layout;
  if (Array.isArray(model.modules))
    for (const module of model.modules)
      if (module && typeof module === "object") {
        delete module.container;
        if (module.anchor === undefined)
          module.anchor = anchorById[module.id] ?? "";
      }
  if (Array.isArray(model.modes))
    for (const mode of model.modes)
      if (mode && typeof mode === "object" && !mode.ladder) {
        // 早期只有一个“恢复时间”：当作必定成功的检查点全局恢复。
        const recover = Number(mode.recoverHours ?? 0),
          rework = Number(mode.reworkHours ?? 0);
        if (mode.lateDetectHours === undefined)
          mode.lateDetectHours = Math.max(
            0,
            Number(mode.missedLossHours ?? 0) - recover - rework,
          );
        mode.ladder = makeLadder({ restart: { success: 1, hours: recover } });
        delete mode.missedLossHours;
        delete mode.recoverHours;
      }
  if (Array.isArray(model.measures))
    for (const measure of model.measures)
      if (measure && typeof measure === "object") {
        if (Array.isArray(measure.effects))
          for (const effect of measure.effects)
            if (effect?.param === "missedLossHours")
              effect.param = "lateDetectHours";
            else if (effect?.param === "recoverHours")
              effect.param = "restart.hours";
        if (measure.category === undefined) {
          const first = measure.effects?.[0]?.param;
          measure.category =
            measure.direction === "mtbf"
              ? "prevent"
              : (measureParams as readonly string[]).includes(first)
                ? categoryOfParam(first)
                : "recover";
          if (measure.category === "prevent" && measure.direction === "mttr")
            measure.category = "recover";
        }
        delete measure.direction;
      }
  const scenario = model.scenario;
  if (scenario && typeof scenario === "object" && !scenario.targetCurve)
    scenario.targetCurve = [{ cards: scenario.cards, target: scenario.target }];
  return model;
}

export function parseCoreModel(input: unknown): CoreModel {
  return coreModelSchema.parse(upgradeCoreModel(input));
}
