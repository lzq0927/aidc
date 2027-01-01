// 园区的总体分层：园区 → 组团 → 机房楼 → 冷源分区（象限 / POD）→ 超节点 → 机柜 → 节点 → NPU。
// 分区有两种布局（src/sim/layout.js 的 LAYOUT）：wuhu = 华为公开图纸的象限；pod = 本项目原来的 POD。公共部分和跟布局走的部分分开写，campusOf(layout) 合起来。
// 3D 的园区布局、2D 的总体架构图、顶栏的规模文字都从这里取数，保证三处说的是同一个规模。
//
// 参照的是华为 2026-09 在芜湖发布的"3D 数据中心"的公开报道：供冷 / IT / 供电 / 备电四层垂直堆叠，锂电和冷却塔在屋面，
// 楼内机电按 POD 预制、弹性建设；园区配 220kV 变电站（早期报道的口径是每站 8 台 100MVA 主变）。
// 和官方口径不一样的地方：官方单栋 168MW、承载十万卡；这里一栋楼约 4.9 万卡（POD 布局）或 5.3 万卡（图纸布局，52 个供电单元各带一个 1024 卡的超节点）。
// 楼的长宽、组团的划分、柴发和降压站的配置官方没有公开，都是本项目的假设。

import { LAYOUT } from '../sim/layout.js';

export type Layout = 'wuhu' | 'pod';

/**
 * 华为公开图纸上一栋楼的数量（数出来的，没有全部复核；读图记录见 docs/design/14）：
 * 供电单元、IT 中压母线对（每对配一组柴发）、市电回路、冷却塔、液冷水力模块、象限、每象限冷却水立管对、每侧 UPS 台数、每个供电单元对应的 TMU 台数。
 * 这是唯一的来源：可靠性模型（src/remap/aidc-scenario.ts）和图纸布局的园区模型都从这里引。
 */
export const DRAWING = { unitsPerBuilding: 52, mvPairs: 12, feeders: 18, towers: 52, hydroModules: 12, quadrants: 4, riserPairsPerQuadrant: 8, upsPerSide: 5, tmuPerUnit: 4 } as const;

/** 两种布局共用的部分：总图、机柜、220kV 站、降压站、柴发楼。 */
const COMMON = {
  /** 用户 2026-12-30 给定的总图：12 个 DC（机房楼）排 3 排、每排 4 栋，楼是方形的，楼顶有锂电；
   *  上面（北端）4 栋柴发楼、下面（南端）4 栋柴发楼，长方形。一共 20 栋楼。
   *  组团是本项目的划分：一座 110kV 降压站带东边相邻的两栋 DC，每排 2 个组团，3 排共 6 个。整栋是实心的方形，约 134 × 132 米（用户确认要实心方形）。 */
  groups: 6, cols: 2, rows: 3,
  /** 组团原点之间的距离，米。组团场坪 420 × 216 米，场坪中心在原点东边 40 米（西端是降压站）。 */
  pitchX: 430, pitchZ: 230, padW: 420, padD: 216, padCx: 40,
  /** 一个组团里两栋 DC 的中心（相对组团原点的 x）；DC 南北两翼的中心离楼中心 54 米。 */
  dcX: [0, 160] as readonly number[], dcSize: 134,
  /** 柴发楼：南北两端各 4 栋，对着 4 列 DC；每栋 5 组并机组（中间一排 DC 的柴发分在南北两端）。尺寸 宽 × 深，米。 */
  genBuildings: 8, genSetsPerBuilding: 5, genBldW: 70, genBldD: 64, genBldSouthZ: 141, genBldNorthZ: -141,
  buildingsPerGroup: 2, cabsPerSn: 16, icabsPerSn: 4, nodesPerCab: 8, npusPerNode: 8,
  /** 计算柜峰值功率和互联柜功率，kW（和事件仿真里的取值一致）。 */
  cabPeakKw: 140, icabKw: 20,
  /** 每个冷源分区的存储柜 + 管理柜。 */
  auxCabsPerPod: 6,
  /** 设计 PUE（事件仿真稳态算出来约 1.18 ~ 1.19）。 */
  pue: 1.19,
  /** 园区 220kV 变电站：座数、每座主变台数、单台容量 MVA。 */
  hv: { stations: 3, txPerStation: 8, txMva: 100 },   // 三座里每站坏一台主变仍带得动（两种布局都是）
  /** 每个组团的 110 / 10kV 降压站：主变台数（2 用 1 备）。 */
  stepDown: { tx: 3 },
  /** 每个组团的柴发：并机组数（5 用 1 备）、每组台数。这是园区总图的口径（本项目的假设）；
   *  事件仿真里是 4 组、每组 9 台 8 用 1 备（图纸：7 ~ 9 用 1 备），每组带固定的分区，见 simGens。 */
  gens: { sets: 6, perSet: 12 },
  /** 事件仿真里的柴发：组数、每组台数（8 用 1 备）。 */
  simGens: { sets: 4, perSet: 9 },
  simulatedGroups: 1,
};

