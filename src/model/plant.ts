// 设施系统图的模型：一个冷源分区（象限 / POD）的冷却系统流程图（P&ID）和供电单线图（SLD）。画的是当前一代。
// 结构按华为公开的《3D数据中心概要设计图库》强电、暖通动力两册（读图记录见 docs/design/14），部件编号按事件仿真 sim.js 的 gen1：
//   供电：市电 / 柴发组（并机母线 genbus）→ 分区的中压组（进线 mvf、母线段 mvb、母联 mvt）→ 每个超节点一个供电单元
//        （TX-A / TX-B → 低压母联 lvt → 每侧 5 台 600kVA UPS，各带电池柜 → 母线槽 bw → 两排机柜）；冷源 UPS（cups）从中压引出。
//   冷却：冷却塔 → 水力模块（冷却泵 + 板换 + 冷冻泵）→ 分 / 集水器 → 每个超节点的 TMU 组（4 台）→ 机柜；另有风墙和补水。没有冷机和蓄冷罐。
// 两种园区布局共用一套画法，都是两级：
//   上半张是“分区总图”：源头一直画到每个超节点的一个方块（wuhu 一个象限 13 个，pod 一个 POD 4 个）；
//   下半张是“选中超节点的放大图”：这个超节点的供电单元（或 TMU 组）到它的 20 台机柜。选哪个超节点由 focus 定。
// 这里只有"图"：有哪些设备、每根管 / 每条线从哪接到哪、走哪些折点，以及仿真状态下每一段通不通。
// 画法在 views/workbench/PlantTab.tsx。comp 就是仿真部件编号，状态直接读仿真；仿真里还没有的部件读出来是空，一律判空。
// 这是示意性的系统图，不是施工图：管径、阀门数量、开关柜回路数都没有按工程设计展开；几用几备、泵组和板换怎么成组、设备在图上的位置是假设 / 示意。
/* eslint-disable @typescript-eslint/no-explicit-any */
import { CAMPUS, type Campus } from './campus.ts';

export type Medium =
  | 'cws' | 'cwr'      // 冷却水：塔出水（去板换）/ 板换出水（回塔）
  | 'chs' | 'chr'      // 一次侧（板换 ⇄ TMU）：供 / 回
  | 'secS' | 'secR'    // 二次侧冷却液：供 / 回
  | 'mu'               // 补水
  | 'hv' | 'mv' | 'gen' | 'aux'   // 110kV、10kV、柴发、冷源 UPS 进出线
  | 'A' | 'B' | 'bat';            // A 路 / B 路、电池直流
/** 回水 / 回液一类：追踪"水流回哪里"时顺着走；其余都是"从哪里来"，追踪时逆着走。 */
export const RETURN_MEDIA: readonly Medium[] = ['cwr', 'chr', 'secR'];

export type Sym =
  | 'tower' | 'hx' | 'pump' | 'tmu' | 'ctl' | 'header' | 'main' | 'cab' | 'fw' | 'water' | 'box'
  | 'grid' | 'tx' | 'gen' | 'bus' | 'ups' | 'bat' | 'tie' | 'fdr' | 'cups' | 'load' | 'inst'
  | 'snb';   // 分区总图里的一个超节点方块

export interface PNode {
  id: string; sym: Sym;
  /** 外接矩形（左上角 + 宽高）。连线的端点必须落在这个矩形上，单测里会查。 */
  x: number; y: number; w: number; h: number;
  /** 位号，例如 HM-1、P-101。 */
  tag: string;
  name: string;
  /** 对应的仿真部件编号；没有的是仿真里没有单独建模的设备。 */
  comp?: string;
  desc?: string;
  /** 管道 / 母线类节点的介质（决定颜色）。 */
  m?: Medium;
  /** 状态分组：和连线共用一套通断条件。 */
  k?: string;
  /** 仪表：读哪个量、引线接到哪一点。 */
  inst?: { read: string; lead: [number, number] };
  /** 超节点方块：是第几个超节点。 */
  sn?: number;
}
export interface PEdge {
  a: string; b: string; m: Medium;
  /** 折线的各个点，a 端在前。 */
  pts: [number, number][];
  /** 状态分组：同一个 k 的线一起通、一起断。 */
  k: string;
  /** 线上的阀门 / 断路器位置。 */
  marks?: [number, number][];
  /** 母联一类：两个方向都能走（追踪时不分上下游）。 */
  bi?: boolean;
}
export interface Diagram {
  sys: 'cooling' | 'power'; pod: string; W: number; H: number; nodes: PNode[]; edges: PEdge[]; byId: Record<string, PNode>;
  /** 放大的是第几个超节点，放大图的外框在哪。 */
  focus: number; zoom: { x: number; y: number; w: number; h: number };
}

/** 机柜在一排里的位置 → 仿真部件编号。每排 10 个柜位，中间两个是互联柜（和 3D 的摆法一致）。 */
export function cabComp(pod: string, k: number, row: number, i: number): { comp: string; ic: boolean; label: string } {
  if (i === 4 || i === 5) { const n = row * 2 + (i - 4) + 1; return { comp: `ic_${pod}_${k}_${n}`, ic: true, label: `IC-${n}` }; }
  const n = row * 8 + (i < 4 ? i : i - 2) + 1;
  return { comp: `rack_${pod}_${k}_${n}`, ic: false, label: String(n).padStart(2, '0') };
}

/** 分区里的中压组：第 g 组带哪几个超节点。wuhu 每象限 3 组（1–4、5–8、9–13），pod 每个 POD 1 组。 */
export function mvGroupsOf(c: Campus = CAMPUS): { g: number; ks: number[] }[] {
  let k = 0;
  return c.mvGroups.map((n, i) => ({ g: i + 1, ks: Array.from({ length: n }, () => ++k) }));
}
/** 带这个分区的是第几组柴发。wuhu：第 i 组带象限 i；pod：第 i 组带 POD (i-1)*4+1 ~ i*4。 */
export const genOf = (pod: string, c: Campus = CAMPUS) => (c.layout === 'wuhu' ? +pod : Math.ceil(+pod / 4));
/** 每个超节点的 TMU 台数、每个分区的风墙台数（和仿真一致）。 */
export const TMU_PER_SN = 4, FAN_WALLS = 4;
/** 水力模块里的泵组数（2 用 1 备是假设），和仿真里的 N_HM 一致。 */
export const HM_SETS = 3;

