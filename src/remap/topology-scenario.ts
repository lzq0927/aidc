import { defaultCoreModel } from "./defaults";
import {
  parseCoreModel,
  recoveryLevels,
  type CoreModel,
  type FaultMode,
  type Measure,
  type MeasureEffect,
  type RecoveryClassKey,
} from "./model";
import { applyMeasures, assess } from "./assess";
import {
  presetTopology,
  syncTopology,
  tierCards,
  topologyCounts,
} from "./topology";

/** 组网口径的给定输入与假设；改这里即可重新标定。 */
export const topologyInputs = {
  /** 目标：1 万卡 98.5%、10 万卡 97%、50 万卡 95%（沿用用户此前给定的对照）。 */
  targetCurve: [
    { cards: 10000, target: 0.985 },
    { cards: 100000, target: 0.97 },
    { cards: 500000, target: 0.95 },
  ],
  /**
   * 消除光链路问题之后的系统 MTBF：万卡 30 小时（10 万卡 3 小时、20 万卡 1.5 小时、50 万卡 0.6 小时，
   * 与卡数成反比；用户 2026-12-28 给定）。折合每卡 3333 FIT，含 Hi-ONE。
   */
  clearedMtbfHours: 30,
  /** Hi-ONE：下一代现状就用它，每个 50 FIT（用户给定）；数量由组网给出，默认与 NPU 1:1。 */
  hiOneFit: 50,
  /** 光链路：按以前代际的统计（脏污等），每条 1500 FIT（用户给定）。 */
  linkFit: 1500,
  /** 检查点：每 10 分钟保存一次，每次阻塞 4 秒（用户给定），公共开销 0.66%，方案里不改。 */
  checkpointIntervalSeconds: 600,
  checkpointBlockSeconds: 4,
  /**
   * 换路重传与降 lane 的性能损失：切换 2 秒，之后降速运行 30 分钟、期间损失 9.2% 的产能
   * （取自扩展机制库“网络绕行与降级运行”，待用实测替换）。
   */
  linkSwitchSeconds: 2,
  linkDegradedSeconds: 1800,
  linkDegradedLoss: 0.092,
  /**
   * 带冗余保护的光链路出故障时，换路重传与降 lane 能接住多少。接住的不打断任务、不计入故障次数
   * （算作 MTBF 的补偿，归组件级高可用），只留下降速期间的性能损失；接不住的走弹性恢复。
   * 0.9 是假设：两条冗余路径同时出问题或器件彻底失效时接不住。
   */
  linkProtectCoverage: 0.9,
  /**
   * 用户 2026-12-29 给的恢复方式占比（占全部故障次数）：依次是无感、step 级、弹性、进程级、任务级；
   * 进程级写的是“0~1%”，这里取中间值。人工恢复没有给，是余下的部分。
   * 比较口径：故障构成按现状（不计降故障率的措施），被换路重传与降 lane 接住的光链路故障计为无感。
   */
  recoveryTargets: {
    pod16: {
      quiet: 0.21,
      replay: 0.08,
      process: 0.7,
      elastic: 0.005,
      restart: 0.01,
    },
    pod72: {
      quiet: 0.71,
      replay: 0.1,
      process: 0.18,
      elastic: 0.005,
      restart: 0.01,
    },
  } as Record<string, Partial<Record<RecoveryClassKey, number>>>,
  /**
   * 进程重调度（进程级恢复）管哪些故障。用户 2026-12-29 说明：以前说的 30% 是统计出来的占比，不是成功率。
   * 这里按故障模式对应：故障局限在单卡的计算、内存或软件上时，把出错的进程重新调度拉起即可；
   * 链路、互联、节点、供电、存储、管理面的故障影响连通性、整节点或公共服务，重调度一个进程解决不了。
   * 这四种故障在上一代（默认场景）打断任务的故障里合计占 30%，与统计值一致；对应关系是假设，待确认。
   */
  processModeIds: ["npu-core-fault", "npu-fault", "hbm-uce", "software-fault"],
  processSuccess: 1,
  /**
   * 无感恢复：每种部件的故障各有各的机制。比例是“这种故障里有多少属于该机制能接住的类型”，
   * 是假设，待用内部数据替换；取值使两种给定组网算出的恢复方式占比与用户给的大致对上。
   */
  quietMeasures: [
    {
      id: "quiet-interconnect",
      name: "互联冗余通路切换",
      modeIds: ["iod-fault", "hi-one-fault", "fabric-fault"],
      share: 0.9,
      seconds: 5,
      how: "互联部件（IO Die 通路、Hi-ONE、交换设备与网卡）有多平面或冗余端口：一路失效时流量切到其余通路，任务不中断",
    },
    {
      id: "quiet-infra",
      name: "供电、存储、管理面冗余切换",
      modeIds: ["power-fault", "storage-fault", "management-fault"],
      share: 0.9,
      seconds: 5,
      how: "电源与散热 N+1、存储多副本多路径、管理面主备：单点失效时切到冗余件，任务不中断",
    },
    {
      id: "quiet-node",
      name: "节点部件冗余与在线隔离",
      modeIds: ["node-fault"],
      share: 0.6,
      seconds: 10,
      how: "节点内的 CPU 核、内存条、盘、风扇、电源模块出错时在线隔离或切到冗余件（内存页下线、核下线、盘冗余），节点不下电、任务不中断；整节点宕机接不住",
    },
    {
      id: "quiet-memory",
      name: "HBM 在线修复与隔离",
      modeIds: ["hbm-uce"],
      share: 0.8,
      seconds: 10,
      how: "HBM 出现不可纠正错误的区域在线换到备用行或下线坏页，数据由上层重取，任务不中断",
    },
    {
      id: "quiet-runtime",
      name: "软件运行时自愈",
      modeIds: ["software-fault"],
      share: 0.6,
      seconds: 20,
      how: "驱动、固件和运行时的可恢复异常在原地复位重试，对训练任务透明",
    },
  ],
  /** step 级恢复：只重做出错的这一个 step。每种故障能这样恢复的比例不同（假设）。 */
  stepMeasures: [
    {
      id: "step-recompute",
      name: "AICore 异常 step 重算",
      modeIds: ["npu-core-fault"],
      share: 0.7,
      seconds: 30,
      how: "AICore 的瞬时计算异常：复位出错的核，回到这个 step 的起点重算；持续性的坏核要隔离换卡，走弹性恢复",
    },
    {
      id: "step-retry",
      name: "HBM 与软件异常 step 重试",
      modeIds: ["hbm-uce", "software-fault"],
      share: 0.5,
      seconds: 30,
      how: "没被在线修复或自愈接住的 HBM 错误和软件异常里，可重入的部分丢掉这个 step 的结果重做；其余的 HBM 错误换卡（弹性恢复），软件异常重新调度进程",
    },
  ],
  /** 弹性恢复只对“换掉故障资源就能继续”的硬件故障有用；软件、存储、管理面、机房供电的故障不走这一级。 */
  elasticModeIds: [
    "npu-core-fault",
    "npu-fault",
    "hbm-uce",
    "node-fault",
    "iod-fault",
    "hi-one-fault",
    "link-fault",
    "fabric-fault",
    "power-fault",
  ],
} as const;

