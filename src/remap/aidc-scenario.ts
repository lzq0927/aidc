// 整座 AIDC 的可用度模型：计算侧沿用 ReMAP 的组网口径（Atlas 950 参考设计，64 卡计算柜、1024 卡超节点），
// 设施侧的规模按本项目的园区模型（model/campus.ts），楼内的结构按华为公开的 3D 数据中心图纸：外电与中压 → 后备 → 供电单元 → 冷却。
// 设施侧的失效率、冗余能接住的比例、修复时间都是本项目的假设（没有实测、没有厂商数据），每一项在 evidence 里写明。
import { makeLadder, parseCoreModel, type CoreModel, type FaultMode, type Measure } from './model';
import { syncTopology } from './topology';
import { topologyScenario } from './topology-scenario';
import { CAMPUS } from '../model/campus.ts';

const YEAR = 8760;
/** “多少年一遇”折成 FIT（次 / 10^9 器件小时）。 */
const fitOf = (years: number) => 1e9 / (years * YEAR);

export interface FacilitySpec {
  id: string; group: string; name: string;
  /** 台数和分区的依据：drawing = 从华为公开图纸上读或数出来的；assumed = 图上没有，本项目假设。失效率等取值不论哪种都是假设。 */
  basis: 'drawing' | 'assumed';
  /** 全园区的台数。 */
  units: number; unitNote: string;
  fault: string;
  /** 单台多少年出一次这种故障（假设）。 */
  mtbfYears: number;
  /** 冗余能接住、任务不中断的比例（假设）。 */
  absorbed: number;
  /** 冗余切换的时间（秒）。 */
  switchSeconds: number;
  /** 接不住时受影响的卡数。 */
  blastCards: number; blast: string;
  /** 受影响的部分恢复供电 / 供冷要多久（小时，假设）。 */
  repairHours: number;
  redundancy: string;
  /** 新形态的设备：没有长期运行数据，取值比成熟设备更不可靠。做悲观敏感性时这些项会被打折。 */
  novel?: boolean;
  /** 只降频、不打断任务的事件（例如高温天散热不足）：不计任务级恢复的 10 分钟。 */
  noRestart?: boolean;
}
export type GenId = 'gen1' | 'gen2';

const K = CAMPUS;
const BUILDINGS = K.groups * K.buildingsPerGroup, PODS = BUILDINGS * K.podsPerBuilding, SNS = PODS * K.snPerPod;
const CARDS_SN = K.cabsPerSn * K.nodesPerCab * K.npusPerNode, CARDS = SNS * CARDS_SN, POD = K.snPerPod * CARDS_SN;
const C = { buildings: BUILDINGS, supernodes: SNS, cardsPerSn: CARDS_SN, computeCabs: SNS * K.cabsPerSn, icCabs: SNS * K.icabsPerSn, groups: K.groups };
// ── 结构依据：华为公开的《3D数据中心概要设计图库》强电、暖通动力两册（读图记录见 docs/design/14）──
// 图纸给的是结构：有哪些设备、各几台、谁带谁。basis = 'drawing' 的项，台数和分区是从图上读或数出来的（没有全部复核）；
// basis = 'assumed' 的项图上没有或定不了。失效率、冗余接住的比例、修复时间图上一概没有，仍然全部是本项目的假设。
// 图纸一栋楼数出 52 个供电单元，本项目一栋楼 48 个超节点；这里按“一个供电单元带一个超节点”处理（假设，图上没有 POD 和超节点的对应关系）。
/** 图纸上一栋楼的数量（数出来的）：供电单元、IT 中压母线对（每对配一组柴发）、市电回路、冷却塔、液冷水力模块、每象限冷却水立管对。 */
export const DRAWING = { unitsPerBuilding: 52, mvPairs: 12, feeders: 18, towers: 52, hydroModules: 12, quadrants: 4, riserPairsPerQuadrant: 8, upsPerSide: 5, tmuPerUnit: 4 } as const;
const D = DRAWING, BLD = CARDS / BUILDINGS, QUAD = BLD / D.quadrants, MVG = BLD / D.mvPairs;
/** 设施分层：从外到内。 */
export const FACILITY_GROUPS = [
  { id: 'fac-grid', name: '园区外电与中压', layer: 1, note: '220kV 变电站、10kV 市电回路、楼内中压母线（A / B 段有母联）' },
  { id: 'fac-backup', name: '后备电源', layer: 2, note: '柴发楼：10kV 1800kW 机组按组并机，每组 7 ~ 9 用 1 备；同组 A、B 共用一段并机母线' },
  { id: 'fac-power', name: '供电单元', layer: 3, note: '2 台 3150kVA 变压器（A / B，低压有母联），每侧 5 台 600kVA UPS 各带一个电池柜，母线下到机柜' },
  { id: 'fac-cooling', name: '冷却', layer: 4, note: '屋面冷却塔、一层水力模块（板换 + 泵），按象限共用；TMU（图纸上的 CDU）在一层，按机柜列专用' },
] as const;

