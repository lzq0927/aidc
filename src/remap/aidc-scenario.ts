// 整座 AIDC 的可用度模型：计算侧沿用 ReMAP 的组网口径（Atlas 950 参考设计，64 卡计算柜、1024 卡超节点），
// 设施侧按本项目的园区模型（model/campus.ts）分层补上：园区外电 → 楼内配电与后备 → POD 供电 → 冷却。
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
}

const K = CAMPUS;
const BUILDINGS = K.groups * K.buildingsPerGroup, PODS = BUILDINGS * K.podsPerBuilding, SNS = PODS * K.snPerPod;
const CARDS_SN = K.cabsPerSn * K.nodesPerCab * K.npusPerNode, CARDS = SNS * CARDS_SN, POD = K.snPerPod * CARDS_SN;
const C = { buildings: BUILDINGS, supernodes: SNS, cardsPerSn: CARDS_SN, computeCabs: SNS * K.cabsPerSn, icCabs: SNS * K.icabsPerSn, groups: K.groups };
/** 设施分层：从外到内。 */
export const FACILITY_GROUPS = [
  { id: 'fac-grid', name: '园区外电', layer: 1, note: '220kV 变电站、园区中压环网' },
  { id: 'fac-backup', name: '后备电源', layer: 2, note: '柴发并机组；市电全失时接管' },
  { id: 'fac-power', name: 'POD 供电', layer: 3, note: '干式变压器、UPS、锂电、母线槽到机柜电源框，A / B 两路（2N）' },
  { id: 'fac-cooling', name: '冷却', layer: 4, note: '冷却塔、冷机、水泵（N+1）、蓄冷罐，CDU 和二次侧到冷板' },
] as const;

