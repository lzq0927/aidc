// 整座 AIDC 的可用度模型：计算侧沿用 ReMAP 的组网口径（Atlas 950 参考设计，64 卡计算柜、1024 卡超节点），
// 设施侧的规模按本项目的园区模型（model/campus.ts），跟着园区布局走：图纸布局（wuhu）一栋楼 52 个超节点、全园区 624 个；POD 布局一栋楼 48 个、全园区 576 个。
// 楼内的结构按华为公开的 3D 数据中心图纸：外电与中压 → 后备 → 供电单元 → 冷却。
// 设施侧的取值只有一个来源：src/data/field-data.ts 的数据表（公开文献 / 由公开数据换算 / 假设 / 现网数据）。
//   · 多久一遇 = 1 / 数据表的故障率（次 / 年 / 台）；
//   · 修复时间 = 数据表的修理时间 + 统一的“到场和备件等待”（LOGISTICS_HOURS，假设）；
//   · 冗余接住的比例：靠一次按需动作接住的（母联自投、备用泵 / 塔 / 冷机起动、柴发起动），由数据表的按需失败概率推出来；其余是假设。
// 数据表里没有的项保持假设。每一项的来历写在 level / absorbLevel / repairLevel 和对应的说明里，页面上挂成角标。
// 公开数据不是数据中心专有的，更不是芜湖现场的数（见 docs/design/15）。
import { makeLadder, parseCoreModel, type CoreModel, type FaultMode, type Measure } from './model';
import { syncTopology } from './topology';
import { topologyScenario } from './topology-scenario';
import { CAMPUS, DRAWING } from '../model/campus.ts';
import { FIELD, LEVEL_NAME, LOGISTICS_HOURS, atLeastFail, failOnDemandOf, rateOf, repairHoursOf, repairNoteOf, standbyUnavailability, TEST_INTERVAL_HOURS, type Level } from '../data/field-data.ts';

import { catalogLabel, facilityOverrides } from '../data/catalog.ts';
const YEAR = 8760;
/** “多少年一遇”折成 FIT（次 / 10^9 器件小时）。 */
const fitOf = (years: number) => 1e9 / (years * YEAR);

export interface FacilitySpec {
  id: string; group: string; name: string;
  /** 台数和分区的依据：drawing = 从华为公开图纸上读或数出来的；assumed = 图上没有，本项目假设。 */
  basis: 'drawing' | 'assumed';
  /** 全园区的台数。 */
  units: number; unitNote: string;
  fault: string;
  /** 故障率和修复时间取自数据表（src/data/field-data.ts）的哪一行；不写 = 数据表里没有，是本项目的假设。 */
  field?: string;
  /** 故障率的来历（和数据表那一行一致；在它上面又换算过的标 derived）。 */
  level: Level;
  /** 故障率怎么来的，一句话。 */
  rateNote: string;
  /** 单台多少年出一次这种故障 = 1 / 故障率。 */
  mtbfYears: number;
  /** 冗余能接住、任务不中断的比例。 */
  absorbed: number;
  /** 接住比例的来历：derived = 由按需失败概率推出来（absorbField 指向数据表的那一行）；assumed = 假设。 */
  absorbLevel: Level; absorbField?: string; absorbNote: string;
  /** 冗余切换的时间（秒）。 */
  switchSeconds: number;
  /** 接不住时受影响的卡数。 */
  blastCards: number; blast: string;
  /** 受影响的部分恢复供电 / 供冷要多久（小时）= 修理时间 + 到场和备件等待。 */
  repairHours: number;
  repairLevel: Level; repairNote: string;
  redundancy: string;
  /** 新形态的设备：没有长期运行数据，取值比成熟设备更不可靠。做悲观敏感性时这些项会被打折。 */
  novel?: boolean;
  /** 只降频、不打断任务的事件（例如高温天散热不足）：不计任务级恢复的 10 分钟。 */
  noRestart?: boolean;
}
export type GenId = 'gen1' | 'gen2';

// ── 取值的四种写法：故障率和修复时间（取数据表 / 假设），接住比例（由按需失败概率推 / 假设）──
type Rate = Pick<FacilitySpec, 'field' | 'level' | 'rateNote' | 'mtbfYears' | 'repairHours' | 'repairLevel' | 'repairNote'>;
type Absorb = Pick<FacilitySpec, 'absorbed' | 'absorbLevel' | 'absorbField' | 'absorbNote'>;
const yrs = (v: number) => (v >= 100 ? Math.round(v).toLocaleString('en-US') : v >= 10 ? v.toFixed(1) : v.toFixed(2));
const pc = (v: number) => `${(v * 100).toFixed(v < 0.01 ? 2 : 1)}%`;
/** 故障率和修复时间取数据表的一行。scale = 在那一行的故障率上再乘多少（例如管长），乘过的标“换算”。 */
function byField(field: string, o: { scale?: number; scaleNote?: string } = {}): Rate {
  const r = FIELD[field], rate = rateOf(field) * (o.scale ?? 1), level: Level = o.scale && r.level !== 'assumed' && r.level !== 'user' ? 'derived' : r.level;
  return { field, level, mtbfYears: 1 / rate, rateNote: `${r.name}：${+rate.toPrecision(4)} 次/年/台，即 ${yrs(1 / rate)} 年一遇${o.scaleNote ? `（${o.scaleNote}）` : ''}`,
    repairHours: repairHoursOf(field), repairLevel: r.level === 'original' || r.level === 'secondary' ? 'derived' : r.level, repairNote: repairNoteOf(field) };
}
/** 数据表里没有：故障率和修复时间都是假设。why 写清楚为什么没有数。 */
const guess = (years: number, hours: number, why: string): Rate => ({ level: 'assumed', mtbfYears: years, rateNote: `假设 ${years} 年一遇。${why}`, repairHours: hours, repairLevel: 'assumed', repairNote: `${hours} 小时（假设，含等待）` });
/** 靠一次按需动作接住：接住比例 = 1 − 这个动作一次失败的概率（数据表）。how 说明是哪个动作、还有什么没算进去。 */
function byDemand(field: string, how: string): Absorb {
  const p = failOnDemandOf(field), lv = FIELD[field].level;
  return { absorbed: 1 - p, absorbLevel: lv === 'assumed' || lv === 'user' ? lv : 'derived', absorbField: field, absorbNote: `${how}：1 − ${FIELD[field].name}的每次失败概率 ${pc(p)} = ${(100 - p * 100).toFixed(2)}%` };
}
const guessAbsorb = (v: number, why: string): Absorb => ({ absorbed: v, absorbLevel: 'assumed', absorbNote: `假设 ${pc(v)}。${why}` });