const GRID: FacilitySpec[] = [
  { id: 'hv-station', group: 'fac-grid', name: '220kV 变电站', basis: 'assumed', units: K.hv.stations, unitNote: `${K.hv.stations} 座`, fault: '整站失电', mtbfYears: 20, absorbed: 0.98, switchSeconds: 10,
    blastCards: CARDS / K.hv.stations, blast: `约 1/${K.hv.stations} 园区`, repairHours: 4, redundancy: '上级变电站图上没有；各站 N-1 仍够用是本项目的假设' },
  { id: 'mv-feed', group: 'fac-grid', name: '10kV 市电回路', basis: 'drawing', units: C.buildings * D.feeders, unitNote: `每栋楼 A、B 各 ${D.feeders / 2} 回`, fault: '进线电缆或上级开关故障', mtbfYears: 50, absorbed: 0.99, switchSeconds: 5,
    blastCards: MVG * 2, blast: '两对中压母线（约 1/6 栋楼）', repairHours: 6, redundancy: '一回 T 接两段中压母线；另一路（A 或 B）带全部负载' },
  { id: 'mv-bus', group: 'fac-grid', name: '10kV 中压母线段', basis: 'drawing', units: C.buildings * D.mvPairs * 2, unitNote: `每栋楼 ${D.mvPairs} 对（A / B）`, fault: '母线或开关柜故障', mtbfYears: 100, absorbed: 0.99, switchSeconds: 0,
    blastCards: MVG, blast: '4 ~ 5 个供电单元（1/12 栋楼）', repairHours: 8, redundancy: '每对带 4 ~ 5 个供电单元；另一段带全部负载' },
  { id: 'mv-tie', group: 'fac-grid', name: '中压母联', basis: 'drawing', units: C.buildings * D.mvPairs, unitNote: '每对中压母线 1 台', fault: '母联误合或拒分，故障带到另一段', mtbfYears: 500, absorbed: 0, switchSeconds: 0,
    blastCards: MVG, blast: 'A、B 两段同时失电（1/12 栋楼）', repairHours: 8, redundancy: 'A、B 的耦合点，没有冗余；多久一遇是假设' },
];
const GEN_BUS: FacilitySpec = { id: 'gen-bus', group: 'fac-backup', name: '柴发并机母线', basis: 'drawing', units: C.buildings * D.mvPairs, unitNote: '每组柴发 1 段，对应一对中压母线', fault: '市电失压时这一组并不上（并机母线或并机柜故障）', mtbfYears: 2000, absorbed: 0, switchSeconds: 0,
  blastCards: MVG, blast: 'A、B 两段都没有后备（1/12 栋楼）', repairHours: 8, redundancy: '同组的 A、B 共用一组柴发和一段并机母线，这一级不是 2N；多久一遇按“市电失压约 20 年一遇 × 当时并不上约 1%”估的' };
const UPS_N = D.upsPerSide * 2, G2N = { novel: true } as const;

