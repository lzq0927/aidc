import {
  coreModelVersion,
  makeLadder,
  type CoreModel,
  type FaultMode,
  type Measure,
  type MeasureEffect,
} from "./model";

const seconds = (value: number) => value / 3600;

/**
 * 默认场景的来源：
 * - 故障频次与构成（用户 2026-12-13 给定）：现状 MTBF 17 分钟，只数打断任务的故障（中断类 + 静默），约 593 次/周。
 *   给定占比的那份“全部故障”（约 605 次/周，不含下面的光链路亚健康）里：中断类的光模块光链路故障占 51%（308.6 次/周，每卡 3673 FIT），
 *   NPU 其余部分占 14%（约 85 次/周，每卡 1008 FIT），亚健康占 2%（约 12 次/周），静默占 1.4%（约 8.5 次/周）。
 * - 做完组件级，MTBF 从 17 分钟改进到 51 分钟（用户 2026-12-14 给定）：光模块和 HBM 两项只能到约 41 分钟，其余要靠 AICore 压测
 *   （消减 60%）同时筛掉 NPU 其余部分里与 AICore 相关的运行中断。NPU 其余部分因此拆成两个故障模式：与 AICore 相关的占 68%
 *   （约 58 次/周，由 51 分钟反推，待核实），其余 32%；51 分钟是模型按这个拆分算出来的。
 * - HBM：每卡 850 FIT、71 次/周，新纠错技术后 29 次/周（用户 2026-12-14 给定），不再按“占 15%”折算（那样是 1080 FIT、91 次/周）。
 *   850 FIT 相当于占约 11.8%；MTBF 17 分钟不变，差出来的约 19 次/周并入其余中断类故障（由 16.6% 变为约 19.8%，约 120 次/周）。
 *   在线压测不再作用于 HBM：71 → 29 次/周正好是纠错技术的 60%，再叠加在线压测的 10% 就成了约 26 次/周。
 * - 光模块光链路：现状合计 460 次/周，含亚健康（用户 2026-12-14 给定并再次确认）：打断任务的部分按 51% 算（308.6 次/周），
 *   其余约 151 次/周记为光链路亚健康（不打断任务，检出并处置之前性能下降），合计每卡 5476 FIT。
 *   改进后 6.3 次/周（用户 2026-12-14 给定）：新组网每卡只配 1.5 个光模块（现状 8 个），Hi-One 每个 50 FIT，所以每卡 75 FIT；
 *   打断任务和亚健康两部分按同一比例下降（约 4.2 + 2.1 次/周）。现状打断任务的部分折合每个光模块约 459 FIT。
 *   这样亚健康合计约 164 次/周，占全部事件约 22%，与“亚健康占 2%”不能同时成立：这里把 2% 理解为光链路以外的亚健康，待用户核对。
 * - 静默故障：占全部故障 1.4%，其中 AICore 占 85%，折合 AICore 每周约 7.2 次；检出率 90%、漏检后 48 小时才发现。
 *   AICore 压测消减 60%（用户 2026-12-13 确认）、在线压测再减 10%，检出率提到 95%，漏检后的定期校验把发现时间从 48 小时
 *   缩到 12 小时（设计假设；按用户 2026-12-14 的要求并入“静默故障在线检测”）。用户 2026-12-14 给定 AICore 每周损失 10.5 小时 → 0.65 小时：
 *   现状的 10.5 小时用来反推静默故障的影响范围（41.5%），改进后的 0.65 小时是模型算出来的，与给定值一致。
 * - 亚健康：不中断任务，走亚健康检测（检出率 0.8；性能异常诊断小时级，网络异常诊断 10 分钟），检出并处置之前性能下降，
 *   按性能损耗系数 0.1 折算成损失（用户给定）；漏检的按 4 小时后才发现（假设）。光链路以外的亚健康合计占全部故障 2%，
 *   内部按性能异常 60%、网络异常 35%、散热异常 5% 拆分（假设）。
 * - 影响范围：恢复链参数不变时，一次故障打断全集群算出来的可用度远低于 60%。两个值都是反推的，待核实：
 *   静默故障 41.5%（由 AICore 每周损失 10.5 小时反推），中断类故障 29.8%（由现状略低于 60% 反推）。
 * - 备卡冗余：为容错预留的备卡占比，现状约 13%，容错组网（降级调度的颗粒度 128 卡 → 8 卡）后约 1.8%（用户 2026-12-13 给定）。
 * - 机房供配电：目标 99.999%（用户 2026-12-13 确认），现状达不到。现状用户没有给，示例按约 5 年一遇、恢复 4 小时计（99.991%）；
 *   默认方案里补了“机房双路市电与后备电源”（本工作台补充，待确认），降到约 50 年一遇（99.999%）。
 * - 其余部分的模块拆分：按 2026-10-14 基线故障库各对象的相对构成折算，属先验。
 * - 检测与恢复链：2026-11-24 用户给出的现有措施与预计改进（见下方常量）；
 *   中断类故障的检出率按 100% 计（用户 2026-11-26 确认），不设“故障检测”措施。
 * - 措施库：用户给出的措施默认启用；其余取自现有基础机制和扩展机制库，作为候选。
 * 所有数值都是可编辑的场景输入，不代表厂商实测器件失效率。
 */
const REFERENCE_CARDS = 500000;
/** 全系统每周发生的次数折合的每卡 FIT。 */
const fitAtWeekly = (events: number) =>
  (events * 1e9) / (168 * REFERENCE_CARDS);