const K = CAMPUS;
const BUILDINGS = K.groups * K.buildingsPerGroup, PODS = BUILDINGS * K.podsPerBuilding, SNS = PODS * K.snPerPod;
const CARDS_SN = K.cabsPerSn * K.nodesPerCab * K.npusPerNode, CARDS = SNS * CARDS_SN, POD = K.snPerPod * CARDS_SN;
const C = { buildings: BUILDINGS, supernodes: SNS, cardsPerSn: CARDS_SN, computeCabs: SNS * K.cabsPerSn, icCabs: SNS * K.icabsPerSn, groups: K.groups };
// ── 结构依据：华为公开的《3D数据中心概要设计图库》强电、暖通动力两册（读图记录见 docs/design/14）──
// 图纸给的是结构：有哪些设备、各几台、谁带谁。basis = 'drawing' 的项，台数和分区是从图上读或数出来的（没有全部复核）；
// basis = 'assumed' 的项图上没有或定不了。失效率、冗余接住的比例、修复时间图上一概没有：取数据表，数据表里没有的是假设。
// 图纸一栋楼数出 52 个供电单元：图纸布局下正好一个供电单元带一个超节点（52 个）；POD 布局下一栋楼是 48 个超节点，仍按“一个供电单元带一个超节点”处理。
// 这个对应关系是假设：图上没有 POD，也没有超节点。
/** 图纸上一栋楼的数量：唯一的来源在 model/campus.ts，这里原样转出，给用到它的页面和测试。 */
export { DRAWING };
const D = DRAWING, BLD = CARDS / BUILDINGS, QUAD = BLD / D.quadrants, MVG = BLD / D.mvPairs;
// 设施侧的分区按图纸（一栋楼 4 个象限）。POD 布局下页面上的冷源分区叫 POD，这里的“象限”前面写明是图纸上的，免得和 POD 混
const QP = K.layout === 'wuhu' ? '' : '图纸上的';
/** 设施分层：从外到内。 */
export const FACILITY_GROUPS = [
  { id: 'fac-grid', name: '园区外电与中压', layer: 1, note: '220kV 变电站、10kV 市电回路、楼内中压母线（A / B 段有母联）' },
  { id: 'fac-backup', name: '后备电源', layer: 2, note: '柴发楼：10kV 1800kW 机组按组并机，每组 7 ~ 9 用 1 备；同组 A、B 共用一段并机母线' },
  { id: 'fac-power', name: '供电单元', layer: 3, note: '2 台 3150kVA 变压器（A / B，低压有母联），每侧 5 台 600kVA UPS 各带一个电池柜，母线下到机柜' },
  { id: 'fac-cooling', name: '冷却', layer: 4, note: '屋面冷却塔、一层水力模块（板换 + 泵），按象限共用；TMU 在一层，按机柜列专用（图纸上就叫 TMU；仿真里部件类型沿用旧名 cdu）' },
] as const;

// ── 后备电源用到的几个量 ──
/** 全园区市电同时失压多少年一遇（假设；没有查到中国 10kV 专线用户的停电统计，见数据表 grid 一行的说明）。柴发只在这时被用到。 */
export const UTILITY_LOSS_YEARS = 50;
/** 每组柴发几台、要几台才带得动自己的分区（图纸：7 ~ 9 用 1 备；取 8 用 1 备，和事件仿真一致）。 */
export const GEN_SETS = 9, GEN_SETS_NEED = 8;
/** 单台柴发“市电失压时接不上”的概率 = 起动失败 + 带载首小时失败（两项都是公开数据，相加是换算）。 */
export const genSetFail = () => failOnDemandOf('gen-start') + failOnDemandOf('gen-load');
/** 一组柴发带不动自己的分区 = 9 台里有 2 台以上接不上（各台独立，二项分布）。 */
export const genGroupFail = () => atLeastFail(GEN_SETS, GEN_SETS - GEN_SETS_NEED + 1, genSetFail());
/** 市电失压后多久恢复：没有后备的分区要等到这时（数据表 hv-station 一行，假设）。 */
const UTIL_BACK = (): Pick<Rate, 'repairHours' | 'repairLevel' | 'repairNote'> => ({ repairHours: repairHoursOf('hv-station'), repairLevel: FIELD['hv-station'].level, repairNote: `等市电恢复：${repairNoteOf('hv-station')}` });
/** 立管一对按多长算（英尺，假设：供回水各约 60 米）。数据表的水管故障率是每 100 英尺的。 */
const RISER_FT = 400;

const GRID: FacilitySpec[] = [
  { id: 'hv-station', group: 'fac-grid', name: '220kV 变电站', basis: 'assumed', units: K.hv.stations, unitNote: `${K.hv.stations} 座`, fault: '整站失电', ...byField('hv-station'), ...guessAbsorb(0.98, '上级变电站图上没有；各站 N-1 仍够用是本项目的假设'), switchSeconds: 10,
    blastCards: CARDS / K.hv.stations, blast: `约 1/${K.hv.stations} 园区`, redundancy: '上级变电站图上没有；各站 N-1 仍够用是本项目的假设' },
  { id: 'mv-feed', group: 'fac-grid', name: '10kV 市电回路', basis: 'drawing', units: C.buildings * D.feeders, unitNote: `每栋楼 A、B 各 ${D.feeders / 2} 回`, fault: '进线电缆或上级开关故障', ...byField('mvf'),
    ...byDemand('mvt', '中压母联自投接住。保守：母联没合上时还有低压母联和另一路（2N），没有再往下乘'), switchSeconds: 5,
    blastCards: MVG * 2, blast: '两对中压母线（约 1/6 栋楼）', redundancy: '一回 T 接两段中压母线；另一路（A 或 B）带全部负载' },
  { id: 'mv-bus', group: 'fac-grid', name: '10kV 中压母线段', basis: 'drawing', units: C.buildings * D.mvPairs * 2, unitNote: `每栋楼 ${D.mvPairs} 对（A / B）`, fault: '母线或开关柜故障', ...byField('mvb'),
    ...byDemand('lvt', '母线段故障时中压母联不能合，由各供电单元的低压母联接住。保守：低压母联没合上时另一路（2N）仍在，没有再往下乘；各单元的母联独立动作，这里按整组一起算'), switchSeconds: 0,
    blastCards: MVG, blast: '4 ~ 5 个供电单元（1/12 栋楼）', redundancy: '每对带 4 ~ 5 个供电单元；另一段带全部负载' },
  { id: 'mv-tie', group: 'fac-grid', name: '中压母联', basis: 'drawing', units: C.buildings * D.mvPairs, unitNote: '每对中压母线 1 台', fault: '母联误合或拒分，故障带到另一段', ...byField('mvt-sop'),
    ...guessAbsorb(0, '误合以后两段一起失电是保守的假设，没有公开数据'), switchSeconds: 0,
    blastCards: MVG, blast: 'A、B 两段同时失电（1/12 栋楼）', redundancy: 'A、B 的耦合点，没有冗余' },
];
/** 柴发并机母线：备用设备，坏了平时看不出来。一年里“市电失压、这一组的并机母线又正好不可用”的次数 = 市电失压的频率 × 并机母线不可用的概率。 */
const genBus = (): FacilitySpec => { const u = standbyUnavailability('genbus'), years = UTILITY_LOSS_YEARS / u;
  return { id: 'gen-bus', group: 'fac-backup', name: '柴发并机母线', basis: 'drawing', units: C.buildings * D.mvPairs, unitNote: '每组柴发 1 段，对应一对中压母线', fault: '市电失压时这一组并不上（并机母线或并机柜故障）',
    field: 'genbus', level: FIELD.genbus.level === 'user' ? 'user' : 'derived', mtbfYears: years,
    rateNote: `市电失压 ${UTILITY_LOSS_YEARS} 年一遇（假设）× 当时并机母线不可用的概率 ${pc(u)} = ${yrs(years)} 年一遇。不可用的概率 = ${FIELD.genbus.name}的故障率 ${rateOf('genbus')} 次/年 ×（每月试验一次、平均潜伏 ${TEST_INTERVAL_HOURS / 2} 小时，假设 + 修复 ${repairHoursOf('genbus')} 小时）÷ 8760`,
    ...guessAbsorb(0, '同组的 A、B 共用一段并机母线，这一级不是 2N'), switchSeconds: 0,
    blastCards: MVG, blast: 'A、B 两段都没有后备（1/12 栋楼）', ...UTIL_BACK(), redundancy: '同组的 A、B 共用一组柴发和一段并机母线，这一级不是 2N' }; };
