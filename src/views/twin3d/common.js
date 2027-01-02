// 3D 场景公共部分：布局常量、配色、几何小工具、各类设备的外形定义
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { LAYOUT } from '../../sim/layout.js';

export const LED_OK = 0x86d1a4;   // 设备正常时指示灯用柔和的绿，不抢画面
export const STATUS_COLOR = { ok: 0x35b56a, warn: 0xf5a020, fault: 0xe5383b, standby: 0x8fa0b3, active: 0x2f8cf0, off: 0x596370 };

// 3D 支持两种园区布局（和仿真一致，见 src/sim/layout.js）：
//  - pod ：一栋楼三排，每排 4 个 POD，每个 POD 4 个超节点。3D 里能单独剖开的体块（“根”）是楼的一排。
//  - wuhu：按华为公开图纸。1 号楼 4 个象限（2 × 2），每个象限 13 个超节点。能单独剖开的体块是一个象限；“楼”这一级是整栋 1 号楼。
// 尺寸都是示意，不按图纸比例；相对位置和数量按图纸。
export const WUHU = LAYOUT === 'wuhu';
export const PITCH = WUHU ? 64 : 30;              // 一个冷源分区（POD / 象限）的开间
export const HALF_D = WUHU ? 14 : 12;             // 分区进深的一半
export const NPB = WUHU ? 1 : 4;                  // 一个体块里并排几个分区
export const B_HALF = (NPB * PITCH) / 2;
/** 只画外观的机房楼（2 号楼和其余组团）沿用 POD 布局的体量，两种布局下园区总图一样。 */
export const LOOK = { PITCH: 30, HALF_D: 12, NPB: 4, B_HALF: 60 };
export const FLOOR_Y = [0.4, 7.4, 14.4, 21.4];    // 1F / 2F / 3F / 屋面 的楼面标高
export const GAP = 7.5;                           // 剖面模式下每层额外拉开的高度
export const DC_X = [0, 160];
// 体块（根）：x / z / rot = 在园区里的位置；mx = 内部布置是否左右镜像（−1 镜像）；ps = 俯视平铺时楼层往哪边排（1 往北，−1 往南）；
// hideFor = 进到这些体块里看时，挡在前面的这个体块整个隐去
const POD_ROOTS = [
  { id: '1', dc: '1', name: '1 号楼 · 南排', pods: ['1', '2', '3', '4'], x: DC_X[0], z: 54, rot: 0, mx: 1, ps: 1, hideFor: ['2'], west: true },
  { id: '2', dc: '1', name: '1 号楼 · 中排', pods: ['5', '6', '7', '8'], x: DC_X[0], z: 0, rot: 0, mx: 1, ps: 1, west: true },
  { id: '3', dc: '1', name: '1 号楼 · 北排', pods: ['9', '10', '11', '12'], x: DC_X[0], z: -54, rot: Math.PI, mx: 1, ps: 1, west: true },
  { id: '4', dc: '2', name: '2 号楼 · 南排', pods: ['13', '14', '15', '16'], x: DC_X[1], z: 54, rot: 0, mx: 1, ps: 1, west: true }];
// 图纸布局：象限 1、2 在南（西、东），3、4 在北。东边两个象限左右镜像，水力模块间、风墙间、冷却塔都在外侧，和图纸的对称关系一致
const QUAD_X = PITCH / 2 + 3, QUAD_Z = 52;
const QUAD_ROOTS = [
  { id: '1', dc: '1', name: '象限 1', pods: ['1'], x: -QUAD_X, z: QUAD_Z, rot: 0, mx: 1, ps: -1, hideFor: ['3'], west: true, front: true },
  { id: '2', dc: '1', name: '象限 2', pods: ['2'], x: QUAD_X, z: QUAD_Z, rot: 0, mx: -1, ps: -1, hideFor: ['4'], front: true },
  { id: '3', dc: '1', name: '象限 3', pods: ['3'], x: -QUAD_X, z: -QUAD_Z, rot: 0, mx: 1, ps: 1, west: true },
  { id: '4', dc: '1', name: '象限 4', pods: ['4'], x: QUAD_X, z: -QUAD_Z, rot: 0, mx: -1, ps: 1 }];
export const ROOTS = WUHU ? QUAD_ROOTS : POD_ROOTS;
// 层级里“楼”这一级：pod 布局是楼的一排（一个体块）；wuhu 布局是整栋 1 号楼（四个体块）
export const WINGS = WUHU ? [{ id: '1', dc: '1', name: '1 号楼', pods: ['1', '2', '3', '4'], roots: ['1', '2', '3', '4'] }] : POD_ROOTS.map((r) => ({ ...r, roots: [r.id] }));
export const wingOf = (p) => (WUHU ? '1' : String(Math.ceil(+p / 4)));
/** 分区在哪个体块里。 */
export const rootIdOf = (p) => (WUHU ? String(p) : wingOf(p));
const ROOT_OF = Object.fromEntries(ROOTS.flatMap((r) => r.pods.map((p) => [p, r])));
export const podLX = (p) => (WUHU ? 0 : (((+p - 1) % 4) - 1.5) * PITCH);         // 分区在体块内的局部 x
export const SN_POS = { 1: [-6.4, 5.6], 2: [6.4, 5.6], 3: [-6.4, -5.6], 4: [6.4, -5.6] };   // pod 布局：超节点在 POD 内的位置 [x, z]
// wuhu 布局：象限里 5 列 × 3 行的格子（未镜像的坐标，外侧在 −x）。超节点 1–4 在前排、5–8 在中排、9–13 在后排，正好是三个中压组；
// 前排、中排内侧各空一格：2F 放存储 / 管理柜，3F 是中压室，1F 放冷源 UPS。外侧 9 米一条：1F 水力模块间、2F 风墙间、屋面冷却塔
export const Q = { X0: -17.6, DX: 10.8, ROW_Z: [8.6, 0, -8.6], SN_DX: 1.8, SPARE_X: -17.6 + 4 * 10.8 };
export const quadCell = (k) => { const r = k <= 4 ? 0 : k <= 8 ? 1 : 2, c = k - [1, 5, 9][r]; return { r, c, x: Q.X0 + c * Q.DX, z: Q.ROW_Z[r] }; };
/** 超节点中心在体块内的局部坐标 [x, z]。 */
export const snLocal = (p, k) => { if (!WUHU) return [podLX(p) + SN_POS[k][0], SN_POS[k][1]]; const q = quadCell(k); return [ROOT_OF[p].mx * (q.x + Q.SN_DX), q.z]; };
/** 超节点的列头（TMU / 二次侧立管、3F 的变压器）在它的哪一侧：+1 = +x。 */
export const snSide = (p, k) => (WUHU ? -ROOT_OF[p].mx : Math.sign(SN_POS[k][0]));
/** 后排超节点的标签抬高一些，不被前排的压住。 */
export const snRaise = (k) => (WUHU ? quadCell(k).r * 1.7 : k > 2 ? 2.6 : 0);
/** 超节点所在的中压组（分区内的序号，从 1 起）：wuhu 每象限 3 组（1–4、5–8、9–13），pod 每个 POD 1 组。 */
export const mvGroupOf = (k) => (WUHU ? quadCell(k).r + 1 : 1);
// 机柜的真实尺寸取自昇腾官网规格：计算柜和灵衢互联柜都是 600 × 2250 × 1400 mm（宽 × 高 × 深）。
// 机柜模型是按 0.8 × 2.6 × 1.5（存储 / 管理柜深 1.3）建的，摆放时按下面的比例缩到真实尺寸；存储和管理柜按通用的 600 × 2250 × 1200 机柜。
export const CAB_SCALE = { rack: [0.75, 2.25 / 2.6, 1.4 / 1.5], ic: [0.75, 2.25 / 2.6, 1.4 / 1.5], sto: [0.75, 2.25 / 2.6, 1.2 / 1.3], mgmt: [0.75, 2.25 / 2.6, 1.2 / 1.3] };
export const CAB_H = 2.25;                        // 机柜高度
// 并柜间距 0.63 米（柜宽 0.6 加并柜缝）；两排面对面，正面之间是 1.2 米的通道：排中心到通道中线 = 0.6 + 0.7
export const RACK_PITCH = 0.63, ROW_Z = 1.3;

export const C_FEED_A = 0xf5b400, C_FEED_B = 0x8f62f5, C_SRC = 0xf0c85a;
export const C_SUPPLY = 0x16b2f2, C_RETURN = 0xf5782a, C_CW = 0x2bbd84, C_RED = 0xe5383b;
export const MODE_SHORT = { standby: '备用', starting: '启动中', running: '运行', cooldown: '停机中', fault: '故障', nopower: '失电' };
export const DIR_CAMPUS = new THREE.Vector3(0.42, 0.8, 1).normalize();
export const DIR_IN = new THREE.Vector3(0.32, 0.5, 1).normalize();
export const DIR_SN = new THREE.Vector3(0.3, 0.62, 1).normalize();
export const LEVELS = ['campus', 'building', 'pod', 'sn', 'rack'];

