// 设备内部视图（示意模型）：计算柜 / 互联柜 / CDU / UPS。
// 每种只建一份，进入哪台设备就摆到那台设备的位置；原设备外壳隐去，周围遮挡视线的机柜下沉。
// 这些方法混入 Twin（见 scene.js 末尾）。
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ICS_PER_SN, UPS_CAP, UPS_PER_SIDE, ZONE_WORD } from '../../sim/sim.js';
import { CORES_PER_NPU } from '../../sim/workload.js';
import { CAB_SCALE } from './common.js';
import { gBox, gCyl, gCylZ, _m, _p, _qI, _s, _c, _c2, clamp01, smooth, pctS, C_FEED_A, C_FEED_B, C_RED, C_RETURN, C_SRC } from './common.js';

export const INSIDE = { rack: 1, ic: 1, cdu: 1, ups: 1, sto: 1 };
const NODE_Y = (n) => 0.46 + n * 0.235 + (n >= 4 ? 0.15 : 0);
const SLED_OUT = 0.72;
const UPS_MODE = { online: '在线（双变换）', battery: '电池放电', bypass: '静态旁路（逆变器已关闭，无电池后备）', unstable: '输出电压波动', fault: '故障隔离', dead: '输出中断' };
const BAYS = [-3, -1.5, 0, 1.5, 3];   // 一侧 5 台 600kVA UPS 并联（华为公开图纸），每台一个柜位
const UPS_ROWS = 6;                  // 每台柜里画 6 层功率模块（层数是示意）

// 折线上的流动粒子（设备内部的冷却液 / 电能流向）
function makeFlow(tw, n, size) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 4), 4));
  const pts = new THREE.Points(geo, new THREE.PointsMaterial({ map: tw.dot, size, vertexColors: true, transparent: true, depthWrite: false }));
  pts.frustumCulled = false;
  return pts;
}
function runFlow(pts, start, cnt, path, phase, color, on) {
  const pos = pts.geometry.attributes.position.array, col = pts.geometry.attributes.color.array;
  if (!path.cum) {
    path.cum = [0];
    for (let i = 1; i < path.length; i++) path.cum.push(path.cum[i - 1] + Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1], path[i][2] - path[i - 1][2]));
  }
  const total = path.cum[path.length - 1];
  for (let i = 0; i < cnt; i++) {
    const d = ((((i / cnt + phase) % 1) + 1) % 1) * total;
    let s = 0; while (s < path.length - 2 && d > path.cum[s + 1]) s++;
    const a = path[s], b = path[s + 1], k = (d - path.cum[s]) / (path.cum[s + 1] - path.cum[s] || 1), o = (start + i) * 3, oc = (start + i) * 4;
    pos[o] = a[0] + (b[0] - a[0]) * k; pos[o + 1] = a[1] + (b[1] - a[1]) * k; pos[o + 2] = a[2] + (b[2] - a[2]) * k;
    col[oc] = color.r; col[oc + 1] = color.g; col[oc + 2] = color.b; col[oc + 3] = on ? 1 : 0;
  }
  pts.geometry.attributes.position.needsUpdate = true; pts.geometry.attributes.color.needsUpdate = true;
}

