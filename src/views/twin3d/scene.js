// 3D 数字孪生场景：露天园区 → 机房楼 → 冷源分区（POD / 象限）→ 超节点 → 机柜 / 设备内部
// 两种园区布局（pod / wuhu，见 common.js 开头）共用这一套场景代码：“体块（根）”是能单独剖开的一块楼体，pod 布局是楼的一排，wuhu 布局是一个象限。
// 本文件是场景核心（渲染、合批、交互、镜头、标注）；园区与建筑见 site.js，设备内部见 interior.js，公共常量见 common.js。
// 楼层分工参考华为「3D 数据中心」公开图纸：1F 水力模块、2F IT、3F 变压器 + UPS、屋面 冷却塔 + 电池间。
// 外观模式看到真实楼体；进入某栋楼后外墙隐去、楼层竖向拉开；逐级点击下钻，镜头慢速环绕推进到机柜内部。
// 同类设备用 InstancedMesh 实例化渲染（1280 个机柜只占几个 draw call），状态用逐实例颜色表达。
import * as THREE from 'three';
const _floorDir = new THREE.Vector3(0.22, 1.2, 1).normalize();
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { Line2 } from 'three/addons/lines/Line2.js';
import { LineGeometry } from 'three/addons/lines/LineGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { CAB_SCALE, CAB_H, G2_KIND } from './common.js';
import { loadAssets, worldUV } from './assets.js';
import { HV_SITES } from '../../model/campus.ts';
// 整个园区的取景范围：从西端的 220kV 站到东端的 220kV 站
const PARK = (() => { const x0 = HV_SITES[0].x - 90, x1 = Math.max(...HV_SITES.map((s) => s.x)) + 90, z0 = Math.min(...HV_SITES.map((s) => s.z)) - 80, z1 = 215; return { cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, w: x1 - x0, d: z1 - z0 }; })();
import { RACKS_PER_SN, ICS_PER_SN, NPU_PER_RACK, SN_PER_POD, UPS_CAP, ZONE_WORD } from '../../sim/sim.js';
import { ROOTS as BUILDINGS, WINGS, wingOf as bldOf, rootIdOf, WUHU, snLocal, snSide, snRaise } from './common.js';   // BUILDINGS = 体块（根）的清单；WINGS = 层级里“楼”这一级
import { PLAN_Y, PLAN_Z, PLAN_MID, PLAN_PITCH, DIR_TOP, DIR_TOP_SIDE, DIR_TOP_SIDE2, DIR_BLD, DIR_QUAD, DC_X, HALF_D, grainTexture, LED_OK, STATUS_COLOR, PITCH, NPB, B_HALF, FLOOR_Y, GAP, podLX, C_SUPPLY, MODE_SHORT, DIR_CAMPUS, DIR_IN, DIR_SN, LEVELS, _m, _a, _one, _c, clamp01, mix, smooth, pctS, gBox, mg, ledStrips, KIND, dotTexture, terrainTexture, skyTexture, pcbTexture, _e, _q, _qI, _b, _p, _s, _v, UP, _c2, C_RETURN } from './common.js';
import { Sky } from 'three/addons/objects/Sky.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { perfTexture, floorTexture } from './common.js';
import { parseUnit } from '../../sim/workload.js';
import { siteMethods } from './site.js';
import { interiorMethods, INSIDE } from './interior.js';

const Q_BACK = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);   // 朝向为 −1 的设备绕竖轴转半圈
export { STATUS_COLOR, LEVELS };
// 机柜电源框面板颜色：[A 路, B 路] × [失电, 正常分担, 独自带全部负载]
const PSU_COL = [[0x2b2e33, 0xa58b2a, 0xffd94d], [0x2b2e33, 0x7460b8, 0xb9a2ff]];

// ---------- 合批用的"烤进顶点"材质 ----------
// 普通的不透明材质（没有贴图、不透明、不会在运行中单独改）不再各占一次绘制：颜色、粗糙度、金属度、自发光写进顶点，
// 同一个父节点下的全部合成一个网格，用同一个材质画。顶点属性 pbr = (粗糙度, 金属度, 自发光系数, 是否跟随实例颜色)。
const isPlain = (m) => m.isMeshStandardMaterial && !m.map && !m.alphaMap && !m.transparent && !m.wireframe && m.side === THREE.FrontSide && !m.userData.worldUV && !m.userData.own;
const lum = (c) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
function bake(geo, mat, tint = 0) {
  // 合并要求各几何体的属性一致：只留 position / normal / uv，缺的补上，没有索引的补一个顺序索引
  for (const k of Object.keys(geo.attributes)) if (k !== 'position' && k !== 'normal' && k !== 'uv') geo.deleteAttribute(k);
  if (!geo.attributes.normal) geo.computeVertexNormals();
  if (!geo.attributes.uv) geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 2), 2));
  if (!geo.index) geo.setIndex([...Array(geo.attributes.position.count).keys()]);
  const n = geo.attributes.position.count, col = new Float32Array(n * 3), pbr = new Float32Array(n * 4);
  const c = tint ? _c.setRGB(1, 1, 1) : mat.color, ek = tint ? 0 : Math.min(1.5, (mat.emissiveIntensity * lum(mat.emissive)) / Math.max(0.02, lum(mat.color)));
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; pbr[i * 4] = mat.roughness; pbr[i * 4 + 1] = mat.metalness; pbr[i * 4 + 2] = ek; pbr[i * 4 + 3] = tint; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3)); geo.setAttribute('pbr', new THREE.BufferAttribute(pbr, 4));
  return geo;
}
function multiMaterial() {
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true });
  m.onBeforeCompile = (sh) => {
    sh.vertexShader = 'attribute vec4 pbr;\nvarying vec3 vPbr;\n' + sh.vertexShader.replace('#include <color_vertex>',
      'vColor = vec4( color, 1.0 );\n vPbr = pbr.xyz;\n#ifdef USE_INSTANCING_COLOR\n vColor.rgb *= mix( vec3( 1.0 ), instanceColor.rgb, pbr.w );\n#endif');
    sh.fragmentShader = 'varying vec3 vPbr;\n' + sh.fragmentShader
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vPbr.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vPbr.y;')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += diffuseColor.rgb * vPbr.z;');
  };
  m.customProgramCacheKey = () => 'aidc-multi';
  return m;
}
// 细小零件（远看不到几个像素）：最长边不到 0.45 米，或者是细条（第二长的边不到 7 厘米）。镜头拉远以后整批不画
const FINE_MAX = 0.45, FINE_MID = 0.07, FINE_DIST = 160;
const _bb = new THREE.Box3(), _sz = new THREE.Vector3();
function isFine(geo) {
  geo.computeBoundingBox(); geo.boundingBox.getSize(_sz);
  const d = [_sz.x, _sz.y, _sz.z].sort((x, y) => y - x);
  return d[0] < FINE_MAX || d[1] < FINE_MID;
}
// 把一个合并过的几何体按"连在一起的零件"拆开，分成 [粗, 细] 两份（任一份可能是 null）
function splitFine(geo) {
  const pos = geo.attributes.position, idx = geo.index.array, n = pos.count, par = new Int32Array(n), key = new Map();
  const find = (i) => { while (par[i] !== i) i = par[i] = par[par[i]]; return i; };
  for (let i = 0; i < n; i++) { const k = `${Math.round(pos.getX(i) * 2000)},${Math.round(pos.getY(i) * 2000)},${Math.round(pos.getZ(i) * 2000)}`, j = key.get(k); if (j === undefined) { key.set(k, i); par[i] = i; } else par[i] = j; }
  for (let t = 0; t < idx.length; t += 3) { const a = find(idx[t]), b = find(idx[t + 1]), c = find(idx[t + 2]); par[b] = a; par[c] = a; }
  const box = new Map();
  for (let i = 0; i < n; i++) { const r = find(i); let b = box.get(r); if (!b) box.set(r, (b = new THREE.Box3())); b.expandByPoint(_v.fromBufferAttribute(pos, i)); }
  const fine = new Map(); let nf = 0;
  for (const [r, b] of box) { b.getSize(_sz); const d = [_sz.x, _sz.y, _sz.z].sort((x, y) => y - x), f = d[0] < FINE_MAX || d[1] < FINE_MID; fine.set(r, f); if (f) nf++; }
  if (!nf) return [geo, null]; if (nf === box.size) return [null, geo];
  const pick = (want) => { const g = geo.clone(), out = []; for (let t = 0; t < idx.length; t += 3) if (fine.get(find(idx[t])) === want) out.push(idx[t], idx[t + 1], idx[t + 2]); g.setIndex(out); return g; };
  return [pick(false), pick(true)];
}

