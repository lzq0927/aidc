import { defaultCoreModel } from "./defaults";
import { parseCoreModel, type CoreModel, type Measure } from "./model";
import { applyMeasures, assess } from "./assess";

/** 万卡场景的给定输入与假设；改这里即可重新标定。 */
export const tenThousandInputs = {
  cards: 10000,
  /** 目标：1 万卡 98.5%、10 万卡 97%、50 万卡 95%（用户给定）。 */
  targetCurve: [
    { cards: 10000, target: 0.985 },
    { cards: 100000, target: 0.97 },
    { cards: 500000, target: 0.95 },
  ],
  /** 万卡现状系统 MTBF（小时，用户给定）。 */
  mtbfHours: 30,
  /** 换 Hi-One 后万卡光模块 MTBF（小时，用户给定）。 */
  opticalNextMtbfHours: 1200,
  /** 现状光模块数量是 Hi-One 的 4 倍，单个 500 FIT 对 50 FIT（用户给定）。 */
  opticalCountRatio: 4,
  opticalModuleFit: 500,
  opticalModuleNextFit: 50,
  /** 假设：现状光模块故障里已被现有措施吸收、不影响作业的比例。 */
  opticalAbsorbed: 0.75,
  /** 检查点：每 10 分钟保存一次，每次阻塞 4 秒（用户给定），公共开销 4 ÷ 604 ≈ 0.66%，方案里不改。 */
  checkpointIntervalSeconds: 600,
  checkpointBlockSeconds: 4,
  /** 光模块与光链路单独指定的目标。 */
  opticalTarget: 0.9999,
  /** 网络侧合计目标：50 万卡 98%，按规模折算到万卡。 */
  networkTarget: 0.98,
  networkReferenceCards: 500000,
} as const;

const fixed = (value: number, digits = 0) => value.toFixed(digits);
const pct = (value: number, digits = 1) => (value * 100).toFixed(digits) + "%";

/**
 * 1 万卡场景：以默认 50 万卡模型的故障库、恢复链和措施库为底，按万卡的给定输入重新标定。
 * 与默认场景是两套独立的输入：不改默认模型，也不会自动套用到已保存的模型上。
 *
 * 与默认场景的差别：
 * - 不设备卡，也没有容错组网；单作业占满集群，中断类和静默故障的影响系数按 1。
 * - 光模块按用户给的器件数据定：换 Hi-One 后万卡 MTBF 1200 小时，现状是它的 40 倍（30 小时）；
 *   现状故障里 75% 按已被现有措施吸收计（假设），单列一个不影响作业的故障模式。
 * - 其余故障率在 50 万卡基线上统一乘一个系数，使万卡系统 MTBF 正好是给定的 30 小时。
 * - 检查点每 10 分钟保存一次、每次 4 秒，公共开销 0.66% 固定不变；CKPT 回滚优化只加快恢复。
 * - 故障快恢拆成两项：只管光模块光链路失效的“光模块故障快恢”，和管其余故障的“系统级快恢”，
 *   这样光模块这条线上“换 Hi-One（降故障率）”和“快恢（降单次损失）”两条路径的收益可以加起来看。
 */