export const _m = new THREE.Matrix4(), _e = new THREE.Euler(), _q = new THREE.Quaternion(), _qI = new THREE.Quaternion();
export const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _v = new THREE.Vector3();
export const _one = new THREE.Vector3(1, 1, 1), UP = new THREE.Vector3(0, 1, 0);
export const _c = new THREE.Color(), _c2 = new THREE.Color();
export const clamp01 = (v) => Math.max(0, Math.min(1, v));
export const mix = (a, b, k) => _c.setHex(a).lerp(_c2.setHex(b), k).getHex();
export const smooth = (k) => k * k * k * (k * (6 * k - 15) + 10);   // 五次缓动：起步和收尾都很轻
export const pctS = (v) => `${Math.round(v * 100)}%`;

// 几何体小工具：y 为底面标高
export const gBox = (w, h, d, x = 0, y = 0, z = 0) => new THREE.BoxGeometry(w, h, d).translate(x, y + h / 2, z);
export const gCyl = (r, h, x = 0, y = 0, z = 0, seg = 14, rt = r) => new THREE.CylinderGeometry(rt, r, h, seg).translate(x, y + h / 2, z);
export const gCylZ = (r, len, x, y, z, seg = 12) => new THREE.CylinderGeometry(r, r, len, seg).rotateX(Math.PI / 2).translate(x, y, z);
export const mg = (list) => mergeGeometries(list);
export const gCylX = (r, len, x, y, z, seg = 12) => new THREE.CylinderGeometry(r, r, len, seg).rotateZ(Math.PI / 2).translate(x, y, z);
const gRing = (r, t, x, y, z, seg = 20) => new THREE.TorusGeometry(r, t, 6, seg).rotateX(Math.PI / 2).translate(x, y, z);   // 水平圆环
const gBoxR = (w, h, d, ry, x, y, z) => new THREE.BoxGeometry(w, h, d).rotateY(ry).translate(x, y + h / 2, z);
// 状态灯：顶面前后两条 + 前后立面各一条
export const ledStrips = (w, h, d) => {
  const sw = w * 0.84, zt = d / 2 - 0.1, zf = d / 2 + 0.03;
  return mg([gBox(sw, 0.05, 0.07, 0, h, zt), gBox(sw, 0.05, 0.07, 0, h, -zt), gBox(sw, 0.07, 0.05, 0, h - 0.34, zf), gBox(sw, 0.07, 0.05, 0, h - 0.34, -zf)]);
};
export const NODE_YS = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => 0.46 + n * 0.235 + (n >= 4 ? 0.15 : 0));   // 机柜内 8 个计算节点的安装高度
export const rackDoors = () => mg([gBox(0.66, 2.1, 0.03, 0, 0.2, 0.75), gBox(0.66, 2.1, 0.03, 0, 0.2, -0.75)]);
// 柴发：参与仿真的四组每组 9 台（8 用 1 备，图纸是 7～9 用 1 备），排成一排，西端是这一组的并机母线柜；只画外观的几组仍按 12 台画。
// 五组一栋柴发楼。参与仿真的四组在南端对着 1、2 号楼的两栋柴发楼里，每栋两组
export const GEN_SLOTS = [], GEN_SLOTS_LOOK = [];
for (let i = 0; i < 9; i++) GEN_SLOTS.push([(i - 4) * 4.8, 0, 1]);
for (let i = 0; i < 12; i++) GEN_SLOTS_LOOK.push([(i - 5.5) * 4.8, 0, 1]);
export const GEN_ROW_Z = [-25, -12.5, 0, 12.5, 25];   // 柴发楼里五组的位置（相对楼中心）
export const GEN_BLD_Z = 141;
export const GEN_POS = [[DC_X[0], GEN_BLD_Z + GEN_ROW_Z[0]], [DC_X[0], GEN_BLD_Z + GEN_ROW_Z[1]], [DC_X[1], GEN_BLD_Z + GEN_ROW_Z[0]], [DC_X[1], GEN_BLD_Z + GEN_ROW_Z[1]]];
export const TANK_Z = [-13, 0, 13];   // 变电站三台主变