/** 每卡 FIT 折合的全系统每周次数。 */
const weeklyAtFit = (fit: number) => (fit * 168 * REFERENCE_CARDS) / 1e9;
// 故障频次与构成（用户 2026-12-13 给定）：现状 MTBF 17 分钟，只数打断任务的故障（中断类 + 静默）。
// 给定占比的那份“全部故障”（不含光链路亚健康）里：中断类的光模块光链路故障占 51%，NPU 其余部分占 14%，
// 光链路以外的亚健康占 2%，静默占 1.4%；
// HBM 直接给定每卡 850 FIT（用户 2026-12-14），约 71 次/周，占 11.8%；剩下的约 19.8% 是其余中断类故障。
const MTBF_MINUTES = 17;
const INTERRUPT_WEEKLY = (168 * 60) / MTBF_MINUTES;
const OPTICAL_SHARE = 0.51;
const NPU_SHARE = 0.14;
const SLOW_SHARE = 0.02;
const SDC_SHARE = 0.014;
/** 给定占比的那份“全部故障”每周的次数（不含光链路亚健康）：打断任务的占 98%。 */
const ALL_WEEKLY = INTERRUPT_WEEKLY / (1 - SLOW_SHARE);
// HBM 不可纠正错误：每卡 850 FIT（用户 2026-12-14 给定），全集群约 71 次/周。
const HBM_FIT = 850;
const HBM_SHARE = weeklyAtFit(HBM_FIT) / ALL_WEEKLY;
const REST_SHARE =
  1 - OPTICAL_SHARE - HBM_SHARE - NPU_SHARE - SLOW_SHARE - SDC_SHARE;
const OPTICAL_FIT = fitAtWeekly(ALL_WEEKLY * OPTICAL_SHARE);
// 光模块光链路故障合计 460 次/周，含亚健康（用户 2026-12-14 给定）：打断任务的那部分按上面的 51% 算（约 309 次/周），
// 剩下的约 151 次/周是光链路亚健康（误码、抖动后降速，不打断任务）。这部分不在上面那 2% 的亚健康里。
const OPTICAL_ALL_WEEKLY = 460;
const OPTICAL_ALL_FIT = fitAtWeekly(OPTICAL_ALL_WEEKLY);
const OPTICAL_SLOW_FIT = OPTICAL_ALL_FIT - OPTICAL_FIT;
// 现状每卡配 8 个光模块：打断任务的部分每卡 3673 FIT，折合每个光模块约 459 FIT（含亚健康是每卡 5476 FIT、每个约 685 FIT）。
// 新组网每卡配 1.5 个光模块，Hi-One 下一代光模块每个 50 FIT，所以每卡 75 FIT（含亚健康，6.3 次/周；用户 2026-12-14 给定）。
const OPTICAL_PER_CARD = 8;
const OPTICAL_PER_CARD_NEXT = 1.5;
const OPTICAL_MODULE_NEXT_FIT = 50;
const OPTICAL_NEXT_FIT = OPTICAL_MODULE_NEXT_FIT * OPTICAL_PER_CARD_NEXT;
const NPU_FIT = fitAtWeekly(ALL_WEEKLY * NPU_SHARE);
// NPU 其余部分的运行中断里，与 AICore 相关、压测能筛掉的那一部分的占比。用户 2026-12-14 给定“做完组件级，MTBF 从 17 分钟
// 改进到 51 分钟”：光模块和 HBM 两项只能到约 41 分钟，差的部分要由 AICore 压测（消减 60%）同时作用在 NPU 的运行中断上补齐；
// 68% 由 51 分钟反推，待核实（整块都算是约 55 分钟）。
const NPU_CORE_SHARE = 0.68;
const NPU_CORE_FIT = NPU_FIT * NPU_CORE_SHARE;
const NPU_OTHER_FIT = NPU_FIT - NPU_CORE_FIT;
const REST_FIT = fitAtWeekly(ALL_WEEKLY * REST_SHARE);
// 光链路以外的亚健康：合计占 2%（约 12 次/周）。内部怎么分用户没有给，按性能异常 60%、网络异常 35%、散热异常 5% 假设。
const SLOW_FIT = fitAtWeekly(ALL_WEEKLY * SLOW_SHARE);
const PERF_SLOW_FIT = SLOW_FIT * 0.6;
const NET_SLOW_FIT = SLOW_FIT * 0.35;
const POWER_SLOW_FIT = SLOW_FIT * 0.05;
// 静默故障：占全部故障（含亚健康）1.4%，其中 AICore 占 85%（AICore 现状每周约 7.2 次）。
const SDC_FIT = fitAtWeekly(ALL_WEEKLY * SDC_SHARE);
const AICORE_SDC_FIT = SDC_FIT * 0.85;
const OTHER_SDC_FIT = SDC_FIT * 0.15;
// AICore 压测对静默故障的消减比例（用户 2026-12-13 确认）。
const AICORE_SCREEN = 0.6;
// 一次故障平均影响的在跑算力占比。两个值都是反推的，待核实：
// 静默故障取 41.5%，由“AICore 每周损失 10.5 小时”反推（用户 2026-12-14 给定）；
// 中断类故障由“现状可用度略低于 60%”反推。
const SDC_IMPACT = 0.415;
const IMPACT = 0.298;
// 备卡冗余占比：现状约 13%，容错组网后约 1.8%。
const RESERVE = 0.13;
const RESERVE_NEXT = 0.018;
// 机房级供电中断：现状按 5 年一遇计（假设）。
const SITE_OUTAGE_YEARS = 5;
// 2026-10-14 基线故障库：各对象 FIT 的分组合计，以及其中亚健康的部分。
const restBasis = {
  iod: { total: 213.03, slow: 0 }, // IO Die / D2D
  fabric: { total: 227.25, slow: 0 }, // 网卡、IO 转换板、L1/L2 互联设备
  node: { total: 742.99, slow: 0 }, // 模组连接、CPU、DDR、SSD
  power: { total: 287.63, slow: 0 }, // 柜级供电、液冷与风扇
  management: { total: 138.94, slow: 0 }, // 管理刀片、BMC
  storage: { total: 142.71, slow: 0 },
  software: { total: 436.08, slow: 0 },
};
const restTotal = Object.values(restBasis).reduce((sum, v) => sum + v.total, 0);
const rest = (key: keyof typeof restBasis) =>
  (REST_FIT * restBasis[key].total) / restTotal;

