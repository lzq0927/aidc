// 设施系统图的模型：一个 POD 的冷却系统流程图（P&ID）和供电单线图（SLD）。画的是当前一代。
// 结构按华为公开的《3D数据中心概要设计图库》强电、暖通动力两册（读图记录见 docs/design/14），和事件仿真 sim.js 的 gen1 一致：
//   供电：一个超节点一个供电单元（TX-A / TX-B → 每侧 5 台 600kVA UPS，各带电池柜 → 配电母线 → 两排机柜）；
//   冷却：冷却塔 → 水力模块（冷却泵 + 板换 + 冷冻泵）→ 分 / 集水器 → CDU，没有冷机和蓄冷罐。
// 这里只有"图"：有哪些设备、每根管 / 每条线从哪接到哪、走哪些折点，以及仿真状态下每一段通不通。
// 画法在 views/workbench/PlantTab.tsx。comp 就是仿真部件编号，状态直接读仿真。
// 这是示意性的系统图，不是施工图：管径、阀门数量、开关柜回路数都没有按工程设计展开；几用几备、泵组和板换怎么成组是假设。
/* eslint-disable @typescript-eslint/no-explicit-any */

export type Medium =
  | 'cws' | 'cwr'      // 冷却水：塔出水（去板换）/ 板换出水（回塔）
  | 'chs' | 'chr'      // 一次侧（板换 ⇄ CDU）：供 / 回
  | 'secS' | 'secR'    // 二次侧冷却液：供 / 回
  | 'hv' | 'mv' | 'gen' | 'aux'   // 110kV、10kV、柴发、冷源 UPS 进线
  | 'A' | 'B' | 'bat';            // 低压 A 路 / B 路、电池直流
/** 回水 / 回液一类：追踪"水流回哪里"时顺着走；其余都是"从哪里来"，追踪时逆着走。 */
export const RETURN_MEDIA: readonly Medium[] = ['cwr', 'chr', 'secR'];

export type Sym =
  | 'tower' | 'hx' | 'pump' | 'cdu' | 'header' | 'main' | 'cab'
  | 'grid' | 'tx' | 'gen' | 'bus' | 'ups' | 'bat' | 'tie' | 'load' | 'inst';

export interface PNode {
  id: string; sym: Sym;
  /** 外接矩形（左上角 + 宽高）。连线的端点必须落在这个矩形上，单测里会查。 */
  x: number; y: number; w: number; h: number;
  /** 位号，例如 HM-1、P-101。 */
  tag: string;
  name: string;
  /** 对应的仿真部件编号；没有的是 3D 里只画了外形、仿真里没有单独建模的设备。 */
  comp?: string;
  desc?: string;
  /** 管道 / 母线类节点的介质（决定颜色）。 */
  m?: Medium;
  /** 状态分组：和连线共用一套通断条件。 */
  k?: string;
  /** 仪表：读哪个量、引线接到哪一点。 */
  inst?: { read: string; lead: [number, number] };
}
export interface PEdge {
  a: string; b: string; m: Medium;
  /** 折线的各个点，a 端在前。 */
  pts: [number, number][];
  /** 状态分组：同一个 k 的线一起通、一起断。 */
  k: string;
  /** 线上的阀门 / 断路器位置。 */
  marks?: [number, number][];
}
export interface Diagram { sys: 'cooling' | 'power'; pod: string; W: number; H: number; nodes: PNode[]; edges: PEdge[]; byId: Record<string, PNode> }

/** 机柜在一排里的位置 → 仿真部件编号。每排 10 个柜位，中间两个是互联柜（和 3D 的摆法一致）。 */
export function cabComp(pod: string, k: number, row: number, i: number): { comp: string; ic: boolean; label: string } {
  if (i === 4 || i === 5) { const n = row * 2 + (i - 4) + 1; return { comp: `ic_${pod}_${k}_${n}`, ic: true, label: `IC-${n}` }; }
  const n = row * 8 + (i < 4 ? i : i - 2) + 1;
  return { comp: `rack_${pod}_${k}_${n}`, ic: false, label: String(n).padStart(2, '0') };
}

const finish = (sys: Diagram['sys'], pod: string, W: number, H: number, nodes: PNode[], edges: PEdge[]): Diagram =>
  ({ sys, pod, W, H, nodes, edges, byId: Object.fromEntries(nodes.map((n) => [n.id, n])) });