export function tenThousandCardScenario(): CoreModel {
  const I = tenThousandInputs,
    model = defaultCoreModel(),
    week = (fitPerCard: number) => (fitPerCard * I.cards * 168) / 1e9;
  model.name = "1 万卡训练集群 · 周度可用度";
  model.scenario.cards = I.cards;
  model.scenario.targetCurve = I.targetCurve.map((p) => ({ ...p }));
  model.scenario.target = I.targetCurve[0].target;
  model.scenario.reserve = 0;
  const overhead =
    I.checkpointBlockSeconds /
    (I.checkpointIntervalSeconds + I.checkpointBlockSeconds);
  model.scenario.overhead = overhead;
  for (const mode of model.modes) if (mode.kind !== "slow") mode.impact = 1;

  // ---------- 光模块 ----------
  const ratio =
      I.opticalCountRatio * (I.opticalModuleFit / I.opticalModuleNextFit),
    nextFit = 1e9 / (I.opticalNextMtbfHours * I.cards),
    nowFit = nextFit * ratio,
    nowMtbf = I.opticalNextMtbfHours / ratio,
    opticalModes = model.modes.filter((m) => m.moduleId === "optical"),
    opticalBase = opticalModes.reduce((sum, m) => sum + m.fit, 0),
    felt = 1 - I.opticalAbsorbed;
  for (const mode of opticalModes) {
    mode.fit *= (nowFit / opticalBase) * felt;
    mode.evidence = `万卡场景：现状每卡 ${fixed(nowFit)} FIT 中 ${pct(felt, 0)} 影响作业，按默认场景的比例分为打断任务和亚健康两部分，本项每卡 ${fixed(mode.fit)} FIT（万卡每周 ${fixed(week(mode.fit), 2)} 次）。${pct(I.opticalAbsorbed, 0)} 已被吸收为假设，待核实`;
  }
  const slowOptical = opticalModes.find((m) => m.kind === "slow")!;
  model.modes.splice(model.modes.indexOf(slowOptical) + 1, 0, {
    ...structuredClone(slowOptical),
    id: "optical-absorbed",
    name: "光模块故障（现有措施已吸收）",
    fit: nowFit * I.opticalAbsorbed,
    coverage: 1,
    detectHours: 0,
    lateDetectHours: 0,
    // 不影响作业：影响系数 0，不产生损失，也不计入系统 MTBF；只用来对上器件 MTBF。
    impact: 0,
    evidence: `万卡场景：光模块器件故障中已被现有措施（链路冗余、重传等）吸收、不影响作业的部分，占 ${pct(I.opticalAbsorbed, 0)}（假设，待核实），每卡 ${fixed(nowFit * I.opticalAbsorbed)} FIT。影响系数为 0，不产生损失；列出来是为了让光模块的 MTBF 与器件数据（${fixed(nowMtbf)} 小时）对上`,
  });
  const optical = model.modules.find((m) => m.id === "optical")!;
  optical.note = `按每卡等效 FIT 计。用户给定：换 Hi-One 后万卡光模块 MTBF ${I.opticalNextMtbfHours} 小时（每卡 ${fixed(nextFit, 1)} FIT）；现状数量是 Hi-One 的 ${I.opticalCountRatio} 倍、单个 ${I.opticalModuleFit} FIT 对 ${I.opticalModuleNextFit} FIT，合 ${fixed(ratio)} 倍，即万卡 MTBF ${fixed(nowMtbf)} 小时（每卡 ${fixed(nowFit)} FIT）。其中 ${pct(I.opticalAbsorbed, 0)} 按已被现有措施吸收、不影响作业计（假设，待核实）`;

  // ---------- 其余故障率：统一乘系数，使万卡系统 MTBF 等于给定值 ----------
  // 机房供配电是固定数量的设施，按“几年一遇”给定，不随这个系数变。
  const scaled = new Set(
      model.modules
        .filter((m) => m.id !== "optical" && m.scaling === "per-card")
        .map((m) => m.id),
    ),
    rates = assess(model, applyMeasures(model, new Set())).modules.flatMap(
      (m) =>
        m.modes
          .filter((mode) => mode.kind !== "slow")
          .map((mode) => ({ scaled: scaled.has(m.id), rate: mode.rate })),
    ),
    sum = (keep: boolean) =>
      rates.filter((r) => r.scaled === keep).reduce((s, r) => s + r.rate, 0),
    factor = (1 / I.mtbfHours - sum(false)) / sum(true);
  for (const mode of model.modes)
    if (scaled.has(mode.moduleId)) {
      mode.fit *= factor;
      mode.evidence =
        `万卡场景：故障率取 50 万卡基线的 ${pct(factor, 0)}，使万卡系统 MTBF 为给定的 ${I.mtbfHours} 小时` +
        (mode.kind === "slow" ? "" : "；单作业占满集群，影响系数按 1") +
        "。基线依据（次数为 50 万卡口径）：" +
        mode.evidence;
    }

  // ---------- 措施 ----------
  const measure = (id: string) => model.measures.find((m) => m.id === id)!;
  // 不设备卡，也没有容错组网
  model.measures = model.measures.filter((m) => m.id !== "tolerant-fabric");
  const hiOne = measure("optical-reliability");
  hiOne.modeIds = opticalModes.map((m) => m.id).concat("optical-absorbed");
  hiOne.effects = [{ param: "fit", op: "reduce", value: 1 - 1 / ratio }];
  hiOne.rationale = `万卡光模块 MTBF 从 ${fixed(nowMtbf)} 小时提到 ${I.opticalNextMtbfHours} 小时：Hi-One 单个 ${I.opticalModuleNextFit} FIT（现状 ${I.opticalModuleFit} FIT），数量是现状的 1/${I.opticalCountRatio}，故障率降到 1/${fixed(ratio)}（下降 ${pct(1 - 1 / ratio)}；用户给定）。影响作业的部分和已被吸收的部分按同一比例下降。`;
  const hbm = model.modes.find((m) => m.id === "hbm-uce")!;
  measure("hbm-ecc").rationale =
    `新的纠错技术把一部分不可纠正错误变为可纠正，HBM 不可纠正错误消减 60%（比例沿用 50 万卡方案）：每卡 ${fixed(hbm.fit)} FIT → ${fixed(hbm.fit * 0.4)} FIT，万卡每周 ${fixed(week(hbm.fit), 2)} 次 → ${fixed(week(hbm.fit * 0.4), 2)} 次。`;
  measure("aicore-screening").rationale =
    "上线前与在网周期压测筛除有问题的核，AICore 静默故障消减 60%；同一批压测也筛掉 NPU 其余部分里与 AICore 相关的运行中断，同样消减 60%。比例沿用 50 万卡方案（用户 2026-12-13 确认），推荐和甜点路线不再往上加码。";
  measure("online-screen").rationale =
    "运行中周期压测并筛除异常资源，主要对 CPU、DDR、SSD 和 NPU 模组（含 AICore），失效率消减 10%；在线压测只能做到 10%，推荐和甜点路线不再往上加码。HBM 不计在内。压测占用的时间未计入。";
  measure("sdc-detection").rationale =
    "针对静默类故障，两部分能力算一项。在线检测：检出率从 90% 提到 95%，检测时间保持 10 秒，漏检分支减半；检出率做到 95% 为止。漏检后的定期校验（定期一致性校验与金标复算）：漏检的静默故障从 48 小时后才被发现缩到 12 小时，12 小时为设计假设。两部分合起来漏检分支降到原来的八分之一。";
  // 故障快恢拆成两项：光模块光链路失效单列，其余归“系统级快恢”
  const recover = measure("elastic-recover"),
    opticalHard = opticalModes
      .filter((m) => m.kind !== "slow")
      .map((m) => m.id),
    opticalRecover: Measure = {
      ...structuredClone(recover),
      id: "optical-recover",
      name: "光模块故障快恢",
      modeIds: opticalHard,
      rationale:
        "故障快恢里针对光模块光链路失效的部分：隔离故障链路、重建通信域，成功率 0.99，耗时 60 秒；成功即恢复，不回滚、不重算，失败的 1% 才走 CKPT 回滚。单列出来，是为了和“Hi-One 下一代光模块”合起来看光模块这条线的总收益。",
    };
  recover.name = "系统级快恢";
  recover.modeIds = recover.modeIds.filter((id) => !opticalHard.includes(id));
  recover.rationale =
    "故障快恢里光模块以外的部分：隔离并替换故障资源、重建通信域，成功率 0.99，耗时 60 秒；成功即恢复，不回滚、不重算，失败的 1% 才走 CKPT 回滚。光模块光链路失效的快恢另列“光模块故障快恢”。";
  model.measures.splice(model.measures.indexOf(recover), 0, opticalRecover);
  // 检查点：保存间隔和每次保存的阻塞都不变，回滚优化只加快恢复
  const rollback = measure("fast-checkpoint");
  rollback.effects = rollback.effects.filter(
    (e) => e.param === "restart.hours",
  );
  rollback.rationale = `CKPT 回滚的恢复时间从 10 分钟缩到 5 分钟。保存间隔保持 ${I.checkpointIntervalSeconds / 60} 分钟（平均回滚重算 5 分钟不变），每次保存仍阻塞 ${I.checkpointBlockSeconds} 秒（公共开销 ${pct(overhead, 2)} 不变），CKPT 回滚成功率 0.99 不变。`;

  // ---------- 固定目标：光模块单独指定，网络侧其余两项分剩下的预算 ----------
  const networkLoad =
      ((1 / I.networkTarget - 1) * I.cards) / I.networkReferenceCards,
    rest = model.modules.filter(
      (m) => m.groupId === "network" && m.id !== "optical",
    ),
    designLoad = new Map(assess(model).modules.map((m) => [m.id, m.load])),
    restLoad = rest.reduce((s, m) => s + designLoad.get(m.id)!, 0),
    left = networkLoad - (1 / I.opticalTarget - 1);
  optical.fixedTarget = I.opticalTarget;
  for (const module of rest) {
    module.fixedTarget =
      1 / (1 + (left * designLoad.get(module.id)!) / restLoad);
    module.note += `。万卡场景：网络侧合计目标 ${pct(1 / (1 + networkLoad), 2)}（50 万卡 ${pct(I.networkTarget, 0)} 按规模折算），扣掉光模块的 ${pct(I.opticalTarget, 2)} 后，与网络侧另一项按改进后的损失比例分`;
  }

  model.source = `1 万卡场景：以默认 50 万卡模型的故障库、恢复链和措施库为底重新标定。用户给定：目标 ${pct(I.targetCurve[0].target)}，现状 MTBF ${I.mtbfHours} 小时，光模块换 Hi-One 后 MTBF ${I.opticalNextMtbfHours} 小时（现状为其 1/${fixed(ratio)}）。不设备卡和容错组网，单作业占满集群（影响系数 1）。假设或反推、待核实：光模块现状故障 ${pct(I.opticalAbsorbed, 0)} 已被现有措施吸收；其余故障率取 50 万卡基线的 ${pct(factor, 0)}。检查点每 ${I.checkpointIntervalSeconds / 60} 分钟保存一次、每次 ${I.checkpointBlockSeconds} 秒，公共开销 ${pct(overhead, 2)}，方案里不改（用户给定）。`;
  return parseCoreModel(model);
}