export const FACILITY: FacilitySpec[] = [
  ...GRID,
  { id: 'gen-set', group: 'fac-backup', name: '柴发（全园区同时接不上）', basis: 'assumed', units: 1, unitNote: '全园区按一套计', fault: '市电全失且后备没有接上', mtbfYears: 50, absorbed: 0.97, switchSeconds: 60,
    blastCards: CARDS, blast: '全园区', repairHours: 4, redundancy: 'UPS 电池撑到柴发并机带载；每组 7 ~ 9 用 1 备（图纸）。电池备电时间、储油量图上没有' },
  GEN_BUS,
  { id: 'pod-tx', group: 'fac-power', name: '变压器（3150kVA）', basis: 'drawing', units: SNS * 2, unitNote: '每个供电单元 2 台（A / B）', fault: '变压器故障退出', mtbfYears: 100, absorbed: 0.995, switchSeconds: 0,
    blastCards: CARDS_SN, blast: '一个供电单元（一个超节点）', repairHours: 8, redundancy: '另一路带全部负载；低压侧有母联' },
  { id: 'lv-tie', group: 'fac-power', name: '低压母联', basis: 'drawing', units: SNS, unitNote: '每个供电单元 1 台，标“电气联锁”', fault: '母联误合或联锁失效，故障带到另一路', mtbfYears: 500, absorbed: 0, switchSeconds: 0,
    blastCards: CARDS_SN, blast: '一个供电单元的 A、B 同时失电', repairHours: 4, redundancy: 'A、B 的耦合点，没有冗余；多久一遇是假设' },
  { id: 'pod-ups', group: 'fac-power', name: 'UPS（600kVA）', basis: 'drawing', units: SNS * UPS_N, unitNote: `每个供电单元 ${UPS_N} 台（每侧 ${D.upsPerSide} 台并联）`, fault: 'UPS 整机故障', mtbfYears: 25, absorbed: 0.995, switchSeconds: 0,
    blastCards: CARDS_SN, blast: '一个供电单元（一个超节点）', repairHours: 4, redundancy: '另一路带全部负载；带维修旁路。同侧 5 台是 5 用还是 4 用 1 备图上没写' },
  { id: 'pod-bat', group: 'fac-power', name: '电池柜（屋面电池间）', basis: 'drawing', units: SNS * UPS_N, unitNote: '每台 UPS 1 个', fault: '电池柜故障退出', mtbfYears: 30, absorbed: 0.999, switchSeconds: 0,
    blastCards: CARDS_SN, blast: '一个供电单元（一个超节点）', repairHours: 4, redundancy: '只在市电失压时才用到；同侧其余电池和另一路仍在。电池类型和备电时间图上没有' },
  { id: 'rack-feed', group: 'fac-power', name: '母线、插接箱与机柜电源框', basis: 'drawing', units: (C.computeCabs + C.icCabs), unitNote: '每台机柜一套（A / B）；没有列头柜', fault: '插接箱或电源框故障', mtbfYears: 200, absorbed: 0.98, switchSeconds: 0,
    blastCards: 64, blast: '一台计算柜', repairHours: 2, redundancy: '5000A 母线下到二层，列中部变 2500A，插接箱到柜；柜内 A / B 各能带整柜（后一条是假设）' },
  { id: 'cool-tower', group: 'fac-cooling', name: '冷却塔', basis: 'drawing', units: C.buildings * D.towers, unitNote: `每栋楼 ${D.towers} 台（每象限 13 台）`, fault: '风机或布水故障', mtbfYears: 15, absorbed: 0.995, switchSeconds: 120,
    blastCards: QUAD, blast: '一个象限（1/4 栋楼）', repairHours: 4, redundancy: '象限内共用；几用几备图上没有，按有备用算（假设）' },
  { id: 'cool-module', group: 'fac-cooling', name: '水力模块（板换、阀组）', basis: 'drawing', units: C.buildings * D.hydroModules, unitNote: `每栋楼 ${D.hydroModules} 个液冷撬块（每象限 3 个）`, fault: '板换或阀组故障，模块退出', mtbfYears: 20, absorbed: 0.99, switchSeconds: 300,
    blastCards: QUAD / 3, blast: '1/3 个象限', repairHours: 6, redundancy: '模块之间有联通管；能不能互带图上看不出（假设能）。图上没有冷机和蓄冷罐' },
  { id: 'cool-pump', group: 'fac-cooling', name: '水力模块水泵', basis: 'drawing', units: C.buildings * D.hydroModules * 6, unitNote: '每个撬块冷冻泵、冷却泵各 3 台', fault: '水泵故障', mtbfYears: 10, absorbed: 0.995, switchSeconds: 30,
    blastCards: QUAD / 3, blast: '1/3 个象限', repairHours: 4, redundancy: '3 台里几用几备图上没有，按 2 用 1 备算（假设）；泵接在 UPS 输出上' },
  { id: 'cool-riser', group: 'fac-cooling', name: '冷却水立管与干管', basis: 'drawing', units: C.buildings * D.quadrants * D.riserPairsPerQuadrant, unitNote: `每象限 ${D.riserPairsPerQuadrant} 对立管直通屋面`, fault: '泄漏或阀门故障，一对立管退出', mtbfYears: 200, absorbed: 0.9, switchSeconds: 0,
    blastCards: QUAD / D.riserPairsPerQuadrant, blast: '一对立管带的部分（1/8 个象限）', repairHours: 8, redundancy: '没看到跨象限的联络管；阀门和分段在另一张系统图上，本册没有，接住比例是假设' },
  { id: 'cool-cdu', group: 'fac-cooling', name: 'TMU（图纸上的 CDU，在一层）', basis: 'drawing', units: SNS * D.tmuPerUnit, unitNote: `每半列机柜 ${D.tmuPerUnit} 台，按一个超节点算`, fault: 'TMU 故障', mtbfYears: 20, absorbed: 0.9, switchSeconds: 10,
    blastCards: C.cardsPerSn, blast: '一个超节点', repairHours: 2, redundancy: '4 台里几用几备图上没有，按 3 用 1 备算（假设）；二次侧是 DN200 环管；接在 UPS 输出上' },
  { id: 'cool-loop', group: 'fac-cooling', name: '二次侧管路与快接头', basis: 'assumed', units: C.computeCabs, unitNote: '每台计算柜一套', fault: '漏液', mtbfYears: 300, absorbed: 0, switchSeconds: 0,
    blastCards: 64, blast: '一台计算柜', repairHours: 4, redundancy: '没有冗余：检出后关断这台柜' },
];


