// 设施系统图的模型：一个 POD 的冷却系统流程图（P&ID）和供电单线图（SLD）。
// 这里只有"图"：有哪些设备、每根管 / 每条线从哪接到哪、走哪些折点，以及仿真状态下每一段通不通。
// 画法在 views/workbench/PlantTab.tsx。图里的设备和 3D 里的是同一批（comp 就是仿真部件编号），
// 每一段的通断条件和 3D 管线上粒子的条件一致（见 views/twin3d/site.js），所以两边看到的是同一个状态。
// 这是示意性的系统图，不是施工图：管径、阀门数量、开关柜回路数都没有按工程设计展开。
/* eslint-disable @typescript-eslint/no-explicit-any */

export type Medium =
  | 'cws' | 'cwr'      // 冷却水：塔出水（去冷凝器）/ 冷凝器出水（回塔）
  | 'chs' | 'chr'      // 一次侧冷冻水：供 / 回
  | 'secS' | 'secR'    // 二次侧冷却液：供 / 回
  | 'hv' | 'mv' | 'gen' | 'aux'   // 110kV、10kV、柴发、冷站动力
  | 'A' | 'B' | 'bat';            // 低压 A 路 / B 路、锂电直流
/** 回水 / 回液一类：追踪"水流回哪里"时顺着走；其余都是"从哪里来"，追踪时逆着走。 */
export const RETURN_MEDIA: readonly Medium[] = ['cwr', 'chr', 'secR'];

export type Sym =
  | 'tower' | 'chiller' | 'pump' | 'tank' | 'cdu' | 'header' | 'main' | 'cab'
  | 'grid' | 'tx' | 'gen' | 'bus' | 'ups' | 'bat' | 'panel' | 'tap' | 'load' | 'inst';