export class Twin {
  constructor(container, sim) {
    this.container = container; this.sim = sim;
    this.vis = {}; this.visList = []; this.pickables = []; this.podHits = []; this.siteHits = [];
    this.sys = { power: [], cooling: [], compute: [], business: [], struct: [] };
    this.batches = new Map(); this.instB = new Map(); this.flowG = new Map(); this.riserG = new Map(); this.kg = {}; this.fanB = [];
    this.roots = {}; this.podTags = {}; this.snTags = {}; this.tokens = {}; this.bldTags = {}; this.arcs = [];
    this.viewMode = 'status'; this.time = 0; this.labelAcc = 1; this.selected = null; this.bizOn = true; this.cab = null; this.hov = null;
    this.view = { level: 'campus', zone: 'park', bld: null, pod: null, sn: null, rack: null, node: null, npu: null };
    this.onSelect = () => {}; this.onView = () => {}; this.onUser = () => {}; this.onTop = () => {};
    this.top = false;   // 俯视模式

    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: true }));
    const gl = r.getContext(), info = gl.getExtension('WEBGL_debug_renderer_info');
    this.software = info && /swiftshader|llvmpipe|software/i.test(gl.getParameter(info.UNMASKED_RENDERER_WEBGL));
    this.instant = this.software || matchMedia('(prefers-reduced-motion: reduce)').matches;
    r.setPixelRatio(this.software ? 0.8 : Math.min(devicePixelRatio, 2));
    r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.05;
    r.shadowMap.enabled = !this.software; r.shadowMap.type = THREE.PCFShadowMap; r.shadowMap.autoUpdate = false;
    container.appendChild(r.domElement);
    const lr = (this.labelRenderer = new CSS2DRenderer());
    lr.domElement.className = 'label-layer';
    container.appendChild(lr.domElement);
    this.tip = document.createElement('div'); this.tip.id = 'tip'; container.appendChild(this.tip);

    // 白天的露天园区：天空渐变 + 远处薄雾 + 太阳光
    this.scene = new THREE.Scene();
    this.scene.background = this.exteriorSky = skyTexture();
    this.sectionBackground = new THREE.Color(0xe1e9f1);
    this.scene.fog = new THREE.FogExp2(0xdfe7ee, 0.00016);   // 空气透视：越远越淡、越偏蓝灰
    this.camera = new THREE.PerspectiveCamera(38, 1, 1, 14000);
    this.controls = new OrbitControls(this.camera, r.domElement);
    this.controls.target.set(0, 2, 8);
    this.camera.position.copy(DIR_CAMPUS).multiplyScalar(460).add(this.controls.target);
    this.controls.enableDamping = true; this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.495; this.controls.minDistance = 0.22; this.controls.maxDistance = 4200;

    // 环境反射：让金属机柜、管道有真实的明暗层次
    const sunDir = new THREE.Vector3(150, 240, 210).normalize();
    { // 环境光：按大气散射算出来的天空（太阳方向和主光一致），金属和玻璃反射的是真实的天空而不是摄影棚
      const sky = new Sky(); sky.scale.setScalar(1000);
      const u = sky.material.uniforms; u.turbidity.value = 4; u.rayleigh.value = 1.2; u.mieCoefficient.value = 0.004; u.mieDirectionalG.value = 0.8; u.sunPosition.value.copy(sunDir);
      const es = new THREE.Scene(); es.add(sky);

      const pm = new THREE.PMREMGenerator(r); this.scene.environment = pm.fromScene(es, 0, 0.1, 2000).texture; this.scene.environmentIntensity = 0.07; pm.dispose();   // 天空的亮度很高，只取一小部分做环境光
    }
    this.scene.add(new THREE.HemisphereLight(0xe8f1ff, 0x9c9a8c, 1.5));
    this.scene.add(new THREE.AmbientLight(0xffffff, 0.35));
    const sun = new THREE.DirectionalLight(0xfff3df, 3.0);
    sun.position.set(150, 240, 210); sun.target.position.set(0, 0, 0);
    sun.castShadow = true; sun.shadow.mapSize.set(4096, 4096); sun.shadow.bias = -0.0005; sun.shadow.normalBias = 0.08;
    Object.assign(sun.shadow.camera, { left: -240, right: 240, top: 190, bottom: -190, near: 10, far: 900 });
    this.scene.add(sun, sun.target); this.sun = sun; this.sunZone = 'g1'; this.sunDir = sunDir.clone();

    this.dot = dotTexture();
    this.unitCyl = new THREE.CylinderGeometry(1, 1, 1, 8);
    this.makeMaterials();
    this.croot = this.mkRoot('c', 0, 0, 0, null);
    this.buildCampus();
    for (const b of BUILDINGS) this.buildBuilding(b);
    this.buildBldTags();
    this.buildBiz();
    this.buildInteriors();
    this.flush(); this.flushInst(); this.flushFlows(); this.flushRisers(); this.buildGauges();
    for (const b of BUILDINGS) this.applyExplode(this.roots[b.id], 0);
    this.applyExplode(this.croot, 0);

    // 选中框（蓝）与悬停框（深灰）
    this.selBox = new THREE.Box3Helper(new THREE.Box3(), 0x1a6fe0);
    this.hovBox = new THREE.Box3Helper(new THREE.Box3(), 0x20262d);
    this.hovBox.material.transparent = true; this.hovBox.material.opacity = 0.75;
    this.selBox.visible = this.hovBox.visible = false; this.scene.add(this.selBox, this.hovBox);
    // 故障过程当前讲到的这一步：设备上的蓝色圆环；任务倒换时源超节点（灰框）和目标超节点（蓝框）
    this.story = null;
    this.storyRing = new THREE.Mesh(new THREE.TorusGeometry(1, 0.022, 8, 64).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x2f8cf0, transparent: true, depthWrite: false, toneMapped: false }));
    this.storyRing.visible = false; this.scene.add(this.storyRing);
    this.storyBox = [0x7b848d, 0x2f8cf0].map((c) => { const b = new THREE.Box3Helper(new THREE.Box3(), c); b.visible = false; this.scene.add(b); return b; });
    // 源 / 目标超节点各罩一个半透明的体块，上方一块大标牌：角色、编号、当前状态和进度
    this.storyFill = [0x8a929b, 0x2f8cf0].map((c) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(7.1, CAB_H + 0.7, 4.5), new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.1, depthWrite: false, toneMapped: false }));
      m.visible = false; m.renderOrder = 4; this.scene.add(m); return m;
    });
    this.storyTags = ['源超节点', '目标超节点'].map((cap) => { const t = this.tag(this.scene, 'story-tag', `<small>${cap}</small><b></b><span></span><i><u></u></i>`, 0, 0, 0); t.o.visible = false; return t; });

    // 环境光遮蔽：设备和地面、设备之间的接缝处变暗，立体感更真。可以在"显示"里关掉
    this.overlay = new THREE.Scene();   // 粗线（倒换弧线、光纤走向）单独一层，最后画，不参与遮蔽计算
    for (const a of this.arcs) this.overlay.add(a.line);
    // 遮蔽直接用主画面那一遍留下的深度（法线由深度算出来），不再为它把整个场景多画一遍：开着遮蔽时绘制次数和三角形数减半
    const rt = new THREE.WebGLRenderTarget(4, 4, { samples: 4, type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(4, 4) });
    this.composer = new EffectComposer(r, rt);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.gtao = new GTAOPass(this.scene, this.camera, 4, 4);
    this.gtao.setGBuffer(this.composer.readBuffer.depthTexture, undefined);
    { const g = this.gtao, render = g.render.bind(g);
      g.render = (renderer, wb, rb, ...rest) => { const d = rb.depthTexture; g.gtaoMaterial.uniforms.tDepth.value = d; g.pdMaterial.uniforms.tDepth.value = d; g.depthRenderMaterial.uniforms.tDepth.value = d; render(renderer, wb, rb, ...rest); }; }
    this.gtao.updateGtaoMaterial({ radius: 0.7, distanceExponent: 1.4, thickness: 1.2, scale: 1.15, samples: 12 });
    this.gtao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 6, rings: 2, samples: 12 });
    this.composer.addPass(this.gtao); this.composer.addPass(new OutputPass());
    this.aoOn = !this.software;
    // 画质：auto = 帧时间持续偏长时自动关掉遮蔽并降低分辨率（集成显卡）；high = 一直开；std = 一直关
    this.quality = 'auto'; this.ftAvg = 16; this.ftSlow = 0; this.ftLast = performance.now();
    // 状态轮廓：异常的设备保持真实外观，只加一圈细框（琥珀 = 降级，红 = 故障，蓝 = 接管）
    this.stBoxes = Array.from({ length: 48 }, () => { const b = new THREE.Box3Helper(new THREE.Box3(), 0xffffff); b.visible = false; b.material.transparent = true; b.material.depthTest = false; this.scene.add(b); return b; });

    this.bindPointer();
    this.resize();
    this.assets = { state: 'loading', used: [], problems: [] };
    loadAssets(this).then((a) => { this.assets = a; this.onAssets?.(a); });
    new ResizeObserver(() => this.resize()).observe(container);
  }

  // ---------- 材质 ----------
  makeMaterials() {
    const M = (color, o = {}, noCast = false) => {
      const m = new THREE.MeshStandardMaterial({ color, roughness: 0.8, metalness: 0.08, ...o });
      m.userData.noCast = noCast; return m;
    };
    const glow = (color, k = 0.5) => ({ emissive: color, emissiveIntensity: k });
    this.m = {
      // 室外
      ground: M(0xffffff, { roughness: 1, map: (() => { const t = terrainTexture(); t.repeat.set(1 / 1500, 1 / 1500); return t; })() }, true), field1: M(0x789784, { roughness: 1 }, true), field2: M(0x608779, { roughness: 1 }, true),
      pad: M(0xffffff, { roughness: 0.95, map: (() => { const t = grainTexture(0xc3c6c8, 0.07, 1 / 24, 4); return t; })() }, true), asphalt: M(0x43474c, { roughness: 0.95 }, true), trench: M(0x5a5f65, { roughness: 0.9 }, true),
      curb: M(0xd0d2d3, {}, true), line: M(0xf3f0e4, {}, true), grass: M(0x5f8448, { roughness: 1 }, true), gravel: M(0xa59f94, { roughness: 1 }, true),
      concrete: M(0xb3b7ba, {}, true), shed: M(0xcfd3d6), shedRoof: M(0x8f979e, {}, true), fence: M(0x8b959f, { metalness: 0.5 }),
      tree: M(0x3f6b38, { roughness: 1 }), tree2: M(0x527a3e, { roughness: 1 }), trunk: M(0x5b4a38),
      car1: M(0xd4d8dc, { metalness: 0.5, roughness: 0.4 }), car2: M(0x2c3e5c, { metalness: 0.5, roughness: 0.4 }), car3: M(0x8c2f2a, { metalness: 0.5, roughness: 0.4 }),
      // 楼内
      slab: M(0x9aa1a8, { roughness: 0.85 }), slabEdge: M(0x6d757d, {}, true), roof: M(0xc8ccd0, { roughness: 0.9 }), plinth: M(0x7b858f, {}, true),
      steel: M(0x9aa5ae, { metalness: 0.6, roughness: 0.45 }), dark: M(0x24292f), door: M(0x15181c, { roughness: 0.6 }),
      white: M(0xeef0f1), light: M(0xc4cace), ceramic: M(0xb7a48b), resin: M(0x8f4630, { roughness: 0.5 }),
      glass: M(0x4f83ad, { metalness: 0.5, roughness: 0.15, ...glow(0x2a5e8a, 0.25) }),
      pipeS: M(0x2a8fc0, { metalness: 0.5, roughness: 0.4 }), pipeR: M(0xc56a30, { metalness: 0.5, roughness: 0.4 }), pipeCW: M(0x3f9a72, { metalness: 0.5, roughness: 0.4 }),
      cabA: M(0xb3a15c, { metalness: 0.45 }), cabB: M(0x8d82b5, { metalness: 0.45 }), cabSrc: M(0x9a9482, { metalness: 0.45 }), cabBat: M(0xb08a5a, { metalness: 0.45 }),
      fiber: M(0xff9a2e, glow(0xff7a00, 0.35)),
      // 设备内部
      tray: M(0x58616c, { metalness: 0.5, roughness: 0.5 }), trayFace: M(0x191d22, { roughness: 0.5 }), copper: M(0xc47a3a, { metalness: 0.8, roughness: 0.35, ...glow(0x6a3008, 0.25) }),
      pcb: M(0xffffff, { roughness: 0.55, metalness: 0.1, map: pcbTexture() }), pumpBody: M(0x3f7896, { metalness: 0.4, roughness: 0.5 }),
      psuA: M(0x9a8226, { metalness: 0.4 }), psuB: M(0x6650a4, { metalness: 0.4 }),
      // 机柜、节点、卡内部细节用的材质：镀镍冷板、黑色塑料连接器、金手指、橡胶软管、硅片、贴片电容、铝型材
      nickel: M(0xd6dadd, { metalness: 0.92, roughness: 0.2 }), plastic: M(0x14161a, { roughness: 0.55 }), gold: M(0xd9b24c, { metalness: 0.9, roughness: 0.3 }),
      hoseS: M(0x1d5f92, { roughness: 0.75 }), hoseR: M(0xa8431d, { roughness: 0.75 }), silicon: M(0x566070, { metalness: 0.95, roughness: 0.1 }),
      mlcc: M(0xb89a6a, { roughness: 0.6 }), alu: M(0xb9c0c6, { metalness: 0.8, roughness: 0.35 }), latch: M(0xe9ecee, { roughness: 0.5 }),
      cabGlass: new THREE.MeshStandardMaterial({ color: 0xbfd8ee, transparent: true, opacity: 0.12, roughness: 0.1, metalness: 0.3, depthWrite: false, side: THREE.DoubleSide }),
      rackFace: M(0xb4bcc3, { metalness: 0.55, roughness: 0.38 }), icFace: M(0x86a3b0, { metalness: 0.55, roughness: 0.38 }), stoFace: M(0xa3abb2, { metalness: 0.55, roughness: 0.4 }), tray2: M(0x8d98a2, { metalness: 0.5, roughness: 0.5 }),
      cabDoor: new THREE.MeshStandardMaterial({ color: 0x20262e, transparent: true, opacity: 0.5, roughness: 0.5, metalness: 0.4, side: THREE.DoubleSide }),
      meshDoor: new THREE.MeshStandardMaterial({ color: 0x14171b, metalness: 0.55, roughness: 0.5, alphaMap: (() => { const t = perfTexture(); t.repeat.set(22, 70); return t; })(), transparent: true, depthWrite: false }),
      itFloor: M(0xffffff, { roughness: 0.55, metalness: 0.05, map: floorTexture((PITCH - 0.6) / 0.6, (HALF_D * 2) / 0.6) }, true),
      lamp: new THREE.MeshBasicMaterial({ color: 0xfdfbf4, toneMapped: false }),
      proxy: new THREE.MeshBasicMaterial({ visible: false }),
      wire: new THREE.LineBasicMaterial({ color: 0x5f6a75, transparent: true, opacity: 0.85 }),
      lattice: new THREE.MeshBasicMaterial({ color: 0x77828d, wireframe: true }),
    };
    this.m.itFloor.userData.noCast = false;   // 楼板要投影：楼里不该被太阳直晒，设备在灯光和环境光下才有层次
    for (const k of ['ground', 'pad', 'asphalt', 'grass', 'slab', 'concrete']) this.m[k].userData.worldUV = true;   // 这几种材质的贴图按现实里的米数铺，不跟着方块的大小拉伸
    this.m.cabGlass.userData.noCast = true; this.m.cabDoor.userData.noCast = true; this.m.meshDoor.userData.noCast = true; this.m.lamp.userData.noCast = true;
    this.ledMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    this.multi = multiMaterial(); this.fineObjs = []; this.fineFar = false;
    this.riserMat = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.45, roughness: 0.45 });
    // 楼体外壳材质每栋楼一套，便于单独淡出
    this.shells = [];
    this.shellMats = () => { const s = {
      clad: Object.assign(M(0xe3e6e9, { roughness: 0.6, metalness: 0.25 }), { userData: { worldUV: true } }), trim: M(0xbfc5cb, { roughness: 0.6, metalness: 0.25 }, true), dark: M(0x59626c, { roughness: 0.7 }),
      louver: M(0x77808a, { roughness: 0.6, metalness: 0.3 }, true), glass: M(0x4f83ad, { metalness: 0.5, roughness: 0.15, ...glow(0x2a5e8a, 0.3) }),
    }; for (const k in s) s[k].userData.own = true; this.shells.push(s); return s; };
  }

  // 每类设备的几何体与材质（各实例共享）
  kindGeo(kind) {
    if (this.kg[kind]) return this.kg[kind];
    const K = KIND[kind], [w, h, d] = K.size;
    // 外壳和普通材质的零件合成两个网格：main（外壳 + 大件，外壳部分跟随实例颜色）和 fine（细小零件，拉远不画）；带贴图 / 透明的零件仍各画各的
    const plainC = [bake(K.body ? K.body() : gBox(w, h, d), { color: _c, roughness: K.rough ?? 0.6, metalness: K.metal ?? 0.25, emissive: _c, emissiveIntensity: 0 }, 1)], plainF = [], special = [];
    for (const [mk, geo] of K.deco ? K.deco() : []) {
      const mat = this.m[mk];
      if (!isPlain(mat)) { special.push([geo, mat]); continue; }
      const [c, f] = splitFine(geo);
      if (c) plainC.push(bake(c, mat)); if (f) plainF.push(bake(f, mat));
    }
    return (this.kg[kind] = { main: mg(plainC), fine: plainF.length ? mg(plainF) : null, led: K.led ? K.led() : ledStrips(w, h, d), special });
  }

  // ---------- 静态几何合批：同一父节点 + 同一材质合并为一个网格 ----------
  add(parent, mat, geo) {
    let m = this.batches.get(parent); if (!m) this.batches.set(parent, (m = new Map()));
    let a = m.get(mat); if (!a) m.set(mat, (a = []));
    a.push(geo.applyMatrix4(_m));
  }

  box(parent, mat, w, h, d, x, y, z, ry = 0) { // y = 底面标高
    _m.makeRotationY(ry).setPosition(x, y + h / 2, z);
    this.add(parent, mat, new THREE.BoxGeometry(w, h, d));
  }

  cyl(parent, mat, r, h, x, y, z, { rt = r, seg = 12, rx = 0, rz = 0 } = {}) { // 竖直时 y = 底面；横放时 y = 轴心
    _m.makeRotationFromEuler(_e.set(rx, 0, rz)).setPosition(x, rx || rz ? y : y + h / 2, z);
    this.add(parent, mat, new THREE.CylinderGeometry(rt, r, h, seg));
  }

  seg(parent, mat, ax, ay, az, bx, by, bz, r) {
    _a.set(ax, ay, az); _b.set(bx, by, bz);
    const len = _a.distanceTo(_b); if (len < 1e-4) return;
    _q.setFromUnitVectors(UP, _b.clone().sub(_a).normalize());
    _m.compose(_a.add(_b).multiplyScalar(0.5), _q, _one);
    this.add(parent, mat, new THREE.CylinderGeometry(r, r, len + r, r >= 0.1 ? 14 : 8));
  }

  flush() {
    for (const [parent, m] of this.batches) {
      // 普通材质的合成最多三个网格：投影的、不投影的、细小零件（拉远不画）
      const plain = { cast: [], flat: [], fine: [] };
      const put = (geo, mat, cast, fine) => {
        const mesh = new THREE.Mesh(geo, mat);
        mesh.castShadow = cast; mesh.receiveShadow = true; parent.add(mesh);
        if (fine) { mesh.visible = !this.fineFar; this.fineObjs.push(mesh); }
      };
      for (const [mat, geos] of m) {
        if (!isPlain(mat)) { const geo = mg(geos); if (mat.userData.worldUV) worldUV(geo); put(geo, mat, !mat.userData.noCast, false); continue; }
        for (const g of geos) plain[isFine(g) ? 'fine' : mat.userData.noCast ? 'flat' : 'cast'].push(bake(g, mat));
      }
      if (plain.cast.length) put(mg(plain.cast), this.multi, true, false);
      if (plain.flat.length) put(mg(plain.flat), this.multi, false, false);
      if (plain.fine.length) put(mg(plain.fine), this.multi, false, true);
    }
    this.batches.clear();
  }

  // ---------- 层级节点：根（园区 / 机房楼）→ 楼层 → 系统 ----------
  mkRoot(id, x, z, rot, bld) {
    const g = new THREE.Group(); g.position.set(x, 0, z); g.rotation.y = rot; this.scene.add(g);
    const dynWrap = new THREE.Group(); g.add(dynWrap);
    return { id, g, x, z, rot, cos: Math.cos(rot), sin: Math.sin(rot), bld, ps: bld ? bld.ps : 1, mx: bld ? bld.mx : 1, backOn: true, floors: {}, nodes: {}, dyn: {}, dynWrap, risers: [], flows: [], floorTags: [], gauges: [], e: 0, eT: 0, pl: 0, plT: 0 };
  }

  floor(root, f) {
    if (!root.floors[f]) { const fg = (root.floors[f] = new THREE.Group()); fg.position.y = FLOOR_Y[f]; root.g.add(fg); }
    return root.floors[f];
  }

  node(root, f, sys) {
    const key = f + sys;
    if (!root.nodes[key]) { const n = (root.nodes[key] = new THREE.Group()); this.floor(root, f).add(n); this.sys[sys].push(n); }
    return root.nodes[key];
  }

  // 梁柱单独合批，观察机柜或剖切楼层时可以隐藏，不影响设备和楼板。
  frame(root, f) {
    root.frame ??= {};
    if (!root.frame[f]) this.node(root, f, 'struct').add(root.frame[f] = new THREE.Group());
    return root.frame[f];
  }

  dynNode(root, sys) {
    if (!root.dyn[sys]) { const n = (root.dyn[sys] = new THREE.Group()); root.dynWrap.add(n); this.sys[sys].push(n); }
    return root.dyn[sys];
  }

  // 根内局部坐标（x, 相对楼面的 y, z, 楼层）→ 世界坐标
  // 俯视模式（pl = 1）下各楼层平铺：同一高度、沿进深方向错开
  world(root, x, y, z, f = 0, e = root.e, out = new THREE.Vector3(), pl = e === root.e ? root.pl : 0) {
    const lz = z + pl * root.ps * PLAN_Z[f], ly = FLOOR_Y[f] + y + e * GAP * f;
    return out.set(root.x + x * root.cos + lz * root.sin, ly + (PLAN_Y + y - ly) * pl, root.z - x * root.sin + lz * root.cos);
  }
  // 镜头目标用：布局动画结束后的位置
  wT(root, x, y, z, f = 0) { return this.world(root, x, y, z, f, 1, new THREE.Vector3(), root.plT); }

  dirOf(root, dir) { return dir.clone().applyAxisAngle(UP, root.rot); }

  // ---------- 设备（实例化）----------
  equip(id, root, f, sys, kind, x, z, y = 0, extra = null) {
    if (this.sim.gen === 'gen2' && G2_KIND[kind]) kind = G2_KIND[kind];   // 下一代：同一个位置换外形
    const K = KIND[kind], sc = (extra && extra.sc) || CAB_SCALE[kind] || [1, 1, 1], turn = !!(extra && extra.ry), comp = this.sim.comps[id];
    // ry = 绕竖轴转 ±90°（水力模块撬块、风墙沿进深方向摆）：占地的宽和深对调
    const w = K.size[turn ? 2 : 0] * sc[turn ? 2 : 0], h = K.size[1] * sc[1], d = K.size[turn ? 0 : 2] * sc[turn ? 0 : 2];
    const key = `${root.id}|${f}|${sys}|${kind}`;
    let b = this.instB.get(key); if (!b) this.instB.set(key, (b = { root, f, sys, kind, items: [] }));
    const v = { id, kind, comp, root, f, sys, x, y, z, w, h, d, sc, batch: b, idx: b.items.length, pod: comp.pod, auto: K.auto, lift: K.lift ?? 1,
      ring: Math.max(w, d) * 0.7, last: '', lc: -1, bc: -1, sy: 1, label: null, ...extra, sc };
    if (turn) v.q = new THREE.Quaternion().setFromAxisAngle(UP, extra.ry);
    b.items.push(v); this.vis[id] = v; this.visList.push(v);
    return v;
  }

  setInst(v) {
    const b = v.batch;
    const k = v.sy < 0.01 ? 0.001 : 1;   // 进入设备内部时原外壳整体隐去
    _m.compose(_p.set(v.x, v.y, v.z), v.q || (v.face < 0 ? Q_BACK : _qI), _s.set(k * v.sc[0], v.sy * v.sc[1], k * v.sc[2]));
    b.body.setMatrixAt(v.idx, _m); b.led.setMatrixAt(v.idx, _m);
    for (const d of b.deco) d.setMatrixAt(v.idx, _m);
    b.dirtyM = true;
  }

  // 第 3 步新增的部件，仿真那边可能还没有：部件存在就画成可点的实例；不存在就只画同样的外形（不可点、不随状态变），悬停有说明
  equipOpt(id, root, f, sys, kind, x, z, y = 0, extra = null, name = '', desc = '') {
    if (this.sim.comps[id]) return this.equip(id, root, f, sys, kind, x, z, y, extra);
    const K = KIND[kind], G = this.kindGeo(kind), parent = this.node(root, f, sys), turn = !!(extra && extra.ry);
    const q = turn ? new THREE.Quaternion().setFromAxisAngle(UP, extra.ry) : extra && extra.face < 0 ? Q_BACK : _qI;
    const put = (mat, geo) => { _m.compose(_p.set(x, y, z), q, _one); this.add(parent, mat, geo.clone()); };
    put(((this.ghostMat ||= {})[K.color] ||= new THREE.MeshStandardMaterial({ color: K.color, roughness: K.rough ?? 0.6, metalness: K.metal ?? 0.25 })), K.body ? K.body() : gBox(...K.size));
    put(this.m.light, G.led);
    for (const [mk, geo] of K.deco ? K.deco() : []) put(this.m[mk], geo);
    if (name) this.hint(parent, name, desc, x, y, z, K.size[turn ? 2 : 0], K.size[1], K.size[turn ? 0 : 2], root.bld ? root.bld.pods.find((p) => Math.abs(x - podLX(p)) <= PITCH / 2) || null : null);
    return null;
  }

  flushInst() {
    const fanGeo = mg([new THREE.BoxGeometry(3.1, 0.06, 0.5), new THREE.BoxGeometry(0.5, 0.06, 3.1)]);
    for (const b of this.instB.values()) {
      const K = KIND[b.kind], n = b.items.length, node = this.node(b.root, b.f, b.sys), G = this.kindGeo(b.kind);
      const cast = true;   // 阴影图是静态的（只在布局变化时重算），室内设备也投影，机柜之间、设备脚下才有接触阴影
      const mk = (geo, mat, c) => { const o = new THREE.InstancedMesh(geo, mat, n); o.castShadow = c; o.receiveShadow = true; node.add(o); return o; };
      b.body = mk(G.main, this.multi, cast);
      b.led = mk(G.led, this.ledMat, false);
      b.deco = G.special.map(([geo, mat]) => mk(geo, mat, false));
      if (G.fine) { b.fine = mk(G.fine, this.multi, false); b.fine.visible = !this.fineFar; b.deco.push(b.fine); this.fineObjs.push(b.fine); }
      // 机柜底部的 A / B 电源框面板：逐实例着色（哪一路失电、哪一路在带全部负载，从外面就能看出来）
      if (K.psu) { b.psu = K.psu().map((geo) => mk(geo, (this.psuMat ||= new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.4, roughness: 0.55 })), false)); b.deco.push(...b.psu); }
      b.body.userData.batch = b; this.pickables.push(b.body);
      for (const v of b.items) {
        this.setInst(v); b.body.setColorAt(v.idx, _c.setHex(K.color)); b.led.setColorAt(v.idx, _c.setHex(LED_OK));
        if (b.psu) { b.psu[0].setColorAt(v.idx, _c.setHex(PSU_COL[0][1])); b.psu[1].setColorAt(v.idx, _c.setHex(PSU_COL[1][1])); }
      }
      for (const o of [b.body, b.led, ...b.deco]) { o.instanceMatrix.needsUpdate = true; o.computeBoundingSphere(); }
      b.dirtyM = false;
      if (b.kind === 'tower') { b.fan = mk(fanGeo, this.m.steel, false); b.fanA = new Float32Array(n); b.fan.frustumCulled = false; this.fanB.push(b); }
    }
  }

  // ---------- 管线 ----------
  // 路径点 [x, y, z, 楼层]：y 相对所在楼层的楼面。同层管段为静态合批，跨层立管随楼层拉开而伸缩。
  path(root, sys, pts, r, mat) {
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      if (a[3] === b[3]) { this.seg(this.node(root, a[3], sys), mat, a[0], a[1], a[2], b[0], b[1], b[2], r); if (r >= 0.1 && (mat === this.m.pipeS || mat === this.m.pipeR || mat === this.m.pipeCW)) this.pipeFit(this.node(root, a[3], sys), a, b, r); }
      else {
        const key = root.id + sys;
        let g = this.riserG.get(key); if (!g) this.riserG.set(key, (g = { root, sys, list: [] }));
        g.list.push({ a, b, r, color: mat.color.getHex() });
      }
    }
  }

  // 水管的管件：每段两端一对法兰，水平段每 3 m 左右一个支架（离地近的落地，高处的吊在楼板下）
  pipeFit(parent, a, b, r) {
    const m = this.m, dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], len = Math.hypot(dx, dy, dz); if (len < 0.9) return;
    const ux = dx / len, uy = dy / len, uz = dz / len;
    _q.setFromUnitVectors(UP, _v.set(ux, uy, uz));
    for (const t of [0.22, len - 0.22]) for (const o of [-0.035, 0.035]) {
      _m.compose(_a.set(a[0] + ux * (t + o), a[1] + uy * (t + o), a[2] + uz * (t + o)), _q, _one);
      this.add(parent, m.steel, new THREE.CylinderGeometry(r * 1.5, r * 1.5, 0.045, 14));
    }
    if (Math.abs(uy) > 0.2 || len < 2.4) return;
    const n = Math.max(1, Math.round(len / 3.2));
    for (let i = 0; i < n; i++) {
      const t = ((i + 0.5) / n) * len, x = a[0] + ux * t, y = a[1], z = a[2] + uz * t;
      _m.makeRotationY(Math.atan2(ux, uz)).setPosition(x, y, z); this.add(parent, m.dark, new THREE.BoxGeometry(r * 2.7, r * 2.5, 0.07));   // 管夹
      if (y < 3.2) { if (y - r > 0.25) this.box(parent, m.steel, 0.07, y - r, 0.07, x, 0, z); }
      else if (y < 6.3) this.box(parent, m.steel, 0.03, 6.6 - y - r, 0.03, x, y + r, z);
    }
  }

  // 流动粒子：同一个根 + 同一个系统的所有流合并成一个 Points，开关用顶点 alpha 表达
  flow(root, sys, pts, { color, spacing = 2.1, speed = 7, state }) {
    const f = { root, pts, P: pts.map(() => new THREE.Vector3()), cum: [], total: 0, gap: 1, offset: 0, base: color, speed, state, n: 0, start: 0, on: null, hex: -1 };
    this.layoutFlow(f, 1);
    f.n = Math.max(2, Math.round(f.total / spacing)); f.gap = f.total / f.n;
    const key = root.id + sys;
    let g = this.flowG.get(key); if (!g) this.flowG.set(key, (g = { root, sys, flows: [], n: 0 }));
    f.start = g.n; g.n += f.n; g.flows.push(f); root.flows.push(f);
  }

  layoutFlow(f, e, pl = 0) {
    f.cum = [0];
    f.pts.forEach((p, i) => {
      const y = FLOOR_Y[p[3]] + p[1] + e * GAP * p[3];
      f.P[i].set(p[0], y + (PLAN_Y + p[1] - y) * pl, p[2] + pl * f.root.ps * PLAN_Z[p[3]]);
      if (i) f.cum.push(f.cum[i - 1] + f.P[i].distanceTo(f.P[i - 1]));
    });
    f.total = f.cum[f.cum.length - 1];
    if (f.n) f.gap = f.total / f.n;
  }

  flushFlows() {
    for (const g of this.flowG.values()) {
      const geo = new THREE.BufferGeometry();
      g.pos = new Float32Array(g.n * 3); g.col = new Float32Array(g.n * 4);   // RGBA：alpha = 0 表示这段管线没有流动
      geo.setAttribute('position', new THREE.BufferAttribute(g.pos, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(g.col, 4));
      const mat = new THREE.PointsMaterial({ map: this.dot, size: g.root.bld ? 0.62 : 1.5, vertexColors: true, transparent: true, depthWrite: false });
      g.points = new THREE.Points(geo, mat); g.points.frustumCulled = false;
      this.dynNode(g.root, g.sys).add(g.points);
    }
  }

  flushRisers() {
    for (const g of this.riserG.values()) {
      g.mesh = new THREE.InstancedMesh(this.unitCyl, this.riserMat, g.list.length);
      g.list.forEach((r, i) => g.mesh.setColorAt(i, _c.setHex(r.color)));
      g.mesh.frustumCulled = false;
      this.dynNode(g.root, g.sys).add(g.mesh); g.root.risers.push(g);
    }
  }

  line(root, sys, pts, { r = 0.12, mat, color, state, spacing, speed }) {
    this.path(root, sys, pts, r, mat || this.m.steel);
    if (color !== undefined) this.flow(root, sys, pts, { color, state, spacing, speed });
  }

  // 供/回水管成对：回水管由供水管平移 off 后反向，保证两根首尾对应、流向相反
  pipePair(root, pts, { r = 0.16, off = [0, 0.42, 0], supply, ret, matS, matR, colS = C_SUPPLY, colR = C_RETURN, spacing }) {
    this.line(root, 'cooling', pts, { r, mat: matS || this.m.pipeS, color: colS, state: supply, speed: 6, spacing });
    const back = pts.map((p) => [p[0] + off[0], p[1] + off[1], p[2] + off[2], p[3]]).reverse();
    this.line(root, 'cooling', back, { r, mat: matR || this.m.pipeR, color: colR, state: ret || supply, speed: 6, spacing });
  }

  waterColor(t) {
    return (this._wc ||= new THREE.Color()).setHex(C_SUPPLY).lerp((this._wr ||= new THREE.Color(C_RETURN)), clamp01((t - 25) / 14));
  }

  tag(parent, cls, html, x, y, z, onclick) {
    const el = document.createElement('div'); el.className = cls; el.innerHTML = html;
    if (onclick) el.onclick = onclick;
    const o = new CSS2DObject(el); o.position.set(x, y, z); parent.add(o);
    return { el, o };
  }

  // 悬停说明：不能点选的固定设施（电池间、储油罐、运维中心…）悬停时也能看到名称；y 为底面标高
  hint(parent, name, desc, x, y, z, w, h, d, pod = null) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), this.m.proxy);
    mesh.position.set(x, y + h / 2, z); mesh.userData.site = { name, desc, pod }; parent.add(mesh); this.siteHits.push(mesh);
  }


  // “楼”这一级的标签（点击进入）。pod 布局每排一个，跟着这一排的屋面走；wuhu 布局整栋 1 号楼一个
  buildBldTags() {
    for (const B of WINGS) {
      const go = () => { this.onUser(); this.building(B.id); };
      this.bldTags[B.id] = WUHU ? this.tag(this.croot.g, 'bld-tag', '<b></b><span></span>', DC_X[0], 44, 0, go) : this.tag(this.roots[B.id].g, 'bld-tag', '<b></b><span></span>', 0, 40, 0, go);
    }
  }

  // ---------- 业务：平时不画框；业务异常、倒换或被选中时，才在超节点上罩一个任务框，倒换时飞向目标超节点 ----------
  buildBiz() {
    this.biz = new THREE.Group(); this.scene.add(this.biz); this.sys.business.push(this.biz);
    const plate = new THREE.BoxGeometry(8.9, 0.08, 4.9), frame = new THREE.EdgesGeometry(new THREE.BoxGeometry(8.9, 3.4, 4.9));
    for (const j of this.sim.jobs) {
      const g = new THREE.Group(); g.visible = false;
      const mat = new THREE.MeshBasicMaterial({ color: STATUS_COLOR.ok, transparent: true, opacity: 0.16, depthWrite: false, toneMapped: false });
      const top = new THREE.Mesh(plate, mat); top.position.y = 1.7;
      const lmat = new THREE.LineBasicMaterial({ color: STATUS_COLOR.ok, transparent: true, opacity: 0.9, toneMapped: false });
      const edges = new THREE.LineSegments(frame, lmat);
      g.add(top, edges);
      const id = j.id;
      const card = this.tag(g, 'sn-tag', '<b></b><span></span>', 0, 3.4, 0, () => {
        // 点业务标签：选中业务；不在机柜内部时顺带进入它所在的超节点
        this.onUser(); this.select(id);
        const sn = this.sim.jobs.find((x) => x.id === id).sn;
        if (this.view.level !== 'rack' && this.view.sn !== sn) this.focusSn(sn);
      });
      card.el.firstChild.textContent = j.name;
      this.biz.add(g);
      this.tokens[id] = { g, mat, lmat, el: card.el, card: card.o, meta: card.el.lastChild, init: false };
    }
    // 倒换连线：源超节点 → 目标超节点的弧线（最多同时 6 条）；准备阶段虚线，切换阶段实线
    this.arcMat = [0.5, 1].map((op) => new LineMaterial({ color: STATUS_COLOR.active, linewidth: 5, transparent: true, opacity: op, depthTest: false, dashed: op < 1, dashSize: 2.2, gapSize: 1.6 }));
    for (let i = 0; i < 6; i++) {
      const geo = new LineGeometry(); geo.setPositions(new Float32Array(33 * 3));
      const line = new Line2(geo, this.arcMat[1]); line.visible = false; line.renderOrder = 5; line.frustumCulled = false;
      const dot = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshBasicMaterial({ color: STATUS_COLOR.active, depthTest: false, toneMapped: false }));
      dot.renderOrder = 6; dot.visible = false;
      this.biz.add(dot); this.arcs.push({ line, geo, dot, key: '' });
    }
  }


  // ---------- 外观 ↔ 剖面：楼层拉开、外墙淡出（每栋楼独立）----------
  // pl：俯视平铺的程度（0 = 竖向堆叠 / 拉开，1 = 四个楼层平铺）
  applyExplode(root, e, pl = root.pl) {
    root.e = e; root.pl = pl;
    const inside = e > 0.01;
    const fy = (f) => { const y = FLOOR_Y[f] + e * GAP * f; return y + (PLAN_Y - y) * pl; };
    for (const f in root.floors) {
      const g = root.floors[f]; g.position.y = fy(+f); g.position.z = pl * root.ps * PLAN_Z[f];
      if (root.bld) g.visible = root.cut == null ? (+f === 3 || inside) : +f === root.cut;
    }
    if (root.bld) root.dynWrap.visible = inside && root.cut == null;
    for (const g of root.risers) {
      g.list.forEach(({ a, b, r }, i) => {
        _a.set(a[0], fy(a[3]) + a[1], a[2] + pl * root.ps * PLAN_Z[a[3]]); _b.set(b[0], fy(b[3]) + b[1], b[2] + pl * root.ps * PLAN_Z[b[3]]);
        const len = _a.distanceTo(_b);
        _q.setFromUnitVectors(UP, _v.subVectors(_b, _a).normalize());
        _m.compose(_p.addVectors(_a, _b).multiplyScalar(0.5), len > 1e-4 ? _q : _qI, _s.set(r, Math.max(len, 1e-4), r)); g.mesh.setMatrixAt(i, _m);
      });
      g.mesh.instanceMatrix.needsUpdate = true;
    }
    for (const f of root.flows) this.layoutFlow(f, e, pl);
    if (root.bld) {
      const op = Math.max(0, 1 - e * 2.2);
      root.shell.visible = op > 0.01;
      for (const mt of [...Object.values(root.sm), root.signMat]) { mt.transparent = op < 1; mt.opacity = op; mt.depthWrite = op > 0.5; }
      // 俯视时相邻超节点靠得近：标签向两侧错开，避免互相压住
      for (const p of root.bld.pods) for (const sn of this.sim.pods[p].sns) { const t = this.snTags[sn.id]; if (t) t.o.position.z = t.cz + Math.sign(t.cz) * 3.4 * pl; }
      for (const tg of root.floorTags) { tg.o.position.set(-B_HALF - 9, fy(tg.f) + 2.4 * (1 - pl), HALF_D * (1 - pl) + pl * root.ps * PLAN_Z[tg.f]); tg.show = e > 0.6; if (!tg.show) tg.o.visible = false; }
      if (!WUHU) this.bldTags[root.id].o.position.y = FLOOR_Y[3] + e * GAP * 3 + 14;
      const bh = FLOOR_Y[3] + e * GAP * 3 + 7;
      root.back.visible = root.cut == null && e > 0.05 && pl < 0.98 && root.backOn; root.back.scale.y = bh; root.back.position.y = bh / 2; root.back.material.opacity = Math.min(0.97, e * 1.4) * (1 - pl);
      root.planBack.visible = pl > 0.01; root.planBack.material.opacity = Math.min(1, pl * 1.2);
    }
    this.renderer.shadowMap.needsUpdate = true;
  }

  // ---------- 交互：逐级点击下钻；悬停时先告诉用户"这是什么、点一下会进到哪" ----------
  bindPointer() {
    const dom = this.renderer.domElement, ray = new THREE.Raycaster(), m = new THREE.Vector2();
    let down = null;
    const pick = (e) => {
      const r = dom.getBoundingClientRect();
      m.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(m, this.camera);
      // 设备内部视图：先看内部零件
      if (this.cab && this.cab.g.visible) {
        const pt = ray.intersectObjects(this.partHits.filter((o) => this.isVisible(o)), false)[0];
        if (pt) return { part: pt.object.userData.part };
      }
      const hit = ray.intersectObjects(this.pickables.filter((o) => this.isVisible(o)), false)[0];
      const ph = ray.intersectObjects(this.podHits.filter((o) => !!o.userData.plan === o.userData.root.pl > 0.5 && o.userData.root.g.visible), false)[0], hp = ph && ph.object.userData.pod;
      const sh = ray.intersectObjects(this.siteHits.filter((o) => this.isVisible(o)), false)[0];
      let v = null;
      if (hit) {
        // 射线先穿过某栋楼再打到楼外设备（例如楼后的柴发）时，算点在这栋楼上
        const c = hit.object.userData.batch.items[hit.instanceId];
        if (c && c.sy > 0.5 && (!hp || (c.pod && bldOf(c.pod) === bldOf(hp)) || hit.distance < ph.distance)) v = c;
      }
      if (sh && (!v || sh.distance < hit.distance)) {
        const s = sh.object.userData.site;
        if (s.pod || !hp || sh.distance < ph.distance) return { site: s, pod: s.pod };
      }
      if (v) return { v };
      return hp ? { pod: hp } : null;
    };
    dom.addEventListener('pointerdown', (e) => { down = [e.clientX, e.clientY]; this.setHover(null); });
    dom.addEventListener('pointerup', (e) => {
      const moved = !down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5;
      down = null;
      if (moved) { this.onUser(); return; }
      this.click(pick(e));
    });
    dom.addEventListener('wheel', () => { this.tween = null; this.onUser(); }, { passive: true });
    dom.addEventListener('pointerleave', () => this.setHover(null));
    let last = 0;
    dom.addEventListener('pointermove', (e) => {
      if (e.buttons) { if (down && Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) this.tween = null; return; }
      if (performance.now() - last < 60) return;
      last = performance.now();
      const a = this.tween ? null : this.resolve(pick(e));
      const r = dom.getBoundingClientRect();
      this.tip.style.left = `${Math.min(e.clientX - r.left, r.width - 320)}px`; this.tip.style.top = `${Math.min(e.clientY - r.top, r.height - 96)}px`;
      this.setHover(a);
      dom.style.cursor = a && a.act !== 'site' ? 'pointer' : 'grab';
    });
  }

  // 点到的东西在当前层级意味着什么：每点一次下钻一级（园区 → 机房楼 → POD → 超节点 → 机柜 / 设备内部）
  resolve(h) {
    if (!h) return null;
    if (h.part) return { act: 'part', part: h.part };
    const vw = this.view, lv = vw.level, v = h.v || null, pod = v ? v.pod : h.pod;
    if (!pod) return v ? { act: 'sel', v } : { act: 'site', site: h.site };            // 园区级设备 / 设施
    if (lv === 'campus') return { act: 'bld', bld: bldOf(pod) };
    if (lv === 'building' || bldOf(pod) !== vw.bld) return { act: 'pod', pod };
    const cab = v && (v.kind === 'rack' || v.kind === 'ic');
    if (pod !== vw.pod && !cab) return { act: 'pod', pod };
    if (h.site) return { act: 'site', site: h.site };
    if (!v) return null;
    if (cab) return lv === 'pod' || v.sn !== vw.sn ? { act: 'sn', sn: v.sn } : { act: 'open', v };
    // 有内部视图的设备（CDU / UPS）：已选中再点一次，或已在它所属的超节点里，就进入内部
    if (INSIDE[v.kind] && (this.selected === v.id || (lv !== 'pod' && v.comp.sn && v.comp.sn === vw.sn))) return { act: 'open', v };
    return { act: 'sel', v };
  }

  click(h) {
    const a = this.resolve(h), lv = this.view.level;
    this.onUser(); this.setHover(null);
    if (!a) { if (lv !== 'rack') this.select(null); else if (this.npuOpen != null) this.openNpu(null); else if (this.nodeOut != null) this.pullNode(null); return; }
    if (a.act === 'part') { if (a.part.click) a.part.click(); }
    else if (a.act === 'sel') this.select(a.v.id);
    else if (a.act === 'bld') this.building(a.bld);
    else if (a.act === 'pod') this.focusPod(a.pod);
    else if (a.act === 'sn') this.focusSn(a.sn);
    else if (a.act === 'open') this.enter(a.v.id);
  }

  setHover(a) {
    this.hov = a;
    if (!a) { this.tip.classList.remove('on'); this.hovBox.visible = false; return; }
    this.renderTip();
  }

  // 悬停提示 + 轮廓框：框住的就是点击后要进入的那一级
  renderTip() {
    const a = this.hov; if (!a) return;
    if (a.act === 'part' && !(this.cab && this.cab.g.visible)) { this.setHover(null); return; }
    const sim = this.sim, num = (n) => n.toLocaleString('en-US'), mw = (kw) => (kw / 1000).toFixed(1);
    let title = '', sub = '', hint = '', box = false;
    if (a.act === 'bld') {
      const B = WINGS.find((b) => b.id === a.bld), R = this.roots[B.roots[0]];
      title = B.name; hint = '点击进入';
      sub = `${B.pods.length} 个 ${ZONE_WORD} · ${num(B.pods.length * SN_PER_POD * RACKS_PER_SN * NPU_PER_RACK)} 张 NPU 卡 · ${mw(B.pods.reduce((s, p) => s + sim.pods[p].power, 0))} MW`;
      if (WUHU) this.hovBox.box.setFromCenterAndSize(_a.set(0, 13.8, 0), _s.set(136, 27, 134));   // 整栋 1 号楼
      else this.hovBox.box.setFromCenterAndSize(this.world(R, 0, 13.4, 0, 0, 0, _a), _s.set(B_HALF * 2 + 15, 27, 26));
      box = true;
    } else if (a.act === 'pod') {
      const pod = sim.pods[a.pod], R = this.rootOf(a.pod), top = FLOOR_Y[3] + R.e * GAP * 3 + 5.5;
      title = pod.name; hint = '点击进入';
      sub = `${SN_PER_POD} 个超节点 · ${num(SN_PER_POD * RACKS_PER_SN * NPU_PER_RACK)} 张 NPU 卡 · ${mw(pod.power)} MW`;
      if (R.pl > 0.5) this.hovBox.box.setFromCenterAndSize(this.local(R, podLX(a.pod), PLAN_Y + 2.5, R.ps * PLAN_MID, _a), _s.set(PITCH - 0.5, 6, 4 * PLAN_PITCH - 3));
      else this.hovBox.box.setFromCenterAndSize(this.world(R, podLX(a.pod), top / 2 - FLOOR_Y[0], 0, 0, 0, _a), _s.set(PITCH - 0.5, top, 2 * HALF_D + 0.8));
      box = true;
    } else if (a.act === 'sn') {
      const sn = sim.sns[a.sn], R = this.rootOf(sn.pod), j = sim.jobs.find((x) => x.sn === a.sn), [cx, cz] = snLocal(sn.pod, sn.k);
      title = sn.name; hint = '点击进入';
      sub = `${j ? j.name : '热备'} · ${RACKS_PER_SN} 计算柜 + ${ICS_PER_SN} 互联柜 · ${num(RACKS_PER_SN * NPU_PER_RACK)} 张 NPU 卡`;
      this.hovBox.box.setFromCenterAndSize(this.world(R, cx, 1.5, cz, 1, R.e, _a), _s.set(WUHU ? 7.3 : 9.1, 3.1, 5.1)); box = true;
    } else if (a.act === 'open' || a.act === 'sel') {
      const v = a.v;
      title = v.comp.name; sub = this.metricOf(v.comp);
      hint = a.act === 'open' ? '点击查看内部' : INSIDE[v.kind] ? '点击选中，再点一次查看内部' : '点击查看详情';
      this.hovBox.box.setFromCenterAndSize(this.world(v.root, v.x, v.y + v.h / 2, v.z, v.f, v.root.e, _a), _s.set(v.w + 0.12, v.h + 0.12, v.d + 0.12)); box = true;
    } else if (a.act === 'site') { title = a.site.name; sub = a.site.desc; }
    else if (a.act === 'part') { const p = a.part; title = typeof p.name === 'function' ? p.name() : p.name; sub = p.info ? p.info() : ''; hint = p.hint || ''; }
    const key = `${title}|${sub}|${hint}`;
    if (key !== this.tipKey) {
      this.tipKey = key; this.tip.innerHTML = '<b></b><span></span><em></em>';
      const [b, s, e] = this.tip.children;
      b.textContent = title; s.textContent = sub; e.textContent = hint; s.style.display = sub ? '' : 'none'; e.style.display = hint ? '' : 'none';
    }
    this.tip.classList.add('on');
    this.hovBox.visible = box;
  }

  isVisible(o) { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true; }

  select(id) { this.selected = id; this.labelAcc = 1; this.onSelect(id); }

  // 故障过程当前这一步对应的对象：{ id: 设备 / 机柜内单元 / 业务, from, to: 倒换的源和目标超节点 }
  setStory(s) { this.story = s || null; this.labelAcc = 1; }

  // 画质：auto / high / std。high 和 std 是固定档位；auto 先按 high 跑，帧时间持续超过 45 毫秒就先把分辨率倍率降到 1.25，还慢再关环境光遮蔽（等于 std）
  setQuality(q) {
    this.quality = q; this.ftSlow = 0;
    const lite = this.software && q !== 'high';
    this.aoOn = q !== 'std' && !lite;
    this.renderer.setPixelRatio(lite ? 0.8 : Math.min(devicePixelRatio, q === 'std' ? 1.25 : 2)); this.resize();
    if (this.onQuality) this.onQuality(q, this.aoOn);
  }
  setAO(on) { this.aoOn = !!on; }

  setLayer(key, on) {
    if (key === 'business') this.bizOn = on;
    for (const n of this.sys[key]) n.visible = on;
  }

  // ---------- 镜头：围绕目标的球坐标插值（方位角走最短弧，距离按对数插值）；跨得远时先拉远再推近 ----------
  go(target, dist, dir, dur) {
    const off = this.camera.position.clone().sub(this.controls.target);
    const s0 = new THREE.Spherical().setFromVector3(off), s1 = dir ? new THREE.Spherical().setFromVector3(dir) : s0.clone();
    let dth = s1.theta - s0.theta; dth -= Math.round(dth / (2 * Math.PI)) * 2 * Math.PI;
    const travel = this.controls.target.distanceTo(target);
    const bump = travel > Math.max(dist, s0.radius) * 1.1 ? Math.min(170, travel * 0.5) : 0;
    const auto = 1.6 + 0.45 * Math.abs(Math.log(dist / s0.radius)) + 0.5 * Math.abs(dth) + Math.min(1.2, travel / 260);
    this.tween = { k: 0, dur: Math.max(dur || 0, Math.min(4.4, auto)), t0: this.controls.target.clone(), t1: target, th0: s0.theta, dth, ph0: s0.phi, dph: s1.phi - s0.phi, r0: s0.radius, r1: dist, bump };
    this.setHover(null);
    this.homed = true;   // 镜头已经被主动移动过：窗口首次得到尺寸时不要再复位到初始机位
  }

  // 取景距离：上方留出顶栏，下方留出故障过程条占掉的高度
  fit(needW, needH) {
    const k = this.fitK || { w: 1, h: 0.54, k: 0.69 }, H = this.container.clientHeight || 900, W = this.container.clientWidth || 1600;
    return Math.max(needW / (k.w * Math.max(0.5, 1 - (this.insetRT || 0) / W)), needH / Math.max(k.k * 0.42, k.h - (k.k * (this.insetT || 0)) / H));
  }

  setView(v) {
    Object.assign(this.view, { floor: null }, v);
    const { level, pod, floor } = this.view;
    // 独立楼层和机柜特写只渲染本站位，避免场地、相邻楼和楼外线路穿过剖面。
    const isolate = !!pod && (floor != null || level === 'sn' || level === 'rack');
    this.croot.g.visible = !isolate;
    this.scene.background = isolate ? this.sectionBackground : this.exteriorSky;
    for (const R of Object.values(this.roots)) {
      const here = pod && this.rootOf(pod) === R;
      R.g.visible = isolate ? !!here : R.inRegion !== false;
      const cut = here ? (level === 'sn' ? 1 : level === 'rack' ? this.vis[this.view.rack]?.f : floor) : null;
      if (R.cut === cut) continue;
      R.cut = cut;
      for (const frame of Object.values(R.frame ?? {})) frame.visible = cut == null;
      this.applyExplode(R, R.e);
    }
    if (this.view.level !== 'rack') { this.view.node = null; this.view.npu = null; }
    if (this.view.level !== 'campus' || !v.zone) this.view.zone = 'g1';   // 园区全景以外，看的都是逐柜仿真的 1 号组团
    this.labelAcc = 1; this.labelRenderer.domElement.dataset.lv = this.view.level; this.setHover(null); this.onView(this.view);
  }

  rootOf(p) { return this.roots[rootIdOf(p)]; }

  // 剖开哪几个体块（ids = 体块编号，可以是一个或一组；空 = 都合上，看外观）。
  // 进到后面的体块里看时，挡在它前面的那个体块整个隐去（pod 布局：看中排时隐去南排；wuhu 布局：看北边象限时隐去它南边的那个）。
  // 同时剖开几个体块（wuhu 的整栋楼视图）时，南边两个象限不立背板，否则挡住北边两个
  setActive(ids) {
    ids = ids ? [].concat(ids) : [];
    if (this.coreG) this.coreG.visible = !ids.length;
    for (const B of BUILDINGS) {
      const R = this.roots[B.id], on = ids.includes(B.id);
      R.eT = on ? 1 : 0; R.plT = this.top && on ? 1 : 0;
      R.g.visible = R.inRegion = on || !(B.hideFor || []).some((x) => ids.includes(x));
      R.backOn = !(ids.length > 1 && B.front);
      R.back.visible = R.cut == null && R.e > 0.05 && R.pl < 0.98 && R.backOn;
    }
  }

  // 楼内局部坐标 → 世界坐标（不含楼层偏移）
  local(root, x, y, z, out = new THREE.Vector3()) { return out.set(root.x + x * root.cos + z * root.sin, y, root.z - x * root.sin + z * root.cos); }

  // 俯视 / 透视切换。俯视时当前机房楼的四个楼层平铺展开（1F 冷源 / 2F IT / 3F 供电 / 屋面），一眼看到整体布局和跨楼层的管线
  setTop(on) {
    if (this.top === on) return;
    this.top = on; this.onTop(on);
    const { level, bld, pod, sn } = this.view;
    if (level === 'campus') { if (this.view.zone === 'park') this.park(); else this.overview(); } else if (level === 'building') this.building(bld); else if (level === 'pod') this.view.floor == null ? this.focusPod(pod) : this.focusFloor(pod, this.view.floor);
    else if (sn) this.focusSn(sn); else this.focusPod(pod);
  }

  // 整个园区（12 栋机房楼 + 8 栋柴发楼 + 220kV 变电站）
  park() {
    this.closeCabinet(); this.setActive(null);
    const c = new THREE.Vector3(PARK.cx, 0, PARK.cz);
    this.go(c, this.fit(PARK.w, this.top ? PARK.d : PARK.d * 0.62), this.top ? DIR_TOP : DIR_CAMPUS);
    this.setView({ level: 'campus', zone: 'park', bld: null, pod: null, sn: null, rack: null });
  }

  // 1 号组团全景（逐柜仿真的 1 号楼和 2 号楼南排、降压站和南边的柴发楼）
  overview() {
    this.closeCabinet(); this.setActive(null);
    if (this.top) this.go(new THREE.Vector3(40, 0, 35), Math.min(1000, this.fit(436, 300)), DIR_TOP);
    else this.go(new THREE.Vector3(40, 2, 40), Math.min(980, this.fit(450, 280)), DIR_CAMPUS);
    this.setView({ level: 'campus', bld: null, pod: null, sn: null, rack: null });
  }

  // 一排的全景（4 个 POD）：透视时是剖面，俯视时是四层平面
  building(b) {
    b = b || this.view.bld || '1';
    const B = WINGS.find((x) => x.id === b), R = this.roots[B.roots[0]];
    this.closeCabinet(); this.setActive(B.roots);
    if (WUHU) {
      // 整栋 1 号楼：四个象限一起剖开，镜头抬高，北边两个象限从南边两个的上方露出来。俯视时南北象限的楼层各往外排开
      if (this.top) this.go(new THREE.Vector3(DC_X[0], PLAN_Y, 0), Math.min(1100, this.fit(2 * (52 + 3.5 * PLAN_PITCH) + 16, 150)), DIR_TOP_SIDE);
      else this.go(new THREE.Vector3(DC_X[0], 20, -6), Math.min(1000, this.fit(158, 150)), DIR_BLD);
    } else if (this.top) this.go(this.local(R, 0, PLAN_Y, PLAN_MID), Math.min(900, this.fit(B_HALF * 2 + 30, 4 * PLAN_PITCH + 10)), this.dirOf(R, DIR_TOP));
    else this.go(this.world(R, 0, 22, 0, 0, 0), Math.min(880, this.fit(B_HALF * 2 + 32, 84)), this.dirOf(R, DIR_IN));
    this.setView({ level: 'building', bld: b, pod: null, sn: null, rack: null });
  }

  // 进入某个 POD；shift=true 时视野向楼中部偏半个开间，便于同时看到相邻 POD 的热备超节点
  focusFloor(p, floor) {
    const R = this.rootOf(p);
    this.closeCabinet(); this.setActive(R.id);
    const dir = this.top ? DIR_TOP : _floorDir;
    this.go(this.wT(R, podLX(p), 1.8, 0, floor), this.fit(PITCH + 7, (2 * HALF_D + 5) * (this.top ? 1 : 0.79)), this.dirOf(R, dir));
    this.setView({ level:'pod', bld:bldOf(p), pod:p, sn:null, rack:null, floor });
  }

  focusPod(p, shift = false) {
    const b = bldOf(p), R = this.rootOf(p), px = podLX(p);
    this.closeCabinet(); this.setActive(R.id);
    // 俯视：镜头转 90°，四个楼层从左到右排开（1F 冷源 → 2F IT → 3F 供电 → 屋面），正好铺满横向画面
    if (this.top) this.go(this.local(R, px, PLAN_Y, R.ps * PLAN_MID), this.fit(4 * PLAN_PITCH + 8, PITCH + 4), this.dirOf(R, R.ps > 0 ? DIR_TOP_SIDE : DIR_TOP_SIDE2));
    else this.go(this.world(R, px + (shift && !WUHU ? -Math.sign(px) * PITCH * 0.5 : 0), 24, 1, 0, 0), this.fit(shift && !WUHU ? 76 : PITCH + 28, WUHU ? 76 : 66), this.dirOf(R, WUHU ? DIR_QUAD : DIR_IN));
    this.setView({ level: 'pod', bld: b, pod: p, sn: null, rack: null });
  }

  // 进入某个超节点（20 个机柜 + CDU）
  focusSn(id) {
    const sn = this.sim.sns[id], b = bldOf(sn.pod), R = this.rootOf(sn.pod), [cx, cz] = snLocal(sn.pod, sn.k), side = snSide(sn.pod, sn.k);
    this.closeCabinet(); this.setActive(R.id);
    if (this.top) this.go(this.wT(R, cx + side * 1.6, 1.2, cz, 1), this.fit(15.5, 9.4), this.dirOf(R, DIR_TOP), 2.2);
    else this.go(this.wT(R, cx + side * 1.2, 1.2, cz, 1), this.fit(17.5, 11.5), this.dirOf(R, DIR_SN), 2.2);
    this.setView({ level: 'sn', bld: b, pod: sn.pod, sn: id, rack: null });
  }

  // 进入设备内部（计算柜 / 互联柜 / CDU / UPS / 存储柜）：外壳隐去，镜头慢慢推到设备跟前。设备内部只有透视视角，俯视模式自动退出
  enter(id) {
    if (!this.openInside(id)) return;
    const v = this.vis[id], R = v.root, k = v.kind;
    if (this.top) { this.top = false; this.onTop(false); }
    this.setActive(R.id); this.selected = id; this.onSelect(id);
    let target, dist, dir;
    if (k === 'cdu') {
      // 当前一代：镜头对准整组（公共部分 + 4 台 TMU）的中间，拉远一点把 4 台都收进来
      const us = this.cab.g === this.tmuG ? this.cab.hide : [v], cx = us.reduce((t, o) => t + o.x, 0) / us.length, cz = us.reduce((t, o) => t + o.z, 0) / us.length;
      target = this.wT(R, cx, 1.15, cz, v.f); dist = us.length > 1 ? 9.2 : 7.2; dir = new THREE.Vector3(0.5 * v.side * (v.f === 0 ? -1 : 1), 0.36, 0.8);
    }   // 图纸布局的 TMU 在 1F，外侧紧挨着柱子，从里侧看
    else if (k === 'sto') { target = this.wT(R, v.x, 1.32, v.z, 1); dist = 5.6; dir = new THREE.Vector3(0.42, 0.3, 0.86); }
    else if (k === 'ups') { target = this.wT(R, v.x, 1.4, v.z, 2); dist = Math.max(11 * v.sc[0], this.fit(12.5 * v.sc[0], 5)); dir = new THREE.Vector3(0.28 * Math.sign(v.x - podLX(v.pod)), 0.42, 0.92); }   // 一个超节点的 A、B 两排 UPS 前后挨着，镜头抬高一点，不被前排挡住
    else { target = this.wT(R, v.x, 1.32, v.z, 1); dist = 6.3; dir = new THREE.Vector3(0.44 * v.face, 0.3, 0.85 * v.face); }
    this.cab.exit = dist * 2.6;
    this.go(target, dist, this.dirOf(R, dir.normalize()), 2.8);
    this.setView({ level: 'rack', bld: bldOf(v.pod), pod: v.pod, sn: k === 'ups' || v.f !== 1 ? null : v.sn || v.comp.sn || null, rack: id, node: null });   // UPS 在 3F 电力室，返回时回到 POD，不回 2F 的超节点
  }

  // 返回上一级（节点被抽出时先推回）
  up() {
    const { level, bld, pod, sn } = this.view;
    if (level === 'rack') { if (this.npuOpen != null) this.openNpu(null); else if (this.nodeOut != null) this.pullNode(null); else if (sn) this.focusSn(sn); else this.focusPod(pod); }
    else if (level === 'sn') this.focusPod(pod); else if (level === 'pod') this.view.floor == null ? this.building(bld) : this.focusPod(pod); else if (level === 'building') this.overview(); else if (this.view.zone !== 'park') this.park();
  }

  // 把几个超节点一起放进画面（业务倒换时：源和目标）；已经都在画面里就不动。俯视模式下不自动移动镜头
  frameSns(ids) {
    const sns = ids.map((id) => this.sim.sns[id]), b = bldOf(sns[0].pod), R = this.rootOf(sns[0].pod);
    // 图纸布局下源和目标不在同一个象限：看整栋楼
    if (sns.some((s) => this.rootOf(s.pod) !== R)) { if (!(this.view.level === 'building' && this.view.bld === b)) this.building(b); return; }
    // 俯视：同一个 POD 就看这个 POD 的平面，跨 POD 看整栋楼的平面
    if (this.top) {
      const same = sns.every((s) => s.pod === sns[0].pod);
      if (same ? !(this.view.level === 'pod' && this.view.pod === sns[0].pod) : !(this.view.level === 'building' && this.view.bld === b)) { if (same) this.focusPod(sns[0].pod); else this.building(b); }
      return;
    }
    // 透视：镜头压到 IT 机房这一层，只框住这几个超节点，源和目标各占画面一侧
    const here = sns, xs = here.map((s) => snLocal(s.pod, s.k)[0]), zs = here.map((s) => snLocal(s.pod, s.k)[1]);
    const lo = Math.min(...xs), hi = Math.max(...xs), mid = (lo + hi) / 2, zmid = (Math.min(...zs) + Math.max(...zs)) / 2, dist = this.fit(hi - lo + 36, 22);
    this.closeCabinet(); this.setActive(R.id);
    this.go(this.wT(R, mid, 1.6, zmid, 1), dist, this.dirOf(R, DIR_SN), 2.4);
    const pods = [...new Set(sns.map((s) => s.pod))];
    this.setView({ level: pods.length > 3 ? 'building' : 'pod', bld: b, pod: pods.length > 3 ? null : sns[0].pod, sn: null, rack: null });
  }

  // 定位到某个部件 / 业务所在位置
  focus(id, deep = false) {
    id = String(id);
    if (id.includes('/')) {
      const u = parseUnit(id), rack = this.sim.comps[u.rack];
      if (!deep) { this.focusSn(rack.sn); return; }
      this.enter(u.rack);
      if (u.n != null) { if (this.nodeOut !== u.n) this.pullNode(u.n); if (u.u != null) this.openNpu(u.u, true); }
      return;
    }
    const job = this.sim.jobs.find((j) => j.id === id);
    if (job) { this.focusSn(job.sn); return; }
    const v = this.vis[id];
    if (!v) {   // 仿真里有、3D 里没有单独模型的部件（下一代的 CBU、固态断路器、喷淋、蓄冷罐、一次泵组、二次侧环路）：镜头去它所属的超节点或分区
      const c = this.sim.comps[id]; if (!c) return;
      if (c.sn && this.sim.sns[c.sn]) this.focusSn(c.sn); else if (c.pod) this.focusPod(c.pod);
      return;
    }
    if (!v.pod) {
      this.closeCabinet();
      this.go(this.world(v.root, v.x, v.h / 2, v.z, 0), 150, this.top ? DIR_TOP : this.view.level === 'campus' ? null : DIR_CAMPUS);
      if (this.view.level !== 'campus') { this.setActive(null); this.setView({ level: 'campus', bld: null, pod: null, sn: null, rack: null }); }
      return;
    }
    // 变压器、UPS、电池柜现在也挂在超节点下面（comp.sn），但设备在 3F / 屋面（下一代的侧柜在 2F 超节点旁），镜头去设备所在的位置
    // TMU 在图纸布局下在 1F 的平台上，同样去设备所在的位置
    const sn = v.sn || v.comp.sn;
    if (sn && v.f === 1) { this.focusSn(sn); return; }
    if (this.top) { this.focusPod(v.pod); return; }   // 俯视：POD 四层平面里能同时看到这台设备和它的上下游
    const R = v.root;
    this.closeCabinet(); this.setActive(R.id);
    this.go(this.wT(R, v.x, v.h / 2, v.z, v.f), 52, this.dirOf(R, DIR_IN));
    this.setView({ level: 'pod', bld: bldOf(v.pod), pod: v.pod, sn: null, rack: null });
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h); this.labelRenderer.setSize(w, h);
    if (this.composer) { const pr = this.renderer.getPixelRatio(); this.composer.setPixelRatio(pr); this.composer.setSize(w, h); }
    for (const mt of this.arcMat) mt.resolution.set(w, h);
    if (this.linkMat) this.linkMat.resolution.set(w, h);
    this.camera.aspect = w / h; this.applyInset();
    // 取景时四周留一点余量（上方有顶栏）
    const k = 2 * Math.tan((this.camera.fov * Math.PI) / 360);
    this.fitK = { w: k * (w / h) * 0.9, h: k * 0.78, k };
    if (!this.homed) {
      this.homed = true;
      this.controls.target.set(PARK.cx, 0, PARK.cz);
      this.camera.position.copy(DIR_CAMPUS).multiplyScalar(this.fit(PARK.w, PARK.d * 0.62)).add(this.controls.target);
    }
  }

  // 画面底部被面板（故障过程条）占掉的高度：把画面中心上移一半，主体不被面板挡住
  // right：右侧被故障过程面板占掉的宽度，画面中心相应左移
  setInset(px, right = 0) { this.insetT = px; this.insetRT = right; }
  applyInset() {
    const w = this.container.clientWidth, h = this.container.clientHeight, y = Math.round(this.inset || 0), x = Math.round(this.insetR || 0);
    if (Math.abs(y) > 1 || Math.abs(x) > 1) this.camera.setViewOffset(w, h, x / 2, y / 2, w, h); else { this.camera.clearViewOffset(); this.camera.updateProjectionMatrix(); }
  }

  // ---------- 每帧更新 ----------
  update(dt) {
    // 被实底的页面盖住时（asleep）整帧跳过：不更新、不渲染，回来时从原地接着走
    if (this.asleep || document.hidden) { this.ftLast = performance.now(); return; }
    // 软件渲染器可能需很多帧时间才能画完一帧。非阻塞地检查上一帧，
    // 不让连续提交的绘制命令堵住 UI 线程。仿真时钟仍由工作区独立推进。
    if (this.pendingFrame) {
      const gl = this.renderer.getContext();
      if (gl.clientWaitSync(this.pendingFrame, 0, 0) === gl.TIMEOUT_EXPIRED) return;
      gl.deleteSync(this.pendingFrame);
      this.pendingFrame = null;
    }
    // 帧时间的滑动平均（页面在后台时不算）
    const nowMs = performance.now(), wall = nowMs - this.ftLast; this.ftLast = nowMs;
    if (!document.hidden && wall < 500) {
      this.ftAvg += (wall - this.ftAvg) * 0.05;
      if (this.quality === 'auto' && this.aoOn) { this.ftSlow = this.ftAvg > 45 ? this.ftSlow + 1 : 0; if (this.ftSlow > 120) {
          this.ftSlow = 0; this.ftAvg = 0;
          // 分两步降：先只降分辨率倍率、保留环境光遮蔽；还慢再关环境光遮蔽
          if (this.renderer.getPixelRatio() > 1.25) { this.renderer.setPixelRatio(1.25); this.resize(); }
          else { this.aoOn = false; if (this.onQuality) this.onQuality('auto', false); }
        } }
    }
    this.time += dt;
    const T = this.time;

    for (const b of BUILDINGS) {
      const R = this.roots[b.id];
      if (R.e !== R.eT || R.pl !== R.plT) {
        const to = (v, t, s) => (Math.abs(t - v) <= s ? t : v + Math.sign(t - v) * s);
        this.applyExplode(R, this.instant ? R.eT : to(R.e, R.eT, dt / 1.1), this.instant ? R.plT : to(R.pl, R.plT, dt / 1.4));
      }
    }
    this.updateGauges(T);
    if (Math.abs((this.insetT || 0) - (this.inset || 0)) > 0.5 || Math.abs((this.insetRT || 0) - (this.insetR || 0)) > 0.5) {
      const d = (this.insetT || 0) - (this.inset || 0), dr = (this.insetRT || 0) - (this.insetR || 0);
      this.inset = (this.inset || 0) + (Math.abs(d) < 2 ? d : d * Math.min(1, dt * 4));
      this.insetR = (this.insetR || 0) + (Math.abs(dr) < 2 ? dr : dr * Math.min(1, dt * 4)); this.applyInset();
    }

    // 设备内部视图的开合与状态
    this.updateInside(dt);

    this.updateInst(T, dt);
    this.updateFlows(dt);
    this.updateTokens(dt, T);
    this.updateLinks();

    // 文本标签（4Hz，状态变化时立即刷新）
    this.labelAcc += dt;
    if (this.labelAcc > 0.25) { this.labelAcc = 0; this.updateLabels(); }

    // 选中框
    const sel = this.selected && this.vis[this.selected], tk = this.selected && this.tokens[this.selected];
    if (sel && this.isVisible(sel.batch.body) && sel.sy > 0.5) {
      this.selBox.box.setFromCenterAndSize(this.world(sel.root, sel.x, sel.y + sel.h / 2, sel.z, sel.f, sel.root.e, _v), _s.set(sel.w + 0.1, sel.h + 0.1, sel.d + 0.1));
      this.selBox.visible = true;
    } else if (tk && tk.g.visible && this.biz.visible) { this.selBox.box.setFromCenterAndSize(tk.g.position, _s.set(9, 3.5, 5)); this.selBox.visible = true; }
    else this.selBox.visible = false;

    // 镜头
    if (this.tween) {
      const tw = this.tween; tw.k = this.instant ? 1 : Math.min(1, tw.k + dt / tw.dur);
      const k = smooth(tw.k);
      this.controls.target.lerpVectors(tw.t0, tw.t1, k);
      const sp = (this._sp ||= new THREE.Spherical());
      sp.set(tw.r0 * Math.pow(tw.r1 / tw.r0, k) + tw.bump * Math.sin(Math.PI * k), tw.ph0 + tw.dph * k, tw.th0 + tw.dth * k);
      this.camera.position.setFromSpherical(sp).add(this.controls.target);
      if (tw.k >= 1) this.tween = null;
    }
    this.controls.update();
    const dist = (this.dist = this.camera.position.distanceTo(this.controls.target));
    const near = dist > 500 ? 12 : Math.max(0.02, Math.min(3, dist * 0.04));   // 远看园区时推远保证深度精度；贴近看卡时拉近，不裁掉零件
    if (Math.abs(near - this.camera.near) > 0.02) { this.camera.near = near; this.camera.updateProjectionMatrix(); }

    if (!this.tween) this.trackView(dist);
    // 细小零件按镜头远近整批显隐（留一点回差，免得在临界距离上来回闪）
    const far = (this.software && this.quality !== 'high') ||
      (this.fineFar ? dist > FINE_DIST * 0.92 : dist > FINE_DIST);
    if (far !== this.fineFar) { this.fineFar = far; for (const o of this.fineObjs) if (!o.userData.off) o.visible = !far; }

    if (this.aoOn && this.composer) this.composer.render(); else this.renderer.render(this.scene, this.camera);
    // 粗线叠在最上面
    const ac = this.renderer.autoClear; this.renderer.autoClear = false; this.renderer.clearDepth(); this.renderer.render(this.overlay, this.camera); this.renderer.autoClear = ac;
    if (this.software) {
      const gl = this.renderer.getContext();
      this.pendingFrame = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    }
    this.labelRenderer.render(this.scene, this.camera);
  }

  // 手动缩放 / 平移后同步层级：拉远自动返回上一级，POD 级平移时跟随最近的 POD
  trackView(dist) {
    const vw = this.view, lv = vw.level;
    // 近裁剪面跟着镜头距离走：远看整个园区时推远，深度精度够用，贴地的道路和场坪不闪
    if (!this.workLight) { this.workLight = new THREE.PointLight(0xfff3e2, 0, 60, 1.6); this.scene.add(this.workLight); }
    this.workLight.intensity = dist < 90 ? 90 * Math.min(1, (90 - dist) / 40) * Math.min(1, dist / 6 + 0.25) : 0;   // 进楼以后的室内补光，贴近看卡时调暗
    this.workLight.position.copy(this.controls.target).add(_v.set(0, Math.min(4.5, dist * 0.6 + 0.3), 0));
    this.scene.fog.density = Math.min(0.00028, 0.35 / Math.max(dist, 1));   // 雾的浓度跟着镜头距离走：近看时地平线融进天空，拉远看整个园区时不发白
    // 阴影范围：园区和组团层级罩住全部组团，进楼以后只罩 1 号组团（分辨率高）
    const sz = lv === 'campus' ? 'park' : 'g1';
    if (sz !== this.sunZone || this.sunDirty) {
      this.sunDirty = false;
      this.sunZone = sz; const s = this.sun, c = s.shadow.camera, o = sz === 'park' ? [PARK.cx, PARK.cz] : [0, 0];
      s.target.position.set(o[0], 0, o[1]); const d = this.sunDir, k = sz === 'park' ? 2100 : 352; s.position.set(o[0] + d.x * k, d.y * k, o[1] + d.z * k);
      Object.assign(c, sz === 'park' ? { left: -1500, right: 1500, top: 900, bottom: -900, near: 100, far: 4500 } : { left: -240, right: 240, top: 190, bottom: -190, near: 10, far: 900 });
      s.shadow.normalBias = sz === 'park' ? 0.6 : 0.08; c.updateProjectionMatrix(); s.target.updateMatrixWorld(); this.renderer.shadowMap.needsUpdate = true;
    }
    if (lv === 'campus' && vw.zone !== 'park' && dist > 1300) this.setView({ zone: 'park' });
    else if (lv === 'rack' && dist > ((this.cab && this.cab.exit) || 17)) { this.closeCabinet(); this.setView(vw.sn ? { level: 'sn', rack: null } : { level: 'pod', rack: null }); }
    else if (lv === 'sn' && dist > 75) this.setView({ level: 'pod', sn: null });
    else if (lv === 'pod' && dist > 250) this.setView({ level: 'building', pod: null });
    else if (lv === 'pod') {
      const R = this.rootOf(vw.pod), t = this.controls.target;
      const lx = (t.x - R.x) * R.cos - (t.z - R.z) * R.sin;
      if (Math.abs(lx - podLX(vw.pod)) > PITCH * 0.75) {
        const i = Math.max(0, Math.min(NPB - 1, Math.round(lx / PITCH + (NPB - 1) / 2)));
        if (R.bld.pods[i] !== vw.pod) this.setView({ pod: R.bld.pods[i], floor: vw.floor });
      }
    }
  }

  // 设备状态 → 逐实例颜色；故障设备加红色扩散光环（远景也能一眼找到）
  updateInst(T, dt) {
    let nBox = 0;   // 这一帧用掉了几个状态轮廓框
    const thermal = this.viewMode === 'thermal', sim = this.sim;
    const pulse = Math.round((0.5 + 0.5 * Math.sin(T * 9)) * 6) / 6;
    // 正在接管业务的超节点（倒换目标）：机柜染蓝。任务迁走后腾空的超节点：机柜变灰
    const takeSn = new Set();
    for (const j of sim.jobs) {
      if (j.state === 'scaling' && j.target) takeSn.add(j.target);
      else if (j.state === 'migrating' && j.from && j.from !== j.sn) takeSn.add(j.sn);
    }
    // 目标超节点加载检查点的进度：机柜一个个点亮
    const loadK = new Map();
    for (const j of sim.jobs) if (j.state === 'migrating' && j.from && j.from !== j.sn && j.total > 0) loadK.set(j.sn, 1 - j.timer / j.total);
    const hot = this.story && this.story.from;   // 故障过程正在讲的源超节点：降频着色加重
    for (const b of this.instB.values()) {
      if (b.dirtyM) { b.dirtyM = false; for (const o of [b.body, b.led, ...b.deco]) o.instanceMatrix.needsUpdate = true; }
      if (b.root.bld && b.f < 3 && b.root.e <= 0.01) continue;
      const base = KIND[b.kind].color, isRack = b.kind === 'rack';
      let dirty = false, psuDirty = false;
      for (const v of b.items) {
        const st = v.comp.status, iso = st === 'fault' && v.comp.isolated;
        const tk = v.comp.tk, age = tk != null ? sim.t - tk : 99, taking = st !== 'fault' && ((age >= 0 && age < 10) || v.comp.takeover);
        const snO = isRack || b.kind === 'ic' ? sim.sns[v.comp.sn] : null;
        let lc, bc;
        if (iso) { lc = 0x596370; bc = mix(base, 0x7f868d, 0.8); }                                  // 已隔离的故障设备：变灰，不再闪红
        else if (snO && snO.out != null && !snO.job && (st === 'standby' || st === 'ok' || st === 'warn')) { lc = 0x596370; bc = mix(base, 0xaab1b8, 0.55); }   // 任务已迁走：变灰
        else if (snO && takeSn.has(snO.id) && st !== 'fault' && st !== 'off') {   // 倒换目标：染蓝；加载检查点时按进度逐柜点亮
          const k = loadK.get(snO.id), lit = k == null || !isRack ? null : v.comp.idx < k * 16;
          lc = lit ? STATUS_COLOR.ok : STATUS_COLOR.active; bc = mix(base, 0x2f8cf0, lit == null ? 0.3 : lit ? 0.62 : 0.14);
        } else if (isRack && snO && snO.id === hot && st === 'warn' && !thermal) { lc = STATUS_COLOR.warn; bc = mix(base, 0xf5a020, 0.42); }
        else if (taking && !isRack) { lc = STATUS_COLOR.active; bc = mix(base, 0x2f8cf0, 0.3); }      // 接管负载的设备：高亮
        else if (isRack && thermal && st !== 'fault') {
          const k = Math.round(clamp01((v.comp.temp - 40) / 60) * 40) / 40;
          lc = _c2.setHSL(0.62 * (1 - k), 1, 0.5).getHex(); bc = mix(base, lc, 0.7);
        } else {
          lc = st === 'ok' ? LED_OK : STATUS_COLOR[st];
          bc = st === 'fault' ? mix(base, 0xe5383b, 0.14 + 0.08 * pulse) : st === 'off' ? mix(base, 0x000000, 0.45) : base;
          // 机柜成片降频时（整个 POD 功率封顶）只靠指示灯变色，不给每个柜画框
          if ((st === 'fault' || (!isRack && (st === 'warn' || st === 'active'))) && nBox < this.stBoxes.length && v.sy > 0.5 && this.isVisible(b.body)) {
            const bx = this.stBoxes[nBox++]; bx.box.setFromCenterAndSize(this.world(v.root, v.x, v.y + v.h / 2, v.z, v.f, v.root.e, _v), _s.set(v.w + 0.06, v.h + 0.06, v.d + 0.06));
            bx.material.color.setHex(st === 'fault' ? 0xe5383b : st === 'warn' ? 0xf5a020 : 0x2f8cf0); bx.material.opacity = st === 'fault' ? 0.55 + 0.45 * pulse : 0.9; bx.visible = true;
          }
        }
        if (lc !== v.lc) { v.lc = lc; b.led.setColorAt(v.idx, _c.setHex(lc)); dirty = true; }
        if (bc !== v.bc) { v.bc = bc; b.body.setColorAt(v.idx, _c.setHex(bc)); dirty = true; }
        if (st !== v.last) { v.last = st; if (v.el) v.el.dataset.st = st; this.labelAcc = 1; }
        if (b.psu) {
          // 0 = 失电，1 = 正常分担，2 = 独自带全部负载
          const sO = this.sim.sns[v.comp.sn], us = sO.upss, bw = sO.bws, a = us[0].feedOK && !(bw && bw.A && bw.A.fault), bb = us[1].feedOK && !(bw && bw.B && bw.B.fault), on = v.comp.powered && !v.comp.fault;
          const pk = (on && a ? (bb ? 1 : 2) : 0) * 3 + (on && bb ? (a ? 1 : 2) : 0);
          if (pk !== v.pk) { v.pk = pk; b.psu[0].setColorAt(v.idx, _c.setHex(PSU_COL[0][(pk / 3) | 0])); b.psu[1].setColorAt(v.idx, _c.setHex(PSU_COL[1][pk % 3])); psuDirty = true; }
        }
        if (st === 'fault' && !iso) {
          if (!v.beacon) {
            v.beacon = new THREE.Mesh((this._bg ||= new THREE.TorusGeometry(1, 0.045, 6, 40).rotateX(Math.PI / 2)), new THREE.MeshBasicMaterial({ color: 0xe5383b, transparent: true, depthWrite: false, toneMapped: false }));
            v.beacon.position.set(v.x, v.y + 0.3, v.z); b.body.parent.add(v.beacon);
          }
          const k = (T * 0.8) % 1;
          v.beacon.visible = true; v.beacon.scale.setScalar(Math.min(v.ring, 9) * (1.1 + k * 1.6)); v.beacon.material.opacity = (1 - k) * 0.85;
        } else if (v.beacon) v.beacon.visible = false;
        // 刚接管负载的设备（备机投入、另一路供电接管、主备倒换…）：蓝色光环收拢 10 秒；独自带负载期间一直保持高亮和标注
        if (taking !== !!v.taking && !(age >= 0 && age < 10)) { v.taking = taking; this.labelAcc = 1; }
        if (age >= 0 && age < 10 && st !== 'fault') {
          if (!v.halo) {
            v.halo = new THREE.Mesh((this._bg ||= new THREE.TorusGeometry(1, 0.045, 6, 40).rotateX(Math.PI / 2)), new THREE.MeshBasicMaterial({ color: 0x2f8cf0, transparent: true, depthWrite: false, toneMapped: false }));
            v.halo.position.set(v.x, v.y + 0.32, v.z); b.body.parent.add(v.halo);
          }
          const k = (T * 0.9) % 1;
          v.halo.visible = true; v.halo.scale.setScalar(Math.min(v.ring, 9) * (2.4 - k * 1.3)); v.halo.material.opacity = (0.25 + 0.75 * k) * Math.min(1, (10 - age) / 2);
          if (!v.taking) { v.taking = true; this.labelAcc = 1; }
        } else if (v.halo && v.halo.visible) { v.halo.visible = false; v.taking = taking; this.labelAcc = 1; }
      }
      if (dirty) { b.led.instanceColor.needsUpdate = true; b.body.instanceColor.needsUpdate = true; }
      if (psuDirty) for (const o of b.psu) o.instanceColor.needsUpdate = true;
    }
    for (let i = nBox; i < this.stBoxes.length; i++) this.stBoxes[i].visible = false;
    // 故障过程当前这一步的对象：设备上套一个呼吸的圆环；倒换时给源 / 目标超节点画框
    const sid = this.story && this.story.id != null ? String(this.story.id).split('/')[0] : null, sv = sid && this.vis[sid], ring = this.storyRing;
    if (sv && this.isVisible(sv.batch.body) && sv.sy > 0.5 && !(sv.comp.status === 'fault' && !sv.comp.isolated)) {
      const par = sv.batch.body.parent; if (ring.parent !== par) par.add(ring);
      ring.position.set(sv.x, sv.y + 0.36, sv.z);
      ring.scale.setScalar(Math.min(sv.ring, 9) * (1.02 + 0.06 * Math.sin(T * 4)));
      ring.material.color.setHex(sv.comp.isolated ? 0x6b747d : 0x2f8cf0); ring.material.opacity = 0.75 + 0.25 * Math.sin(T * 4);
      ring.visible = true;
    } else ring.visible = false;
    [this.story && this.story.from, this.story && this.story.to].forEach((id, i) => {
      const box = this.storyBox[i], fill = this.storyFill[i], tag = this.storyTags[i], sn = id && sim.sns[id], R = sn && this.rootOf(sn.pod);
      if (!sn || R.e < 0.5) { box.visible = fill.visible = false; tag.o.visible = false; return; }
      const [cx, cz] = snLocal(sn.pod, sn.k);
      box.box.setFromCenterAndSize(this.world(R, cx, 1.5, cz, 1, R.e, _a), _s.set(7.1, CAB_H + 0.7, 4.5)); box.visible = true;
      fill.position.copy(_a); fill.rotation.y = R.rot || 0; fill.visible = true;
      fill.material.opacity = i === 1 && takeSn.has(sn.id) ? 0.1 + 0.06 * Math.sin(T * 5) : 0.09;
      tag.o.position.set(_a.x, _a.y + 3.0, _a.z);
    });
    // 冷却塔风机
    for (const b of this.fanB) {
      for (const v of b.items) {
        const md = v.comp.mode, sp = md === 'running' ? 7 : md === 'starting' ? 2 : 0;
        if (!sp && b.fanInit) continue;
        b.fanA[v.idx] += dt * sp;
        _m.makeRotationY(b.fanA[v.idx]).setPosition(v.x, v.y + 4.26, v.z); b.fan.setMatrixAt(v.idx, _m);
      }
      b.fanInit = true; b.fan.instanceMatrix.needsUpdate = true;
    }
    // 立面状态牌
    for (const B of BUILDINGS) {
      const R = this.roots[B.id]; if (R.e > 0.5) continue;
      B.pods.forEach((p, i) => { const h = this.sim.pods[p].health; R.sign.setColorAt(i, _c.setHex(h === 'fault' ? mix(0xe5383b, 0x7a1515, 1 - pulse) : h === 'ok' ? 0xf3f5f6 : STATUS_COLOR[h])); });
      R.sign.instanceColor.needsUpdate = true;
    }
  }

  // UPS 负载条（顶面 + 正面各一条）：长度 = 负载率（满刻度 150%，白色刻度线 = 100% 额定容量），绿 → 琥珀 → 红
  buildGauges() {
    for (const B of BUILDINGS) {
      const R = this.roots[B.id];
      const mesh = (R.gaugeMesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }), R.gauges.length * 2));
      mesh.frustumCulled = false; this.node(R, 2, 'power').add(mesh);
      R.gauges.forEach((g, i) => { mesh.setColorAt(i * 2, _c.setHex(0x35c46a)); mesh.setColorAt(i * 2 + 1, _c); });
    }
  }

  updateGauges(T) {
    for (const B of BUILDINGS) {
      const R = this.roots[B.id], mesh = R.gaugeMesh;
      if (R.e <= 0.01) continue;
      let dirty = false;
      R.gauges.forEach((g, i) => {
        const k = g.u.feedOK ? g.u.load / UPS_CAP : 0, over = k > 1.0;
        const sunk = g.v.sy < 0.5 && !(this.cab && this.cab.v === g.v);   // 看后排 UPS 内部时前排 UPS 下沉让出视线：它的负载条跟着收起
        const key = sunk ? -2 : over ? -1 : Math.round(k * 300) + (g.u.feedOK ? 0 : 1000);
        if (key === g.key && !over) return;
        g.key = key; dirty = true;
        const gs = g.v.sc[0], len = sunk ? 0 : 8.6 * gs * Math.max(0.003, Math.min(1, k / 1.5)), x0 = g.x - 4.3 * gs + len / 2;
        _m.compose(_p.set(x0, 2.82, g.z), _qI, _s.set(len, 0.03, 0.44)); mesh.setMatrixAt(i * 2, _m);
        _m.compose(_p.set(x0, 2.37, g.z + 0.94), _qI, _s.set(len, 0.15, 0.02)); mesh.setMatrixAt(i * 2 + 1, _m);
        if (over) _c.setHex(0xe5383b).multiplyScalar(0.7 + 0.3 * Math.sin(T * 10) ** 2); else _c.setHex(k > 0.8 ? 0xf5a020 : 0x35c46a);
        mesh.setColorAt(i * 2, _c); mesh.setColorAt(i * 2 + 1, _c);
      });
      if (dirty) { mesh.instanceMatrix.needsUpdate = true; mesh.instanceColor.needsUpdate = true; }
    }
  }

  updateFlows(dt) {
    const ON = { on: true, speed: 1 };
    for (const g of this.flowG.values()) {
      if (g.root.bld && g.root.e <= 0.01) continue;
      const pos = g.pos, col = g.col;
      let cd = false;
      for (const f of g.flows) {
        const s = f.state ? f.state() : ON, i0 = f.start * 3, c0 = f.start * 4, c1 = (f.start + f.n) * 4;
        if (!s.on) { if (f.on !== false) { f.on = false; col.fill(0, c0, c1); cd = true; } continue; }
        const hex = s.color === undefined ? f.base : s.color.isColor ? s.color.getHex() : s.color;
        // dens：粒子疏密（电流 / 流量大小），按四分之一档显示
        const dq = s.dens == null ? 4 : Math.max(1, Math.min(4, Math.round(s.dens * 4)));
        if (f.on !== true || hex !== f.hex || dq !== f.dq) {
          f.on = true; f.hex = hex; f.dq = dq; _c.setHex(hex);
          for (let i = c0, n = 0; i < c1; i += 4, n++) { col[i] = _c.r; col[i + 1] = _c.g; col[i + 2] = _c.b; col[i + 3] = (n & 3) < dq ? 1 : 0; }
          cd = true;
        }
        f.offset = (f.offset + dt * f.speed * (s.speed ?? 1)) % f.gap;
        let seg = 0;
        for (let i = 0; i < f.n; i++) {
          const d = i * f.gap + f.offset;
          while (seg < f.P.length - 2 && d > f.cum[seg + 1]) seg++;
          const a = f.P[seg], b = f.P[seg + 1], k = (d - f.cum[seg]) / (f.cum[seg + 1] - f.cum[seg] || 1), o = i0 + i * 3;
          pos[o] = a.x + (b.x - a.x) * k; pos[o + 1] = a.y + (b.y - a.y) * k; pos[o + 2] = a.z + (b.z - a.z) * k;
        }
      }
      g.points.geometry.attributes.position.needsUpdate = true;
      if (cd) g.points.geometry.attributes.color.needsUpdate = true;
    }
  }

  // 业务任务框：只在业务异常 / 倒换 / 被选中时出现；倒换时飞到目标超节点（可跨 POD、跨楼）
  updateTokens(dt, T) {
    const sim = this.sim, ease = 1 - Math.exp(-dt * 1.6);
    if (this._rc !== sim.resetCount) { this._rc = sim.resetCount; for (const id in this.tokens) this.tokens[id].init = false; }
    for (const j of sim.jobs) {
      const tk = this.tokens[j.id], sn = sim.sns[j.sn], R = this.rootOf(sn.pod), [cx, cz] = snLocal(sn.pod, sn.k);
      this.world(R, cx, 1.75, cz, 1, R.e, _v);
      const p = tk.g.position;
      if (!tk.init) { p.copy(_v); tk.init = true; }
      const dx = _v.x - p.x, dz = _v.z - p.z, far = Math.hypot(dx, dz);
      p.x += dx * ease; p.z += dz * ease; p.y = _v.y + Math.min(4, far * 0.2);
      const moving = far > 0.5, sel = this.selected === j.id;
      const inHere = this.view.level === 'rack' && j.sn === this.view.sn;   // 已在这个超节点的设备内部：不再罩任务框，避免挡视线
      // 注意要落成布尔值：CSS2DRenderer 只认 visible === false，null 会被当成“显示”，正常运行的业务牌就全冒出来了
      tk.g.visible = !!(R.e > 0.3 && !inHere && (j.status !== 'ok' || moving || sel || (this.story && this.story.id === j.id)));
      tk.card.visible = !!(tk.g.visible && (j.state !== 'running' || moving || sel) && !(this.story && this.story.job === j.id && this.story.from));   // 故障过程在讲这个业务的倒换时，用源 / 目标两块标牌代替
      tk.card.position.y = 3.4 + snRaise(sn.k); tk.card.position.z = Math.sign(cz) * 3.4 * R.pl * R.cos;
      const col = STATUS_COLOR[j.status];
      tk.mat.color.setHex(col); tk.lmat.color.setHex(col);
      tk.mat.opacity = j.status === 'fault' ? 0.25 + 0.2 * Math.sin(T * 9) : j.status === 'active' ? 0.22 + 0.12 * Math.sin(T * 6) : 0.04;   // 降级运行时只留边框，不给机柜罩上一层颜色
    }
    this.updateArcs(T);
  }

  // 倒换连线：源超节点 → 目标超节点。准备阶段（保存 Checkpoint / 拉起副本）画虚线，切换阶段画实线并有光点沿线移动
  updateArcs(T) {
    const sim = this.sim, links = [];
    for (const j of sim.jobs) {
      if (j.state === 'scaling' && j.target) links.push([j.sn, j.target, 0]);
      else if (j.state === 'migrating' && j.from && j.from !== j.sn) links.push([j.from, j.sn, 1]);
    }
    const end = (id, out) => {
      const sn = sim.sns[id], R = this.rootOf(sn.pod), [cx, cz] = snLocal(sn.pod, sn.k);
      this.world(R, cx, 3.3, cz, 1, R.e, out);
      if (R.e < 0.5) out.y = 30;   // 楼体未剖开时，连线画在屋面上方
      return out;
    };
    this.arcs.forEach((arc, i) => {
      const L = links[i];
      if (!L || !this.bizOn) { arc.line.visible = arc.dot.visible = false; arc.key = ''; return; }
      const A = end(L[0], _a), B = end(L[1], _b), h = 3.5 + A.distanceTo(B) * 0.07;
      const at = (k, out) => out.set(A.x + (B.x - A.x) * k, A.y + (B.y - A.y) * k + 4 * h * k * (1 - k), A.z + (B.z - A.z) * k);
      const key = `${L[0]}>${L[1]}|${A.y.toFixed(1)}|${B.y.toFixed(1)}`;
      if (key !== arc.key) {
        arc.key = key;
        const pos = new Float32Array(33 * 3);
        for (let n = 0; n <= 32; n++) { at(n / 32, _v); pos[n * 3] = _v.x; pos[n * 3 + 1] = _v.y; pos[n * 3 + 2] = _v.z; }
        arc.geo.setPositions(pos); arc.line.computeLineDistances();
      }
      arc.line.material = this.arcMat[L[2]]; arc.line.visible = true;
      arc.dot.visible = L[2] === 1;
      if (L[2]) { at((T * 0.45) % 1, arc.dot.position); arc.dot.scale.setScalar(Math.max(0.2, (this.dist || 100) * 0.006)); }
    });
  }


  // 超节点内的出柜光纤：指到或选中一个计算柜，画出它经柜顶走线槽到 4 个互联柜的光纤（每个互联柜 32 条 800G，2 个平面）；
  // 指到或选中一个互联柜，画出它到 16 个计算柜的光纤。颜色区分互联柜（和组网详图里的平面配色一致）。
  updateLinks() {
    const lv = this.view.level, id = (this.hov && this.hov.v && this.hov.v.id) || this.selected;
    const v = id && this.vis[String(id).split('/')[0]];
    const on = v && (v.kind === 'rack' || v.kind === 'ic') && lv === 'sn' && v.sn === this.view.sn && !this.cab;
    if (!on) { if (this.linkLine) { this.linkLine.visible = false; this.linkKey = ''; } return; }
    if (!this.linkLine) {
      const sz = this.renderer.getSize(new THREE.Vector2());
      this.linkMat = new LineMaterial({ vertexColors: true, linewidth: 4, transparent: true, opacity: 0.95, depthTest: false });
      this.linkMat.resolution.set(sz.x, sz.y);
      this.linkLine = new LineSegments2(new LineSegmentsGeometry(), this.linkMat);
      this.linkLine.frustumCulled = false; this.linkLine.renderOrder = 4; this.overlay.add(this.linkLine);
    }
    const R = v.root, key = `${v.id}|${R.e.toFixed(2)}|${R.pl.toFixed(2)}`;
    this.linkLine.visible = true;
    if (key === this.linkKey) return;
    this.linkKey = key;
    const sn = this.sim.sns[v.sn], COL = [0x2b7fd9, 0x1f9e8f, 0xd98613, 0x7a5bd0];
    const pairs = v.kind === 'rack' ? sn.ics.map((ic, i) => [v, this.vis[ic.id], i]) : sn.racks.map((r) => [this.vis[r.id], v, sn.ics.indexOf(v.comp)]);
    const pos = [], col = [];
    const P = (x, y, z) => { this.world(R, x, y, z, v.f, R.e, _v); pos.push(_v.x, _v.y, _v.z); };
    pairs.forEach(([a, b, ci], i) => {
      const za = a.z - a.face * 0.56, zb = b.z - b.face * 0.56, y = CAB_H + 0.35 + (i % 4) * 0.06 + ci * 0.03;
      const pts = [[a.x, CAB_H + 0.02, za], [a.x, y, za], [b.x, y, za], [b.x, y, zb], [b.x, CAB_H + 0.02, zb]];
      for (let k = 0; k < 4; k++) { P(...pts[k]); P(...pts[k + 1]); _c.setHex(COL[ci]); for (let q = 0; q < 2; q++) col.push(_c.r, _c.g, _c.b); }
    });
    this.linkLine.geometry.dispose();
    const geo = new LineSegmentsGeometry(); geo.setPositions(pos); geo.setColors(col);
    this.linkLine.geometry = geo;
  }

  labelOf(v) {
    if (!v.label) {
      const el = document.createElement('div'); el.className = 'lbl'; el.innerHTML = '<b></b><span></span>';
      el.children[0].textContent = v.comp.short || v.comp.name; el.dataset.st = v.comp.status;
      const o = new CSS2DObject(el); o.position.set(v.x, v.y + v.h + v.lift, v.z); v.batch.body.parent.add(o);
      v.label = o; v.el = el; v.metricEl = el.children[1];
    }
    return v.label;
  }

  // 设备的一句话状态（标签和悬停提示共用）
  metricOf(comp) {
    const c = this.sim.comps, st = comp.status;
    switch (comp.type) {
      case 'ups': if (comp.modsOut > 0 && comp.mode === 'online') return `${comp.volt.toFixed(0)}V · 负载 ${Math.round((comp.load / UPS_CAP) * 100)}% · ${comp.modsOut} 台模块退出`;
        return comp.mode === 'fault' ? '故障隔离 0V' : comp.mode === 'dead' ? '输出中断' : `${comp.volt.toFixed(0)}V · 负载 ${Math.round((comp.load / UPS_CAP) * 100)}%${comp.mode === 'battery' ? (this.sim.gen === 'gen2' ? ' · BBU 放电' : ' · 电池放电') : comp.mode === 'bypass' ? ' · 旁路供电' : comp.mode === 'unstable' ? ' · 电压波动' : ''}`;
      case 'bat': { const u = c[comp.ups]; return `SOC ${Math.round(u.soc * 100)}%${u.mode === 'battery' ? ' · 放电' : u.soc < 0.995 ? ' · 回充' : ''}${comp.cabsOut > 0 ? ` · ${comp.cabsOut} 个柜故障` : ''}`; }
      case 'gen': return `${MODE_SHORT[comp.mode] || ''}${comp.setsOut > 0 ? ` · ${comp.setsOut} 台起机失败` : ''}`;
      case 'chiller': case 'tower': return MODE_SHORT[comp.mode];
      // —— 第 3 步新增的部件：字段按规格读，读不到按正常显示 ——
      case 'mvf': return comp.fault ? '进线回路故障' : comp.live === false ? '失电' : '带电';
      case 'mvb': return comp.fault ? '母线段故障' : comp.live === false ? '失电' : '带电';
      case 'mvt': return comp.fault ? '拒动' : comp.closed ? '合闸（一侧进线失电，自投）' : '分闸（平时分列运行）';
      case 'lvt': return comp.fault ? '拒动' : comp.closed ? '合闸（由另一台变压器带两侧）' : '分闸（电气联锁）';
      case 'bw': { const u = c[`ups_${comp.pod}_${String(comp.sn).split('-')[1]}_${comp.side}`]; return comp.fault ? '故障，这一路到机柜的电断了' : u && !u.feedOK ? '失电' : '带电'; }
      case 'genbus': return comp.fault ? '故障：这一组并不上' : '正常';
      case 'cups': { const md = { online: '市电供电', battery: '电池放电', bypass: '旁路', fault: '故障', dead: '输出中断', unstable: '输出不稳' }[comp.mode] || (comp.fault ? '故障' : '正常'); return `${md}${comp.soc != null ? ` · SOC ${Math.round(comp.soc * 100)}%` : ''}`; }
      case 'fw': { const t = this.sim.pods[comp.pod] && this.sim.pods[comp.pod].tair; return `${comp.fault ? '故障停机' : MODE_SHORT[comp.mode] || '运行'}${t != null ? ` · 机房送风 ${t.toFixed(1)}°C` : ''}`; }
      case 'water': { const lv = comp.level ?? comp.soc ?? comp.tank; return `${comp.fault ? '补水中断，靠蓄水池' : '市政补水正常'}${lv != null ? ` · 蓄水 ${Math.round(lv * 100)}%` : ''}`; }
      case 'bess': return comp.fault ? '故障，退出' : `电量 ${Math.round((comp.soc ?? 1) * 100)}%`;
      case 'mv': return { utility: '市电供电', gen: '柴发供电', none: '失电' }[comp.source];
      case 'tx': return comp.fault ? '故障跳闸' : comp.live ? '带电' : '失电';
      case 'utility': return comp.fault ? '失压' : '正常供电';
      case 'cdu': return `二次侧流量 ${Math.round(comp.flow * 100)}%`;
      case 'rack': return st === 'fault' ? '整柜故障' : comp.uf && comp.uf.some((x) => !x.cleared && (x.mode.type === 'hard' || x.detected)) ? `柜内故障：${comp.uf.find((x) => !x.cleared).mode.obj}` : !comp.powered ? '失电' : comp.off ? '过温下电' : `频率 ${Math.round(comp.freq * 100)}% · ${comp.temp.toFixed(0)}°C · ${comp.power.toFixed(0)} kW`;
      case 'ic': return comp.fault ? '离线' : comp.powered ? '在线' : '失电';
      case 'sto': { const p = this.sim.pods[comp.pod]; return comp.fault ? '离线' : { ok: '在线', degraded: '降级运行 · 重构中', down: '不可用' }[p.stoState]; }
      case 'mgmt': { const p = this.sim.pods[comp.pod]; return comp.fault ? '离线' : p.mgmts[p.mgmtAct] === comp ? '主用' : '备用'; }
      case 'pump': { const four = this.sim.sns[comp.sn] && this.sim.sns[comp.sn].pumps.length > 2;   // 当前一代：一个超节点 4 台 TMU，3 用 1 备（假设）
        return comp.fault ? '故障停转' : four ? `${comp.speed > 0.01 ? '运行' : '备用'}${comp.boosted ? ' · 升速接住' : ''}` : `转速 ${Math.round(comp.speed * 200)}%`; }
    }
    return '';
  }

  // POD 异常时的一句话原因
  podText(pod) {
    const sim = this.sim, t = [];
    // 供电按超节点分：pod.feeds 是 4 个超节点里最差的，feedsMax 是最好的。全都失电才说整个 POD 失电，否则写出是几个超节点
    const g2 = sim.gen === 'gen2', nSn = pod.sns.length, dead = pod.sns.filter((s) => s.feeds === 0).length, single = pod.sns.filter((s) => s.feeds === 1).length, capped = pod.sns.filter((s) => s.capFreq < 0.98).length;
    if (dead === nSn) { const q = sim.jobs.filter((j) => j.state === 'down' && sim.sns[j.sn].pod === pod.id).length; return q ? `失电 · ${q} 个批处理排队` : '失电'; }
    if (dead) t.push(`${dead} 个超节点失电`);
    if (pod.cups && (pod.cups.fault || pod.cups.mode === 'battery')) t.push(pod.cups.fault ? '冷源 UPS 故障' : '冷源 UPS 放电');
    if (pod.tair > 27) t.push(`送风 ${pod.tair.toFixed(1)}°C`);
    if (single) t.push(single === nSn ? '单路供电' : `${single} 个超节点单路供电`);
    if (pod.upss.some((u) => u.mode === 'battery')) t.push(g2 ? 'BBU 放电' : '电池放电');
    if (capped) t.push(capped === nSn ? `功率封顶 ${pctS(pod.capFreq)}` : `${capped} 个超节点功率封顶 ${pctS(pod.capFreq)}`);
    if (pod.coolRed !== 'N+1') t.push(`冷却 ${pod.coolRed}`);
    if (pod.tfws > 25.8) t.push(`供水 ${pod.tfws.toFixed(1)}°C`);
    if (pod.sns.some((s) => s.temp > 85)) t.push('NPU 过温');
    return t.join(' · ') || '设备告警';
  }

  // 超节点标签：承载的业务 + 异常原因
  snText(sn, j) {
    const pod = this.sim.pods[sn.pod], n = sn.racks.length;
    let why = '', st = j ? 'ok' : 'standby';
    if (sn.feeds === 0) { why = '失电'; st = j ? 'fault' : 'off'; }
    else if (sn.racks.every((r) => r.off || r.fault)) { why = '过温保护下电'; st = j ? 'fault' : 'off'; }
    else if (sn.icUp === 0) { why = '互联中断'; st = 'fault'; }
    else if (sn.temp > 85) { why = `过温 ${sn.temp.toFixed(0)}°C · 降频 ${pctS(sn.freq)}`; st = 'warn'; }
    else if (sn.freq < 0.97) { why = `降频 ${pctS(sn.freq)}`; st = 'warn'; }
    else if (sn.healthy < n) { why = `${sn.healthy}/${n} 柜可用`; st = 'warn'; }
    else if (sn.icUp < sn.ics.length) { why = `互联 ${sn.icUp}/${sn.ics.length}`; st = 'warn'; }
    else if (sn.cdu.flow < 0.9) { why = `冷却流量 ${pctS(sn.cdu.flow)}`; st = 'warn'; }
    if (!j && !why && sn.out != null) return { text: '已迁出 · 空闲', st: 'off' };   // 任务倒换走以后腾空的超节点
    if (!why && sn.iso.size) why = `${128 - sn.iso.size}/128 节点`;
    if (!why && j && j.dirty && j.dirty.uf.detected) why = '进度被污染';
    // 没有进入这个超节点时只标编号和异常原因（业务名靠悬停看）；4 个超节点共同的原因（都功率封顶、都失电）由 POD 的一条标注统一说明。
    // 供电按超节点分以后，只有一两个超节点失电 / 封顶是常态，这时由超节点自己的标签写原因
    if (!(this.view.level === 'sn' && this.view.sn === sn.id)) {
      const podWide = pod.feedsMax === 0 || (pod.sns.every((s) => s.capFreq < 0.98) && sn.temp <= 85 && why.startsWith('降频'));
      return { text: podWide ? '' : why || (j ? '' : '热备'), st: st === 'ok' && sn.iso.size ? 'warn' : st };
    }
    const base = j ? j.name : why ? '空闲' : '热备';
    const live = j && this.view.level === 'sn' && this.view.sn === sn.id ? (j.kind === 'train' ? ` · step ${Math.floor(j.step).toLocaleString('en-US')}` : ` · P99 ${Math.round(j.latency)}ms`) : '';
    return { text: (why ? `${base} · ${why}` : base) + live, st: st === 'ok' && sn.iso.size ? 'warn' : st };
  }

  // 标注原则：平时只标"下一步能点进去的东西"（楼 / POD / 超节点）；设备只在故障、异常或被选中时才标，其余靠悬停
  updateLabels() {
    const sim = this.sim, vw = this.view, lv = vw.level, inPod = lv === 'pod' || lv === 'sn';
    const inside = this.cab && this.cab.g.visible ? this.cab : null;
    for (const v of this.visList) {
      const comp = v.comp, st = comp.status;
      let show = st === 'fault' || v.id === this.selected || v.taking;
      if (!show && st !== 'ok' && st !== 'standby') {
        if (!v.pod) show = lv === 'campus';
        else if (v.kind === 'rack') show = !!(comp.uf && comp.uf.some((x) => !x.cleared && (x.mode.type === 'hard' || x.detected)));   // 柜内有故障的机柜要标出来；整体降级 / 失电由超节点标签汇总
        else show = false;   // 其余降级 / 动作中的设备不再单独标字：靠颜色、光环和悬停提示
      }
      if (show && inside && (inside.v === v || inside.hide.includes(v))) show = false;      // 已经在它内部了
      // 图纸布局看整栋楼时四个象限一起剖开，设备太多：只标故障和选中的，“接管”的不逐台标（象限的标签上有汇总）
      if (show && WUHU && lv === 'building' && st !== 'fault' && v.id !== this.selected) show = false;
      if (!show) { if (v.label) v.label.visible = false; continue; }
      this.labelOf(v).visible = true;
      // 标注尽量短：故障只写"故障"，接管只写接管后的关键数；完整读数在选中或悬停时才给
      v.metricEl.textContent = v.id === this.selected || !v.pod ? this.metricOf(comp)
        : st === 'fault' ? (v.kind === 'rack' || (comp.type === 'ups' && (comp.mode === 'bypass' || comp.mode === 'dead')) ? this.metricOf(comp) : comp.isolated ? '已隔离' : '故障')
          : v.taking ? (comp.type !== 'ups' ? '接管' : comp.mode === 'battery' ? (sim.gen === 'gen2' ? 'BBU 放电' : '电池放电') : `接管 · 负载 ${Math.round((comp.load / UPS_CAP) * 100)}%`) : this.metricOf(comp);
      if (v.taking && st !== 'fault') v.el.dataset.st = 'active'; else v.el.dataset.st = st === 'fault' && comp.isolated ? 'off' : st;
    }

    for (const g of this.groupTags) g.o.visible = lv === 'campus';
    // 园区全景里标签多（12 栋楼 + 8 栋柴发楼 + 变电站）：按屏幕位置排一遍，楼的标签优先，和已经放下的标签重叠的柴发楼 / 变电站标签先不显示（拉近就出来）
    if (lv === 'campus') {
      const W = this.container.clientWidth, H = this.container.clientHeight, placed = [];
      const pri = (g) => (g._pri ??= /号楼/.test(g.el.textContent) ? 0 : /变电站/.test(g.el.textContent) ? 1 : 2);
      for (const g of [this.group1Tag, ...this.groupTags].filter((g) => g.o.visible || g === this.group1Tag).sort((x, y) => pri(x) - pri(y))) {
        if (g === this.group1Tag && !(vw.zone === 'park')) continue;
        g.o.getWorldPosition(_v).project(this.camera);
        const w = (g._w ||= g.el.textContent.length * 9.5 + 30), x = (_v.x * 0.5 + 0.5) * W, y = (-_v.y * 0.5 + 0.5) * H, r = [x - w / 2, y - 13, x + w / 2, y + 13];
        if (_v.z > 1) continue;
        const hit = placed.some((q) => r[0] < q[2] && q[0] < r[2] && r[1] < q[3] && q[1] < r[3]);
        if (hit && pri(g) > 0) g.o.visible = false; else placed.push(r);
      }
    }
    if (this.g2Tags) for (const g of this.g2Tags) g.o.visible = lv === 'campus' && vw.zone !== 'park';
    this.group1Tag.o.visible = lv === 'campus' && vw.zone === 'park';
    for (const B of WINGS) {
      const tg = this.bldTags[B.id], mine = vw.bld === B.id;
      const txt = {}, bad = [];
      let worst = 'ok';
      for (const p of B.pods) {
        const pod = sim.pods[p];
        if (pod.health !== 'ok') { txt[p] = this.podText(pod); bad.push(p); if (worst !== 'fault') worst = pod.health; }
      }
      const many = bad.length > 3;   // 园区级故障会让所有 POD 同时告警：合并到楼的标签上
      for (const p of B.pods) {
        const pod = sim.pods[p], t = this.podTags[p], open = this.rootOf(p).e > 0.5;
        const show = lv === 'campus' ? !!txt[p] && !many : lv === 'building' ? mine : lv === 'pod' ? mine && p !== vw.pod && !!txt[p] : false;
        t.o.visible = show;
        const allCap = pod.sns.every((s) => s.capFreq < 0.98);   // 供电按超节点分：4 个超节点都失电 / 都封顶才用 POD 这一条标注
        const nt = this.podNotes[p], ntxt = pod.feedsMax === 0 ? `${ZONE_WORD} 的 ${pod.sns.length} 个超节点全部失电` : allCap ? `功率封顶 · NPU 降频至 ${pctS(pod.capFreq)}` : '';
        nt.o.visible = mine && open && (lv === 'pod' || lv === 'sn') && p === vw.pod && !!ntxt;
        if (nt.o.visible) { nt.el.firstChild.textContent = ntxt; nt.el.dataset.st = pod.feedsMax === 0 ? 'fault' : 'warn'; }
        if (show) { t.el.firstChild.textContent = pod.name; t.el.lastChild.textContent = txt[p] || ''; t.el.dataset.st = pod.health; }
        for (const sn of pod.sns) {
          const s = this.snTags[sn.id], j = sn.job && sim.jobs.find((x) => x.id === sn.job), tk = j && this.tokens[j.id];
          const info = this.snText(sn, j), abn = info.st === 'warn' || info.st === 'fault' || (!j && sn.out != null);   // 空闲且不可用的超节点不单独标，POD 标签已说明
          // 倒换的目标超节点：标出它接管了哪个业务
          const inStory = this.story && this.story.job && (this.story.from === sn.id || this.story.to === sn.id);   // 这两个超节点由故障过程的大标牌来标
          const on = mine && open && lv !== 'rack' && lv !== 'campus' && !(this.top && lv === 'building') && ((lv === 'pod' && p === vw.pod) || (lv === 'sn' && sn.id === vw.sn) || abn) && !(tk && tk.card.visible) && !inStory
            && !(this.story && this.story.job && !info.text);   // 讲倒换时，其余超节点不再标编号，画面只留源和目标
          s.o.visible = on && (vw.floor == null || vw.floor === 1);
          if (on) { s.el.firstChild.textContent = sn.id; s.el.lastChild.textContent = info.text; s.el.dataset.st = info.st; s.el.classList.toggle('sel', lv === 'sn' && sn.id === vw.sn); }
        }
      }
      tg.o.visible = lv === 'campus' && vw.zone !== 'park';
      tg.el.firstChild.textContent = B.name;
      tg.el.lastChild.textContent = many ? `${bad.length} 个 ${ZONE_WORD} ${bad.every((p) => txt[p] === txt[bad[0]]) ? txt[bad[0]] : txt[bad[0]].split(' · ')[0]}` : '';
      tg.el.dataset.st = many ? worst : 'ok';
    }
    // 楼层标注：整栋楼视图（wuhu）只在西边两个象限旁边标一次
    for (const B of BUILDINGS) {
      const R = this.roots[B.id], on = R.eT === 1 && (lv === 'pod' || (lv === 'building' && (!WUHU || !!B.west)));
      for (const ft of R.floorTags) ft.o.visible = !!ft.show && on && (R.cut == null || R.cut === ft.f);
    }

    for (const j of sim.jobs) {
      const tk = this.tokens[j.id];
      if (!tk.card.visible) continue;
      tk.el.dataset.st = j.status; tk.el.classList.toggle('sel', this.selected === j.id);
      tk.meta.textContent = j.state === 'scaling' ? `扩容 → ${j.target}`
        : j.state === 'migrating' ? (j.kind === 'train' ? 'CKPT 回滚 · 加载检查点' : j.from && j.from !== j.sn ? `倒换 → ${j.sn}` : '重启中') : j.state === 'down' ? '中断' : j.state === 'incident' && j.inc ? `${j.inc.cur.name}中` : j.kind === 'train' ? (j.speed > 0.05 && j.speed < 0.97 ? `step 耗时 ×${(1 / j.speed).toFixed(1)}` : '') : `P99 ${Math.round(j.latency)}ms`;
    }

    // 故障过程的源 / 目标超节点标牌：角色、编号、当前在做什么；保存 / 加载检查点时带进度条
    const sty = this.story, sj = sty && sty.job ? sim.jobs.find((x) => x.id === sty.job) : null;
    [sty && sty.from, sty && sty.to].forEach((id, i) => {
      const t = this.storyTags[i], sn = id && sim.sns[id];
      if (!sn || !sj || lv === 'rack' || lv === 'campus' || this.rootOf(sn.pod).e < 0.5) { t.o.visible = false; return; }
      t.o.visible = true;
      const moved = sj.sn === sty.to, k = sj.total > 0 ? Math.max(0, Math.min(1, 1 - sj.timer / sj.total)) : 0;
      let text, state, prog = -1;
      if (i === 0) {
        if (moved) { state = 'off'; text = '任务已迁出'; }
        else { state = 'warn'; const slow = sj.kind === 'train' ? (sj.speed > 0.05 && sj.speed < 0.97 ? `step 耗时 ×${(1 / sj.speed).toFixed(1)}` : '训练变慢') : `P99 ${Math.round(sj.latency)}ms`; text = sn.freq < 0.97 ? `NPU 降频 ${pctS(sn.freq)} · ${slow}` : slow; }
      } else if (!moved) { state = 'standby'; text = sj.state === 'scaling' ? '热备 · 准备接管' : '热备'; }
      else if (sj.state === 'migrating') { state = 'active'; prog = k; text = `${sj.kind === 'train' ? 'CKPT 回滚 · 加载检查点' : '重建副本'} ${Math.round(k * 100)}%`; }
      else if (sj.redo > 0 && sj.redo0 > 0) { state = 'active'; prog = Math.max(0, Math.min(1, 1 - sj.redo / sj.redo0)); text = `CKPT 回滚 · 重算进度 ${Math.round(prog * 100)}%`; }
      else { state = 'ok'; text = `${sj.name} 运行中`; }
      t.el.children[1].textContent = sn.id; t.el.children[2].textContent = text; t.el.dataset.st = state;
      t.el.lastChild.style.display = prog >= 0 ? '' : 'none';
      if (prog >= 0) t.el.lastChild.firstChild.style.width = `${Math.round(prog * 100)}%`;
    });
    this.insideAlert();
    if (this.hov) this.renderTip();
  }
}

Object.assign(Twin.prototype, siteMethods, interiorMethods);