// ── 下一代：800V 直流 + 侧柜（CBU + BBU），TMU + 空冷岛（结构见 model/generation.ts）──
// 口径：分区沿用图纸（供电单元 = 一个超节点，中压母线和柴发按组，冷源按象限），只把设备换成下一代的；这是推演，图纸里没有下一代。
// 机柜按 600 kW 算，一个超节点 4 台计算柜。集群组网和超节点另外选（见 GEN2_PRESET）。
// 设施故障的折算只用到“波及的卡占全园区的比例”，所以超节点换成多少卡都不影响设施侧的数。
// 取值全部是假设。标了 novel 的是新形态设备，没有长期运行数据，比当前一代的取值更不可靠。
const G2_CABS = SNS * 4, G2_CAB_CARDS = CARDS_SN / 4;
export const FACILITY_GROUPS_GEN2 = [
  { id: 'fac-grid', name: '园区外电与中压', layer: 1, note: '220kV 变电站、10kV 市电回路、楼内中压母线（沿用图纸）' },
  { id: 'fac-backup', name: '后备电源', layer: 2, note: '园区构网型储能 + 柴发（按组并机，沿用图纸）' },
  { id: 'fac-power', name: '供电单元', layer: 3, note: '固态变压器 → 800V 直流母线 → 侧柜（CBU + BBU）→ 柜内 DC/DC' },
  { id: 'fac-cooling', name: '冷却', layer: 4, note: '空冷岛（干冷器）、补冷冷机、蓄冷罐按象限共用，TMU 和二次侧到冷板' },
] as const;
export const FACILITY_GEN2: FacilitySpec[] = [
  ...GRID,
  { id: 'gen-set', group: 'fac-backup', name: '柴发（全园区同时接不上）', basis: 'assumed', units: 1, unitNote: '全园区按一套计', fault: '市电全失且后备没有接上', mtbfYears: 50, absorbed: 0.97, switchSeconds: 60,
    blastCards: CARDS, blast: '全园区', repairHours: 4, redundancy: 'CBU、BBU、储能逐级接力，撑到柴发并机带载；柴发 N+1' },
  GEN_BUS,
  { id: 'bess', group: 'fac-backup', name: '园区构网型储能', basis: 'assumed', units: C.groups, unitNote: '每个组团 1 套', fault: '变流器或电池簇故障退出', mtbfYears: 10, absorbed: 0.999, switchSeconds: 0,
    blastCards: CARDS / C.groups, blast: '一个组团', repairHours: 8, redundancy: '平时做削峰和电网支撑，退出后回到市电 + 柴发，不直接掉电', ...G2N },
  { id: 'pod-sst', group: 'fac-power', name: '固态变压器', basis: 'assumed', units: SNS * 2, unitNote: '每个供电单元 2 台（A / B）', fault: '功率模块故障退出', mtbfYears: 15, absorbed: 0.99, switchSeconds: 0,
    blastCards: CARDS_SN, blast: '一个供电单元（一个超节点）', repairHours: 8, redundancy: '另一路带全部负载', ...G2N },
  { id: 'pod-dcbus', group: 'fac-power', name: '800V 直流母线与保护', basis: 'assumed', units: SNS * 2, unitNote: '每个供电单元 2 路（A / B）', fault: '直流短路、电弧，或保护拒动、误动', mtbfYears: 40, absorbed: 0.95, switchSeconds: 0,
    blastCards: CARDS_SN, blast: '一个供电单元（一个超节点）', repairHours: 6, redundancy: '另一路仍在；直流没有过零点，故障隔离和选择性比交流难', ...G2N },
  { id: 'sn-sidecar', group: 'fac-power', name: '侧柜（直流配电）', basis: 'assumed', units: SNS * 2, unitNote: '每个超节点 2 台（A / B）', fault: '侧柜配电或变换故障', mtbfYears: 25, absorbed: 0.98, switchSeconds: 0,
    blastCards: CARDS_SN, blast: '一个超节点', repairHours: 2, redundancy: 'A / B 两台，各能带整个超节点', ...G2N },
  { id: 'sn-cbu', group: 'fac-power', name: 'CBU（超级电容）', basis: 'assumed', units: SNS * 2, unitNote: '每台侧柜 1 套', fault: '容量衰减到顶不住负载尖峰，或模组故障', mtbfYears: 12, absorbed: 0.98, switchSeconds: 0,
    blastCards: CARDS_SN, blast: '一个超节点', repairHours: 2, redundancy: '另一台侧柜的 CBU 仍在', ...G2N },
  { id: 'sn-bbu', group: 'fac-power', name: 'BBU（锂电）', basis: 'assumed', units: SNS * 2, unitNote: '每台侧柜 1 套', fault: '电池模组故障退出', mtbfYears: 15, absorbed: 0.999, switchSeconds: 0,
    blastCards: CARDS_SN, blast: '一个超节点', repairHours: 2, redundancy: '只在市电失压时才用到；另一台侧柜的 BBU 仍在', ...G2N },
  { id: 'rack-feed', group: 'fac-power', name: '柜内 DC/DC 电源框', basis: 'assumed', units: G2_CABS, unitNote: '每台计算柜一套（A / B）', fault: '电源框故障', mtbfYears: 200, absorbed: 0.98, switchSeconds: 0,
    blastCards: G2_CAB_CARDS, blast: '一台计算柜（四分之一个超节点）', repairHours: 2, redundancy: '柜内 A / B 两个电源框，各能带整柜' },
  { id: 'cool-dry', group: 'fac-cooling', name: '空冷岛干冷器', basis: 'assumed', units: C.buildings * D.towers, unitNote: `每栋楼 ${D.towers} 台，占冷却塔的位置`, fault: '风机或盘管故障', mtbfYears: 12, absorbed: 0.998, switchSeconds: 60,
    blastCards: QUAD, blast: '一个象限（1/4 栋楼）', repairHours: 4, redundancy: '象限内共用，有备用；风机多，单台故障影响小' },
  { id: 'cool-heat', group: 'fac-cooling', name: '极端高温（空冷岛能力不足）', basis: 'assumed', units: 1, unitNote: '全园区同时发生', fault: '室外温度超过设计点，补冷没有顶上', mtbfYears: 0.5, absorbed: 0.95, switchSeconds: 0,
    blastCards: CARDS * 0.2, blast: '全园区降频约两成', repairHours: 6, redundancy: '补冷冷机投入；这是全园区的共因，N+1 解决不了', ...G2N, noRestart: true },
  { id: 'cool-trim', group: 'fac-cooling', name: '补冷冷机', basis: 'assumed', units: C.buildings * D.quadrants * 2, unitNote: '每象限 2 台（1 用 1 备）', fault: '需要时启动失败或运行中故障', mtbfYears: 8, absorbed: 0.995, switchSeconds: 300,
    blastCards: QUAD, blast: '一个象限（1/4 栋楼）', repairHours: 6, redundancy: '只在高温天运行，平时旁通；1 用 1 备' },
  { id: 'cool-module', group: 'fac-cooling', name: '水力模块（板换、阀组）', basis: 'assumed', units: C.buildings * D.hydroModules, unitNote: `每栋楼 ${D.hydroModules} 个（沿用图纸）`, fault: '板换或阀组故障，模块退出', mtbfYears: 20, absorbed: 0.99, switchSeconds: 300,
    blastCards: QUAD / 3, blast: '1/3 个象限', repairHours: 6, redundancy: '模块之间有联通管，假设能互带' },
  { id: 'cool-pump', group: 'fac-cooling', name: '水力模块水泵', basis: 'assumed', units: C.buildings * D.hydroModules * 3, unitNote: '每个撬块 3 台（干冷器不分冷冻、冷却两侧）', fault: '水泵故障', mtbfYears: 10, absorbed: 0.995, switchSeconds: 30,
    blastCards: QUAD / 3, blast: '1/3 个象限', repairHours: 4, redundancy: '2 用 1 备（假设）' },
  { id: 'cool-riser', group: 'fac-cooling', name: '一次侧立管与干管', basis: 'assumed', units: C.buildings * D.quadrants * D.riserPairsPerQuadrant, unitNote: `每象限 ${D.riserPairsPerQuadrant} 对（沿用图纸）`, fault: '泄漏或阀门故障，一对立管退出', mtbfYears: 200, absorbed: 0.9, switchSeconds: 0,
    blastCards: QUAD / D.riserPairsPerQuadrant, blast: '一对立管带的部分（1/8 个象限）', repairHours: 8, redundancy: '没有跨象限联络；接住比例是假设' },
  { id: 'cool-tmu', group: 'fac-cooling', name: 'TMU（热管理单元）', basis: 'assumed', units: SNS * D.tmuPerUnit, unitNote: `每个超节点 ${D.tmuPerUnit} 台（沿用图纸）`, fault: 'TMU 故障', mtbfYears: 20, absorbed: 0.95, switchSeconds: 10,
    blastCards: C.cardsPerSn, blast: '一个超节点', repairHours: 2, redundancy: '厂商口径：双路供电、关键器件冗余、不停机补液；没有独立验证', ...G2N },
  { id: 'cool-loop', group: 'fac-cooling', name: '二次侧管路与快接头', basis: 'assumed', units: G2_CABS, unitNote: '每台计算柜一套', fault: '漏液', mtbfYears: 150, absorbed: 0, switchSeconds: 0,
    blastCards: G2_CAB_CARDS, blast: '一台计算柜（四分之一个超节点）', repairHours: 4, redundancy: '没有冗余；全液冷后每柜接头更多（假设漏液率是当前的两倍），一台柜的卡数是当前的 4 倍' },
];
export const facilityOf = (gen: GenId = 'gen1') => (gen === 'gen2' ? FACILITY_GEN2 : FACILITY);
export const facilityGroupsOf = (gen: GenId = 'gen1') => (gen === 'gen2' ? FACILITY_GROUPS_GEN2 : FACILITY_GROUPS);

