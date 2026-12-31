// 园区（露天）、机房楼外观、POD 内的设备布置。这些方法混入 Twin（见 scene.js 末尾）。
import * as THREE from 'three';
import { UPS_CAP } from '../../sim/sim.js';
import { WINGS as BUILDINGS, NPB, DC_X, GEN_ROW_Z, GEN_BLD_Z } from './common.js';
import { CAB_H, GEN_SLOTS, GEN_POS, TANK_Z } from './common.js';
import { CAMPUS, GEN_SITES, HV_SITES, groupOrigin, levels } from '../../model/campus.ts';
import { PLAN_Y, PLAN_MID, PLAN_PITCH, PITCH, HALF_D, B_HALF, FLOOR_Y, BLD_POS, podLX, SN_POS, RACK_PITCH, ROW_Z, C_FEED_A, C_FEED_B, C_SRC, C_SUPPLY, C_RETURN, C_CW, C_RED, STATUS_COLOR, _m, _c } from './common.js';

export const siteMethods = {
  // ---------- 园区（露天）----------
  buildCampus() {
    const R = this.croot, m = this.m, c = this.sim.comps;
    const S = this.node(R, 0, 'struct');
    const box = (...a) => this.box(S, ...a), cyl = (...a) => this.cyl(S, ...a);
    const ball = (mat, r, x, y, z, sy = 1) => { _m.makeScale(1, sy, 1).setPosition(x, y, z); this.add(S, mat, new THREE.SphereGeometry(r, 8, 6)); };
    const hint = (name, desc, x, z, w, h, d) => this.hint(S, name, desc, x, 0, z, w, h, d);

    // 场坪、周边田野与市政道路（园区不是悬在空白里）
    box(m.ground, 9000, 0.2, 9000, 600, -0.62, -150);
    for (const [x, z, w, d, mt] of [[-560, 330, 520, 300, m.field1], [380, 420, 640, 360, m.field2], [1100, 360, 700, 300, m.field1], [-1100, -300, 500, 420, m.field2], [600, -900, 900, 380, m.field1], [2100, -100, 420, 520, m.field2]]) box(mt, w, 0.2, d, x, -0.52, z);
    box(m.asphalt, 5200, 0.25, 11, 600, -0.55, 200); for (let x = -1990; x <= 3190; x += 14) box(m.line, 6, 0.04, 0.2, x, -0.3, 200);
    box(m.asphalt, 9, 0.05, 26, 60, -0.4, 188);
    for (const [x, z, w, h, d] of [[-430, 250, 90, 11, 46], [-300, 262, 60, 8, 30], [330, 300, 120, 12, 52], [520, 246, 70, 9, 40], [980, 270, 110, 10, 48], [1420, 250, 80, 13, 44], [-980, -420, 60, 8, 60]]) {
      box(m.shed, w, h, d, x, -0.4, z); box(m.shedRoof, w + 1, 0.5, d + 1, x, h - 0.4, z);   // 周边厂房
    }
    box(m.pad, 420, 0.4, 282, 40, -0.4, 35);   // 场坪：西端降压站，中间两栋方形 DC，南边一条是柴发楼

    // 园区道路、标线、路缘绿化
    for (const z of [84, -84]) { box(m.asphalt, 414, 0.05, 8, 40, 0, z); for (let x = -162; x <= 242; x += 9) box(m.line, 3.6, 0.02, 0.18, x, 0.05, z); }
    for (const x of [-160, 240]) { box(m.asphalt, 7, 0.05, 176, x, 0, 0); for (let z = -80; z <= 80; z += 9) box(m.line, 0.18, 0.02, 3.6, x, 0.05, z); }
    for (const z of [34.5, -34.5]) box(m.asphalt, 316, 0.05, 5, 78, 0, z);   // 核心区底层的检修通道
    box(m.asphalt, 8, 0.05, 88, 60, 0, 132);
    for (const z of [73.5, -73.5]) box(m.grass, 380, 0.04, 6, 40, 0, z);
    for (const z of [78.6, 89.4, -78.6, -89.4]) box(m.curb, 414, 0.14, 0.3, 40, 0, z);
    // 路灯
    for (let x = -150; x <= 240; x += 30) for (const z of [89.8, -89.8]) { cyl(m.fence, 0.1, 7.5, x, 0, z, { seg: 6 }); box(m.dark, 0.35, 0.12, 1.5, x, 7.4, z - Math.sign(z) * 0.6); }

    // 围墙与大门、门卫
    const rail = (w, d, x, z) => { for (const y of [1.0, 2.1]) box(m.fence, w, 0.08, d, x, y, z); };
    rail(222, 0.08, -59, 176); rail(182, 0.08, 159, 176); rail(420, 0.08, 40, -106); rail(0.08, 282, -170, 35); rail(0.08, 282, 250, 35);
    for (let x = -170; x <= 250; x += 10) { if (x < 52 || x > 68) cyl(m.fence, 0.07, 2.3, x, 0, 176, { seg: 6 }); cyl(m.fence, 0.07, 2.3, x, 0, -106, { seg: 6 }); }
    for (let z = -96; z <= 170; z += 10) for (const x of [-170, 250]) cyl(m.fence, 0.07, 2.3, x, 0, z, { seg: 6 });
    box(m.white, 3.4, 3, 3.4, 68.8, 0, 173.3); box(m.dark, 4.2, 0.2, 4.2, 68.8, 3, 173.3); box(m.glass, 3.5, 1.1, 3.5, 68.8, 1.2, 173.3);
    box(m.line, 7.6, 0.12, 0.12, 60, 1.05, 176);   // 道闸
    hint('园区大门 / 门卫', '人车分流入口', 64, 174, 14, 4, 6);

    // 树：围墙内侧一圈针叶 + 南侧草坪阔叶，园区外零散树丛
    const pine = (x, z, s = 1) => { cyl(m.trunk, 0.25 * s, 1.6 * s, x, 0, z, { seg: 6 }); cyl(m.tree, 1.7 * s, 4.6 * s, x, 1.4 * s, z, { rt: 0.05, seg: 8 }); };
    const leaf = (x, z, s = 1, y0 = 0) => { cyl(m.trunk, 0.28 * s, 2.6 * s, x, y0, z, { seg: 6 }); ball(m.tree2, 2.3 * s, x, y0 + 4.1 * s, z, 0.85); ball(m.tree, 1.6 * s, x + 0.9 * s, y0 + 3.3 * s, z + 0.6 * s, 0.8); };
    for (let x = -140, i = 0; x <= 230; x += 20, i++) for (const z of [73.5, -73.5]) leaf(x + (z > 0 ? 0 : 10), z, 0.62 + (i % 3) * 0.06);
    for (let i = 0; i < 260; i++) {
      const a = i * 2.399, r = 250 + ((i * 37) % 53) * 30, x = Math.cos(a) * r * 1.25, z = Math.sin(a) * r;
      if (Math.abs(z - 200) < 14 || (x > -720 && x < 1120 && z > -960 && z < 195)) continue;
      (i % 3 ? leaf : pine)(x, z, 1.1 + (i % 4) * 0.15, -0.4);
    }

    // 运维中心 + 停车场
    box(m.white, 26, 10, 12, 112, 0, 99); box(m.dark, 26.6, 0.3, 12.6, 112, 10, 99);
    for (const y of [2, 5.7]) box(m.glass, 26.1, 1.6, 12.1, 112, y, 99);
    box(m.dark, 7, 0.25, 3, 112, 3.4, 92); box(m.glass, 5, 3.2, 0.2, 112, 0.1, 92.9); box(m.light, 3, 1.2, 2, 106, 10.3, 99);
    box(m.asphalt, 30, 0.05, 11, 80, 0, 99);
    for (let i = 0; i < 9; i++) box(m.line, 0.12, 0.02, 4.6, 68.2 + i * 3.1, 0.06, 99);
    [m.car1, m.car2, m.car1, m.car3, m.car2, m.car1, m.car3, m.car1].forEach((cm, i) => { if (i !== 2 && i !== 5) { box(cm, 1.85, 0.8, 4.3, 69.7 + i * 3.1, 0.1, 99); box(m.glass, 1.7, 0.6, 2.3, 69.7 + i * 3.1, 0.9, 98.8); } });
    hint('运维中心 ROC', '集中监控 · 调度 · 值班', 112, 99, 27, 11, 13);

    // 消防 / 补水池
    for (const x of [-144, -131]) { cyl(m.white, 4.6, 8, x, 0, 99, { seg: 24 }); cyl(m.light, 4.75, 1.1, x, 8, 99, { rt: 0.4, seg: 24 }); box(m.steel, 0.5, 8, 0.3, x + 4.7, 0, 99); }
    hint('消防 / 冷却补水池', '2 × 500 m³', -137.5, 99, 24, 9.5, 10);

    // 110kV 变电站：碎石场地、围栏、主变防火墙、门型构架、GIS 室、进线铁塔（线路从西侧进入）
    box(m.gravel, 52, 0.05, 52, -124, 0, 0);
    for (const y of [0.9, 1.8]) { for (const z of [-26, 26]) box(m.fence, 52, 0.06, 0.06, -124, y, z); for (const x of [-150, -98]) box(m.fence, 0.06, 0.06, 52, x, y, 0); }
    this.equip('utility', R, 0, 'power', 'utility', -124, 0);
    for (const z of [-6.5, 6.5]) box(m.concrete, 6.5, 5.2, 0.4, -124, 0, z);   // 主变之间的防火墙
    box(m.white, 9, 6.5, 30, -106, 0, 0); box(m.dark, 9.6, 0.3, 30.6, -106, 6.5, 0);   // GIS / 继保室
    for (const z of [-18, 0, 18]) box(m.steel, 0.5, 10.5, 0.5, -143, 0, z);
    box(m.steel, 0.5, 0.5, 37, -143, 10.5, 0);
    for (const [x, z] of [[-148, -24], [-148, 24], [-100, -24], [-100, 24]]) cyl(m.steel, 0.12, 22, x, 0, z, { rt: 0.03, seg: 6 });   // 避雷针
    const wires = [];
    const sag = (ax, ay, az, bx, by, bz, k) => { // 悬链线近似
      for (let i = 0; i < 10; i++) for (const t of [i / 10, (i + 1) / 10]) wires.push(ax + (bx - ax) * t, ay + (by - ay) * t - k * 4 * t * (1 - t), az + (bz - az) * t);
    };
    for (const z0 of [-9, 9]) {
      for (const px of [-200, -305, -430]) {
        const py = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 2.6, 28, 4, 7), m.lattice); py.position.set(px, 14, z0); py.rotation.y = Math.PI / 4; S.add(py);
        for (const y of [19, 23.5]) box(m.steel, 0.3, 0.3, 8, px, y, z0);
      }
      for (const d of [-1, 0, 1]) {
        const wz = z0 + d * 2.9, wy = d ? 19.2 : 23.7;
        sag(-900, wy, wz, -430, wy, wz, 12); sag(-430, wy, wz, -305, wy, wz, 4); sag(-305, wy, wz, -200, wy, wz, 3.5);
        sag(-200, wy, wz, -143, 10.8, z0 + d * 1.6, 2); sag(-143, 10.8, z0 + d * 1.6, -125.1, 5.6, (z0 > 0 ? 13 : -13) + d * 1.4, 0.4);
      }
    }
    const wg = new THREE.BufferGeometry(); wg.setAttribute('position', new THREE.Float32BufferAttribute(wires, 3));
    S.add(new THREE.LineSegments(wg, m.wire));
    hint('GIS / 继保室', '110kV 开关设备与保护', -106, 0, 10, 7, 31);

    // 中压配电房在降压站和 1 号楼之间
    this.equip('mv', R, 0, 'power', 'mv', -86, 0);
    // 两栋实心方形楼：南、中、北三排 POD，排与排之间是楼内通道（物流、运维，底层是电缆和管线夹层），东西山墙把整栋封成一个方块。
    // 进到某一排里看剖面时通道和山墙隐去，不挡视线
    const core = (this.coreG = new THREE.Group()); S.add(core);
    for (const dx of DC_X) {
      for (const cz of [27, -27]) {
        this.box(core, m.white, B_HALF * 2 + 0.6, 22.2, 29.5, dx, FLOOR_Y[0], cz); this.box(core, m.dark, B_HALF * 2 + 1, 0.3, 30, dx, FLOOR_Y[0] + 22.2, cz);
        this.box(core, m.roof, B_HALF * 2 - 0.4, 0.12, 28.6, dx, FLOOR_Y[0] + 22.5, cz);
        for (let x = -45; x <= 45; x += 30) this.box(core, m.glass, 8, 0.5, 20, dx + x, FLOOR_Y[0] + 22.5, cz);   // 屋面采光带
      }
      for (const e of [-1, 1]) {
        const x = dx + e * (B_HALF + 3.6);
        for (const cz of [27, -27]) { this.box(core, m.white, 6.6, 24.8, 38, x, FLOOR_Y[0], cz); this.box(core, m.dark, 7, 0.3, 38.4, x, FLOOR_Y[0] + 24.8, cz); for (const y of [3, 10.2, 17.2]) this.box(core, m.glass, 6.7, 1.4, 34, x, y, cz); }
      }
    }
    // 柴发楼：长方形，南端对着每栋 DC 一栋。每栋 3 组并机组，这两栋里各有两组是 1 号组团的（参与仿真），第三组给中间一排的 DC
    this.sim.gens.forEach((g, i) => { const [x, z] = GEN_POS[i]; this.equip(g.id, R, 0, 'power', 'gen', x, z); });
    DC_X.forEach((dx, k) => {
      const W = 70, D = 64, z0 = GEN_BLD_Z, h = 7.5;
      box(m.concrete, W, 0.1, D, dx, 0, z0);
      for (const s of [-1, 1]) { box(m.white, W, h, 0.4, dx, 0, z0 + s * D / 2); box(m.white, 0.4, h, D, dx + s * W / 2, 0, z0); box(m.dark, W - 6, 1.8, 0.5, dx, 2.2, z0 + s * D / 2); }
      for (let x = -W / 2; x <= W / 2 + 0.1; x += 10) box(m.steel, 0.5, 0.5, D, dx + x, h, z0);   // 屋面只画檩条，看得到里面的机组
      for (const s of [-1, 1]) box(m.dark, W + 0.8, 0.5, 0.9, dx, h, z0 + s * D / 2);
      for (const rz of GEN_ROW_Z.slice(2)) for (const [sx] of GEN_SLOTS) { const x = dx + sx, z = z0 + rz; box(m.white, 3.2, 3.4, 11, x, 0, z); box(m.dark, 2.6, 2.3, 0.06, x, 0.6, z + 5.52); }
      hint(`柴发楼 G${k + 1}`, '5 组 × 12 台柴发并机组。北边两排参与仿真（带逐柜仿真的 16 个 POD），南边三排带其余的 POD，只画了外观', dx, z0 + GEN_ROW_Z[3], 60, 4, 36);
    });
    for (const x of [81.8, 88.3]) for (const z of [-9, 9]) { cyl(m.white, 1.6, 10, x, 2.2, GEN_BLD_Z + z, { rx: Math.PI / 2, seg: 16 }); for (const dz of [-3, 3]) box(m.dark, 2.4, 0.7, 0.7, x, 0, GEN_BLD_Z + z + dz); }
    for (const s of [-1, 1]) { box(m.concrete, 16, 0.9, 0.3, 85, 0, GEN_BLD_Z + s * 17); box(m.concrete, 0.3, 0.9, 34, 85 + s * 8, 0, GEN_BLD_Z); }   // 防火堤
    hint('储油罐区', '4 × 50 m³ 柴油，满载可运行约 12 小时', 85, GEN_BLD_Z, 16, 5, 34);

    // 园区电缆沟（深色盖板上走电缆，粒子表示电能流向）
    const cab = (pts, mat, color, state, r = 0.2) => this.line(R, 'power', pts.map((p) => [...p, 0]), { r, mat, color, state, spacing: 3 });
    box(m.trench, 46, 0.06, 2.2, -100, 0, 0);
    cab([[-121.5, 0.15, 0], [-94, 0.15, 0]], m.cabSrc, C_SRC, () => ({ on: c.mv.source === 'utility', speed: 1 }), 0.26);
    if (this.sim.gen === 'gen2') { box(m.concrete, 16, 0.08, 24, -141, 0, 54); this.equip('bess', R, 0, 'power', 'bess', -141, 54); hint('园区构网型储能（变流升压舱）', '市电失压约 1 秒后带上负载，撑到柴发并机；平时削峰和支撑电网。电池在各栋楼的屋面', -141, 54, 14, 4, 22); (this.g2Tags = this.g2Tags || []).push(this.tag(this.croot.g, 'bld-tag grp-tag', '<b>构网型储能</b><span>失压 1 秒后带载</span>', -141, 12, 54)); cab([[-141, 0.15, 43.5], [-141, 0.15, 30], [-91, 0.15, 30], [-91, 0.15, 11]], m.cabSrc, C_SRC, () => ({ on: c.mv.source === 'bess', speed: 1 })); }
    this.sim.gens.forEach((g, i) => {
      // 柴发电缆：出柴发楼西墙，沿场坪西侧往北走到中压配电房
      const [x0, z0] = GEN_POS[i], zr = z0 + 6 + i * 0.4, xw = -81 - i * 1.6;
      cab([[x0 - 31, 0.15, z0], [x0 - 31, 0.15, zr], [xw, 0.15, zr], [xw, 0.15, 11]], m.cabSrc, C_SRC, () => ({ on: g.mode === 'running', speed: 1 }));
    });
    const live = () => ({ on: c.mv.live, speed: 1 });
    // A、B 两条中压干线：从中压配电房出来，分三支沿每一排 POD 的背面走楼内的电缆夹层，穿过两栋楼
    box(m.trench, 9.5, 0.06, 86, -71.5, 0, 0);
    for (const [x, y, mat, col, k] of [[-73.5, 0.15, m.cabA, C_FEED_A, 0], [-69.5, 0.32, m.cabB, C_FEED_B, 0.7]]) {
      for (const s of [1, -1]) cab([[-78, y, s * (4 + k)], [x, y, s * (4 + k)], [x, y, s * (40.8 - k)], [DC_X[1] + B_HALF - 1, y, s * (40.8 - k)]], mat, col, live, 0.24);
      cab([[x, y, -(13.2 + k)], [DC_X[1] + B_HALF - 1, y, -(13.2 + k)]], mat, col, live, 0.24);   // 中排
    }
    for (const z of [40.5, -40.5, -13.5]) box(m.trench, 296, 0.06, 1.8, 77, 0, z);
    this.buildPark(S);
  },

  // ---------- GW 级园区：1 号组团之外的 7 个组团和三座 220kV 变电站 ----------
  // 这些组团和 1 号组团同构，只画外观（楼体、屋面设备、能源中轴），不逐柜建模，也不参与事件仿真；规模和位置取自 model/campus.ts
  buildPark(S) {
    const m = this.m, sm = (this.farShell = this.shellMats());
    const box = (...a) => this.box(S, ...a), cyl = (...a) => this.cyl(S, ...a);
    const L = Object.fromEntries(levels().map((l) => [l.id, l])), num = (n) => n.toLocaleString('en-US');
    const H = 22.2, LEN = B_HALF * 2, Z = HALF_D + 0.25;
    this.groupTags = [];
    // 一排 POD 的外观：体块 + 立面分格 + 屋面的冷却塔和电池间（下一代是干冷器和锂电集装箱）。s = 1 正面朝南，-1 朝北
    const g2 = this.sim.gen === 'gen2';
    const rowLook = (bx, bz, s) => {
      const f = (dz) => bz + s * dz;
      box(sm.clad, LEN + 0.6, H, 2 * Z, bx, FLOOR_Y[0], bz);
      box(sm.dark, LEN + 1, 0.3, 2 * Z + 0.6, bx, FLOOR_Y[0] + H, bz);
      box(m.roof, LEN - 0.4, 0.12, 2 * Z - 0.6, bx, FLOOR_Y[0] + H + 0.3, bz);
      for (const y of [7, 14]) for (const k of [1, -1]) box(sm.trim, LEN + 0.7, 0.3, 0.06, bx, FLOOR_Y[0] + y - 0.2, bz + k * (Z + 0.04));
      for (const e of [-1, 1]) { const ex = bx + e * (B_HALF + 3.6); box(sm.clad, 6.6, H + 2.6, 16, ex, FLOOR_Y[0], bz); box(sm.dark, 7, 0.3, 16.4, ex, FLOOR_Y[0] + H + 2.6, bz); box(sm.glass, 2, H - 1.5, 0.1, ex, FLOOR_Y[0] + 1.2, f(8.06)); }
      for (let p = 0; p < NPB; p++) {
        const x = bx + (p - (NPB - 1) / 2) * PITCH, zf = Z + 0.06, y0 = FLOOR_Y[0];
        for (const k of [1, -1]) box(sm.dark, 0.9, H, 0.25, x - PITCH / 2, y0, bz + k * (Z + 0.12));
        box(sm.louver, 23, 3.6, 0.08, x - 1.2, y0 + 1.3, f(zf)); box(sm.dark, 2.4, 3.2, 0.1, x + 12.4, y0, f(zf));
        box(sm.glass, 25, 0.9, 0.08, x, y0 + 10.2, f(zf)); box(sm.louver, 15, 2.4, 0.08, x + 2, y0 + 15.8, f(zf)); box(sm.louver, 20, 2.2, 0.08, x, y0 + 16, f(-zf));
        const yr = FLOOR_Y[3];
        // 屋面冷却塔（下一代是干冷器），台数取 CAMPUS.pod.towers（当前一代没有冷机，不再按冷机台数画）
        for (let i = 0; i < CAMPUS.pod.towers; i++) {
          const tx = x + (i - (CAMPUS.pod.towers - 1) / 2) * 7;
          if (g2) { box(m.light, 5, 2.2, 5, tx, yr, f(4.5)); box(m.dark, 5.2, 0.3, 5.2, tx, yr, f(4.5)); for (const a of [-1.2, 1.2]) for (const b of [-1.2, 1.2]) cyl(m.steel, 1.0, 0.42, tx + a, yr + 2.2, f(4.5) + b, { seg: 10 }); }
          else { box(m.light, 5, 3.2, 5, tx, yr, f(4.5)); box(m.dark, 5.2, 0.35, 5.2, tx, yr, f(4.5)); cyl(m.steel, 1.8, 0.95, tx, yr + 3.2, f(4.5), { seg: 14 }); cyl(m.dark, 1.65, 0.06, tx, yr + 4.15, f(4.5), { seg: 14 }); }
        }
        // 下一代：屋面锂电集装箱（园区储能的电池）。当前一代：屋面电池间，两间小屋中间留管廊
        if (g2) for (const e of [-1, 1]) box(m.white, 12, 2.6, 2.4, x + e * 8, yr, f(-8));
        else for (const e of [-1, 1]) { box(m.white, 11.8, 3.0, 5.8, x + e * 7.6, yr, f(-8.3)); box(m.dark, 12.1, 0.12, 6.1, x + e * 7.6, yr + 3.0, f(-8.3)); }
        box(m.pipeCW, 21, 0.32, 0.32, x, yr + 0.5, f(0.95));
      }
    };
    const corridors = (bx, gz) => {
      for (const cz of [27, -27]) { box(m.white, LEN + 0.6, H, 29.5, bx, FLOOR_Y[0], gz + cz); box(sm.dark, LEN + 1, 0.3, 30, bx, FLOOR_Y[0] + H, gz + cz); box(m.roof, LEN - 0.4, 0.12, 28.6, bx, FLOOR_Y[0] + H + 0.3, gz + cz); for (let x = -45; x <= 45; x += 30) box(m.glass, 8, 0.5, 20, bx + x, FLOOR_Y[0] + H + 0.3, gz + cz); }
      for (const e of [-1, 1]) for (const cz of [27, -27]) { const ex = bx + e * (B_HALF + 3.6); box(m.white, 6.6, H + 2.6, 38, ex, FLOOR_Y[0], gz + cz); box(m.dark, 7, 0.3, 38.4, ex, FLOOR_Y[0] + H + 2.6, gz + cz); for (const y of [3, 10.2, 17.2]) box(m.glass, 6.7, 1.4, 34, ex, y, gz + cz); }
    };
    // 2 号楼的中排、北排不在逐柜仿真里，只画外观
    rowLook(DC_X[1], 0, 1); rowLook(DC_X[1], -54, -1);
    const south = (g) => g < CAMPUS.cols, north = (g) => g >= CAMPUS.groups - CAMPUS.cols;
    for (let g = 1; g < CAMPUS.groups; g++) {
      const { x: gx, z: gz } = groupOrigin(g), cx = gx + CAMPUS.padCx;
      // 场坪：最南、最北一排多出一条放柴发楼
      const zS = south(g) ? 176 : 110, zN = north(g) ? -176 : -106, pz = gz + (zS + zN) / 2, pd = zS - zN;
      box(m.pad, CAMPUS.padW, 0.4, pd, cx, -0.4, pz);
      for (const z of [84, -84]) { box(m.asphalt, 414, 0.05, 8, cx, 0, gz + z); for (let x = -162; x <= 242; x += 18) box(m.line, 3.6, 0.02, 0.18, gx + x, 0.05, gz + z); }
      for (const x of [-160, 240]) box(m.asphalt, 7, 0.05, 176, gx + x, 0, gz);
      for (const z of [73.5, -73.5]) box(m.grass, 380, 0.04, 6, cx, 0, gz + z);
      for (const y of [1.0, 2.1]) { for (const z of [zS, zN]) box(m.fence, 420, 0.08, 0.08, cx, y, gz + z); for (const x of [-170, 250]) box(m.fence, 0.08, 0.08, pd, gx + x, y, pz); }
      // 两栋实心方形楼：南、中、北三排 POD + 排间通道 + 东西山墙
      for (const dx of CAMPUS.dcX) {
        const bx = gx + dx;
        rowLook(bx, gz + 54, 1); rowLook(bx, gz, 1); rowLook(bx, gz - 54, -1); corridors(bx, gz);
        const id = g * 2 + CAMPUS.dcX.indexOf(dx) + 1;
        this.hint(S, `${id} 号楼`, `实心方形机房楼：南、中、北三排各 ${NPB} 个 POD，共 ${CAMPUS.podsPerBuilding} 个 POD · ${num(L.building.cards)} 张 NPU 卡 · 峰值 IT ${Math.round(L.building.itMw)} MW，屋面是${g2 ? '干冷器和储能电池' : '冷却塔和电池间'}。和 1 号楼同构，只画了外观，不逐柜仿真`, bx, 0, gz, 134, 26, 132);
        this.groupTags.push(this.tag(this.croot.g, 'bld-tag grp-tag', `<b>${id} 号楼</b><span>${num(L.building.cards)} 卡 · ${Math.round(L.building.itMw)} MW</span>`, bx, 44, gz));
      }
      // 组团西端：110kV 降压站、GIS 室、中压配电房
      box(m.gravel, 52, 0.05, 52, gx - 124, 0, gz);
      for (const z of TANK_Z) { box(m.concrete, 4, 4, 5.6, gx - 124, 0, gz + z); box(m.steel, 3.2, 3, 0.7, gx - 124, 0.5, gz + z - 3.2); }
      for (const z of [-6.5, 6.5]) box(m.concrete, 6.5, 5.2, 0.4, gx - 124, 0, gz + z);
      box(m.white, 9, 6.5, 30, gx - 106, 0, gz); box(m.dark, 9.6, 0.3, 30.6, gx - 106, 6.5, gz);
      for (const z of [-18, 0, 18]) box(m.steel, 0.5, 10.5, 0.5, gx - 143, 0, gz + z);
      box(m.steel, 0.5, 0.5, 37, gx - 143, 10.5, gz);
      box(m.light, 16, 5.2, 22, gx - 86, 0, gz); box(m.dark, 16.8, 0.25, 22.8, gx - 86, 5.2, gz);
    }
    // 柴发楼：南端 4 栋、北端 4 栋，长方形，各对着一列 DC。南端西边两栋（G1、G2）在 1 号组团的场景里已经画了
    for (const gb of GEN_SITES) {
      if (gb.south && gb.x <= CAMPUS.dcX[1]) { this.groupTags.push(this.tag(this.croot.g, 'bld-tag grp-tag', `<b>柴发楼 G${gb.id}</b><span>${CAMPUS.genSetsPerBuilding} × ${CAMPUS.gens.perSet} 台</span>`, gb.x, 16, gb.z)); continue; }
      const W = CAMPUS.genBldW, D = CAMPUS.genBldD, h = 7.5;
      box(m.white, W, h, D, gb.x, 0, gb.z); box(m.dark, W + 0.8, 0.4, D + 0.8, gb.x, h, gb.z);
      for (const s of [-1, 1]) box(m.dark, W - 6, 1.8, 0.3, gb.x, 2.2, gb.z + s * (D / 2 + 0.1));
      for (const rz of GEN_ROW_Z) for (let i = 0; i < CAMPUS.gens.perSet; i++) cyl(m.steel, 0.35, 2.4, gb.x + (i - 5.5) * 4.8, h, gb.z + rz, { seg: 8 });   // 每台机组一根排烟管
      this.hint(S, `柴发楼 G${gb.id}`, `${CAMPUS.genSetsPerBuilding} 组 × ${CAMPUS.gens.perSet} 台柴发并机组。只画了外观，不参与仿真`, gb.x, 0, gb.z, W, h + 2, D);
      this.groupTags.push(this.tag(this.croot.g, 'bld-tag grp-tag', `<b>柴发楼 G${gb.id}</b><span>${CAMPUS.genSetsPerBuilding} × ${CAMPUS.gens.perSet} 台</span>`, gb.x, 16, gb.z));
    }
    this.group1Tag = this.tag(this.croot.g, 'bld-tag grp-tag', `<b>1 号楼 + 2 号楼南排</b><span>${num(CAMPUS.simulatedPods * L.pod.cards)} 卡 · 逐柜仿真，点击进入</span>`, 80, 62, 0, () => { this.onUser(); this.overview(); });
    // 园区主干道：每两排 DC 之间一条东西向的路
    for (let r = 1; r < CAMPUS.rows; r++) box(m.asphalt, CAMPUS.cols * CAMPUS.pitchX + 10, 0.25, 12, ((CAMPUS.cols - 1) * CAMPUS.pitchX) / 2 + CAMPUS.padCx, -0.55, -113 - (r - 1) * CAMPUS.pitchZ);
    // 220kV 变电站：8 台主变一字排开，GIS 楼，出线构架，围墙
    for (const st of HV_SITES) {
      const { x: sx, z: sz } = st;
      box(m.gravel, 150, 0.06, 130, sx, -0.3, sz);
      for (const y of [1.0, 2.2]) { for (const k of [-65, 65]) box(m.fence, 150, 0.08, 0.08, sx, y, sz + k); for (const k of [-75, 75]) box(m.fence, 0.08, 0.08, 130, sx + k, y, sz); }
      for (let i = 0; i < CAMPUS.hv.txPerStation; i++) {
        const z = sz + (i - (CAMPUS.hv.txPerStation - 1) / 2) * 14;
        box(m.concrete, 7, 5.2, 8.5, sx - 20, 0, z); box(m.steel, 5.6, 3.8, 1, sx - 20, 0.6, z - 4.8); box(m.steel, 5.6, 3.8, 1, sx - 20, 0.6, z + 4.8);
        cyl(m.light, 0.7, 5.5, sx - 20, 5.6, z, { rz: Math.PI / 2, seg: 10 });
        for (const d of [-1.8, 0, 1.8]) cyl(m.ceramic, 0.22, 2.2, sx - 22, 5.2, z + d, { seg: 8 });
        if (i) box(m.concrete, 9, 6.5, 0.45, sx - 20, 0, z - 7);   // 主变之间的防火墙
      }
      box(m.white, 24, 11, 96, sx + 22, 0, sz); box(m.dark, 24.8, 0.35, 96.8, sx + 22, 11, sz);
      for (let k = -40; k <= 40; k += 10) box(m.glass, 0.1, 1.6, 6, sx + 9.95, 6, sz + k);
      box(m.white, 14, 7, 30, sx + 52, 0, sz - 30); box(m.dark, 14.6, 0.3, 30.6, sx + 52, 7, sz - 30);   // 主控楼
      for (let k = -52; k <= 52; k += 26) { for (const dx of [-52, -40]) box(m.steel, 0.6, 16, 0.6, sx + dx, 0, sz + k); box(m.steel, 13, 0.6, 0.6, sx - 46, 16, sz + k); }
      for (const dx of [-52, -40]) box(m.steel, 0.5, 0.5, 105, sx + dx, 16, sz);
      for (const [dx, dz] of [[-72, -62], [-72, 62], [72, -62], [72, 62]]) cyl(m.steel, 0.14, 30, sx + dx, 0, sz + dz, { rt: 0.03, seg: 6 });
      this.hint(S, `220kV 变电站 ${st.id}`, `${CAMPUS.hv.txPerStation} 台 ${CAMPUS.hv.txMva}MVA 主变，降到 110kV 送各组团的降压站。三座合计 ${CAMPUS.hv.stations * CAMPUS.hv.txPerStation * CAMPUS.hv.txMva}MVA。只画了外观，不参与仿真`, sx, 0, sz, 150, 18, 130);
      this.groupTags.push(this.tag(this.croot.g, 'bld-tag grp-tag', `<b>220kV 变电站 ${st.id}</b><span>${CAMPUS.hv.txPerStation} × ${CAMPUS.hv.txMva} MVA</span>`, sx, 30, sz));
    }
  },

  // ---------- 机房楼：外壳（外观模式可见，剖面模式淡出）+ 8 个 POD ----------
  buildBuilding(b) {
    const pos = BLD_POS[b.id];
    const R = (this.roots[b.id] = this.mkRoot(b.id, pos.x, pos.z, pos.rot, b));
    const g = (R.shell = new THREE.Group()); g.position.y = FLOOR_Y[0]; R.g.add(g);
    const sm = (R.sm = this.shellMats()), H = 22.2, L = B_HALF * 2, Z = HALF_D + 0.25;
    const box = (...a) => this.box(g, ...a);
    for (const s of [-1, 1]) {
      box(sm.clad, L + 0.6, H, 0.3, 0, 0, s * Z);
      box(sm.clad, 0.3, H, 2 * Z - 0.3, s * (B_HALF + 0.15), 0, 0);
      box(sm.dark, L + 1, 0.3, 0.7, 0, H, s * Z);                           // 女儿墙压顶
      box(sm.dark, 0.7, 0.3, 2 * Z + 0.4, s * (B_HALF + 0.15), H, 0);
      box(sm.dark, L + 0.7, 1.1, 0.08, 0, 0, s * (Z + 0.17));               // 勒脚
      for (const y of [7, 14]) box(sm.trim, L + 0.7, 0.3, 0.06, 0, y - 0.2, s * (Z + 0.18));   // 楼层分缝
      for (let x = -B_HALF + 3.75; x < B_HALF; x += 3.75) if (Math.abs(((x + B_HALF) % PITCH)) > 0.1) box(sm.trim, 0.07, H - 1.2, 0.04, x, 1.1, s * (Z + 0.17));   // 金属板竖缝
      // 两端楼梯 / 电梯核心筒
      const cx = s * (B_HALF + 3.6);
      box(sm.clad, 6.6, H + 2.6, 16, cx, 0, 0); box(sm.dark, 7, 0.3, 16.4, cx, H + 2.6, 0);
      box(sm.glass, 2, H - 1.5, 0.1, cx, 1.2, 8.06);
      box(sm.glass, 5, 4.6, 3, cx, 0, 9.5); box(sm.dark, 6.6, 0.25, 4.4, cx, 4.6, 10);   // 门厅与雨棚
    }
    b.pods.forEach((p) => {
      const x = podLX(p), zf = Z + 0.17;
      for (const s of [-1, 1]) box(sm.dark, 0.9, H, 0.25, x - PITCH / 2, 0, s * (Z + 0.25));   // POD 之间的壁柱
      box(sm.louver, 23, 3.6, 0.08, x - 1.2, 1.3, zf);                 // 1F 冷源百叶
      for (let k = 0; k < 5; k++) box(sm.trim, 23, 0.08, 0.04, x - 1.2, 1.75 + k * 0.62, zf + 0.06);
      box(sm.dark, 2.4, 3.2, 0.1, x + 12.4, 0, zf);                    // 设备门
      box(sm.glass, 25, 0.9, 0.08, x, 10.2, zf);                       // 2F 采光带
      box(sm.louver, 15, 2.4, 0.08, x + 2, 15.8, zf);                  // 3F 配电通风百叶
      box(sm.louver, 20, 2.2, 0.08, x, 16, -zf);                       // 背面 3F 变压器通风百叶
      for (const dx of [-13.6, 13.6]) {
        box(sm.dark, 3, 3.4, 0.1, x + dx, 0, -zf); box(sm.dark, 3.8, 0.2, 1.8, x + dx, 3.5, -(zf + 0.8));   // 背面电缆进线间与雨棚
        box(sm.trim, 0.55, H - 4.4, 0.35, x + dx * 0.8, 3.6, -(zf + 0.15));                                  // 外挂电缆竖井
      }
      // 点击楼体 → 进入该栋楼 / 该 POD
      const hit = new THREE.Mesh(new THREE.BoxGeometry(PITCH, 50, 2 * Z + 0.6), this.m.proxy);
      hit.position.set(x, 25, 0); hit.userData.pod = p; hit.userData.root = R; R.g.add(hit); this.podHits.push(hit);
      // 俯视平铺时的点击范围：这个 POD 的四层平面
      const ph = new THREE.Mesh(new THREE.BoxGeometry(PITCH, 1.2, 4 * PLAN_PITCH - 3), this.m.proxy);
      ph.position.set(x, PLAN_Y + 0.6, PLAN_MID); ph.userData = { pod: p, root: R, plan: true }; R.g.add(ph); this.podHits.push(ph);
    });
    for (const s of [-1, 1]) box(sm.dark, 0.9, H, 0.25, B_HALF, 0, s * (Z + 0.25));
    // 立面上每个 POD 一块编号牌：平时是白色，POD 告警时变色（外观模式下也能看出哪个 POD 有问题）
    R.signMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    R.sign = new THREE.InstancedMesh(new THREE.BoxGeometry(3.6, 1.4, 0.1), R.signMat, b.pods.length);
    b.pods.forEach((p, i) => { _m.makeTranslation(podLX(p) - 11, 20.1, Z + 0.24); R.sign.setMatrixAt(i, _m); R.sign.setColorAt(i, _c.setHex(0xf3f5f6)); });
    g.add(R.sign);
    // 剖面模式的背板：楼后保留一道浅色墙，挡住后面的园区设施，让各楼层的设备轮廓清楚
    R.back = new THREE.Mesh(new THREE.PlaneGeometry(L + 15, 1), new THREE.MeshBasicMaterial({ color: 0xdfe4e8, transparent: true, opacity: 0 }));
    R.back.position.z = -(Z + 0.5); R.back.visible = false; R.g.add(R.back);
    // 俯视平铺时垫在四层平面下面的底板：挡住下方的园区，让平面图干净
    R.planBack = new THREE.Mesh(new THREE.PlaneGeometry(L + 160, 4 * PLAN_PITCH + 200).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xe6eaed, transparent: true, opacity: 0 }));
    R.planBack.position.set(0, PLAN_Y - 0.8, PLAN_MID); R.planBack.visible = false; R.g.add(R.planBack);

    for (const p of b.pods) this.buildPod(p, R);

    (this.sim.gen === 'gen2'
      ? [['1F', '补冷冷机 · 蓄冷罐'], ['2F', '侧柜 CBU/BBU · TMU'], ['3F', '固态变压器 · 800V 直流'], ['屋面', '空冷岛 · 储能电池']]
      : [['1F', '水力模块'], ['2F', 'IT 机房 · CDU'], ['3F', '变压器 · UPS'], ['屋面', '冷却塔 · 电池间']]).forEach(([t, s], f) => {
      const tg = this.tag(R.g, 'layer-tag', `<b>${t}</b>${s}`, -B_HALF - 9, 0, HALF_D);
      tg.o.center.set(1, 0.5); tg.f = f; R.floorTags.push(tg);
    });
    this.bldTags[b.id] = this.tag(R.g, 'bld-tag', '<b></b><span></span>', 0, 40, 0, () => { this.onUser(); this.building(b.id); });
  },

  // ---------- POD：四层堆叠的单元（4 个超节点）。供电按超节点分（一个超节点一个供电单元），冷源按 POD 共用 ----------
  buildPod(p, R) {
    const sim = this.sim, c = sim.comps, m = this.m, pod = sim.pods[p], px = podLX(p), g2 = sim.gen === 'gen2';
    const st = (f) => this.node(R, f, 'struct');
    const L = (pts) => pts.map(([x, y, z, f]) => [x + px, y, z, f]);
    const W = PITCH - 0.6, D = HALF_D * 2;

    // 楼板、钢柱
    for (let f = 0; f < 4; f++) {
      if (f === 0) this.box(st(0), m.slab, W, 0.06, D, px, 0, 0);
      else this.box(st(f), f === 3 ? m.roof : f === 1 ? m.itFloor : m.slab, W, 0.4, D, px, -0.4, 0);
      this.box(st(f), m.slabEdge, W, f ? 0.4 : 0.08, 0.1, px, f ? -0.4 : 0, HALF_D - 0.04);
      if (f < 3) {
        for (const sx of [-1, 1]) for (const z of [-11.5, 0, 11.5]) { this.box(st(f), m.steel, 0.45, 6.6, 0.45, px + sx * 14.3, 0, z); this.box(st(f), m.dark, 0.7, 0.04, 0.7, px + sx * 14.3, 0, z); }
        // 楼板下的钢梁：主梁沿进深，次梁沿开间
        for (const sx of [-1, 1]) this.box(st(f), m.steel, 0.3, 0.5, D - 0.4, px + sx * 14.3, 6.1, 0);
        for (const z of [-11.5, -5.75, 0, 5.75, 11.5]) this.box(st(f), m.steel, W - 0.6, 0.36, 0.22, px, 6.24, z);
        // 1F、3F 的吊装条形灯（2F 的灯带跟着机柜排布，在下面）
        if (f !== 1) for (const z of [-8.6, -2.9, 2.9, 8.6]) for (const x of [-9, -3, 3, 9]) { this.box(st(f), m.dark, 2.5, 0.06, 0.16, px + x, 5.78, z); this.box(st(f), m.lamp, 2.4, 0.025, 0.11, px + x, 5.755, z); }
      } else {
        // 屋面女儿墙边的护栏
        for (const sz of [-1, 1]) { for (const y of [0.55, 1.1]) this.box(st(3), m.steel, W, 0.04, 0.04, px, y, sz * (HALF_D - 0.15)); for (let k = 0; k <= 10; k++) this.box(st(3), m.steel, 0.04, 1.1, 0.04, px - W / 2 + (k * W) / 10, 0, sz * (HALF_D - 0.15)); }
      }
    }

    // ===== 供电：一个超节点一个供电单元（华为公开图纸，强电第 16 页）=====
    // 3F 电力室按超节点分成四格，每格：靠外墙两台变压器 TX-A / TX-B（前后排），里侧前后两排 UPS（一排 = 一侧 5 台 600kVA 并联，仿真里是一个部件；A 在前、B 在后），
    // 各自的母线穿楼板下到 2F 正下方那个超节点。屋面电池间里每侧一组电池柜。下一代同样按超节点分，外形换成固态变压器 / 直流电源，备电在 2F 侧柜
    const n2 = this.node(R, 2, 'power'), n1p = this.node(R, 1, 'power'), n3p = this.node(R, 3, 'power');
    const mvLive = () => ({ on: c.mv.live, speed: 1 });
    for (const [side, sx] of [['A', -1], ['B', 1]]) {
      // 园区中压干线（楼背面）→ 立管上 3F → 沿后墙的桥架，各台变压器从桥架上分支
      const isA = side === 'A', col = isA ? C_FEED_A : C_FEED_B, mat = isA ? m.cabA : m.cabB;
      const X = sx * 13.6, ty = isA ? 0.15 : 0.32, tz = isA ? -13.2 : -13.9, yT = isA ? 3.9 : 4.2, zT = isA ? -11.3 : -11.0;
      this.line(R, 'power', L([[X, ty, tz, 0], [X, ty, zT, 0], [X, yT, zT, 2], [-sx * 11.2, yT, zT, 2]]), { r: 0.13, mat, color: col, state: mvLive });
    }
    if (!g2) {
      // 屋面电池间：轻钢小屋，中间留一条管廊给冷却水立管。只画后墙、山墙和屋架，从前上方能看到里面的电池柜
      for (const q of [-1, 1]) {
        const bx = px + q * 7.6;
        this.box(n3p, m.concrete, 11.8, 0.1, 5.8, bx, 0, -8.3);
        this.box(n3p, m.white, 11.8, 2.9, 0.14, bx, 0.1, -11.1);
        for (const e of [-1, 1]) this.box(n3p, m.white, 0.14, 2.9, 5.8, bx + e * 5.83, 0.1, -8.3);
        for (let k = 0; k <= 4; k++) this.box(n3p, m.steel, 0.1, 0.1, 5.8, bx - 5.8 + k * 2.9, 3.0, -8.3);
        for (const z of [-11.1, -5.5]) this.box(n3p, m.steel, 11.8, 0.1, 0.1, bx, 3.0, z);
        for (const e of [-1, 0, 1]) this.box(n3p, m.steel, 0.1, 2.9, 0.1, bx + e * 5.83, 0.1, -5.5);
      }
      this.hint(n3p, '屋面电池间', `POD-${p} · 每台 UPS 配一个电池柜（图纸），这里一个超节点 A、B 两侧各一组 5 个。备电时间图纸上没有，仿真按满载约 10 分钟（假设）`, px, 3.0, -8.3, 27, 0.4, 5.8, p);
    } else for (const e of [-1, 1]) this.box(n3p, m.white, 12, 2.6, 2.4, px + e * 8, 0, -8);   // 下一代：屋面的锂电集装箱是园区储能的电池（只画外观），机柜级的备电在 2F 侧柜里
    for (const sn of pod.sns) {
      const [cx, cz] = SN_POS[sn.k], q = Math.sign(cx), qx = q * 5.8, txx = q * 12.65;
      for (const [side, s] of [['A', -1], ['B', 1]]) {
        const tx = sn.txs[side], u = sn.upss[s < 0 ? 0 : 1], bat = c[`bat_${p}_${sn.k}_${side}`], isA = s < 0;
        const col = isA ? C_FEED_A : C_FEED_B, mat = isA ? m.cabA : m.cabB;
        const zTx = cz - s * 1.8, zU = cz + (isA ? 2.0 : -1.2), xl = qx + q * 4.4;   // xl：UPS 靠变压器那一端
        this.equip(tx.id, R, 2, 'power', 'tx', px + txx, zTx);
        // UPS 负载条（见 scene.js updateGauges）画在柜顶和正面；底槽和 100% 刻度在 KIND.ups 的外形里
        R.gauges.push({ u, x: px + qx, z: zU, v: this.equip(u.id, R, 2, 'power', 'ups', px + qx, zU, 0, { face: 1 }) });
        // 后墙中压桥架 → 这台变压器
        const yT = isA ? 3.9 : 4.2, zT = isA ? -11.3 : -11.0;
        this.line(R, 'power', L([[txx + q * 0.6, yT, zT, 2], [txx + q * 0.6, yT, zTx - 0.42, 2], [txx + q * 0.6, 2.9, zTx - 0.42, 2]]), { r: 0.07, mat, color: col, spacing: 1.6, state: mvLive });
        // 变压器低压侧 → 架空母线 → 这一侧的 UPS
        this.line(R, 'power', L([[txx - q * 0.6, 2.9, zTx + 0.42, 2], [txx - q * 0.6, 3.4, zTx + 0.42, 2], [xl, 3.4, zTx + 0.42, 2], [xl, 3.4, zU - 0.3, 2], [xl, 2.78, zU - 0.3, 2]]),
          { r: 0.08, mat, color: col, spacing: 0.7, state: () => ({ on: tx.live && (u.mode === 'online' || u.mode === 'bypass'), speed: 0.5 + u.load / UPS_CAP, dens: u.load / UPS_CAP }) });
        // UPS → 5000A 母线穿楼板下到 2F 这个超节点（UPS 故障电压波动时闪烁红色）
        const out = () => (u.mode === 'unstable'
          ? { on: Math.sin(this.time * 38) > -0.2, speed: 0.4 + Math.random() * 2, color: C_RED }
          : { on: u.feedOK, speed: 0.45 + u.load / UPS_CAP, dens: u.load / UPS_CAP });
        const x = cx + s * 2.9, by = isA ? 3.75 : 4.05, yb = CAB_H + 0.3 + (isA ? 0 : 0.17);
        this.line(R, 'power', L([[x, 1.6, zU - 1.02, 2], [x, by, zU - 1.02, 1], [x, by, cz, 1]]), { r: 0.115, mat, color: col, spacing: 1.05, state: out });
        // 2F：母线 → 插接箱 → 两排机柜上方的配电小母线 → 每柜柜顶母排（粒子疏密 = 这一路的电流）
        // A 路走每排靠通道一侧、B 路再往外 0.22 米，和柜后的冷却支管分开，哪一路给哪台柜供电一眼能看出来
        this.box(n1p, m.light, 0.5, 0.36, 0.5, px + x, by - 0.18, cz);   // 插接箱
        for (const [rz, face] of [[cz + ROW_Z, -1], [cz - ROW_Z, 1]]) {
          const zb = rz + face * (isA ? 0.3 : 0.52);
          this.line(R, 'power', L([[x, by, cz, 1], [x, by, zb, 1], [x, yb, zb, 1], [cx - s * 3.34, yb, zb, 1]]),
            { r: 0.045, mat, color: col, spacing: 0.8, speed: 4, state: out });
          for (let i = 0; i < 10; i++) {   // 每柜一根下引线，落在柜顶 A / B 两条母排上
            const bx = px + cx + (i - 4.5) * RACK_PITCH + (isA ? -0.056 : 0.056) * face;
            this.seg(n1p, mat, bx, yb, zb, bx, CAB_H + 0.01, zb, 0.022);
          }
        }
        if (g2) {
          // 下一代：备电下沉到 2F 每排机柜列头的侧柜（CBU + BBU），一个超节点两台（A / B）。侧柜就是这一侧的 BBU 部件
          const row = isA ? [cz + ROW_Z, -1] : [cz - ROW_Z, 1];
          this.equip(bat.id, R, 1, 'power', 'bat', px + cx + q * (5 * RACK_PITCH + 0.5), row[0], 0, { face: row[1] });
        } else {
          // 当前一代：屋面电池间里这一侧的一组电池柜 → 电缆穿屋面板下到 3F → 架空到这一侧的 UPS
          const bx = q * (cz > 0 ? 10.2 : 4.6), bz = isA ? -9.9 : -7.4, ux = qx - q * (isA ? 4.2 : 3.6);
          this.equip(bat.id, R, 3, 'power', 'bat', px + bx, bz);
          this.line(R, 'power', L([[bx, 0.4, bz - 0.6, 3], [bx, 3.65, bz - 0.6, 2], [ux, 3.65, bz - 0.6, 2], [ux, 3.65, zU - 0.3, 2], [ux, 2.78, zU - 0.3, 2]]),
            { r: 0.06, mat: m.cabBat, color: 0xf5a020, state: () => ({ on: u.mode === 'battery', speed: 1.2 }) });
        }
      }
      // 低压母联：两台变压器的低压母线之间（图纸标“电气联锁”）。仿真里没有单独建模
      this.box(n2, m.light, 1.6, 2.3, 0.66, px + txx, 0, cz); this.box(n2, m.dark, 1.64, 0.08, 0.7, px + txx, 0, cz); this.box(n2, m.copper, 0.08, 0.08, 1.6, px + txx - q * 0.6, 2.5, cz);
      for (const dx of [-0.4, 0.4]) this.box(n2, m.dark, 0.03, 2.0, 0.02, px + txx + dx, 0.15, cz + 0.335);
      this.hint(n2, `超节点 ${sn.id} 低压母联`, 'TX-A、TX-B 低压母线之间的联络开关，图纸标“电气联锁”。仿真里没有单独建模', px + txx, 0, cz, 1.7, 2.4, 0.8, p);
    }

    // ===== 冷却：1F 冷源、屋面冷却塔、2F CDU 与末端 =====
    // 当前一代（按华为公开图纸）：没有冷机和蓄冷罐。1F 水力模块间里 3 组泵（板换 + 冷冻泵 + 冷却泵的预制撬块），屋面 4 台冷却塔，两边都接集管，不是一对一。
    // 下一代：4 台补冷冷机各配一台干冷器，另有蓄冷罐。
    // 从冷源到冷板的每一段都画出来、都接得上：
    // 冷却塔 ↔ 冷却水集管 ↔ 板换（或冷凝器）｜板换（或蒸发器）→ 泵 → 分水器 → 立管 → CDU 一次侧 → 板换 → 二次泵 → 排上方主管 → 每柜支管 → 柜顶分水管 → 柜内分集水器 → 节点软管 → NPU 冷板
    const nc0 = this.node(R, 0, 'cooling'), nc1 = this.node(R, 1, 'cooling');
    const ZS = 1.25, ZR = 2.15, HY = 1.45;   // 分水器（供）/ 集水器（回）的 z 和轴心标高
    const cwm = { r: 0.16, matS: m.pipeCW, matR: m.pipeCW, colS: C_CW, colR: C_CW };
    // 分水器 / 集水器：横贯 POD 的两根集管，冷源、各超节点立管（下一代还有蓄冷罐）都接在它上面
    for (const [z, mat] of [[ZS, m.pipeS], [ZR, m.pipeR]]) {
      this.seg(nc0, mat, px - 12.9, HY, z, px + 12.9, HY, z, 0.3);
      for (const s of [-1, 1]) this.cyl(nc0, m.light, 0.31, 0.12, px + s * 13.0, HY, z, { rz: Math.PI / 2, seg: 14 });
    }
    this.hint(nc0, '分水器 / 集水器', g2 ? `POD-${p} · 一次侧冷冻水集管：上游接 4 台补冷冷机和一次泵，下游接 4 个超节点的立管`
      : `POD-${p} · 一次侧集管：上游接水力模块的 3 组泵，下游接 4 个超节点 CDU 的立管`, px, 0.95, (ZS + ZR) / 2, 26.4, 1.0, 1.9, p);

    const nSrc = pod.chillers.length, srcX = (i) => (i - (nSrc - 1) / 2) * (g2 ? 7 : 8), twX = (i) => (i - (pod.towers.length - 1) / 2) * 7;
    pod.chillers.forEach((ch, i) => {
      const x = srcX(i), pmx = x - 1.9;
      this.equip(ch.id, R, 0, 'cooling', g2 ? 'chiller' : 'hm', px + x, -4.5);
      const chOn = () => ({ on: ch.mode === 'running', speed: 1 });
      // 冷却水（绿）：冷凝器 / 板换后端 ↔ 1F 冷却水集管（供回两根）
      this.pipePair(R, L([[x - 0.62, 1.8, -7.7, 0], [x - 0.62, 1.8, -9.3, 0], [0, 1.8, -9.3, 0]]), { ...cwm, off: [0, 0, -0.6], supply: chOn });
      if (g2) {
        // 冷冻水（蓝）：蒸发器出水 → 一次泵吸入口 → 泵出口 → 分水器
        this.cyl(nc0, m.steel, 0.3, 0.78, px + pmx, 0, 0.1, { seg: 14 }); this.cyl(nc0, m.pumpBody, 0.22, 0.46, px + pmx, 0.78, 0.1, { seg: 14 });
        this.line(R, 'cooling', L([[x - 0.62, 1.2, -1.3, 0], [x - 0.62, 1.2, -0.72, 0], [pmx, 1.2, -0.72, 0], [pmx, 0.62, -0.72, 0], [pmx, 0.62, 0.1, 0]]),
          { r: 0.17, mat: m.pipeS, color: C_SUPPLY, state: chOn, speed: 6 });
        this.line(R, 'cooling', L([[pmx, 1.1, 0.1, 0], [pmx, HY, 0.1, 0], [pmx, HY, ZS, 0]]), { r: 0.17, mat: m.pipeS, color: C_SUPPLY, state: chOn, speed: 6 });
        this.hint(nc0, `一次泵 ${i + 1}`, `POD-${p} · 冷冻水一次侧循环泵，与 ${i + 1} 号冷机串联`, px + pmx, 0, 0.1, 0.9, 1.3, 0.9, p);
      } else {
        // 供水（蓝）：撬块前端出口（泵在撬块里）→ 分水器
        this.line(R, 'cooling', L([[x - 0.62, 1.2, -1.5, 0], [x - 0.62, 1.2, -0.5, 0], [x - 0.62, HY, -0.5, 0], [x - 0.62, HY, ZS, 0]]), { r: 0.17, mat: m.pipeS, color: C_SUPPLY, state: chOn, speed: 6 });
      }
      // 回水（橙）：集水器 → 蒸发器 / 板换
      this.line(R, 'cooling', L([[x + 0.62, HY, ZR, 0], [x + 0.62, 0.62, ZR, 0], [x + 0.62, 0.62, -0.72, 0], [x + 0.62, 1.2, -0.72, 0], [x + 0.62, 1.2, g2 ? -1.3 : -1.5, 0]]),
        { r: 0.17, mat: m.pipeR, color: C_RETURN, state: chOn, speed: 6 });
      for (const [zz, dx] of [[ZS, g2 ? pmx : x - 0.62], [ZR, x + 0.62]]) this.box(nc0, m.steel, 0.17, 0.2, 0.17, px + dx, HY - 0.42, zz);   // 接管上的关断阀
    });
    // 屋面：冷却塔（下一代是干冷器）接在屋面冷却水集管上
    pod.towers.forEach((ct, i) => {
      const x = twX(i);
      this.equip(ct.id, R, 3, 'cooling', 'tower', px + x, 4.5);
      this.pipePair(R, L([[0, 0.5, 0.95, 3], [x, 0.5, 0.95, 3], [x, 0.5, 2.1, 3]]), { ...cwm, off: [0, 0, -0.55], supply: () => ({ on: ct.mode === 'running', speed: 1 }) });
    });
    // 冷却水立管 1F ↔ 屋面（一上一下两根）
    this.pipePair(R, L([[0, 1.8, -9.3, 0], [0, 1.8, -10.7, 0], [0, 0.5, -10.7, 3], [0, 0.5, 0.95, 3]]),
      { ...cwm, r: 0.16, off: [-0.62, 0, 0], supply: () => ({ on: pod.nCH > 0 && pod.nCT > 0, speed: 1 }) });
    if (g2) {
      // 蓄冷罐：接在一次侧集管上，冷站失电时放冷维持供水
      this.cyl(nc0, m.white, 1.8, 5.4, px + 11.5, 0, 7.6, { seg: 20 }); this.cyl(nc0, m.light, 1.85, 0.5, px + 11.5, 5.4, 7.6, { rt: 0.3, seg: 20 });
      this.hint(nc0, '蓄冷罐', `POD-${p} · 冷站失电时放冷维持供水`, px + 11.5, 0, 7.6, 3.8, 6, 3.8, p);
      const tank = () => ({ on: pod.nCH === 0 && pod.tfws < 45, speed: 1 });
      this.line(R, 'cooling', L([[10.7, 2.4, 5.9, 0], [10.7, HY, 5.9, 0], [10.7, HY, ZS, 0]]), { r: 0.12, mat: m.pipeS, color: C_SUPPLY, state: tank });
      this.line(R, 'cooling', L([[10.1, HY, ZR, 0], [10.1, HY, 5.9, 0], [10.1, 2.4, 5.9, 0]]), { r: 0.12, mat: m.pipeR, color: C_RETURN, state: tank });
    } else {
      // 水力模块间的范围和冷源配电：地面一圈标线 + 一台冷源配电柜（冷却塔、水泵、CDU 接在冷源 UPS 的输出上；仿真里没有把冷源 UPS 建成部件）
      for (const sz of [-8.0, -1.0]) this.box(nc0, m.line, 25.6, 0.02, 0.12, px, 0.06, sz);
      for (const e of [-1, 1]) this.box(nc0, m.line, 0.12, 0.02, 7.0, px + e * 12.8, 0.06, -4.5);
      this.hint(nc0, '水力模块间', `POD-${p} · 预制撬块：板式换热器 + 冷冻水泵 + 冷却水泵，一共 3 组（图纸）。按 2 用 1 备（假设，图纸上没有写几用几备）。没有冷机，也没有蓄冷罐`, px, 0, -4.5, 25.6, 0.3, 7.0, p);
      this.box(nc0, m.light, 2.4, 2.2, 0.8, px + 11.4, 0, 8.6); this.box(nc0, m.dark, 2.44, 0.08, 0.84, px + 11.4, 0, 8.6);
      for (const dx of [-0.6, 0, 0.6]) this.box(nc0, m.dark, 0.03, 1.9, 0.02, px + 11.4 + dx, 0.15, 9.01);
      this.hint(nc0, '冷源配电柜', `POD-${p} · 冷却塔、水泵和 CDU 接在冷源 UPS 的输出上（图纸），中压失电后还能转一段时间（多久是假设）。仿真里冷源 UPS 没有单独建成部件`, px + 11.4, 0, 8.6, 2.5, 2.3, 0.9, p);
    }

    for (const sn of pod.sns) {
      const [cx, cz] = SN_POS[sn.k], sx = Math.sign(cx), cdux = sx * 12.3, cdu = sn.cdu, zc = cz - 0.95;
      this.equip(cdu.id, R, 1, 'cooling', 'cdu', px + cdux, cz, 0, { face: 1, side: sx });
      sn.pumps.forEach((pm, n) => this.equip(pm.id, R, 1, 'cooling', 'pump', px + sx * 13.55, cz + (n ? 0.6 : -0.6)));
      // 一次侧：分水器 → 贴着 CDU 的立管穿 2F 楼板 → CDU 顶部一次侧进水口；回水口 → 立管 → 集水器
      const warm = () => ({ on: pod.nCH > 0 || pod.tfws < 45, speed: 0.9, color: this.waterColor(pod.tfws) });
      this.line(R, 'cooling', L([[cdux - 0.22, HY, ZS, 0], [cdux - 0.22, HY, zc, 0], [cdux - 0.22, 2.96, zc, 1]]),
        { r: 0.105, mat: m.pipeS, color: C_SUPPLY, state: warm, speed: 6 });
      this.line(R, 'cooling', L([[cdux + 0.22, 2.96, zc, 1], [cdux + 0.22, HY, zc, 0], [cdux + 0.22, HY, ZR, 0]]),
        { r: 0.105, mat: m.pipeR, color: C_RETURN, state: () => ({ on: pod.nCH > 0 || pod.tfws < 45, speed: 0.9 }), speed: 6 });   // 回水和供水同通同断，和 2D 冷却系统图一致
      for (const dx of [-0.22, 0.22]) this.box(nc1, m.steel, 0.16, 0.18, 0.16, px + cdux + dx, 2.0, zc);   // 一次侧进出口的关断阀
      // 二次侧：CDU 出水口 → 列头立管 → 每排机柜上方的供回水主管 → 每柜支管 → 柜顶分水管
      const sec = () => ({ on: cdu.flow > 0.08, speed: cdu.flow * 1.1 });
      const secRet = () => ({ on: cdu.flow > 0.08, speed: cdu.flow * 1.1, color: sn.temp > 85 ? C_RED : C_RETURN });
      const yM = CAB_H + 0.74, xh = cx + sx * 3.64, xIn = cx - sx * 3.34, xo = cdux - sx * 0.7;
      [[cz + ROW_Z, -1], [cz - ROW_Z, 1]].forEach(([rz, face], k) => {
        const zS = rz - face * 0.52, zR = rz - face * 0.3, tS = cz - 0.3 - k * 0.22, tR = cz + 0.3 + k * 0.22;
        this.line(R, 'cooling', L([[xo, 0.3, tS, 1], [xh, 0.3, tS, 1], [xh, yM, tS, 1], [xh, yM, zS, 1], [xIn, yM, zS, 1]]),
          { r: 0.072, mat: m.pipeS, color: C_SUPPLY, state: sec, speed: 6, spacing: 1.3 });
        this.line(R, 'cooling', L([[xIn, yM, zR, 1], [xh, yM, zR, 1], [xh, yM, tR, 1], [xh, 0.3, tR, 1], [xo, 0.3, tR, 1]]),
          { r: 0.072, mat: m.pipeR, color: C_RETURN, state: secRet, speed: 6, spacing: 1.3 });
        // 每台机柜一对支管：主管 → 关断阀 + 快速接头 → 柜顶分水管（支管只画管、不画粒子，否则画面全是点）
        for (let i = 0; i < 10; i++) {
          const rx = px + cx + (i - 4.5) * RACK_PITCH;
          for (const [dx, zz, mt] of [[-0.2025, zS, m.pipeS], [0.2025, zR, m.pipeR]]) {
            const bx = rx + dx * face;
            this.seg(nc1, mt, bx, yM, zz, bx, CAB_H + 0.02, zz, 0.028);
            this.box(nc1, m.steel, 0.075, 0.1, 0.075, bx, yM - 0.3, zz);
          }
        }
      });
      this.hint(nc1, `超节点 ${sn.k} 二次侧主管`, `CDU → 两排机柜上方的供回水主管 → 20 台机柜各接一对支管`, px + cx, yM - 0.1, cz, 7.6, 0.5, 4.4, p);
    }

    // ===== 计算：2F 超节点 = 16 计算柜 + 4 互联柜（4:1），两排面对面，互联柜居中 =====
    const nk = this.node(R, 1, 'compute'), nb = this.node(R, 1, 'business');
    for (const sn of pod.sns) {
      const [cx, cz] = SN_POS[sn.k];
      this.box(nk, m.plinth, 6.9, 0.07, 4.4, px + cx, 0, cz);
      for (const dz of [-2.6, 0, 2.6]) this.box(nk, m.lamp, 6.4, 0.03, 0.1, px + cx, 4.9, cz + dz);   // 通道和两侧上方的灯带
      let ri = 0, ii = 0;
      for (const [row, rz, face] of [[0, cz + ROW_Z, -1], [1, cz - ROW_Z, 1]]) for (let i = 0; i < 10; i++) {
        const x = px + cx + (i - 4.5) * RACK_PITCH, ex = { sn: sn.id, row, col: i, face };
        // 下一代每排机柜列头的侧柜（直流配电 + CBU + BBU）是 bat 部件，在上面供电那一段里放
        if (i === 4 || i === 5) this.equip(sn.ics[ii++].id, R, 1, 'compute', 'ic', x, rz, 0, ex);
        else this.equip(sn.racks[ri++].id, R, 1, 'compute', 'rack', x, rz, 0, ex);
      }
      for (const s of [-1, 1]) this.box(nk, m.steel, 0.08, 0.08, 1.2, px + cx + s * 3.2, CAB_H, cz);                          // 通道封闭门框
      // 出柜光纤：每排机柜背后的柜顶走线槽汇到中间的互联柜，两排之间在互联柜上方横跨通道
      for (const s of [-1, 1]) this.seg(nk, m.fiber, px + cx - 4.5 * RACK_PITCH, CAB_H + 0.08, cz + s * (ROW_Z + 0.56), px + cx + 4.5 * RACK_PITCH, CAB_H + 0.08, cz + s * (ROW_Z + 0.56), 0.014);
      for (const dx of [-0.31, 0.31]) this.seg(nk, m.fiber, px + cx + dx, CAB_H + 0.08, cz - ROW_Z - 0.56, px + cx + dx, CAB_H + 0.08, cz + ROW_Z + 0.56, 0.012);
      // 超节点标签：编号 + 承载业务；异常时带上原因
      this.snTags[sn.id] = this.tag(nb, 'sn-tag', '<b></b><span></span>', px + cx, CAB_H + 1.1 + (sn.k > 2 ? 2.6 : 0), cz, () => { this.onUser(); this.focusSn(sn.id); });
      this.snTags[sn.id].cz = cz;
    }
    // 整个 POD 共同的状态（4 个超节点都功率封顶 / 都失电）只标一次，放在 IT 机房中央；只有个别超节点出事时由超节点自己的标签说明
    (this.podNotes ||= {})[p] = this.tag(nb, 'sn-tag', '<b></b><span></span>', px, 4.6, 0);

    // ===== 存储与管理：POD 中央横向通道，4 个存储柜（纠删码）+ 2 个管理柜（主备）=====
    this.box(nk, m.plinth, 2.9, 0.07, 3.2, px, 0, 0);
    pod.stos.forEach((s, i) => this.equip(s.id, R, 1, 'compute', 'sto', px + (i - 1.5) * RACK_PITCH, 0.9, 0, { face: 1 }));
    pod.mgmts.forEach((s, i) => this.equip(s.id, R, 1, 'compute', 'mgmt', px + (i - 0.5) * RACK_PITCH, -0.9, 0, { face: -1 }));
    // 检查点数据流：保存时 超节点 → 存储，回滚 / 倒换加载时 存储 → 超节点
    for (const sn of pod.sns) {
      const [cx, cz] = SN_POS[sn.k], sz = Math.sign(cz), sx = Math.sign(cx);
      const pts = L([[sx * 0.9, CAB_H + 0.3, 0.9, 1], [sx * 0.9, CAB_H + 0.3, sz * 2.4, 1], [cx, CAB_H + 0.3, sz * 2.4, 1], [cx, CAB_H + 0.3, cz, 1]]);
      const job = () => sn.job && sim.jobs.find((x) => x.id === sn.job);
      this.line(R, 'compute', pts, { r: 0.035, mat: m.tray2, color: 0x16b2f2, spacing: 0.9, speed: 5, state: () => { const j = job(); return { on: !!j && ((j.inc && j.inc.cur.mech === 'R-CKPT') || (j.state === 'migrating' && j.kind === 'train')), speed: 1 }; } });
      this.flow(R, 'compute', [...pts].reverse(), { color: 0xf5b400, spacing: 0.9, speed: 5, state: () => { const j = job(); return { on: !!j && j.saving > 0, speed: 1 }; } });
    }

    // POD 标签（跟随屋面，点击进入）
    this.podTags[p] = this.tag(this.floor(R, 3), 'pod-tag', '<b></b><span></span>', px, 7.6, 0, () => { this.onUser(); this.focusPod(p); });
  },
};

export { STATUS_COLOR };