// ---------- 现有恢复链（2026-11-24 用户给定） ----------
// 进程重调度：成功率 0.3，耗时 240 秒；成功即恢复，失败转弹性恢复。
const PROCESS = { success: 0.3, hours: seconds(240) };
// CKPT 回滚：保存间隔 10 分钟、恢复 10 分钟、成功率 0.99、每次保存阻塞 4 秒。
// 回滚一次的耗时粗看是 间隔 / 2 + 恢复时间。
const CKPT_INTERVAL = seconds(600);
const CKPT_RESTORE = seconds(600);
const CKPT_BLOCK = seconds(4);
const REWORK = CKPT_INTERVAL / 2;
// 人工恢复 4 小时。
const MANUAL = 4;
/**
 * 恢复链：进程重调度成功即恢复，失败走弹性恢复；弹性恢复成功即恢复、不再走 CKPT 回滚，
 * 失败（1%）才走 CKPT 回滚；CKPT 回滚失败转人工（走法由用户 2026-12-13 确认）。
 * 现状没有弹性恢复（成功率为 0，不在链上）：进程重调度失败后直接走 CKPT 回滚，
 * 回滚失败再转人工（用户 2026-11-26 确认）。弹性恢复具备后才插到进程重调度和 CKPT 回滚之间。
 * 进程重调度、弹性恢复、CKPT 回滚失败时不消耗时间，只有成功才花掉这一级的耗时（用户 2026-12-03 确认）。
 * 假设：进程重调度的 240 秒已含重新加载，不另计回滚重算。
 */
const chain = (withProcess: boolean) =>
  makeLadder({
    ...(withProcess
      ? {
          process: {
            ...PROCESS,
            // 失败不消耗时间（用户 2026-12-03 确认）
            failHours: 0,
            rollback: false,
          },
        }
      : {}),
    // 弹性恢复成功即恢复：不回滚、不重算；失败才走 CKPT 回滚
    elastic: { success: 0, rollback: false },
    restart: { success: 0.99, hours: CKPT_RESTORE, failHours: 0 },
    manual: { success: 1, hours: MANUAL },
  });
const hard = (
  id: string,
  moduleId: string,
  name: string,
  fit: number,
  evidence: string,
): FaultMode => ({
  id,
  moduleId,
  name,
  kind: "hard",
  fit,
  // 中断类故障一定会被发现：检出率按 100% 计（用户 2026-11-26 确认），10 秒内检出。
  coverage: 1,
  detectHours: seconds(10),
  lateDetectHours: seconds(60),
  reworkHours: REWORK,
  ladder: chain(true),
  impact: IMPACT,
  evidence,
});
const silent = (
  id: string,
  moduleId: string,
  name: string,
  fit: number,
  evidence: string,
): FaultMode => ({
  id,
  moduleId,
  name,
  kind: "sdc",
  fit,
  // 90% 在 10 秒内在线检出；漏检的要到 48 小时后才被发现，期间的训练结果作废。
  coverage: 0.9,
  detectHours: seconds(10),
  lateDetectHours: 48,
  reworkHours: REWORK,
  // 假设：出错的核必须先隔离，重新调度进程无效，所以不走进程重调度。
  ladder: chain(false),
  impact: SDC_IMPACT,
  evidence,
});
// 亚健康不中断任务，性能损耗系数 0.1（影响系数）。检出率 0.8，检出后快照 / 降载 300 秒（用户给定）。
// 诊断时间：性能异常现状是小时级（按 2 小时计），网络异常 10 分钟（用户 2026-12-13 给定）。
// 假设（用户未给出）：没被自动检出的要靠人工巡检或业务侧反馈，按 4 小时后才发现。
const SLOW_LOSS = 0.1;
const SLOW_LATE = 4;
const slow = (
  id: string,
  moduleId: string,
  name: string,
  fit: number,
  detectHours: number,
  evidence: string,
): FaultMode => ({
  id,
  moduleId,
  name,
  kind: "slow",
  fit,
  coverage: 0.8,
  detectHours,
  lateDetectHours: SLOW_LATE,
  reworkHours: 0,
  ladder: makeLadder({
    replay: { success: 1, hours: seconds(300), rollback: false },
  }),
  impact: SLOW_LOSS,
  evidence:
    evidence +
    "；用户给定：检出率 0.8、快照 / 降载 300 秒、性能损耗系数 0.1。漏检的按 4 小时后才发现为假设",
});

const userScenario = "2026-11-12 周度用户场景";
const userRates = "用户 2026-12-13 给定";
const priorSplit =
  "其余中断类故障（占全部故障 19.8%，约 120 次/周）按 2026-10-14 基线故障库相对构成折算，属先验，待实测校准";
const slowAssumed =
  "光链路以外的亚健康合计占全部故障 2%（用户 2026-12-13 给定），内部怎么分用户没有给，属假设，待核实";