const finish = (sys: Diagram['sys'], pod: string, W: number, H: number, nodes: PNode[], edges: PEdge[], focus: number, zoom: Diagram['zoom']): Diagram =>
  ({ sys, pod, W, H, nodes, edges, byId: Object.fromEntries(nodes.map((n) => [n.id, n])), focus, zoom });
/** 分区的叫法夹在中文里用：拉丁字母的（POD）两边留空格。 */
const zw = (c: Campus): string => (c.layout === 'wuhu' ? c.zoneWord : ` ${c.zoneWord} `);
const r1 = (v: number) => Math.round(v * 10) / 10;
type Pt = [number, number];

/**
 * 从总图里选中的那个方块往下引到放大图：两根线（xa < xb）各自拐到放大图里的落点（ta < tb）。
 * 两根线的横段放在不同的高度，哪根在上按方块在落点的左边还是右边定，这样两根线互不交叉。返回 [第一根的横段高度, 第二根的]。
 */
const jogs = (xb: number, tb: number, hi: number, lo: number): [number, number] => (xb <= tb ? [lo, hi] : [hi, lo]);

const CAB_X = (i: number) => 536 + i * 44, CAB_W = 36, CAB_H = 36;

/**
 * 冷却系统流程图。
 * 总图：冷却塔（N 台）→ 冷却水集管 → 水力模块 3 组（冷却泵 → 板换 → 冷冻泵）→ 分 / 集水器 → 每个超节点的 TMU 组（一个方块）；另有风墙和补水。
 * 放大图（第 focus 个超节点）：一次侧支管 → 4 台 TMU → TMU 组的二次侧集管 / 控制 → 每排主管 → 每柜支管。
 */
