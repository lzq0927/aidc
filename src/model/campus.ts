// 园区的总体分层：园区 → 组团 → 机房楼 → POD → 超节点 → 机柜 → 节点 → NPU。
// 3D 的园区布局、2D 的总体架构图、顶栏的规模文字都从这里取数，保证三处说的是同一个规模。
//
// 参照的是华为 2026-09 在芜湖发布的"3D 数据中心"的公开报道：供冷 / IT / 供电 / 备电四层垂直堆叠，锂电和冷却塔在屋面，
// 楼内机电按 POD 预制、弹性建设；园区配 220kV 变电站（早期报道的口径是每站 8 台 100MVA 主变）。
// 和官方口径不一样的地方：官方单栋 168MW、承载十万卡；这里一栋楼是 8 个 POD、约 3.3 万卡，同样的规模拆成了更多栋楼。
// 楼的长宽、组团的划分、柴发和降压站的配置官方没有公开，都是本项目的假设。

export const CAMPUS = {
  /** 用户 2026-12-30 给定的总图：12 个 DC（机房楼）排 3 排、每排 4 栋，楼是方形的，楼顶有锂电；
   *  上面（北端）4 栋柴发楼、下面（南端）4 栋柴发楼，长方形。一共 20 栋楼。
   *  组团是本项目的划分：一座 110kV 降压站带东边相邻的两栋 DC，每排 2 个组团，3 排共 6 个。
   *  每栋 DC 12 个 POD，分南、中、北三排各 4 个，整栋是实心的方形，约 134 × 132 米（用户确认要实心方形）。
   *  用户 2026-12-30 要求整体 50 万卡以上：每栋 8 个 POD 只有约 39 万卡，所以加到 12 个，全园区约 59 万卡。每栋 12 个是本项目的取法。 */
  groups: 6, cols: 2, rows: 3,
  /** 组团原点之间的距离，米。组团场坪 420 × 216 米，场坪中心在原点东边 40 米（西端是降压站）。 */
  pitchX: 430, pitchZ: 230, padW: 420, padD: 216, padCx: 40,
  /** 一个组团里两栋 DC 的中心（相对组团原点的 x）；DC 南北两翼的中心离楼中心 54 米。 */
  dcX: [0, 160], dcSize: 134,
  /** 柴发楼：南北两端各 4 栋，对着 4 列 DC；每栋 5 组并机组（中间一排 DC 的柴发分在南北两端）。尺寸 宽 × 深，米。 */
  genBuildings: 8, genSetsPerBuilding: 5, genBldW: 70, genBldD: 64, genBldSouthZ: 141, genBldNorthZ: -141,
  buildingsPerGroup: 2, podsPerBuilding: 12, rowsPerBuilding: 3, snPerPod: 4, cabsPerSn: 16, icabsPerSn: 4, nodesPerCab: 8, npusPerNode: 8,
  /** 计算柜峰值功率和互联柜功率，kW（和事件仿真里的取值一致）。 */
  cabPeakKw: 140, icabKw: 20,
  /** 每个 POD 的存储柜 + 管理柜。 */
  auxCabsPerPod: 6,
  /** 设计 PUE（事件仿真稳态算出来约 1.18 ~ 1.19）。 */
  pue: 1.19,
  /** 园区 220kV 变电站：座数、每座主变台数、单台容量 MVA。 */
  hv: { stations: 3, txPerStation: 8, txMva: 100 },   // 峰值约 1.06GW；三座里整站退出一座、另两座各坏一台主变仍带得动
  /** 每个组团的 110 / 10kV 降压站：主变台数（2 用 1 备）。 */
  stepDown: { tx: 3 },
  /** 每个组团的柴发：并机组数（5 用 1 备）、每组台数。6 个组团要 36 组；8 栋柴发楼每栋 5 组共 40 组，多出的 4 组是备用。
   *  事件仿真只覆盖 16 个 POD，对应其中 4 组（3 用 1 备）。 */
  gens: { sets: 6, perSet: 12 },
  /** towers = 冷却塔；pumpSets = 水力模块里的泵组（没有冷机）；upsKw = 一个超节点单侧 UPS 的容量（5 台 600kVA）。按华为公开图纸，见 docs/design/14。chillers 是下一代补冷冷机的台数。 */
  pod: { chillers: 4, towers: 4, pumpSets: 3, chillerKw: 3300, upsKw: 3000, upsPerSide: 5, cdus: 4 },
  /** 逐柜仿真的范围：1 号楼整栋（12 个 POD）+ 2 号楼南排（4 个 POD），共 16 个 POD。其余组团在 3D 里是同构的外观，不参与事件仿真。 */
  simulatedGroups: 1, simulatedPods: 16,
} as const;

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
export function levels(c: typeof CAMPUS = CAMPUS): Level[] {
  const cardsCab = c.nodesPerCab * c.npusPerNode, cardsSn = c.cabsPerSn * cardsCab, cardsPod = c.snPerPod * cardsSn;
  const snMw = (c.cabsPerSn * c.cabPeakKw + c.icabsPerSn * c.icabKw) / 1000, podMw = c.snPerPod * snMw;
  const pods = c.groups * c.buildingsPerGroup * c.podsPerBuilding, blds = c.groups * c.buildingsPerGroup;
  return [
    { id: 'campus', name: '园区', per: 1, count: 1, cards: pods * cardsPod, itMw: pods * podMw, what: `${blds} 栋机房楼（3 排 × 4 栋）+ ${c.genBuildings} 栋柴发楼 + ${c.hv.stations} 座 220kV 变电站 + 运维中心` },
    { id: 'group', name: '组团', per: c.groups, count: c.groups, cards: c.buildingsPerGroup * c.podsPerBuilding * cardsPod, itMw: c.buildingsPerGroup * c.podsPerBuilding * podMw, what: `一座 110kV 降压站 + 中压配电，带 ${c.buildingsPerGroup} 栋机房楼；${c.gens.sets} 组柴发在园区南北两端的柴发楼里` },
    { id: 'building', name: '机房楼', per: c.buildingsPerGroup, count: blds, cards: c.podsPerBuilding * cardsPod, itMw: c.podsPerBuilding * podMw, what: `实心方形楼，${c.podsPerBuilding} 个 POD 分南、中、北三排；四层：1F 水力模块 / 2F IT / 3F 供电 / 屋面电池间和冷却塔` },
    { id: 'pod', name: 'POD', per: c.podsPerBuilding, count: pods, cards: cardsPod, itMw: podMw, what: `10MW 级独立单元：${c.snPerPod} 个超节点，每个超节点一个 A / B 供电单元；一套冷却塔和水力模块` },
    { id: 'sn', name: '超节点', per: c.snPerPod, count: pods * c.snPerPod, cards: cardsSn, itMw: snMw, what: `${c.cabsPerSn} 计算柜 + ${c.icabsPerSn} 互联柜，一台 CDU` },
    { id: 'cab', name: '计算柜', per: c.cabsPerSn, count: pods * c.snPerPod * c.cabsPerSn, cards: cardsCab, itMw: c.cabPeakKw / 1000, what: `${c.nodesPerCab} 个节点 × ${c.npusPerNode} 张 NPU，冷板液冷，A / B 双路` },
  ];
}

