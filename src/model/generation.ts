// 两代基础设施架构：现在仿真里的这一代（每个超节点一个供电单元的 UPS + 冷却塔 / 水力模块 + TMU），和调研出来的下一代（800V 直流 + 侧柜 + CBU / BBU，TMU + 空冷岛）。
// 用词：图纸上的液冷分配单元叫 TMU，行业通称 CDU，这里统一写“TMU（CDU）”；备电统一写“电池”，只有器件名本身带“锂电”（BBU）时才写锂电。
// 当前一代的取值要和事件仿真（src/sim/sim.js 顶部的常量）一致：电池 10 分钟（BAT_AUTONOMY = 600 秒）、冷源 UPS 10 分钟、柴发 30 秒并机、一次侧供水 25℃。
// 当前一代的结构按华为公开的《3D数据中心概要设计图库》强电、暖通动力两册（读图记录见 docs/design/14）；图纸上没有的数（效率、备电时间、几用几备）是假设。
// 这里只有结构和取值，2D 的"两代架构"页从这里画图和算数。
// 每个取值都带可信度：reported = 公开报道里的说法（多为厂商或媒体口径，没有独立实测）；assumed = 本项目的假设或典型值。

export type Conf = 'reported' | 'assumed';
export interface Stage { id: string; name: string; where: string; out: string; /** 这一级的效率（0 ~ 1） */ eff: number; conf: Conf; note: string }
export interface Backup { id: string; name: string; where: string; /** 从多少秒开始顶上 */ from: number; /** 能顶到多少秒 */ to: number; conf: Conf; note: string }
export interface CoolStage { id: string; name: string; where: string; note: string; conf: Conf }
export interface Generation {
  id: 'gen1' | 'gen2'; name: string; summary: string;
  power: Stage[]; backup: Backup[]; cooling: CoolStage[];
  /** 计算柜峰值功率 kW；一次侧供水温度 ℃；制冷和配电以外的损耗系数（PUE 里制冷那一部分）。 */
  rackKw: number; supplyC: number; coolingOverhead: number; conf: { rackKw: Conf; supplyC: Conf; coolingOverhead: Conf };
  /** 四层楼里每一层放什么。 */
  floors: { roof: string; f3: string; f2: string; f1: string };
}