export function coolingDiagram(pod: string, focus = 1, c: Campus = CAMPUS): Diagram {
  const N: PNode[] = [], E: PEdge[] = [];
  const node = (n: PNode) => { N.push(n); return n; };
  const edge = (a: string, b: string, m: Medium, k: string, pts: Pt[], marks?: Pt[]) => E.push({ a, b, m, k, pts, marks });
  const nCT = c.pod.towers, nSN = c.snPerPod, f = Math.min(Math.max(1, Math.round(focus) || 1), nSN);
  const HR = 484, HS = 524;   // 集水器（回）/ 分水器（供）的中心线

  // 屋面和 1F 的冷却水集管
  const ctP = Math.min(150, Math.floor(1100 / nCT)), ctX = (i: number) => 140 + i * ctP, roofEnd = ctX(nCT - 1) + 60;
  node({ id: 'cwrR', sym: 'header', x: 70, y: 122, w: roofEnd - 70, h: 6, tag: 'CWR', name: '屋面冷却水回水集管', m: 'cwr', k: 'riser', desc: '板换出来的热水在这里分到各台冷却塔' });
  node({ id: 'cwsR', sym: 'header', x: 70, y: 142, w: roofEnd - 70, h: 6, tag: 'CWS', name: '屋面冷却水供水集管', m: 'cws', k: 'riser', desc: '各台冷却塔的出水在这里汇合，经立管下到 1F 的水力模块' });
  node({ id: 'cwr1', sym: 'header', x: 70, y: 200, w: 700, h: 6, tag: 'CWR', name: '1F 冷却水回水集管', m: 'cwr', k: 'riser', desc: '各组板换冷却水侧的出水汇合，经立管上屋面' });
  node({ id: 'cws1', sym: 'header', x: 70, y: 220, w: 700, h: 6, tag: 'CWS', name: '1F 冷却水供水集管', m: 'cws', k: 'riser', desc: '屋面下来的冷却水分到各组冷却泵' });
  edge('cwr1', 'cwrR', 'cwr', 'riser', [[85, 203], [85, 125]]);
  edge('cwsR', 'cws1', 'cws', 'riser', [[100, 145], [100, 223]]);
  // 一次侧分 / 集水器
  node({ id: 'hdrR', sym: 'header', x: 60, y: HR - 4, w: 1340, h: 8, tag: 'CHR', name: '集水器（一次侧回水）', m: 'chr', k: 'loop', desc: `${nSN} 个超节点的 TMU 一次侧回水汇到这里，再回各组板换` });
  node({ id: 'hdrS', sym: 'header', x: 60, y: HS - 4, w: 1340, h: 8, tag: 'CHS', name: '分水器（一次侧供水）', m: 'chs', k: 'loop', desc: `${HM_SETS} 组冷冻泵的出水汇到这里，再分到 ${nSN} 个超节点的 TMU 组` });

  for (let i = 0; i < nCT; i++) {
    const cx = ctX(i), n = i + 1;
    node({ id: `ct${n}`, sym: 'tower', x: cx - 32, y: 40, w: 64, h: 54, tag: `CT-${n}`, name: `冷却塔 CT-${n}`, comp: `ct_${pod}_${n}`, desc: `这个${zw(c)}的 ${nCT} 台冷却塔共用一套集管；留 1 台备用是假设` });
    edge('cwrR', `ct${n}`, 'cwr', `ct${n}`, [[cx - 12, 125], [cx - 12, 94]]);
    edge(`ct${n}`, 'cwsR', 'cws', `ct${n}`, [[cx + 12, 94], [cx + 12, 145]]);
  }
  // 补水：接到冷却水系统（冷却塔靠蒸发散热，要一直补水）
  node({ id: 'water', sym: 'water', x: roofEnd + 46, y: 124, w: 88, h: 40, tag: '补水', name: '园区补水（市政进水 + 蓄水池）', comp: 'water', desc: '冷却塔靠蒸发散热，要一直补水。补水中断后靠蓄水池（仿真里取 12 小时，假设），放空后冷却塔散热量下降。水池容积、耗水量、进水路数图纸的暖通册里没有，接到哪一根管是示意' });
  edge('water', 'cwsR', 'mu', 'water', [[roofEnd + 46, 145], [roofEnd, 145]], [[roofEnd + 23, 145]]);

  // 水力模块：每组 = 冷却泵 + 板换 + 冷冻泵，三样在仿真里是同一个部件（泵组 HM-n），同启同停
  for (let i = 0; i < HM_SETS; i++) {
    const cx = 165 + i * 190, n = i + 1, comp = `ch_${pod}_${n}`, k = `ch${n}`, part = `水力模块泵组 HM-${n} 的一部分；仿真里冷却泵、板换、冷冻泵合成一个部件，同启同停，没有分开的故障模式`;
    node({ id: `hx${n}`, sym: 'hx', x: cx - 55, y: 296, w: 110, h: 60, tag: `HM-${n}`, name: `水力模块泵组 HM-${n}（板换）`, comp, desc: '板式换热器把冷却水和一次侧隔开：没有冷机，冷量全部来自冷却塔。3 组按 2 用 1 备（假设，图纸上没有写几用几备）' });
    node({ id: `cp${n}`, sym: 'pump', x: cx - 42, y: 246, w: 24, h: 24, tag: `P-0${n}`, name: `冷却泵 ${n}`, comp, desc: part });
    node({ id: `pp${n}`, sym: 'pump', x: cx - 42, y: 400, w: 24, h: 24, tag: `P-10${n}`, name: `冷冻泵 ${n}`, comp, desc: part });
    edge('cws1', `cp${n}`, 'cws', k, [[cx - 30, 223], [cx - 30, 246]]);
    edge(`cp${n}`, `hx${n}`, 'cws', k, [[cx - 30, 270], [cx - 30, 296]]);
    edge(`hx${n}`, 'cwr1', 'cwr', k, [[cx + 30, 296], [cx + 30, 203]]);
    edge(`hx${n}`, `pp${n}`, 'chs', k, [[cx - 30, 356], [cx - 30, 400]]);
    edge(`pp${n}`, 'hdrS', 'chs', k, [[cx - 30, 424], [cx - 30, HS]], [[cx - 30, 452]]);
    edge('hdrR', `hx${n}`, 'chr', k, [[cx + 30, HR], [cx + 30, 356]], [[cx + 30, 452]]);
  }
  node({ id: 'TT101', sym: 'inst', x: 1408, y: 440, w: 24, h: 24, tag: 'TT 101', name: '一次侧供水温度', inst: { read: 'tfws', lead: [1398, HS - 3] } });

  // 风墙：带机房里风冷的那部分热量（约 10%）。图纸上风墙的冷冻水来自“风冷水力模块”，仿真里没有单独建模，这里画成一个不带状态的方框
  node({ id: 'fwhm', sym: 'box', x: 650, y: 300, w: 80, h: 50, tag: '风冷水力模块', name: '风冷水力模块（板换 + 泵）', k: 'fwsrc', desc: '图纸：一层的“风冷水力模块”板换二次侧上接二层、三层的风墙。仿真里没有单独建模（没有状态、不能注入故障），冷量算在同一套冷却塔上；这里只画出连接关系' });
  edge('cws1', 'fwhm', 'cws', 'fwsrc', [[670, 223], [670, 300]]);
  edge('fwhm', 'cwr1', 'cwr', 'fwsrc', [[710, 300], [710, 203]]);
  for (let i = FAN_WALLS - 1; i >= 0; i--) {   // 倒着画：几台共用一段干管，备用的那台（最后一台）先画，运行的盖在上面
    const x = 770 + i * 52, n = i + 1, cx = x + 21;
    node({ id: `fw${n}`, sym: 'fw', x, y: 300, w: 42, h: 44, tag: `FW-${n}`, name: `风墙 FW-${n}`, comp: `fw_${pod}_${n}`, desc: `风墙带机房里约 10% 的风冷热量（互联柜、存储柜和房间余热）。仿真里每个${zw(c)} ${FAN_WALLS} 台、3 用 1 备（假设）；图纸上一个风墙间数出 13 台，几用几备没有写` });
    edge('fwhm', `fw${n}`, 'chs', `fw${n}`, [[730, 312], [750, 312], [750, 282], [cx, 282], [cx, 300]]);
    edge(`fw${n}`, 'fwhm', 'chr', `fw${n}`, [[cx, 344], [cx, 364], [720, 364], [720, 350]]);
  }
  node({ id: 'TT301', sym: 'inst', x: 982, y: 310, w: 24, h: 24, tag: 'TT 301', name: '机房送风温度', inst: { read: 'tair', lead: [968, 322] } });

  // 分区总图：每个超节点一个方块（它的 TMU 组）
  const bp = Math.min(150, Math.floor(1340 / nSN)), bw = bp - 12, b0 = 60 + (1340 - bp * nSN) / 2 + 6, BY = 552, BH = 52;
  const TS = 475, TR = 825;   // 放大图里一次侧供 / 回支管的落点
  for (let k = 1; k <= nSN; k++) {
    const bx = b0 + (k - 1) * bp, xs = r1(bx + bw * 0.3), xr = r1(bx + bw * 0.7), prim = `prim${k}`;
    node({ id: `sn${k}`, sym: 'snb', x: bx, y: BY, w: bw, h: BH, tag: `${pod}-${k}`, name: `超节点 ${pod}-${k} 的 TMU 组`, sn: k, k: prim, desc: '点这个方块，下面的放大图换成这个超节点' });
    if (k !== f) { edge('hdrS', `sn${k}`, 'chs', prim, [[xs, HS], [xs, BY]]); edge(`sn${k}`, 'hdrR', 'chr', prim, [[xr, BY], [xr, HR]]); continue; }
    const [jS, jR] = jogs(xr, TR, 614, 624);
    edge('hdrS', `pm${k}`, 'chs', prim, [[xs, HS], [xs, jS], [TS, jS], [TS, 652]], [[TS, 638]]);
    edge(`pn${k}`, 'hdrR', 'chr', prim, [[TR, 636], [TR, jR], [xr, jR], [xr, HR]]);
  }

  // 放大图：第 f 个超节点
  {
    const k = f, sn = `${pod}-${k}`, sec = `sec${k}`, prim = `prim${k}`;
    node({ id: `pn${k}`, sym: 'main', x: 500, y: 634, w: 330, h: 4, tag: '', name: `超节点 ${sn} 一次侧回水支管`, m: 'chr', k: prim });
    node({ id: `pm${k}`, sym: 'main', x: 470, y: 652, w: 330, h: 4, tag: '', name: `超节点 ${sn} 一次侧供水支管`, m: 'chs', k: prim, desc: '从分水器引到这一组 TMU；每台 TMU 接一对支管' });
    node({ id: `cdu${k}`, sym: 'ctl', x: 850, y: 748, w: 110, h: 42, tag: `TMU 组 ${sn}`, name: `TMU（CDU）组 ${sn} 的公共部分：二次侧集管 / 控制`, comp: `cdu_${pod}_${k}`, desc: '4 台 TMU 共用的二次侧集管和控制。它故障等于 4 台同时退出，这个超节点二次侧断流' });
    for (let j = 1; j <= TMU_PER_SN; j++) {
      const cx = 545 + (j - 1) * 70, id = `tmu${k}_${j}`, tk = `tmu${k}_${j}`;
      node({ id, sym: 'tmu', x: cx - 28, y: 680, w: 56, h: 56, tag: `TMU-${j}`, name: `TMU ${sn} 第 ${j} 台（板换 + 二次泵）`, comp: `cdu_${pod}_${k}_p${j}`, desc: '图纸上叫 TMU，在一层的平台上，每半列机柜（这里按一个超节点）4 台。3 用 1 备是假设：坏 1 台其余升速接住，坏 2 台流量不足' });
      edge(`pm${k}`, id, 'chs', tk, [[cx - 12, 656], [cx - 12, 680]]);
      edge(id, `pn${k}`, 'chr', tk, [[cx + 12, 680], [cx + 12, 638]]);
      edge(id, `cdu${k}`, 'secS', tk, [[cx - 12, 736], [cx - 12, 778], [850, 778]]);
      edge(`cdu${k}`, id, 'secR', tk, [[850, 760], [cx + 12, 760], [cx + 12, 736]]);
    }
    node({ id: `ts${k}`, sym: 'main', x: 1006, y: 767, w: 4, h: 181, tag: '', name: `超节点 ${sn} 二次侧供液立管（上到 2F）`, m: 'secS', k: sec });
    node({ id: `tr${k}`, sym: 'main', x: 504, y: 808, w: 4, h: 204, tag: '', name: `超节点 ${sn} 二次侧回液立管（回到 1F）`, m: 'secR', k: sec });
    edge(`cdu${k}`, `ts${k}`, 'secS', sec, [[960, 769], [1006, 769]]);
    edge(`tr${k}`, `cdu${k}`, 'secR', sec, [[508, 812], [905, 812], [905, 790]]);
    node({ id: `FT${k}`, sym: 'inst', x: 971, y: 712, w: 24, h: 24, tag: 'FT 201', name: `TMU 组 ${sn} 二次侧流量`, inst: { read: `flow${k}`, lead: [983, 769] } });
    node({ id: `TI${k}`, sym: 'inst', x: 440, y: 852, w: 24, h: 24, tag: 'TI 202', name: `超节点 ${sn} 最高 NPU 结温`, inst: { read: `temp${k}`, lead: [504, 864] } });
    for (let r = 0; r < 2; r++) {
      const yS = 836 + r * 110, yR = yS + 64;
      node({ id: `ms${k}_${r}`, sym: 'main', x: 522, y: yS - 2, w: 484, h: 4, tag: '', name: `超节点 ${sn} 第 ${r + 1} 排供液主管`, m: 'secS', k: sec, desc: '每台柜接一根支管（图纸：二层架空地板下的 DN200 环管，每柜一对 DN50 支管）' });
      node({ id: `mr${k}_${r}`, sym: 'main', x: 508, y: yR - 2, w: 484, h: 4, tag: '', name: `超节点 ${sn} 第 ${r + 1} 排回液主管`, m: 'secR', k: sec });
      edge(`ts${k}`, `ms${k}_${r}`, 'secS', sec, [[1008, yS], [1006, yS]]);
      edge(`mr${k}_${r}`, `tr${k}`, 'secR', sec, [[508, yR], [506, yR]]);
      for (let i = 0; i < 10; i++) {
        const x = CAB_X(i), cc = cabComp(pod, k, r, i), id = `cab${k}_${r}_${i}`;
        node({ id, sym: 'cab', x, y: yS + 14, w: CAB_W, h: CAB_H, tag: cc.label, name: cc.ic ? `互联柜 ${sn} ${cc.label}` : `计算柜 ${sn}-${cc.label}`, comp: cc.comp });
        edge(`ms${k}_${r}`, id, 'secS', sec, [[x + 12, yS], [x + 12, yS + 14]]);
        edge(id, `mr${k}_${r}`, 'secR', sec, [[x + 24, yS + 50], [x + 24, yR]]);
      }
    }
  }
  return finish('cooling', pod, 1500, 1040, N, E, f, { x: 426, y: 628, w: 624, h: 402 });
}