export const interiorMethods = {
  canEnter(id) { const v = this.vis[id]; return !!(v && INSIDE[v.kind]); },

  // 内部零件的悬停 / 点击代理
  part(grp, x, y, z, w, h, d, def) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), this.m.proxy);
    mesh.position.set(x, y, z); mesh.userData.part = def; grp.add(mesh); this.partHits.push(mesh);
    return mesh;
  },

  buildInteriors() {
    this.partHits = []; this.nodeOut = null; this.sledN = null; this.sledK = 0; this.npuOpen = null; this.npuK = 0;
    this.buildCabinet(); this.buildCdu(); this.buildTmu(); this.buildUps(); this.buildSto();
    const el = document.createElement('div'); el.className = 'part-tag'; el.innerHTML = '<b></b>';
    this.inTag = new CSS2DObject(el); this.inTag.visible = false; this.inTagEl = el;
  },

  // ---------- 计算柜 / 互联柜 ----------
  buildCabinet() {
    const g = (this.cabG = new THREE.Group()); g.visible = false;
    const m = this.m, sim = this.sim;
    const rk = (this.cabRack = new THREE.Group()), ic = (this.cabIc = new THREE.Group()); g.add(rk, ic);
    const P = (grp, mat, geo) => { _m.identity(); this.add(grp, mat, geo); };
    const cur = () => this.cab.v.comp, pod = () => sim.pods[cur().pod], sn = () => sim.sns[cur().sn];
    const units = () => sim.rackUnits(cur());
    const lamp = (grp, w, h, x, y, z) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.012), new THREE.MeshBasicMaterial({ color: 0x35b56a, toneMapped: false })); o.position.set(x, y, z); grp.add(o); return o; };
    // 机架、背板、侧板（半透明）、打开的柜门
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) P(g, m.steel, gBox(0.05, 2.6, 0.05, sx * 0.375, 0, sz * 0.725));
    P(g, m.dark, gBox(0.8, 0.05, 1.5, 0, 2.55, 0)); P(g, m.dark, gBox(0.8, 0.05, 1.5, 0, 0, 0));
    for (const sx of [-1, 1]) P(g, m.cabGlass, gBox(0.012, 2.5, 1.44, sx * 0.394, 0.05, 0));
    P(g, m.cabDoor, new THREE.BoxGeometry(0.76, 2.46, 0.025).translate(0.38, 1.3, 0).rotateY(-1.85).translate(-0.39, 0, 0.76));
    // 电源框 A / B（每框 6 个电源模块）
    P(g, m.psuA, gBox(0.34, 0.28, 0.7, -0.18, 0.08, 0.3)); P(g, m.psuB, gBox(0.34, 0.28, 0.7, 0.18, 0.08, 0.3));
    for (const x0 of [-0.18, 0.18]) for (let k = 1; k < 6; k++) P(g, m.dark, gBox(0.004, 0.24, 0.012, x0 - 0.17 + k * 0.0567, 0.1, 0.651));
    // 机架细节：顶 / 底框梁、调平脚、前立柱上的安装孔条、后门框
    for (const y of [0.05, 2.5]) for (const sz of [-1, 1]) P(g, m.steel, gBox(0.7, 0.05, 0.04, 0, y, sz * 0.725));
    for (const y of [0.05, 2.5]) for (const sx of [-1, 1]) P(g, m.steel, gBox(0.04, 0.05, 1.4, sx * 0.375, y, 0));
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) { P(g, m.steel, gCyl(0.025, 0.05, sx * 0.34, -0.05, sz * 0.68, 10)); P(g, m.plastic, gCyl(0.04, 0.012, sx * 0.34, -0.06, sz * 0.68, 12)); }
    for (const sx of [-1, 1]) { P(g, m.alu, gBox(0.022, 2.42, 0.006, sx * 0.352, 0.09, 0.7)); for (let k = 0; k < 54; k++) P(g, m.plastic, gBox(0.008, 0.008, 0.004, sx * 0.352, 0.12 + k * 0.044, 0.704)); }
    // 电源模块面板：每个模块一只风扇罩、一个拉手、一只指示灯
    for (const x0 of [-0.18, 0.18]) for (let k = 0; k < 6; k++) {
      const x = x0 - 0.1417 + k * 0.0567;
      P(g, m.plastic, new THREE.CylinderGeometry(0.021, 0.021, 0.004, 16).rotateX(Math.PI / 2).translate(x, 0.26, 0.652));
      for (let r = 0; r < 3; r++) P(g, m.alu, new THREE.TorusGeometry(0.006 + r * 0.006, 0.0012, 4, 16).translate(x, 0.26, 0.655));
      P(g, m.alu, gBox(0.03, 0.006, 0.014, x, 0.14, 0.655)); P(g, m.plastic, gBox(0.036, 0.03, 0.004, x, 0.178, 0.652));
    }
    // 液冷分水器（供 / 回）+ 铜排母线
    P(g, m.pipeS, gCyl(0.035, 2.4, -0.3, 0.08, -0.56, 10)); P(g, m.pipeR, gCyl(0.035, 2.4, 0.3, 0.08, -0.56, 10));
    P(g, m.copper, gBox(0.07, 2.3, 0.025, 0, 0.12, -0.66));
    // 分集水器顶端 → 柜顶分水管：二次侧主管的支管就落在柜顶那两根管上，柜内每个节点再从分集水器接软管
    for (const [x0, mat] of [[-0.3, m.pipeS], [0.3, m.pipeR]]) {
      this.seg(g, mat, x0, 2.46, -0.56, x0 * 0.9, 2.56, -0.56, 0.032);
      this.seg(g, mat, x0 * 0.9, 2.56, -0.56, x0 * 0.9, 2.56, 0.12, 0.032);
      this.cyl(g, mat, 0.03, 0.14, x0 * 0.9, 2.56, -0.2, { seg: 8 });
      this.box(g, m.steel, 0.07, 0.08, 0.07, x0 * 0.9, 2.6, -0.2);
    }
    const feeds = () => { const u = sn().upss; return `A 路${u[0].feedOK ? '正常' : '失电'} · B 路${u[1].feedOK ? '正常' : '失电'}`; };
    this.part(g, -0.18, 0.22, 0.3, 0.34, 0.3, 0.72, { name: '电源框 A', info: feeds });
    this.part(g, 0.18, 0.22, 0.3, 0.34, 0.3, 0.72, { name: '电源框 B', info: feeds });
    for (const [x, name] of [[-0.3, '液冷分水器（供水）'], [0.3, '液冷分水器（回水）']])
      this.part(g, x, 1.28, -0.56, 0.12, 2.4, 0.12, { name, info: () => `二次侧流量 ${pctS(sn().cdu.flow)} · 一次侧供水 ${pod().tfws.toFixed(1)}°C` });
    this.part(g, 0, 1.27, -0.67, 0.12, 2.3, 0.06, { name: '铜排母线', info: () => `机柜功率 ${cur().power.toFixed(0)} kW` });

    // 计算柜：8 个计算节点（每节点 8 NPU，冷板液冷）
    const lay = { rack: [], ic: [] };
    const nodeInfo = (n) => { const nd = units()[n]; return nd.st === 'fault' ? '节点故障，8 张 NPU 卡离线' : nd.st === 'off' ? '已下电' : `${nd.iso ? '已被隔离出任务 · ' : ''}8 张 NPU 卡 · 频率 ${pctS(nd.freq)} · 结温 ${nd.temp.toFixed(0)}°C`; };
    for (let n = 0; n < 8; n++) {
      const y = NODE_Y(n);
      P(rk, m.tray, gBox(0.7, 0.2, 0.95, 0, y, 0.2)); P(rk, m.trayFace, gBox(0.66, 0.16, 0.012, 0, y + 0.02, 0.681));
      for (const sx of [-1, 1]) P(rk, m.steel, gBox(0.02, 0.1, 0.03, sx * 0.315, y + 0.05, 0.7));
      P(rk, m.hoseS, gCylZ(0.014, 0.25, -0.3, y + 0.1, -0.395, 8)); P(rk, m.hoseR, gCylZ(0.014, 0.25, 0.3, y + 0.1, -0.395, 8));
      for (const sx of [-1, 1]) { P(rk, m.nickel, gCylZ(0.02, 0.05, sx * 0.3, y + 0.1, -0.5, 10)); P(rk, m.nickel, gCylZ(0.024, 0.012, sx * 0.3, y + 0.1, -0.48, 6)); }
      for (let i = 0; i < 8; i++) {
        const x = -0.245 + i * 0.07;
        lay.rack.push([x, y + 0.172, 0.695, 1, n]);   // 每张卡一条状态灯，在面板上沿
        // 卡的面板：金属边框、散热格栅、下沿的助拔扳手
        P(rk, m.tray2, gBox(0.062, 0.15, 0.006, x, y + 0.025, 0.684)); P(rk, m.trayFace, gBox(0.05, 0.1, 0.004, x, y + 0.055, 0.689));
        for (let s = 0; s < 6; s++) P(rk, m.tray2, gBox(0.042, 0.004, 0.003, x, y + 0.064 + s * 0.015, 0.692));
        P(rk, m.steel, gBox(0.034, 0.012, 0.016, x, y + 0.034, 0.694));
      }
      this.part(rk, 0, y + 0.1, 0.2, 0.72, 0.21, 0.98, { name: `计算节点 ${n + 1}（NPU 刀片 + CPU 刀片）`, hint: '点击抽出查看', info: () => nodeInfo(n), click: () => { this.select(`${cur().id}/n${n}`); this.pullNode(n); } });
    }
    // 中部：2 块灵衢 IO 转换刀片（UB ↔ RoCE，把节点接到参数面；各对应 4 个节点），面板上是 8 个参数面光口
    this.cabL1 = [];
    for (let i = 0; i < 2; i++) {
      const x = -0.175 + i * 0.35, y = NODE_Y(4) - 0.135;
      P(rk, m.dark, gBox(0.34, 0.11, 0.95, x, y, 0.2));
      for (let k = 0; k < 8; k++) P(rk, m.fiber, gBox(0.022, 0.02, 0.012, x - 0.119 + k * 0.034, y + 0.02, 0.681));
      this.cabL1.push(lamp(rk, 0.26, 0.014, x, y + 0.083, 0.682));
      this.part(rk, x, y + 0.055, 0.2, 0.34, 0.11, 0.98, { name: `灵衢 IO 转换刀片 ${i + 1}`, hint: '点击选中，可注入故障', click: () => this.select(`${cur().id}/l${i}`),
        info: () => (cur().uf.some((u) => !u.cleared && u.kind === 'l1' && u.l === i) ? `失效：节点 ${i * 4 + 1}–${i * 4 + 4} 被隔离` : `UB ↔ RoCE · 8 张 UB 网卡 · 节点 ${i * 4 + 1}–${i * 4 + 4} 经它接入参数面`) });
    }
    // 柜顶：灵衢管理刀片（汇聚柜内 UBM / BMC 网口）
    P(rk, m.tray, gBox(0.7, 0.045, 0.6, 0, 2.47, 0.35)); P(rk, m.trayFace, gBox(0.66, 0.035, 0.012, 0, 2.475, 0.656));
    this.part(rk, 0, 2.49, 0.35, 0.72, 0.07, 0.62, { name: '灵衢管理刀片', info: () => '汇聚柜内 UBM / BMC 网口和带内管理网口，由网管统一纳管' });
    // 背部：4 块竖插的灵衢互联刀片（L1 交换），和水平的计算节点正交直连；每块背面 2 列 × 16 只 800G 光模块，一列是一个平面
    const optPos = [];
    [-0.2, -0.085, 0.085, 0.2].forEach((x, s) => {
      P(rk, m.tray2, gBox(0.05, 1.98, 0.4, x, 0.44, -0.52)); P(rk, m.dark, gBox(0.056, 1.98, 0.012, x, 0.44, -0.724));
      for (let k = 0; k < 8; k++) P(rk, m.pcb, gBox(0.053, 0.1, 0.1, x, 0.6 + k * 0.235, -0.42));   // 互联芯片（Unions）散热块
      P(rk, m.fiber, gCyl(0.013, 0.22, x, 2.42, -0.7, 6));   // 出柜光纤束，向上进柜顶走线槽
      for (let col = 0; col < 2; col++) for (let r = 0; r < 16; r++) optPos.push([x + (col ? 0.0135 : -0.0135), 2.34 - r * 0.118 - (r >> 2) * 0.008, -0.733]);
      this.part(rk, x, 1.43, -0.52, 0.058, 1.98, 0.42, { name: `灵衢互联刀片 ${s + 1}（L1 交换）`, hint: '点击选中，可注入故障', click: () => this.select(`${cur().id}/s${s}`),
        info: () => { const ic = sn().ics[s]; return `平面 ${s * 2 + 1}、${s * 2 + 2} · 32 个 800G 光口接互联柜 ${s + 1} · 8 个节点都和它直连 · ${ic.fault || !ic.powered ? '对端互联柜离线，这两个平面中断' : '在线'}`; } });
    });
    this.cabOptI = new THREE.InstancedMesh(new THREE.BoxGeometry(0.02, 0.032, 0.012), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), 128);
    optPos.forEach((q, i) => { _m.makeTranslation(q[0], q[1], q[2]); this.cabOptI.setMatrixAt(i, _m); });
    this.cabOptI.frustumCulled = false; rk.add(this.cabOptI);
    // 互联刀片 1、平面 1 的第一个 2+2 保护组（4 只光模块）可以单独选中、注入故障
    for (let i = 0; i < 4; i++) {
      const q = optPos[i];
      this.part(rk, q[0], q[1], q[2] - 0.012, 0.03, 0.05, 0.04, { name: `800G 光模块 ${i + 1}（互联刀片 1 · 平面 1 · 保护组 1）`, hint: '点击选中，可注入故障', click: () => this.select(`${cur().id}/o${i}`),
        info: () => (cur().uf.some((u) => !u.cleared && u.kind === 'opt' && u.o === i) ? '链路 down' : `在线 · 这个 2+2 保护组可用 ${cur().linkUp}/4`) });
    }

    // 抽出的计算节点：主板、8 块 NPU（冷板液冷）、供电、2 颗 CPU、内存、液冷软管、背部盲插
    const sl = (this.sled = new THREE.Group()); sl.visible = false; rk.add(sl);
    P(sl, m.tray, gBox(0.66, 0.012, 0.92)); for (const sx of [-1, 1]) P(sl, m.tray, gBox(0.012, 0.15, 0.92, sx * 0.33));
    for (const sx of [-1, 1]) P(sl, m.alu, gBox(0.006, 0.03, 0.9, sx * 0.339, 0.06, 0));   // 两侧滑轨
    P(sl, m.pcb, gBox(0.63, 0.004, 0.88, 0, 0.012, 0));                                 // 主板
    P(sl, m.trayFace, gBox(0.68, 0.17, 0.014, 0, 0, 0.467));
    for (let i = 0; i < 8; i++) {   // 面板和柜内看到的一样：每张卡一格
      const x = -0.245 + i * 0.07;
      P(sl, m.tray2, gBox(0.062, 0.15, 0.006, x, 0.01, 0.474)); P(sl, m.trayFace, gBox(0.05, 0.1, 0.004, x, 0.04, 0.479));
      for (let k = 0; k < 6; k++) P(sl, m.tray2, gBox(0.042, 0.004, 0.003, x, 0.049 + k * 0.015, 0.482));
    }
    for (const sx of [-1, 1]) { P(sl, m.steel, gBox(0.05, 0.02, 0.04, sx * 0.27, 0.075, 0.49)); P(sl, m.plastic, gBox(0.012, 0.06, 0.02, sx * 0.325, 0.05, 0.484)); }
    P(sl, m.alu, gBox(0.64, 0.05, 0.006, 0, 0.016, -0.065));                             // NPU 区和 CPU 区之间的横梁
    const npuPos = (this.npuPos = []);
    const npuInfo = (i) => { const x = units()[this.sledN].npu[i]; return x.ft ? x.ft : x.st === 'fault' ? `故障：${x.uf.mode.name}` : x.st === 'slow' ? `降速至 ${pctS(x.freq)}：${x.uf.mode.name}` : x.st === 'sdc' ? '已检出计算结果错误' : x.st === 'off' ? '已下电' : `频率 ${pctS(x.freq)} · rank #${(cur().idx * 8 + this.sledN) * 8 + i}`; };
    for (let i = 0; i < 8; i++) {
      const x = -0.225 + (i % 4) * 0.15, z = i < 4 ? 0.3 : 0.08;
      P(sl, m.plastic, gBox(0.124, 0.006, 0.174, x, 0.016, z)); P(sl, m.pcb, gBox(0.116, 0.014, 0.166, x, 0.018, z)); npuPos.push([x, 0.032, z]);
      // 冷板四角的弹簧螺钉
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) { P(sl, m.nickel, gCyl(0.0045, 0.03, x + sx * 0.05, 0.03, z + sz * 0.066, 8)); P(sl, m.steel, gCyl(0.007, 0.004, x + sx * 0.05, 0.06, z + sz * 0.066, 6)); }
      // 冷板进出水口 → 上方两根分水支管（供 / 回）的软管和接头
      for (const [dx, dz, hose] of [[-0.022, 0.045, m.hoseS], [0.022, -0.045, m.hoseR]]) {
        P(sl, m.nickel, gCyl(0.0075, 0.012, x + dx, 0.058, z + dz * 0.8, 8)); P(sl, hose, gCyl(0.0055, 0.016, x + dx, 0.066, z + dz * 0.8, 8));
        P(sl, hose, gCylZ(0.0055, Math.abs(dz) * 0.2 + 0.008, x + dx, 0.08, z + dz * 0.9, 8));
      }
      // 供电：前沿一排电感，后沿一排电解电容和 MOS 管
      for (let k = 0; k < 7; k++) { P(sl, m.plastic, gBox(0.011, 0.011, 0.012, x - 0.048 + k * 0.016, 0.016, z + 0.099)); P(sl, m.alu, gBox(0.007, 0.001, 0.008, x - 0.048 + k * 0.016, 0.027, z + 0.099)); }
      for (let k = 0; k < 6; k++) P(sl, m.alu, gCyl(0.0042, 0.012, x - 0.045 + k * 0.018, 0.016, z - 0.097, 8));
      for (let k = 0; k < 5; k++) P(sl, m.plastic, gBox(0.008, 0.003, 0.006, x - 0.036 + k * 0.018, 0.016, z - 0.108));
      this.part(sl, x, 0.06, z, 0.13, 0.09, 0.17, { name: `NPU ${i + 1}（昇腾 950DT）`, hint: '点击打开，看到里面的 AICore', info: () => npuInfo(i), click: () => { this.select(`${cur().id}/n${this.sledN}/u${i}`); this.openNpu(i); } });
    }
    for (const z of [0.3, 0.08]) {
      P(sl, m.pipeS, new THREE.CylinderGeometry(0.008, 0.008, 0.58, 8).rotateZ(Math.PI / 2).translate(0, 0.08, z + 0.045));
      P(sl, m.pipeR, new THREE.CylinderGeometry(0.008, 0.008, 0.58, 8).rotateZ(Math.PI / 2).translate(0, 0.08, z - 0.045));
      for (const sx of [-1, 1]) { P(sl, m.nickel, gCyl(0.011, 0.014, sx * 0.295, 0.073, z + 0.045, 8)); P(sl, m.nickel, gCyl(0.011, 0.014, sx * 0.295, 0.073, z - 0.045, 8)); }
    }
    P(sl, m.pipeS, gCylZ(0.012, 0.84, -0.295, 0.08, -0.04, 8)); P(sl, m.pipeR, gCylZ(0.012, 0.84, 0.295, 0.08, -0.04, 8));
    for (const sx of [-1, 1]) for (const z of [0.22, -0.02, -0.3]) P(sl, m.plastic, gBox(0.03, 0.07, 0.012, sx * 0.295, 0.016, z));   // 管卡
    // CPU 区：2 颗 CPU（冷板）、每颗两侧各 4 条内存、供电
    for (const x0 of [-0.13, 0.13]) {
      P(sl, m.plastic, gBox(0.1, 0.006, 0.1, x0, 0.016, -0.2)); P(sl, m.nickel, gBox(0.082, 0.016, 0.082, x0, 0.022, -0.2)); P(sl, m.copper, gBox(0.066, 0.012, 0.066, x0, 0.038, -0.2));
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) P(sl, m.steel, gCyl(0.0045, 0.03, x0 + sx * 0.034, 0.022, -0.2 + sz * 0.034, 8));
      const side = Math.sign(x0);
      for (const [dz, hose] of [[0.02, m.hoseS], [-0.02, m.hoseR]]) {
        P(sl, m.nickel, gCyl(0.007, 0.012, x0, 0.05, -0.2 + dz, 8));
        P(sl, hose, new THREE.CylinderGeometry(0.0055, 0.0055, 0.165, 8).rotateZ(Math.PI / 2).translate(x0 + side * 0.0825, 0.066, -0.2 + dz));
      }
      for (const s of [-1, 1]) for (let k = 0; k < 4; k++) {
        const x = x0 + s * (0.06 + k * 0.0105);
        P(sl, m.latch, gBox(0.006, 0.006, 0.14, x, 0.016, -0.2)); P(sl, m.pcb, gBox(0.0022, 0.03, 0.132, x, 0.02, -0.2)); P(sl, m.plastic, gBox(0.0042, 0.018, 0.12, x, 0.028, -0.2));
        for (const sz of [-1, 1]) P(sl, m.latch, gBox(0.006, 0.02, 0.006, x, 0.02, -0.2 + sz * 0.07));
      }
      for (let k = 0; k < 6; k++) P(sl, m.plastic, gBox(0.011, 0.011, 0.012, x0 - 0.04 + k * 0.016, 0.016, -0.125));
      for (let k = 0; k < 5; k++) P(sl, m.alu, gCyl(0.0042, 0.012, x0 - 0.036 + k * 0.018, 0.016, -0.275, 8));
    }
    for (const sx of [-1, 1]) {   // 系统盘：M.2 托架
      P(sl, m.alu, gBox(0.075, 0.018, 0.11, sx * 0.265, 0.016, -0.36)); P(sl, m.plastic, gBox(0.06, 0.002, 0.09, sx * 0.265, 0.034, -0.36));
    }
    P(sl, m.plastic, gBox(0.05, 0.012, 0.05, 0, 0.016, -0.34)); P(sl, m.alu, gBox(0.04, 0.008, 0.04, 0, 0.028, -0.34));   // 板载管理芯片和散热片
    // 背部盲插：两侧液冷快接头，中间供电铜夹，其间是 4 组高速正交连接器（对着 4 块互联刀片）
    for (const sx of [-1, 1]) { P(sl, m.nickel, gCylZ(0.016, 0.06, sx * 0.295, 0.08, -0.45, 10)); P(sl, m.steel, gCylZ(0.02, 0.012, sx * 0.295, 0.08, -0.43, 6)); }
    for (const x of [-0.2, -0.085, 0.085, 0.2]) {
      P(sl, m.plastic, gBox(0.07, 0.07, 0.034, x, 0.016, -0.455));
      for (let r = 0; r < 4; r++) P(sl, m.gold, gBox(0.058, 0.004, 0.006, x, 0.026 + r * 0.015, -0.474));
    }
    P(sl, m.copper, gBox(0.05, 0.06, 0.04, 0, 0.016, -0.455)); P(sl, m.plastic, gBox(0.06, 0.02, 0.02, 0, 0.076, -0.445));
    // 冷板：底板 + 凸台 + 进出水口，一份几何体画 8 次，按状态着色
    const plate = mergeGeometries([new THREE.BoxGeometry(0.092, 0.008, 0.118).translate(0, -0.011, 0), new THREE.BoxGeometry(0.072, 0.02, 0.09).translate(0, 0.002, 0),
      new THREE.CylinderGeometry(0.009, 0.009, 0.006, 10).translate(-0.022, 0.014, 0.036), new THREE.CylinderGeometry(0.009, 0.009, 0.006, 10).translate(0.022, 0.014, -0.036)]);
    this.sledNpu = new THREE.InstancedMesh(plate, new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.85, roughness: 0.28 }), 8);
    this.sledNpu.frustumCulled = false; sl.add(this.sledNpu);
    this.part(sl, 0, 0.05, -0.24, 0.6, 0.08, 0.3, { name: 'CPU 刀片：2 × 鲲鹏 950 · 内存 · 系统盘', hint: '点击选中节点，可注入节点级故障', info: () => nodeInfo(this.sledN), click: () => this.select(`${cur().id}/n${this.sledN}`) });
    this.part(sl, 0, 0.085, 0.47, 0.68, 0.18, 0.03, { name: () => `计算节点 ${this.sledN + 1}`, hint: '点击推回', click: () => this.pullNode(null), info: () => nodeInfo(this.sledN) });

    // 打开的 NPU（昇腾 950DT）：2 个 AI Die 共 36 个 AI 子系统（每个 Die 18 个）、两侧 4 个片上内存模块、一端 2 个 IO Die、一端片内缓存；冷板抬起
    const ng = (this.npuG = new THREE.Group()); ng.visible = false; sl.add(ng);
    P(ng, m.pcb, gBox(0.104, 0.004, 0.134));
    for (const z of [-0.0125, 0.0245]) { P(ng, m.silicon, gBox(0.072, 0.003, 0.035, 0, 0.004, z)); P(ng, m.plastic, gBox(0.07, 0.0031, 0.033, 0, 0.004, z)); }
    for (const x of [-0.0175, 0.0175]) P(ng, m.silicon, gBox(0.031, 0.004, 0.011, x, 0.004, -0.043));
    P(ng, m.silicon, gBox(0.066, 0.004, 0.009, 0, 0.004, 0.054));
    // 封装加强环，环外是一圈去耦电容，四角是冷板的螺柱
    for (const [x, z, w, d] of [[0, -0.052, 0.086, 0.004], [0, 0.062, 0.086, 0.004], [-0.0545, 0.005, 0.004, 0.118], [0.0545, 0.005, 0.004, 0.118]]) P(ng, m.alu, gBox(w, 0.006, d, x, 0.004, z));
    for (let k = 0; k < 14; k++) for (const sz of [-1, 1]) P(ng, m.mlcc, gBox(0.003, 0.0018, 0.0016, -0.039 + k * 0.006, 0.004, 0.005 + sz * 0.0625));
    for (let k = 0; k < 9; k++) for (const sx of [-1, 1]) P(ng, m.mlcc, gBox(0.0016, 0.0018, 0.003, sx * 0.0495, 0.004, -0.045 + k * 0.012));
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) P(ng, m.nickel, gCyl(0.003, 0.012, sx * 0.047, 0.004, sz * 0.062, 8));
    this.npuCore = new THREE.InstancedMesh(new THREE.BoxGeometry(0.0096, 0.004, 0.009), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), CORES_PER_NPU);
    this.npuCore.frustumCulled = false; ng.add(this.npuCore);
    const coreInfo = (c) => { const k = sim.npuCores(cur(), this.sledN, this.npuOpen)[c]; return `${{ ok: '正常', warn: '随整柜降频', slow: 'DVFS 异常降频', fault: '挂死', sdc: '已检出计算错误', off: '停止', iso: '所在节点已被隔离' }[k.st]} · 频率 ${pctS(k.freq)} · ${k.temp.toFixed(0)}°C`; };
    for (let c = 0; c < CORES_PER_NPU; c++) {
      const die = c >= 18 ? 1 : 0, i = c % 18, x = -0.028 + (i % 6) * 0.0112, z = (die ? 0.0135 : -0.0235) + Math.floor(i / 6) * 0.0105;
      _m.makeTranslation(x, 0.0095, z); this.npuCore.setMatrixAt(c, _m);
      this.part(ng, x, 0.012, z, 0.0108, 0.012, 0.0102, { name: `AICore ${c + 1}（AI Die ${die + 1}）`, hint: '1 个 Cube Core + 2 个 Vector Core · 点击选中，可在这个核上注入故障', info: () => coreInfo(c), click: () => this.select(`${cur().id}/n${this.sledN}/u${this.npuOpen}/c${c}`) });
    }
    this.npuHbm = [[-0.045, -0.016], [-0.045, 0.028], [0.045, -0.016], [0.045, 0.028]].map(([x, z], k) => {
      const o = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.009, 0.034), new THREE.MeshStandardMaterial({ color: 0x2b3038, metalness: 0.4, roughness: 0.4 })); o.position.set(x, 0.0085, z); ng.add(o);
      this.part(ng, x, 0.012, z, 0.014, 0.014, 0.036, { name: `HBM ${k + 1}`, hint: '点击选中这块 NPU', click: () => this.select(`${cur().id}/n${this.sledN}/u${this.npuOpen}`),
        info: () => { const x2 = units()[this.sledN].npu[this.npuOpen]; return x2.part === 'hbm' && x2.ft ? '不可纠正的多比特错误' : x2.st === 'fault' && x2.part === 'hbm' ? `不可纠正错误：${x2.uf.mode.name}` : '高带宽内存 · 正常'; } });
      return o;
    });
    this.part(ng, 0, 0.01, -0.043, 0.066, 0.01, 0.012, { name: 'IO Die × 2 / D2D 通路', info: () => { const x2 = units()[this.sledN].npu[this.npuOpen]; return x2.st === 'fault' && x2.part === 'iod' ? '通路失效' : 'Die 间互联和对外的灵衢 UB 端口 · 正常'; } });
    this.part(ng, 0, 0.01, 0.054, 0.066, 0.01, 0.01, { name: '片内 SRAM / L2 缓存（128 MB）', info: () => { const x2 = units()[this.sledN].npu[this.npuOpen]; return x2.st === 'fault' && x2.part === 'sram' ? '不可纠正错误' : '正常'; } });
    // 掀开的冷板：朝下一面是和芯片贴合的铜底，上面是进出水口
    this.npuLid = new THREE.Mesh(mergeGeometries([new THREE.BoxGeometry(0.1, 0.006, 0.13).translate(0, 0.004, 0), new THREE.BoxGeometry(0.076, 0.008, 0.094).translate(0, -0.003, 0),
      new THREE.CylinderGeometry(0.009, 0.009, 0.01, 10).translate(-0.022, 0.012, 0.036), new THREE.CylinderGeometry(0.009, 0.009, 0.01, 10).translate(0.022, 0.012, -0.036)]), m.copper); ng.add(this.npuLid);

    // 互联柜：4 台灵衢互联设备（L2 交换，对应 2 个平面），每台面板 8 行 × 16 列 = 128 个 800G 光口，一列对应一个计算柜
    P(ic, m.dark, gBox(0.76, 2.5, 0.02, 0, 0.05, -0.74));
    const icIdx = () => sn().ics.indexOf(cur());
    this.icPort = new THREE.InstancedMesh(new THREE.BoxGeometry(0.02, 0.005, 0.01).translate(0, 0.0165, 0.004), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), 512);
    for (let k = 0; k < 4; k++) {
      const y = 0.48 + k * 0.48;
      P(ic, m.tray, gBox(0.7, 0.4, 0.9, 0, y, 0.22)); P(ic, m.trayFace, gBox(0.66, 0.36, 0.012, 0, y + 0.02, 0.676));
      for (let r = 0; r < 8; r++) for (let c = 0; c < 16; c++) {
        const px = -0.285 + c * 0.038, py = y + 0.345 - r * 0.042;
        _m.makeTranslation(px, py, 0.688); this.icPort.setMatrixAt(k * 128 + r * 16 + c, _m);
        // 光模块：笼子、模块本体、拉环、两芯跳线
        P(ic, m.alu, gBox(0.032, 0.03, 0.01, px, py - 0.016, 0.682)); P(ic, m.plastic, gBox(0.027, 0.022, 0.016, px, py - 0.013, 0.686));
        P(ic, m.latch, gBox(0.014, 0.004, 0.022, px, py - 0.004, 0.7)); P(ic, m.fiber, gBox(0.012, 0.007, 0.03, px, py - 0.011, 0.708));
      }
      for (const sx of [-1, 1]) { P(ic, m.alu, gBox(0.02, 0.38, 0.02, sx * 0.34, y + 0.01, 0.68)); P(ic, m.steel, gBox(0.012, 0.12, 0.03, sx * 0.34, y + 0.14, 0.695)); }
      P(ic, m.hoseS, gCylZ(0.014, 0.3, -0.3, y + 0.2, -0.38, 8)); P(ic, m.hoseR, gCylZ(0.014, 0.3, 0.3, y + 0.2, -0.38, 8));
      for (const sx of [-1, 1]) P(ic, m.nickel, gCylZ(0.02, 0.05, sx * 0.3, y + 0.2, -0.5, 10));
      this.part(ic, 0, y + 0.2, 0.22, 0.72, 0.41, 0.92, { name: `灵衢互联设备 ${k + 1}（L2 交换）`,
        info: () => (cur().fault ? '离线' : `平面 ${icIdx() * 2 + (k >> 1) + 1} 的第 ${(k & 1) + 1} 台 · 128 个 800G 光口，每列 8 口接一个计算柜 · 本超节点互联柜 ${sn().icUp}/${ICS_PER_SN} 在线`) });
    }
    this.icPort.frustumCulled = false; ic.add(this.icPort);
    // 两侧的理线槽：跳线从面板汇到这里再上柜顶走线架
    for (const sx of [-1, 1]) { P(ic, m.fiber, gBox(0.04, 2.12, 0.05, sx * 0.36, 0.46, 0.735)); for (let k = 0; k < 9; k++) P(ic, m.plastic, gBox(0.06, 0.02, 0.07, sx * 0.36, 0.5 + k * 0.25, 0.735)); }
    this.cabLayout = lay;
    this.cabNpu = new THREE.InstancedMesh(new THREE.BoxGeometry(0.046, 0.011, 0.012), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), 64);
    this.cabNpu.frustumCulled = false; g.add(this.cabNpu);
    this.cabPsu = [-0.18, 0.18].map((x) => lamp(g, 0.26, 0.03, x, 0.325, 0.656));
    this.cabFlow = makeFlow(this, 24, 0.1); g.add(this.cabFlow);
    this.cabPaths = [[[-0.3, 0.1, -0.56], [-0.3, 2.45, -0.56]], [[0.3, 2.45, -0.56], [0.3, 0.1, -0.56]]];
  },

  // ---------- 存储柜：12 个存储节点，每个 24 块 NVMe 盘 ----------
  buildSto() {
    const g = (this.stoG = new THREE.Group()); g.visible = false;
    const m = this.m, sim = this.sim, P = (mat, geo) => { _m.identity(); this.add(g, mat, geo); };
    const cur = () => this.cab.v.comp, pod = () => sim.pods[cur().pod];
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) P(m.steel, gBox(0.05, 2.6, 0.05, sx * 0.375, 0, sz * 0.625));
    P(m.dark, gBox(0.8, 0.05, 1.3, 0, 2.55, 0)); P(m.dark, gBox(0.8, 0.05, 1.3, 0, 0, 0)); P(m.dark, gBox(0.76, 2.5, 0.02, 0, 0.05, -0.64));
    for (const sx of [-1, 1]) P(m.cabGlass, gBox(0.012, 2.5, 1.24, sx * 0.394, 0.05, 0));
    P(m.cabDoor, new THREE.BoxGeometry(0.76, 2.46, 0.025).translate(0.38, 1.3, 0).rotateY(-1.85).translate(-0.39, 0, 0.66));
    for (const y of [0.05, 2.5]) for (const sz of [-1, 1]) P(m.steel, gBox(0.7, 0.05, 0.04, 0, y, sz * 0.625));
    for (const sx of [-1, 1]) { P(m.alu, gBox(0.022, 2.42, 0.006, sx * 0.352, 0.09, 0.6)); for (const sz of [-1, 1]) P(m.steel, gCyl(0.025, 0.05, sx * 0.34, -0.05, sz * 0.58, 10)); }
    // 柜底两台机架式电源、背部两条竖装配电条
    for (const sx of [-1, 1]) { P(m.tray, gBox(0.33, 0.14, 0.6, sx * 0.175, 0.07, 0.25)); for (let k = 0; k < 5; k++) P(m.plastic, gBox(0.26, 0.008, 0.006, sx * 0.175, 0.095 + k * 0.022, 0.552)); P(m.plastic, gBox(0.05, 2.1, 0.05, sx * 0.33, 0.3, -0.58)); }
    this.stoLed = new THREE.InstancedMesh(new THREE.BoxGeometry(0.008, 0.008, 0.008).translate(0, 0.048, 0.004), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), 288);
    for (let k = 0; k < 12; k++) {
      const y = 0.26 + k * 0.18;
      P(m.tray, gBox(0.7, 0.15, 0.95, 0, y, 0.1)); P(m.trayFace, gBox(0.66, 0.13, 0.012, 0, y + 0.01, 0.581));
      for (let i = 0; i < 24; i++) {
        const dx = -0.2875 + i * 0.025;
        _m.makeTranslation(dx, y + 0.075, 0.59); this.stoLed.setMatrixAt(k * 24 + i, _m);
        // 盘托：金属面板、通风孔、拉手
        P(m.tray2, gBox(0.021, 0.118, 0.008, dx, y + 0.016, 0.588)); for (let r = 0; r < 4; r++) P(m.plastic, gBox(0.013, 0.012, 0.003, dx, y + 0.05 + r * 0.017, 0.592));
        P(m.plastic, gBox(0.015, 0.024, 0.008, dx, y + 0.02, 0.594));
      }
      for (const sx of [-1, 1]) P(m.alu, gBox(0.022, 0.13, 0.014, sx * 0.325, y + 0.01, 0.588));
      this.part(g, 0, y + 0.075, 0.1, 0.72, 0.16, 0.98, { name: `存储节点 ${k + 1}`, info: () => (cur().fault ? '离线' : `24 块 NVMe 盘 · ${{ ok: '在线', degraded: '降级运行，正在重构另一柜的数据', down: '本 POD 存储不可用' }[pod().stoState]}`) });
    }
    this.stoLed.frustumCulled = false; g.add(this.stoLed);
  },

  // 摆放 64 个指示灯：被抽出的节点的 8 个灯跟着托盘走
  layCab() {
    const v = this.cab.v, lay = this.cabLayout[v.kind], out = SLED_OUT * smooth(this.sledK);
    for (let i = 0; i < 64; i++) {
      const q = lay[i];
      if (q) _m.compose(_p.set(q[0], q[1], q[2] + (v.kind === 'rack' && q[4] === this.sledN ? out : 0)), _qI, _s.setScalar(q[3])); else _m.makeScale(0, 0, 0);
      this.cabNpu.setMatrixAt(i, _m);
    }
    this.cabNpu.instanceMatrix.needsUpdate = true;
  },

  sledView() {
    const v = this.cab.v, R = v.root;
    this.go(this.world(R, v.x, (NODE_Y(this.nodeOut) + 0.08) * v.sc[1], v.z + v.face * 0.95 * v.sc[2], 1, 1), 2.2, this.dirOf(R, new THREE.Vector3(0.3 * v.face, 0.82, 0.5 * v.face).normalize()), 1.6);
  },

  // 抽出 / 推回一个计算节点（n = null 推回）
  pullNode(n) {
    const cb = this.cab; if (!cb || cb.v.kind !== 'rack') return;
    if (n === this.nodeOut) n = null;
    this.nodeOut = n; this.npuOpen = null; if (n != null) { if (this.sledN !== n) this.sledK = 0; this.sledN = n; }
    const v = cb.v, R = v.root;
    if (n != null) this.sledView();
    else this.go(this.world(R, v.x, 1.32, v.z, 1, 1), 6.3, this.dirOf(R, new THREE.Vector3(0.44 * v.face, 0.3, 0.85 * v.face).normalize()), 1.6);
    this.setView({ node: n, npu: null });
  },

  // 打开 / 合上节点上的一块 NPU（u = null 合上）：冷板抬起，看到 AICore
  openNpu(u, force = false) {
    const cb = this.cab; if (!cb || cb.v.kind !== 'rack' || this.nodeOut == null) return;
    if (u === this.npuOpen && !force) u = null;
    this.npuOpen = u;
    if (u != null) {
      const v = cb.v, R = v.root, [sx, , sz] = this.npuPos[u];
      this.npuK = 0; this.npuG.position.set(sx, 0.074, sz);
      this.go(this.world(R, v.x + v.face * sx * v.sc[0], (NODE_Y(this.nodeOut) + 0.1) * v.sc[1], v.z + v.face * (0.2 + SLED_OUT + sz) * v.sc[2], 1, 1), 0.38, this.dirOf(R, new THREE.Vector3(0.22 * v.face, 0.86, 0.46 * v.face).normalize()), 1.8);
    } else this.sledView();
    this.setView({ npu: u });
  },

  // ---------- CDU：板式换热器 + 双泵 + 膨胀罐（模型按"机柜在 -x 一侧"建，另一侧镜像）----------
  buildCdu() {
    const g = (this.cduG = new THREE.Group()); g.visible = false;
    const m = this.m, sim = this.sim;
    const box = (...a) => this.box(g, ...a), cyl = (...a) => this.cyl(g, ...a);
    const pipe = (mat, r, pts) => { for (let i = 0; i < pts.length - 1; i++) this.seg(g, mat, ...pts[i], ...pts[i + 1], r); };
    const cur = () => this.cab.v.comp, sn = () => sim.sns[cur().sn], pod = () => sim.pods[cur().pod];
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(m.steel, 0.06, 2.5, 0.06, sx * 0.67, 0, sz * 1.07);
    box(m.dark, 1.4, 0.08, 2.2, 0, 0, 0); box(m.light, 1.4, 0.05, 2.2, 0, 2.45, 0); box(m.light, 1.36, 2.37, 0.02, 0, 0.08, -1.08);
    for (const sx of [-1, 1]) box(m.cabGlass, 0.012, 2.36, 2.1, sx * 0.69, 0.08, 0);
    // 板式换热器
    for (const z of [-0.82, -0.12]) box(m.pumpBody, 0.6, 1.5, 0.05, 0.15, 0.45, z);
    for (let i = 0; i < 15; i++) box(m.steel, 0.5, 1.36, 0.02, 0.15, 0.52, -0.77 + i * 0.043);
    for (const x of [-0.1, 0.4]) for (const y of [0.52, 1.88]) cyl(m.dark, 0.014, 0.76, x, y, -0.47, { rx: Math.PI / 2, seg: 6 });
    // 一次侧（冷冻水）与二次侧（去机柜冷板）管路
    const PRI_S = [[-0.22, 3.0, -0.95], [-0.22, 1.75, -0.95], [0, 1.75, -0.95], [0, 1.75, -0.82]];
    const PRI_R = [[0.3, 0.75, -0.82], [0.3, 0.75, -0.95], [0.22, 0.75, -0.95], [0.22, 3.0, -0.95]];
    const SEC_S = [[0, 0.75, -0.12], [0, 0.75, 0.2], [0, 0.3, 0.2], [0, 0.3, 0.65], [0.2, 0.3, 0.65], [0.2, 0.98, 0.65], [-0.45, 0.98, 0.65], [-0.45, 0.98, -0.3], [-0.45, 0.25, -0.3], [-0.78, 0.25, -0.3]];
    const SEC_R = [[-0.78, 0.25, 0.3], [-0.58, 0.25, 0.3], [-0.58, 1.75, 0.3], [0.3, 1.75, 0.3], [0.3, 1.75, -0.12]];
    pipe(m.pipeS, 0.06, PRI_S); pipe(m.pipeR, 0.06, PRI_R); pipe(m.pipeS, 0.05, SEC_S); pipe(m.pipeR, 0.05, SEC_R);
    pipe(m.pipeS, 0.05, [[0, 0.3, 0.65], [0, 0.3, 0.95], [0.2, 0.3, 0.95], [0.2, 0.98, 0.95], [0.2, 0.98, 0.65]]);   // 第二台泵的支路
    this.cduPaths = { PRI_S, PRI_R, SEC_S, SEC_R };
    // 机架横梁、接水盘
    for (const y of [0.08, 2.39]) { for (const sz of [-1, 1]) box(m.steel, 1.3, 0.06, 0.05, 0, y, sz * 1.07); for (const sx of [-1, 1]) box(m.steel, 0.05, 0.06, 2.1, sx * 0.67, y, 0); }
    box(m.alu, 1.2, 0.03, 1.9, 0, 0.08, 0);
    // 板换的框架：上下导杆、支脚、四个角孔接管的法兰
    for (const y of [0.4, 1.97]) box(m.dark, 0.08, 0.06, 0.9, 0.15, y, -0.47);
    for (const z of [-0.82, -0.12]) for (const x of [-0.12, 0.42]) box(m.dark, 0.06, 0.45, 0.06, x, 0.03, z);
    for (const [x, y, z] of [[0, 1.75, -0.86], [0.3, 0.75, -0.86], [0, 0.75, -0.08], [0.3, 1.75, -0.08]]) cyl(m.steel, 0.095, 0.03, x, y, z, { rx: Math.PI / 2, seg: 14 });
    // 管路上的管件：每段管的两端一对法兰、一次侧两只球阀、电动调节阀、压力表、温度探头
    for (const [pts, r] of [[PRI_S, 0.06], [PRI_R, 0.06], [SEC_S, 0.05], [SEC_R, 0.05]]) for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]); if (len < 0.4) continue;
      const rx = Math.abs(b[2] - a[2]) > 0.01 ? Math.PI / 2 : 0, rz = Math.abs(b[0] - a[0]) > 0.01 ? Math.PI / 2 : 0;
      for (const t of [0.12, len - 0.12]) cyl(m.steel, r * 1.6, 0.025, a[0] + ((b[0] - a[0]) * t) / len, a[1] + ((b[1] - a[1]) * t) / len - (rx || rz ? 0 : 0.0125), a[2] + ((b[2] - a[2]) * t) / len, { rx, rz, seg: 12 });
    }
    for (const [x, mat] of [[-0.22, m.pipeS], [0.22, m.pipeR]]) {
      cyl(m.nickel, 0.085, 0.16, x, 2.12, -0.95, { seg: 12 }); cyl(m.steel, 0.02, 0.1, x, 2.2, -0.86, { rx: Math.PI / 2, seg: 8 }); box(m.resin, 0.03, 0.02, 0.2, x, 2.24, -0.78);
    }
    cyl(m.nickel, 0.075, 0.14, -0.58, 1.1, 0.3, { seg: 12 }); box(m.plastic, 0.14, 0.16, 0.12, -0.58, 1.14, 0.44); box(m.light, 0.1, 0.06, 0.02, -0.58, 1.2, 0.505);   // 电动调节阀和执行器
    for (const [x, y, z] of [[-0.45, 0.7, -0.3], [-0.58, 1.5, 0.3], [0, 1.75, -0.98]]) { cyl(m.nickel, 0.012, 0.08, x, y, z + 0.09, { rx: Math.PI / 2, seg: 8 }); cyl(m.white, 0.045, 0.02, x, y, z + 0.14, { rx: Math.PI / 2, seg: 16 }); cyl(m.dark, 0.05, 0.012, x, y, z + 0.132, { rx: Math.PI / 2, seg: 16 }); }
    // 泵的蜗壳、底座和进出口短管
    for (const z of [0.65, 0.95]) { box(m.dark, 0.36, 0.04, 0.26, 0.2, 0.11, z); cyl(m.pumpBody, 0.13, 0.14, 0.2, 0.15, z, { seg: 14 }); cyl(m.steel, 0.125, 0.02, 0.2, 0.5, z, { seg: 14 }); box(m.dark, 0.08, 0.1, 0.07, 0.33, 0.62, z); }
    // 电控箱（前上方）：线槽、端子排、变频器
    box(m.light, 0.9, 0.42, 0.3, 0, 1.95, 0.86); for (let k = 0; k < 2; k++) { box(m.plastic, 0.16, 0.26, 0.12, 0.2 + k * 0.2, 2.03, 0.72); box(m.alu, 0.14, 0.02, 0.1, 0.2 + k * 0.2, 2.3, 0.72); }
    box(m.plastic, 0.03, 0.36, 0.03, -0.42, 1.98, 0.7); for (let k = 0; k < 8; k++) box(m.mlcc, 0.03, 0.05, 0.04, -0.34 + k * 0.035, 2.0, 0.7);
    // 膨胀罐、过滤器、控制箱
    cyl(m.white, 0.15, 0.62, -0.42, 1.45, -0.72, { seg: 14 }); cyl(m.light, 0.15, 0.1, -0.42, 2.07, -0.72, { rt: 0.04, seg: 14 });
    cyl(m.steel, 0.07, 0.3, -0.45, 0.55, 0.1, { seg: 12 }); cyl(m.dark, 0.085, 0.04, -0.45, 0.52, 0.1, { seg: 12 }); cyl(m.dark, 0.085, 0.04, -0.45, 0.85, 0.1, { seg: 12 });
    cyl(m.dark, 0.155, 0.03, -0.42, 1.6, -0.72, { seg: 14 }); cyl(m.nickel, 0.02, 0.1, -0.42, 1.36, -0.72, { seg: 8 });
    box(m.dark, 0.9, 0.42, 0.08, 0, 1.95, 1.04);
    this.cduScreen = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.17, 0.01), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }));
    this.cduScreen.position.set(-0.2, 2.16, 1.085); g.add(this.cduScreen);
    // 两台循环泵（立式）：电机颜色表示状态，顶部风扇罩转速表示转速。
    // 这个两台泵的模型只用在下一代（TMU 里两台泵）；当前一代 4 台 TMU 用 buildTmu 的模型
    const grp = (i) => { const ps = sn().pumps; return ps.length > 2 ? ps.slice(i * 2, i * 2 + 2) : [ps[i]]; };
    this.cduGroup = (snO, i) => (snO.pumps.length > 2 ? snO.pumps.slice(i * 2, i * 2 + 2) : [snO.pumps[i]]);
    const fanGeo = new THREE.BoxGeometry(0.2, 0.012, 0.035);
    this.cduPumps = [0.65, 0.95].map((z, i) => {
      cyl(m.steel, 0.16, 0.2, 0.2, 0.3, z, { seg: 14 });
      const mat = new THREE.MeshStandardMaterial({ color: 0x3f7896, metalness: 0.4, roughness: 0.5 });
      const motor = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.115, 0.36, 16), mat); motor.position.set(0.2, 0.68, z); g.add(motor);
      const fan = new THREE.Group(); fan.position.set(0.2, 0.872, z); g.add(fan);
      fan.add(new THREE.Mesh(fanGeo, m.dark)); const b2 = new THREE.Mesh(fanGeo, m.dark); b2.rotation.y = Math.PI / 2; fan.add(b2);
      this.part(g, 0.2, 0.58, z, 0.34, 0.66, 0.3, {
        name: `循环泵 ${i + 1}`, hint: '点击选中，可注入故障', click: () => { const ps = grp(i); this.select((ps.find((p) => p.fault) || ps[0]).id); },
        info: () => {
          const ps = grp(i);
          if (ps.length > 1) return ps.map((p) => `${p.short || p.id} ${p.fault ? '故障停转' : cur().fault ? '停机' : p.boosted ? '升速接住' : '运行'}`).join(' · ');
          const p = ps[0]; return p.fault ? '故障停转' : cur().fault ? '停机' : `转速 ${pctS(p.speed)}${p.boosted ? ' · 升速接管' : ''}`;
        },
      });
      return { mat, fan };
    });
    this.part(g, 0.15, 1.2, -0.47, 0.62, 1.5, 0.76, { name: '板式换热器', info: () => `一次侧供水 ${pod().tfws.toFixed(1)}°C · 二次侧流量 ${pctS(cur().flow)}` });
    this.part(g, -0.42, 1.8, -0.72, 0.32, 0.75, 0.32, { name: '膨胀罐', info: () => '二次侧定压补液' });
    this.part(g, 0, 2.16, 1.04, 0.9, 0.42, 0.1, { name: '控制单元', info: () => (cur().fault ? '整机故障' : `服务超节点 ${cur().sn} · 最高结温 ${sn().temp.toFixed(0)}°C`) });
    this.cduFlow = makeFlow(this, 64, 0.11); g.add(this.cduFlow);
  },

  // ---------- 当前一代的 TMU 组：4 台 TMU（每台自带板式换热器 + 循环泵 + 控制器）+ 公共部分（一次侧 / 二次侧集管、定压补液、群控） ----------
  // 图纸只给了“每个供电单元对应 4 台 TMU”，3 用 1 备是假设；单台 TMU 的内部布置、公共部分有哪些东西是示意
  buildTmu() {
    const g = (this.tmuG = new THREE.Group()); g.visible = false;
    const m = this.m, sim = this.sim;
    const cur = () => this.cab.v.comp, sn = () => sim.sns[cur().sn], pod = () => sim.pods[cur().pod];
    const pipeIn = (grp) => (mat, r, pts) => { for (let i = 0; i < pts.length - 1; i++) this.seg(grp, mat, ...pts[i], ...pts[i + 1], r); };
    // —— 公共部分（原来那台柜子的位置，1.4 × 2.5 × 2.2 米）：开放式机架
    {
      const box = (...a) => this.box(g, ...a), cyl = (...a) => this.cyl(g, ...a), pipe = pipeIn(g);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(m.steel, 0.06, 2.5, 0.06, sx * 0.67, 0, sz * 1.07);
      box(m.dark, 1.4, 0.08, 2.2, 0, 0, 0); box(m.light, 1.4, 0.05, 2.2, 0, 2.45, 0); box(m.light, 1.36, 2.37, 0.02, 0, 0.08, -1.08);
      for (const y of [0.08, 2.39]) { for (const sz of [-1, 1]) box(m.steel, 1.3, 0.06, 0.05, 0, y, sz * 1.07); for (const sx of [-1, 1]) box(m.steel, 0.05, 0.06, 2.1, sx * 0.67, y, 0); }
      box(m.alu, 1.2, 0.03, 1.9, 0, 0.08, 0);
      // 一次侧集管：冷冻水从顶部进来，沿柜子进深方向一根集管分给 4 台 TMU；回水集管在它下面
      const PRI_S = [[-0.22, 3.0, -0.95], [-0.22, 2.05, -0.95], [-0.22, 2.05, 0.75]];
      const PRI_R = [[0.22, 1.7, 0.75], [0.22, 1.7, -0.95], [0.22, 3.0, -0.95]];
      // 二次侧集管：4 台 TMU 出来的冷却液汇到供液集管，从柜侧下部出去上 2F；机柜回来的先过过滤器再分给 4 台
      const SEC_S = [[0.3, 0.55, 0.75], [0.3, 0.55, -0.3], [-0.45, 0.55, -0.3], [-0.45, 0.25, -0.3], [-0.78, 0.25, -0.3]];
      const SEC_R = [[-0.78, 0.25, 0.3], [-0.45, 0.25, 0.3], [-0.45, 1.1, 0.3], [0, 1.1, 0.3], [0, 1.1, 0.75], [0, 1.1, -0.6]];
      pipe(m.pipeS, 0.075, PRI_S); pipe(m.pipeR, 0.075, PRI_R); pipe(m.pipeS, 0.06, SEC_S); pipe(m.pipeR, 0.06, SEC_R);
      this.tmuPaths = { PRI_S, PRI_R, SEC_S, SEC_R };
      // 每根集管上 4 个支管接口（去 4 台 TMU）：短管 + 法兰 + 蝶阀手柄
      for (let k = 0; k < 4; k++) {
        const z = -0.6 + k * 0.42;
        for (const [x, y, mat] of [[-0.22, 2.05, m.pipeS], [0.22, 1.7, m.pipeR], [0.3, 0.55, m.pipeS], [0, 1.1, m.pipeR]]) {
          cyl(mat, 0.04, 0.16, x, y + 0.08, z, { seg: 10 }); cyl(m.steel, 0.065, 0.02, x, y + 0.24, z, { seg: 12 });
          cyl(m.nickel, 0.05, 0.05, x, y + 0.17, z, { seg: 10 }); box(m.resin, 0.02, 0.015, 0.12, x, y + 0.27, z + 0.04);
        }
      }
      for (const [x, y, z, r] of [[-0.22, 2.05, -0.95, 0.075], [-0.22, 2.05, 0.75, 0.075], [0.22, 1.7, 0.75, 0.075], [0.22, 1.7, -0.95, 0.075], [0.3, 0.55, 0.75, 0.06], [0, 1.1, -0.6, 0.06]]) cyl(m.steel, r * 1.5, 0.03, x, y, z, { rx: Math.PI / 2, seg: 12 });   // 集管端部的盲板法兰
      // 过滤器（二次侧回液）、膨胀罐和补液泵、压力表
      cyl(m.steel, 0.09, 0.36, -0.45, 0.5, 0.3, { seg: 12 }); cyl(m.dark, 0.105, 0.04, -0.45, 0.47, 0.3, { seg: 12 }); cyl(m.dark, 0.105, 0.04, -0.45, 0.86, 0.3, { seg: 12 });
      cyl(m.white, 0.17, 0.7, -0.42, 1.45, -0.72, { seg: 16 }); cyl(m.light, 0.17, 0.1, -0.42, 2.15, -0.72, { rt: 0.04, seg: 16 }); cyl(m.dark, 0.175, 0.03, -0.42, 1.62, -0.72, { seg: 16 }); cyl(m.nickel, 0.02, 0.35, -0.42, 1.1, -0.72, { seg: 8 });
      box(m.dark, 0.2, 0.04, 0.16, -0.42, 0.11, -0.72); cyl(m.pumpBody, 0.07, 0.16, -0.42, 0.15, -0.72, { seg: 12 });
      for (const [x, y, z] of [[-0.22, 2.3, -0.95], [0.22, 2.3, -0.95], [-0.45, 0.95, 0.3]]) { cyl(m.nickel, 0.012, 0.08, x, y, z + 0.11, { rx: Math.PI / 2, seg: 8 }); cyl(m.white, 0.045, 0.02, x, y, z + 0.16, { rx: Math.PI / 2, seg: 16 }); cyl(m.dark, 0.05, 0.012, x, y, z + 0.152, { rx: Math.PI / 2, seg: 16 }); }
      // 群控箱（前上方）和显示屏
      box(m.light, 0.9, 0.42, 0.3, 0, 1.95, 0.86); box(m.dark, 0.9, 0.42, 0.08, 0, 1.95, 1.04);
      box(m.plastic, 0.03, 0.36, 0.03, -0.42, 1.98, 0.7); for (let k = 0; k < 8; k++) box(m.mlcc, 0.03, 0.05, 0.04, -0.34 + k * 0.035, 2.0, 0.7);
      this.tmuScreen = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.17, 0.01), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }));
      this.tmuScreen.position.set(-0.2, 2.16, 1.085); g.add(this.tmuScreen);
      this.part(g, -0.22, 2.05, -0.1, 0.3, 0.5, 1.9, { name: '一次侧供水集管', info: () => `冷冻水 ${pod().tfws.toFixed(1)}°C，分给 4 台 TMU` });
      this.part(g, 0.22, 1.7, -0.1, 0.3, 0.5, 1.9, { name: '一次侧回水集管', info: () => '4 台 TMU 的回水汇到这里，回水力模块' });
      this.part(g, 0.3, 0.6, 0.2, 0.3, 0.5, 1.3, { name: '二次侧供液集管', info: () => `去 2F 机柜冷板 · 流量 ${pctS(cur().flow)}` });
      this.part(g, 0, 1.15, 0.1, 0.26, 0.5, 1.5, { name: '二次侧回液集管', info: () => `机柜回液 · 最高结温 ${sn().temp.toFixed(0)}°C` });
      this.part(g, -0.45, 0.68, 0.3, 0.26, 0.5, 0.26, { name: '过滤器', info: () => '二次侧回液过滤（示意）' });
      this.part(g, -0.42, 1.8, -0.72, 0.36, 0.85, 0.36, { name: '膨胀罐', info: () => '二次侧定压补液（示意）' });
      this.part(g, 0, 2.16, 1.04, 0.9, 0.42, 0.1, { name: '群控单元', hint: '点击选中公共部分，可注入故障', click: () => this.select(cur().id),
        info: () => (cur().fault ? '公共部分故障：4 台 TMU 全停' : `4 台 TMU，${sn().pumps.filter((p) => !p.fault).length} 台在转（3 台就够，假设）· 服务超节点 ${cur().sn}`) });
      this.tmuFlow = makeFlow(this, 64, 0.11); g.add(this.tmuFlow);
    }
    // —— 4 台 TMU：各自一个开放式机架（0.7 × 2.0 × 1.0 米），位置在打开时对到场景里那 4 台柜子上
    const fanGeo = new THREE.BoxGeometry(0.16, 0.01, 0.03);
    const U_PRI_S = [[-0.27, 2.15, -0.3], [-0.27, 1.4, -0.3], [-0.15, 1.4, -0.3]], U_PRI_R = [[0.15, 0.6, -0.3], [0.27, 0.6, -0.3], [0.27, 2.15, -0.3]];
    const U_SEC_R = [[-0.27, 0.12, 0.46], [-0.27, 0.12, 0.02], [-0.27, 0.6, 0.02], [-0.08, 0.6, 0.02], [-0.08, 0.6, -0.13]];
    const U_SEC_S = [[0.08, 1.4, -0.13], [0.08, 1.4, 0.2], [0.08, 0.98, 0.2], [0.08, 0.2, 0.2], [0.27, 0.2, 0.2], [0.27, 0.12, 0.2], [0.27, 0.12, 0.46]];
    this.tmuUnitPaths = { U_PRI_S, U_PRI_R, U_SEC_R, U_SEC_S };
    this.tmuUnits = [0, 1, 2, 3].map((n) => {
      const ug = new THREE.Group(); g.add(ug);
      const box = (...a) => this.box(ug, ...a), cyl = (...a) => this.cyl(ug, ...a), pipe = pipeIn(ug);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(m.steel, 0.04, 2.0, 0.04, sx * 0.33, 0, sz * 0.48);
      box(m.dark, 0.7, 0.06, 1.0, 0, 0, 0); box(m.light, 0.7, 0.04, 1.0, 0, 1.96, 0); box(m.light, 0.66, 1.9, 0.015, 0, 0.06, -0.49);
      for (const y of [0.06, 1.9]) for (const sz of [-1, 1]) box(m.steel, 0.62, 0.04, 0.04, 0, y, sz * 0.48);
      box(m.alu, 0.6, 0.02, 0.9, 0, 0.06, 0);
      // 板式换热器（后半部）：两块压板夹一叠板片，四个角孔
      for (const z of [-0.47, -0.13]) box(m.pumpBody, 0.36, 1.1, 0.03, 0, 0.45, z);
      for (let i = 0; i < 12; i++) box(m.steel, 0.3, 1.0, 0.014, 0, 0.5, -0.43 + i * 0.025);
      for (const x of [-0.15, 0.15]) for (const y of [0.5, 1.5]) cyl(m.dark, 0.01, 0.38, x, y, -0.3, { rx: Math.PI / 2, seg: 6 });
      for (const y of [0.42, 1.56]) box(m.dark, 0.05, 0.04, 0.42, 0, y, -0.3);
      pipe(m.pipeS, 0.045, U_PRI_S); pipe(m.pipeR, 0.045, U_PRI_R); pipe(m.pipeR, 0.04, U_SEC_R); pipe(m.pipeS, 0.04, U_SEC_S);
      for (const [x, y, z] of [[-0.27, 1.95, -0.3], [0.27, 1.95, -0.3]]) { cyl(m.steel, 0.07, 0.02, x, y, z, { seg: 12 }); cyl(m.nickel, 0.06, 0.1, x, y - 0.3, z, { seg: 10 }); box(m.resin, 0.02, 0.015, 0.14, x, y - 0.22, z + 0.07); }   // 顶部进出水法兰、球阀
      for (const [x, z] of [[-0.27, 0.46], [0.27, 0.46]]) cyl(m.steel, 0.065, 0.02, x, 0.12, z, { rx: Math.PI / 2, seg: 12 });
      cyl(m.nickel, 0.055, 0.1, 0.08, 1.12, 0.2, { seg: 10 }); box(m.plastic, 0.1, 0.12, 0.09, 0.08, 1.14, 0.3);   // 电动调节阀
      // 循环泵（立式管道泵）：蜗壳 + 电机 + 风扇罩
      box(m.dark, 0.26, 0.03, 0.2, 0.08, 0.06, 0.2); cyl(m.pumpBody, 0.1, 0.12, 0.08, 0.14, 0.2, { seg: 14 }); cyl(m.steel, 0.105, 0.02, 0.08, 0.26, 0.2, { seg: 14 }); cyl(m.steel, 0.1, 0.1, 0.08, 0.28, 0.2, { seg: 14 });
      const mat = new THREE.MeshStandardMaterial({ color: 0x3f7896, metalness: 0.4, roughness: 0.5 });
      const motor = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.3, 16), mat); motor.position.set(0.08, 0.53, 0.2); ug.add(motor);
      const fan = new THREE.Group(); fan.position.set(0.08, 0.69, 0.2); ug.add(fan);
      fan.add(new THREE.Mesh(fanGeo, m.dark)); const b2 = new THREE.Mesh(fanGeo, m.dark); b2.rotation.y = Math.PI / 2; fan.add(b2);
      box(m.dark, 0.06, 0.08, 0.05, 0.17, 0.5, 0.2);   // 接线盒
      // 控制器和显示屏（前上方）
      box(m.light, 0.5, 0.3, 0.16, -0.02, 1.58, 0.38); box(m.dark, 0.5, 0.3, 0.02, -0.02, 1.58, 0.47);
      const scr = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.12, 0.008), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })); scr.position.set(-0.1, 1.75, 0.486); ug.add(scr);
      const P = () => sn().pumps[n], st = (p) => (p.fault ? '故障停转' : cur().fault ? '公共部分故障，停机' : `转速 ${pctS(p.speed)}${p.boosted ? ' · 升速接住' : ''}`);
      const pick = () => this.select(P().id);
      this.part(ug, 0.08, 0.42, 0.2, 0.3, 0.74, 0.3, { name: `TMU-${n + 1} 循环泵`, hint: '点击选中这台 TMU，可注入故障', click: pick, info: () => st(P()) });
      this.part(ug, 0, 1.0, -0.3, 0.4, 1.2, 0.4, { name: `TMU-${n + 1} 板式换热器`, hint: '点击选中这台 TMU', click: pick, info: () => `一次侧供水 ${pod().tfws.toFixed(1)}°C；一次侧（冷冻水）和二次侧（去冷板的冷却液）在这里换热，不混水` });
      this.part(ug, -0.02, 1.73, 0.4, 0.52, 0.32, 0.2, { name: `TMU-${n + 1} 控制器`, hint: '点击选中这台 TMU', click: pick, info: () => st(P()) });
      const flow = makeFlow(this, 44, 0.09); ug.add(flow);
      return { g: ug, mat, fan, scr, flow };
    });
  },

  // ---------- UPS：输入开关 / 静态旁路 + 5 台 600kVA UPS 柜并联 + 输出开关 ----------
  // 一侧 5 台并联、每台配一个屋面电池柜取自华为公开图纸（强电第 16 页）；柜内的模块层数和布置是示意
  buildUps() {
    const g = (this.upsG = new THREE.Group()); g.visible = false;
    const m = this.m, sim = this.sim;
    const box = (...a) => this.box(g, ...a), cyl = (...a) => this.cyl(g, ...a);
    const cur = () => this.cab.v.comp;
    box(m.dark, 10, 0.1, 1.8, 0, 0, 0); box(m.light, 10, 0.06, 1.8, 0, 2.64, 0); box(m.light, 9.96, 2.54, 0.03, 0, 0.1, -0.88);
    for (const x of [-5, -3.75, -2.25, -0.75, 0.75, 2.25, 3.75, 5]) box(m.light, 0.04, 2.54, 1.74, x, 0.1, 0);
    box(m.cabGlass, 9.9, 2.5, 0.012, 0, 0.1, 0.89);
    box(m.door, 8.8, 0.02, 0.56, 0, 2.785, 0); box(m.white, 0.06, 0.05, 0.62, 1.433, 2.785, 0);   // 柜顶负载条的底槽和 100% 刻度（外壳隐去后补上）
    // 每台 UPS 柜：一列功率模块
    const slots = [];
    BAYS.forEach((cx, bi) => {
      for (let r = 0; r < UPS_ROWS; r++) { slots.push([cx, 0.22 + r * 0.38, 0.18]); box(m.dark, 1.3, 0.03, 0.02, cx, 0.56 + r * 0.38, 0.74); }
      cyl(m.dark, 0.3, 0.05, cx, 2.7, 0, { seg: 16 });
      this.part(g, cx, 1.25, 0.1, 1.44, 2.3, 1.5, {
        name: `UPS ${bi + 1}（600kVA）`, info: () => { const u = cur(); return `${UPS_PER_SIDE} 台并联中的一台 · ${UPS_MODE[u.mode]} · 分担负载 ${(u.load / UPS_PER_SIDE / 1000).toFixed(2)} MW（${pctS(u.load / UPS_CAP)}）`; },
      });
    });
    this.upsMod = new THREE.InstancedMesh(new THREE.BoxGeometry(1.3, 0.32, 1.12), new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.35, roughness: 0.55 }), slots.length);
    this.upsLed = new THREE.InstancedMesh(new THREE.BoxGeometry(0.3, 0.045, 0.02), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), slots.length);
    slots.forEach((q, i) => {
      _m.makeTranslation(q[0], q[1] + 0.16, q[2]); this.upsMod.setMatrixAt(i, _m); this.upsMod.setColorAt(i, _c.setHex(0xb9c1c9));
      _m.makeTranslation(q[0] - 0.4, q[1] + 0.16, q[2] + 0.57); this.upsLed.setMatrixAt(i, _m); this.upsLed.setColorAt(i, _c.setHex(0x35b56a));
    });
    this.upsMod.frustumCulled = this.upsLed.frustumCulled = false; g.add(this.upsMod, this.upsLed);
    // 每个功率模块的面板：进风格栅、两只拉手、铭牌；底部线槽
    for (const q of slots) {
      for (let k = 0; k < 4; k++) box(m.dark, 0.6, 0.018, 0.012, q[0] + 0.25, q[1] + 0.06 + k * 0.05, q[2] + 0.562);
      for (const dx of [-0.6, 0.6]) box(m.alu, 0.025, 0.2, 0.04, q[0] + dx, q[1] + 0.06, q[2] + 0.57);
      box(m.alu, 0.2, 0.05, 0.008, q[0] - 0.4, q[1] + 0.05, q[2] + 0.562);
    }
    for (const cx of BAYS) { box(m.plastic, 1.36, 0.1, 0.12, cx, 0.1, -0.78); for (let k = 0; k < 3; k++) cyl(m.plastic, 0.035, 0.5, cx - 0.09 + k * 0.09, 2.2, -0.8, { seg: 8 }); }
    // 输入柜：框架断路器、静态旁路的可控硅散热器；输出柜：框架断路器、出线铜排
    for (const x of [-4.375, 4.375]) {
      box(m.plastic, 0.5, 0.5, 0.3, x, 1.48, 0.46); box(m.light, 0.3, 0.2, 0.02, x, 1.72, 0.615); box(m.alu, 0.9, 0.04, 0.04, x, 1.4, 0.3); box(m.alu, 0.9, 0.04, 0.04, x, 2.06, 0.3);
      for (const dx of [-0.25, 0, 0.25]) { box(m.copper, 0.07, 0.5, 0.02, x + dx, 2.02, 0.2); box(m.copper, 0.07, 0.36, 0.02, x + dx, 1.05, 0.2); }
      for (const dx of [-0.3, -0.1, 0.1, 0.3]) cyl(m.plastic, 0.03, 0.5, x + dx, 0.12, 0.3, { seg: 8 });
    }
    for (let k = 0; k < 3; k++) box(m.alu, 0.2, 0.3, 0.5, -4.615 + k * 0.24, 1.05, -0.45);   // 静态旁路的三相可控硅散热器
    // 两端：输入开关 + 静态旁路 / 输出开关
    box(m.steel, 0.8, 0.7, 0.9, -4.375, 0.25, 0.1); for (let k = 0; k < 6; k++) box(m.dark, 0.7, 0.03, 0.8, -4.375, 0.32 + k * 0.1, 0.1);
    this.upsSw = [-4.375, 4.375].map((x) => {
      box(m.dark, 0.72, 0.56, 0.42, x, 1.45, 0.4);
      const h = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.3, 0.06), new THREE.MeshBasicMaterial({ color: 0x35b56a, toneMapped: false })); h.position.set(x, 1.73, 0.63); g.add(h); return h;
    });
    this.part(g, -4.375, 1.25, 0.1, 1.2, 2.3, 1.5, { name: '输入开关 / 静态旁路', info: () => (sim.sns[cur().sn].txs[cur().side].live ? '市电输入正常' : '输入中断') });
    this.part(g, 4.375, 1.25, 0.1, 1.2, 2.3, 1.5, { name: '输出开关', info: () => { const md = cur().mode; return md === 'fault' ? '保护跳闸：故障 UPS 已隔离' : md === 'dead' ? '无输出' : md === 'unstable' ? '输出电压波动，保护即将动作' : `合闸 · ${cur().volt.toFixed(0)} V`; } });
    // 铜排：交流输入 / 直流（接屋面电池间的电池柜）/ 交流输出
    box(m.copper, 7.6, 0.07, 0.03, -0.6, 2.4, -0.7); box(m.copper, 7.6, 0.07, 0.03, 0.6, 2.0, -0.5); box(m.cabBat, 5.7, 0.07, 0.03, 0, 2.2, -0.6); box(m.cabBat, 0.08, 0.55, 0.03, 0, 2.2, -0.6);
    for (const cx of BAYS) for (const [dx, y, z] of [[-0.4, 2.4, -0.7], [0.4, 2.0, -0.5]]) box(m.copper, 0.05, 0.4, 0.03, cx + dx, y - 0.4, z);
    box(m.copper, 0.05, 0.7, 0.03, -4.375, 1.73, -0.7); box(m.copper, 0.05, 0.3, 0.03, 4.375, 1.73, -0.5);
    this.part(g, 0, 2.2, -0.6, 5.7, 0.14, 0.1, { name: '直流母线（接屋面电池间）', info: () => `每台 UPS 一个电池柜 · 电池 SOC ${pctS(cur().soc)}${cur().mode === 'battery' ? ' · 放电中' : ''}` });
    this.upsPaths = {
      IN: [[-4.375, 1.75, -0.7], [-4.375, 2.43, -0.7], [3.2, 2.43, -0.7]],
      DC1: [[0, 2.9, -0.6], [0, 2.23, -0.6], [2.8, 2.23, -0.6]], DC2: [[0, 2.9, -0.6], [0, 2.23, -0.6], [-2.8, 2.23, -0.6]],
      OUT: [[-3.2, 2.03, -0.5], [4.375, 2.03, -0.5], [4.375, 1.75, -0.5]],
    };
    this.upsFlow = makeFlow(this, 72, 0.16); g.add(this.upsFlow);
  },

  // ---------- 进入 / 退出 ----------
  openInside(id) {
    const v = this.vis[id];
    if (!v || !INSIDE[v.kind]) return false;
    if (this.cab && this.cab.v !== v) this.restoreCab();
    if (!this.cab) {
      let g, others = [], hide = [v], h = v.h;
      if (v.kind === 'rack' || v.kind === 'ic') {
        // 让出视线：对面一排和左右相邻的机柜下沉
        others = this.visList.filter((o) => o !== v && o.sn === v.sn && (o.row !== v.row || Math.abs(o.col - v.col) === 1));
        g = this.cabG; g.rotation.y = v.face > 0 ? 0 : Math.PI; g.scale.set(...v.sc);   // 内部模型和外壳一样缩到真实尺寸
        this.cabRack.visible = v.kind === 'rack'; this.cabIc.visible = v.kind === 'ic';
        this.nodeOut = null; this.sledN = null; this.sledK = 0; this.sled.visible = false; this.npuOpen = null; this.npuG.visible = false;
      } else if (v.kind === 'sto') {
        g = this.stoG; g.scale.set(...v.sc);
      } else if (v.kind === 'cdu') {
        const ps = this.sim.sns[v.comp.sn].pumps, pv = ps.map((p) => this.vis[p.id]).filter(Boolean);
        hide.push(...pv);   // 泵 / 单台 TMU 的外壳一起收起
        if (ps.length > 2) {
          // 当前一代：4 台 TMU 的内部模型对到场景里那 4 台柜子的位置上（整组按 side 左右镜像）
          g = this.tmuG; g.scale.x = v.side;
          pv.forEach((o, n) => { const u = this.tmuUnits[n]; if (!u) return; u.g.position.set((o.x - v.x) * v.side, 0, o.z - v.z); u.g.rotation.y = o.q ? -Math.PI / 2 : 0; });
        } else { g = this.cduG; g.scale.x = v.side; }
      } else {
        g = this.upsG; g.scale.set(v.sc[0], 1, 1);   // 图纸布局的电力室里 UPS 柜列画得短一些，内部模型跟着缩
        // 一个超节点的 A、B 两排 UPS 前后挨着（A 在前）：看 B 的内部时把前面的 A 下沉，让出视线
        const front = this.vis[this.sim.sns[v.comp.sn].upss[0].id];
        if (front && front !== v) others = [front];
      }
      // 进到机柜里面时，把 2F 柜顶上方的冷却支管和配电小母线收起来，否则正好挡在镜头和机柜之间
      if (v.kind === 'rack' || v.kind === 'ic' || v.kind === 'sto') {
        const R = v.root;
        this.dimmed = ['cooling', 'power'].flatMap((sy) => [R.nodes[`1${sy}`], R.dyn[sy]]).filter((n) => n && n.visible);
        for (const n of this.dimmed) n.visible = false;
      }
      v.batch.body.parent.add(g); g.position.set(v.x, 0, v.z);
      g.add(this.inTag); this.inTag.position.set(0, h + 0.3, 0);
      this.cab = { v, g, others, hide, k: 0, target: 1 };
      if (g === this.cabG) this.layCab();
    }
    this.cab.target = 1;
    return true;
  },

  closeCabinet() { if (this.cab) { this.cab.target = 0; this.nodeOut = null; this.npuOpen = null; } },

  restoreCab() {
    const cb = this.cab; if (!cb) return;
    for (const o of cb.others.concat(cb.hide)) { o.sy = 1; this.setInst(o); }
    if (this.dimmed) { for (const n of this.dimmed) n.visible = true; this.dimmed = null; }
    cb.g.visible = false; this.inTag.visible = false; this.cab = null; this.nodeOut = null; this.npuOpen = null;
  },

  // 每帧：开合动画 + 当前内部模型的状态
  updateInside(dt) {
    const cb = this.cab; if (!cb) return;
    if (cb.k !== cb.target) {
      const d = cb.target - cb.k, s = dt / 1.2;
      cb.k = Math.abs(d) <= s ? cb.target : cb.k + Math.sign(d) * s;
      const sk = smooth(cb.k);
      for (const o of cb.others) { o.sy = 1 - 0.985 * sk; this.setInst(o); }
      for (const o of cb.hide) { o.sy = cb.k > 0.5 ? 0.001 : 1; this.setInst(o); }
      cb.g.visible = cb.k > 0.5;
      if (cb.k === 0 && cb.target === 0) { this.restoreCab(); return; }
    }
    if (!cb.g.visible) return;
    const kind = cb.v.kind;
    if (kind === 'cdu') this.updateCdu(dt); else if (kind === 'ups') this.updateUps(dt); else if (kind === 'sto') this.updateSto(); else this.updateCabinet(dt);
  },

  // 内部视图里唯一的常驻标注：只有异常时才出现
  insideAlert() {
    const cb = this.cab; if (!cb || !cb.g.visible) return;
    const c = cb.v.comp, sim = this.sim, pod = sim.pods[c.pod];
    let t = '', st = 'warn';
    if (c.type === 'rack' || c.type === 'ic') {
      const sn = sim.sns[c.sn], lost = sn.upss.filter((u) => !u.feedOK).map((u) => u.side);
      const ufs = c.type === 'rack' ? c.uf.filter((x) => !x.cleared && (x.mode.type === 'hard' || x.detected)) : [];
      if (c.fault) { t = c.type === 'rack' ? '整柜掉电' : '互联柜离线'; st = 'fault'; }
      else if (ufs.length) { const x = ufs[0]; t = `${this.sim.unitName(x.path).split(' / ').slice(1).join(' / ')}：${x.mode.name}`; st = x.mode.type === 'hard' ? 'fault' : 'warn'; }
      else if (!c.powered) { t = 'A/B 双路失电'; st = 'fault'; }
      else if (c.off) { t = '过温保护下电'; st = 'fault'; }
      else if (sn.cdu.flow < 0.8) t = `冷却液流量 ${pctS(sn.cdu.flow)}${c.type === 'rack' ? ` · 结温 ${c.temp.toFixed(0)}°C` : ''}`;
      else if (c.type === 'rack' && c.limit < 0.97) t = `NPU 降频至 ${pctS(c.freq)}${lost.length ? ` · ${lost.join('/')} 路失电` : ''}`;
      else if (lost.length) t = `${lost.join('/')} 路失电 · 单路供电`;
      else if (c.type === 'ic' && sn.reconv > 0) t = '光路保护倒换中';
    } else if (c.type === 'cdu') {
      const pf = sim.sns[c.sn].pumps.map((p, i) => (p.fault ? i + 1 : 0)).filter(Boolean);
      if (c.fault) { t = '整机故障 · 二次侧断流'; st = 'fault'; }
      else if (pf.length) t = `${sim.sns[c.sn].pumps.length > 2 ? 'TMU' : '泵'} ${pf.join('/')} 故障 · 流量 ${pctS(c.flow)}`;
    } else if (c.type === 'ups' && c.mode !== 'online') { t = UPS_MODE[c.mode]; st = c.mode === 'battery' ? 'warn' : 'fault'; }
    else if (c.type === 'sto') { if (c.fault) { t = '存储柜离线'; st = 'fault'; } else if (pod.stoState === 'degraded') t = '降级运行：重构另一柜的数据'; else if (pod.stoState === 'down') { t = `本${ZONE_WORD === 'POD' ? ' POD ' : ZONE_WORD}存储不可用`; st = 'fault'; } }
    this.inTag.visible = !!t;
    if (t) { this.inTagEl.firstChild.textContent = t; this.inTagEl.dataset.st = st; }
  },

  // 机柜内部：64 个 NPU（或交换端口）指示灯、电源框 A/B、分水器流动、抽出的节点
  updateCabinet(dt) {
    const v = this.cab.v, comp = v.comp, sim = this.sim, pod = sim.pods[comp.pod], sn = sim.sns[comp.sn], T = this.time, mesh = this.cabNpu;
    const thermal = this.viewMode === 'thermal', pulse = 0.45 + 0.55 * Math.sin(T * 9) ** 2;
    if (v.kind === 'rack') {
      // 托盘抽出 / 推回
      const tgt = this.nodeOut != null ? 1 : 0;
      if (this.sledK !== tgt) {
        const d = tgt - this.sledK, s = dt / 1.1;
        this.sledK = Math.abs(d) <= s ? tgt : this.sledK + Math.sign(d) * s;
        if (this.sledK === 0) this.sledN = null;
        this.layCab();
      }
      this.sled.visible = this.sledN != null;
      const nodes = sim.rackUnits(comp);
      // NPU 状态 → 颜色：正常随负载闪动；降频琥珀；故障红闪；掉队橙闪；已检出静默错误紫；被隔离灰
      const colorOf = (x, nd, n, i, lamp) => {
        const st = nd.iso && x.st !== 'fault' && x.st !== 'off' ? 'iso' : x.st;
        if (st === 'fault') return _c.setHex(0xe5383b).multiplyScalar(pulse);
        if (st === 'off') return _c.setHex(lamp ? 0x30353c : 0x5a6068);
        if (st === 'slow') return _c.setHex(0xf57c20).multiplyScalar(0.6 + 0.4 * Math.sin(T * 5) ** 2);
        if (st === 'sdc') return _c.setHex(0x8a5cd6);
        if (st === 'recover') return _c.setHex(0x2f8cf0).multiplyScalar(0.6 + 0.4 * Math.sin(T * 4) ** 2);   // 减卡缩容演示：恢复中
        if (st === 'iso') return _c.setHex(lamp ? 0x7f8b97 : 0x8f969d);
        if (thermal) return _c.setHSL(0.62 * (1 - clamp01((nd.temp + (i % 3) * 0.8 - 40) / 60)), lamp ? 1 : 0.9, 0.5);
        if (!lamp) return _c.setHex(st === 'warn' ? 0xe0a040 : 0xc98a4b);
        if (st === 'ok') return _c.setHex(0x14401f).lerp(_c2.setHex(0x52e07f), 0.3 + 0.7 * nd.util * (0.72 + 0.28 * Math.sin(T * 5 + n * 1.7 + i * 2.3)));
        return _c.setHex(st === 'warn' ? 0xf5a020 : 0x7f93a8);
      };
      if (this.sledN != null) {
        this.sled.position.set(0, NODE_Y(this.sledN) + 0.012, 0.2 + SLED_OUT * smooth(this.sledK));
        const nd = nodes[this.sledN], open = this.npuOpen;
        for (let i = 0; i < 8; i++) {
          this.sledNpu.setColorAt(i, colorOf(nd.npu[i], nd, this.sledN, i, false));
          const q = this.npuPos[i];
          if (i === open) _m.makeScale(0, 0, 0); else _m.makeTranslation(q[0], q[1] + 0.015, q[2]);
          this.sledNpu.setMatrixAt(i, _m);
        }
        this.sledNpu.instanceColor.needsUpdate = true; this.sledNpu.instanceMatrix.needsUpdate = true;
        // 打开的 NPU：冷板抬起，每个 AICore 按状态 / 频率着色
        this.npuG.visible = open != null;
        if (open != null) {
          this.npuK = Math.min(1, this.npuK + dt / 0.9);
          this.npuLid.position.set(0, 0.016 + 0.05 * smooth(this.npuK), -0.105 * smooth(this.npuK));   // 冷板像掀盖一样向后翻开
          this.npuLid.rotation.x = -1.15 * smooth(this.npuK);
          const cores = sim.npuCores(comp, this.sledN, open), x = nd.npu[open];
          for (const k of cores) {
            if (k.st === 'fault') _c.setHex(0xe5383b).multiplyScalar(pulse);
            else if (k.st === 'slow') _c.setHex(0xf57c20).multiplyScalar(0.6 + 0.4 * Math.sin(T * 5) ** 2);
            else if (k.st === 'sdc') _c.setHex(0x8a5cd6);
            else if (k.st === 'off') _c.setHex(0x3a3f46);
            else if (k.st === 'iso') _c.setHex(0x8f969d);
            else if (thermal) _c.setHSL(0.62 * (1 - clamp01((k.temp - 40) / 60)), 0.9, 0.5);
            else {
              // 每个核按自己的频率闪动：降频后闪得更慢、更暗（功率封顶时所有核一起慢下来）
              const ph = (this.corePh ||= new Float32Array(CORES_PER_NPU)); ph[k.c] += dt * 15 * k.freq * k.freq;
              _c.setHex(0x0f3a20).lerp(_c2.setHex(k.st === 'warn' ? 0xf5a020 : 0x35c46a), 0.2 + 0.8 * k.freq * (0.5 + 0.5 * Math.sin(ph[k.c] + k.c * 1.3)));
            }
            this.npuCore.setColorAt(k.c, _c);
          }
          this.npuCore.instanceColor.needsUpdate = true;
          const hb = x.part === 'hbm' && (x.st === 'fault' || !!x.ft);
          this.npuHbm.forEach((o, i) => o.material.color.setHex(hb && i === 0 ? 0xe5383b : 0x2b3038));
        }
      }
      for (let n = 0; n < 8; n++) for (let i = 0; i < 8; i++) mesh.setColorAt(n * 8 + i, colorOf(nodes[n].npu[i], nodes[n], n, i, true));
      this.cabL1.forEach((o, i) => o.material.color.setHex(comp.uf.some((u) => !u.cleared && u.kind === 'l1' && u.l === i) ? 0xe5383b : comp.powered ? 0x35b56a : 0x30353c));
      // 128 只出柜光模块：所在互联刀片对应的互联柜离线时这 32 只变暗；保护倒换时闪烁；被注入故障的那只变红
      for (let i = 0; i < 128; i++) {
        const icab = sn.ics[i >> 5];
        if (i < 4 && comp.uf.some((u) => !u.cleared && u.kind === 'opt' && u.o === i)) _c.setHex(0xe5383b);
        else if (!comp.powered || icab.fault || !icab.powered) _c.setHex(0x30353c);
        else if (sn.reconv > 0) _c.setHex(Math.sin(T * 14 + i) > 0 ? 0xf5a020 : 0x3a2c08);
        else _c.setHex(0x1c5a34).lerp(_c2.setHex(0x52e07f), 0.4 + 0.6 * comp.util * (0.5 + 0.5 * Math.sin(T * 7 + i * 2.1)));
        this.cabOptI.setColorAt(i, _c);
      }
      this.cabOptI.instanceColor.needsUpdate = true;
    } else {
      // 互联设备面板：一列对应一个计算柜，那个柜掉电或故障时这一列熄灭
      const racks = sn.racks;
      for (let i = 0; i < 512; i++) {
        const rk = racks[i % 16];
        if (comp.fault) _c.setHex(0xe5383b).multiplyScalar(pulse);
        else if (!comp.powered || rk.fault || !rk.powered) _c.setHex(0x30353c);
        else if (sn.reconv > 0) _c.setHex(Math.sin(T * 14 + i) > 0 ? 0xf5a020 : 0x3a2c08);
        else _c.setHex(0x0c3a4a).lerp(_c2.setHex(0x35d0ff), 0.3 + 0.7 * rk.util * (0.5 + 0.5 * Math.sin(T * 6 + i * 1.9)));
        this.icPort.setColorAt(i, _c);
      }
      this.icPort.instanceColor.needsUpdate = true;
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    sn.upss.forEach((u, i) => this.cabPsu[i].material.color.setHex(u.feedOK ? (i ? C_FEED_B : C_FEED_A) : comp.powered ? C_RED : 0x30353c));
    // 冷却液：供水自下而上、回水自上而下，速度 = CDU 二次侧流量
    const fl = this.cabFlow, flow = sn.cdu.flow, on = flow > 0.08;
    fl.userData.off = ((fl.userData.off || 0) + dt * 0.9 * flow) % 1;
    runFlow(fl, 0, 12, this.cabPaths[0], fl.userData.off, this.waterColor(pod.tfws), on);
    runFlow(fl, 12, 12, this.cabPaths[1], fl.userData.off, _c2.setHex(sn.temp > 85 ? C_RED : C_RETURN), on);
  },

  updateSto() {
    const c = this.cab.v.comp, pod = this.sim.pods[c.pod], T = this.time, busy = this.sim.jobs.some((j) => this.sim.sns[j.sn].pod === c.pod && (j.saving > 0 || (j.inc && j.inc.cur.mech === 'R-CKPT')));
    for (let i = 0; i < 288; i++) {
      if (c.fault) _c.setHex(0xe5383b).multiplyScalar(0.5 + 0.5 * Math.sin(T * 9) ** 2);
      else if (pod.feedsMax === 0) _c.setHex(0x30353c);   // 存储柜跟 POD 走：4 个超节点的供电单元全失电才掉电（和 sim 一致）
      else if (pod.stoState === 'degraded') _c.setHex(Math.sin(T * 9 + i * 1.7) > 0.2 ? 0xf5a020 : 0x35b56a);
      else _c.setHex(busy && Math.sin(T * 13 + i * 2.3) > 0.3 ? 0x16b2f2 : Math.sin(T * 3 + i * 0.9) > 0.92 ? 0x16b2f2 : 0x35b56a);
      this.stoLed.setColorAt(i, _c);
    }
    this.stoLed.instanceColor.needsUpdate = true;
  },

  updateCdu(dt) {
    if (this.cab.g === this.tmuG) return this.updateTmu(dt);
    const c = this.cab.v.comp, sim = this.sim, sn = sim.sns[c.sn], pod = sim.pods[c.pod], fl = this.cduFlow, P = this.cduPaths;
    this.cduPumps.forEach((o, i) => {
      const ps = this.cduGroup(sn, i), bad = ps.some((p) => p.fault), stop = ps.every((p) => p.fault);
      o.mat.color.setHex(bad ? 0xe5383b : c.fault ? 0x596370 : ps.some((p) => p.boosted) ? 0x2f8cf0 : 0x3f7896);
      o.fan.rotation.y += dt * (stop || c.fault ? 0 : Math.max(...ps.map((p) => (p.fault ? 0 : p.speed))) * 36);
    });
    this.cduScreen.material.color.setHex(c.fault ? 0xe5383b : c.flow < 0.9 ? 0xf5a020 : 0x35b56a);
    const u = fl.userData; u.a = ((u.a || 0) + dt * 0.5 * c.flow) % 1; u.b = ((u.b || 0) + dt * 0.45) % 1;
    const on = c.flow > 0.08, priOn = pod.nCH > 0 || pod.tfws < 45;
    runFlow(fl, 0, 22, P.SEC_S, u.a, _c.setHex(0x16b2f2), on);
    runFlow(fl, 22, 16, P.SEC_R, u.a, _c2.setHex(sn.temp > 85 ? C_RED : C_RETURN), on);
    runFlow(fl, 38, 13, P.PRI_S, u.b, this.waterColor(pod.tfws), priOn);
    runFlow(fl, 51, 13, P.PRI_R, u.b, _c2.setHex(C_RETURN), priOn);
  },

  updateTmu(dt) {
    const c = this.cab.v.comp, sim = this.sim, sn = sim.sns[c.sn], pod = sim.pods[c.pod], P = this.tmuPaths, U = this.tmuUnitPaths;
    const priOn = pod.nCH > 0 || pod.tfws < 45, cold = this.waterColor(pod.tfws), hot = sn.temp > 85 ? C_RED : C_RETURN;
    this.tmuUnits.forEach((o, n) => {
      const p = sn.pumps[n]; if (!p) return;
      const run = !p.fault && !c.fault, u = o.flow.userData;
      o.mat.color.setHex(p.fault ? 0xe5383b : c.fault ? 0x596370 : p.boosted ? 0x2f8cf0 : 0x3f7896);
      o.scr.material.color.setHex(p.fault ? 0xe5383b : c.fault ? 0x596370 : p.boosted ? 0x2f8cf0 : 0x35b56a);
      o.fan.rotation.y += dt * (run ? p.speed * 36 : 0);
      u.a = ((u.a || 0) + dt * 0.55 * (run ? p.speed : 0)) % 1; u.b = ((u.b || 0) + dt * 0.45) % 1;
      runFlow(o.flow, 0, 14, U.U_SEC_S, u.a, _c.setHex(0x16b2f2), run && c.flow > 0.08);
      runFlow(o.flow, 14, 10, U.U_SEC_R, u.a, _c2.setHex(hot), run && c.flow > 0.08);
      runFlow(o.flow, 24, 10, U.U_PRI_S, u.b, cold, priOn && run);
      runFlow(o.flow, 34, 10, U.U_PRI_R, u.b, _c2.setHex(C_RETURN), priOn && run);
    });
    this.tmuScreen.material.color.setHex(c.fault ? 0xe5383b : c.flow < 0.9 ? 0xf5a020 : 0x35b56a);
    const fl = this.tmuFlow, u = fl.userData; u.a = ((u.a || 0) + dt * 0.5 * c.flow) % 1; u.b = ((u.b || 0) + dt * 0.45) % 1;
    const on = c.flow > 0.08;
    runFlow(fl, 0, 18, P.SEC_S, u.a, _c.setHex(0x16b2f2), on);
    runFlow(fl, 18, 18, P.SEC_R, u.a, _c2.setHex(hot), on);
    runFlow(fl, 36, 14, P.PRI_S, u.b, cold, priOn);
    runFlow(fl, 50, 14, P.PRI_R, u.b, _c2.setHex(C_RETURN), priOn);
  },

  updateUps(dt) {
    const u = this.cab.v.comp, sim = this.sim, T = this.time, md = u.mode, fl = this.upsFlow, P = this.upsPaths;
    const feed = u.side === 'A' ? C_FEED_A : C_FEED_B, inOK = sim.sns[u.sn].txs[u.side].live;
    for (let i = 0; i < BAYS.length * UPS_ROWS; i++) {
      if (md === 'online') _c.setHex(0x35b56a);
      else if (md === 'battery') _c.setHex(0xf5a020);
      else if (md === 'bypass') _c.setHex(0xe5383b).multiplyScalar(0.45);   // 逆变器关闭：功率模块不工作，电从旁路走
      else if (md === 'unstable') _c.setHex(Math.sin(T * 17 + i * 2.1) > 0 ? 0xe5383b : 0xf5a020);
      else if (md === 'fault') _c.setHex(0xe5383b).multiplyScalar(0.55 + 0.45 * Math.sin(T * 5) ** 2);
      else _c.setHex(0x30353c);
      this.upsLed.setColorAt(i, _c);
      this.upsMod.setColorAt(i, _c.setHex(md === 'dead' ? 0x7a8088 : md === 'fault' ? 0xa9a2a2 : 0xb9c1c9));
    }
    this.upsLed.instanceColor.needsUpdate = true; this.upsMod.instanceColor.needsUpdate = true;
    this.upsSw[0].material.color.setHex(inOK ? 0x35b56a : 0x596370);
    this.upsSw[1].material.color.setHex(md === 'fault' || md === 'dead' ? 0xe5383b : md === 'unstable' ? (Math.sin(T * 20) > 0 ? 0xe5383b : 0xf5a020) : 0x35b56a);
    const s = fl.userData; s.k = ((s.k || 0) + dt * (0.25 + 0.3 * (u.load / UPS_CAP))) % 1;
    runFlow(fl, 0, 24, P.IN, s.k, _c.setHex(C_SRC), inOK && (md === 'online' || md === 'bypass'));
    runFlow(fl, 24, 10, P.DC1, s.k, _c.setHex(0xf5a020), md === 'battery');
    runFlow(fl, 34, 10, P.DC2, s.k, _c.setHex(0xf5a020), md === 'battery');
    runFlow(fl, 44, 28, P.OUT, md === 'unstable' ? s.k + Math.random() * 0.02 : s.k, _c.setHex(md === 'unstable' ? C_RED : feed), u.feedOK || (md === 'unstable' && Math.sin(T * 38) > -0.2));
  },
};