/** 水力模块一组泵 + 板换能带的热量，kW。假设值（图纸上没有），和事件仿真里的 HM_CAP 一致：2 组带得动一个 POD。 */
export const PUMP_SET_KW = 5000;

/** 园区级的供电和制冷容量核算（峰值口径）。POD 以下按当前一代（华为公开图纸的结构）。 */
export function capacity(c: typeof CAMPUS = CAMPUS) {
  const L = levels(c), it = L[0].itMw, total = it * c.pue, groupTotal = L[1].itMw * c.pue, podIt = L[3].itMw;
  const snPeakKw = L[4].itMw * 1000, podTowerKw = (c.pod.towers - 1) * c.pod.chillerKw, podPumpKw = (c.pod.pumpSets - 1) * PUMP_SET_KW;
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
    /** POD 的散热能力：冷却塔 3 用 1 备、水力模块泵组 2 用 1 备，两者取小（几用几备和泵组容量是假设；没有冷机）。 */
    podTowerKw, podPumpKw, podCoolKw: Math.min(podTowerKw, podPumpKw),
    /** 一个超节点峰值时，它的供电单元只剩一侧 UPS 带不带得动（带不动就要功率封顶）。 */
    upsSingleOk: c.pod.upsKw >= snPeakKw,
  };
}