// 措施作用范围
/** NPU 其余部分的运行中断：与 AICore 相关的一部分（压测能筛掉），和其余部分。 */
const NPU = ["npu-core-fault", "npu-fault"];
const HARD = [
  ...NPU,
  "hbm-uce",
  "node-fault",
  "iod-fault",
  "optical-fault",
  "fabric-fault",
  "storage-fault",
  "power-fault",
  "management-fault",
  "software-fault",
];
const SDC = ["aicore-sdc", "other-sdc"];
const SLOW = ["node-slow", "optical-slow", "net-slow", "power-slow"];
/** 走“进程重调度 → 弹性恢复 → CKPT 回滚 → 人工”这条恢复链的故障模式。 */
const CHAINED = [...HARD, ...SDC];

const effect = (
  param: MeasureEffect["param"],
  op: MeasureEffect["op"],
  value: number,
  /** 实际最多能做到多少；不给则由推荐按比例估。 */
  cap?: number,
): MeasureEffect =>
  cap === undefined ? { param, op, value } : { param, op, value, cap };
const measure = (
  id: string,
  name: string,
  category: Measure["category"],
  modeIds: string[],
  effects: MeasureEffect[],
  rationale: string,
  options: Partial<
    Pick<Measure, "enabled" | "hold" | "evidence" | "applicability" | "source">
  > = {},
): Measure => ({
  id,
  name,
  category,
  modeIds,
  effects,
  applicability: options.applicability ?? 1,
  enabled: options.enabled ?? false,
  hold: options.hold ?? false,
  evidence: options.evidence ?? "assumed",
  rationale,
  source: options.source ?? "",
});
const user = {
  enabled: true,
  evidence: "planned" as const,
  source: "用户方案（2026-11-24）",
};