const GEN_BUS = genBus();
/** 一组柴发带不动：每次市电失压各组都要起机，9 台里 2 台以上接不上就带不动（各台独立）。 */
const genGroup = (): FacilitySpec => { const p1 = genSetFail(), pg = genGroupFail();
  return { id: 'gen-group', group: 'fac-backup', name: '柴发组（一组带不动）', basis: 'drawing', units: C.buildings * D.mvPairs, unitNote: `每对中压母线 1 组，每组 ${GEN_SETS} 台需 ${GEN_SETS_NEED} 台（图纸是 7 ~ 9 用 1 备）`, fault: `市电失压，这一组 ${GEN_SETS} 台里有 ${GEN_SETS - GEN_SETS_NEED + 1} 台以上接不上`,
    level: 'assumed', mtbfYears: UTILITY_LOSS_YEARS, rateNote: `每次市电失压各组都要起机：${UTILITY_LOSS_YEARS} 年一遇（假设，没有查到中国 10kV 专线用户的停电统计）`,
    absorbed: 1 - pg, absorbLevel: 'derived', absorbField: 'gen-start',
    absorbNote: `二项分布：单台接不上 = 起动失败 ${pc(failOnDemandOf('gen-start'))} + 带载首小时失败 ${pc(failOnDemandOf('gen-load'))} = ${pc(p1)}；${GEN_SETS} 台里 ${GEN_SETS - GEN_SETS_NEED + 1} 台以上同时接不上的概率 ${pc(pg)}，接住 ${(100 - pg * 100).toFixed(2)}%。各台按独立算，是下限：核电安全级机组的数，而且共因（燃油、控制逻辑、并机）不在里面，共因单列在下一项`,
    switchSeconds: 60, blastCards: MVG, blast: '这一组带的分区（1/12 栋楼）', ...UTIL_BACK(), redundancy: `UPS 电池撑到柴发并机带载；每组 ${GEN_SETS_NEED} 用 1 备，各组只带自己的分区` }; };
const GEN_GROUP = genGroup();
const GEN_CCF = (redundancy: string): FacilitySpec => ({ id: 'gen-set', group: 'fac-backup', name: '柴发（全园区同时接不上，共因）', basis: 'assumed', units: 1, unitNote: '全园区按一套计', fault: '市电全失且后备整体没有接上（共因：并机控制、保护误动、燃油）',
  level: 'assumed', mtbfYears: UTILITY_LOSS_YEARS, rateNote: `市电全失 ${UTILITY_LOSS_YEARS} 年一遇（假设）`,
  ...guessAbsorb(0.97, '共因没有公开的概率数据。公开的事故复盘里，柴发没带上负载多数是整站一起出问题（并机控制器、保护动作、电压不稳），不是各台独立起动失败，见来源清单的事故复盘'), switchSeconds: 60,
  blastCards: CARDS, blast: '全园区', ...UTIL_BACK(), redundancy });
const UPS_N = D.upsPerSide * 2, G2N = { novel: true } as const;
const NO_DATA = '没有查到公开数据';