/** 设施侧的措施。enabled = 默认启用；effect 只有两种：把接住比例抬到某个值，或把故障次数降一个比例。 */
export interface FacMeasure { id: string; name: string; category: Measure['category']; ids: string[]; absorbTo?: number; cut?: number; enabled: boolean; rationale: string }
export const facilityMeasures = (gen: GenId = 'gen1'): FacMeasure[] => gen === 'gen2' ? [
  { id: 'fac-thermal-store', name: '蓄冷罐连续供冷', category: 'contain', ids: ['cool-dry', 'cool-trim', 'cool-pump', 'cool-module'], absorbTo: 0.999, enabled: true, rationale: '冷源设备故障到备用设备带上负载之间，由蓄冷罐放冷顶住' },
  { id: 'fac-backup-drill', name: '备电逐级接力 + 柴发并机定期带载演练', category: 'contain', ids: ['gen-set', 'hv-station'], absorbTo: 0.995, enabled: true, rationale: '定期带载演练把“市电失压时后备接不上”的概率压下去' },
  { id: 'fac-leak-guard', name: '漏液检测与分支关断', category: 'prevent', ids: ['cool-loop'], cut: 0.5, enabled: true, rationale: '渗漏在滴漏阶段检出并关断支路，一半的漏液不发展成停柜' },
  { id: 'fac-dc-protect', name: '直流选择性保护（固态断路器 + 电弧检测）', category: 'contain', ids: ['pod-dcbus'], absorbTo: 0.99, enabled: false, rationale: '故障支路在毫秒级切除，不把整路母线拖垮' },
  { id: 'fac-heat-plan', name: '高温天预案（绝热喷淋 + 补冷冷机提前预冷 + 按预报降载）', category: 'contain', ids: ['cool-heat'], absorbTo: 0.99, enabled: false, rationale: '按气象预报提前把补冷冷机开起来，不等到供水温度越限' },
  { id: 'fac-cbu-health', name: 'CBU / BBU 在线健康监测与分批更换', category: 'prevent', ids: ['sn-cbu', 'sn-bbu'], cut: 0.5, enabled: false, rationale: '容量和内阻在线监测，衰减的模组在计划窗口里换掉' },
  { id: 'fac-predictive', name: '电力与暖通设备预测性维护', category: 'prevent', ids: ['pod-sst', 'sn-sidecar', 'cool-dry', 'cool-pump', 'cool-module', 'cool-tmu'], cut: 0.3, enabled: false, rationale: '在线监测，劣化的设备在计划窗口里换掉，三成故障不在运行中发生' },
] : [
  { id: 'fac-cool-standby', name: '备用冷却塔、水泵、水力模块自动投入并定期轮换', category: 'contain', ids: ['cool-tower', 'cool-pump', 'cool-module'], absorbTo: 0.999, enabled: true, rationale: '图纸上没有蓄冷罐，冷源设备故障只能靠备用设备及时带上；冷却塔、泵、TMU 接在 UPS 输出上，市电切换时不停' },
  { id: 'fac-backup-drill', name: '柴发并机定期带载演练', category: 'contain', ids: ['gen-set', 'hv-station'], absorbTo: 0.995, enabled: true, rationale: '定期带载演练把“市电失压时后备接不上”的概率压下去' },
  { id: 'fac-tie-interlock', name: '母联防误（联锁校验、操作票、定期传动试验）', category: 'prevent', ids: ['mv-tie', 'lv-tie'], cut: 0.5, enabled: false, rationale: 'A、B 的耦合点在母联；把误合和联锁失效减半' },
  { id: 'fac-gen-bus-split', name: '柴发并机母线分段（A、B 各一段）', category: 'contain', ids: ['gen-bus'], absorbTo: 0.9, enabled: false, rationale: '图纸上同组 A、B 共用一段并机母线；分段后一段故障另一段还能带' },
  { id: 'fac-leak-guard', name: '漏液检测与分支关断', category: 'prevent', ids: ['cool-loop'], cut: 0.5, enabled: true, rationale: '快接头和软管的渗漏在滴漏阶段检出并关断支路，一半的漏液不发展成停柜' },
  { id: 'fac-predictive', name: '电力与暖通设备预测性维护', category: 'prevent', ids: ['pod-tx', 'pod-ups', 'cool-module', 'cool-pump', 'cool-tower', 'cool-cdu'], cut: 0.3, enabled: false, rationale: '振动、温升、局放、油液等在线监测，劣化的设备在计划窗口里换掉，三成故障不在运行中发生' },
];