/** 默认措施库：可在“基础库”中增删改，也可随时从这里补回缺失的条目。 */
export function defaultMeasures(): Measure[] {
  return [
    // ---------- 组件级高可用：降低失效率 ----------
    measure(
      "aicore-screening",
      "AICore 静默故障压测",
      "prevent",
      ["aicore-sdc", "npu-core-fault"],
      // 用户确认做到 60%：推荐和甜点路线不再往上加码
      [effect("fit", "reduce", AICORE_SCREEN, AICORE_SCREEN)],
      "上线前与在网周期压测筛除有问题的核，AICore 静默故障消减 60%（用户 2026-12-13 确认，推荐和甜点路线不再往上加码）。叠加在线压测的 10%，AICore 静默故障每运行一周的损失从约 15.2 小时降到约 5.5 小时；再往下靠系统级的“静默故障在线检测”（检出率提升和漏检后的定期校验）。同一批压测也筛掉 NPU 其余部分里与 AICore 相关的运行中断（约 58 次/周，同样消减 60%）：这样做完组件级 MTBF 从 17 分钟到 51 分钟（用户 2026-12-14 给定）；与 AICore 相关的占比 68% 由 51 分钟反推，待核实。",
      user,
    ),
    measure(
      "hbm-ecc",
      "HBM 新纠错技术",
      "prevent",
      ["hbm-uce"],
      [effect("fit", "reduce", 0.6)],
      "新的纠错技术把一部分不可纠正错误变为可纠正，HBM 不可纠正错误消减 60%：每卡 850 FIT → 340 FIT，71 次/周 → 29 次/周（用户 2026-12-14 给定）。",
      user,
    ),
    measure(
      "optical-reliability",
      "Hi-One 下一代光模块",
      "prevent",
      ["optical-fault", "optical-slow"],
      [effect("fit", "reduce", 1 - OPTICAL_NEXT_FIT / OPTICAL_ALL_FIT)],
      `现状光模块光链路故障全集群每周 ${OPTICAL_ALL_WEEKLY} 次（每卡 ${OPTICAL_ALL_FIT.toFixed(0)} FIT）：打断任务的约 ${(ALL_WEEKLY * OPTICAL_SHARE).toFixed(0)} 次，不打断任务的亚健康约 ${(OPTICAL_ALL_WEEKLY - ALL_WEEKLY * OPTICAL_SHARE).toFixed(0)} 次。现状每卡配 ${OPTICAL_PER_CARD} 个光模块，打断任务的部分折合每个约 ${(OPTICAL_FIT / OPTICAL_PER_CARD).toFixed(0)} FIT。Hi-One 下一代光模块每个 ${OPTICAL_MODULE_NEXT_FIT} FIT，新组网每卡只配 ${OPTICAL_PER_CARD_NEXT} 个，所以每卡 ${OPTICAL_NEXT_FIT} FIT（每周 ${weeklyAtFit(OPTICAL_NEXT_FIT).toFixed(1)} 次，下降 ${((1 - OPTICAL_NEXT_FIT / OPTICAL_ALL_FIT) * 100).toFixed(1)}%；用户 2026-12-14 给定），打断任务和亚健康两部分按同一比例下降。`,
      user,
    ),
    measure(
      "online-screen",
      "在线压测增强与筛查",
      "prevent",
      ["node-fault", ...NPU, "aicore-sdc"],
      [effect("fit", "reduce", 0.1, 0.1)],
      "运行中周期压测并筛除异常资源，主要对 CPU、DDR、SSD 和 NPU 模组（含 AICore），失效率消减 10%；在线压测只能做到 10%，推荐和甜点路线不再往上加码。HBM 不计在内：用户给定 HBM 由新纠错技术从 71 次/周降到 29 次/周，正好是消减 60%，再叠加在线压测就对不上。压测占用的时间未计入。",
      user,
    ),
    measure(
      "memory-predict",
      "内存故障预测与主动隔离",
      "prevent",
      ["hbm-uce"],
      [effect("fit", "reduce", 0.3)],
      "根据可纠正错误的增长趋势提前隔离即将失效的存储单元，把一部分突发故障变成计划内处置。降低 30% 为示例取值，没有现成来源。",
      { source: "示例措施" },
    ),
    measure(
      "power-redundancy",
      "供电冗余与器件降额",
      "prevent",
      ["power-fault"],
      [effect("fit", "reduce", 0.5)],
      "增加电源冗余并对关键器件降额使用，减少保护后仍然掉电的情况。降低 50% 为示例取值，没有现成来源。",
      { source: "示例措施" },
    ),
    measure(
      "site-power-backup",
      "机房双路市电与后备电源",
      "prevent",
      ["site-power-outage"],
      [effect("fit", "reduce", 0.9)],
      "两路独立市电加 UPS 与柴油发电机，单路失电不再造成整个机房掉电：机房级供电中断从约 5 年一遇降到约 50 年一遇（降低 90%），机房供配电可用度从 99.991% 提到 99.999%。现状和降幅都是示例取值，用户只给了目标 99.999%，请按机房实际运行记录和供配电方案替换。",
      { enabled: true, source: "本工作台补充（2026-12-13）" },
    ),

    // ---------- 系统级：检测 ----------
    measure(
      "sdc-detection",
      "静默故障在线检测",
      "detect",
      SDC,
      [
        effect("coverage", "set", 0.95, 0.95),
        effect("lateDetectHours", "set", 12),
      ],
      "针对静默类故障，两部分能力算一项。在线检测：检出率从 90% 提到 95%，检测时间保持 10 秒，漏检分支减半；检出率做到 95% 为止，推荐和甜点路线不再往上加码。漏检后的定期校验（定期一致性校验与金标复算，用户 2026-12-14 确认并入本项）：漏检的静默故障从 48 小时后才被发现缩到 12 小时，12 小时为设计假设。两部分合起来漏检分支降到原来的八分之一：AICore 静默故障每运行一周的损失从组件级做完后的约 5.5 小时降到约 0.67 小时（按日历周计是 10.5 小时 → 0.65 小时）。",
      {
        ...user,
        source: "用户方案（2026-12-13；2026-12-14 并入漏检后的定期校验）",
      },
    ),
    measure(
      "slow-detect",
      "亚健康自感知",
      "detect",
      SLOW,
      [effect("coverage", "set", 0.9), effect("detectHours", "reduce", 0.97)],
      "针对亚健康类故障，整体算一项：检出率从 0.8 提到 0.9；诊断时间缩短 97%——性能异常诊断从小时级（2 小时）缩到分钟级（约 4 分钟），网络异常诊断从 10 分钟缩到秒级（约 18 秒）。检出后快照 / 降载 300 秒，性能损耗系数 0.1。需要区分真实亚健康与负载变化。",
      { ...user, source: "用户方案（2026-12-13）" },
    ),
    measure(
      "sdc-abft",
      "算子 ABFT 实时矩阵校验",
      "detect",
      ["aicore-sdc"],
      [effect("coverage", "reduce", 0.9), effect("overhead", "add", 0.001)],
      "在算子内做校验，捕获前一道检测剩余漏检中的 90%；代价是正常运行时约 0.1% 的吞吐损失。",
      { source: "扩展机制库 D-ABFT" },
    ),
    measure(
      "sdc-precision",
      "FP8 / FP4 计算路径静默检测",
      "detect",
      ["aicore-sdc"],
      [effect("coverage", "reduce", 0.95)],
      "为尚未验证的 FP8、FP4 计算路径单独增加检测，目标检出 95%。这两条路径占 AICore 静默风险的份额没有给出，适用比例暂取 0，填入份额后才计收益。",
      { applicability: 0, source: "扩展机制库 D-SDC-FP8、D-SDC-FP4" },
    ),
    measure(
      "net-sdc",
      "网络端到端静默检测",
      "detect",
      ["other-sdc"],
      [effect("coverage", "reduce", 0.95)],
      "对网络传输做端到端校验，目标检出 95% 的网络静默错误。基线故障库中网络占非 AICore 静默故障约 44%，适用比例据此取值。",
      { applicability: 0.44, source: "扩展机制库 D-NET-SDC" },
    ),

    // ---------- 系统级：恢复链，粒度从小到大 ----------
    // 就地恢复：成功后任务不回滚
    measure(
      "replay",
      "通信与算子重执行",
      "recover",
      [...NPU, "hbm-uce", "iod-fault", "optical-fault"],
      [
        effect("replay.success", "set", 0.8),
        effect("replay.hours", "set", seconds(5)),
        effect("replay.failHours", "set", seconds(10)),
      ],
      "瞬态中断先原地重执行：成功时 5 秒恢复且不回滚，失败白费 10 秒后走进程重调度。基线成功率 90%，再按各模块瞬态故障的占比折减（HBM 约 70% 为可重放的瞬态错误），综合取 80%。",
      { source: "基础机制 R-REPLAY" },
    ),
    measure(
      "link-local",
      "链路透明恢复",
      "recover",
      ["iod-fault", "optical-fault", "fabric-fault"],
      [
        effect("replay.success", "set", 0.5),
        effect("replay.hours", "set", seconds(2)),
      ],
      "瞬态链路异常在链路层纠错、重传或重训练，成功后训练继续，总停顿约 2 秒且不回滚。不能覆盖永久损坏。成功率尚无实测，暂取 50%，请按故障注入结果修改。",
      { source: "扩展机制库 R-LINK-LOCAL" },
    ),
    measure(
      "sdc-step-recover",
      "静默故障干净 step 恢复",
      "recover",
      SDC,
      [
        effect("replay.success", "set", 0.9),
        effect("replay.hours", "set", seconds(2)),
      ],
      "已检出的静默故障从保存在内存里的上一个干净 step 恢复：1 秒恢复，再重做 1 秒计算，不回滚。漏检后才发现的故障没有干净 step 可用，成功率按检出比例取 90%。",
      { source: "基础机制 R-SDC" },
    ),
    // 进程重调度
    measure(
      "fast-recover",
      "进程重调度",
      "recover",
      HARD,
      [
        effect("process.success", "set", PROCESS.success),
        effect("process.hours", "set", PROCESS.hours),
      ],
      "现有机制，一直在用，改进前后保持一致：成功率 0.3、耗时 240 秒。在方案里但标为“参数不改进”：推荐和甜点路线都不动它的参数；展开可以看成功率、耗时各做到多少值多少。基础机制的设计目标是成功率 0.95、耗时 60 秒。",
      {
        ...user,
        source: "用户方案（2026-12-13）；设计目标见基础机制 R-PROCESS",
        // 一直有、参数不改进：留在方案里，推荐和甜点路线不动它的参数
        hold: true,
      },
    ),
    // 弹性恢复
    measure(
      "elastic-recover",
      "弹性恢复",
      "contain",
      CHAINED,
      [
        effect("elastic.success", "set", 0.99),
        effect("elastic.hours", "set", seconds(60)),
      ],
      "以前没有。隔离并替换故障资源、重建通信域，成功率 0.99，耗时 60 秒；成功即恢复，不回滚、不重算，失败的 1% 才走 CKPT 回滚。",
      user,
    ),
    measure(
      "contain",
      "故障隔离与传播抑制",
      "contain",
      ["iod-fault", "fabric-fault"],
      [
        effect("replay.success", "set", 0.5),
        effect("replay.hours", "set", seconds(4.6)),
      ],
      "把互联故障限制在一个域内：全局停止变为 1 秒全局协调加 1/50 的域局部恢复，等效 4.6 秒，不回滚。成功率尚无实测，暂取 50%，请按故障注入结果修改。",
      { source: "扩展机制库 I-CONTAIN" },
    ),
    measure(
      "fabric-degrade",
      "网络绕行与降级运行",
      "contain",
      ["optical-fault", "fabric-fault"],
      [
        effect("replay.success", "set", 0.5),
        effect("replay.hours", "set", seconds(165.6)),
      ],
      "2 秒切换到备用路径后降速运行 30 分钟再恢复，整个降级期等效损失约 165.6 秒（相当于 30 分钟内损失 9.2% 的产能），不回滚。成功率尚无实测，暂取 50%，请按故障注入结果修改。",
      { source: "扩展机制库 R-FABRIC-DEGRADE" },
    ),
    measure(
      "control-continuity",
      "控制面异常下业务连续运行",
      "contain",
      ["management-fault"],
      [
        effect("replay.success", "set", 0.5),
        effect("replay.hours", "set", seconds(1)),
      ],
      "管理面故障不再升级成训练中断：数据面保持运行，训练停顿预算 0–1 秒，不回滚。成功率尚无实测，暂取 50%，请按故障注入结果修改。",
      { source: "扩展机制库 H-CONTROL-CONTINUITY" },
    ),
    // CKPT 回滚
    measure(
      "recovery-classify",
      "故障诊断与自动恢复编排",
      "recover",
      CHAINED,
      [effect("restart.success", "set", 0.999)],
      "候选：根据错误与遥测选择重试、进程重启、隔离换卡等动作，把 CKPT 回滚后还要人工升级的比例从 1% 降到 0.1%（CKPT 回滚成功率 99% → 99.9%）。只减少转人工的那一部分，不改变其余恢复时间。适用事件、误判与额外尝试的开销待验证；这些概率不是厂商实测指标。",
      { source: "扩展机制库 D-RECOVERY-CLASSIFY" },
    ),
    measure(
      "runtime-snapshot",
      "运行时初始化快照",
      "recover",
      [
        ...NPU,
        "hbm-uce",
        "node-fault",
        "iod-fault",
        "fabric-fault",
        "software-fault",
      ],
      [effect("restart.hours", "subtract", seconds(45))],
      "用初始化镜像恢复运行时，启动阶段从 60 秒缩到 15 秒。只扣这一阶段节省的时间，保留恢复时间的其余部分；同一恢复时间上的多项阶段节省只取最大的一项，不累加。",
      { source: "扩展机制库 R-RUNTIME-SNAPSHOT" },
    ),
    measure(
      "warm-process",
      "预热进程与可信状态接替",
      "recover",
      ["software-fault"],
      [effect("restart.hours", "subtract", seconds(40))],
      "保持预热的备用进程，启动阶段从 60 秒缩到 20 秒。只扣这一阶段节省的时间，保留恢复时间的其余部分；同一恢复时间上的多项阶段节省只取最大的一项，不累加。",
      { source: "扩展机制库 R-WARM-PROCESS" },
    ),
    measure(
      "hccl-elastic",
      "HCCL 通信域弹性重建",
      "recover",
      [...NPU, "iod-fault", "fabric-fault", "software-fault"],
      [effect("restart.hours", "subtract", seconds(45))],
      "通信重建阶段从 60 秒压到 15 秒。只扣这一阶段节省的时间，保留恢复时间的其余部分；同一恢复时间上的多项阶段节省只取最大的一项，不累加。",
      { source: "扩展机制库 R-HCCL-ELASTIC" },
    ),
    measure(
      "cann-graph",
      "CANN 图准备与启动缓存",
      "recover",
      [...NPU, "node-fault", "fabric-fault", "software-fault"],
      [effect("restart.hours", "subtract", seconds(22.5))],
      "缓存图编译与准备结果，图准备阶段从 30 秒降到 7.5 秒。只扣这一阶段节省的时间，保留恢复时间的其余部分；同一恢复时间上的多项阶段节省只取最大的一项，不累加。",
      { source: "扩展机制库 R-CANN-GRAPH" },
    ),
    measure(
      "lossless-checkpoint",
      "无损检查点压缩",
      "recover",
      CHAINED,
      [effect("restart.hours", "subtract", seconds(20))],
      "检查点压缩后读取 30 秒、解压 10 秒，读取阶段从 60 秒降到 40 秒。只扣这一阶段节省的时间，保留恢复时间的其余部分；同一恢复时间上的多项阶段节省只取最大的一项，不累加。不改变保存周期。",
      { source: "扩展机制库 C-LOSSLESS" },
    ),
    // 人工恢复
    measure(
      "fault-agent",
      "智能故障管理 Agent",
      "recover",
      CHAINED,
      [effect("manual.hours", "set", 1)],
      "自动定位并给出处置方案，人工恢复时间从 4 小时缩到 1 小时。静默故障漏检后仍要 48 小时才被发现，不在这一项里改变。",
      user,
    ),

    // ---------- 系统级：检查点 ----------
    measure(
      "fast-checkpoint",
      "CKPT 回滚优化",
      "checkpoint",
      CHAINED,
      [
        effect("reworkHours", "set", seconds(120) / 2),
        effect("restart.hours", "set", seconds(300)),
        effect("overhead", "set", seconds(0.1) / seconds(120)),
      ],
      "保存间隔从 10 分钟缩到 2 分钟（平均回滚重算 5 分钟 → 1 分钟），恢复时间从 10 分钟缩到 5 分钟，每次保存的阻塞从 4 秒降到 0.1 秒（保存开销 0.66% → 0.08%）。CKPT 回滚成功率 0.99 不变。",
      user,
    ),

    // ---------- 系统级：备卡冗余 ----------
    measure(
      "tolerant-fabric",
      "容错组网",
      "tolerate",
      [],
      // 做到 1.8% 就是方案的终点：推荐和甜点路线不再往下加码
      [effect("reserve", "set", RESERVE_NEXT, RESERVE_NEXT)],
      `缩小降级调度的颗粒度：原来坏一张卡要把所在的 128 张卡整组调度出去，容错组网后只调度 8 张，为容错预留的备卡随之减少，备卡冗余占比从约 ${(RESERVE * 100).toFixed(0)}% 降到约 ${(RESERVE_NEXT * 100).toFixed(1)}%。这部分算力与故障多少无关，直接乘在可用度上。`,
      { ...user, source: "用户方案（2026-12-13）" },
    ),
  ];
}