export const FACILITY: FacilitySpec[] = [
  { id: 'hv-station', group: 'fac-grid', name: '220kV 变电站', units: 3, unitNote: '3 座', fault: '整站失电', mtbfYears: 20, absorbed: 0.98, switchSeconds: 10,
    blastCards: CARDS / 3, blast: '约三分之一园区', repairHours: 4, redundancy: '3 座站 N-1 仍够用；切换期间由 UPS 和锂电顶住' },
  { id: 'mv-ring', group: 'fac-grid', name: '园区中压环网', units: C.buildings * 2, unitNote: '每栋楼 A / B 两路进线', fault: '中压进线或开关柜故障', mtbfYears: 50, absorbed: 0.99, switchSeconds: 5,
    blastCards: CARDS / C.buildings, blast: '一栋楼', repairHours: 6, redundancy: '每栋楼两路进线，一路失电另一路带全部负载' },
  { id: 'gen-set', group: 'fac-backup', name: '柴发并机组', units: 1, unitNote: '全园区按一套计', fault: '市电全失且后备没有接上', mtbfYears: 50, absorbed: 0.97, switchSeconds: 60,
    blastCards: CARDS, blast: '全园区', repairHours: 4, redundancy: '锂电撑到柴发并机带载；柴发 N+1' },
  { id: 'pod-tx', group: 'fac-power', name: '干式变压器', units: PODS * 2, unitNote: '每 POD 2 台（A / B）', fault: '变压器故障退出', mtbfYears: 100, absorbed: 0.995, switchSeconds: 0,
    blastCards: POD, blast: '一个 POD', repairHours: 8, redundancy: '2N：另一路带全部负载' },
  { id: 'pod-ups', group: 'fac-power', name: 'UPS', units: PODS * 2, unitNote: '每 POD 2 套（A / B）', fault: 'UPS 整机故障', mtbfYears: 25, absorbed: 0.99, switchSeconds: 0,
    blastCards: POD, blast: '一个 POD', repairHours: 4, redundancy: '2N：另一路带全部负载；本机可转静态旁路' },
  { id: 'pod-bat', group: 'fac-power', name: '锂电', units: PODS * 2, unitNote: '每 POD 2 组（A / B）', fault: '电池组故障退出', mtbfYears: 30, absorbed: 0.999, switchSeconds: 0,
    blastCards: POD, blast: '一个 POD', repairHours: 4, redundancy: '只在市电失压时才用到；另一路的电池仍在' },
  { id: 'rack-feed', group: 'fac-power', name: '母线槽与机柜电源框', units: (C.computeCabs + C.icCabs), unitNote: '每台机柜一套（A / B 两个电源框）', fault: '插接箱或电源框故障', mtbfYears: 200, absorbed: 0.98, switchSeconds: 0,
    blastCards: 64, blast: '一台计算柜', repairHours: 2, redundancy: '柜内 A / B 两个电源框，各能带整柜' },
  { id: 'cool-tower', group: 'fac-cooling', name: '冷却塔', units: PODS * 4, unitNote: '每 POD 4 台（3 用 1 备）', fault: '风机或布水故障', mtbfYears: 15, absorbed: 0.995, switchSeconds: 120,
    blastCards: POD, blast: '一个 POD', repairHours: 4, redundancy: 'N+1：备用塔投入' },
  { id: 'cool-chiller', group: 'fac-cooling', name: '冷水机组', units: PODS * 4, unitNote: '每 POD 4 台（3 用 1 备）', fault: '冷机故障停机', mtbfYears: 8, absorbed: 0.99, switchSeconds: 300,
    blastCards: POD, blast: '一个 POD', repairHours: 6, redundancy: 'N+1：备用冷机启动，启动期间由蓄冷罐供冷' },
  { id: 'cool-pump', group: 'fac-cooling', name: '一次侧水泵', units: PODS * 8, unitNote: '每 POD 冷冻泵、冷却泵各 4 台', fault: '水泵故障', mtbfYears: 10, absorbed: 0.995, switchSeconds: 30,
    blastCards: POD, blast: '一个 POD', repairHours: 4, redundancy: 'N+1：备用泵投入' },
  { id: 'cool-cdu', group: 'fac-cooling', name: 'CDU', units: C.supernodes, unitNote: '每个超节点 1 台（双泵）', fault: 'CDU 故障', mtbfYears: 20, absorbed: 0.7, switchSeconds: 10,
    blastCards: C.cardsPerSn, blast: '一个超节点', repairHours: 2, redundancy: '双泵一用一备，接得住泵故障；换热器、控制器故障接不住' },
  { id: 'cool-loop', group: 'fac-cooling', name: '二次侧管路与快接头', units: C.computeCabs, unitNote: '每台计算柜一套', fault: '漏液', mtbfYears: 300, absorbed: 0, switchSeconds: 0,
    blastCards: 64, blast: '一台计算柜', repairHours: 4, redundancy: '没有冗余：检出后关断这台柜' },
];

/** 一次接不住的设施故障折合成“整个任务停多久”：任务级恢复一次（10 分钟），加上受影响的那部分卡在修复期间的产能。 */
export const RESTART_HOURS = 1 / 6;
export const eqHours = (f: FacilitySpec) => RESTART_HOURS + f.repairHours * (f.blastCards / CARDS);