export const GEN1: Generation = {
  id: 'gen1', name: '当前一代', summary: '交流配电，每个超节点一个供电单元（A、B 两侧各一台变压器 + 5 台 600kVA UPS，电池柜在屋面电池间）；冷却塔 + 水力模块（板换 + 泵）+ TMU（CDU），没有冷机和蓄冷罐。结构按华为公开图纸。',
  power: [
    { id: 'tx', name: '变压器', where: '3F', out: '10kV → 0.4kV 交流', eff: 0.99, conf: 'assumed', note: '图纸：每个供电单元 2 台 3150kVA。效率是干式变压器的典型值' },
    { id: 'ups', name: 'UPS（双变换）', where: '3F', out: '0.4kV 交流', eff: 0.965, conf: 'assumed', note: '图纸：每侧 5 台 600kVA 并联。效率是在线双变换的典型值；这一级是下一代要拿掉的' },
    { id: 'bus', name: '配电母线 + 小母线', where: '3F → 2F', out: '0.4kV 交流', eff: 0.995, conf: 'assumed', note: '图纸标 5000A 配电母线；低压大电流，铜用得多' },
    { id: 'psu', name: '柜内电源框', where: '机柜', out: '交流 → 50V 直流', eff: 0.97, conf: 'assumed', note: '整流 + 降压' },
  ],
  backup: [
    { id: 'bat', name: '屋面电池柜（经 UPS）', where: '屋面电池间', from: 0, to: 600, conf: 'assumed', note: '市电失压后不间断顶上，撑到柴发并机带载。图纸：每台 UPS 一个电池柜；备电时间图纸上没有，这里取满载 10 分钟（假设，和事件仿真一致）' },
    { id: 'gen', name: '柴发', where: '柴发楼', from: 30, to: Infinity, conf: 'assumed', note: '图纸：10kV 柴发在独立的柴发楼里并机。起机并机时间图纸上没有，仿真里取约 30 秒（假设）' },
  ],
  cooling: [
    { id: 'ct', name: '冷却塔', where: '屋面', note: '蒸发散热，耗水。图纸：每栋楼屋面 52 台，按象限共用（每象限 13 台）。几用几备图纸上没有，这里按每个冷源分区留 1 台备用（假设）', conf: 'assumed' },
    { id: 'hm', name: '水力模块（板换 + 泵）', where: '1F', note: '没有冷机：冷却水经板换直接冷却一次侧，冷冻泵、冷却泵都在模块里。图纸：每栋楼 12 个撬块；这里每个冷源分区 3 个、2 用 1 备（假设）', conf: 'assumed' },
    { id: 'cups', name: '冷源 UPS', where: '3F（位置是假设）', note: '冷却塔、水泵、TMU 接在它的输出上，中压失电时冷源不停。没有蓄冷罐；电池撑多久图纸上没有，这里取 10 分钟（假设，和事件仿真一致）', conf: 'assumed' },
    { id: 'cdu', name: 'TMU（CDU）', where: '1F 平台', note: '板换隔开一次侧和二次侧。图纸上叫 TMU（行业通称 CDU），放在 1F 的 TMU 平台上，每个供电单元 4 台；二次侧管穿楼板上到 2F 机柜。几用几备图纸上没有（假设 3 用 1 备）', conf: 'assumed' },
  ],
  rackKw: 140, supplyC: 25, coolingOverhead: 0.12, conf: { rackKw: 'assumed', supplyC: 'assumed', coolingOverhead: 'assumed' },
  floors: { roof: '电池间 · 冷却塔', f3: '每个超节点一套：变压器 × 2 · UPS（5 × 600kVA）× 2 · 配电母线', f2: '超节点（计算柜 · 互联柜）· 风墙', f1: '水力模块（板换 · 冷冻泵 · 冷却泵）· TMU 平台，没有冷机和蓄冷罐' },
};