const BLOCK_X = (k: number) => 60 + (k - 1) * 350;   // 四个超节点的块，从左到右
const CAB_X = (bx: number, i: number) => bx + 30 + i * 29;

/** 水力模块里的泵组数（2 用 1 备是假设），和仿真里的 N_HM 一致。 */
export const HM_SETS = 3;

/** 冷却系统流程图：冷却塔 → 冷却水集管 → 水力模块（冷却泵 → 板换 → 冷冻泵）→ 分 / 集水器 → CDU → 二次泵 → 每排主管 → 每柜支管。 */
export function coolingDiagram(pod: string): Diagram {
  const N: PNode[] = [], E: PEdge[] = [];
  const node = (n: PNode) => { N.push(n); return n; };
  const edge = (a: string, b: string, m: Medium, k: string, pts: [number, number][], marks?: [number, number][]) => E.push({ a, b, m, k, pts, marks });
  const HR = 484, HS = 524;   // 集水器（回）/ 分水器（供）的中心线

  // 屋面和 1F 的冷却水集管
  node({ id: 'cwrR', sym: 'header', x: 70, y: 122, w: 570, h: 6, tag: 'CWR', name: '屋面冷却水回水集管', m: 'cwr', k: 'riser', desc: '板换出来的热水在这里分到各台冷却塔' });
  node({ id: 'cwsR', sym: 'header', x: 70, y: 142, w: 570, h: 6, tag: 'CWS', name: '屋面冷却水供水集管', m: 'cws', k: 'riser', desc: '各台冷却塔的出水在这里汇合，经立管下到 1F 的水力模块' });
  node({ id: 'cwr1', sym: 'header', x: 70, y: 200, w: 570, h: 6, tag: 'CWR', name: '1F 冷却水回水集管', m: 'cwr', k: 'riser', desc: '各组板换冷却水侧的出水汇合，经立管上屋面' });
  node({ id: 'cws1', sym: 'header', x: 70, y: 220, w: 570, h: 6, tag: 'CWS', name: '1F 冷却水供水集管', m: 'cws', k: 'riser', desc: '屋面下来的冷却水分到各组冷却泵' });
  edge('cwr1', 'cwrR', 'cwr', 'riser', [[85, 203], [85, 125]]);
  edge('cwsR', 'cws1', 'cws', 'riser', [[100, 145], [100, 223]]);
  // 一次侧分 / 集水器
  node({ id: 'hdrR', sym: 'header', x: 60, y: HR - 4, w: 1380, h: 8, tag: 'CHR', name: '集水器（一次侧回水）', m: 'chr', k: 'loop', desc: '4 个 CDU 一次侧的回水汇到这里，再回各组板换' });
  node({ id: 'hdrS', sym: 'header', x: 60, y: HS - 4, w: 1380, h: 8, tag: 'CHS', name: '分水器（一次侧供水）', m: 'chs', k: 'loop', desc: `${HM_SETS} 组冷冻泵的出水汇到这里，再分到 4 个超节点的 CDU` });

  for (let i = 0; i < 4; i++) {
    const cx = 150 + i * 150, n = i + 1;
    node({ id: `ct${n}`, sym: 'tower', x: cx - 32, y: 40, w: 64, h: 54, tag: `CT-${n}`, name: `冷却塔 CT-${n}`, comp: `ct_${pod}_${n}` });
    edge('cwrR', `ct${n}`, 'cwr', `ct${n}`, [[cx - 12, 125], [cx - 12, 94]]);
    edge(`ct${n}`, 'cwsR', 'cws', `ct${n}`, [[cx + 12, 94], [cx + 12, 145]]);
  }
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
  node({ id: 'TT101', sym: 'inst', x: 1388, y: 548, w: 24, h: 24, tag: 'TT 101', name: '一次侧供水温度', inst: { read: 'tfws', lead: [1400, HS + 4] } });

  for (let k = 1; k <= 4; k++) {
    const bx = BLOCK_X(k), sec = `sec${k}`, prim = `prim${k}`;
    node({ id: `cdu${k}`, sym: 'cdu', x: bx + 30, y: 610, w: 120, h: 70, tag: `CDU-${k}`, name: `CDU ${pod}-${k}`, comp: `cdu_${pod}_${k}` });
    edge('hdrS', `cdu${k}`, 'chs', prim, [[bx + 60, HS], [bx + 60, 610]], [[bx + 60, 580]]);
    edge(`cdu${k}`, 'hdrR', 'chr', prim, [[bx + 100, 610], [bx + 100, HR]], [[bx + 100, 580]]);
    // 二次泵两台并联
    node({ id: `ts${k}`, sym: 'main', x: bx + 326, y: 643, w: 4, h: 179, tag: '', name: `超节点 ${pod}-${k} 二次侧供液立管`, m: 'secS', k: sec });
    node({ id: `tr${k}`, sym: 'main', x: bx + 10, y: 663, w: 4, h: 211, tag: '', name: `超节点 ${pod}-${k} 二次侧回液立管`, m: 'secR', k: sec });
    [628, 662].forEach((py, j) => {
      const id = `sp${k}_${j + 1}`;
      node({ id, sym: 'pump', x: bx + 194, y: py - 11, w: 22, h: 22, tag: `P-2${k}${j + 1}`, name: `CDU ${pod}-${k} 二次泵 ${j + 1}`, comp: `cdu_${pod}_${k}_p${j + 1}` });
      edge(`cdu${k}`, id, 'secS', sec, [[bx + 150, 645], [bx + 175, 645], [bx + 175, py], [bx + 194, py]]);
      edge(id, `ts${k}`, 'secS', sec, [[bx + 216, py], [bx + 240, py], [bx + 240, 645], [bx + 326, 645]]);
    });
    edge(`tr${k}`, `cdu${k}`, 'secR', sec, [[bx + 12, 665], [bx + 30, 665]]);
    node({ id: `FT${k}`, sym: 'inst', x: bx + 271, y: 606, w: 24, h: 24, tag: `FT 2${k}1`, name: `CDU ${pod}-${k} 二次侧流量`, inst: { read: `flow${k}`, lead: [bx + 283, 645] } });
    node({ id: `TI${k}`, sym: 'inst', x: bx + 48, y: 686, w: 24, h: 24, tag: `TI 2${k}2`, name: `超节点 ${pod}-${k} 最高 NPU 结温`, inst: { read: `temp${k}`, lead: [bx + 14, 698] } });
    for (let r = 0; r < 2; r++) {
      const yS = 720 + r * 100, yR = yS + 52;
      node({ id: `ms${k}_${r}`, sym: 'main', x: bx + 22, y: yS - 2, w: 304, h: 4, tag: '', name: `超节点 ${pod}-${k} 第 ${r + 1} 排供液主管`, m: 'secS', k: sec, desc: '在这一排机柜上方，每台柜接一根支管下来' });
      node({ id: `mr${k}_${r}`, sym: 'main', x: bx + 14, y: yR - 2, w: 304, h: 4, tag: '', name: `超节点 ${pod}-${k} 第 ${r + 1} 排回液主管`, m: 'secR', k: sec });
      edge(`ts${k}`, `ms${k}_${r}`, 'secS', sec, [[bx + 328, yS], [bx + 326, yS]]);
      edge(`mr${k}_${r}`, `tr${k}`, 'secR', sec, [[bx + 14, yR], [bx + 12, yR]]);
      for (let i = 0; i < 10; i++) {
        const x = CAB_X(bx, i), c = cabComp(pod, k, r, i), id = `cab${k}_${r}_${i}`;
        node({ id, sym: 'cab', x, y: yS + 12, w: 24, h: 28, tag: c.label, name: c.ic ? `互联柜 ${pod}-${k} ${c.label}` : `计算柜 ${pod}-${k}-${c.label}`, comp: c.comp });
        edge(`ms${k}_${r}`, id, 'secS', sec, [[x + 8, yS], [x + 8, yS + 12]]);
        edge(id, `mr${k}_${r}`, 'secR', sec, [[x + 16, yS + 40], [x + 16, yR]]);
      }
    }
  }
  return finish('cooling', pod, 1500, 900, N, E);
}

