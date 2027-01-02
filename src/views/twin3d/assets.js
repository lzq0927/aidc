// 真实素材的加载：启动时向资产服务取清单，清单里有的换上真实素材，没有的保持代码生成的外形。
// 服务没起、清单为空、某个文件坏了，都只是少换一样东西，3D 照常能用；换了什么、哪里有问题记在 twin.assets 里（"显示"面板会列出来）。
import * as THREE from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { KIND } from './common.js';

/** 按顶点的位置和朝向重算 UV，单位是米：朝上的面用 (x, z)，侧面用（沿墙方向, 高度）。贴图的 repeat 设成 1 / 铺设尺寸。 */
export function worldUV(geo) {
  const p = geo.attributes.position, n = geo.attributes.normal, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
    if (ay >= ax && ay >= az) { uv[i * 2] = p.getX(i); uv[i * 2 + 1] = p.getZ(i); }
    else if (ax > az) { uv[i * 2] = p.getZ(i); uv[i * 2 + 1] = p.getY(i); }
    else { uv[i * 2] = p.getX(i); uv[i * 2 + 1] = p.getY(i); }
  }
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return geo;
}

// 实拍贴图换上以后的底色校正（乘在贴图上）：草地提亮偏绿，沥青压暗
const TINT = { ground: [0.44, 0.88, 1.1], grass: [0.72, 1.25, 0.6], asphalt: [0.5, 0.5, 0.52], pad: [1.25, 1.25, 1.25] };
const load = (loader, url) => new Promise((ok, bad) => loader.load(url, ok, undefined, () => bad(new Error('读不到 ' + url))));