// 设备外形：size = [宽 x, 高, 深 z]；body/led 缺省为长方体 + 状态灯条；deco 为不随状态变化的细节（[材质名, 几何体]）
export const KIND = {
  // 计算柜：石墨色机架，前后都能看到 8 个计算节点的面板和状态灯、中部的 IO 转换刀片、底部电源框、柜顶的分水管和铜排
  rack: { size: [0.8, 2.6, 1.5], color: 0x474e56, metal: 0.5, rough: 0.5, auto: 'fault', lift: 0.45,
    // 正面（+z）：8 个节点的面板和状态灯；背面（−z）：4 块竖插的互联刀片，每块两列出柜光模块（一列一个平面）
    led: () => mg([...NODE_YS.map((y) => gBox(0.5, 0.028, 0.02, 0, y + 0.135, 0.763)), ...[-0.2, -0.085, 0.085, 0.2].flatMap((x) => [-0.0135, 0.0135].map((dx) => gBox(0.012, 1.86, 0.02, x + dx, 0.5, -0.763)))]),
    deco: () => [['meshDoor', mg([gBox(0.74, 2.42, 0.004, 0, 0.1, 0.772), gBox(0.74, 2.42, 0.004, 0, 0.1, -0.772)])],
      ['rackFace', mg(NODE_YS.map((y) => gBox(0.68, 0.19, 0.02, 0, y + 0.005, 0.752)))],
      ['dark', mg([gBox(0.68, 0.1, 0.022, 0, NODE_YS[4] - 0.135, 0.752), ...NODE_YS.flatMap((y) => [-0.22, 0, 0.22].map((x) => gBox(0.16, 0.05, 0.022, x, y + 0.04, 0.754))),
        ...[-0.2, -0.085, 0.085, 0.2].map((x) => gBox(0.056, 1.98, 0.02, x, 0.44, -0.752))])],
      ['tray2', gBox(0.7, 2.2, 0.01, 0, 0.3, -0.742)],
      ['alu', mg([...[-1, 1].flatMap((s) => [gBox(0.025, 0.32, 0.03, 0.3 * s, 1.15, s * 0.785), gBox(0.82, 0.03, 0.03, 0, 2.57, s * 0.76), gBox(0.82, 0.05, 0.03, 0, 0, s * 0.76)]), ...[-1, 1].map((s) => gBox(0.012, 2.5, 0.02, s * 0.401, 0.05, 0))])],
      ['fiber', mg([-0.2, -0.085, 0.085, 0.2].map((x) => gBox(0.022, 0.2, 0.022, x, 2.42, -0.72)))],
      // 柜顶分水管（供 / 回）：上方主管的支管落在它上面，柜内竖向分集水器从它下来
      ['pipeS', mg([gBox(0.06, 0.06, 1.34, -0.27, 2.6, 0), gCyl(0.03, 0.1, -0.27, 2.66, 0.35, 8)])],
      ['pipeR', mg([gBox(0.06, 0.06, 1.34, 0.27, 2.6, 0), gCyl(0.03, 0.1, 0.27, 2.66, -0.35, 8)])],
    ],
    // A / B 两路电源：柜底前后的电源框面板 + 柜顶的两条配电母排（俯视时也能看出哪一路带电）。逐实例着色
    psu: () => [-1, 1].map((sx) => mg([...[-1, 1].map((s) => gBox(0.33, 0.26, 0.022, sx * 0.175, 0.09, s * 0.752)), gBox(0.1, 0.035, 1.3, sx * 0.075, 2.6, 0)])) },
  // 互联柜：4 台灵衢互联设备（L2 交换）的端口面板
  ic: { size: [0.8, 2.6, 1.5], color: 0x3d4a52, metal: 0.5, rough: 0.5, auto: 'fault', lift: 0.6,
    led: () => mg([-1, 1].flatMap((s) => [0, 1, 2, 3].map((k) => gBox(0.5, 0.028, 0.02, 0, 0.9 + k * 0.48, s * 0.763)))),
    deco: () => [['meshDoor', mg([gBox(0.74, 2.42, 0.004, 0, 0.1, 0.772), gBox(0.74, 2.42, 0.004, 0, 0.1, -0.772)])], ['icFace', mg([-1, 1].flatMap((s) => [0, 1, 2, 3].map((k) => gBox(0.68, 0.4, 0.02, 0, 0.48 + k * 0.48, s * 0.752))))],
      ['dark', mg([-1, 1].flatMap((s) => [0, 1, 2, 3].flatMap((k) => [0, 1, 2, 3].map((r) => gBox(0.6, 0.05, 0.022, 0, 0.52 + k * 0.48 + r * 0.085, s * 0.754)))))],
      ['fiber', gBox(0.14, 0.04, 1.1, 0, 2.6, 0)],
      ['pipeS', gBox(0.06, 0.06, 1.34, -0.27, 2.66, 0)], ['pipeR', gBox(0.06, 0.06, 1.34, 0.27, 2.66, 0)]] },
  // 存储柜：12 个存储节点，每个 24 块盘
  sto: { size: [0.8, 2.6, 1.3], color: 0x525a63, metal: 0.5, rough: 0.5, auto: 'fault', lift: 0.5,
    led: () => mg([-1, 1].flatMap((s) => Array.from({ length: 12 }, (_, k) => gBox(0.6, 0.02, 0.02, 0, 0.42 + k * 0.18, s * 0.663)))),
    deco: () => [['meshDoor', mg([gBox(0.74, 2.42, 0.004, 0, 0.1, 0.672), gBox(0.74, 2.42, 0.004, 0, 0.1, -0.672)])], ['stoFace', mg([-1, 1].flatMap((s) => Array.from({ length: 12 }, (_, k) => gBox(0.68, 0.15, 0.02, 0, 0.26 + k * 0.18, s * 0.652))))],
      ['dark', mg([-1, 1].flatMap((s) => Array.from({ length: 12 }, (_, k) => k).flatMap((k) => [-0.25, -0.125, 0, 0.125, 0.25].map((x) => gBox(0.012, 0.13, 0.022, x, 0.27 + k * 0.18, s * 0.654)))))]] },
  // 管理柜：管理节点 + 管理交换
  mgmt: { size: [0.8, 2.6, 1.3], color: 0x4a525b, metal: 0.5, rough: 0.5, auto: 'fault', lift: 0.5,
    led: () => mg([-1, 1].flatMap((s) => Array.from({ length: 8 }, (_, k) => gBox(0.4, 0.02, 0.02, 0, 0.5 + k * 0.26, s * 0.663)))),
    deco: () => [['meshDoor', mg([gBox(0.74, 2.42, 0.004, 0, 0.1, 0.672), gBox(0.74, 2.42, 0.004, 0, 0.1, -0.672)])], ['rackFace', mg([-1, 1].flatMap((s) => Array.from({ length: 8 }, (_, k) => gBox(0.68, 0.2, 0.02, 0, 0.27 + k * 0.26, s * 0.652))))],
      ['icFace', mg([-1, 1].flatMap((s) => [gBox(0.68, 0.09, 0.022, 0, 2.38, s * 0.652)]))]] },
  // CDU：两扇前门（下部进风百叶、上部触摸屏）、侧面检修门缝、底座、顶部两个一次侧法兰接口（1F 分集水器的立管接在这里）
  cdu: { size: [1.4, 2.5, 2.2], color: 0xc3c9ce,
    deco: () => [
      ['dark', mg([gBox(1.44, 0.1, 2.24, 0, 0, 0), gBox(0.012, 2.3, 0.012, 0, 0.14, 1.102), gBox(0.34, 0.26, 0.02, -0.35, 1.6, 1.102),
        ...[-0.35, 0.35].flatMap((x) => Array.from({ length: 9 }, (_, k) => gBox(0.56, 0.022, 0.02, x, 0.22 + k * 0.055, 1.104))),
        ...[-1, 1].flatMap((sx) => [gBox(0.012, 2.3, 0.012, sx * 0.702, 0.14, 0), ...Array.from({ length: 6 }, (_, k) => gBox(0.02, 0.022, 0.7, sx * 0.704, 2.0 + k * 0.05, 0.5))])])],
      ['glass', gBox(0.28, 0.2, 0.012, -0.35, 1.63, 1.112)],
      ['alu', mg([...[-0.06, 0.06].map((x) => gBox(0.022, 0.3, 0.035, x, 1.15, 1.115)), gBox(0.3, 0.1, 0.008, 0.35, 1.68, 1.104), gBox(1.44, 0.03, 2.24, 0, 2.5, 0)])],
      ['pipeS', gCyl(0.095, 0.5, -0.22, 2.5, -0.95, 14)], ['pipeR', gCyl(0.095, 0.5, 0.22, 2.5, -0.95, 14)],
      ['steel', mg([-0.22, 0.22].flatMap((x) => [gCyl(0.15, 0.035, x, 2.62, -0.95, 14), gCyl(0.15, 0.035, x, 2.66, -0.95, 14), gBox(0.26, 0.1, 0.26, x, 2.2, -0.95)]))]] },
  // 立式管道泵：底座、蜗壳（两侧法兰接口）、联轴器支架、带散热筋的电机、风罩、接线盒
  pump: { size: [0.7, 1.0, 0.7], color: 0x3f7896, auto: 'fault', lift: 0.45,
    body: () => mg([gCyl(0.3, 0.26, 0, 0.06, 0, 18), gCyl(0.16, 0.14, 0, 0.32, 0, 14), gCyl(0.23, 0.4, 0, 0.46, 0, 18), gCylX(0.12, 0.84, 0, 0.19, 0, 14)]),
    led: () => new THREE.TorusGeometry(0.245, 0.03, 6, 20).rotateX(Math.PI / 2).translate(0, 0.84, 0),
    deco: () => [['dark', mg([gBox(0.7, 0.06, 0.7, 0, 0, 0), gCyl(0.245, 0.12, 0, 0.88, 0, 18), gBox(0.16, 0.14, 0.1, 0, 0.56, 0.26),
        ...Array.from({ length: 12 }, (_, k) => gBoxR(0.5, 0.36, 0.012, (k * Math.PI) / 12, 0, 0.48, 0))])],
      ['steel', mg([...[-1, 1].flatMap((s) => [gCylX(0.17, 0.03, s * 0.405, 0.19, 0, 14), gCylX(0.17, 0.03, s * 0.36, 0.19, 0, 14)]), gCyl(0.2, 0.025, 0, 0.32, 0, 14), gCyl(0.2, 0.025, 0, 0.44, 0, 14)])]] },
  // UPS 并柜：输入开关柜 + 5 台 600kVA UPS 柜并联（每柜一扇门、下部进风格栅、顶部排风扇、一块显示屏）+ 输出开关柜，柜顶电缆桥架。
  // 一侧 5 台并联取自华为公开图纸（强电第 16 页）；柜子的长相是示意
  ups: { size: [10, 2.7, 1.8], color: 0xc9cfd4,
    deco: () => {
      const doors = [-3, -1.5, 0, 1.5, 3];
      const dark = [...[-3.75, -2.25, -0.75, 0.75, 2.25, 3.75].map((x) => gBox(0.04, 2.5, 0.03, x, 0.1, 0.905)), gBox(9.2, 0.08, 1.0, 0, 2.7, 0),
        ...doors.flatMap((x) => [gBox(1.24, 0.5, 0.03, x, 0.14, 0.905), ...[0, 1, 2, 3].map((k) => gBox(1.24, 0.035, 0.05, x, 0.2 + k * 0.11, 0.915)), gCyl(0.24, 0.05, x, 2.7, 0.62, 16)]),
        ...[-4.375, 4.375].flatMap((x) => [gBox(0.62, 0.8, 0.03, x, 1.05, 0.905), gBox(0.9, 0.3, 0.03, x, 0.14, 0.905)])];
      const steel = [...doors.map((x) => gBox(0.035, 0.34, 0.05, x + 0.56, 1.05, 0.925)), ...[-4.375, 4.375].map((x) => gBox(0.14, 0.36, 0.07, x, 1.25, 0.93)),
        gBox(9.7, 0.05, 0.42, 0, 3.02, -0.62), ...[-4.6, -2.3, 0, 2.3, 4.6].map((x) => gBox(0.05, 0.3, 0.05, x, 2.72, -0.62))];
      dark.push(gBox(10.06, 0.1, 1.86, 0, 0, 0), ...doors.flatMap((x) => Array.from({ length: 5 }, (_, k) => gBox(0.9, 0.02, 0.04, x, 2.71, -0.2 + k * 0.09))),
        ...[-1, 1].flatMap((sx) => Array.from({ length: 8 }, (_, k) => gBox(0.02, 0.03, 1.2, sx * 5.005, 1.6 + k * 0.08, 0))));
      steel.push(...doors.map((x) => gBox(0.3, 0.09, 0.012, x - 0.3, 2.3, 0.905)), ...[-4.375, 4.375].flatMap((x) => [0, 1, 2].map((k) => gCylZ(0.03, 0.03, x - 0.15 + k * 0.15, 2.1, 0.92, 10))));
      return [['dark', mg(dark)], ['steel', mg(steel)], ['glass', mg(doors.map((x) => gBox(0.36, 0.25, 0.035, x, 1.62, 0.905)))],
        ['copper', mg([-4.375, 4.375].map((x) => gBox(0.5, 0.04, 0.012, x, 0.7, 0.922)))],
        // 负载条的底槽（柜顶一条、正面一条）和 100% 刻度；负载条本身是 scene.js updateGauges 里的实例
        ['door', mg([gBox(8.8, 0.02, 0.56, 0, 2.785, 0), gBox(8.8, 0.21, 0.02, 0, 2.265, 0.925)])],
        ['white', mg([gBox(0.06, 0.05, 0.62, 1.433, 2.785, 0), gBox(0.06, 0.27, 0.035, 1.433, 2.235, 0.93)])]];
    } },
  // 干式变压器：底座 + 上下铁轭 + 三相环氧浇注线圈，外面一圈防护围栏，顶部低压铜排和高压绝缘子
  tx: { size: [3.6, 2.8, 2.8], color: 0x66736c,
    body: () => mg([gBox(3.4, 0.2, 2.0, 0, 0, 0), gBox(3.3, 0.34, 0.66, 0, 0.2, 0), gBox(3.3, 0.36, 0.66, 0, 2.02, 0), ...[-1.6, 1.6].map((x) => gBox(0.1, 1.5, 0.5, x, 0.52, 0))]),
    led: () => gBox(3.34, 0.07, 0.7, 0, 2.38, 0),
    deco: () => [['resin', mg([-1.05, 0, 1.05].map((x) => gCyl(0.46, 1.46, x, 0.55, 0, 20)))],
      ['copper', mg([...[-1.05, 0, 1.05].flatMap((x) => [gBox(0.09, 0.46, 0.05, x - 0.2, 2.42, 0.42), gBox(0.09, 0.46, 0.05, x + 0.2, 2.42, 0.42), ...[0, 1, 2, 3, 4].map((k) => gBox(0.05, 0.02, 0.02, x, 0.9 + k * 0.14, 0.49))]), gBox(2.7, 0.07, 0.07, 0, 2.86, 0.42)])],
      ['ceramic', mg([-1.05, 0, 1.05].flatMap((x) => [gCyl(0.06, 0.36, x, 2.42, -0.42, 10), ...[0, 1, 2].map((k) => gCyl(0.11, 0.04, x, 2.47 + k * 0.1, -0.42, 12, 0.07))]))],
      ['dark', mg([...[-1.05, 0, 1.05].flatMap((x) => [-1, 1].flatMap((s) => [gCylX(0.13, 0.5, x, 0.32, s * 0.62, 12), gBox(0.56, 0.05, 0.3, x, 0.44, s * 0.62)])),
        ...[-1.5, -0.5, 0.5, 1.5].flatMap((x) => [0.3, 2.1].flatMap((y) => [-1, 1].map((s) => gCylZ(0.035, 0.06, x, y, s * 0.35, 6)))), ...[-1.3, 1.3].flatMap((x) => [-1, 1].map((s) => gCylX(0.1, 0.1, x, 0.02, s * 0.8, 12)))])],
      ['light', mg([gBox(0.4, 0.5, 0.16, 1.3, 1.2, 1.44), ...[-1.05, 0, 1.05].map((x) => gBox(0.2, 1.3, 0.03, x, 0.63, 0.47))])],
      ['glass', gBox(0.2, 0.12, 0.012, 1.3, 1.5, 1.525)],
      ['steel', mg([...[-1, 1].flatMap((sx) => [-1, 1].map((sz) => gBox(0.07, 2.74, 0.07, sx * 1.76, 0, sz * 1.36))),
        ...[-1, 1].flatMap((s) => [0.9, 1.8, 2.7].flatMap((y) => [gBox(3.5, 0.045, 0.045, 0, y, s * 1.36), gBox(0.045, 0.045, 2.7, s * 1.76, y, 0)]))])]] },
  // 屋面电池间里的一组电池柜：一侧 5 台 UPS 各配一个电池柜（华为公开图纸，强电第 16 页），仿真里一侧合成一个部件。柜门、门缝、把手、柜顶汇流排
  bat: { size: [3.2, 2.2, 0.9], color: 0xe4e7e9, auto: 'warn', lift: 0.6,
    led: () => mg([-1.28, -0.64, 0, 0.64, 1.28].map((x) => gBox(0.3, 0.05, 0.03, x, 1.86, 0.465))),
    deco: () => [
      ['dark', mg([gBox(3.26, 0.08, 0.96, 0, 0, 0), ...[-0.96, -0.32, 0.32, 0.96].map((x) => gBox(0.03, 2.05, 0.02, x, 0.1, 0.455)),
        ...[-1.28, -0.64, 0, 0.64, 1.28].flatMap((x) => Array.from({ length: 5 }, (_, k) => gBox(0.44, 0.02, 0.02, x, 0.2 + k * 0.07, 0.457)))])],
      ['steel', mg([-1.28, -0.64, 0, 0.64, 1.28].map((x) => gBox(0.03, 0.26, 0.04, x + 0.22, 1.05, 0.47)))],
      ['copper', gBox(3.0, 0.05, 0.08, 0, 2.2, -0.2)]] },
  // 方形横流冷却塔：集水盘、四角立柱、两侧进风百叶、顶部风筒 + 风机（叶片、电机、护网）、检修爬梯和护栏
  tower: { size: [5, 3.2, 5], color: 0xb4bcc2, lift: 2.4,
    deco: () => {
      const dark = [gBox(5.2, 0.35, 5.2, 0, 0, 0), gCyl(0.34, 0.5, 0, 3.5, 0, 12)];
      for (let k = 0; k < 9; k++) for (const s of [-1, 1]) dark.push(gBox(4.4, 0.16, 0.05, 0, 0.6 + k * 0.27, s * 2.51));
      for (let k = 0; k < 6; k++) dark.push(gBoxR(1.5, 0.04, 0.42, (k * Math.PI) / 3, Math.cos((k * Math.PI) / 3) * 0.9, 3.72, -Math.sin((k * Math.PI) / 3) * 0.9));
      const steel = [gCyl(1.8, 0.95, 0, 3.2, 0, 24), gRing(1.82, 0.04, 0, 4.15, 0, 24), gRing(1.82, 0.04, 0, 3.22, 0, 24),
        ...[0.6, 1.2].map((r) => gRing(r, 0.015, 0, 4.16, 0, 20)), ...[0, 1, 2, 3].map((k) => gBoxR(3.6, 0.03, 0.03, (k * Math.PI) / 4, 0, 4.14, 0)),
        ...[-1, 1].flatMap((sx) => [-1, 1].map((sz) => gBox(0.14, 3.2, 0.14, sx * 2.47, 0, sz * 2.47))), gBox(5.06, 0.1, 5.06, 0, 3.2, 0),
        // 爬梯和顶部护栏
        ...[-0.22, 0.22].map((dz) => gBox(0.04, 3.9, 0.04, 2.6, 0.2, 1.4 + dz)), ...Array.from({ length: 12 }, (_, k) => gBox(0.03, 0.03, 0.44, 2.6, 0.45 + k * 0.3, 1.4)),
        ...[-1, 1].flatMap((s) => [gBox(5, 0.04, 0.04, 0, 4.1, s * 2.46), gBox(5, 0.04, 0.04, 0, 3.7, s * 2.46), gBox(0.04, 0.04, 5, s * 2.46, 4.1, 0), gBox(0.04, 0.04, 5, s * 2.46, 3.7, 0)]),
        ...[-1, 1].flatMap((sx) => [-1, 0, 1].flatMap((kz) => [gBox(0.04, 0.9, 0.04, sx * 2.46, 3.25, kz * 2.44), gBox(0.04, 0.9, 0.04, kz * 2.44, 3.25, sx * 2.46)]))];
      // 填料（从百叶缝里能看到的蜂窝状淋水填料）和侧面检修门
      return [['dark', mg(dark)], ['steel', mg(steel)], ['plastic', mg([-1, 1].map((s) => gBox(4.3, 2.5, 0.04, 0, 0.5, s * 2.44)))], ['light', gBox(0.04, 1.5, 0.8, 2.52, 0.5, -1.2)]];
    } },
  // 离心式冷水机组：底座和鞍座、蒸发器 / 冷凝器两个筒体（管板法兰、封头、后端水室和进出水接管）、上方的压缩机 + 电机、吸排气管、前端控制柜
  chiller: { size: [2.6, 2.8, 6.4], color: 0x4d7592,
    body: () => mg([gBox(2.4, 0.3, 6.2), gCylZ(0.6, 5.2, -0.62, 1.2, -0.05, 20), gCylZ(0.6, 5.2, 0.62, 1.2, -0.05, 20),
      gCylZ(0.42, 1.5, 0, 2.2, -1.2, 16), gCylZ(0.56, 0.55, 0, 2.2, -0.1, 18), gCylZ(0.3, 0.5, 0, 2.2, 0.4, 14)]),
    led: () => mg([gBox(0.7, 0.1, 0.03, 0, 2.0, 3.19), gCylZ(0.435, 0.08, 0, 2.2, -1.2, 16)]),
    deco: () => [
      ['dark', mg([...[-0.62, 0.62].flatMap((x) => [-1.9, 1.8].map((z) => gBox(1.0, 0.42, 0.14, x, 0.3, z))), gCylZ(0.44, 0.1, 0, 2.2, -2.0, 16), gBox(0.5, 0.3, 0.4, 0, 2.6, -1.2),
        ...Array.from({ length: 9 }, (_, k) => gCylZ(0.45, 0.02, 0, 2.2, -1.75 + k * 0.14, 16))])],
      ['steel', mg([...[-0.62, 0.62].flatMap((x) => [gCylZ(0.66, 0.07, x, 1.2, 2.56, 20), gCylZ(0.66, 0.07, x, 1.2, -2.66, 20), gCylZ(0.61, 0.34, x, 1.2, -2.86, 20), gCylZ(0.5, 0.1, x, 1.2, 2.64, 20),
          ...[-0.3, 0.3].flatMap((dy) => [gCylZ(0.15, 0.2, x, 1.2 + dy, -3.1, 12), gCylZ(0.21, 0.04, x, 1.2 + dy, -3.18, 12)])]),
        // 吸气弯管（蒸发器 → 压缩机）和排气管（压缩机 → 冷凝器）
        gCyl(0.2, 0.5, -0.62, 1.75, 0.9, 12), gCylX(0.2, 0.75, -0.3, 2.2, 0.9, 12), gCylZ(0.2, 0.4, 0, 2.2, 0.75, 12),
        gCyl(0.16, 0.5, 0.62, 1.75, -0.1, 12), gCylX(0.16, 0.3, 0.6, 2.2, -0.1, 12)])],
      ['light', mg([gBox(0.9, 1.6, 0.3, 0, 0.75, 3.03), gBox(0.14, 0.45, 0.14, 0, 0.3, 3.03)])], ['glass', gBox(0.4, 0.3, 0.02, 0, 1.75, 3.185)],
      ['plastic', mg([gBox(0.3, 0.14, 0.02, 0, 1.5, 3.185), gCylZ(0.2, 0.6, -0.95, 2.0, -0.4, 12)])]] },
  // 水力模块里的一组泵（预制撬块）：板式换热器 + 冷冻水泵 + 冷却水泵，装在一个钢架底座上。
  // 后端（−z）接冷却水（去屋面冷却塔），前端（+z）接冷冻水供 / 回（去分水器 / 集水器）。图纸上有这个撬块，长相是示意
  hm: { size: [3.0, 2.4, 6.0], color: 0x4d7592, lift: 0.8,
    // 机身（随状态着色）：板换的板片组 + 两台立式泵的电机
    body: () => mg([gBox(1.3, 1.6, 1.7, 0.1, 0.42, -0.9), gCyl(0.27, 0.75, -0.62, 0.72, 1.55, 16), gCyl(0.27, 0.75, -0.62, 0.72, -2.35, 16)]),
    led: () => mg([gBox(0.5, 0.08, 0.03, 0.95, 1.72, 2.82), gRing(0.285, 0.03, -0.62, 1.42, 1.55, 18), gRing(0.285, 0.03, -0.62, 1.42, -2.35, 18), gBox(1.36, 0.06, 0.06, 0.1, 2.06, -0.9)]),
    deco: () => [
      ['dark', mg([gBox(3.0, 0.14, 6.0, 0, 0, 0), ...[1.55, -2.35].flatMap((z) => [gCyl(0.34, 0.3, -0.62, 0.36, z, 16), gCyl(0.29, 0.1, -0.62, 1.47, z, 16)]),
        ...Array.from({ length: 12 }, (_, k) => gBox(1.34, 1.5, 0.02, 0.1, 0.47, -1.67 + k * 0.14))])],
      // 钢架、板换的固定压板 / 活动压板和夹紧螺杆、泵的底座和法兰
      ['steel', mg([...[-1, 1].flatMap((sx) => [-1, 1].map((sz) => gBox(0.1, 2.3, 0.1, sx * 1.44, 0.1, sz * 2.94))), ...[-1, 1].flatMap((s) => [gBox(0.08, 0.08, 5.9, s * 1.44, 2.32, 0), gBox(2.9, 0.08, 0.08, 0, 2.32, s * 2.94)]),
        gBox(1.6, 1.9, 0.1, 0.1, 0.3, -1.8), gBox(1.6, 1.9, 0.1, 0.1, 0.3, 0), gBox(1.7, 0.1, 1.9, 0.1, 0.2, -0.9),
        ...[-0.6, 0.8].flatMap((x) => [0.5, 1.95].map((y) => gCylZ(0.03, 2.1, x, y, -0.9, 8))),
        ...[1.55, -2.35].map((z) => gBox(0.8, 0.22, 0.8, -0.62, 0.14, z)),
        gCylZ(0.2, 0.05, -0.62, 1.2, 2.96, 14), gCylZ(0.2, 0.05, 0.62, 1.2, 2.96, 14), gCylZ(0.2, 0.05, -0.62, 1.8, -2.96, 14), gCylZ(0.2, 0.05, -0.62, 1.2, -2.96, 14)])],
      // 撬内管路：冷冻水供（蓝）板换 → 冷冻泵 → 前端；冷冻水回（橙）前端 → 板换；冷却水（绿）后端 ↔ 冷却泵 ↔ 板换
      ['pipeS', mg([gCylZ(0.14, 1.0, -0.62, 1.2, 0.55, 12), gCylZ(0.14, 1.0, -0.62, 1.2, 2.45, 12), gCylX(0.14, 0.5, -0.4, 1.2, 0.1, 12)])],
      ['pipeR', mg([gCylZ(0.14, 2.9, 0.62, 1.2, 1.5, 12), gCylX(0.14, 0.3, 0.72, 1.2, 0.1, 12)])],
      ['pipeCW', mg([gCylZ(0.14, 1.1, -0.62, 1.8, -2.4, 12), gCylZ(0.14, 0.4, -0.62, 1.2, -2.75, 12), gCylZ(0.14, 0.3, -0.62, 1.2, -1.95, 12), gCylX(0.14, 0.5, -0.35, 1.8, -1.85, 12)])],
      ['light', gBox(0.7, 1.5, 0.36, 0.95, 0.4, 2.6)], ['glass', gBox(0.3, 0.2, 0.02, 0.95, 1.4, 2.79)]] },
  gen: { size: [42, 3.4, 11], color: 0xd6dad5, lift: 1.6,
    body: () => mg(GEN_SLOTS.map(([x, z]) => gBox(3.2, 3.4, 11, x, 0, z))),
    led: () => mg(GEN_SLOTS.flatMap(([x, z, s]) => [gBox(2.7, 0.08, 0.3, x, 3.4, z - s * 5), gBox(2.7, 0.16, 0.06, x, 2.9, z - s * 5.52)])),
    // 每台：底座油箱、进风端百叶、侧面检修门（门缝、把手）、顶部散热风机和消音器、排烟管、角件
    deco: () => [['dark', mg(GEN_SLOTS.flatMap(([x, z, s]) => [gBox(3.4, 0.2, 11.2, x, -0.05, z),
        ...Array.from({ length: 12 }, (_, k) => gBox(2.6, 0.1, 0.07, x, 0.6 + k * 0.19, z + s * 5.52)),
        ...[-1, 1].flatMap((sx) => [...[-3, -1, 1, 3].map((dz) => gBox(0.03, 2.6, 0.03, x + sx * 1.605, 0.3, z + dz)), ...Array.from({ length: 8 }, (_, k) => gBox(0.04, 0.1, 2.2, x + sx * 1.61, 0.9 + k * 0.2, z + s * 3.9))]),
        ...[-1, 1].map((sx) => gCyl(0.62, 0.05, x + sx * 0.75, 3.4, z + s * 4.2, 16)),
        ...[-1, 1].flatMap((sx) => [-1, 1].flatMap((sz) => [0, 3.24].map((y) => gBox(0.2, 0.16, 0.2, x + sx * 1.52, y, z + sz * 5.42))))]))],
      ['steel', mg(GEN_SLOTS.flatMap(([x, z, s]) => [gCyl(0.2, 1.6, x + 0.8, 3.9, z - s * 3.6, 12), gCylZ(0.36, 2.6, x + 0.8, 3.76, z - s * 2.4, 14), gCyl(0.24, 0.06, x + 0.8, 5.5, z - s * 3.6, 12),
        ...[-1, 1].flatMap((sx) => [-2, 0, 2].map((dz) => gBox(0.05, 0.22, 0.04, x + sx * 1.63, 1.4, z + dz))),
        ...[-1, 1].map((sx) => gRing(0.63, 0.03, x + sx * 0.75, 3.46, z + s * 4.2, 16))]))]] },
  mv: { size: [16, 5.2, 22], color: 0xd3d8dc, lift: 1.6,
    deco: () => [['dark', mg([gBox(16.8, 0.25, 22.8, 0, 5.2, 0), ...[-7, -2.3, 2.3, 7].map((z) => gBox(0.06, 2.8, 1.8, 8.03, 0, z))])]] },
  utility: { size: [9, 6.5, 36], color: 0x8b979d, lift: 2,
    body: () => mg(TANK_Z.map((z) => gBox(4, 4, 5.6, 0, 0, z))),
    led: () => mg(TANK_Z.map((z) => gBox(4.14, 0.28, 5.74, 0, 3.3, z))),
    deco: () => [['steel', mg(TANK_Z.flatMap((z) => [...[-1, 1].flatMap((s) => [...Array.from({ length: 14 }, (_, k) => gBox(0.1, 3, 0.7, -1.5 + k * 0.23, 0.5, z + s * 3.2)),
          gCylX(0.1, 3.3, 0, 3.3, z + s * 3.2, 8), gCylX(0.1, 3.3, 0, 0.7, z + s * 3.2, 8), gCylZ(0.1, 0.5, 0, 3.3, z + s * 2.95, 8), gCylZ(0.1, 0.5, 0, 0.7, z + s * 2.95, 8)]),
        gBox(4.3, 0.3, 6, 0, -0.1, z), ...[-1.5, 1.5].map((d) => gBox(0.12, 1.1, 0.12, 1.1, 4, z + d)), gBox(0.5, 0.8, 0.3, 2.05, 1.2, z)]))],
      ['ceramic', mg(TANK_Z.flatMap((z) => [-1.4, 0, 1.4].flatMap((d) => [gCyl(0.1, 1.5, -1.1, 4, z + d, 10), ...Array.from({ length: 9 }, (_, k) => gCyl(0.2, 0.05, -1.1, 4.15 + k * 0.14, z + d, 12, 0.12)),
        gCyl(0.07, 0.7, 1.0, 4, z + d * 0.6 - 2.0 * 0, 8), ...Array.from({ length: 4 }, (_, k) => gCyl(0.13, 0.04, 1.0, 4.1 + k * 0.13, z + d * 0.6, 10, 0.08))])))],
      ['light', mg(TANK_Z.map((z) => gCylZ(0.5, 4.2, 1.1, 5, z)))]] },
};
// ── 下一代设施的外形（800V 直流 + 侧柜，空冷岛，TMU，园区储能）。沿用当前一代的部件编号和位置，只换外形 ──
Object.assign(KIND, {
  // 干冷器（空冷岛）：矮箱体，两侧翅片盘管，顶上四台轴流风机
  dry: { size: [5, 2.2, 5], color: 0xc2c8cc, lift: 2.0,
    deco: () => [['dark', mg([gBox(5.2, 0.3, 5.2, 0, 0, 0), ...[-1, 1].flatMap((sx) => [-1, 1].map((sz) => gCyl(0.16, 0.34, sx * 1.2, 2.3, sz * 1.2, 10))),
        ...[-1, 1].flatMap((sx) => [-1, 1].flatMap((sz) => Array.from({ length: 5 }, (_, k) => gBoxR(1.7, 0.03, 0.3, (k * Math.PI) / 2.5, sx * 1.2, 2.5, sz * 1.2))))])],
      ['alu', mg([-1, 1].flatMap((s) => Array.from({ length: 40 }, (_, k) => gBox(0.04, 1.6, 0.06, -2.34 + k * 0.12, 0.4, s * 2.5))))],
      ['steel', mg([...[-1, 1].flatMap((sx) => [-1, 1].flatMap((sz) => [gRing(1.02, 0.05, sx * 1.2, 2.2, sz * 1.2, 20), gRing(1.02, 0.03, sx * 1.2, 2.62, sz * 1.2, 20), gCyl(1.02, 0.42, sx * 1.2, 2.2, sz * 1.2, 20)])),
        ...[-1, 1].flatMap((sx) => [-1, 1].map((sz) => gBox(0.14, 2.2, 0.14, sx * 2.47, 0, sz * 2.47)))])]] },
  // 固态变压器：一排电力电子柜（功率模块抽屉、进风格栅），没有油箱和线圈
  sst: { size: [3.6, 2.6, 2.8], color: 0xd0d5d8,
    deco: () => [['dark', mg([gBox(3.66, 0.1, 2.86, 0, 0, 0), ...[-1.2, 0, 1.2].map((x) => gBox(0.03, 2.4, 0.03, x + 0.6, 0.1, 1.405)), gBox(0.03, 2.4, 0.03, -1.8, 0.1, 1.405),
        ...[-1.2, 0, 1.2].flatMap((x) => Array.from({ length: 6 }, (_, k) => gBox(1.0, 0.26, 0.03, x, 0.3 + k * 0.34, 1.405))), ...[-1.2, 0, 1.2].map((x) => gCyl(0.24, 0.06, x, 2.6, 0, 14))])],
      ['copper', gBox(3.5, 0.08, 0.012, 0, 2.38, 1.408)], ['glass', gBox(0.4, 0.26, 0.03, 0, 1.75, 1.42)],
      ['steel', mg([-1.2, 0, 1.2].flatMap((x) => Array.from({ length: 6 }, (_, k) => gBox(0.2, 0.03, 0.05, x, 0.42 + k * 0.34, 1.43))))]] },
  // 下一代的侧柜（sidecar）：800V 直流进线、配电，内置 CBU + BBU。每排机柜列头一台，外形和机柜等高等深
  bbu: { size: [0.8, 2.25, 1.34], color: 0xd9c9a0, auto: 'warn', lift: 0.5,
    led: () => mg([-1, 1].map((s) => gBox(0.5, 0.03, 0.02, 0, 2.08, s * 0.682))),
    deco: () => [['dark', mg([gBox(0.84, 0.08, 1.38, 0, 0, 0), ...[-1, 1].flatMap((s) => Array.from({ length: 6 }, (_, q) => gBox(0.66, 0.2, 0.02, 0, 0.25 + q * 0.3, s * 0.672)))])],
      ['copper', gBox(0.82, 0.12, 1.36, 0, 1.95, 0)], ['steel', mg([-1, 1].flatMap((s) => Array.from({ length: 6 }, (_, q) => gBox(0.14, 0.025, 0.04, 0, 0.34 + q * 0.3, s * 0.69))))]] },
  // 园区构网型储能：四台电池集装箱 + 一台变流升压舱
  bess: { size: [12.4, 2.9, 20], color: 0xe6e9ea, lift: 1.6,
    body: () => mg([-7.5, -2.5, 2.5, 7.5].map((z) => gBox(12, 2.9, 2.6, 0, 0, z))),
    led: () => mg([-7.5, -2.5, 2.5, 7.5].map((z) => gBox(11.6, 0.12, 0.06, 0, 2.5, z + 1.32))),
    deco: () => [['dark', mg([-7.5, -2.5, 2.5, 7.5].flatMap((z) => [gBox(12.1, 0.14, 2.7, 0, -0.02, z), ...[-4, -2, 0, 2, 4].map((x) => gBox(0.04, 2.5, 0.03, x, 0.2, z + 1.31)), ...[-4.6, 4.6].map((x) => gCyl(0.34, 0.05, x, 2.95, z, 14))]))],
      ['copper', mg([-7.5, -2.5, 2.5, 7.5].map((z) => gBox(11.9, 0.1, 0.012, 0, 2.2, z + 1.312)))]] },
});
// ── 第 3 步新增的部件（中压分组、母联、母线槽、冷源 UPS、单台 TMU、风墙、补水）。柜子的长相都是示意 ──
const cabFront = (xs, w, h, zf) => xs.flatMap((x) => [gBox(0.025, h - 0.25, 0.02, x - w / 2, 0.12, zf), gBox(w * 0.62, 0.42, 0.02, x, 0.28, zf), gBox(w * 0.5, 0.2, 0.02, x, h * 0.62, zf)]);
Object.assign(KIND, {
  // 10kV 中压开关柜的一段母线：4 面柜并排（图纸一段 9 面，这里缩成 4 面），柜顶一条母线室
  mvbus: { size: [2.6, 2.4, 1.4], color: 0xd9dde0, lift: 0.7,
    deco: () => [['dark', mg([gBox(2.66, 0.1, 1.46, 0, 0, 0), gBox(0.025, 2.15, 0.02, 1.3, 0.12, 0.705), ...cabFront([-0.975, -0.325, 0.325, 0.975], 0.65, 2.4, 0.705)])],
      ['glass', mg([-0.975, -0.325, 0.325, 0.975].map((x) => gBox(0.2, 0.12, 0.012, x, 1.52, 0.716)))],
      ['steel', mg([-0.975, -0.325, 0.325, 0.975].map((x) => gBox(0.04, 0.22, 0.05, x + 0.2, 1.05, 0.72)))], ['copper', gBox(2.5, 0.07, 0.12, 0, 2.4, -0.35)]] },
  // 单面中压柜：进线柜
  mvcab: { size: [0.9, 2.4, 1.4], color: 0xd9dde0, lift: 0.7,
    deco: () => [['dark', mg([gBox(0.96, 0.1, 1.46, 0, 0, 0), ...cabFront([0], 0.9, 2.4, 0.705)])], ['glass', gBox(0.24, 0.12, 0.012, 0, 1.52, 0.716)],
      ['steel', gBox(0.04, 0.22, 0.05, 0.28, 1.05, 0.72)], ['ceramic', mg([-0.25, 0, 0.25].map((x) => gCyl(0.06, 0.3, x, 2.4, -0.35, 10)))]] },
  // 母联柜（中压）：深一点的颜色，和母线段区分
  mvtie: { size: [0.9, 2.4, 1.4], color: 0xaebac2, lift: 0.7,
    deco: () => [['dark', mg([gBox(0.96, 0.1, 1.46, 0, 0, 0), ...cabFront([0], 0.9, 2.4, 0.705)])], ['glass', gBox(0.24, 0.12, 0.012, 0, 1.52, 0.716)],
      ['copper', mg([gBox(0.5, 0.05, 0.012, 0, 2.0, 0.712), gBox(0.9, 0.07, 0.12, 0, 2.4, -0.35)])]] },
  // 低压母联柜：两台变压器低压母线之间的联络开关（图纸标“电气联锁”）
  lvt: { size: [1.6, 2.3, 0.66], color: 0xc4cace, lift: 0.6,
    deco: () => [['dark', mg([gBox(1.64, 0.08, 0.7, 0, 0, 0), ...[-0.4, 0.4].map((x) => gBox(0.03, 2.0, 0.02, x, 0.15, 0.335)), gBox(0.5, 0.5, 0.02, 0, 1.2, 0.335)])],
      ['copper', gBox(0.36, 0.05, 0.012, 0, 1.45, 0.348)], ['steel', gBox(0.05, 0.2, 0.05, 0.2, 1.3, 0.35)]] },
  // 母线槽的插接箱：UPS 输出母线下到 2F 后，经它分到两排机柜上方的小母线
  bw: { size: [0.5, 0.36, 0.5], color: 0xc4cace, lift: 0.5,
    led: () => mg([-1, 1].map((s) => gBox(0.3, 0.05, 0.02, 0, 0.2, s * 0.26))),
    deco: () => [['dark', mg([gBox(0.54, 0.03, 0.54, 0, 0.36, 0), ...[-1, 1].map((s) => gBox(0.2, 0.12, 0.02, 0, 0.04, s * 0.255))])]] },
  // 柴发并机母线柜：一排中压柜（机组进线 + 两路出线），沿进深方向排
  genbus: { size: [1.6, 2.6, 9], color: 0xd9dde0, lift: 1.2,
    led: () => mg([gBox(0.07, 0.07, 8.2, 0.7, 2.6, 0), gBox(0.05, 0.07, 8.2, 0.83, 2.2, 0)]),
    deco: () => [['dark', mg([gBox(1.66, 0.12, 9.06, 0, 0, 0), ...Array.from({ length: 12 }, (_, k) => gBox(0.02, 2.3, 0.025, 0.805, 0.15, -4.5 + k * 0.75)),
        ...Array.from({ length: 11 }, (_, k) => gBox(0.02, 0.45, 0.45, 0.805, 0.35, -4.125 + k * 0.75))])],
      ['glass', mg(Array.from({ length: 11 }, (_, k) => gBox(0.012, 0.12, 0.2, 0.812, 1.6, -4.125 + k * 0.75)))], ['copper', gBox(0.14, 0.08, 8.6, -0.4, 2.6, 0)]] },
  // 冷源 UPS：一排柜（整流 / 逆变 + 电池柜），给冷却塔、水力模块水泵和 TMU 供电
  cups: { size: [2.4, 2.2, 0.8], color: 0xbfd0d6, lift: 0.7,
    deco: () => [['dark', mg([gBox(2.44, 0.08, 0.84, 0, 0, 0), ...[-0.6, 0, 0.6].map((x) => gBox(0.03, 1.9, 0.02, x, 0.15, 0.405)),
        ...[-0.9, -0.3, 0.3, 0.9].flatMap((x) => Array.from({ length: 4 }, (_, k) => gBox(0.46, 0.022, 0.02, x, 0.22 + k * 0.06, 0.407)))])],
      ['glass', mg([-0.9, -0.3].map((x) => gBox(0.26, 0.16, 0.012, x, 1.5, 0.41)))], ['steel', mg([-0.9, -0.3, 0.3, 0.9].map((x) => gBox(0.03, 0.2, 0.04, x + 0.2, 1.05, 0.42)))],
      ['cabBat', mg([0.3, 0.9].map((x) => gBox(0.4, 0.5, 0.012, x, 1.25, 0.41)))]] },
  // 单台 TMU（图纸的叫法；就是一台 CDU 模块）：窄柜，下部进风格栅，上部显示屏，柜顶一对接口
  tmu1: { size: [0.7, 2.0, 1.0], color: 0xaebfc9, auto: 'fault', lift: 0.5,
    led: () => mg([-1, 1].map((s) => gBox(0.5, 0.05, 0.02, 0, 1.78, s * 0.51))),
    deco: () => [['dark', mg([gBox(0.74, 0.08, 1.04, 0, 0, 0), ...Array.from({ length: 6 }, (_, k) => gBox(0.5, 0.022, 0.02, 0, 0.2 + k * 0.055, 0.506)), gBox(0.26, 0.2, 0.02, 0, 1.38, 0.506)])],
      ['glass', gBox(0.2, 0.14, 0.012, 0, 1.41, 0.512)], ['pipeS', gCyl(0.05, 0.2, -0.16, 2.0, -0.3, 10)], ['pipeR', gCyl(0.05, 0.2, 0.16, 2.0, -0.3, 10)]] },
  // 风墙：一台冷冻水盘管 + 一面风机阵列，正面（+z）朝机房送风
  fw: { size: [4.6, 3.2, 1.0], color: 0xd2d7da, lift: 0.6,
    led: () => gBox(4.2, 0.06, 0.03, 0, 3.05, 0.51),
    deco: () => [['dark', mg([gBox(4.66, 0.1, 1.06, 0, 0, 0), ...[-1.65, -0.55, 0.55, 1.65].flatMap((x) => [0.85, 2.05].flatMap((y) => [gCylZ(0.48, 0.05, x, y, 0.5, 18), gCylZ(0.1, 0.09, x, y, 0.52, 10)]))])],
      ['steel', mg([-1.65, -0.55, 0.55, 1.65].flatMap((x) => [0.85, 2.05].flatMap((y) => [gBox(1.0, 0.02, 0.02, x, y, 0.545), gBox(0.02, 1.0, 0.02, x, y - 0.5, 0.545)])))],
      ['alu', mg(Array.from({ length: 30 }, (_, k) => gBox(0.04, 2.8, 0.05, -2.18 + k * 0.15, 0.2, -0.5)))],
      ['pipeS', gCylX(0.07, 4.6, 0, 3.32, -0.3, 10)], ['pipeR', gCylX(0.07, 4.6, 0, 3.32, -0.05, 10)]] },
  // 园区补水：两只蓄水罐（图纸上是柴发楼地下的水池，这里画成地面水罐，位置是示意），罐壁上的一条是液位计
  water: { size: [23, 9, 9.6], color: 0xeef0f1, lift: 1.5,
    body: () => mg([-6.5, 6.5].map((x) => gCyl(4.6, 8, x, 0, 0, 24))),
    led: () => mg([-6.5, 6.5].map((x) => gBox(0.5, 7.6, 0.3, x + 4.7, 0.2, 0))),
    deco: () => [['light', mg([-6.5, 6.5].map((x) => gCyl(4.75, 1.1, x, 8, 0, 24, 0.4)))], ['pipeCW', mg([gCylX(0.22, 4, 0, 0.5, 0, 12), gCylZ(0.22, 5.2, 0, 0.5, -2.6, 12)])]] },
});
KIND.dcps = { ...KIND.ups, color: 0x59636c };   // 800V 直流配电柜：沿用并柜的外形，深色
KIND.tmu = { ...KIND.cdu, color: 0x8fb4c4 };    // TMU：沿用 CDU 的外形，换色
/** 下一代里，同一个部件类型换成哪种外形。 */
export const G2_KIND = { tower: 'dry', ups: 'dcps', tx: 'sst', cdu: 'tmu', bat: 'bbu' };