/** 一次接不住的设施故障折合成“整个任务停多久”：任务级恢复一次（10 分钟），加上受影响的那部分卡在修复期间的产能。 */
export const RESTART_HOURS = 1 / 6;
export const eqHours = (f: FacilitySpec) => (f.noRestart ? 0 : RESTART_HOURS) + f.repairHours * (f.blastCards / CARDS);

/** 只看设施侧（假设计算侧不出故障）：每种设备一年有几次冗余接不住、折合整个任务停多少小时。
 *  on = 启用哪些措施（默认按 enabled）；pessimistic = 新形态设备打折：故障次数翻倍、接不住的比例变成 3 倍。 */
export function facilityLoss(gen: GenId = 'gen1', opts: { on?: Set<string>; pessimistic?: boolean; absorbCap?: number } = {}) {
  const ms = facilityMeasures(gen).filter((m) => (opts.on ? opts.on.has(m.id) : m.enabled));
  const rows = facilityOf(gen).map((f) => {
    let rate = f.units / f.mtbfYears, miss = 1 - f.absorbed;
    for (const m of ms) if (m.ids.includes(f.id)) { if (m.absorbTo != null) miss = Math.min(miss, 1 - m.absorbTo); if (m.cut != null) rate *= 1 - m.cut; }
    if (opts.pessimistic && f.novel) { rate *= 2; miss = Math.min(1, miss * 3); }
    if (opts.absorbCap != null) miss = Math.max(miss, 1 - opts.absorbCap);
    const perYear = rate * miss, hoursPerYear = perYear * eqHours(f);
    return { id: f.id, group: f.group, name: f.name, perYear, hoursPerYear, blastCards: f.blastCards, blast: f.blast, repairHours: f.repairHours, novel: !!f.novel, share: 0 };
  });
  const hoursPerYear = rows.reduce((a, r) => a + r.hoursPerYear, 0);
  for (const r of rows) r.share = r.hoursPerYear / hoursPerYear;
  return { rows, hoursPerYear, availability: 1 - hoursPerYear / YEAR };
}