export function defaultCoreModel(): CoreModel {
  const module = (
    id: string,
    groupId: string,
    name: string,
    note: string,
    options: {
      unitsPerCard?: number;
      anchor?: string;
      scaling?: "per-card" | "fixed";
      fixedTarget?: number;
    } = {},
  ) => ({
    id,
    groupId,
    name,
    unitsPerCard: options.unitsPerCard ?? 1,
    scaling: options.scaling ?? ("per-card" as const),
    fixedTarget: options.fixedTarget ?? null,
    importance: 1,
    complexity: null,
    anchor: options.anchor ?? id,
    note,
  });
  return {
    schemaVersion: coreModelVersion,
    name: "50 万卡训练集群 · 周度可用度",
    scenario: {
      cards: 500000,
      hours: 168,
      target: 0.95,
      // 用户给定：10 万卡 99%、50 万卡 95%。
      targetCurve: [
        { cards: 100000, target: 0.99 },
        { cards: 500000, target: 0.95 },
      ],
      // CKPT 保存：每 10 分钟阻塞 4 秒。
      overhead: CKPT_BLOCK / (CKPT_INTERVAL + CKPT_BLOCK),
      // 备卡冗余占比：现状约 13%。
      reserve: RESERVE,
      // 用户 2026-12-13 给定：单个窗口的达标比例要求 80%。
      passRatio: 0.8,
    },
    groups: [
      { id: "compute", name: "计算" },
      { id: "network", name: "网络" },
      { id: "storage", name: "存储" },
      { id: "facility", name: "供电、冷却与管理" },
      { id: "software", name: "软件与调度" },
    ],
    modules: [
      module("aicore", "compute", "AICore", "NPU 内的计算核；只承载静默分支"),
      module(
        "npu",
        "compute",
        "NPU 其余部分",
        "SRAM、逻辑、封装等除 AICore 静默以外的 NPU 故障",
      ),
      module("hbm", "compute", "HBM", "按每卡等效 FIT 计，不再乘 HBM 颗数"),
      module("node", "compute", "节点与板级", "CPU、DDR、SSD、模组与板级连接"),
      module(
        "iod-l1",
        "network",
        "IO Die 与 L1 互联",
        "片内 IO Die、D2D 通路",
        {
          anchor: "l1",
        },
      ),
      module(
        "optical",
        "network",
        "光模块与光链路",
        "按每卡等效 FIT 计：全集群每周 460 次（含亚健康），其中打断任务的约 309 次（每卡 3673 FIT），亚健康约 151 次。现状每卡配 8 个光模块，打断任务的部分折合每个约 459 FIT",
        { anchor: "optical" },
      ),
      module(
        "l2-fabric",
        "network",
        "L2 / Leaf / Spine 与网卡",
        "UB 网卡、IO 转换板、L1/L2 互联设备",
        { anchor: "l2" },
      ),
      module("storage", "storage", "存储系统", "共享检查点与存储服务"),
      module("power", "facility", "柜级供电与冷却", "柜级供电、液冷与风扇"),
      module(
        "site-power",
        "facility",
        "机房供配电",
        "市电、变配电、UPS。一次中断全集群停机数小时，目标单独指定，不参与按权重分配",
        { scaling: "fixed", fixedTarget: 0.99999 },
      ),
      module("management", "facility", "管理面", "管理刀片、BMC"),
      module("software", "software", "软件与未归因", "调度、框架及未归因故障"),
    ],
    modes: [
      silent(
        "aicore-sdc",
        "aicore",
        "静默数据错误",
        AICORE_SDC_FIT,
        userScenario +
          "：静默故障占全部故障（含亚健康）1.4%，AICore 占其中 85%（约 7.2 次/周）；检出率 90%，漏检后 48 小时才发现，每周损失约 10.5 小时（每运行一周约 15.2 小时）",
      ),
      hard(
        "npu-core-fault",
        "npu",
        "AICore 相关运行中断",
        NPU_CORE_FIT,
        userRates +
          "：NPU 其余部分占全部故障 14%（2026-12-14 更正），约 85 次/周；其中与 AICore 相关、压测能筛掉的部分按 68% 计（约 58 次/周），由“做完组件级 MTBF 到 51 分钟”反推，待核实",
      ),
      hard(
        "npu-fault",
        "npu",
        "其余运行中断",
        NPU_OTHER_FIT,
        userRates +
          "：NPU 其余部分占全部故障 14%（2026-12-14 更正），约 85 次/周；扣掉与 AICore 相关的 68%，剩下约 27 次/周",
      ),
      hard(
        "hbm-uce",
        "hbm",
        "不可纠正错误",
        HBM_FIT,
        "用户 2026-12-14 给定：HBM 每卡 850 FIT，约 71 次/周（占全部故障约 11.8%）",
      ),
      hard("node-fault", "node", "节点与板级中断", rest("node"), priorSplit),
      slow(
        "node-slow",
        "node",
        "性能异常降速",
        PERF_SLOW_FIT,
        seconds(7200),
        "性能异常（降频、慢节点拖慢作业）：现状诊断是小时级，按 2 小时计。" +
          slowAssumed,
      ),
      hard("iod-fault", "iod-l1", "IO Die 通路失效", rest("iod"), priorSplit),
      hard(
        "optical-fault",
        "optical",
        "光模块光链路失效",
        OPTICAL_FIT,
        userRates + "：中断类的光模块光链路故障占全部故障 51%，约 309 次/周",
      ),
      slow(
        "optical-slow",
        "optical",
        "光链路异常降速",
        OPTICAL_SLOW_FIT,
        seconds(600),
        "光链路亚健康（误码、抖动后降速，不打断任务）：用户 2026-12-14 给定光模块光链路故障合计 460 次/周（含亚健康），扣掉打断任务的约 309 次/周，剩下约 151 次/周。诊断时间按网络异常的 10 分钟计",
      ),
      hard(
        "fabric-fault",
        "l2-fabric",
        "互联设备与网卡中断",
        rest("fabric"),
        priorSplit,
      ),
      slow(
        "net-slow",
        "l2-fabric",
        "网络异常降速",
        NET_SLOW_FIT,
        seconds(600),
        "网络异常（丢包、抖动后降速，不含光链路）：现状诊断要 10 分钟。" +
          slowAssumed,
      ),
      hard(
        "storage-fault",
        "storage",
        "存储服务故障",
        rest("storage"),
        priorSplit,
      ),
      hard("power-fault", "power", "掉电与过热保护", rest("power"), priorSplit),
      slow(
        "power-slow",
        "power",
        "散热异常降频",
        POWER_SLOW_FIT,
        seconds(300),
        slowAssumed + "；检出需 5 分钟为假设",
      ),
      {
        id: "site-power-outage",
        moduleId: "site-power",
        name: "机房级供电中断",
        kind: "hard",
        // 示例假设：现状约 5 年一遇、恢复 4 小时（99.991%）；目标 99.999% 相当于约 46 年才允许一次。
        // FIT 按“一个机房一套供配电”计，不随卡数变化。
        fit: 1e9 / (SITE_OUTAGE_YEARS * 8760),
        coverage: 1,
        detectHours: 0,
        lateDetectHours: 0,
        reworkHours: REWORK,
        // 不能自动恢复：需要人工恢复供电并重新拉起整个集群。
        ladder: makeLadder({ manual: { success: 1, hours: MANUAL } }),
        impact: 1,
        evidence:
          "示例假设：现状约 5 年一遇、人工恢复 4 小时（99.991%）；目标 99.999% 相当于约 46 年才允许一次。用户只给了目标，现状请替换为机房供配电的实际运行记录",
      },
      hard(
        "management-fault",
        "management",
        "管理面异常影响作业",
        rest("management"),
        priorSplit,
      ),
      hard(
        "software-fault",
        "software",
        "软件与未归因中断",
        rest("software"),
        priorSplit,
      ),
      silent(
        "other-sdc",
        "software",
        "其余静默数据错误",
        OTHER_SDC_FIT,
        userScenario + "：静默故障中非 AICore 的 15%，部件归属待补",
      ),
    ],
    measures: defaultMeasures(),
    allocation: {
      method: "achievable",
      complexityBasis: "fit",
      customWeights: {},
    },
    source:
      "故障率按用户 2026-12-13 给定的数据设定：现状 MTBF 17 分钟；全部故障里，中断类的光模块光链路故障占 51%，HBM 占 15%，NPU 其余部分占 14%，亚健康占 2%，静默占 1.4%。其余中断类故障的模块拆分取自现有基线故障库，属先验。亚健康内部的拆分、一次故障的影响范围、机房供配电的现状为反推或假设值。恢复链取自 2026-11-24 用户给出的现有措施与预计改进，中断类故障检出率按 100% 计。措施库取自用户方案、现有基础机制和扩展机制库。",
  };
}