export const FACILITY: FacilitySpec[] = [
  ...GRID,
  GEN_CCF('UPS 电池撑到柴发并机带载；每组 7 ~ 9 用 1 备（图纸）。电池备电时间、储油量图上没有'),
  GEN_GROUP,
  GEN_BUS,
  { id: 'pod-tx', group: 'fac-power', name: '变压器（3150kVA）', basis: 'drawing', units: SNS * 2, unitNote: '每个供电单元 2 台（A / B）', fault: '变压器故障退出', ...byField('tx'),
    ...byDemand('lvt', '低压母联合闸接住。保守：母联没合上时另一路（2N）仍在，没有再往下乘'), switchSeconds: 0,
    blastCards: CARDS_SN, blast: '一个供电单元（一个超节点）', redundancy: '另一路带全部负载；低压侧有母联' },
  { id: 'lv-tie', group: 'fac-power', name: '低压母联', basis: 'drawing', units: SNS, unitNote: '每个供电单元 1 台，标“电气联锁”', fault: '母联误合或联锁失效，故障带到另一路', ...byField('lvt-sop'),
    ...guessAbsorb(0, '误合以后两路一起失电是保守的假设，没有公开数据'), switchSeconds: 0,
    blastCards: CARDS_SN, blast: '一个供电单元的 A、B 同时失电', redundancy: 'A、B 的耦合点，没有冗余' },
  { id: 'pod-ups', group: 'fac-power', name: 'UPS（600kVA）', basis: 'drawing', units: SNS * UPS_N, unitNote: `每个供电单元 ${UPS_N} 台（每侧 ${D.upsPerSide} 台并联）`, fault: 'UPS 整机故障', ...byField('ups'),
    ...guessAbsorb(0.995, '同侧其余模块和另一路接住，不靠按需动作；一台故障把并机母线拖垮的比例没有公开数据'), switchSeconds: 0,
    blastCards: CARDS_SN, blast: '一个供电单元（一个超节点）', redundancy: '另一路带全部负载；带维修旁路。同侧 5 台是 5 用还是 4 用 1 备图上没写' },
  { id: 'pod-bat', group: 'fac-power', name: '电池柜（屋面电池间）', basis: 'drawing', units: SNS * UPS_N, unitNote: '每台 UPS 1 个', fault: '电池柜故障退出', ...byField('bat'),
    ...guessAbsorb(0.999, '只在市电失压时才用到，同侧其余电池和另一路仍在'), switchSeconds: 0,
    blastCards: CARDS_SN, blast: '一个供电单元（一个超节点）', redundancy: '只在市电失压时才用到；同侧其余电池和另一路仍在。电池类型和备电时间图上没有' },
  { id: 'rack-feed', group: 'fac-power', name: '母线、插接箱与机柜电源框', basis: 'drawing', units: (C.computeCabs + C.icCabs), unitNote: '每台机柜一套（A / B）；没有列头柜', fault: '插接箱或电源框故障',
    ...guess(200, 2, `插接箱和机柜电源框${NO_DATA}（母线槽本身有：${FIELD.bw.ratePerYear} 次/年，是 0 次故障的上限估计，比这里的假设小得多）`), ...guessAbsorb(0.98, '柜内 A / B 各能带整柜是假设'), switchSeconds: 0,
    blastCards: 64, blast: '一台计算柜', redundancy: '5000A 母线下到二层，列中部变 2500A，插接箱到柜；柜内 A / B 各能带整柜（后一条是假设）' },
  { id: 'cool-tower', group: 'fac-cooling', name: '冷却塔', basis: 'drawing', units: C.buildings * D.towers, unitNote: `每栋楼 ${D.towers} 台（每象限 13 台）`, fault: '风机或布水故障', ...byField('tower'),
    ...byDemand('tower', '备用冷却塔自动投入接住。只算了单台起动失败，是下限：群控逻辑、共用管路这类共因没有算'), switchSeconds: 120,
    blastCards: QUAD, blast: `${QP}一个象限（1/4 栋楼）`, redundancy: '象限内共用；几用几备图上没有，按有备用算（假设）' },
  { id: 'cool-module', group: 'fac-cooling', name: '水力模块（板换、阀组）', basis: 'drawing', units: C.buildings * D.hydroModules, unitNote: `每栋楼 ${D.hydroModules} 个液冷撬块（每象限 3 个）`, fault: '板换或阀组故障，模块退出', ...byField('hm-static'),
    ...guessAbsorb(0.99, '模块之间有联通管，能不能互带图上看不出（假设能）'), switchSeconds: 300,
    blastCards: QUAD / 3, blast: `${QP} 1/3 个象限`.trim(), redundancy: '模块之间有联通管；能不能互带图上看不出（假设能）。图上没有冷机和蓄冷罐' },
  { id: 'cool-pump', group: 'fac-cooling', name: '水力模块水泵', basis: 'drawing', units: C.buildings * D.hydroModules * 6, unitNote: '每个撬块冷冻泵、冷却泵各 3 台', fault: '水泵故障', ...byField('pump'),
    ...byDemand('pump', '备用泵自动投入接住。只算了单台起动失败，是下限'), switchSeconds: 30,
    blastCards: QUAD / 3, blast: `${QP} 1/3 个象限`.trim(), redundancy: '3 台里几用几备图上没有，按 2 用 1 备算（假设）；泵接在 UPS 输出上' },
  { id: 'cool-riser', group: 'fac-cooling', name: '冷却水立管与干管', basis: 'drawing', units: C.buildings * D.quadrants * D.riserPairsPerQuadrant, unitNote: `每象限 ${D.riserPairsPerQuadrant} 对立管直通屋面`, fault: '泄漏或阀门故障，一对立管退出', ...byField('pipe', { scale: RISER_FT / 100, scaleNote: `每 100 英尺的故障率 × 假设的 ${RISER_FT} 英尺；原表是 0 次故障的上限估计` }),
    ...guessAbsorb(0.9, '阀门和分段在另一张系统图上，本册没有'), switchSeconds: 0,
    blastCards: QUAD / D.riserPairsPerQuadrant, blast: `一对立管带的部分（${QP} 1/8 个象限）`.replace('（ ', '（'), redundancy: '没看到跨象限的联络管；阀门和分段在另一张系统图上，本册没有' },
  { id: 'cool-cdu', group: 'fac-cooling', name: 'TMU（在一层）', basis: 'drawing', units: SNS * D.tmuPerUnit, unitNote: `每半列机柜 ${D.tmuPerUnit} 台，按一个超节点算`, fault: 'TMU 故障', ...byField('tmu'),
    ...guessAbsorb(0.9, '4 台里几用几备图上没有，按 3 用 1 备算；其余 3 台升速能不能顶住没有公开数据'), switchSeconds: 10,
    blastCards: C.cardsPerSn, blast: '一个超节点', redundancy: '4 台里几用几备图上没有，按 3 用 1 备算（假设）；二次侧是 DN200 环管；接在 UPS 输出上' },
  { id: 'cool-loop', group: 'fac-cooling', name: '二次侧管路与快接头', basis: 'assumed', units: C.computeCabs, unitNote: '每台计算柜一套', fault: '漏液',
    ...guess(300, 4, `冷板和快接头的泄漏率${NO_DATA}`), ...guessAbsorb(0, '没有冗余：检出后关断这台柜'), switchSeconds: 0,
    blastCards: 64, blast: '一台计算柜', redundancy: '没有冗余：检出后关断这台柜' },
];