/**
 * 供电单线图。
 * 总图：110kV → 主变 → 10kV 市电进线段；带这个分区的柴发组 → 并机母线；→ 分区的每个中压组（A / B 进线、A / B 母线段、母联）→ 每个超节点一个方块；冷源 UPS 从中压引出。
 * 放大图（第 focus 个超节点）：TX-A / TX-B → 低压进线段（中间是母联）→ UPS-A / UPS-B（各带电池柜）→ A / B 母线槽 → 每排小母线 → 每柜两路。
 * 节点编号带序号：mvbA2 = 第 2 个中压组的 A 段；txA5、upsB5、bwA5 = 第 5 个超节点的。
 */
export function powerDiagram(pod: string, focus = 1, c: Campus = CAMPUS): Diagram {
  const N: PNode[] = [], E: PEdge[] = [];
  const node = (n: PNode) => { N.push(n); return n; };
  const edge = (a: string, b: string, m: Medium, k: string, pts: Pt[], marks?: Pt[], bi?: boolean) => E.push({ a, b, m, k, pts, marks, ...(bi ? { bi } : {}) });
  const nSN = c.snPerPod, f = Math.min(Math.max(1, Math.round(focus) || 1), nSN), groups = mvGroupsOf(c), gi = genOf(pod, c), Z = zw(c);
  const others = c.simulatedPods - 1;
  const MV = 160, GB = 186, YA = 264, BY = 292, BH = 56, YB = 366;   // 市电进线段、并机母线、A 段、方块、B 段的高度

  // 园区：市电
  node({ id: 'grid', sym: 'grid', x: 290, y: 12, w: 100, h: 30, tag: '110kV', name: '110kV 进线（两回）', comp: 'utility' });
  node({ id: 'hvbus', sym: 'bus', x: 190, y: 56, w: 300, h: 6, tag: '', name: '110kV 母线', m: 'hv', k: 'grid' });
  edge('grid', 'hvbus', 'hv', 'grid', [[340, 42], [340, 56]]);
  node({ id: 'mv', sym: 'bus', x: 90, y: MV, w: 1380, h: 6, tag: '10kV', name: '10kV 市电进线段（园区中压配电）', comp: 'mv', m: 'mv', k: 'srcU', desc: `降压站主变的低压侧。${Z}里每个中压组的 A、B 两回进线都从这里来（图纸：每栋楼 18 回 10kV 市电，一回 T 接两段中压母线；这里合成一条母线画，示意）。仿真里的“中压配电 / ATS”部件记的是园区总的电源状态：市电 / 柴发 / 无` });
  [240, 340, 440].forEach((cx, j) => {
    node({ id: `mt${j + 1}`, sym: 'tx', x: cx - 18, y: 74, w: 36, h: 56, tag: `${j + 1}# 主变`, name: `${j + 1} 号主变（110 / 10kV）`, comp: 'utility', desc: '仿真里三台主变和进线合成一个"市电"部件，没有分开建模' });
    edge('hvbus', `mt${j + 1}`, 'hv', 'grid', [[cx, 62], [cx, 74]]);
    edge(`mt${j + 1}`, 'mv', 'mv', 'grid', [[cx, 130], [cx, MV]], [[cx, 145]]);
  });
  // 园区：带这个分区的那一组柴发和它的并机母线
  node({ id: `g${gi}`, sym: 'gen', x: 24, y: 169, w: 40, h: 40, tag: `G${gi}`, name: `柴发并机组 G${gi}（${c.simGens.perSet} 台，${c.simGens.perSet - 1} 用 1 备）`, comp: `gen${gi}`, desc: `图纸：10kV 1800kW 机组按组并机，每组 7 ~ 9 用 1 备。仿真里 ${c.simGens.sets} 组，每组带固定的分区：${c.layout === 'wuhu' ? `第 ${gi} 组带象限 ${gi}` : `第 ${gi} 组带 POD-${(gi - 1) * 4 + 1} ~ POD-${gi * 4}`}` });
  node({ id: 'genbus', sym: 'bus', x: 90, y: GB, w: 1380, h: 6, tag: '', name: `柴发并机母线 G${gi}`, comp: `genbus${gi}`, m: 'gen', k: 'genbus', desc: `这一组柴发并到这段母线上，再送到${Z}里每个中压组的 A、B 两段。同组的 A、B 共用一段并机母线：它故障则这一组并不上，市电中断时这个${Z}两侧都没有柴发` });
  edge(`g${gi}`, 'genbus', 'gen', 'gen', [[64, 189], [90, 189]], [[77, 189]]);
  // 其余分区、冷源 UPS：画在母线上方的空处
  node({ id: 'others', sym: 'load', x: 600, y: 100, w: 140, h: 36, tag: '', name: `其余 ${others} 个${Z}`.trim(), k: 'srcU', desc: `每个${Z}都是同样的结构，换${Z}看用左上角的选择` });
  edge('mv', 'others', 'mv', 'srcU', [[670, MV], [670, 136]], [[670, 148]]);
  node({ id: 'cups', sym: 'cups', x: 1170, y: 92, w: 124, h: 48, tag: '冷源 UPS', name: `${c.layout === 'wuhu' ? `象限 ${pod}` : `POD-${pod}`} 的冷源 UPS`, comp: `cups_${pod}`, desc: '图纸上冷却塔、水力模块的水泵、TMU 接在冷源 UPS 的输出上：中压失电时冷源不停，靠冷源 UPS 的电池撑到柴发带载；电池放空（仿真里取约 10 分钟，假设）以后冷源才停。图纸上冷源有专用的中压母线，没有建模，这里画成从中压直接引出（示意）' });
  edge('mv', 'cups', 'aux', 'auxU', [[1200, MV], [1200, 140]], [[1200, 150]]);
  edge('genbus', 'cups', 'aux', 'auxG', [[1264, GB], [1264, 140]], [[1264, 150]]);
  node({ id: 'coolload', sym: 'load', x: 1320, y: 98, w: 150, h: 36, tag: '', name: '冷却塔 · 水泵 · TMU', k: 'aux', desc: `这个${Z}的冷却塔风机、水力模块水泵、TMU 由冷源 UPS 供电。风墙是一路 UPS、一路市电交叉供电（图纸），这里没有画` });
  edge('cups', 'coolload', 'aux', 'aux', [[1294, 116], [1320, 116]]);

  // 分区总图：每个中压组一对母线段（A 在方块上面、B 在方块下面，中间用母联连），组里每个超节点一个方块
  const ML = 30, MR = 30, GG = 12, X0 = 100, X1 = 1470, G = groups.length;
  const bp = Math.min(150, Math.floor((X1 - X0 - G * (ML + MR) - (G - 1) * GG) / nSN)), bw = bp - 12;
  let gx = X0 + (X1 - X0 - (G * (ML + MR) + (G - 1) * GG + bp * nSN)) / 2;
  const TXA = 640, TXB = 860;
  for (const { g, ks } of groups) {
    const x0 = gx, x1 = gx + ML + MR + bp * ks.length, a = `mvbA${g}`, b = `mvbB${g}`, span = `超节点 ${pod}-${ks[0]} ~ ${pod}-${ks[ks.length - 1]}`;
    gx = x1 + GG;
    node({ id: a, sym: 'bus', x: x0, y: YA, w: x1 - x0 - MR + 4, h: 6, tag: '', name: `中压组 ${g} 母线段 A`, comp: `mvb_${pod}_${g}_A`, m: 'A', k: a, desc: `带${span}的 TX-A` });
    node({ id: b, sym: 'bus', x: x0, y: YB, w: x1 - x0, h: 6, tag: '', name: `中压组 ${g} 母线段 B`, comp: `mvb_${pod}_${g}_B`, m: 'B', k: b, desc: `带${span}的 TX-B` });
    for (const S of ['A', 'B'] as const) {
      const isA = S === 'A', fx = isA ? x0 + 12 : x1 - 12, y = isA ? YA : YB, bus = isA ? a : b, id = `mvf${S}${g}`;
      node({ id, sym: 'fdr', x: fx - 12, y: 206, w: 24, h: 16, tag: `进线 ${S}`, name: `中压组 ${g} 10kV 进线回路 ${S}`, comp: `mvf_${pod}_${g}_${S}`, k: id, desc: '进线电缆和进线开关：平时接市电，市电中断后接柴发并机母线（仿真里这个切换合在园区的“中压配电 / ATS”里，图上画成两根线进同一个开关，示意）。它故障则这一段母线失电，母联自投，由另一侧进线带两段' });
      edge('mv', id, 'mv', 'srcU', [[fx - 7, MV + 6], [fx - 7, 206]]);
      edge('genbus', id, 'gen', 'srcG', [[fx + 7, GB + 6], [fx + 7, 206]]);
      edge(id, bus, 'mv', id, [[fx, 222], [fx, y]]);
    }
    const tx = x0 + 12;
    node({ id: `mvt${g}`, sym: 'tie', x: tx - 8, y: 312, w: 16, h: 16, tag: '母联', name: `中压组 ${g} 母联`, comp: `mvt_${pod}_${g}`, k: `mvt${g}`, desc: '平时分闸，A、B 两段各走各的进线；一侧进线失电时自动合上（自投），由另一侧带两段。合不上（拒动）则失电的一段一直没电' });
    edge(a, `mvt${g}`, 'mv', `mvt${g}`, [[tx, YA + 6], [tx, 312]], undefined, true);
    edge(`mvt${g}`, b, 'mv', `mvt${g}`, [[tx, 328], [tx, YB]], undefined, true);
    ks.forEach((k, i) => {
      const bx = x0 + ML + i * bp, xa = r1(bx + bw * 0.3), xb = r1(bx + bw * 0.7);
      node({ id: `sn${k}`, sym: 'snb', x: bx, y: BY, w: bw, h: BH, tag: `${pod}-${k}`, name: `超节点 ${pod}-${k} 的供电单元`, sn: k, desc: '2 台变压器、两侧各 5 台 UPS 和电池柜、母线槽、20 台机柜。点这个方块，下面的放大图换成这个超节点' });
      if (k !== f) { edge(a, `sn${k}`, 'A', a, [[xa, YA + 6], [xa, BY]]); edge(b, `sn${k}`, 'B', b, [[xb, YB], [xb, BY + BH]]); return; }
      // 放大的那个超节点：A、B 两路从母线段一直引到放大图里的变压器（A 路从方块背后穿过去）
      const [jA, jB] = jogs(xb, TXB, 386, 398);
      edge(a, `txA${k}`, 'A', a, [[xa, YA + 6], [xa, jA], [TXA, jA], [TXA, 424]], [[TXA, 412]]);
      edge(b, `txB${k}`, 'B', b, [[xb, YB + 6], [xb, jB], [TXB, jB], [TXB, 424]], [[TXB, 412]]);
    });
  }

  // 放大图：第 f 个超节点的供电单元（图纸：2 台 3150kVA 变压器，低压母联标“电气联锁”，每侧 5 台 600kVA UPS 各带一个电池柜，5000A 配电母线）
  {
    const k = f, sn = `${pod}-${k}`;
    for (const S of ['A', 'B'] as const) {
      const isA = S === 'A', x = isA ? TXA : TXB, o = `out${S}${k}`, w = `bw${S}${k}`;
      node({ id: `tx${S}${k}`, sym: 'tx', x: x - 18, y: 424, w: 36, h: 56, tag: `TX-${S}`, name: `超节点 ${sn} 变压器 TX-${S}（10 / 0.4kV，3150kVA）`, comp: `tx_${pod}_${k}_${S}` });
      node({ id: `lv${S}${k}`, sym: 'bus', x: isA ? 560 : 784, y: 500, w: 156, h: 6, tag: '', name: `超节点 ${sn} 低压进线段 ${S}`, m: S, k: `lv${S}${k}`, desc: 'TX 的低压侧，UPS 从这里取电。A、B 两段之间是低压母联' });
      edge(`tx${S}${k}`, `lv${S}${k}`, S, `txo${S}${k}`, [[x, 480], [x, 500]]);
      node({ id: `ups${S}${k}`, sym: 'ups', x: x - 55, y: 540, w: 110, h: 56, tag: `UPS-${S}`, name: `超节点 ${sn} UPS-${S}（5 × 600kVA 并联）`, comp: `ups_${pod}_${k}_${S}`, desc: '图纸上一侧是 5 台 600kVA UPS 并联，仿真里合成一个部件、容量按 3000 kW 算（kVA 按 kW 算、5 台全用是假设）；有模块退出时容量按台数折减' });
      edge(`lv${S}${k}`, `ups${S}${k}`, S, `in${S}${k}`, [[x, 506], [x, 540]], [[x, 523]]);
      node({ id: `bat${S}${k}`, sym: 'bat', x: isA ? 456 : 984, y: 550, w: 60, h: 36, tag: `BAT-${S}`, name: `超节点 ${sn} 电池柜 ${S}（屋面电池间，5 个）`, comp: `bat_${pod}_${k}_${S}`, desc: '图纸上每台 UPS 带一个电池柜，这里一侧 5 个合成一个画；有柜坏掉时备电时间按比例缩短。备电时间图纸上没有，仿真里取 10 分钟（假设）' });
      edge(`bat${S}${k}`, `ups${S}${k}`, 'bat', `bat${S}${k}`, isA ? [[516, 568], [x - 55, 568]] : [[984, 568], [x + 55, 568]]);
      node({ id: w, sym: 'bus', x: isA ? 500 : 800, y: 628, w: 200, h: 6, tag: '', name: `超节点 ${sn} ${S} 路母线槽 / 插接箱`, comp: `bw_${pod}_${k}_${S}`, m: S, k: w, desc: '图纸上标 5000A 配电母线，下到二层，每柜一个插接箱。它故障则这个超节点这一路没电（UPS 本身没坏）' });
      edge(`ups${S}${k}`, w, S, o, [[x, 596], [x, 628]], [[x, 612]]);
      for (let r = 0; r < 2; r++) {
        const yA = 690 + r * 110, y = isA ? yA : yA + 64, rx = isA ? 506 : 994;
        node({ id: `rb${S}${k}_${r}`, sym: 'main', x: 522, y: y - 2, w: 456, h: 4, tag: '', name: `超节点 ${sn} 第 ${r + 1} 排 ${S} 路小母线`, m: S, k: w, desc: '在这一排机柜上方，每台柜一根下引线落到柜顶母排' });
        edge(w, `rb${S}${k}_${r}`, S, w, [[rx, 634], [rx, y], [isA ? 522 : 978, y]]);
        for (let i = 0; i < 10; i++) {
          const cx = CAB_X(i), id = `cab${k}_${r}_${i}`;
          if (isA) { const cc = cabComp(pod, k, r, i); node({ id, sym: 'cab', x: cx, y: yA + 14, w: CAB_W, h: CAB_H, tag: cc.label, name: cc.ic ? `互联柜 ${sn} ${cc.label}` : `计算柜 ${sn}-${cc.label}`, comp: cc.comp }); }
          edge(`rb${S}${k}_${r}`, id, S, w, isA ? [[cx + 12, yA], [cx + 12, yA + 14]] : [[cx + 24, y], [cx + 24, yA + 50]]);
        }
      }
    }
    // 低压母联：A、B 两台变压器的低压侧之间，图纸上标“电气联锁”。平时分；一台变压器失电时合上，由另一台带两侧 UPS 的输入
    node({ id: `lvt${k}`, sym: 'tie', x: 724, y: 494, w: 52, h: 18, tag: '母联', name: `超节点 ${sn} 低压母联（电气联锁）`, comp: `lvt_${pod}_${k}`, k: `lvt${k}`, desc: '图纸上 TX-A、TX-B 的低压侧之间有一台母联开关，标“电气联锁”。平时分闸；一台变压器失电时合上，由另一台带两侧 UPS 的输入（怎么合、带多少负载图上没有写，是假设）。合不上（拒动）则失电一侧的 UPS 转电池' });
    edge(`lvA${k}`, `lvt${k}`, 'A', `lvt${k}`, [[716, 503], [724, 503]], undefined, true);
    edge(`lvt${k}`, `lvB${k}`, 'B', `lvt${k}`, [[776, 503], [784, 503]], undefined, true);
  }
  return finish('power', pod, 1500, 900, N, E, f, { x: 426, y: 410, w: 648, h: 480 });
}