export const GEN2: Generation = {
  id: 'gen2', name: '下一代', summary: '中压直接变到 800V 直流，集中式 UPS 取消，备电下沉到机柜旁的侧柜（CBU 超级电容 + BBU 锂电）；TMU（CDU）升级为双路供电、不停机补液，冷源以空冷岛（干冷器阵列）为主。',
  power: [
    { id: 'sst', name: '固态变压器 / 直流电源', where: '3F', out: '10kV 交流 → 800V 直流', eff: 0.98, conf: 'reported', note: '中压一步到 800V 直流；厂商口径的效率，量产还早' },
    { id: 'dcbus', name: '800V 直流母线', where: '2F', out: '800V 直流', eff: 0.998, conf: 'reported', note: '电压高、电流小，公开说法是比 54V 省铜约 45%' },
    { id: 'sidecar', name: '侧柜（Sidecar）', where: '每排机柜旁', out: '800V 直流', eff: 0.997, conf: 'reported', note: '直流配电 + CBU + BBU；过渡期也可以在这里把交流整流成 800V' },
    { id: 'dcdc', name: '柜内 DC/DC', where: '机柜', out: '800V → 50V 直流', eff: 0.98, conf: 'assumed', note: '少一级交直流变换' },
  ],
  backup: [
    { id: 'cbu', name: 'CBU（超级电容）', where: '侧柜', from: 0, to: 15, conf: 'reported', note: '毫秒级响应：削平 GPU 负载的尖峰，顶住切换瞬间。撑多久是假设值' },
    { id: 'bbu', name: 'BBU（锂电）', where: '侧柜', from: 0.01, to: 180, conf: 'reported', note: '几秒到几分钟；撑到储能或柴发接上。时长是假设值' },
    { id: 'bess', name: '园区构网型储能', where: '园区', from: 1, to: 3600, conf: 'reported', note: '弱电网支撑、负载平滑，也能替代一部分柴发。时长是假设值' },
    { id: 'gen', name: '柴发 / 自备电源', where: '柴发楼', from: 30, to: Infinity, conf: 'assumed', note: '长时间停电的兜底' },
  ],
  cooling: [
    { id: 'island', name: '空冷岛（干冷器阵列）', where: '屋面', note: '高温水靠室外空气直接散热，不蒸发、基本不耗水；取代冷却塔。气温超过设计点（32°C，假设）时投绝热喷淋，给进风降约 5°C（假设：有没有喷淋没有查到公开说法）', conf: 'assumed' },
    { id: 'trim', name: '补冷冷机（可选）', where: '1F', note: '只在高温天开，平时不开；每个分区 4 台 3 用 1 备，3 台合起来带 40% 的设计负荷（假设）', conf: 'assumed' },
    { id: 'tank', name: '蓄冷罐', where: '1F', note: '冷源带不走的部分由它补上；满罐按设计负荷可放约 10 分钟（假设），冷机起动的 5 分钟里靠它', conf: 'assumed' },
    { id: 'tmu', name: 'TMU（热管理单元）', where: '2F', note: '下一代的 TMU：在当前一代 TMU（CDU）的基础上双路供电、关键器件冗余、不停机补液，统一调度冷板、泵阀和冷源', conf: 'reported' },
  ],
  rackKw: 600, supplyC: 40, coolingOverhead: 0.06, conf: { rackKw: 'reported', supplyC: 'assumed', coolingOverhead: 'assumed' },
  floors: { roof: '空冷岛（干冷器）', f3: '固态变压器 · 800V 直流配电（不再有 UPS 和集中电池）', f2: '超节点 · 侧柜（CBU + BBU）· TMU', f1: '一次泵 · 蓄冷罐 · 补冷冷机' },
};
export const GENERATIONS = [GEN1, GEN2] as const;

/** 从中压到芯片前一级的供电效率。 */
export const chainEff = (g: Generation) => g.power.reduce((a, s) => a * s.eff, 1);
/** 估算的 PUE：配电损耗 + 制冷系数。只用来比较两代，不是设计值。 */
export const pueOf = (g: Generation) => 1 / chainEff(g) + g.coolingOverhead;
/** 市电失压以后 t 秒，哪些备电在顶着。 */
export const backupAt = (g: Generation, t: number) => g.backup.filter((b) => t >= b.from && t < b.to).map((b) => b.id);
/** 备电有没有断档：从 0 秒到柴发接上，每个时刻至少有一级在顶。返回断档区间（空 = 没有）。 */
export function backupGaps(g: Generation): [number, number][] {
  const iv = g.backup.map((b) => [b.from, b.to] as [number, number]).sort((a, b) => a[0] - b[0]), gaps: [number, number][] = [];
  let end = 0;
  for (const [a, b] of iv) { if (a > end + 1e-9) gaps.push([end, a]); end = Math.max(end, b); }
  return gaps;
}
/** 同一个超节点（1024 卡）在两代机柜功率下要几个计算柜；功率按卡折算，卡的功耗假设不变。 */
export const cabsFor = (g: Generation, snKw: number) => Math.ceil(snKw / g.rackKw);