// ── 下一代：800V 直流 + 侧柜（CBU + BBU），TMU + 空冷岛（结构见 model/generation.ts）──
// 口径：分区沿用图纸（供电单元 = 一个超节点，中压母线和柴发按组，冷源按象限），只把设备换成下一代的；这是推演，图纸里没有下一代。
// 机柜按 600 kW 算，一个超节点 4 台计算柜。集群组网和超节点另外选（见 GEN2_PRESET）。
// 设施故障的折算只用到“波及的卡占全园区的比例”，所以超节点换成多少卡都不影响设施侧的数。
// 取值：沿用的成熟设备（外电、柴发、水泵、干冷器的风机、冷水机组）取数据表；新形态设备（固态变压器、直流母线、侧柜、CBU、BBU、储能）没有公开数据，全部是假设。
// 标了 novel 的是新形态设备，没有长期运行数据，比当前一代的取值更不可靠。
const G2_CABS = SNS * 4, G2_CAB_CARDS = CARDS_SN / 4;
const NOVEL = '新形态设备，没有长期运行数据';
export const FACILITY_GROUPS_GEN2 = [
  { id: 'fac-grid', name: '园区外电与中压', layer: 1, note: '220kV 变电站、10kV 市电回路、楼内中压母线（沿用图纸）' },
  { id: 'fac-backup', name: '后备电源', layer: 2, note: '园区构网型储能 + 柴发（按组并机，沿用图纸）' },
  { id: 'fac-power', name: '供电单元', layer: 3, note: '固态变压器 → 800V 直流母线 → 侧柜（CBU + BBU）→ 柜内 DC/DC' },
  { id: 'fac-cooling', name: '冷却', layer: 4, note: '空冷岛（干冷器）、补冷冷机、蓄冷罐按象限共用，TMU 和二次侧到冷板' },
] as const;
export const FACILITY_GEN2: FacilitySpec[] = [
  ...GRID,
  GEN_CCF('CBU、BBU、储能逐级接力，撑到柴发并机带载；柴发 N+1'),
  GEN_GROUP,
  GEN_BUS,
  { id: 'bess', group: 'fac-backup', name: '园区构网型储能', basis: 'assumed', units: C.groups, unitNote: '每个组团 1 套', fault: '变流器或电池簇故障退出', ...byField('bess'),
    ...guessAbsorb(0.999, '退出后回到市电 + 柴发，不直接掉电'), switchSeconds: 0,
    blastCards: CARDS / C.groups, blast: '一个组团', redundancy: '平时做削峰和电网支撑，退出后回到市电 + 柴发，不直接掉电', ...G2N },
  { id: 'pod-sst', group: 'fac-power', name: '固态变压器', basis: 'assumed', units: SNS * 2, unitNote: '每个供电单元 2 台（A / B）', fault: '功率模块故障退出', ...byField('sst'),
    ...guessAbsorb(0.99, '另一路带全部负载'), switchSeconds: 0,
    blastCards: CARDS_SN, blast: '一个供电单元（一个超节点）', redundancy: '另一路带全部负载', ...G2N },
  { id: 'pod-dcbus', group: 'fac-power', name: '800V 直流母线与保护', basis: 'assumed', units: SNS * 2, unitNote: '每个供电单元 2 路（A / B）', fault: '直流短路、电弧，或保护拒动、误动',
    ...guess(40, 6, NOVEL), ...guessAbsorb(0.95, '直流没有过零点，故障隔离和选择性比交流难'), switchSeconds: 0,
    blastCards: CARDS_SN, blast: '一个供电单元（一个超节点）', redundancy: '另一路仍在；支路短路由固态断路器选择性切除（假设），母线本体故障或断路器拒动时掉整路', ...G2N },
  { id: 'sn-sidecar', group: 'fac-power', name: '侧柜（直流配电）', basis: 'assumed', units: SNS * 2, unitNote: '每个超节点 2 台（A / B）', fault: '侧柜配电或变换故障',
    ...guess(25, 2, NOVEL), ...guessAbsorb(0.98, 'A / B 两台，各能带整个超节点'), switchSeconds: 0,
    blastCards: CARDS_SN, blast: '一个超节点', redundancy: 'A / B 两台，各能带整个超节点', ...G2N },
  { id: 'sn-cbu', group: 'fac-power', name: 'CBU（超级电容）', basis: 'assumed', units: SNS * 2, unitNote: '每台侧柜 1 套', fault: '容量衰减到顶不住负载尖峰，或模组故障',
    ...guess(12, 2, NOVEL), ...guessAbsorb(0.98, '另一台侧柜的 CBU 仍在'), switchSeconds: 0,
    blastCards: CARDS_SN, blast: '一个超节点', redundancy: '另一台侧柜的 CBU 仍在', ...G2N },
  { id: 'sn-bbu', group: 'fac-power', name: 'BBU（锂电）', basis: 'assumed', units: SNS * 2, unitNote: '每台侧柜 1 套', fault: '电池模组故障退出', ...byField('bbu'),
    ...guessAbsorb(0.999, '只在市电失压时才用到；另一台侧柜的 BBU 仍在'), switchSeconds: 0,
    blastCards: CARDS_SN, blast: '一个超节点', redundancy: '只在市电失压时才用到；另一台侧柜的 BBU 仍在', ...G2N },
  { id: 'rack-feed', group: 'fac-power', name: '柜内 DC/DC 电源框', basis: 'assumed', units: G2_CABS, unitNote: '每台计算柜一套，A / B 双输入', fault: '电源框整框故障（单个模块故障由备用模块补位，不算）',
    ...guess(200, 2, `机柜电源框${NO_DATA}`), ...guessAbsorb(0.98, '6 个模块 5 用 1 备、A / B 双输入（假设）；接不住的是背板、控制这类整框的故障'), switchSeconds: 0,
    blastCards: G2_CAB_CARDS, blast: '一台计算柜（四分之一个超节点）', redundancy: '6 个模块 5 用 1 备、A / B 双输入（假设）' },
  { id: 'cool-dry', group: 'fac-cooling', name: '空冷岛干冷器', basis: 'assumed', units: C.buildings * D.towers, unitNote: `每栋楼 ${D.towers} 台，占冷却塔的位置`, fault: '风机或盘管故障', ...byField('dry'),
    ...byDemand('dry', '备用干冷器自动投入接住。只算了单台风机起动失败，是下限'), switchSeconds: 60,
    blastCards: QUAD, blast: `${QP}一个象限（1/4 栋楼）`, redundancy: '象限内共用，有备用；风机多，单台故障影响小' },
  { id: 'cool-heat', group: 'fac-cooling', name: '极端高温（空冷岛能力不足）', basis: 'assumed', units: 1, unitNote: '全园区同时发生', fault: '室外温度超过设计点，喷淋和补冷没有顶上',
    ...guess(0.5, 6, '一年几次、持续多久取决于厂址气象，没有接气象数据'), ...guessAbsorb(0.95, '绝热喷淋和补冷冷机投入；这是全园区的共因，N+1 解决不了'), switchSeconds: 0,
    blastCards: CARDS * 0.2, blast: '全园区降频约两成', redundancy: '绝热喷淋（假设有）和补冷冷机投入；这是全园区的共因，N+1 解决不了', ...G2N, noRestart: true },
  { id: 'cool-trim', group: 'fac-cooling', name: '补冷冷机', basis: 'assumed', units: C.buildings * D.quadrants * 4, unitNote: '每象限 4 台 3 用 1 备，3 台合起来带 40% 的设计负荷（假设，和事件仿真一致）', fault: '需要时启动失败或运行中故障', ...byField('chiller'),
    ...byDemand('chiller', '备用冷机起动接住。起动失败概率在不同电厂之间差别很大（原表误差因子 10）'), switchSeconds: 300,
    blastCards: QUAD, blast: `${QP}一个象限（1/4 栋楼）`, redundancy: '只在高温天运行，平时不开；3 用 1 备（假设）' },
  { id: 'cool-module', group: 'fac-cooling', name: '水力模块（板换、阀组）', basis: 'assumed', units: C.buildings * D.hydroModules, unitNote: `每栋楼 ${D.hydroModules} 个（沿用图纸）`, fault: '板换或阀组故障，模块退出', ...byField('hm-static'),
    ...guessAbsorb(0.99, '模块之间有联通管，假设能互带'), switchSeconds: 300,
    blastCards: QUAD / 3, blast: `${QP} 1/3 个象限`.trim(), redundancy: '模块之间有联通管，假设能互带' },
  { id: 'cool-pump', group: 'fac-cooling', name: '水力模块水泵', basis: 'assumed', units: C.buildings * D.hydroModules * 3, unitNote: '每个撬块 3 台（干冷器不分冷冻、冷却两侧）', fault: '水泵故障', ...byField('pump'),
    ...byDemand('pump', '备用泵自动投入接住。只算了单台起动失败，是下限'), switchSeconds: 30,
    blastCards: QUAD / 3, blast: `${QP} 1/3 个象限`.trim(), redundancy: '2 用 1 备（假设）' },
  { id: 'cool-riser', group: 'fac-cooling', name: '一次侧立管与干管', basis: 'assumed', units: C.buildings * D.quadrants * D.riserPairsPerQuadrant, unitNote: `每象限 ${D.riserPairsPerQuadrant} 对（沿用图纸）`, fault: '泄漏或阀门故障，一对立管退出', ...byField('pipe', { scale: RISER_FT / 100, scaleNote: `每 100 英尺的故障率 × 假设的 ${RISER_FT} 英尺；原表是 0 次故障的上限估计` }),
    ...guessAbsorb(0.9, '没有跨象限联络'), switchSeconds: 0,
    blastCards: QUAD / D.riserPairsPerQuadrant, blast: `一对立管带的部分（${QP} 1/8 个象限）`.replace('（ ', '（'), redundancy: '没有跨象限联络' },
  { id: 'cool-tmu', group: 'fac-cooling', name: 'TMU（热管理单元）', basis: 'assumed', units: SNS, unitNote: '每个超节点 1 台，内有 2 台循环泵（假设，和事件仿真一致）', fault: 'TMU 故障（控制器、一路供电或循环泵）', ...byField('tmu'),
    ...guessAbsorb(0.95, '厂商口径：双路供电、关键器件冗余、不停机补液；没有独立验证'), switchSeconds: 3,
    blastCards: C.cardsPerSn, blast: '一个超节点', redundancy: '厂商口径：双路供电、关键器件冗余、不停机补液；没有独立验证', ...G2N },
  { id: 'cool-loop', group: 'fac-cooling', name: '二次侧管路与快接头', basis: 'assumed', units: G2_CABS, unitNote: '每台计算柜一套', fault: '漏液',
    ...guess(150, 4, `冷板和快接头的泄漏率${NO_DATA}；全液冷后每柜接头更多，假设漏液率是当前的两倍`), ...guessAbsorb(0, '没有冗余'), switchSeconds: 0,
    blastCards: G2_CAB_CARDS, blast: '一台计算柜（四分之一个超节点）', redundancy: 'TMU 不停机补液只争取时间（补液箱约 4 小时，假设），漏点还是要停这台柜修；全液冷后每柜接头更多（假设漏液率是当前的两倍），一台柜的卡数是当前的 4 倍' },
];
// 事件故障与可用度设施项并非一一对应，禁止自动把单次事件的频率套给整个设施项。
for (const gen of ['gen1','gen2'] as const) {
  const specs = gen === 'gen1' ? FACILITY : FACILITY_GEN2;
  for (const {id, mtbfYears, repairHours, absorbed} of facilityOverrides(gen)) {
    const i = specs.findIndex(f => f.id === id);
    if (i < 0) throw new Error('未知设施项 ' + gen + '/' + id);
    const f = { ...specs[i] }, note = '数据源 · ' + catalogLabel;
    if (mtbfYears != null) { f.mtbfYears = mtbfYears; f.level = 'user'; f.rateNote = note; }
    if (repairHours != null) { f.repairHours = repairHours; f.repairLevel = 'user'; f.repairNote = note; }
    if (absorbed != null) { f.absorbed = absorbed; f.absorbLevel = 'user'; f.absorbNote = note; }
    specs[i] = f;
  }
}
export const facilityOf = (gen: GenId = 'gen1') => (gen === 'gen2' ? FACILITY_GEN2 : FACILITY);
export const facilityGroupsOf = (gen: GenId = 'gen1') => (gen === 'gen2' ? FACILITY_GROUPS_GEN2 : FACILITY_GROUPS);
/** 一项设施的取值从哪来，写成一段话：给模型的 evidence 和页面的悬停说明用。 */
export const provenanceOf = (f: FacilitySpec) => `故障率〔${LEVEL_NAME[f.level]}〕${f.rateNote}。冗余接住〔${LEVEL_NAME[f.absorbLevel]}〕${f.absorbNote}。修复〔${LEVEL_NAME[f.repairLevel]}〕${f.repairNote}`;
/** 到场和备件等待（小时，假设），原样转出给页面。 */
export { LOGISTICS_HOURS };