/**
 * 供电单线图：110kV → 10kV（市电 / 柴发二选一）→ 每个超节点一个供电单元：TX-A / TX-B → UPS-A / UPS-B（各带电池柜）→ A / B 配电母线 → 每排小母线 → 每柜两路。
 * 节点编号带超节点序号：txA1、upsB3、batA2、bwB4……
 */
export function powerDiagram(pod: string): Diagram {
  const N: PNode[] = [], E: PEdge[] = [];
  const node = (n: PNode) => { N.push(n); return n; };
  const edge = (a: string, b: string, m: Medium, k: string, pts: [number, number][], marks?: [number, number][]) => E.push({ a, b, m, k, pts, marks });

  node({ id: 'grid', sym: 'grid', x: 250, y: 20, w: 100, h: 30, tag: '110kV', name: '110kV 进线（两回）', comp: 'utility' });
  node({ id: 'hvbus', sym: 'bus', x: 150, y: 70, w: 300, h: 6, tag: '', name: '110kV 母线', m: 'hv', k: 'grid' });
  node({ id: 'ubus', sym: 'bus', x: 150, y: 190, w: 300, h: 6, tag: '', name: '10kV 市电进线段', m: 'mv', k: 'grid' });
  edge('grid', 'hvbus', 'hv', 'grid', [[300, 50], [300, 70]]);
  [200, 300, 400].forEach((cx, j) => {
    node({ id: `mt${j + 1}`, sym: 'tx', x: cx - 18, y: 100, w: 36, h: 56, tag: `${j + 1}# 主变`, name: `${j + 1} 号主变（110 / 10kV）`, comp: 'utility', desc: '仿真里三台主变和进线合成一个"市电"部件，没有分开建模' });
    edge('hvbus', `mt${j + 1}`, 'hv', 'grid', [[cx, 76], [cx, 100]]);
    edge(`mt${j + 1}`, 'ubus', 'mv', 'grid', [[cx, 156], [cx, 190]], [[cx, 173]]);
  });
  node({ id: 'gbus', sym: 'bus', x: 720, y: 190, w: 410, h: 6, tag: '', name: '10kV 柴发并机母线', m: 'gen', k: 'genAny' });
  for (let i = 0; i < 4; i++) {
    const cx = 760 + i * 110;
    node({ id: `g${i + 1}`, sym: 'gen', x: cx - 20, y: 100, w: 40, h: 40, tag: `G${i + 1}`, name: `柴发并机组 G${i + 1}（12 台）`, comp: `gen${i + 1}` });
    edge(`g${i + 1}`, 'gbus', 'gen', `gen${i + 1}`, [[cx, 140], [cx, 190]], [[cx, 165]]);
  }
  node({ id: 'mv', sym: 'bus', x: 120, y: 270, w: 1260, h: 8, tag: '10kV', name: '中压配电 / ATS', comp: 'mv', m: 'mv', k: 'mv' });
  edge('ubus', 'mv', 'mv', 'srcU', [[300, 196], [300, 270]], [[300, 235]]);
  edge('gbus', 'mv', 'gen', 'srcG', [[925, 196], [925, 270]], [[925, 235]]);
  // 冷源 UPS 和其余 POD：画在中压母线上方的空处，从母线向上引出
  node({ id: 'aux', sym: 'load', x: 478, y: 206, w: 104, h: 36, tag: '', name: '冷源 UPS', k: 'aux', desc: '图纸上冷却塔、水力模块的水泵、CDU（图纸叫 TMU）接在冷源 UPS 的输出上：中压失电时冷源不停，靠冷源 UPS 的电池撑到柴发带载；电池放空（仿真里取约 10 分钟，假设）以后冷源才停。仿真里它不是一个可以注入故障的部件，只有一个全园区共用的电量' });
  edge('mv', 'aux', 'aux', 'mv', [[530, 270], [530, 242]], [[530, 256]]);
  node({ id: 'others', sym: 'load', x: 594, y: 206, w: 104, h: 36, tag: '', name: '其余 15 个 POD', k: 'mv', desc: '每个 POD 都是同样的 4 个供电单元，换 POD 看用左上角的选择' });
  edge('mv', 'others', 'mv', 'mv', [[646, 270], [646, 242]], [[646, 256]]);

  // 每个超节点一个供电单元（图纸：2 台 3150kVA 变压器，每侧 5 台 600kVA UPS 各带一个电池柜，5000A 配电母线）
  for (let k = 1; k <= 4; k++) {
    const bx = BLOCK_X(k), sn = `${pod}-${k}`;
    for (const S of ['A', 'B'] as const) {
      const isA = S === 'A', x = bx + (isA ? 107 : 233), yb = isA ? 510 : 530, o = `out${S}${k}`, tx = isA ? bx + 12 : bx + 328;
      node({ id: `tx${S}${k}`, sym: 'tx', x: x - 18, y: 318, w: 36, h: 56, tag: `TX-${S}`, name: `超节点 ${sn} 变压器 TX-${S}（10 / 0.4kV，3150kVA）`, comp: `tx_${pod}_${k}_${S}` });
      edge('mv', `tx${S}${k}`, S, 'mv', [[x, 278], [x, 318]], [[x, 298]]);
      node({ id: `ups${S}${k}`, sym: 'ups', x: x - 55, y: 420, w: 110, h: 56, tag: `UPS-${S}`, name: `超节点 ${sn} UPS-${S}（5 × 600kVA 并联）`, comp: `ups_${pod}_${k}_${S}`, desc: '图纸上一侧是 5 台 600kVA UPS 并联，仿真里合成一个部件、容量按 3000 kW 算（kVA 按 kW 算、5 台全用是假设）' });
      edge(`tx${S}${k}`, `ups${S}${k}`, S, `in${S}${k}`, [[x, 374], [x, 420]], [[x, 402]]);
      node({ id: `bat${S}${k}`, sym: 'bat', x: isA ? bx + 2 : bx + 294, y: 430, w: 44, h: 36, tag: `BAT-${S}`, name: `超节点 ${sn} 电池柜 ${S}（屋面电池间）`, comp: `bat_${pod}_${k}_${S}`, desc: '图纸上每台 UPS 带一个电池柜，这里一侧 5 个合成一个画；备电时间图纸上没有，仿真里取 10 分钟（假设）' });
      edge(`bat${S}${k}`, `ups${S}${k}`, 'bat', `bat${S}${k}`, isA ? [[bx + 46, 448], [x - 55, 448]] : [[bx + 294, 448], [x + 55, 448]]);
      node({ id: `bw${S}${k}`, sym: 'bus', x: isA ? bx + 10 : bx + 140, y: yb - 3, w: 190, h: 6, tag: '', name: `超节点 ${sn} ${S} 路配电母线`, m: S, k: o, desc: '图纸上标 5000A 配电母线；仿真里没有单独的故障模式' });
      edge(`ups${S}${k}`, `bw${S}${k}`, S, o, [[x, 476], [x, yb]], [[x, 492]]);
      for (let r = 0; r < 2; r++) {
        const yA = 600 + r * 100, y = isA ? yA : yA + 52;
        node({ id: `rb${S}${k}_${r}`, sym: 'main', x: bx + 22, y: y - 2, w: 296, h: 4, tag: '', name: `超节点 ${sn} 第 ${r + 1} 排 ${S} 路小母线`, m: S, k: o, desc: '在这一排机柜上方，每台柜一根下引线落到柜顶母排' });
        edge(`bw${S}${k}`, `rb${S}${k}_${r}`, S, o, [[tx, yb], [tx, y], [isA ? bx + 22 : bx + 318, y]]);
        for (let i = 0; i < 10; i++) {
          const cx = CAB_X(bx, i), id = `cab${k}_${r}_${i}`;
          if (isA) { const c = cabComp(pod, k, r, i); node({ id, sym: 'cab', x: cx, y: yA + 12, w: 24, h: 28, tag: c.label, name: c.ic ? `互联柜 ${pod}-${k} ${c.label}` : `计算柜 ${pod}-${k}-${c.label}`, comp: c.comp }); }
          edge(`rb${S}${k}_${r}`, id, S, o, isA ? [[cx + 8, yA], [cx + 8, yA + 12]] : [[cx + 16, y], [cx + 16, yA + 40]]);
        }
      }
    }
    // 低压母联：图纸上 A、B 两台变压器的低压侧之间有一台，标"电气联锁"。仿真里没有建模，所以这里不接线、不参与追踪，只画出位置
    node({ id: `tie${k}`, sym: 'tie', x: bx + 107, y: 384, w: 126, h: 12, tag: '母联', name: `超节点 ${sn} 低压母联（电气联锁）`, desc: '图纸上 TX-A、TX-B 的低压侧之间有一台母联开关，标"电气联锁"。正常分闸；一台变压器退出时怎么合、带多少负载图上没有写。仿真里没有建模：它的状态不会变，也不能注入故障' });
  }
  return finish('power', pod, 1500, 790, N, E);
}