/**
 * 跟布局走的部分。字段名里的“pod”= 冷源分区：wuhu 下是象限，pod 下是 POD（和 src/sim 里的叫法一致）。
 *  - wuhu：华为公开图纸的分区。一栋楼 4 个象限，每个象限 13 个供电单元（按“一个供电单元带一个超节点”处理，这个对应关系是本项目的假设），
 *          13 台冷却塔、3 个液冷水力模块撬块，象限内共用、象限之间不连。图纸里没有 POD 这个词，也没有超节点。
 *  - pod ：本项目原来的划分。一栋楼 12 个 POD（南、中、北三排各 4 个），每个 POD 4 个超节点、自带 4 台冷却塔和一个水力模块。
 *          用户 2026-12-30 要求整体 50 万卡以上：每栋 8 个 POD 只有约 39 万卡，所以加到 12 个。
 */
const BY_LAYOUT = {
  wuhu: {
    layout: 'wuhu' as Layout, zoneWord: '象限', layoutName: '芜湖图纸',
    podsPerBuilding: DRAWING.quadrants as number, rowsPerBuilding: 2, snPerPod: DRAWING.unitsPerBuilding / DRAWING.quadrants,
    /** 分区内的中压组各带几个超节点（图纸：12 对中压母线，每对带 4 ~ 5 个供电单元；哪几个单元接哪一对是按序号排的，假设）。 */
    mvGroups: [4, 4, 5] as readonly number[],
    /** towers = 冷却塔（图纸每象限 13 台）；pumpSets = 水力模块泵组（图纸每象限 3 个撬块）；chillerKw = 单台冷却塔散热量、pumpSetKw = 一组泵 + 板换能带的热量（都是假设，和事件仿真一致）；
     *  upsKw = 一个超节点单侧 UPS 的容量（5 台 600kVA）；cdus = 分区里的 TMU 组数（每个超节点一组），tmuPerSn = 每组几台；fanWalls = 仿真里每个分区的风墙台数（图纸一个风墙间数出 13 台，这里 4 台 3 用 1 备是示意）。chillers 是下一代补冷冷机的台数。 */
    pod: { chillers: 4, towers: DRAWING.towers / DRAWING.quadrants, pumpSets: DRAWING.hydroModules / DRAWING.quadrants, chillerKw: 2600, pumpSetKw: 16250, upsKw: 3000, upsPerSide: DRAWING.upsPerSide as number, cdus: 13, tmuPerSn: DRAWING.tmuPerUnit as number, fanWalls: 4 },
    /** 逐柜仿真的范围：1 号楼整栋（4 个象限、52 个超节点）。其余的楼在 3D 里只有外观。 */
    simulatedPods: 4, simulatedBuildings: 1,
    /** 热备超节点：每个象限的 12、13 号。 */
    standbyPerPod: 2,
  },
  pod: {
    layout: 'pod' as Layout, zoneWord: 'POD', layoutName: 'POD',
    podsPerBuilding: 12, rowsPerBuilding: 3, snPerPod: 4,
    mvGroups: [4] as readonly number[],
    /** 按华为公开图纸的设备，摊到每个 POD：4 台冷却塔 3 用 1 备、水力模块 3 组泵 2 用 1 备（摊法和几用几备是假设）。其余字段的含义同上。 */
    pod: { chillers: 4, towers: 4, pumpSets: 3, chillerKw: 3300, pumpSetKw: 5000, upsKw: 3000, upsPerSide: DRAWING.upsPerSide as number, cdus: 4, tmuPerSn: DRAWING.tmuPerUnit as number, fanWalls: 4 },
    /** 逐柜仿真的范围：1 号楼整栋（12 个 POD）+ 2 号楼南排（4 个 POD），共 16 个 POD。其余组团在 3D 里是同构的外观，不参与事件仿真。 */
    simulatedPods: 16, simulatedBuildings: 2,
    /** 热备超节点：偶数 POD 的 4 号（平均每个 POD 半个）。 */
    standbyPerPod: 0.5,
  },
};