const fixed = (value: number, digits = 0) => value.toFixed(digits);
const pct = (value: number, digits = 1) => (value * 100).toFixed(digits) + "%";

/** 恢复链两个档位互换（故障模式的阶梯和措施的效果一起换）。 */
function swapLevels(model: CoreModel, a: "process", b: "elastic") {
  for (const mode of model.modes) {
    const ladder = mode.ladder,
      keep = ladder[a];
    ladder[a] = ladder[b];
    ladder[b] = keep;
  }
  const swap = (param: string) =>
    param.startsWith(a + ".")
      ? b + param.slice(a.length)
      : param.startsWith(b + ".")
        ? a + param.slice(b.length)
        : param;
  for (const measure of model.measures)
    for (const effect of measure.effects)
      effect.param = swap(effect.param) as MeasureEffect["param"];
}

/**
 * 组网口径的场景：以默认 50 万卡模型的故障库、恢复链和措施库为底，按组网重新搭。
 * 与默认场景、1 万卡场景都是独立的输入：不改它们，也不会自动套用到已保存的模型上。
 *
 * 与原口径的差别：
 * - 先定组网：pod、超节点、超节点数决定集群规模；组网的部件表和连接表给出 Hi-ONE、光链路的数量。
 * - 互联拆成两个对象：Hi-ONE（每个 50 FIT，现状就用它）和光链路（每条 1500 FIT）。
 * - 其余故障率在 50 万卡基线上统一乘一个系数，使“消除光链路问题后”的万卡 MTBF 是给定的 30 小时。
 * - 不再按恢复域折算：中断类和静默故障一次按打断整个任务计（系数 1），损失多少看它以哪种方式恢复。
 * - 恢复方式分六类，粒度从小到大：无感恢复（任务不中断）、step 级、弹性、进程级、任务级、人工恢复。
 *   每种故障的恢复链由实际管它的措施组成，各不相同；现状只有进程级（管单卡计算、内存和软件故障）、任务级和人工。
 * - 换路重传与降 lane 归组件级高可用：接住的光链路故障算作 MTBF 的补偿，不计入故障次数和恢复方式统计。
 * - 系统 MTBF 只数打断任务的故障，无感恢复的不算。
 */