export async function loadAssets(twin, api = '/api/assets/manifest') {
  const out = { state: 'none', used: [], problems: [], manifest: null };
  let info;
  try { const r = await fetch(api, { cache: 'no-cache' }); if (!r.ok) throw new Error(String(r.status)); info = await r.json(); if (!info.manifest) throw new Error('不是清单'); }
  catch { out.state = 'offline'; return out; }   // 资产服务没起：全部用代码生成的外形
  const { manifest, base, missing = [] } = info, url = (f) => base + f, ok = (f) => f && !missing.includes(f);
  out.manifest = manifest;
  for (const f of missing) out.problems.push(`清单引用的文件不存在：${f}`);
  const sc = manifest.scene || {}, texL = new THREE.TextureLoader(), aniso = twin.renderer.capabilities.getMaxAnisotropy();
  const jobs = [];

  // 天空：.hdr 做环境光和反射，.jpg 做画面背景；主光的方向改成和图里的太阳一致，阴影才对得上
  if (sc.sky && ok(sc.sky.env) && ok(sc.sky.background)) jobs.push((async () => {
    const [hdr, bg] = await Promise.all([load(new HDRLoader(), url(sc.sky.env)), load(texL, url(sc.sky.background))]);
    hdr.mapping = THREE.EquirectangularReflectionMapping;
    const pm = new THREE.PMREMGenerator(twin.renderer), old = twin.scene.environment;
    twin.scene.environment = pm.fromEquirectangular(hdr).texture; twin.scene.environmentIntensity = 0.55; pm.dispose(); hdr.dispose(); if (old) old.dispose();
    bg.mapping = THREE.EquirectangularReflectionMapping; bg.colorSpace = THREE.SRGBColorSpace; twin.exteriorSky = bg;
    if (twin.scene.background !== twin.sectionBackground) twin.scene.background = bg;
    twin.scene.backgroundIntensity = 0.9;
    const az = (sc.sky.sunAzimuthDeg * Math.PI) / 180, el = (sc.sky.sunElevationDeg * Math.PI) / 180;
    twin.sunDir.set(Math.cos(el) * Math.cos(az), Math.sin(el), Math.cos(el) * Math.sin(az)); twin.sunDirty = true; twin.sunZone = null;
    for (const l of twin.scene.children) if (l.isHemisphereLight) l.intensity = 0.55; else if (l.isAmbientLight) l.intensity = 0.12;   // 环境光改由天空图提供，原来补的两盏灯调低
    twin.scene.fog.color.set(0xc9d6e2);
    out.used.push({ what: '天空', source: sc.sky.source });
  })().catch((e) => out.problems.push('天空：' + e.message)));

  // 成套材质贴图：底色、法线、粗糙度
  for (const [name, t] of Object.entries(sc.materials || {})) {
    const mats = name === 'clad' ? twin.shells.map((s) => s.clad) : twin.m[name] ? [twin.m[name]] : [];
    if (!mats.length) { out.problems.push(`材质 ${name}：3D 里没有这个材质名`); continue; }
    if (!mats[0].userData.worldUV) { out.problems.push(`材质 ${name}：还没有按米铺贴图的 UV，暂不能换`); continue; }
    jobs.push((async () => {
      const [map, normal, rough] = await Promise.all([t.map, t.normal, t.rough].map((f) => (ok(f) ? load(texL, url(f)) : null)));
      for (const x of [map, normal, rough]) if (x) { x.wrapS = x.wrapT = THREE.RepeatWrapping; x.repeat.set(1 / t.tile, 1 / t.tile); x.anisotropy = aniso; }
      if (map) map.colorSpace = THREE.SRGBColorSpace;
      for (const m of mats) {
        // 实拍贴图铺得很密，远看会看出一格一格的重复：地面再乘一层原来那张 1500 米一铺的深浅变化，把重复打散
        if (map && name === 'ground' && m.map) {
          const macro = m.map, k = t.tile / 1500;
          m.onBeforeCompile = (sh) => { sh.uniforms.macroMap = { value: macro }; sh.fragmentShader = 'uniform sampler2D macroMap;\n' + sh.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>\n { float farK = smoothstep(220.0, 900.0, length(vViewPosition)); diffuseColor.rgb = mix(diffuseColor.rgb, texture2D(map, vMapUv, 7.0).rgb * diffuse, farK); }\n diffuseColor.rgb *= clamp(1.0 + (texture2D(macroMap, vMapUv * ${k.toFixed(6)}).g - 0.3) * 4.0, 0.7, 1.4);`); };
        }
        if (map) { m.map = map; const c = TINT[name] || [1, 1, 1]; m.color.setRGB(c[0], c[1], c[2]); }
        if (normal) { m.normalMap = normal; m.normalScale.setScalar(name === 'clad' ? 0.7 : 1); }
        if (rough) { m.roughnessMap = rough; m.roughness = 1; }
        m.needsUpdate = true;
      }
      out.used.push({ what: `材质 ${name}`, source: t.source });
    })().catch((e) => out.problems.push(`材质 ${name}：${e.message}`)));
  }

  // 设备模型（.glb）：外形换成模型，代码生成的外壳留作拾取和状态灯的载体。尺寸和清单不一致（超过 2%）的不换
  for (const [kind, d] of Object.entries(manifest.devices || {})) {
    if (d.route === 'procedural' || !ok(d.file)) continue;
    if (!KIND[kind]) { out.problems.push(`设备 ${kind}：3D 里没有这种设备`); continue; }
    jobs.push((async () => {
      const gltf = await load(new GLTFLoader(), url(d.file));
      gltf.scene.updateMatrixWorld(true);
      const byMat = new Map(), box = new THREE.Box3();
      gltf.scene.traverse((o) => { if (!o.isMesh) return; const g = o.geometry.clone().applyMatrix4(o.matrixWorld); for (const k of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(k)) g.deleteAttribute(k); if (!g.attributes.normal) g.computeVertexNormals(); if (!g.attributes.uv) g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(g.attributes.position.count * 2), 2)); const m = Array.isArray(o.material) ? o.material[0] : o.material; if (!byMat.has(m)) byMat.set(m, []); byMat.get(m).push(g.index ? g.toNonIndexed() : g); box.expandByObject(o); });
      if (!byMat.size) throw new Error('模型里没有网格');
      const sz = box.getSize(new THREE.Vector3()), bad = ['宽', '高', '深'].filter((_, i) => Math.abs(sz.getComponent(i) - d.size[i]) / d.size[i] > 0.02);
      if (bad.length) throw new Error(`${bad.join('、')}和清单不一致（模型 ${sz.x.toFixed(2)} × ${sz.y.toFixed(2)} × ${sz.z.toFixed(2)} 米，清单 ${d.size.join(' × ')} 米）`);
      // 代码生成的外形原点在落地面中心、按 KIND.size 建；模型约定相同，这里再按包围盒对齐一次，然后按尺寸比缩放，摆放位置和管线接口都不用动
      const K = KIND[kind].size, fit = new THREE.Matrix4().makeScale(K[0] / d.size[0], K[1] / d.size[1], K[2] / d.size[2]).multiply(new THREE.Matrix4().makeTranslation(-(box.min.x + box.max.x) / 2, -box.min.y, -(box.min.z + box.max.z) / 2));
      let n = 0;
      for (const b of twin.instB.values()) {
        if (b.kind !== kind || !b.body) continue;
        const hidden = (b.hiddenMat ||= new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
        const cast = b.body.castShadow; b.body.material = hidden; b.body.castShadow = false;
        for (const o of b.deco) if (!b.psu || !b.psu.includes(o)) { o.visible = false; o.userData.off = true; }
        for (const [mat, geos] of byMat) {
          const im = new THREE.InstancedMesh(mergeGeometries(geos).applyMatrix4(fit), mat, b.items.length);
          im.instanceMatrix = b.body.instanceMatrix; im.castShadow = cast; im.receiveShadow = true; im.frustumCulled = false; b.body.parent.add(im); b.deco.push(im);
        }
        n += b.items.length;
      }
      twin.renderer.shadowMap.needsUpdate = true;
      out.used.push({ what: `设备 ${kind}（${n} 台）`, source: `${d.route === 'vendor' ? '厂商模型' : '参照建模'}：${d.source}` });
    })().catch((e) => out.problems.push(`设备 ${kind}：${e.message}`)));
  }
  await Promise.all(jobs);
  out.state = out.used.length ? 'loaded' : 'empty';
  return out;
}