export type Campus = typeof COMMON & (typeof BY_LAYOUT)[Layout];
/** 指定布局的园区模型。 */
export const campusOf = (layout: Layout): Campus => ({ ...COMMON, ...BY_LAYOUT[layout] });
/** 当前布局（页面加载时定，见 src/sim/layout.js）的园区模型。 */
export const CAMPUS: Campus = campusOf(LAYOUT as Layout);
export const LAYOUTS: readonly Layout[] = ['wuhu', 'pod'];

/** 第 g 个组团（从 0 起）原点的位置，米。0 号在原点（最南一排的西边），往东、往北排开。 */
export const groupOrigin = (g: number) => ({ x: (g % CAMPUS.cols) * CAMPUS.pitchX, z: -Math.floor(g / CAMPUS.cols) * CAMPUS.pitchZ });
/** 12 栋 DC 的中心位置和编号（1 ~ 12，从南排西端起）。 */
export const DC_SITES = Array.from({ length: CAMPUS.groups }, (_, g) => CAMPUS.dcX.map((dx, k) => ({ id: g * 2 + k + 1, group: g, x: groupOrigin(g).x + dx, z: groupOrigin(g).z }))).flat();
/** 8 栋柴发楼的中心位置：南端 4 栋（G1 ~ G4），北端 4 栋（G5 ~ G8），各对着一列 DC。 */
export const GEN_SITES = [0, 1].flatMap((end) => Array.from({ length: CAMPUS.cols }, (_, c) => CAMPUS.dcX.map((dx, k) => ({
  id: end * 4 + c * 2 + k + 1, south: end === 0, x: c * CAMPUS.pitchX + dx,
  z: end === 0 ? CAMPUS.genBldSouthZ : -(CAMPUS.rows - 1) * CAMPUS.pitchZ + CAMPUS.genBldNorthZ }))).flat());
/** 三座 220kV 变电站的位置：园区东西两端各一座，北侧中间一座。 */
export const HV_SITES = [{ id: 'A', x: -600, z: 0 }, { id: 'B', x: 1000, z: -CAMPUS.pitchZ }, { id: 'C', x: 250, z: -(CAMPUS.rows - 1) * CAMPUS.pitchZ - 330 }] as const;

export interface Level { id: string; name: string; /** 上一级里有几个 */ per: number; count: number; cards: number; /** 峰值 IT 功率 MW */ itMw: number; what: string }