export function topologyScenario(preset = "pod72", tiers = 1): CoreModel {
  const I = topologyInputs,
    model = defaultCoreModel();
  model.scenario.targetCurve = I.targetCurve.map((p) => ({ ...p }));
  model.scenario.reserve = 0;
  const overhead =
    I.checkpointBlockSeconds /
    (I.checkpointIntervalSeconds + I.checkpointBlockSeconds);
  model.scenario.overhead = overhead;
  // 不按恢复域折算：打断任务的故障系数都是 1；亚健康保留性能损失系数
  for (const mode of model.modes) if (mode.kind !== "slow") mode.impact = 1;
  // 原来的“进程重调度”归进程级，“弹性恢复”归 step 级；step 级粒度更小，排在前面先试
  swapLevels(model, "process", "elastic");

  // ---------- 互联：Hi-ONE 与光链路 ----------
  const at = model.modules.findIndex((m) => m.id === "optical"),
    template = model.modes.find((m) => m.id === "fabric-fault")!,
    hard = (
      id: string,
      moduleId: string,
      name: string,
      fit: number,
      evidence: string,
    ): FaultMode => ({
      ...structuredClone(template),
      id,
      moduleId,
      name,
      fit,
      evidence,
    });
  model.modules.splice(
    at,
    1,
    {
      ...model.modules[at],
      id: "hi-one",
      name: "Hi-ONE",
      anchor: "hi-one",
      unitSource: "topology",
      note: `每个 ${I.hiOneFit} FIT，下一代现状就用它（用户给定）。数量取自组网的部件表，默认与 NPU 1:1`,
    },
    {
      ...model.modules[at],
      id: "optical-link",
      name: "光链路",
      anchor: "optical",
      unitSource: "topology",
      note: `每条 ${I.linkFit} FIT，取自以前代际的统计（脏污等；用户给定）。条数取自组网的连接表：各层光链路折合到每卡后相加`,
    },
  );
  const fabric = model.modules.find((m) => m.id === "l2-fabric")!;
  fabric.name = "交换设备与网卡";
  model.modules.find((m) => m.id === "iod-l1")!.name = "IO Die";
  model.modes = model.modes.filter((m) => m.moduleId !== "optical");
  const fabricAt = model.modes.findIndex((m) => m.id === "fabric-fault");
  model.modes.splice(
    fabricAt,
    0,
    hard(
      "hi-one-fault",
      "hi-one",
      "Hi-ONE 失效",
      I.hiOneFit,
      `用户 2026-12-28 给定：Hi-ONE 每个 ${I.hiOneFit} FIT，数量按 NPU 1:1`,
    ),
    hard(
      "link-fault",
      "optical-link",
      "光链路故障",
      I.linkFit,
      `用户 2026-12-28 给定：按以前代际的统计（脏污等），每条 ${I.linkFit} FIT。现状没有换路重传和降 lane，每次都打断任务`,
    ),
  );
  // 进程级恢复按故障模式对应：只管单卡计算、内存和软件故障（统计占比约 30%），其余故障现状直接走任务级
  for (const mode of model.modes)
    if (mode.ladder.elastic.success > 0)
      mode.ladder.elastic.success = (
        I.processModeIds as readonly string[]
      ).includes(mode.id)
        ? I.processSuccess
        : 0;

  // ---------- 措施：系统级的按六类恢复方式分开 ----------
  // 去掉与新口径重叠的条目：光模块换代、容错组网，以及原来笼统写在“就地恢复”一级上的几项候选
  const dropped = new Set([
    "optical-reliability",
    "tolerant-fabric",
    "replay",
    "link-local",
    "contain",
    "fabric-degrade",
    "control-continuity",
  ]);
  model.measures = model.measures.filter((m) => !dropped.has(m.id));
  for (const measure of model.measures) {
    const optical = measure.modeIds.includes("optical-fault"),
      // 作用于整条恢复链的措施：Hi-ONE 和光链路两种故障都算进去
      chainWide = optical && measure.modeIds.includes("storage-fault");
    measure.modeIds = measure.modeIds.filter(
      (id) => id !== "optical-fault" && id !== "optical-slow",
    );
    if (chainWide) measure.modeIds.push("hi-one-fault", "link-fault");
  }
  const measure = (id: string) => model.measures.find((m) => m.id === id)!;
  const hours = (seconds: number) => seconds / 3600,
    switchHours = hours(I.linkSwitchSeconds),
    degradedHours = hours(I.linkDegradedSeconds),
    protectHours = switchHours + degradedHours,
    protectLoss =
      (switchHours + degradedHours * I.linkDegradedLoss) / protectHours,
    made = {
      applicability: 1,
      enabled: true,
      hold: false,
      evidence: "planned" as const,
      source: "用户方案（2026-12-29），比例为反推",
    },
    // 组件级：换路重传与降 lane，接住的光链路故障算作 MTBF 的补偿
    protect: Measure = {
      ...made,
      id: "link-protect",
      name: "光链路换路重传与降 lane",
      category: "prevent",
      modeIds: ["link-fault"],
      effects: [
        {
          param: "quiet.success",
          op: "set",
          value: I.linkProtectCoverage,
          cap: 1,
        },
        { param: "quiet.hours", op: "set", value: protectHours },
        { param: "quiet.impact", op: "set", value: protectLoss },
      ],
      source: "用户方案（2026-12-29），比例与性能损失为假设",
      rationale: `组件级高可用，算作 MTBF 的补偿（用户 2026-12-29）。现状没有。带冗余保护的光链路出错时换到冗余路径重传，或者关掉坏的 lane 降速运行：接住的 ${pct(I.linkProtectCoverage, 0)}（假设）不打断任务、不计入故障次数，系统 MTBF 相应变长；接不住的照常按光链路故障处理。代价是性能损失：切换 ${I.linkSwitchSeconds} 秒，之后降速运行 ${I.linkDegradedSeconds / 60} 分钟、期间损失 ${pct(I.linkDegradedLoss)} 的产能，折合每次约 ${fixed((switchHours + degradedHours * I.linkDegradedLoss) * 3600)} 秒，计入可用度（待用实测替换）。只对带冗余保护的光链路有用：适用范围取组网连接表里带保护的光链路占比。`,
      requires: "link-protection",
    },
    // 无感恢复：每项管一类部件
    quiet: Measure[] = I.quietMeasures.map(
      (q): Measure => ({
        ...made,
        id: q.id,
        name: q.name,
        category: "contain",
        modeIds: [...q.modeIds],
        effects: [
          { param: "quiet.success", op: "set", value: q.share, cap: 1 },
          { param: "quiet.hours", op: "set", value: hours(q.seconds) },
          { param: "quiet.impact", op: "set", value: 1 },
        ],
        rationale: `${q.how}。这类故障里 ${pct(q.share, 0)} 属于能这样接住的类型，每次切换约 ${q.seconds} 秒；接不住的继续走后面的恢复链。比例是假设，待用内部数据替换。`,
      }),
    ),
    step: Measure[] = I.stepMeasures.map(
      (q): Measure => ({
        ...made,
        id: q.id,
        name: q.name,
        category: "recover",
        modeIds: [...q.modeIds],
        effects: [
          { param: "replay.success", op: "set", value: q.share, cap: 1 },
          { param: "replay.hours", op: "set", value: hours(q.seconds) },
          { param: "replay.failHours", op: "set", value: hours(q.seconds) },
        ],
        rationale: `${q.how}。任务不退出，约 ${q.seconds} 秒，不回滚检查点；走到这一级的故障里 ${pct(q.share, 0)} 能这样恢复（假设，待用内部数据替换）。`,
      }),
    );
  // 组件级的放在组件级措施后面，系统级的按恢复方式的粒度排在进程重调度前面
  const lastPrevent = model.measures.reduce(
    (at, m, index) => (m.category === "prevent" ? index : at),
    -1,
  );
  model.measures.splice(lastPrevent + 1, 0, protect);
  model.measures.splice(
    model.measures.indexOf(measure("fast-recover")),
    0,
    ...quiet,
    ...step,
  );
  const sdcStep = measure("sdc-step-recover");
  sdcStep.enabled = true;
  sdcStep.rationale =
    "静默故障被在线检测发现后，丢掉出错的这个 step 的结果，从干净状态重算（step 级恢复）：成功率 0.9，约 2 秒；不成功的再走任务级恢复。";
  const elastic = measure("elastic-recover");
  elastic.name = "弹性恢复";
  elastic.modeIds = [...I.elasticModeIds];
  elastic.rationale =
    "以前没有。持续性的硬件故障：隔离故障的卡、节点或链路，用备份卡补上或缩容，重建通信域后从当前 step 继续：成功率 0.99，耗时 60 秒，不回滚、不重算；失败的 1% 走后面的恢复链。软件、存储、管理面和机房供电的故障换资源解决不了，不走这一级。";
  const reschedule = measure("fast-recover");
  reschedule.modeIds = [...I.processModeIds];
  for (const effect of reschedule.effects)
    if (effect.param === "elastic.success") effect.value = I.processSuccess;
  reschedule.rationale =
    "现有机制，一直在用，改进前后保持一致（进程级恢复）：把出错的进程重新调度拉起，耗时 240 秒。只管故障局限在单卡计算、内存或软件上的四种故障（AICore 相关运行中断、NPU 其余运行中断、HBM 不可纠正错误、软件与未归因中断）；链路、互联、节点、供电、存储、管理面的故障它解决不了，现状直接走任务级恢复。以前说的 30% 是这几种故障在全部故障里的统计占比，不是成功率（用户 2026-12-29）；对应到哪几种故障是假设，待确认。在方案里但标为“参数不改进”。";
  const rollback = measure("fast-checkpoint");
  rollback.effects = rollback.effects.filter(
    (e) => e.param === "restart.hours",
  );
  rollback.rationale = `任务级恢复（整个任务从检查点恢复）的恢复时间从 10 分钟缩到 5 分钟。保存间隔保持 ${I.checkpointIntervalSeconds / 60} 分钟（平均回滚重算 5 分钟不变），每次保存仍阻塞 ${I.checkpointBlockSeconds} 秒（公共开销 ${pct(overhead, 2)} 不变），成功率 0.99 不变。`;
  measure("fault-agent").rationale =
    "自动定位并给出处置方案，人工恢复时间从 4 小时缩到 1 小时。静默故障漏检后仍要 48 小时才被发现，不在这一项里改变。";
  measure("aicore-screening").rationale =
    "上线前与在网周期压测筛除有问题的核，AICore 静默故障消减 60%；同一批压测也筛掉 NPU 其余部分里与 AICore 相关的运行中断，同样消减 60%。比例沿用 50 万卡方案（用户 2026-12-13 确认），推荐和甜点路线不再往上加码。";
  measure("online-screen").rationale =
    "运行中周期压测并筛除异常资源，主要对 CPU、DDR、SSD 和 NPU 模组（含 AICore），失效率消减 10%；在线压测只能做到 10%，推荐和甜点路线不再往上加码。HBM 不计在内。压测占用的时间未计入。";
  measure("sdc-detection").rationale =
    "针对静默类故障，两部分能力算一项。在线检测：检出率从 90% 提到 95%，检测时间保持 10 秒，漏检分支减半；检出率做到 95% 为止。漏检后的定期校验（定期一致性校验与金标复算）：漏检的静默故障从 48 小时后才被发现缩到 12 小时，12 小时为设计假设。两部分合起来漏检分支降到原来的八分之一。";
  measure("slow-detect").rationale =
    "针对亚健康类故障，整体算一项：检出率从 0.8 提到 0.9；诊断时间缩短 97%——性能异常诊断从小时级（2 小时）缩到分钟级（约 4 分钟），网络异常诊断从 10 分钟缩到秒级（约 18 秒）。检出后降载 300 秒，任务不中断（按无感恢复统计），性能损失系数 0.1。";
  // 候选措施的说明里换成组网口径的叫法
  const reword: Array<[RegExp, string]> = [
    [/走进程重调度/g, "走后面的恢复链"],
    [/CKPT 回滚后还要人工升级/g, "任务级恢复后还要人工升级"],
    [/（CKPT 回滚成功率/g, "（任务级恢复成功率"],
    [/光模块光链路/g, "光链路"],
  ];
  for (const m of model.measures)
    for (const [from, to] of reword)
      m.rationale = m.rationale.replace(from, to);

  // ---------- 组网 ----------
  model.topology = presetTopology(preset, tiers);
  syncTopology(model);
  const topology = model.topology,
    counts = topologyCounts(topology);

  // ---------- 其余故障率：统一乘系数，使消除光链路问题后的万卡 MTBF 等于给定值 ----------
  // Hi-ONE 和光链路按器件数据定，机房供配电按“几年一遇”定，都不随这个系数变。
  const reference = {
      ...model,
      scenario: { ...model.scenario, cards: tierCards },
    },
    scaled = new Set(
      model.modules
        .filter((m) => !m.unitSource && m.scaling === "per-card")
        .map((m) => m.id),
    ),
    rates = assess(reference, applyMeasures(reference, new Set()))
      .modules.filter((m) => m.id !== "optical-link")
      .flatMap((m) =>
        m.modes.map((mode) => ({
          scaled: scaled.has(m.id),
          rate: mode.interruptRate,
        })),
      ),
    sum = (keep: boolean) =>
      rates.filter((r) => r.scaled === keep).reduce((s, r) => s + r.rate, 0),
    factor = (1 / I.clearedMtbfHours - sum(false)) / sum(true);
  for (const mode of model.modes)
    if (scaled.has(mode.moduleId)) {
      mode.fit *= factor;
      mode.evidence =
        `组网口径：故障率取 50 万卡基线的 ${pct(factor, 0)}，使消除光链路问题后的万卡 MTBF 为给定的 ${I.clearedMtbfHours} 小时` +
        (mode.kind === "slow"
          ? ""
          : "；不按恢复域折算，一次故障按打断整个任务计") +
        "。基线依据（次数为 50 万卡口径）：" +
        mode.evidence;
    }
  const hbm = model.modes.find((m) => m.id === "hbm-uce")!;
  measure("hbm-ecc").rationale =
    `新的纠错技术把一部分不可纠正错误变为可纠正，HBM 不可纠正错误消减 60%（比例沿用 50 万卡方案）：每卡 ${fixed(hbm.fit)} FIT → ${fixed(hbm.fit * 0.4)} FIT。`;

  const tierName = Number.isInteger(counts.tiers)
    ? `${counts.tiers} 万卡档`
    : `${fixed(counts.cards / 10000, 1)} 万卡`;
  model.name = `${tierName} · ${topology.name}`;
  model.source = `组网口径（2026-12-29）：以默认 50 万卡模型的故障库、恢复链和措施库为底，按组网重新搭。用户给定：Hi-ONE 每个 ${I.hiOneFit} FIT、与 NPU 1:1；光链路每条 ${I.linkFit} FIT；消除光链路问题后万卡 MTBF ${I.clearedMtbfHours} 小时；72、352、176 三种组网是全光互联；进程重调度的 30% 是统计占比；换路重传与降 lane 归组件级、算作 MTBF 的补偿；两种给定组网的恢复方式占比。假设或反推、待用内部数据替换：各组网的光链路条数；其余故障率取 50 万卡基线的 ${pct(factor, 0)}；每种故障由哪项措施恢复、各能接住多少；换路重传与降 lane 接住的比例和性能损失。检查点每 ${I.checkpointIntervalSeconds / 60} 分钟保存一次、每次 ${I.checkpointBlockSeconds} 秒，公共开销 ${pct(overhead, 2)}。不做影响范围折算；恢复方式分无感恢复和恢复链 ${recoveryLevels.length} 级，按粒度从小到大尝试。`;
  return parseCoreModel(model);
}