/** 设施侧的措施（取值都是假设）。enabled = 默认启用；effect 只有两种：把接住比例抬到某个值，或把故障次数降一个比例。 */
export interface FacMeasure { id: string; name: string; category: Measure['category']; ids: string[]; absorbTo?: number; cut?: number; enabled: boolean; rationale: string }
const MEASURES = (gen: GenId): FacMeasure[] => gen === 'gen2' ? [
  { id: 'fac-thermal-store', name: '蓄冷罐连续供冷', category: 'contain', ids: ['cool-dry', 'cool-trim', 'cool-pump', 'cool-module'], absorbTo: 0.999, enabled: true, rationale: '冷源设备故障到备用设备带上负载之间，由蓄冷罐放冷顶住。干冷器和水泵的基线已经按备机自动投入算（接住比例由公开的起动失败概率推出，高于 99.9%），这一项实际只抬高补冷冷机和水力模块' },
  { id: 'fac-backup-drill', name: '备电逐级接力 + 柴发并机定期带载演练', category: 'contain', ids: ['gen-set', 'hv-station'], absorbTo: 0.995, enabled: true, rationale: '定期带载演练把“市电失压时后备接不上”的概率压下去' },
  { id: 'fac-leak-guard', name: '漏液检测与分支关断', category: 'prevent', ids: ['cool-loop'], cut: 0.5, enabled: true, rationale: '渗漏在滴漏阶段检出并关断支路，一半的漏液不发展成停柜' },
  { id: 'fac-dc-protect', name: '直流保护加强（电弧检测 + 母线分段）', category: 'contain', ids: ['pod-dcbus'], absorbTo: 0.99, enabled: false, rationale: '固态断路器的选择性切除已经算在基线里；再加电弧检测和母线分段，把断路器拒动和母线本体故障的波及压小' },
  { id: 'fac-heat-plan', name: '高温天预案（补冷冷机提前预冷 + 按预报降载）', category: 'contain', ids: ['cool-heat'], absorbTo: 0.99, enabled: false, rationale: '按气象预报提前把补冷冷机开起来，不等到供水温度越限' },
  { id: 'fac-cbu-health', name: 'CBU / BBU 在线健康监测与分批更换', category: 'prevent', ids: ['sn-cbu', 'sn-bbu'], cut: 0.5, enabled: false, rationale: '容量和内阻在线监测，衰减的模组在计划窗口里换掉' },
  { id: 'fac-predictive', name: '电力与暖通设备预测性维护', category: 'prevent', ids: ['pod-sst', 'sn-sidecar', 'cool-dry', 'cool-pump', 'cool-module', 'cool-tmu'], cut: 0.3, enabled: false, rationale: '在线监测，劣化的设备在计划窗口里换掉，三成故障不在运行中发生' },
] : [
  { id: 'fac-cool-standby', name: '备用冷却塔、水泵、水力模块自动投入并定期轮换', category: 'contain', ids: ['cool-tower', 'cool-pump', 'cool-module'], absorbTo: 0.999, enabled: true, rationale: '图纸上没有蓄冷罐，冷源设备故障只能靠备用设备及时带上；冷却塔、泵、TMU 接在 UPS 输出上，市电切换时不停。冷却塔和水泵的基线已经按备机自动投入算（接住比例由公开的起动失败概率推出，高于 99.9%），这一项实际只抬高水力模块' },
  { id: 'fac-backup-drill', name: '柴发并机定期带载演练', category: 'contain', ids: ['gen-set', 'hv-station'], absorbTo: 0.995, enabled: true, rationale: '定期带载演练把“市电失压时后备接不上”的概率压下去' },
  { id: 'fac-tie-interlock', name: '母联防误（联锁校验、操作票、定期传动试验）', category: 'prevent', ids: ['mv-tie', 'lv-tie'], cut: 0.5, enabled: false, rationale: 'A、B 的耦合点在母联；把误合和联锁失效减半' },
  { id: 'fac-gen-bus-split', name: '柴发并机母线分段（A、B 各一段）', category: 'contain', ids: ['gen-bus'], absorbTo: 0.9, enabled: false, rationale: '图纸上同组 A、B 共用一段并机母线；分段后一段故障另一段还能带' },
  { id: 'fac-leak-guard', name: '漏液检测与分支关断', category: 'prevent', ids: ['cool-loop'], cut: 0.5, enabled: true, rationale: '快接头和软管的渗漏在滴漏阶段检出并关断支路，一半的漏液不发展成停柜' },
  { id: 'fac-predictive', name: '电力与暖通设备预测性维护', category: 'prevent', ids: ['pod-tx', 'pod-ups', 'cool-module', 'cool-pump', 'cool-tower', 'cool-cdu'], cut: 0.3, enabled: false, rationale: '振动、温升、局放、油液等在线监测，劣化的设备在计划窗口里换掉，三成故障不在运行中发生' },
];
/** 设施侧的措施。“把接住比例抬到某个值”的措施只作用在基线低于这个值的设备上：基线已经更高的（由公开的按需失败概率推出来的）不会被压低。 */
export const facilityMeasures = (gen: GenId = 'gen1'): FacMeasure[] => { const F = facilityOf(gen);
  return MEASURES(gen).map((m) => (m.absorbTo == null ? m : { ...m, ids: m.ids.filter((id) => (F.find((f) => f.id === id)?.absorbed ?? 0) < m.absorbTo!) })); };