export interface Change { topic: string; now: string; next: string; conf: Conf; impact: string }
/** 供电和制冷以外，调研到的其他变化。 */
export const OTHER_CHANGES: Change[] = [
  { topic: '机柜功率', now: '约 140 kW / 柜', next: '几百 kW，2027 年起有 1 MW / 柜的规划', conf: 'reported', impact: '同样的卡数柜子更少；母线、管径、楼面荷载都要重算' },
  { topic: '柜间互联', now: '可插拔光模块', next: '光引擎贴到芯片封装旁（NPO / CPO）', conf: 'reported', impact: '光模块的数量和功耗下降，互联柜的形态变化；光模块故障模式要改' },
  { topic: '超节点规模', now: '1,024 卡', next: '4,096 卡甚至更大', conf: 'reported', impact: '供电单元、冷源分区和超节点的对应关系要重排' },
  { topic: '液冷覆盖', now: '冷板带走大部分，余热靠风', next: '电源、内存、互联也上冷板，接近全液冷', conf: 'reported', impact: '机房空调和风墙缩小；TMU 的容量上升' },
  { topic: '园区电源', now: '市电 + 柴发', next: '源网荷储：构网型储能、自备电源，对电网削峰和平滑', conf: 'reported', impact: '柴发减少或被储能部分替代；多一个"负载平滑"的控制目标' },
  { topic: '建设方式', now: '四层堆叠、按模块预制', next: '沿用，电力模块进一步融合', conf: 'reported', impact: '3F 供电层因为没有 UPS 和集中电池而变小' },
];

// ── 两个随条件变化的量：备电能撑到柴发并上吗、高温天要降多少负载。都是用上面的假设值算的，用来比较两代，不是设计校核。──
/** 柴发每次起机并机的时间（秒），和事件仿真里的取值一致；起机失败就再来一次。 */
export const GEN_ATTEMPT_S = 30;
/** 市电失压以后备电接力：startFails = 柴发起机失败几次；bess = 园区储能在不在；health = 电池 / 电容还剩多少容量（0 ~ 1）。 */
export function backupRelay(g: Generation, o: { startFails?: number; bess?: boolean; health?: number } = {}) {
  const fails = o.startFails ?? 0, health = o.health ?? 1, gensAt = GEN_ATTEMPT_S * (fails + 1);
  const tiers = g.backup.filter((b) => b.id !== 'gen' && (b.id !== 'bess' || o.bess !== false))
    .map((b) => ({ id: b.id, name: b.name, from: b.from, to: b.id === 'bess' ? b.to : b.from + (b.to - b.from) * health })).sort((a, b) => a.from - b.from);
  let hold = 0; const used: string[] = [];
  for (const t of tiers) if (t.from <= hold + 1e-9 && t.to > hold) { hold = t.to; used.push(t.name); } else if (t.from <= 1e-9) used.push(t.name);
  return { gensAt, hold, ok: hold >= gensAt, margin: hold - gensAt, /** 柴发最多能失败几次还不掉电 */ maxFails: Math.floor(hold / GEN_ATTEMPT_S + 1e-9) - 1, handoffs: used.length, used };
}
/** 空冷岛的取值（假设）：干冷器出水比进风高多少度、一次侧供回水温差、补冷冷机能带多大比例的负载（3 台合计；备用的第 4 台不算）、绝热喷淋把进风温度降多少度。和事件仿真（sim.js）用的是同一组数。 */
export const DRY = { approachK: 8, loopDK: 10, trimShare: 0.4, sprayK: 5 };
/** 室外 ambient ℃ 时：要补冷多少、要降多少负载（占 IT 负载的比例）。sprayOK = false：绝热喷淋没有投上；trimOK = false：补冷冷机没有起来。当前一代没有冷机、靠冷却塔散热，这里不随气温降额（冷却塔受湿球温度的影响没有算）。 */
export function heatDay(g: Generation, ambient: number, o: { trimOK?: boolean; sprayOK?: boolean } = {}) {
  if (g.id === 'gen1') return { need: 0, trim: 0, derate: 0 };
  const tin = ambient - (o.sprayOK === false || ambient + DRY.approachK <= g.supplyC ? 0 : DRY.sprayK);   // 超过设计点才开喷淋
  const need = Math.max(0, Math.min(1, (tin + DRY.approachK - g.supplyC) / DRY.loopDK)), trim = o.trimOK === false ? 0 : Math.min(need, DRY.trimShare);
  return { need, trim, derate: need - trim };
}