/** 下一代默认用哪种集群组网。下一代的超节点（980）没有查到公开规格，先用用户 2026-12-28 给 ReMAP 的“72 卡 pod · 1152 卡超节点 · 全光互联”口径占位，页面上可以换。 */
export const GEN2_PRESET = 'pod72';
export const presetOf = (gen: GenId) => (gen === 'gen2' ? GEN2_PRESET : 'atlas950');
export function aidcScenario(gen: GenId = 'gen1', preset: string = presetOf(gen)): CoreModel {
  const FAC = facilityOf(gen), GROUPS = facilityGroupsOf(gen);
  const model = structuredClone(topologyScenario(preset, 50)) as CoreModel;
  // 规模对齐本项目的园区：512 个超节点（Atlas 950 是 524,288 张卡；换了组网，卡数跟着每超节点的卡数变）
  model.topology!.supernodes = C.supernodes;
  syncTopology(model);

  // 去掉原模型里笼统的“供电散热”“机房供配电”，换成分层的设施
  const drop = new Set(['power', 'site-power']);
  const template = model.modes.find((m) => m.moduleId === 'site-power') ?? model.modes.find((m) => m.kind === 'hard')!;
  const dropModes = new Set(model.modes.filter((m) => drop.has(m.moduleId)).map((m) => m.id));
  model.modules = model.modules.filter((m) => !drop.has(m.id));
  model.modes = model.modes.filter((m) => !dropModes.has(m.id));
  model.measures = model.measures.map((m) => ({ ...m, modeIds: m.modeIds.filter((id) => !dropModes.has(id)) })).filter((m) => m.modeIds.length > 0);
  model.groups = [...GROUPS.map((g) => ({ id: g.id, name: g.name })), ...model.groups.filter((g) => model.modules.some((m) => m.groupId === g.id))];

  const mgmt = model.groups.find((g) => g.name.includes('管理')); if (mgmt) mgmt.name = '管理面';   // 供电、冷却已经拆到设施各层
  for (const f of FAC) {
    model.modules.push({ id: f.id, groupId: f.group, name: f.name, unitsPerCard: f.units, scaling: 'fixed', fixedTarget: null, importance: 1, complexity: null, anchor: '',
      note: `${f.unitNote}，共 ${f.units} 台套。冗余：${f.redundancy}。接不住时影响${f.blast}` });
    const mode: FaultMode = { ...structuredClone(template), id: `${f.id}-fault`, moduleId: f.id, name: f.fault, kind: 'hard', fit: fitOf(f.mtbfYears), coverage: 1, detectHours: 0, lateDetectHours: 0, reworkHours: 0, impact: 1,
      ladder: makeLadder({ manual: { success: 1, hours: eqHours(f) } }),
      quiet: { success: f.absorbed, hours: f.switchSeconds / 3600, impact: 0 },
      evidence: `假设：${f.novel ? '（新形态设备，没有长期运行数据）' : ''}单台 ${f.mtbfYears} 年一遇；冗余接住 ${(f.absorbed * 100).toFixed(1)}%（${f.redundancy}）；接不住时影响${f.blast}，${f.repairHours} 小时恢复。一次折合整个任务停 ${(eqHours(f) * 60).toFixed(1)} 分钟（任务级恢复 10 分钟 + 受影响部分的产能）。以上都没有实测或厂商数据` };
    model.modes.push(mode);
  }

  const made = model.measures[0];
  const M = (id: string, name: string, category: Measure['category'], modeIds: string[], effects: Measure['effects'], enabled: boolean, rationale: string): Measure =>
    ({ ...structuredClone(made), id, name, category, modeIds, effects, applicability: 1, enabled, hold: false, evidence: 'planned', rationale: rationale + '。取值是本项目的假设', source: 'AIDC 数字孪生（假设）' });
  for (const m of facilityMeasures(gen)) model.measures.push(M(m.id, m.name, m.category, m.ids.map((id) => `${id}-fault`),
    m.absorbTo != null ? [{ param: 'quiet.success', op: 'set', value: m.absorbTo, cap: Math.min(0.9999, m.absorbTo + 0.0005) }] : [{ param: 'fit', op: 'reduce', value: m.cut!, cap: Math.min(0.9, m.cut! + 0.2) }], m.enabled, m.rationale));
  model.name = `整座 AIDC（${gen === 'gen2' ? '下一代' : '当前一代'}）· ${(model.scenario.cards / 10000).toFixed(1)} 万卡 · ${C.groups} 组团 ${PODS} POD`;
  model.source = `计算侧：ReMAP 组网口径（${preset}）。设施侧：按本项目园区模型分层补上，失效率、冗余接住的比例、修复时间都是假设。${model.source}`;
  return parseCoreModel(model);
}

/** 模型里每个组属于哪一层（设施四层，其余算计算侧）。 */
export const layerOfGroup = (groupId: string) => FACILITY_GROUPS.find((g) => g.id === groupId)?.layer ?? 5;