/** 一次接不住的设施故障折合成“整个任务停多久”：任务级恢复一次（10 分钟），加上受影响的那部分卡在修复期间的产能。 */
export const RESTART_HOURS = 1 / 6;
export const eqHours = (f: FacilitySpec) => (f.noRestart ? 0 : RESTART_HOURS) + f.repairHours * (f.blastCards / CARDS);

/** 只看设施侧（假设计算侧不出故障）：每种设备一年有几次冗余接不住、折合整个任务停多少小时。
 *  on = 启用哪些措施（默认按 enabled）；pessimistic = 新形态设备打折：故障次数翻倍、接不住的比例变成 3 倍。 */
export function facilityLoss(gen: GenId = 'gen1', opts: { mtbf?: { id:string; years:number }; on?: Set<string>; pessimistic?: boolean; absorbCap?: number } = {}) {
  const ms = facilityMeasures(gen).filter((m) => (opts.on ? opts.on.has(m.id) : m.enabled));
  const rows = facilityOf(gen).map((f) => {
    const years = opts.mtbf?.id === f.id ? opts.mtbf.years : f.mtbfYears;
    if (!(years > 0)) throw new RangeError("故障间隔必须为正数");
    let rate = f.units / years, miss = 1 - f.absorbed;
    for (const m of ms) if (m.ids.includes(f.id)) { if (m.absorbTo != null) miss = Math.min(miss, 1 - m.absorbTo); if (m.cut != null) rate *= 1 - m.cut; }
    if (opts.pessimistic && f.novel) { rate *= 2; miss = Math.min(1, miss * 3); }
    if (opts.absorbCap != null) miss = Math.max(miss, 1 - opts.absorbCap);
    const perYear = rate * miss, hoursPerYear = perYear * eqHours(f);
    return { id: f.id, group: f.group, name: f.name, perYear, hoursPerYear, blastCards: f.blastCards, blast: f.blast, repairHours: f.repairHours, novel: !!f.novel, share: 0 };
  });
  const hoursPerYear = rows.reduce((a, r) => a + r.hoursPerYear, 0);
  for (const r of rows) r.share = hoursPerYear ? r.hoursPerYear / hoursPerYear : 0;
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
      evidence: `${f.novel ? '（新形态设备，没有长期运行数据）' : ''}${provenanceOf(f)}。接不住时影响${f.blast}，${f.repairHours} 小时恢复；一次折合整个任务停 ${(eqHours(f) * 60).toFixed(1)} 分钟（任务级恢复 10 分钟 + 受影响部分的产能）。公开数据不是数据中心专有的，也不是芜湖现场的数，出处见“整体 → 来源清单”` };
    model.modes.push(mode);
  }

  const made = model.measures[0];
  const M = (id: string, name: string, category: Measure['category'], modeIds: string[], effects: Measure['effects'], enabled: boolean, rationale: string): Measure =>
    ({ ...structuredClone(made), id, name, category, modeIds, effects, applicability: 1, enabled, hold: false, evidence: 'planned', rationale: rationale + '。取值是本项目的假设', source: 'AIDC 数字孪生（假设）' });
  for (const m of facilityMeasures(gen)) model.measures.push(M(m.id, m.name, m.category, m.ids.map((id) => `${id}-fault`),
    m.absorbTo != null ? [{ param: 'quiet.success', op: 'set', value: m.absorbTo, cap: Math.min(0.9999, m.absorbTo + 0.0005) }] : [{ param: 'fit', op: 'reduce', value: m.cut!, cap: Math.min(0.9, m.cut! + 0.2) }], m.enabled, m.rationale));
  model.name = `整座 AIDC（${gen === 'gen2' ? '下一代' : '当前一代'}）· ${(model.scenario.cards / 10000).toFixed(1)} 万卡 · ${C.groups} 组团 ${SNS} 个超节点（${PODS} 个${K.zoneWord}）`;
  model.source = `计算侧：ReMAP 组网口径（${preset}）。设施侧：按本项目园区模型分层补上，失效率、修复时间、按需动作的失败概率取设施可靠性数据表（公开文献 / 换算 / 假设，见“整体 → 来源清单”），表里没有的是假设。${model.source}`;
  return parseCoreModel(model);
}