export function aidcScenario(): CoreModel {
  const model = structuredClone(topologyScenario('atlas950', 50)) as CoreModel;
  // 规模对齐本项目的园区：512 个超节点、524,288 张卡
  model.topology!.supernodes = C.supernodes;
  syncTopology(model);

  // 去掉原模型里笼统的“供电散热”“机房供配电”，换成分层的设施
  const drop = new Set(['power', 'site-power']);
  const template = model.modes.find((m) => m.moduleId === 'site-power') ?? model.modes.find((m) => m.kind === 'hard')!;
  const dropModes = new Set(model.modes.filter((m) => drop.has(m.moduleId)).map((m) => m.id));
  model.modules = model.modules.filter((m) => !drop.has(m.id));
  model.modes = model.modes.filter((m) => !dropModes.has(m.id));
  model.measures = model.measures.map((m) => ({ ...m, modeIds: m.modeIds.filter((id) => !dropModes.has(id)) })).filter((m) => m.modeIds.length > 0);
  model.groups = [...FACILITY_GROUPS.map((g) => ({ id: g.id, name: g.name })), ...model.groups.filter((g) => model.modules.some((m) => m.groupId === g.id))];

  const mgmt = model.groups.find((g) => g.name.includes('管理')); if (mgmt) mgmt.name = '管理面';   // 供电、冷却已经拆到设施各层
  for (const f of FACILITY) {
    model.modules.push({ id: f.id, groupId: f.group, name: f.name, unitsPerCard: f.units, scaling: 'fixed', fixedTarget: null, importance: 1, complexity: null, anchor: '',
      note: `${f.unitNote}，共 ${f.units} 台套。冗余：${f.redundancy}。接不住时影响${f.blast}` });
    const mode: FaultMode = { ...structuredClone(template), id: `${f.id}-fault`, moduleId: f.id, name: f.fault, kind: 'hard', fit: fitOf(f.mtbfYears), coverage: 1, detectHours: 0, lateDetectHours: 0, reworkHours: 0, impact: 1,
      ladder: makeLadder({ manual: { success: 1, hours: eqHours(f) } }),
      quiet: { success: f.absorbed, hours: f.switchSeconds / 3600, impact: 0 },
      evidence: `假设：单台 ${f.mtbfYears} 年一遇；冗余接住 ${(f.absorbed * 100).toFixed(1)}%（${f.redundancy}）；接不住时影响${f.blast}，${f.repairHours} 小时恢复。一次折合整个任务停 ${(eqHours(f) * 60).toFixed(1)} 分钟（任务级恢复 10 分钟 + 受影响部分的产能）。以上都没有实测或厂商数据` };
    model.modes.push(mode);
  }

  const made = model.measures[0];
  const M = (id: string, name: string, category: Measure['category'], modeIds: string[], effects: Measure['effects'], enabled: boolean, rationale: string): Measure =>
    ({ ...structuredClone(made), id, name, category, modeIds, effects, applicability: 1, enabled, hold: false, evidence: 'planned', rationale: rationale + '。取值是本项目的假设', source: 'AIDC 数字孪生（假设）' });
  model.measures.push(
    M('fac-thermal-store', '蓄冷罐连续供冷 + 冷机快速重启', 'contain', ['cool-chiller-fault', 'cool-tower-fault', 'cool-pump-fault'],
      [{ param: 'quiet.success', op: 'set', value: 0.999, cap: 0.9995 }], true, '冷源设备故障到备用设备带上负载之间，由蓄冷罐放冷顶住，供水温度不越限，任务不降频不中断'),
    M('fac-backup-drill', '锂电直挂 + 柴发并机定期带载演练', 'contain', ['gen-set-fault', 'hv-station-fault'],
      [{ param: 'quiet.success', op: 'set', value: 0.995, cap: 0.999 }], true, '定期带载演练把“市电失压时后备接不上”的概率压下去'),
    M('fac-leak-guard', '漏液检测与分支关断', 'prevent', ['cool-loop-fault'],
      [{ param: 'fit', op: 'reduce', value: 0.5, cap: 0.7 }], true, '快接头和软管的渗漏在滴漏阶段检出并关断支路，一半的漏液不发展成停柜'),
    M('fac-predictive', '电力与暖通设备预测性维护', 'prevent', ['pod-tx-fault', 'pod-ups-fault', 'cool-chiller-fault', 'cool-pump-fault', 'cool-tower-fault', 'cool-cdu-fault'],
      [{ param: 'fit', op: 'reduce', value: 0.3, cap: 0.5 }], false, '振动、温升、局放、油液等在线监测，劣化的设备在计划窗口里换掉，三成故障不在运行中发生'),
  );
  model.name = `整座 AIDC · ${(CARDS / 10000).toFixed(1)} 万卡 · ${C.groups} 组团 ${PODS} POD`;
  model.source = `计算侧：ReMAP 组网口径（Atlas 950 参考设计）原样沿用。设施侧：按本项目园区模型分层补上，失效率、冗余接住的比例、修复时间都是假设。${model.source}`;
  return parseCoreModel(model);
}

/** 模型里每个组属于哪一层（设施四层，其余算计算侧）。 */
export const layerOfGroup = (groupId: string) => FACILITY_GROUPS.find((g) => g.id === groupId)?.layer ?? 5;