/** 下一代的风险点。modeled = 可用度模型里对应的设施项（空 = 没有量化，只是定性判断）。 */
export interface Risk { id: string; area: '供电' | '备电' | '制冷' | '机柜' | '运维'; title: string; change: string; why: string; modeled: string[]; gap: string; mitigation: string; level: '高' | '中' | '低' }
export const GEN2_RISKS: Risk[] = [
  { id: 'dc-fault', area: '供电', level: '高', title: '800V 直流的故障隔离', change: '0.4kV 交流母线 → 800V 直流母线', why: '直流没有过零点，灭弧难、电弧不自熄；保护拒动会把一路母线拖垮，误动会掉整路。选择性保护的工程经验比交流少', modeled: ['pod-dcbus'], gap: 'A、B 两路同时受一次直流故障影响的情况没有建模', mitigation: '固态断路器 + 电弧检测；母线分段；A、B 两路物理隔离' },
  { id: 'sst', area: '供电', level: '高', title: '固态变压器的成熟度', change: '干式变压器 → 固态变压器', why: '电力电子器件多，过载和短路耐受能力不如工频变压器；公开资料里没有长期运行数据，量产还早', modeled: ['pod-sst'], gap: '失效率是假设（15 年一遇，干变取的是 100 年）；软件和控制故障没有单独建模', mitigation: '2N 保留；首批按 N+1 模块冗余；过渡期可以在侧柜里整流，不依赖固态变压器' },
  { id: 'relay', area: '备电', level: '高', title: '备电多一级接力，撑的时间更短', change: '屋面锂电（约 5 分钟）→ CBU（约 15 秒）→ BBU（约 3 分钟）→ 储能 / 柴发', why: '交接点从 1 个变成 3 个，每一次交接都可能失败；BBU 撑的时间比现在的锂电短，柴发起机失败后重试的余量更小', modeled: ['gen-set'], gap: '各级撑多久是假设值；交接失败的概率合并在“后备没有接上”一项里，没有逐级拆开', mitigation: '园区储能把窗口拉长；定期带载演练；BBU 按柴发起机两次的时间配' },
  { id: 'cbu', area: '备电', level: '中', title: 'CBU 衰减和负载尖峰', change: '集中式 UPS 吸收负载波动 → 侧柜里的超级电容', why: '训练负载是同步涨落的，同一个 POD 的侧柜同时承受尖峰；超级电容的容量随温度和循环衰减，衰减后母线电压跌落可能让多台侧柜同时保护', modeled: ['sn-cbu'], gap: '同步尖峰导致多台同时保护是共因，没有建模', mitigation: '容量和内阻在线监测、分批更换；训练框架侧做功率爬坡限制' },
  { id: 'spread', area: '备电', level: '中', title: '备电下沉：点位变多，电池进了机房', change: '每个供电单元 10 台 UPS、电池在屋面电池间 → 每个超节点 2 台侧柜、电池在机房里', why: '波及范围都是一个超节点，但备电从 A、B 各 5 台并联变成各 1 台侧柜，同侧没有并联余量；锂电从屋面搬到 2F 机房，热失控的后果更重', modeled: ['sn-sidecar', 'sn-bbu'], gap: '电池热失控和消防联动没有建模', mitigation: 'BBU 选磷酸铁锂或换成更安全的体系；侧柜独立探测和灭火；在线监测' },
  { id: 'heat', area: '制冷', level: '高', title: '空冷岛对气温敏感', change: '冷却塔 + 冷机（全年开机）→ 干冷器为主，冷机只做补冷', why: '干冷器的能力随室外温度升高而下降；极端高温是全园区同时发生的，N+1 解决不了。补冷冷机平时不开，需要的时候可能起不来', modeled: ['cool-heat', 'cool-trim'], gap: '高温天一年几次、持续多久取决于厂址气象，这里取的是假设（一年两次、每次 6 小时）；没有接气象数据', mitigation: '补冷冷机按气象预报提前开；绝热喷淋；供水温度留余量；按预报降载' },
  { id: 'tmu', area: '制冷', level: '中', title: 'TMU 的冗余是厂商口径', change: '当前的 TMU（4 台，假设接住 90%）→ 下一代 TMU（假设接住 95%）', why: '下一代设施侧数字好看，主要来自这一项假设。双路供电、器件冗余、不停机补液都是厂商自述；统一调度冷板、泵阀和冷源以后，一个控制逻辑错误会影响多台', modeled: ['cool-tmu'], gap: '控制软件的共因没有建模', mitigation: '到货后做单点故障注入验证；控制器保留就地手动模式' },
  { id: 'rack', area: '机柜', level: '高', title: '机柜功率升到 600 kW：一台柜的卡数是现在的 4 倍', change: '140 kW、64 卡 / 柜 → 600 kW、256 卡 / 柜', why: '漏液、柜级供电故障一次波及的卡数是现在的 4 倍；热流密度高，断流后到超温的时间更短，留给切换的时间更少；全液冷以后每柜接头更多', modeled: ['cool-loop', 'rack-feed'], gap: '断流到超温的时间没有算；漏液率翻倍是假设', mitigation: '漏液检测和分支关断；快接头选型和压力测试；柜级流量和温度联锁' },
  { id: 'ops', area: '运维', level: '中', title: '运维经验和两代并存', change: '成熟的交流 + 冷机体系 → 新体系；过渡期两代同时在园区里', why: '800V 直流带电作业的规程和人员技能要重建；两套备件、两套规程；两代的楼之间不能互为备份', modeled: [], gap: '人为失误和检修期间降冗余运行，两代都没有建模', mitigation: '按楼切换而不是混在一栋楼里；先在一栋楼试运行一个完整的夏季' },
];