export interface SegState { on: boolean; tone?: 'bad' | 'warm' }
/** 每个状态分组此刻通不通。sim 只读。供电的分组带超节点序号：inA1、batB3、outA2…… */
export function plantState(sim: any, pod: string): Record<string, SegState> {
  const c = sim.comps, P = sim.pods[pod], s: Record<string, SegState> = {}, g2 = sim.gen === 'gen2';
  // 冷却。当前一代没有蓄冷罐：水力模块的泵组全停，一次侧就不流了。（下一代的仿真里 chillers 是补冷冷机，平时不开，一次侧照常流）
  for (let i = 0; i < HM_SETS; i++) s[`ch${i + 1}`] = { on: P.chillers[i]?.mode === 'running' };
  P.towers.forEach((ct: any, i: number) => { s[`ct${i + 1}`] = { on: ct.mode === 'running' }; });
  s.riser = { on: (g2 || P.nCH > 0) && P.nCT > 0 };
  const prim = g2 ? P.nCT > 0 || P.tfws < 45 : P.nCH > 0;
  s.loop = { on: prim, tone: P.tfws > 30 ? 'warm' : undefined };
  P.sns.forEach((sn: any) => {
    s[`prim${sn.k}`] = { on: prim, tone: P.tfws > 30 ? 'warm' : undefined };
    s[`sec${sn.k}`] = { on: sn.cdu.flow > 0.08, tone: sn.temp > 85 ? 'bad' : undefined };
  });
  // 供电
  s.grid = { on: !c.utility.fault };
  s.srcU = { on: c.mv.source === 'utility' };
  s.srcG = { on: c.mv.source === 'gen' };
  sim.gens.forEach((g: any, i: number) => { s[`gen${i + 1}`] = { on: g.mode === 'running' }; });
  s.genAny = { on: sim.gens.some((g: any) => g.mode === 'running') };
  s.mv = { on: !!c.mv.live };
  // 冷源 UPS：中压有电，或者电池还没放空
  s.aux = { on: !!c.mv.live || (!g2 && sim.coolSoc > 0) };
  for (const sn of P.sns) for (const u of sn.upss ?? []) {
    const tx = sn.txs?.[u.side], id = `${u.side}${sn.k}`;
    s[`in${id}`] = { on: !!tx?.live && (u.mode === 'online' || u.mode === 'bypass') };
    s[`bat${id}`] = { on: u.mode === 'battery' };
    s[`out${id}`] = u.mode === 'unstable' ? { on: true, tone: 'bad' } : { on: !!u.feedOK };
  }
  return s;
}

