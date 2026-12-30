// 园区的总体分层：园区 → 组团 → 机房楼 → POD → 超节点 → 机柜 → 节点 → NPU。
// 3D 的园区布局、2D 的总体架构图、顶栏的规模文字都从这里取数，保证三处说的是同一个规模。
//
// 参照的是华为 2026-09 在芜湖发布的"3D 数据中心"的公开报道：供冷 / IT / 供电 / 备电四层垂直堆叠，锂电和冷却塔在屋面，
// 楼内机电按 POD 预制、弹性建设；园区配 220kV 变电站（早期报道的口径是每站 8 台 100MVA 主变）。
// 和官方口径不一样的地方：官方单栋 168MW、承载十万卡；这里一栋楼是 8 个 POD、约 3.3 万卡，同样的规模拆成了更多栋楼。
// 楼的长宽、组团的划分、柴发和降压站的配置官方没有公开，都是本项目的假设。

export const CAMPUS = {
  /** 组团：两栋机房楼背靠背，中间是能源中轴（降压站、中压配电），柴发在组团前后两边。3 列 × 2 排，共 12 栋机房楼。
   *  用户 2026-12-30 给定：园区 12 个 DC，一个 DC 就是一栋机房楼；柴发放到前后两边。
   *  每栋楼 8 个 POD 时全园区约 39 万卡，不到早先说的 50 万卡；要到 50 万以上，每栋楼得有 11 个 POD 左右。用户确认保持每栋 8 个 POD（2026-12-30）。 */
  groups: 6, cols: 3, rows: 2,
  /** 组团之间的中心距，米。一个组团的场坪是 340 × 216 米。 */
  pitchX: 400, pitchZ: 300, padW: 340, padD: 216,
  buildingsPerGroup: 2, podsPerBuilding: 8, snPerPod: 4, cabsPerSn: 16, icabsPerSn: 4, nodesPerCab: 8, npusPerNode: 8,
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
  /** 每个组团的柴发：并机组数（3 用 1 备）、每组台数。 */
  gens: { sets: 4, perSet: 12 },
  /** 每个 POD：冷机 / 冷却塔台数（3 用 1 备）、单台制冷量 kW、UPS 单路容量 kW（2N）。 */
  pod: { chillers: 4, chillerKw: 3300, upsKw: 7200, cdus: 4 },
  /** 逐柜仿真的范围：1 号组团（两栋楼、16 个 POD）。其余组团在 3D 里是同构的外观，不参与事件仿真。 */
  simulatedGroups: 1,
} as const;

/** 第 g 个组团（从 0 起）场坪中心的位置，米。0 号在原点，往东、往北排开。 */
export const groupOrigin = (g: number) => ({ x: (g % CAMPUS.cols) * CAMPUS.pitchX, z: -Math.floor(g / CAMPUS.cols) * CAMPUS.pitchZ });
/** 三座 220kV 变电站的位置：园区东西两端各一座，北侧中间一座。 */
export const HV_SITES = [{ id: 'A', x: -600, z: 0 }, { id: 'B', x: (CAMPUS.cols - 1) * CAMPUS.pitchX + 390, z: -CAMPUS.pitchZ }, { id: 'C', x: ((CAMPUS.cols - 1) / 2) * CAMPUS.pitchX, z: -(CAMPUS.rows - 1) * CAMPUS.pitchZ - 230 }] as const;

export interface Level { id: string; name: string; /** 上一级里有几个 */ per: number; count: number; cards: number; /** 峰值 IT 功率 MW */ itMw: number; what: string }

/** 各层级的数量、卡数、峰值 IT 功率。 */
export function levels(c: typeof CAMPUS = CAMPUS): Level[] {
  const cardsCab = c.nodesPerCab * c.npusPerNode, cardsSn = c.cabsPerSn * cardsCab, cardsPod = c.snPerPod * cardsSn;
  const snMw = (c.cabsPerSn * c.cabPeakKw + c.icabsPerSn * c.icabKw) / 1000, podMw = c.snPerPod * snMw;
  const pods = c.groups * c.buildingsPerGroup * c.podsPerBuilding, blds = c.groups * c.buildingsPerGroup;
  return [
    { id: 'campus', name: '园区', per: 1, count: 1, cards: pods * cardsPod, itMw: pods * podMw, what: `${c.groups} 个组团 + ${c.hv.stations} 座 220kV 变电站 + 运维中心` },
    { id: 'group', name: '组团', per: c.groups, count: c.groups, cards: c.buildingsPerGroup * c.podsPerBuilding * cardsPod, itMw: c.buildingsPerGroup * c.podsPerBuilding * podMw, what: `${c.buildingsPerGroup} 栋机房楼背靠背 + 能源中轴（110kV 降压站、中压配电），${c.gens.sets} 组柴发在前后两边` },
    { id: 'building', name: '机房楼', per: c.buildingsPerGroup, count: blds, cards: c.podsPerBuilding * cardsPod, itMw: c.podsPerBuilding * podMw, what: `${c.podsPerBuilding} 个 POD 并排；四层：1F 冷源 / 2F IT / 3F 供电 / 屋面锂电和冷却塔` },
    { id: 'pod', name: 'POD', per: c.podsPerBuilding, count: pods, cards: cardsPod, itMw: podMw, what: `10MW 级独立单元：${c.snPerPod} 个超节点 + 自己的 A / B 两路供电和一套冷源` },
    { id: 'sn', name: '超节点', per: c.snPerPod, count: pods * c.snPerPod, cards: cardsSn, itMw: snMw, what: `${c.cabsPerSn} 计算柜 + ${c.icabsPerSn} 互联柜，一台 CDU` },
    { id: 'cab', name: '计算柜', per: c.cabsPerSn, count: pods * c.snPerPod * c.cabsPerSn, cards: cardsCab, itMw: c.cabPeakKw / 1000, what: `${c.nodesPerCab} 个节点 × ${c.npusPerNode} 张 NPU，冷板液冷，A / B 双路` },
  ];
}

/** 园区级的供电和制冷容量核算（峰值口径）。 */
export function capacity(c: typeof CAMPUS = CAMPUS) {
  const L = levels(c), it = L[0].itMw, total = it * c.pue, groupTotal = L[1].itMw * c.pue, podIt = L[3].itMw;
  const hvMva = c.hv.stations * c.hv.txPerStation * c.hv.txMva, hvN1 = c.hv.stations * (c.hv.txPerStation - 1) * c.hv.txMva;
  return {
    itMw: it, totalMw: total, hvMva, hvN1Mva: hvN1,
    /** 220kV 主变在每站坏一台以后还够不够（按功率因数 0.95）。 */
    hvOk: hvN1 * 0.95 >= total,
    groupTotalMw: groupTotal,
    /** 降压站主变和柴发单机要多大才带得动一个组团（倒推值，不是选型）。 */
    stepDownMvaEach: groupTotal / 0.95 / (c.stepDown.tx - 1),
    genMwEach: groupTotal / ((c.gens.sets - 1) * c.gens.perSet),
    podIt, podCoolKw: (c.pod.chillers - 1) * c.pod.chillerKw,
    /** POD 峰值时单路 UPS 带不带得动全部负载（带不动就要功率封顶）。 */
    upsSingleOk: c.pod.upsKw >= podIt * 1000,
  };
}