export function dotTexture() {
  const c = document.createElement('canvas'); c.width = c.height = 32;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  // 实心圆点 + 稍暗的边缘：在浅色地面和深色设备上都看得清（普通混合，不依赖深色背景）
  grad.addColorStop(0, 'rgba(255,255,255,1)'); grad.addColorStop(0.5, 'rgba(255,255,255,1)'); grad.addColorStop(0.72, 'rgba(120,120,120,0.95)'); grad.addColorStop(1, 'rgba(90,90,90,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 32, 32);
  return new THREE.CanvasTexture(c);
}

export function skyTexture() {
  const c = document.createElement('canvas'); c.width = 4; c.height = 256;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#5f93cf'); grad.addColorStop(0.4, '#93bbe2'); grad.addColorStop(0.72, '#cfe0ee'); grad.addColorStop(1, '#e6edf2');
  g.fillStyle = grad; g.fillRect(0, 0, 4, 256);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// 大地：几个尺度叠起来的噪声，草色深浅成片变化，再压一层细颗粒；一张贴图铺 1500 米，远看不再是一整片纯色
export function terrainTexture() {
  const n = 1024, c = document.createElement('canvas'); c.width = c.height = n;
  const g = c.getContext('2d'), img = g.createImageData(n, n);
  const h = (x, y, s) => { const v = Math.sin(x * 127.1 + y * 311.7 + s * 74.7) * 43758.5453; return v - Math.floor(v); };
  const vn = (x, y, f, s) => { x = (x * f) / n; y = (y * f) / n; const xi = Math.floor(x), yi = Math.floor(y), u = x - xi, v = y - yi, a = u * u * (3 - 2 * u), b = v * v * (3 - 2 * v), w = (i, j) => h((xi + i) % f, (yi + j) % f, s);
    return (w(0, 0) * (1 - a) + w(1, 0) * a) * (1 - b) + (w(0, 1) * (1 - a) + w(1, 1) * a) * b; };
  const A = [0x5d, 0x80, 0x71], B = [0x82, 0xa6, 0x91], D = [0x7b, 0x93, 0x82];
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const t = vn(x, y, 4, 1) * 0.5 + vn(x, y, 11, 2) * 0.3 + vn(x, y, 37, 3) * 0.2, dry = Math.max(0, vn(x, y, 7, 4) - 0.62) * 2.2, k = 0.9 + h(x, y, 5) * 0.2, i = (y * n + x) * 4;
    for (let q = 0; q < 3; q++) img.data[i + q] = Math.min(255, ((A[q] * (1 - t) + B[q] * t) * (1 - dry) + D[q] * dry) * k);
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(6, 6); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

// 电路板：绿油底色、成组的走线、焊盘和小器件。贴在节点主板和 NPU 基板上，近看不再是一块纯色
export function pcbTexture() {
  const n = 512, c = document.createElement('canvas'); c.width = c.height = n;
  const g = c.getContext('2d'); let seed = 11; const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  g.fillStyle = '#17442f'; g.fillRect(0, 0, n, n);
  g.lineWidth = 1.2;
  for (let k = 0; k < 46; k++) {   // 一束一束平行的走线，中途拐 45°
    let x = r() * n, y = r() * n; const lanes = 3 + Math.floor(r() * 6), dir = r() < 0.5, len = 60 + r() * 180, bend = 20 + r() * 60;
    g.strokeStyle = r() < 0.5 ? '#1f5c40' : '#256b4a';
    for (let l = 0; l < lanes; l++) { const o = l * 4; g.beginPath(); if (dir) { g.moveTo(x, y + o); g.lineTo(x + len, y + o); g.lineTo(x + len + bend, y + o + bend); } else { g.moveTo(x + o, y); g.lineTo(x + o, y + len); g.lineTo(x + o + bend, y + len + bend); } g.stroke(); }
  }
  for (let k = 0; k < 420; k++) { const x = r() * n, y = r() * n; g.fillStyle = '#b9a96a'; g.beginPath(); g.arc(x, y, 1.1, 0, 7); g.fill(); }   // 过孔
  for (let k = 0; k < 150; k++) { const x = r() * n, y = r() * n, w = 4 + r() * 5, h = 2 + r() * 2.5, t = r(); g.fillStyle = t < 0.5 ? '#2a2c2e' : t < 0.8 ? '#8a6f4a' : '#c9c4b4'; if (r() < 0.5) g.fillRect(x, y, w, h); else g.fillRect(x, y, h, w); }   // 阻容
  for (let k = 0; k < 14; k++) { const x = r() * n, y = r() * n, s = 14 + r() * 22; g.fillStyle = '#1b1d1f'; g.fillRect(x, y, s, s); g.strokeStyle = '#8f8a78'; g.lineWidth = 0.8; g.strokeRect(x - 1.5, y - 1.5, s + 3, s + 3); }   // 芯片
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

// 带细微颗粒的地面贴图（草地 / 混凝土），避免大面积纯色显得像模型底板
export function grainTexture(base, spread, repeat, joints = 0) {
  const n = 256, c = document.createElement('canvas'); c.width = c.height = n;
  const g = c.getContext('2d'), col = new THREE.Color(base);
  const img = g.createImageData(n, n);
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < n * n; i++) {
    const k = 1 + (rand() - 0.5) * spread * (rand() < 0.08 ? 3 : 1);
    img.data[i * 4] = Math.min(255, col.r * 255 * k); img.data[i * 4 + 1] = Math.min(255, col.g * 255 * k); img.data[i * 4 + 2] = Math.min(255, col.b * 255 * k); img.data[i * 4 + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  if (joints) { g.strokeStyle = 'rgba(0,0,0,0.13)'; g.lineWidth = 1; for (let k = 0; k <= joints; k++) { const p = (k / joints) * n; g.beginPath(); g.moveTo(p, 0); g.lineTo(p, n); g.moveTo(0, p); g.lineTo(n, p); g.stroke(); } }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(repeat, repeat); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

// 俯视模式：当前机房楼的四个楼层抬到同一高度、沿进深方向平铺（1F 原位，2F / 3F / 屋面依次排开）
export const PLAN_Y = 34, PLAN_PITCH = 2 * HALF_D + 4;
export const PLAN_Z = [0, -PLAN_PITCH, -2 * PLAN_PITCH, -3 * PLAN_PITCH];
export const PLAN_MID = -1.5 * PLAN_PITCH;
export const DIR_TOP = new THREE.Vector3(0, 1, 0.0015).normalize();        // 正俯视，楼的长边横向
export const DIR_TOP_SIDE = new THREE.Vector3(0.0015, 1, 0).normalize();   // 正俯视，转 90°：四个楼层从左到右排开
export const DIR_TOP_SIDE2 = new THREE.Vector3(-0.0015, 1, 0).normalize();  // 同上，反过来排（图纸布局南边的象限，楼层往南排开）
export const DIR_BLD = new THREE.Vector3(0.22, 0.95, 1).normalize();         // 图纸布局看整栋楼：抬高到能越过南边两个象限看到北边两个
export const DIR_QUAD = new THREE.Vector3(0.3, 0.78, 1).normalize();         // 图纸布局看一个象限：进深里有三排设备，比 DIR_IN 抬高一些

// 机柜网孔门的透明度贴图：白 = 不透明的钢板，黑 = 孔。交错排列的圆孔，开孔率约 45%
export function perfTexture() {
  const n = 64, cv = document.createElement('canvas'); cv.width = cv.height = n;
  const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, n, n); g.fillStyle = '#000';
  for (const [x, y] of [[16, 16], [48, 16], [0, 48], [32, 48], [64, 48]]) { g.beginPath(); g.arc(x, y, 11.5, 0, Math.PI * 2); g.fill(); }
  const t = new THREE.CanvasTexture(cv); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8;
  return t;
}
// 机房架空地板：600 × 600 的防静电地板，板缝和轻微的色差。rx / rz = 一块贴图横竖各铺多少块板
export function floorTexture(rx, rz) {
  const n = 256, cv = document.createElement('canvas'); cv.width = cv.height = n;
  const g = cv.getContext('2d');
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { const v = 196 + ((i * 7 + j * 13) % 5) * 3; g.fillStyle = `rgb(${v},${v + 2},${v + 4})`; g.fillRect(i * 64, j * 64, 64, 64); }
  g.strokeStyle = 'rgba(70,78,88,0.55)'; g.lineWidth = 1.5;
  for (let i = 0; i <= 4; i++) { g.beginPath(); g.moveTo(i * 64, 0); g.lineTo(i * 64, n); g.moveTo(0, i * 64); g.lineTo(n, i * 64); g.stroke(); }
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(rx / 4, rz / 4); t.anisotropy = 8;
  return t;
}