/** 各层级的数量、卡数、峰值 IT 功率。 */
export function levels(c: Campus = CAMPUS): Level[] {
  const Z = c.zoneWord, wuhu = c.layout === 'wuhu';
  const cardsCab = c.nodesPerCab * c.npusPerNode, cardsSn = c.cabsPerSn * cardsCab, cardsPod = c.snPerPod * cardsSn;
  const snMw = (c.cabsPerSn * c.cabPeakKw + c.icabsPerSn * c.icabKw) / 1000, podMw = c.snPerPod * snMw;
  const pods = c.groups * c.buildingsPerGroup * c.podsPerBuilding, blds = c.groups * c.buildingsPerGroup;
  return [
    { id: 'campus', name: '园区', per: 1, count: 1, cards: pods * cardsPod, itMw: pods * podMw, what: `${blds} 栋机房楼（3 排 × 4 栋）+ ${c.genBuildings} 栋柴发楼 + ${c.hv.stations} 座 220kV 变电站 + 运维中心` },
    { id: 'group', name: '组团', per: c.groups, count: c.groups, cards: c.buildingsPerGroup * c.podsPerBuilding * cardsPod, itMw: c.buildingsPerGroup * c.podsPerBuilding * podMw, what: `一座 110kV 降压站 + 中压配电，带 ${c.buildingsPerGroup} 栋机房楼；${c.gens.sets} 组柴发在园区南北两端的柴发楼里` },
    { id: 'building', name: '机房楼', per: c.buildingsPerGroup, count: blds, cards: c.podsPerBuilding * cardsPod, itMw: c.podsPerBuilding * podMw, what: `实心方形楼，${wuhu ? `${c.podsPerBuilding} 个象限（每个象限一个主机房）` : `${c.podsPerBuilding} 个 POD 分南、中、北三排`}；四层：1F 水力模块和 TMU 平台 / 2F IT / 3F 供电 / 屋面电池间和冷却塔` },
    { id: 'pod', name: Z, per: c.podsPerBuilding, count: pods, cards: cardsPod, itMw: podMw, what: `${wuhu ? '冷源分区' : '独立的供电和冷源单元'}：${c.snPerPod} 个超节点，每个超节点一个 A / B 供电单元；${c.pod.towers} 台冷却塔和 ${c.pod.pumpSets} 组水力模块泵${wuhu ? '在象限内共用，象限之间不连' : ''}` },
    { id: 'sn', name: '超节点', per: c.snPerPod, count: pods * c.snPerPod, cards: cardsSn, itMw: snMw, what: `${c.cabsPerSn} 计算柜 + ${c.icabsPerSn} 互联柜，一组 TMU（CDU）${c.pod.tmuPerSn} 台` },
    { id: 'cab', name: '计算柜', per: c.cabsPerSn, count: pods * c.snPerPod * c.cabsPerSn, cards: cardsCab, itMw: c.cabPeakKw / 1000, what: `${c.nodesPerCab} 个节点 × ${c.npusPerNode} 张 NPU，冷板液冷，A / B 双路` },
  ];
}

/** 水力模块一组泵 + 板换能带的热量，kW（当前布局）。假设值（图纸上没有），和事件仿真里的 HM_CAP 一致：2 组带得动一个分区。 */
export const PUMP_SET_KW = CAMPUS.pod.pumpSetKw;

/** 园区级的供电和制冷容量核算（峰值口径）。分区（象限 / POD）以下按当前一代（华为公开图纸的结构）。字段名里的 pod = 冷源分区。 */
export function capacity(c: Campus = CAMPUS) {
  const L = levels(c), it = L[0].itMw, total = it * c.pue, groupTotal = L[1].itMw * c.pue, podIt = L[3].itMw;
  const snPeakKw = L[4].itMw * 1000, podTowerKw = (c.pod.towers - 1) * c.pod.chillerKw, podPumpKw = (c.pod.pumpSets - 1) * c.pod.pumpSetKw;
  const hvMva = c.hv.stations * c.hv.txPerStation * c.hv.txMva, hvN1 = c.hv.stations * (c.hv.txPerStation - 1) * c.hv.txMva;
  return {
    itMw: it, totalMw: total, hvMva, hvN1Mva: hvN1,
    /** 220kV 主变在每站坏一台以后还够不够（按功率因数 0.95）。 */
    hvOk: hvN1 * 0.95 >= total,
    groupTotalMw: groupTotal,
    /** 降压站主变和柴发单机要多大才带得动一个组团（倒推值，不是选型）。 */
    stepDownMvaEach: groupTotal / 0.95 / (c.stepDown.tx - 1),
    genMwEach: groupTotal / ((c.gens.sets - 1) * c.gens.perSet),
    podIt, snPeakKw,
    /** 分区的散热能力：冷却塔留 1 台备用、水力模块泵组 2 用 1 备，两者取小（几用几备和泵组容量是假设；没有冷机）。 */
    podTowerKw, podPumpKw, podCoolKw: Math.min(podTowerKw, podPumpKw),
    /** 一个超节点峰值时，它的供电单元只剩一侧 UPS 带不带得动（带不动就要功率封顶）。 */
    upsSingleOk: c.pod.upsKw >= snPeakKw,
  };
}