export interface SegState { on: boolean; tone?: 'bad' | 'warm' }
/** 部件在不在、坏没坏：仿真里还没有这个部件时读出来是 undefined，当作“没有状态”（on = false）。 */
const ok = (x: any) => !!x && !x.fault;
/**
 * 每个状态分组此刻通不通。sim 只读。带序号的分组：inA3、batB3、outA3、bwA3 是第 3 个超节点的；mvbA2、mvfB2、mvt2 是第 2 个中压组的。
 * 一个分区的所有超节点都给（总图的方块和放大图共用）。新部件（中压组、母联、母线槽、并机母线、冷源 UPS、风墙、补水、3 ~ 4 号 TMU）仿真里没有时按空处理。
 */
export function plantState(sim: any, pod: string, c: Campus = CAMPUS): Record<string, SegState> {
  const C = sim.comps, P = sim.pods[pod], s: Record<string, SegState> = {}, g2 = sim.gen === 'gen2';
  // 冷却。当前一代没有蓄冷罐：水力模块的泵组全停，一次侧就不流了。（下一代的仿真里 chillers 是补冷冷机，平时不开，一次侧照常流）
  for (let i = 0; i < HM_SETS; i++) s[`ch${i + 1}`] = { on: P.chillers[i]?.mode === 'running' };
  P.towers.forEach((ct: any, i: number) => { s[`ct${i + 1}`] = { on: ct.mode === 'running' }; });
  s.riser = { on: (g2 || P.nCH > 0) && P.nCT > 0 };
  const prim = g2 ? P.nCT > 0 || P.tfws < 45 : P.nCH > 0, warm = P.tfws > 30 ? 'warm' as const : undefined;
  s.loop = { on: prim, tone: warm };
  s.water = { on: ok(C.water) };
  s.fwsrc = { on: s.riser.on };
  for (let i = 1; i <= FAN_WALLS; i++) { const fw = C[`fw_${pod}_${i}`]; s[`fw${i}`] = { on: ok(fw) && s.riser.on && (fw.mode == null || fw.mode === 'running'), tone: P.tair > 30 ? 'warm' : undefined }; }
  P.sns.forEach((sn: any) => {
    s[`prim${sn.k}`] = { on: prim, tone: warm };
    s[`sec${sn.k}`] = { on: sn.cdu.flow > 0.08, tone: sn.temp > 85 ? 'bad' : undefined };
    for (let j = 1; j <= TMU_PER_SN; j++) { const t = C[`cdu_${pod}_${sn.k}_p${j}`]; s[`tmu${sn.k}_${j}`] = { on: prim && ok(t) && !sn.cdu.fault && (t.speed ?? 1) > 0.01 }; }
  });
  // 供电：园区
  // 分区这一刻由谁供电：新的仿真里每个分区各有一份（柴发按组带固定的分区），没有时用园区总的
  const src = P.mvSrc ?? C.mv.source, live = P.mvLive ?? !!C.mv.live, srcU = src === 'utility', srcG = src === 'gen', gi = genOf(pod, c), gen = C[`gen${gi}`], gbus = C[`genbus${gi}`];
  s.grid = { on: !C.utility.fault };
  s.srcU = { on: srcU };
  s.srcG = { on: srcG };
  s.mv = { on: !!live };
  s.gen = { on: gen?.mode === 'running' };
  s.genbus = { on: gbus ? !!gbus.live && !gbus.fault : gen?.mode === 'running' };
  s.genAny = { on: sim.gens.some((g: any) => g.mode === 'running') };
  // 分区的中压组。仿真里还没有母线段时，用园区总的中压状态代替
  for (const { g } of mvGroupsOf(c)) {
    for (const S of ['A', 'B']) {
      const f = C[`mvf_${pod}_${g}_${S}`], b = C[`mvb_${pod}_${g}_${S}`];
      s[`mvf${S}${g}`] = { on: f ? !!f.live && !f.fault : !!live };
      s[`mvb${S}${g}`] = { on: b ? !!b.live : !!live };
    }
    s[`mvt${g}`] = { on: !!C[`mvt_${pod}_${g}`]?.closed };
  }
  // 冷源 UPS：中压有电，或者电池还没放空
  const cups = C[`cups_${pod}`], soc = cups ? cups.soc ?? 0 : sim.coolSoc ?? 0;
  s.auxU = { on: srcU && !!live };
  s.auxG = { on: srcG && !!live };
  // 冷源 UPS 故障且中压正常时转旁路，冷源不停；中压失电时要靠它的电池，故障或放空就没电
  s.aux = { on: !!live || (!g2 && !cups?.fault && soc > 0) };
  // 每个超节点的供电单元
  for (const sn of P.sns) {
    const lvt = C[`lvt_${pod}_${sn.k}`], tied = !!lvt?.closed;
    s[`lvt${sn.k}`] = { on: tied };
    for (const u of sn.upss ?? []) {
      const S = u.side, id = `${S}${sn.k}`, tx = sn.txs?.[S], other = sn.txs?.[S === 'A' ? 'B' : 'A'], bw = C[`bw_${pod}_${sn.k}_${S}`];
      const lv = !!tx?.live || (tied && !!other?.live);
      s[`txo${id}`] = { on: !!tx?.live };
      s[`lv${id}`] = { on: lv };
      s[`in${id}`] = { on: lv && (u.mode === 'online' || u.mode === 'bypass') };
      s[`bat${id}`] = { on: u.mode === 'battery' };
      // UPS 的输出和母线槽后面分开算：母线槽故障时 UPS 本身还有输出，但机柜这一路没电
      s[`out${id}`] = u.mode === 'unstable' ? { on: true, tone: 'bad' } : { on: !!u.feedOK || (!!bw?.fault && ['online', 'battery', 'bypass'].includes(u.mode)) };
      s[`bw${id}`] = bw?.fault ? { on: false } : u.mode === 'unstable' ? { on: true, tone: 'bad' } : { on: !!u.feedOK };
    }
  }
  return s;
}