/** 仪表读数。 */
export function plantReadings(sim: any, pod: string): Record<string, string> {
  const P = sim.pods[pod], r: Record<string, string> = { tfws: `${P.tfws.toFixed(1)}°C` };
  P.sns.forEach((sn: any) => { r[`flow${sn.k}`] = `${Math.round(sn.cdu.flow * 100)}%`; r[`temp${sn.k}`] = `${sn.temp.toFixed(0)}°C`; });
  return r;
}

/**
 * 从一个设备出发把上下游找出来：返回相关连线的下标和相关节点。
 * up：它的水 / 电从哪里来（逆着供给方向一直找到源头）；down：它供给谁；ret：回水沿哪条路回到冷源。
 */
export function trace(d: Diagram, id: string): { edges: Set<number>; nodes: Set<string>; sources: string[]; loads: string[] } {
  const isRet = (m: Medium) => RETURN_MEDIA.includes(m);
  const edges = new Set<number>(), nodes = new Set<string>([id]);
  const walk = (start: string[], fwd: boolean, ret: boolean) => {
    const seen = new Set(start), q = [...start];
    while (q.length) {
      const n = q.shift()!;
      d.edges.forEach((e, i) => {
        if (isRet(e.m) !== ret || (fwd ? e.a : e.b) !== n) return;
        edges.add(i);
        const o = fwd ? e.b : e.a;
        if (!seen.has(o)) { seen.add(o); nodes.add(o); q.push(o); }
      });
    }
    return seen;
  };
  const up = walk([id], false, false), down = walk([id], true, false);
  walk([...new Set([...up, ...down])], true, true);
  const hasIn = new Set(d.edges.filter((e) => !isRet(e.m)).map((e) => e.b)), hasOut = new Set(d.edges.filter((e) => !isRet(e.m)).map((e) => e.a));
  return { edges, nodes, sources: [...up].filter((n) => !hasIn.has(n)), loads: [...down].filter((n) => !hasOut.has(n) && n !== id) };
}