export interface PNode {
  id: string; sym: Sym;
  /** 外接矩形（左上角 + 宽高）。连线的端点必须落在这个矩形上，单测里会查。 */
  x: number; y: number; w: number; h: number;
  /** 位号，例如 CH-1、P-101。 */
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

/** 冷却系统流程图：冷却塔 → 冷机 → 一次泵 → 分 / 集水器 → CDU → 二次泵 → 每排主管 → 每柜支管。 */
export function coolingDiagram(pod: string): Diagram {
  const N: PNode[] = [], E: PEdge[] = [];
  const node = (n: PNode) => { N.push(n); return n; };
  const edge = (a: string, b: string, m: Medium, k: string, pts: [number, number][], marks?: [number, number][]) => E.push({ a, b, m, k, pts, marks });
  const HR = 484, HS = 524;   // 集水器（回）/ 分水器（供）的中心线

  // 屋面和 1F 的冷却水集管
  node({ id: 'cwrR', sym: 'header', x: 70, y: 122, w: 570, h: 6, tag: 'CWR', name: '屋面冷却水回水集管', m: 'cwr', k: 'riser', desc: '冷凝器出来的热水在这里分到各台冷却塔' });
  node({ id: 'cwsR', sym: 'header', x: 70, y: 142, w: 570, h: 6, tag: 'CWS', name: '屋面冷却水供水集管', m: 'cws', k: 'riser', desc: '各台冷却塔的出水在这里汇合，经立管下到 1F' });
  node({ id: 'cwr1', sym: 'header', x: 70, y: 200, w: 570, h: 6, tag: 'CWR', name: '1F 冷却水回水集管', m: 'cwr', k: 'riser', desc: '各台冷机冷凝器的出水汇合，经立管上屋面' });
  node({ id: 'cws1', sym: 'header', x: 70, y: 220, w: 570, h: 6, tag: 'CWS', name: '1F 冷却水供水集管', m: 'cws', k: 'riser', desc: '屋面下来的冷却水分到各台冷机的冷凝器' });
  edge('cwr1', 'cwrR', 'cwr', 'riser', [[85, 203], [85, 125]]);
  edge('cwsR', 'cws1', 'cws', 'riser', [[100, 145], [100, 223]]);
  // 一次侧分 / 集水器
  node({ id: 'hdrR', sym: 'header', x: 60, y: HR - 4, w: 1380, h: 8, tag: 'CHR', name: '集水器（一次侧回水）', m: 'chr', k: 'loop', desc: '4 个 CDU 一次侧的回水汇到这里，再回各台冷机的蒸发器' });
  node({ id: 'hdrS', sym: 'header', x: 60, y: HS - 4, w: 1380, h: 8, tag: 'CHS', name: '分水器（一次侧供水）', m: 'chs', k: 'loop', desc: '4 台一次泵的出水汇到这里，再分到 4 个超节点的 CDU' });

  for (let i = 0; i < 4; i++) {
    const cx = 150 + i * 150, n = i + 1;
    node({ id: `ct${n}`, sym: 'tower', x: cx - 32, y: 40, w: 64, h: 54, tag: `CT-${n}`, name: `冷却塔 CT-${n}`, comp: `ct_${pod}_${n}` });
    edge('cwrR', `ct${n}`, 'cwr', `ct${n}`, [[cx - 12, 125], [cx - 12, 94]]);
    edge(`ct${n}`, 'cwsR', 'cws', `ct${n}`, [[cx + 12, 94], [cx + 12, 145]]);
    node({ id: `ch${n}`, sym: 'chiller', x: cx - 45, y: 260, w: 90, h: 90, tag: `CH-${n}`, name: `冷水机组 CH-${n}`, comp: `ch_${pod}_${n}` });
    edge('cws1', `ch${n}`, 'cws', `ch${n}`, [[cx - 20, 223], [cx - 20, 260]]);
    edge(`ch${n}`, 'cwr1', 'cwr', `ch${n}`, [[cx + 20, 260], [cx + 20, 203]]);
    node({ id: `pp${n}`, sym: 'pump', x: cx - 32, y: 400, w: 24, h: 24, tag: `P-10${n}`, name: `一次泵 ${n}`, k: `ch${n}`, desc: `冷冻水一次侧循环泵，和 ${n} 号冷机串联；仿真里它跟冷机同启同停，没有单独的故障模式` });
    edge(`ch${n}`, `pp${n}`, 'chs', `ch${n}`, [[cx - 20, 350], [cx - 20, 400]]);
    edge(`pp${n}`, 'hdrS', 'chs', `ch${n}`, [[cx - 20, 424], [cx - 20, HS]], [[cx - 20, 452]]);
    edge('hdrR', `ch${n}`, 'chr', `ch${n}`, [[cx + 20, HR], [cx + 20, 350]], [[cx + 20, 452]]);
  }
  // 蓄冷罐：并在分 / 集水器上
  node({ id: 'tes', sym: 'tank', x: 760, y: 300, w: 70, h: 130, tag: 'TES', name: '蓄冷罐', k: 'tank', desc: '冷站失电或冷机全停时放冷，维持一次侧供水；仿真里它折算在一次侧水系统的热容里' });
  edge('tes', 'hdrS', 'chs', 'tank', [[780, 430], [780, HS]]);
  edge('hdrR', 'tes', 'chr', 'tank', [[810, HR], [810, 430]]);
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

/** 供电单线图：110kV → 10kV（市电 / 柴发二选一）→ A / B 变压器 → UPS（锂电）→ A / B 母线槽 → 每排小母线 → 每柜两路。 */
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
  node({ id: 'aux', sym: 'load', x: 800, y: 330, w: 110, h: 40, tag: '', name: '冷站动力配电', k: 'mv', desc: '冷机、冷却塔、一次泵由中压母线直接带，不经过 UPS：中压失电时冷站停机，靠蓄冷罐撑到柴发带载。仿真里没有单独的部件' });
  edge('mv', 'aux', 'aux', 'mv', [[855, 278], [855, 330]], [[855, 304]]);
  node({ id: 'others', sym: 'load', x: 1262, y: 330, w: 110, h: 40, tag: '', name: '其余 15 个 POD', k: 'mv', desc: '每个 POD 都是同样的 A / B 两路，换 POD 看用左上角的选择' });
  edge('mv', 'others', 'mv', 'mv', [[1317, 278], [1317, 330]], [[1317, 304]]);

  for (const S of ['A', 'B'] as const) {
    const x = S === 'A' ? 400 : 1100, isA = S === 'A', yb = isA ? 603 : 627;
    node({ id: `tx${S}`, sym: 'tx', x: x - 18, y: 330, w: 36, h: 56, tag: `TX-${S}`, name: `变压器 TX-${S}（10 / 0.4kV）`, comp: `tx_${pod}_${S}` });
    edge('mv', `tx${S}`, S, 'mv', [[x, 278], [x, 330]], [[x, 304]]);
    node({ id: `ups${S}`, sym: 'ups', x: x - 60, y: 440, w: 120, h: 60, tag: `UPS-${S}`, name: `UPS-${S}（3 × 2.4MW）`, comp: `ups_${pod}_${S}` });
    edge(`tx${S}`, `ups${S}`, S, `in${S}`, [[x, 386], [x, 440]], [[x, 413]]);
    node({ id: `bat${S}`, sym: 'bat', x: isA ? x - 200 : x + 120, y: 450, w: 80, h: 40, tag: `BAT-${S}`, name: `屋面锂电 ${S}`, comp: `bat_${pod}_${S}` });
    edge(`bat${S}`, `ups${S}`, 'bat', `bat${S}`, isA ? [[x - 120, 470], [x - 60, 470]] : [[x + 120, 470], [x + 60, 470]]);
    node({ id: `lv${S}`, sym: 'panel', x: x - 40, y: 540, w: 80, h: 26, tag: `LV-${S}`, name: `低压配电柜 ${S}`, k: `out${S}`, desc: `${S} 路 0.4kV 配电；仿真里没有单独的故障模式` });
    edge(`ups${S}`, `lv${S}`, S, `out${S}`, [[x, 500], [x, 540]], [[x, 520]]);
    node({ id: `bw${S}`, sym: 'bus', x: 60, y: yb - 3, w: 1380, h: 6, tag: `${S} 母线槽`, name: `2F ${S} 路母线槽`, m: S, k: `out${S}`, desc: '沿 POD 通长，每个超节点一个插接箱' });
    edge(`lv${S}`, `bw${S}`, S, `out${S}`, [[x, 566], [x, yb]]);
    for (let k = 1; k <= 4; k++) {
      const bx = BLOCK_X(k), tx = isA ? bx + 12 : bx + 328;
      node({ id: `tap${S}${k}`, sym: 'tap', x: tx - 7, y: yb - 6, w: 14, h: 12, tag: '', name: `超节点 ${pod}-${k} ${S} 路插接箱`, k: `out${S}` });
      edge(`bw${S}`, `tap${S}${k}`, S, `out${S}`, [[tx, yb], [tx, yb + 2]]);
      for (let r = 0; r < 2; r++) {
        const yA = 670 + r * 100, y = isA ? yA : yA + 52;
        node({ id: `rb${S}${k}_${r}`, sym: 'main', x: bx + 22, y: y - 2, w: 296, h: 4, tag: '', name: `超节点 ${pod}-${k} 第 ${r + 1} 排 ${S} 路小母线`, m: S, k: `out${S}`, desc: '在这一排机柜上方，每台柜一根下引线落到柜顶母排' });
        edge(`tap${S}${k}`, `rb${S}${k}_${r}`, S, `out${S}`, [[tx, yb + 6], [tx, y], [isA ? bx + 22 : bx + 318, y]]);
        for (let i = 0; i < 10; i++) {
          const cx = CAB_X(bx, i), id = `cab${k}_${r}_${i}`;
          if (isA) { const c = cabComp(pod, k, r, i); node({ id, sym: 'cab', x: cx, y: yA + 12, w: 24, h: 28, tag: c.label, name: c.ic ? `互联柜 ${pod}-${k} ${c.label}` : `计算柜 ${pod}-${k}-${c.label}`, comp: c.comp }); }
          edge(`rb${S}${k}_${r}`, id, S, `out${S}`, isA ? [[cx + 8, yA], [cx + 8, yA + 12]] : [[cx + 16, y], [cx + 16, yA + 40]]);
        }
      }
    }
  }
  return finish('power', pod, 1500, 860, N, E);
}

export interface SegState { on: boolean; tone?: 'bad' | 'warm' }
/** 每个状态分组此刻通不通。条件和 3D 管线上粒子的条件一致。sim 只读。 */
export function plantState(sim: any, pod: string): Record<string, SegState> {
  const c = sim.comps, P = sim.pods[pod], s: Record<string, SegState> = {};
  // 冷却
  P.chillers.forEach((ch: any, i: number) => { s[`ch${i + 1}`] = { on: ch.mode === 'running' }; });
  P.towers.forEach((ct: any, i: number) => { s[`ct${i + 1}`] = { on: ct.mode === 'running' }; });
  s.riser = { on: P.nCH > 0 && P.nCT > 0 };
  s.tank = { on: P.nCH === 0 && P.tfws < 45 };
  const prim = P.nCH > 0 || P.tfws < 45;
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
  for (const u of P.upss) {
    const tx = P.txs[u.side];
    s[`in${u.side}`] = { on: !!tx.live && (u.mode === 'online' || u.mode === 'bypass') };
    s[`bat${u.side}`] = { on: u.mode === 'battery' };
    s[`out${u.side}`] = u.mode === 'unstable' ? { on: true, tone: 'bad' } : { on: !!u.feedOK };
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