/** 模型里每个组属于哪一层（设施四层，其余算计算侧）。 */
export const layerOfGroup = (groupId: string) => FACILITY_GROUPS.find((g) => g.id === groupId)?.layer ?? 5;

/** 下一代的风险点。modeled = 可用度模型里对应的设施项（空 = 没有量化，只是定性判断）。 */
export interface Risk { id: string; area: '供电' | '备电' | '制冷' | '机柜' | '运维'; title: string; change: string; why: string; modeled: string[]; gap: string; mitigation: string; level: '高' | '中' | '低' }
export const GEN2_RISKS: Risk[] = [
  { id: 'dc-fault', area: '供电', level: '高', title: '800V 直流的故障隔离', change: '0.4kV 交流母线 → 800V 直流母线', why: '直流没有过零点，灭弧难、电弧不自熄；保护拒动会把一路母线拖垮，误动会掉整路。选择性保护的工程经验比交流少', modeled: ['pod-dcbus'], gap: 'A、B 两路同时受一次直流故障影响的情况没有建模', mitigation: '固态断路器做支路选择性切除（事件仿真里已有）；电弧检测；母线分段；A、B 两路物理隔离' },
  { id: 'sst', area: '供电', level: '高', title: '固态变压器的成熟度', change: '干式变压器 → 固态变压器', why: '电力电子器件多，过载和短路耐受能力不如工频变压器；公开资料里没有长期运行数据，量产还早', modeled: ['pod-sst'], gap: `失效率是假设（${yrs(1 / rateOf('sst'))} 年一遇；干式变压器的公开数据是 ${yrs(1 / rateOf('tx'))} 年一遇，而且是 0 次故障的上限估计）；软件和控制故障没有单独建模`, mitigation: '2N 保留；首批按 N+1 模块冗余；过渡期可以在侧柜里整流，不依赖固态变压器' },
  { id: 'relay', area: '备电', level: '高', title: '备电多一级接力，撑的时间更短', change: '屋面电池间的电池（约 10 分钟，假设）→ CBU（约 15 秒）→ BBU（约 3 分钟）→ 储能 / 柴发', why: '交接点从 1 个变成 3 个，每一次交接都可能失败；BBU 撑的时间比现在的电池短，柴发起机失败后重试的余量更小', modeled: ['gen-set'], gap: '各级撑多久是假设值；交接失败的概率合并在“后备没有接上”一项里，没有逐级拆开', mitigation: '园区储能把窗口拉长；定期带载演练；BBU 按柴发起机两次的时间配' },
  { id: 'cbu', area: '备电', level: '中', title: 'CBU 衰减和负载尖峰', change: '集中式 UPS 吸收负载波动 → 侧柜里的超级电容', why: '训练负载是同步涨落的，同一个训练任务占的那些超节点，侧柜同时承受尖峰；超级电容的容量随温度和循环衰减，衰减后母线电压跌落可能让多台侧柜同时保护', modeled: ['sn-cbu'], gap: '同步尖峰导致多台同时保护是共因，没有建模', mitigation: '容量和内阻在线监测、分批更换；训练框架侧做功率爬坡限制' },
  { id: 'spread', area: '备电', level: '中', title: '备电下沉：点位变多，电池进了机房', change: '每个供电单元 10 台 UPS、电池在屋面电池间 → 每个超节点 2 台侧柜、电池在机房里', why: '波及范围都是一个超节点，但备电从 A、B 各 5 台并联变成各 1 台侧柜，同侧没有并联余量；电池从屋面搬到 2F 机房，热失控的后果更重', modeled: ['sn-sidecar', 'sn-bbu'], gap: '电池热失控和消防联动没有建模', mitigation: 'BBU 选磷酸铁锂或换成更安全的体系；侧柜独立探测和灭火；在线监测' },
  { id: 'heat', area: '制冷', level: '高', title: '空冷岛对气温敏感', change: '冷却塔 + 水力模块（板换，图纸上没有冷机）→ 干冷器为主，带绝热喷淋（假设），另加补冷冷机', why: '干冷器的能力随室外温度升高而下降；极端高温是全园区同时发生的，N+1 解决不了。喷淋和补冷冷机平时不开，需要的时候可能投不上', modeled: ['cool-heat', 'cool-trim'], gap: '高温天一年几次、持续多久取决于厂址气象，这里取的是假设（一年两次、每次 6 小时）；没有接气象数据', mitigation: '补冷冷机按气象预报提前开；喷淋定期试投；供水温度留余量；按预报降载' },
  { id: 'tmu', area: '制冷', level: '中', title: 'TMU 的冗余是厂商口径', change: '当前的 TMU（每个超节点 4 台，假设接住 90%）→ 下一代 TMU（每个超节点 1 台、2 台循环泵，假设接住 95%）', why: '下一代冷却侧数字好看，主要来自这一项的两个假设：每个超节点的 TMU 从 4 台变成 1 台（内部冗余），接住比例从 90% 提到 95%。双路供电、器件冗余、不停机补液都是厂商自述；统一调度冷板、泵阀和冷源以后，一个控制逻辑错误会影响多台', modeled: ['cool-tmu'], gap: '控制软件的共因没有建模', mitigation: '到货后做单点故障注入验证；控制器保留就地手动模式' },
  { id: 'rack', area: '机柜', level: '高', title: '机柜功率升到 600 kW：一台柜的卡数是现在的 4 倍', change: '140 kW、64 卡 / 柜 → 600 kW、256 卡 / 柜', why: '漏液、柜级供电故障一次波及的卡数是现在的 4 倍；热流密度高，断流后到超温的时间更短，留给切换的时间更少；全液冷以后每柜接头更多', modeled: ['cool-loop', 'rack-feed'], gap: '断流到超温的时间没有算；漏液率翻倍是假设', mitigation: '漏液检测和分支关断；快接头选型和压力测试；柜级流量和温度联锁' },
  { id: 'ops', area: '运维', level: '中', title: '运维经验和两代并存', change: '成熟的交流 + 冷机体系 → 新体系；过渡期两代同时在园区里', why: '800V 直流带电作业的规程和人员技能要重建；两套备件、两套规程；两代的楼之间不能互为备份', modeled: [], gap: '人为失误和检修期间降冗余运行，两代都没有建模', mitigation: '按楼切换而不是混在一栋楼里；先在一栋楼试运行一个完整的夏季' },
];