/** 仪表读数。 */
export function plantReadings(sim: any, pod: string): Record<string, string> {
  const P = sim.pods[pod], r: Record<string, string> = { tfws: `${P.tfws.toFixed(1)}°C`, tair: typeof P.tair === 'number' ? `${P.tair.toFixed(1)}°C` : '—' };
  P.sns.forEach((sn: any) => { r[`flow${sn.k}`] = `${Math.round(sn.cdu.flow * 100)}%`; r[`temp${sn.k}`] = `${sn.temp.toFixed(0)}°C`; });
  return r;
}

/**
 * 从一个设备出发把上下游找出来：返回相关连线的下标和相关节点。
 * up：它的水 / 电从哪里来（逆着供给方向一直找到源头）；down：它供给谁；ret：回水沿哪条路回到冷源。
 * 下游可能停在总图里别的超节点的方块上（loads 里 sym = 'snb' 的），一个方块后面是 20 台机柜。
 */
export function trace(d: Diagram, id: string): { edges: Set<number>; nodes: Set<string>; sources: string[]; loads: string[] } {
  const isRet = (m: Medium) => RETURN_MEDIA.includes(m);
  const edges = new Set<number>(), nodes = new Set<string>([id]);
  const walk = (start: string[], fwd: boolean, ret: boolean) => {
    const seen = new Set(start), q = [...start];
    while (q.length) {
      const n = q.shift()!;
      d.edges.forEach((e, i) => {
        if (isRet(e.m) !== ret) return;
        const from = fwd ? e.a : e.b, to = fwd ? e.b : e.a;
        if (from !== n && !(e.bi && to === n)) return;   // 母联两个方向都能走
        edges.add(i);
        const o = from === n ? to : from;
        if (!seen.has(o)) { seen.add(o); nodes.add(o); q.push(o); }
      });
    }
    return seen;
  };
  const up = walk([id], false, false), down = walk([id], true, false);
  walk([...new Set([...up, ...down])], true, true);
  const sup = d.edges.filter((e) => !isRet(e.m));
  const hasIn = new Set(sup.flatMap((e) => (e.bi ? [e.a, e.b] : [e.b]))), hasOut = new Set(sup.flatMap((e) => (e.bi ? [e.a, e.b] : [e.a])));
  return { edges, nodes, sources: [...up].filter((n) => !hasIn.has(n)), loads: [...down].filter((n) => !hasOut.has(n) && n !== id) };
}
