import './style.css';
import './chrome.css';
import { Sim, PRESETS, PRESETS_GEN2, PODS, BUILDINGS, SN_PER_POD, RACKS_PER_SN, ICS_PER_SN, NPU_PER_RACK, UPS_CAP, UPS_PER_SIDE, STATUS_TEXT, LAYOUT, ZONE_WORD, zoneName } from '../../sim/sim.js';
import { LAYERS, FTYPE, FAULT_MODES as ALL_MODES, MODE, MCLASS, MECHANISMS as ALL_MECHS, MECH as ALL_MECH, fmtReal, forGen, modeFor, mechFor, modeOfType } from '../../data/library.ts';
import { CAMPUS, capacity, levels } from '../../model/campus.ts';
import { mountWorkbench, leafOf } from '../workbench/Workbench.tsx';
import { mountPortal } from '../portal/Portal.tsx';
import { mountStages } from '../stage/Stage.tsx';
import { parse as parseRoute, go as goRoute } from '../../platform/route.ts';
import { init as initDesign } from '../../platform/design.ts';
import { openCount, subscribe as onFeedback } from '../../platform/feedback.ts';
import { initEmbeds } from '../../platform/bridge.ts';
import { STAGES } from '../../platform/stages.ts';
import { genNow, layoutNow, sceneLabel, switchScene } from './scene-switch.ts';
import { mountServeHud, overlayAt } from '../workbench/ServeHud.tsx';
import { parseUnit, JOB_STATE, NODES_PER_SN, CORES_PER_NPU, STEP_SEC } from '../../sim/workload.js';
import { buildSteps } from '../../sim/story.ts';
import { viewOf } from '../../sim/view.ts';
import { Twin, STATUS_COLOR } from '../twin3d/scene.js';
import { WINGS, C_FEED_A, C_FEED_B, C_SRC, C_SUPPLY, C_RETURN, C_CW } from '../twin3d/common.js';
import { Chart, ClusterChart, phaseSegs } from '../shared/charts.js';

const $ = (s) => document.querySelector(s);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const hex = (n) => '#' + n.toString(16).padStart(6, '0');
const num = (n) => n.toLocaleString('en-US');
const mw = (kw) => (kw / 1000).toFixed(1);
const pct = (v) => `${Math.round(v * 100)}%`;

// 设施架构（当前一代 / 下一代）记在本地，切换时重新加载：3D 场景只在启动时搭一次
const GEN = genNow();
const sim = new Sim(undefined, { gen: GEN });
// 故障库和机制库按这一代设施取：只属于另一代的条目不列；两代共用的条目在下一代里换成那套设备的说法
const FAULT_MODES = forGen(ALL_MODES, GEN).map((m) => modeFor(m, GEN));
const MECHANISMS = forGen(ALL_MECHS, GEN).map((m) => mechFor(m, GEN));
const MECH = Object.fromEntries(Object.values(ALL_MECH).map((m) => [m.id, mechFor(m, GEN)]));
const modeOf = (type) => modeOfType(type, GEN);
const twin = new Twin($('#view'), viewOf(sim));   // 3D 只拿到只读接口
window.sim = sim; window.twin = twin; // 便于调试
// 调试辅助 window.ff 在文件末尾定义（按固定步长推进，浏览器标签页在后台被限速时使用）

let speed = 1, paused = false, selected = null, curPod = '1', follow = true, randomOn = false, randomAcc = 0;
const LV = ['campus', 'building', 'pod', 'sn', 'rack'];
let view = { ...twin.view };

// ---------- 顶栏：层级路径 ----------
function renderCrumbs() {
  const v = view, idx = LV.indexOf(v.level);
  const items = [['园区', () => twin.park()]];
  if (v.zone !== 'park') items.push(['1 号组团', () => twin.overview()]);
  if (idx >= 1) items.push([WINGS.find((b) => b.id === v.bld).name, () => twin.building(v.bld)]);
  if (idx >= 2) items.push([zoneName(v.pod), () => twin.focusPod(v.pod)]);
  if (idx >= 3 && v.sn) items.push([`超节点 ${v.sn}`, () => twin.focusSn(v.sn)]);
  if (idx >= 4) items.push([sim.comps[v.rack].short, () => twin.enter(v.rack)]);
  if (idx >= 4 && v.node != null) items.push([`节点 ${v.node + 1}`, () => twin.openNpu(null)]);
  if (idx >= 4 && v.npu != null) items.push([`NPU ${v.npu + 1}`, () => {}]);
  const box = $('#crumbs'); box.innerHTML = '';
  if (idx) {
    const up = el('button', 'up', '← 返回'); up.title = '返回上一级（Esc）'; up.onclick = () => twin.up();
    box.appendChild(up);
  }
  items.forEach(([text, fn], i) => {
    if (i) box.appendChild(el('span', '', '/'));
    const b = el('button', i === items.length - 1 ? 'on' : '', text); b.onclick = fn;
    box.appendChild(b);
  });
}

// ---------- 规模标注：随当前层级变化 ----------
// 平时只显示标题和三四个数（facts）；其余说明（more）鼠标放上去才展开。
const N = { pod: PODS.length, sn: PODS.length * SN_PER_POD };
function scaleInfo() {
  const v = view, racks = (sns) => `${num(sns * RACKS_PER_SN)} 计算柜 + ${num(sns * ICS_PER_SN)} 互联柜`, cards = (sns) => `<em>${num(sns * RACKS_PER_SN * NPU_PER_RACK)}</em> 卡`;
  // 设备这一级的说明本来是一句用 · 分开的话：前三段当 facts，后面的收进 more
  const brief = (t, text) => { const parts = String(text).split(' · '); return { t, facts: parts.slice(0, 3), more: parts.slice(3).join(' · ') }; };
  if (v.level === 'campus' && v.zone === 'park') {
    const L = Object.fromEntries(levels().map((l) => [l.id, l])), c = capacity();
    return { t: 'AIDC 园区', facts: [`${L.building.count} 栋机房楼`, `${num(L.sn.count)} 超节点`, `<em>${num(L.campus.cards)}</em> 卡`, `峰值 IT ${(c.itMw / 1000).toFixed(2)} GW`],
      more: `机房楼 3 排 × 4 栋，另有 ${CAMPUS.genBuildings} 栋柴发楼、${CAMPUS.hv.stations} 座 220kV 变电站；共 ${L.pod.count} 个 ${ZONE_WORD}。只有 ${LAYOUT === 'wuhu' ? '1 号楼' : '1 号组团里的 1 号楼和 2 号楼南排'}逐柜仿真，其余是同构的外观。` };
  }
  if (v.level === 'campus') return { t: LAYOUT === 'wuhu' ? '1 号楼' : '1 号楼 + 2 号楼南排', facts: [`${N.pod} 个 ${ZONE_WORD}`, `${N.sn} 超节点`, cards(N.sn), `IT ${mw(sim.kpi.itPower)} MW`],
    more: LAYOUT === 'wuhu' ? `逐柜仿真的范围：1 号楼整栋，每个象限 ${SN_PER_POD} 个超节点（按华为公开图纸）。${racks(N.sn)}。` : `逐柜仿真的范围：1 号楼整栋（三排 12 个 POD）和 2 号楼南排（4 个 POD）。${racks(N.sn)}。` };
  if (v.level === 'building') {
    const b = WINGS.find((x) => x.id === v.bld), p = b.pods.reduce((s, x) => s + sim.pods[x].power, 0), n = b.pods.length * SN_PER_POD;
    return { t: b.name, facts: [`${b.pods.length} 个 ${ZONE_WORD}`, `${n} 超节点`, cards(n), `IT ${mw(p)} MW`], more: racks(n) };
  }
  const pod = sim.pods[v.pod];
  if (v.level === 'pod') {
    // 供电按超节点分（一个超节点一个供电单元，A、B 两侧）：列出几个超节点双路 / 单路 / 失电；冷源按 POD 共用
    const n2 = pod.sns.filter((s) => s.feeds === 2).length, n1 = pod.sns.filter((s) => s.feeds === 1).length, n0 = pod.sns.length - n2 - n1;
    const feed = n2 === pod.sns.length ? `${n2} 个供电单元都是 A、B 双路` : [n2 && `${n2} 个双路`, n1 && `${n1} 个单路`, n0 && `${n0} 个失电`].filter(Boolean).join('、');
    return { t: zoneName(v.pod), facts: [`${SN_PER_POD} 超节点`, cards(SN_PER_POD), `${mw(pod.power)} MW`, `冷却 ${pod.coolRed}`], more: `${racks(SN_PER_POD)} · 4 存储柜。供电按超节点分：${feed}。` };
  }
  if (v.level === 'sn') {
    const sn = sim.sns[v.sn], j = sim.jobs.find((x) => x.sn === v.sn);
    return { t: `超节点 ${v.sn}`, facts: [cards(1), `${mw(sn.power)} MW`, `供电 ${['失电', '单路', 'A、B 双路'][sn.feeds]}`, j ? j.name : '热备'],
      more: `${racks(1)}${j ? ` · ${j.kind === 'train' ? `同步训练，${(NODES_PER_SN - sn.iso.size) * 8} rank` : `在线推理，${NODES_PER_SN - sn.iso.size} 组副本`}` : ''}` };
  }
  const c = sim.comps[v.rack];
  if (c.type === 'rack') {
    if (v.npu != null) return brief(`${c.short} · 节点 ${v.node + 1} · NPU ${v.npu + 1}`, `<em>${CORES_PER_NPU}</em> 个 AICore（2 个 AI Die） · 4 个片上内存模块 · 2 个 IO Die · 悬停看每个核的频率，点击可在核上注入故障`);
    if (v.node != null) return brief(`${c.short} · 节点 ${v.node + 1}`, `NPU 刀片 <em>8</em> 张昇腾 950DT（冷板液冷） · CPU 刀片 2 个鲲鹏 950 · 点击 NPU 可打开看到 AICore`);
    return brief(c.name, `8 节点 × 8 卡 = <em>${NPU_PER_RACK}</em> 卡 · ${c.power.toFixed(0)} kW · 点击节点可抽出 · 背部 4 块灵衢互联刀片（128 个 800G 光口） · 2 块 IO 转换刀片`);
  }
  if (c.type === 'ic') return brief(c.name, `4 台灵衢互联设备（L2） · 承载 2 个平面 · ${c.power.toFixed(0)} kW · 每台 128 个 800G 光口 · 连接本超节点 ${RACKS_PER_SN} 个计算柜`);
  if (c.type === 'cdu') { const ps = sim.sns[c.sn].pumps; return ps.length > 2 ? brief(c.name, `${ps.length} 台 TMU · ${ps.filter((p) => !p.fault).length} 台在转 · 二次侧流量 ${pct(c.flow)} · 每台自带板式换热器和循环泵，接公共集管 · 图纸每个供电单元 ${ps.length} 台，3 用 1 备是假设，内部布置是示意`) : brief(c.name, `冷量分配单元 · 双泵 1 用 1 备 · 二次侧流量 ${pct(c.flow)} · 板式换热器`); }
  if (c.type === 'ups') return brief(c.name, `${UPS_PER_SIDE} 台 600kVA 并联 · 负载 ${mw(c.load)} MW（${pct(c.load / UPS_CAP)}） · 只带超节点 ${c.sn} · 台数按图纸；每台配一个屋面电池柜，备电时间是假设`);
  if (c.type === 'sto') return brief(c.name, `12 个存储节点 × 24 块 NVMe 盘 · 4 柜纠删码（容忍 1 柜） · 存放检查点和数据集`);
  return { t: c.name, facts: [], more: '' };
}
let scaleSig = '';
function updateScale() {
  const { t, facts, more } = scaleInfo(), html = `<b>${t}</b>${facts.length ? `<div class="facts">${facts.map((f) => `<span>${f}</span>`).join('')}</div>` : ''}<p class="more">${more || ''}</p>`;
  if (html === scaleSig) return;
  scaleSig = html; const box = $('#scale'); box.innerHTML = html; box.classList.toggle('has-more', !!more);
}

// ---------- 状态 + 指标抽屉 ----------
const KPIS = [
  ['it', 'IT 负载', 'MW'], ['pue', 'PUE', ''], ['sla', '业务正常', ''], ['pod', `${ZONE_WORD} 健康`, ''],
  ['pred', '供电冗余', ''], ['cred', '冷却冗余', ''], ['spare', '热备超节点', ''], ['alarm', '活动告警', ''],
];
const kpiEls = {};
for (const [id, label, unit] of KPIS) {
  const d = el('div', 'kpi', `<span>${label}</span><b><i></i><em>${unit}</em></b>`);
  $('#kpis').appendChild(d); kpiEls[id] = d;
}
function updateKpis() {
  const k = sim.kpi, set = (id, text, st = 'ok') => { kpiEls[id].querySelector('i').textContent = text; kpiEls[id].dataset.st = st; };
  set('it', mw(k.itPower));
  set('pue', k.pue.toFixed(3));
  { const bad = sim.jobs.filter((j) => j.status !== 'ok').length; set('sla', `${sim.jobs.length - bad} / ${sim.jobs.length}`, bad ? (sim.jobs.some((j) => j.status === 'fault') ? 'fault' : 'warn') : 'ok'); }
  set('pod', `${k.podOk} / ${PODS.length}`, k.podOk < PODS.length ? 'warn' : 'ok');
  set('spare', `${k.spare} / ${k.spareAll}`, k.spare === 0 ? 'fault' : k.spare < k.spareAll ? 'warn' : 'ok');
  set('pred', k.powerRed, k.powerSt);
  set('cred', k.coolRed, k.coolSt);
  set('alarm', String(k.alarms), k.alarms ? 'fault' : 'ok');
  const st = $('#status'), bad = PODS.length - k.podOk;
  st.dataset.st = k.alarms ? 'fault' : bad ? 'warn' : 'ok';
  st.lastChild.textContent = k.alarms ? `${k.alarms} 项告警` : bad ? `冗余降级 · ${bad} 个 ${ZONE_WORD}` : `运行正常 · ${mw(k.itPower)} MW · PUE ${k.pue.toFixed(2)}`;
}

const podTiles = {};
for (const b of BUILDINGS) {
  $('#podgrid').appendChild(el('div', 'bldname', b.name));
  for (const p of b.pods) {
    const t = el('button', 'podtile', p); t.title = `进入 ${zoneName(p)}`;
    t.onclick = () => { userMoved(); twin.focusPod(p); };
    $('#podgrid').appendChild(t); podTiles[p] = t;
  }
}
function updateNav() {
  const deep = LV.indexOf(view.level) >= 2;
  for (const p of PODS) { podTiles[p].dataset.st = sim.pods[p].health; podTiles[p].classList.toggle('on', deep && p === view.pod); }
}
function setPod(p) {
  if (!p || p === curPod) return;
  curPod = p;
  for (const pc of podCharts) pc.chart.setSeries(pc.series(p));
  $('#pod-title').textContent = zoneName(p);
}

// 左侧库抽屉（故障注入 / 机制库 / 业务）与右侧指标抽屉
const TABS = { fault: '#btn-fault', mech: '#btn-mech', job: '#btn-job' };
let libTab = null;
function openLib(tab) {
  libTab = libTab === tab ? null : tab;
  $('#lib').classList.toggle('open', !!libTab);
  for (const [k, b] of Object.entries(TABS)) { $(b).classList.toggle('on', k === libTab); $(`#tab-${k}`).classList.toggle('hidden', k !== libTab); }
  $('#lib-title').textContent = { fault: '故障模式库', mech: '可靠性机制库', job: '业务' }[libTab] || '';
  if (libTab) refreshLib(true);
}
for (const [k, b] of Object.entries(TABS)) $(b).onclick = () => openLib(k);
$('#lib-close').onclick = () => openLib(libTab);
const toggleDrawer = (on = !$('#drawer').classList.contains('open')) => { $('#drawer').classList.toggle('open', on); $('#btn-metrics').classList.toggle('on', on); };
$('#btn-metrics').onclick = () => toggleDrawer();
$('#status').onclick = () => toggleDrawer();
$('#drawer-close').onclick = () => toggleDrawer(false);
const closePop = () => { $('#disp-menu').classList.add('hidden'); $('#btn-disp').classList.remove('on'); };
$('#btn-disp').onclick = (e) => { e.stopPropagation(); const open = $('#disp-menu').classList.toggle('hidden'); $('#btn-disp').classList.toggle('on', !open); };
$('#disp-menu').onclick = (e) => e.stopPropagation();
addEventListener('pointerdown', (e) => { if (!e.target.closest('.pop') && !e.target.closest('#btn-disp')) closePop(); });

// ---------- 层级变化 ----------
twin.onView = (v) => {
  view = { ...v };
  if (v.pod) setPod(v.pod);
  renderCrumbs(); updateScale(); if (libTab === 'fault') renderCtx();
};
// 用户自己动了镜头：不再自动跟随
const userMoved = () => { follow = false; };
twin.onUser = userMoved;
$('#btn-top').onclick = () => { userMoved(); twin.setTop(!twin.top); };
twin.onTop = (on) => $('#btn-top').classList.toggle('on', on);
// Atlas 950 超节点详图
const sn950 = mountWorkbench($('#sn950')); window.sn950 = sn950;
sn950.onToggle = (on) => serveHud.cover(on);
// 在工作台的组网图上点一个计算柜：回到 3D，定位到当前（或 1-1）超节点里的那个柜
sn950.onLocate = (kind, i) => { sn950.close(); const sn = view.sn || '1-1', [p, k] = sn.split('-'); userMoved(); twin.focusSn(sn); twin.select(`${kind}_${p}_${k}_${i}`); };
// 推理容错演示：工作台里点"在 3D 里看"，回到机柜内部，这个柜的卡按推理服务的引擎状态显示；播放进度和 2D 共用
const serveRack = () => { const [p, k] = (view.sn || '1-1').split('-'); return `rack_${p}_${k}_1`; };
const serveHud = mountServeHud(document.body, {
  back: () => sn950.open('serve'),
  exit: () => { sim.serveOverlay = null; serveHud.exit(); },
  locate: (ep, deep) => { const rack = sim.serveOverlay?.rack || serveRack(); userMoved(); twin.focus(`${rack}/n${Math.floor(ep / 8)}${deep ? `/u${ep % 8}` : ''}`, true); },
});
sn950.onServe3d = (ep) => {
  const rack = sim.serveOverlay?.rack || serveRack();
  sim.serveOverlay = { rack, at: overlayAt }; serveHud.enter(); sn950.close(); userMoved();
  if (ep == null) twin.enter(rack); else twin.focus(`${rack}/n${Math.floor(ep / 8)}`, true);
};
// 训练容错页：回到 3D 看出故障的那张卡
sn950.onTrain3d = (rank) => {
  const rack = sim.serveOverlay?.rack || serveRack();
  sn950.close(); userMoved();
  if (rank == null) twin.enter(rack); else twin.focus(`${rack}/n${rank}`, true);
};
// 冷却系统图 / 供电单线图：读正在运行的仿真；图上点设备可以跳回 3D 定位，3D 里选中设备也可以跳到图上
sn950.plant = {
  sim, describe: (id) => sim.describe(id), hasFault: (id) => sim.hasFault(id),
  inject: (id) => { const c = sim.comps[id]; if (c && modeOf(c.type)) { setPaused(false); sim.inject(id, modeOf(c.type)); refresh(); } },
  repair: (id) => { sim.repair(id); refresh(); },
  locate: (comp, pod, sys) => {
    sn950.close(); userMoved();
    const chip = [...$('#layers').children].find((b) => b.textContent === (sys === 'power' ? '供电' : '冷却')); if (chip && !chip.classList.contains('on')) chip.click();
    if (comp && twin.vis[comp]) { twin.select(comp); twin.focus(comp, true); } else { twin.select(null); twin.focusPod(pod); }
  },
};
sn950.arch = (lv) => { sn950.close(); userMoved(); ({ park: () => twin.park(), group: () => twin.overview(), building: () => twin.building('1'), pod: () => twin.focusPod('1'), sn: () => twin.focusSn('1-1') })[lv](); };
const openPlant = (sys, comp) => { const c = sim.comps[comp]; sn950.setState({ plant: { pod: c?.pod || view.pod || sn950.state.plant.pod, sel: comp } }); sn950.open(sys === 'power' ? 'power' : 'cool'); };

// ---------- 全站路由和常驻导航栏 ----------
// 地址：#/ 总览（3D 在后面当背景）· #/twin 3D 孪生 · #/analyze/… 可靠性分析 · #/design、#/verify、#/field 另外三环。
// 导航栏（index.html 的 #appbar）始终在同一个位置，换页只换它下面的内容；body[data-view] 决定哪一层可见。
initDesign(GEN); initEmbeds();
const stages = mountStages($('#stages'), GEN);
const portal = mountPortal($('#portal'), {
  onTwin: () => goRoute({ view: 'twin', rest: [] }),
  onStage: (s, rest = []) => goRoute({ view: 'stage', stage: s, rest }),
});
window.portal = portal;
let curView = '';
/** 总览显示时让园区慢慢自转当背景，画面中心挪到右上（左边和下边是字）；进 3D 以后停掉，镜头交还给人。 */
function cinematic(on) {
  twin.controls.autoRotate = on;
  twin.controls.autoRotateSpeed = 0.14;
  if (on) { follow = true; twin.select(null); twin.park(); }
}
const navBtns = [...$('#ab-nav').querySelectorAll('button')], navInd = $('#ab-ind');
function syncNav() {
  let on = null;
  for (const b of navBtns) { const hit = b.dataset.to === curView; b.classList.toggle('on', hit); if (hit) on = b; }
  navInd.style.opacity = on ? 1 : 0;
  if (on) { navInd.style.width = `${on.offsetWidth - 24}px`; navInd.style.transform = `translateX(${on.offsetLeft + 12}px)`; }
}
function syncBadges() { for (const b of navBtns) { const em = b.querySelector('em'); if (em) { const n = openCount(b.dataset.to); em.textContent = n ? String(n) : ''; em.title = n ? `${n} 条回馈待处理` : ''; } } syncNav(); }
function applyRoute() {
  const r = parseRoute(), v = r.view === 'stage' ? r.stage : r.view;
  if (r.view === 'portal') { sn950.hide(); stages.close(); portal.open(); if (curView !== 'portal') cinematic(true); }
  else {
    portal.close(); if (curView === 'portal') cinematic(false);
    if (r.view === 'stage' && r.stage === 'analyze') { stages.close(); sn950.show(leafOf(r.rest)); }
    else if (r.view === 'stage') { sn950.hide(); stages.open(r.stage, r.rest); }
    else { sn950.hide(); stages.close(); }
  }
  twin.asleep = r.view === 'stage';   // 环节页是实底，盖住了 3D：这时候不渲染，把显卡让出来
  curView = v; document.body.dataset.view = v;
  document.title = `${v === 'portal' ? '' : v === 'twin' ? '3D 孪生 · ' : `${STAGES.find((x) => x.id === v)?.name ?? ''} · `}ReMAP-AIDC`;
  closeScene(); syncNav(); uiAcc = 1;
}
for (const b of navBtns) {
  const to = b.dataset.to, st = STAGES.find((x) => x.id === to);
  b.title = st ? `${st.no} ${st.name}：${st.brief}` : to === 'portal' ? '总览：四个环节和它们之间的联动' : '3D 数字孪生：逐级进入园区、机房楼、超节点、机柜，注入故障看过程';
  b.onclick = () => goRoute(to === 'portal' ? { view: 'portal' } : to === 'twin' ? { view: 'twin', rest: [] } : { view: 'stage', stage: to, rest: [] });
}
$('#ab-brand').onclick = () => goRoute({ view: 'portal' });
onFeedback(syncBadges);
addEventListener('resize', syncNav);

// 场景口径：园区布局（芜湖图纸 / POD）和设施架构（当前一代 / 下一代）。全站共用，都是页面加载时定的，
// 换一个要重新加载——过渡由 scene-switch.ts 盖住（启动画面淡入 → 加载 → 淡出），中间不会露出没排版的页面。
const sceneBtn = $('#ab-scene'), sceneMenu = $('#scene-menu');
function closeScene() { sceneMenu.classList.add('hidden'); sceneBtn.classList.remove('on'); }
sceneBtn.firstElementChild.textContent = sceneLabel();
sceneBtn.onclick = (e) => { e.stopPropagation(); const open = sceneMenu.classList.toggle('hidden'); sceneBtn.classList.toggle('on', !open); };
{
  const pick = (sel, cur, key) => { for (const b of $(sel).children) { b.classList.toggle('on', b.dataset.v === cur); b.onclick = () => { if (b.dataset.v !== cur) { closeScene(); switchScene(key, b.dataset.v); } }; } };
  pick('#seg-layout', layoutNow(), 'aidc.layout'); pick('#seg-gen', GEN, 'aidc.gen');
  const h = $('#lv-hint'); if (h) h.textContent = `点击逐级进入：园区 → 机房楼 → ${ZONE_WORD} → 超节点 → 机柜 / 设备内部；Esc 返回上一级。`;
  const pt = $('#podgrid-title'); if (pt) pt.textContent = `${ZONE_WORD} 状态 `;
}
addEventListener('pointerdown', (e) => { if (!e.target.closest('#scene-menu') && !e.target.closest('#ab-scene')) closeScene(); });

// 场景里的文字标注：开 / 关（工具条上的"标注"，快捷键 L），以及密度（显示菜单里的 精简 / 完整）。故障始终会标。
const labels = (() => { try { return { on: true, density: 'lite', ...JSON.parse(localStorage.getItem('aidc.labels') || '{}') }; } catch { return { on: true, density: 'lite' }; } })();
function applyLabels() {
  const layer = twin.labelRenderer.domElement;
  layer.dataset.labels = labels.on ? 'on' : 'off'; layer.dataset.density = labels.density === 'full' ? 'full' : 'lite';
  $('#btn-labels').classList.toggle('on', labels.on);
  for (const b of $('#labelmode').children) b.classList.toggle('on', b.dataset.v === layer.dataset.density);
  try { localStorage.setItem('aidc.labels', JSON.stringify(labels)); } catch { /* 存不了就只管这一次 */ }
  twin.labelAcc = 1;
}
$('#btn-labels').onclick = () => { labels.on = !labels.on; applyLabels(); };
for (const b of $('#labelmode').children) b.onclick = () => { labels.density = b.dataset.v; labels.on = true; applyLabels(); };
applyLabels();

addEventListener('hashchange', applyRoute);
addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !sceneMenu.classList.contains('hidden')) { closeScene(); return; }
  if (curView !== 'twin') return;                                                 // 快捷键只在 3D 里生效
  const typing = e.target.closest?.('input, select, textarea');
  if (e.key === 'Escape') { userMoved(); closePop(); twin.up(); }
  else if ((e.key === 't' || e.key === 'T') && !e.ctrlKey && !e.metaKey && !typing) { userMoved(); twin.setTop(!twin.top); }
  else if ((e.key === 'l' || e.key === 'L') && !e.ctrlKey && !e.metaKey && !typing) { labels.on = !labels.on; applyLabels(); }
  else if (e.key === ' ' && !e.target.closest?.('button, input')) { e.preventDefault(); togglePause(); }
});

// ---------- 故障模式库 ----------
// 注入位置：优先用当前选中的设备 / 单元，其次用当前视图所在的超节点 / POD；没指定到的层级随机选
function injectCtx() {
  const ctx = { pod: view.pod || '1', sn: view.sn || null };
  const sel = selected && String(selected);
  if (sel) {
    const c = sim.comps[sel.split('/')[0]];
    if (c) { ctx.pod = c.pod || ctx.pod; if (c.sn) ctx.sn = c.sn; if (c.type === 'rack') Object.assign(ctx, Object.fromEntries(Object.entries(parseUnit(sel)).filter(([k, v]) => v != null && k !== 'kind')), { rack: c.id }); ctx.comp = c; }
    const j = sim.jobs.find((x) => x.id === sel); if (j) { ctx.sn = j.sn; ctx.pod = sim.sns[j.sn].pod; }
  }
  if (view.level === 'rack' && !ctx.rack) { const c = sim.comps[view.rack]; if (c.type === 'rack') { ctx.rack = c.id; ctx.sn = c.sn; if (view.node != null) ctx.n = view.node; if (view.npu != null) ctx.u = view.npu; } }
  return ctx;
}
function targetFor(m) {
  const ctx = injectCtx();
  if (ctx.comp && ctx.comp.type === m.at && !ctx.comp.fault) return ctx.comp.id;   // 选中的正是这类设备
  return sim.pickTarget(m.id, ctx);
}
function renderCtx() {
  const ctx = injectCtx(), sel = selected && sim.describe(selected);
  $('#inj-ctx').innerHTML = `注入位置：<b>${sel && sel.type !== 'job' ? sel.name : ctx.rack ? sim.comps[ctx.rack].name : ctx.sn ? `超节点 ${ctx.sn}` : zoneName(ctx.pod)}</b><span>没有指定到的层级（机柜 / 节点 / NPU / 核）随机选取。先在 3D 里选中设备或进入内部，可以精确指定。</span>`;
}
function doInject(m, target) {
  const t = target || targetFor(m);
  if (!t) return;
  setPaused(false); follow = true; focusKey = '';
  const r = sim.inject(t, m.id);
  if (!r) return;
  const path = String(r.path || r.id);
  twin.select(path.includes('/') ? path : null);   // 机柜内的单元保持选中（内部视图里能看到是哪一个）；设施设备由过程面板的当前步骤来标
  if (libTab) openLib(libTab);                      // 收起库抽屉，把画面让给故障过程
  refresh();
}
let openMode = null;
function buildFaultLib() {
  const box = $('#fault-list'); box.innerHTML = '';
  for (const L of LAYERS) {
    const modes = FAULT_MODES.filter((m) => m.layer === L.id);
    box.appendChild(el('div', 'lib-group', `${L.name}<small>${modes.length} 条</small>`));
    for (const m of modes) {
      const row = el('div', 'mode', `<div class="mode-head"><i class="ft" data-t="${m.type}">${FTYPE[m.type]}</i><b>${m.name}</b><span>${m.fit ? m.fit.toFixed(0) + ' FIT' : ''}</span></div>
        <div class="mode-body"><table>
          <tr><td>对象</td><td>${m.obj}</td></tr>
          <tr><td>现象</td><td>${m.symptom}</td></tr>
          <tr><td>直接影响</td><td>${m.effect}</td></tr>
          ${m.layer === 'compute' || m.layer === 'network' || m.id === 'SW-hard' ? `<tr><td>性质</td><td>${m.persist === 'transient' ? '瞬态（重试后可能不再复现）' : '持续（硬件已坏）'}${m.type === 'hard' && ['core', 'npu', 'node', 'opt', 'l1', 'rack', 'job'].includes(m.at) ? ` · 适用：${[m.replay && '重执行', m.process && '进程重调度', m.elastic && '弹性恢复'].filter(Boolean).join('、') || '只能回滚或倒换'}` : ''}</td></tr>` : ''}
          <tr><td>FIT</td><td>${m.fit ? `${m.fit.toFixed(1)}（每卡等效，ReMAP 万卡基线）` : m.src ? `没有数据（${m.src}，官方没有给失效率）` : 'ReMAP 未给出'}</td></tr>
        </table><div class="mode-act"><button class="danger">注入</button></div></div>`);
      row.querySelector('.mode-head').onclick = () => { openMode = openMode === m.id ? null : m.id; box.querySelectorAll('.mode').forEach((x) => x.classList.toggle('open', x === row && openMode === m.id)); };
      row.querySelector('.danger').onclick = () => doInject(m);
      box.appendChild(row);
    }
  }
  box.appendChild(el('div', 'lib-group', '组合注入<small>同时注入多个故障</small>'));
  for (const p of GEN === 'gen2' ? PRESETS_GEN2 : PRESETS) {
    const b = el('button', 'preset', p.title);
    b.onclick = () => { sim.runPreset(p); setPaused(false); follow = true; focusKey = ''; twin.select(null); if (libTab) openLib(libTab); if (p.pod) twin.focusPod(p.pod, true); else twin.overview(); refresh(); };
    box.appendChild(b);
  }
}
$('#btn-random').onclick = () => { const r = sim.injectRandom(); if (r) { setPaused(false); follow = true; focusKey = ''; twin.select(r.path); if (libTab) openLib(libTab); } };
$('#chk-random').onchange = (e) => { randomOn = e.target.checked; randomAcc = 0; };

// ---------- 可靠性机制库 ----------
const mechRows = {};
function buildMechLib() {
  const box = $('#mech-list'); box.innerHTML = '';
  for (const C of MCLASS) {
    const list = MECHANISMS.filter((m) => m.cls === C.id);
    box.appendChild(el('div', 'lib-group', `${C.name}<small>${C.note}</small>`));
    for (const m of list) {
      const par = [];
      if (m.p != null) par.push(`${m.cls === 'detect' ? '检出率' : '成功率'} ${pct(m.p)}`);
      if (m.real != null) par.push(`耗时 ${fmtReal(m.real)}`);
      const row = el('div', 'mech', `<div class="mech-head">${m.toggle ? `<label class="sw"><input type="checkbox"><i></i></label>` : '<i class="fixed">固有</i>'}<b>${m.name}</b><span class="stat"></span></div>
        <p>${m.desc}</p><p class="par">${par.join(' · ')}${m.src ? `${par.length ? ' · ' : ''}${m.src}` : ''}</p>`);
      if (m.toggle) {
        const cb = row.querySelector('input'); cb.checked = sim.mech[m.id];
        cb.onchange = () => { sim.mech[m.id] = cb.checked; row.classList.toggle('off', !cb.checked); };
        row.classList.toggle('off', !cb.checked);
      }
      mechRows[m.id] = row; box.appendChild(row);
    }
  }
}
function updateMechLib() {
  for (const m of MECHANISMS) {
    const s = sim.mstat[m.id], e = mechRows[m.id].querySelector('.stat');
    e.textContent = s ? (s.ok === s.n ? `触发 ${s.n} 次` : `触发 ${s.n} 次 · 成功 ${s.ok}`) : '';
    mechRows[m.id].classList.toggle('hit', !!s);
  }
}

// ---------- 业务列表 ----------
const jobRows = {};
function buildJobs() {
  const box = $('#job-list'); box.innerHTML = '';
  for (const [kind, title] of [['train', '同步训练任务'], ['infer', '在线推理服务']]) {
    box.appendChild(el('div', 'lib-group', `${title}<small>${sim.jobs.filter((j) => j.kind === kind).length} 个</small>`));
    for (const j of sim.jobs.filter((x) => x.kind === kind)) {
      const row = el('button', 'job', '<b></b><i></i><span class="a"></span><span class="b"></span>');
      row.firstChild.textContent = `${j.name}`; row.children[1].textContent = `P${j.prio}`;
      row.onclick = () => { userMoved(); const cur = sim.jobs.find((x) => x.id === j.id); twin.select(j.id); twin.focusSn(cur.sn); };
      jobRows[j.id] = row; box.appendChild(row);
    }
  }
}
function updateJobs() {
  for (const j of sim.jobs) {
    const r = jobRows[j.id]; if (!r) continue;
    r.dataset.st = j.status; r.classList.toggle('sel', selected === j.id);
    r.children[2].textContent = `${j.sn} · ${j.inc ? j.inc.cur.name : JOB_STATE[j.state]}`;
    r.children[3].textContent = j.kind === 'train' ? `step ${num(Math.floor(j.step))}${j.speed > 0.05 && j.speed < 0.97 ? ` · 每 step ${(STEP_SEC / j.speed).toFixed(1)} 秒` : ''}` : `P99 ${Math.round(j.latency)}ms`;
  }
}
function refreshLib(force) {
  if (!libTab) return;
  if (libTab === 'fault') renderCtx(); else if (libTab === 'mech') updateMechLib(); else updateJobs();
  if (force) $('#lib .drawer-body').scrollTop = 0;
}
buildFaultLib(); buildMechLib(); buildJobs();



// ---------- 显示选项 ----------
for (const [key, name] of [['business', '业务'], ['compute', '计算'], ['power', '供电'], ['cooling', '冷却']]) {
  const b = el('button', 'chip on', name);
  b.onclick = () => { b.classList.toggle('on'); twin.setLayer(key, b.classList.contains('on')); };
  $('#layers').appendChild(b);
}
const seg = (sel, fn) => $(sel).querySelectorAll('button').forEach((b) => (b.onclick = () => {
  $(sel).querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); fn(b.dataset.v);
}));
seg('#viewmode', (v) => (twin.viewMode = v));
seg('#speed', (v) => (speed = +v));
seg('#quality', (v) => twin.setQuality(v));
// 真实素材：换上了哪些、来源是什么、哪些有问题
twin.onAssets = (a) => {
  const box = $('#assets-info'); box.textContent = '';
  if (a.state === 'offline') { box.textContent = '资产服务没有启动（npm run assets），现在全部是代码生成的外形和贴图。'; return; }
  if (a.state === 'empty' && !a.problems.length) { box.textContent = '资产清单是空的，现在全部是代码生成的外形和贴图。'; return; }
  for (const u of a.used) { const d = el('div', '', ''); d.appendChild(el('b', '', u.what)); d.appendChild(document.createTextNode('：' + u.source)); box.appendChild(d); }
  for (const p of a.problems) box.appendChild(el('div', 'bad', '未换上 · ' + p));
  box.appendChild(el('div', '', '设备（机柜、水力模块、UPS…）和楼体仍是代码生成的外形，除非上面列出了对应的模型。'));
};
if (twin.assets.state !== 'loading') twin.onAssets(twin.assets);
const setPaused = (p) => { paused = p; $('#btn-pause').textContent = p ? '继续' : '暂停'; };
const togglePause = () => setPaused(!paused);
$('#btn-pause').onclick = togglePause;
$('#btn-reset').onclick = () => {
  follow = true; focusKey = '';
  sim.reset(); setPaused(false); twin.select(null); twin.setStory(null); twin.overview();
  $('#story').classList.add('hidden');
};
$('#btn-step').onclick = () => { stepMode = !stepMode; $('#btn-step').classList.toggle('on', stepMode); };
$('#btn-log').onclick = () => { const h = $('#events').classList.toggle('hidden'); $('#btn-log').textContent = h ? '全部事件' : '收起事件'; if (!h) $('#events').scrollTop = 1e6; };
// 管线和粒子的颜色（和 3D 里用的是同一组常量）
$('#legend-lines').innerHTML = [[C_FEED_A, 'A 路供电'], [C_FEED_B, 'B 路供电'], [C_SRC, '市电 / 柴发来的中压'], [C_SUPPLY, '冷冻水 / 冷却液 供'], [C_RETURN, '回水 / 回液'], [C_CW, '冷却水（去冷却塔）'], [0xff9a2e, '光纤 / 数据']]
  .map(([c, t]) => `<span><i style="background:${hex(c)}"></i>${t}</span>`).join('');
$('#legend').innerHTML = Object.entries(STATUS_TEXT).map(([k, v]) => `<span><i style="background:${hex(STATUS_COLOR[k])}"></i>${v}</span>`).join('');

// ---------- 指标曲线：园区总览 + 当前 POD ----------
const charts = [];
const mk = (parent, cfg) => { const c = new Chart(typeof parent === 'string' ? $(parent) : parent, cfg); charts.push(c); return c; };
mk('#charts-global', { title: 'IT 负载', unit: 'MW', min: 0, max: 160, digits: 1, series: [{ key: 'it', label: '总功率' }] });

const group = (title) => $('#charts-pod').appendChild(el('h5', '', title));
// UPS 曲线：供电按超节点分，一个 POD 有 4 个供电单元 × A、B 两侧 = 8 条线。传 POD 编号画 8 条（同一个超节点同色，B 侧虚线），传超节点编号（如 '1-2'）只画这个超节点的 A、B 两条
const SN_COLORS = ['#2b7fd9', '#d98613', '#8a5cd6', '#2f9e5b', '#c2417a', '#14a3a8', '#7a6a1d', '#5b6b7a', '#e0563a', '#3d55c4', '#8bab2a', '#a34ec2', '#2d8a8a'];   // 图纸布局一个象限 13 个超节点，每个一种颜色
const AB = (prefix) => (key) => {
  const [p, k] = String(key).split('-');
  if (k) return ['A', 'B'].map((s) => ({ key: `${prefix}_ups_${p}_${k}_${s}`, label: `UPS-${s}` }));
  return Array.from({ length: SN_PER_POD }, (_, i) => ['A', 'B'].map((s) => ({ key: `${prefix}_ups_${p}_${i + 1}_${s}`, label: `${i + 1}${s}`, color: SN_COLORS[i % SN_COLORS.length], dash: s === 'B' }))).flat();
};
const upsScope = (key) => (String(key).includes('-') ? `超节点 ${key}` : zoneName(key));
const SN = (prefix) => (p) => Array.from({ length: SN_PER_POD }, (_, i) => ({ key: `${prefix}_${p}-${i + 1}`, label: `${p}-${i + 1}` }));
const podCharts = [];
const addPod = (cfg, series) => podCharts.push({ chart: mk('#charts-pod', { ...cfg, series: series(curPod) }), series });
group('计算（按超节点）');
addPod({ title: 'NPU 频率', unit: '% 额定', min: 0, max: 100 }, SN('freq'));
addPod({ title: 'NPU 最高结温', unit: '°C', min: 30, max: 90, ref: { v: 85, label: '降频阈值 85°C' } }, SN('temp'));
group('供电');
addPod({ title: `UPS 输出电压（${SN_PER_POD} 个超节点 × A/B）`, unit: 'V', min: 0, max: 400 }, AB('v'));
addPod({ title: 'UPS 负载率', unit: '%', min: 0, max: 100, ref: { v: 100, label: '额定容量' } }, AB('load'));
addPod({ title: GEN === 'gen2' ? 'BBU 电量' : '电池 SOC', unit: '%', min: 0, max: 100 }, AB('soc'));
group('冷却');
addPod({ title: '一次侧供水温度', unit: '°C', min: 20, max: 40, digits: 1 }, (p) => [{ key: 'tfws_' + p, label: '供水' }]);
addPod({ title: 'TMU（CDU）二次侧流量', unit: '%', min: 0, max: 100 }, SN('flow'));

// ---------- 本次故障影响（抽屉内）----------
const sec = (v) => `${v.toFixed(1)} s`;
function updateImpact() {
  const ep = sim.ep;
  $('#impact-wrap').classList.toggle('hidden', ep.state === 'none');
  if (ep.state === 'none') return;
  const rows = [
    ['故障点', ep.faults.join('、')],
    ['影响范围', `${ep.pods.size}/${PODS.length} 个 ${ZONE_WORD} · ${ep.sns.size}/${sim.snList.length} 个超节点 · ${ep.jobs.size}/${sim.jobs.length} 个业务`],
    ['业务降级时长', ep.hit ? sec(ep.degr) : '无影响'],
    ['业务恢复用时', !ep.hit ? '—' : ep.svcRec != null ? sec(ep.svcRec) : '恢复中…'],
    ['冗余', ep.redRec != null ? `已恢复，用时 ${sec(ep.redRec)}` : ep.state === 'contained' ? '降级运行，故障件待更换' : '处置中…'],
    ['算力损失', `${ep.lost.toFixed(1)} 超节点·秒`],
  ];
  $('#impact').innerHTML = `<table>${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>`;
}

// ---------- 故障过程：分步说明 ----------
// 每一步都来自仿真里实际发生的事（故障、被触发的机制、恢复阶梯的每一级），按发生顺序逐个出现，不预告后面会发生什么。
// "逐步讲解"打开时，每出现一步仿真就定格几秒；3D 镜头和高亮跟着当前这一步走，当前步骤下面显示它对应的那一张曲线。
// 只讲主线：同一件事的几条记录并成一步（故障 + 保护隔离 + 监控告警；接管 + 过载），带 hide 的记录只进"全部事件"。
const CLS_COLOR = { fault: '#d93a3a', detect: '#8a5cd6', protect: '#2b7fd9', degrade: '#d98613', impact: '#d98613', recover: '#2b7fd9', result: '#2f9e5b' };
// 这一步所用机制的参数（来源、成功率、真实耗时）
function parOf(mech) {
  const m = MECH[mech]; if (!m) return '';
  const src = m.src || '本仿真模型', F = sim.mech['C-FAST'] ? MECH['C-FAST'] : null, C = MECH['C-CKPT'], R = MECH['R-CKPT'];
  if (mech === 'R-CKPT') {
    const load = F ? F.restore : R.real, every = F ? F.real : C.real;
    return `${F ? `${F.src}（CKPT 回滚优化已打开）` : src}：保存间隔 ${fmtReal(every)}，平均重算 ${fmtReal(every / 2)}；加载 ${fmtReal(load)}；成功率 ${pct(R.p)}`;
  }
  if (mech === 'R-MIGRATE') return '';
  if (mech === 'P-PSU') return '本仿真模型：UPS 短时过载 125% 以内 10 分钟，150% 以内 1 分钟';
  const a = [];
  if (m.p != null && m.p < 1) a.push(`${m.cls === 'detect' ? '检出率' : '成功率'} ${pct(m.p)}`);
  if (m.real != null) a.push(`真实耗时约 ${fmtReal(m.real)}`);
  return a.length ? `${src}：${a.join('，')}` : '';
}

const STEP_DWELL = 4.5;   // 每一步出现后至少停留的时间（秒，1× 速度）
let steps = [], shown = [], stepSig = '', storyKey = '', storyClock = 0, nextReveal = 0, stepMode = true, drawnSig = '', focusKey = '', pSnap = null, openId = null, stepChart = null;
const shownIds = new Set(), stepSeen = new Set();
const locate = (comp) => { userMoved(); twin.select(comp); twin.focus(comp, true); };
// 每一步对应哪张曲线：讲供电的看 UPS，讲降频的看 NPU 频率，讲训练变慢的看 step 耗时，聚类判定看每张 NPU 的频率分布。训练任务从变慢到恢复一直看每个 step 的耗时（不显示吞吐量）
function chartIdOf(s) {
  const p = sim.ep.pod || curPod, base = String(s.comp ?? '').split('/')[0], c = sim.comps[base];
  const job = sim.jobs.find((j) => j.id === (s.job || base)), pp = (c && c.pod) || p;
  const prog = (j) => (j ? (j.kind === 'train' ? 'stime:' : 'lat:') + j.id : null);
  if (s.cls === 'result') return prog(job);
  if (s.cluster) return 'cluster:' + s.id;
  if (s.mech === 'D-DEGR' && s.sn) return 'freq:' + s.sn;
  if (job && s.mech === 'D-SLA' && job.kind === 'train') return 'stime:' + job.id;   // 训练变慢：直接看每个 step 的耗时
  if (job && s.mech === 'D-HARD' && job.kind === 'train' && s.id[0] === 'e') return 'steps:' + job.id;   // 整个超节点掉电：监控上看到的是 step 数不再增长
  if (job) return prog(job);
  if (s.cls === 'fault') {
    if (!c) return null;
    // 象限一级的曲线有 13 × 2 条线，故障过程里只挑一个有代表性的超节点：中压组取这一组的第一个，园区级的取 1 号
    const one = (x) => (LAYOUT === 'wuhu' && !String(x).includes('-') ? `${x}-1` : x);
    if (['mvf', 'mvb', 'mvt'].includes(c.type)) { const g = sim.pods[c.pod]?.mvGroups?.[c.g - 1]; return 'volt:' + (g ? `${c.pod}-${g.k0}` : one(pp)); }
    if (c.type === 'bat') return 'soc:' + (c.sn || one(pp));
    if (['ups', 'tx', 'utility', 'gen', 'mv', 'lvt', 'bw', 'genbus'].includes(c.type)) return 'volt:' + (c.sn || one(pp));
    if (['cups', 'water', 'fw'].includes(c.type)) return 'tfws:' + pp;   // 变压器 / UPS 故障只看它所在超节点的 A、B 两条
    if (c.type === 'chiller' || c.type === 'tower') return 'tfws:' + pp;
    if (c.type === 'cdu' || c.type === 'pump') return 'flow:' + c.sn;
    if (c.type === 'rack') return prog(sim.jobs.find((x) => x.sn === c.sn || x.from === c.sn));
    return null;
  }
  switch (s.mech) {
    case 'P-PSU': case 'P-OVL': return 'load:' + ((c && c.sn) || s.sn || pp);
    case 'P-2N': return 'soc:' + ((c && c.sn) || s.sn || pp);
    case 'P-GEN': return 'volt:' + (LAYOUT === 'wuhu' ? `${p}-1` : p);
    case 'I-PCAP': return 'freq:' + c.sn;
    case 'C-STANDBY': case 'C-TES': return 'tfws:' + pp;
    case 'C-PUMP': return 'flow:' + c.sn;
  }
  if (c && c.type === 'rack') return prog(sim.jobs.find((x) => x.sn === c.sn || x.from === c.sn));
  return null;
}
function chartDef(id) {
  const [kind, key] = id.split(':'), job = sim.jobs.find((j) => j.id === key);
  switch (kind) {
    case 'volt': return { title: `UPS 输出电压 · ${upsScope(key)}`, unit: 'V', min: 0, max: 400, series: AB('v')(key) };
    case 'load': return { title: `UPS 负载率 · ${upsScope(key)}`, unit: '% 额定', min: 0, max: 100, ref: { v: 100, label: '额定容量' }, series: AB('load')(key) };
    case 'soc': return { title: `${GEN === 'gen2' ? 'BBU 电量' : '电池 SOC'} · ${upsScope(key)}`, unit: '%', min: 0, max: 100, series: AB('soc')(key) };
    case 'freq': return { title: `NPU 频率 · 超节点 ${key}`, unit: '% 额定', min: 0, max: 100, series: [{ key: 'freq_' + key, label: 'NPU 频率' }] };
    case 'tfws': return { title: `一次侧供水温度 · ${zoneName(key)}`, unit: '°C', min: 20, max: 40, digits: 1, series: [{ key: 'tfws_' + key, label: '供水' }] };
    case 'flow': return { title: `TMU（CDU）二次侧流量 · 超节点 ${key}`, unit: '%', min: 0, max: 100, series: [{ key: 'flow_' + key, label: '流量' }] };
    // 每个 step 的耗时：降频后从 1.0 秒涨到 1.4 秒左右；加载检查点期间任务停着、没有 step，曲线断开；重算期间耗时是正常的，但算的是回滚丢掉的旧进度（图上用底色标出来）。
    // 不画累计进度，是因为横轴按阶段分段缩放以后，累计曲线的斜率在各段之间不能直接比
    case 'stime': return job && { title: `每个 step 的耗时 · ${job.name}`, unit: '秒', min: STEP_SEC * 0.9, max: STEP_SEC * 1.5, digits: 1, series: [{ key: 'stime_' + job.id, label: 'step 耗时', color: '#d98613' }], phases: 'ph_' + job.id };
    // 已完成的 step 数：正常时每秒涨 1，任务中断后走平。只用在"训练中断"那一步，时间短，横轴不分段
    case 'steps': return job && { title: `已完成的 step 数 · ${job.name}`, unit: 'step', auto: true, span: 24, digits: 0, series: [{ key: 'prog_' + job.id, label: 'step 数', color: '#2b7fd9' }] };
    case 'cluster': { const st = steps.find((x) => x.id === id.slice(8)); return st && st.cluster && { kind: 'cluster', title: `NPU 频率聚类 · 超节点 ${st.cluster.sn}`, cluster: st.cluster }; }
    case 'lat': return job && { title: `P99 时延 · ${job.name}`, unit: 'ms', min: 0, max: 300, series: [{ key: 'lat_' + job.id, label: 'P99' }] };
  }
  return null;
}

// 仿真有新事件时重建步骤表；换了一次故障就清空面板
function syncSteps(force = false) {
  const sig = `${sim.resetCount}|${sim.events.length}|${sim.ep.state}|${sim.ep.start}|${sim.incidents.reduce((n, i) => n + i.steps.length, 0)}`;
  if (!force && sig === stepSig) return false;
  stepSig = sig;
  const key = `${sim.resetCount}|${sim.ep.start}`;
  if (key !== storyKey) {
    storyKey = key; shown = []; shownIds.clear(); stepSeen.clear(); focusKey = ''; drawnSig = ''; nextReveal = 0; pSnap = null; openId = null; stepChart = null;
    twin.setStory(null);
  }
  steps = buildSteps(sim);
  for (const s of steps) s.chart = chartIdOf(s);
  const last = steps[steps.length - 1];
  if (last && last.cls === 'result' && !last.chart && steps.length > 1) last.chart = steps[0].chart;   // 业务无感的故障：结果沿用故障那一步的曲线
  if (shownIds.has('result') && !steps.some((s) => s.id === 'result')) { shownIds.delete('result'); shown = shown.filter((x) => x !== 'result'); }
  return true;
}
const pendingStep = () => steps.find((s) => !shownIds.has(s.id));
// 这一步在 3D 里对应什么：当前对象，以及倒换的源 / 目标超节点和业务（一旦出现就一直带着）
function storyOf(s) {
  const prev = twin.story || {}, job = sim.jobs.find((j) => j.id === (s.job || s.comp));
  return { id: s.cls === 'result' ? null : s.comp, from: s.from || prev.from, to: s.to || prev.to, job: s.from && s.to && job ? job.id : prev.job };
}

// 镜头跟到这一步的位置。同一处的连续几步不重复移动；用户自己动过镜头后不再跟（点步骤可以手动定位）
function focusStep(s, force = false) {
  const comp = String(s.comp ?? ''), base = comp.split('/')[0], c = sim.comps[base], job = sim.jobs.find((j) => j.id === comp);
  let key = '', go = null;
  if (s.from && s.to) { key = `mig|${s.from}>${s.to}`; go = () => twin.frameSns([s.from, s.to]); }
  else if (job) { const sn = s.sn || job.sn; key = `sn|${sn}`; go = () => twin.focusSn(sn); }
  else if (c && c.type === 'rack') {
    if (view.level === 'rack' && view.rack === base) return;   // 已经在这个机柜内部
    key = `sn|${c.sn}`; go = () => twin.focusSn(c.sn);
  } else if (c) { key = c.layer === 'power' && c.sn ? `pwr|${c.sn}` : c.sn ? `sn|${c.sn}` : c.pod ? `fac|${c.pod}|${c.type}` : `campus|${c.type}`; go = () => twin.focus(comp); }   // 变压器 / UPS 挂在超节点下，但设备在 3F：同一个供电单元的连续几步不重复移动镜头
  if (!go || (!force && (!follow || key === focusKey))) return;
  focusKey = key; go();
}
function revealStep() {
  const s = pendingStep(); if (!s) return;
  shown.push(s.id); shownIds.add(s.id); openId = null;
  nextReveal = storyClock + STEP_DWELL;
  twin.setStory(storyOf(s));
  focusStep(s);
  uiAcc = 1;
}

// 步骤列表：展开的只有一步（默认是当前这一步，点别的步骤可以回看），展开的那一步下面是它对应的曲线；其余各步只留标题和结果
function renderSteps(list) {
  const cur = list[list.length - 1], open = list.find((s) => s.id === openId) || cur;
  const sig = list.map((s) => `${s.id}${s.st}${s.res || ''}`).join('|') + '#' + (open ? open.id : '');
  if (sig === drawnSig) return open;
  const grew = list.some((s) => !stepSeen.has(s.id));
  drawnSig = sig;
  const box = $('#steps'); box.innerHTML = '';
  list.forEach((s, i) => {
    const li = el('li', 'step' + (s === cur ? ' cur' : '') + (s === open ? ' open' : ''), '<i></i><div class="step-head"><small></small><b></b><em></em></div>');
    li.dataset.c = s.cls; li.dataset.st = s.st; if (s.bad) li.dataset.bad = '1';
    li.firstChild.textContent = i + 1;
    const [sm, b, em] = li.children[1].children;
    sm.textContent = s.stage; b.textContent = s.title; em.textContent = s.st === 'run' ? '进行中' : s.st === 'fail' ? '✗ 失败' : s.st === 'ok' && s.cls !== 'result' && s.res ? '✓' : '';
    if (s === open) {
      const add = (cls, text) => { const p = el('p', cls); p.textContent = text; li.appendChild(p); };
      if (s.desc) add('desc', s.desc);
      if (s.res) add('res', `${s.st === 'fail' || s.bad ? '✗' : '✓'} ${s.res}`);   // bad = 这一步里的保护动作没有成功（例如转旁路失败）
      const par = s.cls === 'impact' ? '' : parOf(s.mech);
      if (par) add('par', par);
      li.appendChild(el('div', 'step-chart'));
    }
    if (!stepSeen.has(s.id)) { stepSeen.add(s.id); if (!document.hidden) li.classList.add('new'); }
    li.title = s === open ? '点击定位到这一步的位置' : '点击展开这一步，并定位到它的位置';
    li.onclick = () => { userMoved(); openId = s.id; drawnSig = ''; if (s.comp != null) { twin.setStory(storyOf(s)); focusStep(s, true); } uiAcc = 1; };
    box.appendChild(li);
  });
  if (grew) box.scrollTop = box.scrollHeight;
  return open;
}

// 曲线：只显示展开那一步对应的一张。横轴是注入后的时间，曲线上的圆点编号是用到这张曲线的步骤
function renderStepChart(list, open) {
  const ep = sim.ep, host = $('#steps .step-chart');
  if (!open || !open.chart || !host) { stepChart = null; return; }
  if (!stepChart || stepChart.id !== open.chart) {
    const def = chartDef(open.chart);
    if (!def) { stepChart = null; return; }
    stepChart = { id: open.chart, def, chart: def.kind === 'cluster' ? new ClusterChart(host, def) : new Chart(host, { ...def, legend: 'short' }) }; pSnap = null;
  } else if (stepChart.chart.el.parentNode !== host) host.appendChild(stepChart.chart.el);
  if (stepChart.def.kind === 'cluster') { stepChart.chart.draw(); return; }   // 聚类图是判定那一刻的快照，不随时间变
  // 处置完成几秒后把这段曲线定格，便于对照；再次注入时重新开始
  let hist = sim.hist, end = sim.t;
  const done = ep.state === 'recovered' || ep.state === 'contained', doneT = ep.state === 'recovered' && ep.conRec == null ? ep.redRec : ep.conRec ?? ep.redRec;
  if (done && !pendingStep()) {
    if (!pSnap && sim.t > ep.start + doneT + 6) pSnap = { end: sim.t, t: hist.t.slice(), data: Object.fromEntries(Object.entries(hist.data).filter(([k]) => /^(v|load|soc)_ups_/.test(k) || /^(freq|flow|tfws|thr|step|ideal|prog|stime|lat|ph)_/.test(k)).map(([k, v]) => [k, v.slice()])) };
    if (pSnap) { hist = pSnap; end = pSnap.end; }
  } else pSnap = null;
  // 每一步只看它自己那一段：从注入前几秒到下一步开始（当前步骤、最后一步看到此刻）。这样降频后变慢的那一段不会被后面长时间的停顿压扁
  const next = list[list.indexOf(open) + 1];
  let t1 = Math.max(ep.start + 5, end + 1);
  if (next) t1 = Math.min(t1, Math.max(next.t, open.t1 ?? 0, open.t) + 1);
  const t0 = Math.max(ep.start - Math.max(3, (t1 - ep.start) * 0.04), hist.t[0] || 0);
  const pins = list.map((s, i) => ({ s, n: i + 1 })).filter((x) => x.s.chart === open.chart && x.s.t <= t1).map((x) => ({ t: x.s.t, n: x.n, color: CLS_COLOR[x.s.cls], cur: x.s === open }));
  // 训练任务的曲线：各阶段时长差得多时（30 秒的降速和十几分钟的恢复），横轴按阶段分段缩放
  const segs = stepChart.def.phases ? phaseSegs(hist, stepChart.def.phases, t0, t1) : null;
  stepChart.chart.draw(hist, { t0, t1, zero: ep.start, pins, segs });
}

let evShown = 0, evReset = -1;
function updateStory() {
  const box = $('#events');
  if (evReset !== sim.resetCount || sim.events.length < evShown) { evReset = sim.resetCount; evShown = 0; box.innerHTML = ''; }
  for (; evShown < sim.events.length; evShown++) {
    const e = sim.events[evShown];
    const row = el('div', 'ev', `<time>T+${e.t.toFixed(1)}s</time><i></i><span></span>`); row.dataset.p = e.phase;
    row.lastChild.textContent = e.msg; row.title = '点击定位到相关设备';
    row.onclick = () => locate(e.comp);
    box.appendChild(row);
    if (!box.classList.contains('hidden')) box.scrollTop = box.scrollHeight;
  }
  if (!sim.events.length) { $('#story').classList.add('hidden'); return; }
  $('#story').classList.remove('hidden');
  syncSteps();
  const ep = sim.ep, hurt = ep.hit && ep.svcRec == null;
  $('#story-title').textContent = ep.faults.length ? (ep.faults.length > 1 ? `${ep.faults.length} 个故障：${ep.faults[ep.faults.length - 1]} 等` : ep.faults[0]) : '等待注入';
  const pill = $('#story-state');
  const fs0 = steps.filter((x) => x.cls === 'fault'), onlyUtility = fs0.length > 0 && fs0.every((x) => (sim.comps[String(x.comp).split('/')[0]] || {}).type === 'utility');   // 市电中断没有"故障件"可隔离
  const [st, text] = ep.state === 'none' ? ['standby', '即将注入'] : ep.state === 'recovered' ? ['ok', '已完全恢复'] : ep.state === 'contained' ? ['ok', `${ep.hit ? '业务已恢复' : '业务无感'} · ${onlyUtility ? '由柴发供电' : '故障件已隔离'}`] : hurt ? ['fault', '业务受影响'] : ['warn', ep.hit ? '业务已恢复 · 冗余未恢复' : '业务无感 · 冗余降级'];
  pill.dataset.st = st; pill.textContent = text;
  const byId = new Map(steps.map((s) => [s.id, s])), list = shown.map((id) => byId.get(id)).filter(Boolean);
  renderStepChart(list, renderSteps(list));
}

// ---------- 选中对象（设备 / 机柜内单元 / 业务）----------
twin.onSelect = (id) => {
  selected = id;
  const p = id && sim.podOf(id);
  if (p) setPod(p);
  renderInspector(true);
  if (libTab === 'fault') renderCtx();
};
// 这个对象上可以注入哪些故障模式
function modesFor(d, id) {
  if (d.type === 'job') return [];
  if (d.type === 'unit') return FAULT_MODES.filter((m) => m.at === d.at || (d.at === 'npu' && m.at === 'job') || (d.at === 'npu' && m.at === 'core') || (d.at === 'node' && (m.at === 'npu' || m.at === 'core')));
  const c = sim.comps[id];
  if (c.type === 'rack') return FAULT_MODES.filter((m) => ['rack', 'psu', 'opt', 'l1', 'sfu', 'node', 'npu', 'core'].includes(m.at));
  if (c.type === 'ic') return FAULT_MODES.filter((m) => m.at === 'ic' || m.at === 'l2');
  return FAULT_MODES.filter((m) => m.at === c.type);
}
let jobCharts = [];
function renderInspector(rebuild) {
  const box = $('#inspector');
  const d = selected && sim.describe(selected);
  box.classList.toggle('hidden', !d);
  if (!d) { box.dataset.id = ''; return; }
  const isRack = d.type === 'rack';
  if (rebuild || box.dataset.id !== String(selected)) {
    box.dataset.id = selected;
    charts.splice(0, charts.length, ...charts.filter((c) => !jobCharts.includes(c))); jobCharts = [];
    box.innerHTML = `<div class="insp-head"><b></b><i class="pill"></i><button class="x" title="关闭">×</button></div><table></table>`
      + (isRack ? `<div class="npu-title">NPU 状态（8 节点 × 8 卡，最上面一行是最高的节点）</div><div class="npugrid">${'<i></i>'.repeat(64)}</div>` : '')
      + (d.type === 'job' ? `<div class="npu-title">${d.kind === 'train' ? '参与训练的节点（16 柜 × 8 节点，每格 8 rank）' : '副本组（16 柜 × 8 节点）'}</div><div class="dpgrid">${'<i></i>'.repeat(128)}</div><div class="jobcharts"></div><div class="ladder"></div>` : '')
      + '<div class="insp-actions"></div><div class="insp-modes"></div>';
    box.querySelector('.x').onclick = () => twin.select(null);
    if (d.type === 'job') {
      const jc = box.querySelector('.jobcharts');
      const add = (cfg) => { const c = mk(jc, cfg); jobCharts.push(c); };
      if (d.kind === 'train') {
        add({ title: 'loss', unit: '', min: 1.5, max: 8, digits: 2, series: [{ key: 'loss_' + selected, label: '训练 loss' }] });
        add({ title: '训练进度', unit: 'step', auto: true, digits: 0, series: [{ key: 'step_' + selected, label: 'step' }] });
      } else {
        add({ title: 'P99 时延', unit: 'ms', min: 0, max: 300, digits: 0, series: [{ key: 'lat_' + selected, label: 'P99' }] });
        add({ title: '请求错误率', unit: '%', min: 0, max: 5, digits: 1, series: [{ key: 'err_' + selected, label: '错误率' }] });
      }
    }
    // 可注入的故障模式
    const ms = modesFor(d, selected), mb = box.querySelector('.insp-modes');
    if (ms.length) {
      mb.appendChild(el('div', 'npu-title', '在这里注入故障'));
      for (const m of ms) {
        const b = el('button', 'mbtn', `<i class="ft" data-t="${m.type}">${FTYPE[m.type]}</i>${m.name}`); b.title = `${m.symptom}\n${m.effect}`;
        b.onclick = () => doInject(m, d.type === 'unit' ? d.path : selected);
        mb.appendChild(b);
      }
    }
  }
  box.querySelector('b').textContent = d.name;
  const pill = box.querySelector('.pill'); pill.textContent = STATUS_TEXT[d.status] || d.status; pill.dataset.st = d.status;
  box.querySelector('table').innerHTML = d.rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');
  const grid = box.querySelector('.npugrid');
  if (grid) {
    const nodes = sim.rackUnits(sim.comps[selected]);
    for (let n = 0; n < 8; n++) for (let i = 0; i < 8; i++) grid.children[(7 - n) * 8 + i].dataset.st = nodes[n].iso && nodes[n].npu[i].st !== 'fault' ? 'iso' : nodes[n].npu[i].st;
  }
  const dp = box.querySelector('.dpgrid');
  if (dp) {
    const j = sim.jobs.find((x) => x.id === selected), sn = sim.sns[j.sn], bad = new Map();
    for (const r of sn.racks) for (const uf of r.uf) if (!uf.cleared && (uf.mode.type === 'hard' || uf.detected)) for (const nd of uf.nodes) bad.set(nd, uf.mode.type);
    sn.racks.forEach((r, ri) => { for (let n = 0; n < 8; n++) { const nd = ri * 8 + n, alive = r.powered && !r.fault && !r.off; dp.children[n * 16 + ri].dataset.st = !alive ? 'off' : bad.has(nd) && !sn.iso.has(nd) ? (bad.get(nd) === 'hard' ? 'fault' : 'slow') : sn.iso.has(nd) ? 'iso' : r.limit < 0.97 ? 'warn' : 'ok'; } });
    // 这个业务最近一次故障实际走过的恢复阶梯
    const inc = j.inc || [...sim.incidents].reverse().find((x) => x.job === j.id), lad = box.querySelector('.ladder');
    lad.innerHTML = inc ? `<div class="npu-title">${j.inc ? '正在处理' : '最近一次故障'}：${inc.where} · ${inc.mode.name}</div>` + inc.steps.map((s) => `<span data-ok="${s.ok == null ? 'run' : s.ok ? 'ok' : 'fail'}">${s.name} ${s.ok == null ? '…' : s.ok ? '✓' : '✗'}${s.t1 != null ? ` ${(s.t1 - s.t0).toFixed(1)}s` : ''}</span>`).join('<u>→</u>') + (inc.end ? `<p>${inc.outcome}，停顿 ${(inc.end - inc.t0).toFixed(1)}s${inc.kind === 'train' ? `，回滚 ${inc.lost} step` : ''}</p>` : '') : '';
  }
  const act = box.querySelector('.insp-actions'), inside = d.type !== 'unit' && d.type !== 'job' && twin.canEnter(selected) && view.rack !== selected, faulty = d.type !== 'job' && sim.hasFault(selected), key = `${faulty}|${inside}|${d.type}`;
  if (act.dataset.key !== key) {
    act.dataset.key = key; act.innerHTML = '';
    const btn = (text, cls, fn) => { const b = el('button', cls, text); b.onclick = fn; act.appendChild(b); };
    if (inside) btn('查看内部', 'primary', () => { userMoved(); twin.enter(selected); });
    if (d.type !== 'job' && !isRack && d.type !== 'unit' && d.injectable && !faulty && modeOf(d.type)) btn('注入故障', 'danger', () => doInject(MODE[modeOf(d.type)], selected));
    if (faulty) btn('修复', '', () => { sim.repair(selected); renderInspector(); });
    btn('定位', '', () => { userMoved(); twin.focus(selected, true); });
    // 设施设备和机柜：跳到 2D 系统图上的同一台设备，看它的上下游
    if (d.layer === 'cooling' || isRack || d.type === 'ic') btn('冷却系统图', '', () => openPlant('cooling', selected));
    if (d.layer === 'power' || isRack || d.type === 'ic') btn('供电单线图', '', () => openPlant('power', selected));
  }
}

// ---------- 主循环 ----------
function refresh() {
  updateKpis(); updateNav(); updateStory(); updateScale(); renderInspector(false); refreshLib(false);
  // 右侧的过程面板占掉一部分画面：3D 的画面中心相应移开。总览上字在左边和下边，画面中心挪到右上
  if (curView === 'portal') twin.setInset(innerHeight * 0.2, -innerWidth * 0.3);
  else twin.setInset(0, $('#story').classList.contains('hidden') ? 0 : $('#story').offsetWidth + 10);
  const open = $('#drawer').classList.contains('open');
  if (open) updateImpact();
  for (const c of charts) if (open || jobCharts.includes(c)) c.draw(sim.hist);
}
twin.onView(twin.view);
let last = performance.now(), uiAcc = 1;
// 回放倍率：仿真里走过的时间 ÷ 现实时间。没有新事件时每秒乘 PB_GROW，上限 PB_MAX（2 小时的等待约十几秒带过）
const PB_GROW = 3, PB_MAX = 900;
let pbRate = 1;
const fmtClock = (s) => (s < 60 ? `${s.toFixed(s < 10 ? 1 : 0)} 秒` : s < 3600 ? `${Math.floor(s / 60)} 分 ${String(Math.floor(s % 60)).padStart(2, '0')} 秒` : `${Math.floor(s / 3600)} 小时 ${String(Math.floor((s % 3600) / 60)).padStart(2, '0')} 分`);
const dwellBar = $('#dwell i');
// 推进一小段时间：有还没讲到的步骤时仿真定格，等上一步停留够了再讲下一步；没有时仿真正常往前走
function tick(real) {
  if (!paused) {
    storyClock += real * speed;
    syncSteps();
    if (!stepMode) while (pendingStep()) revealStep();
    else if (pendingStep() && storyClock >= nextReveal) revealStep();
    if (!pendingStep()) {
      // 回放：一出现新事件就按真实速度走，让人看清；之后没有新事件就逐步加快，把等待（加载检查点、现场更换）带过去
      const active = sim.ep.state === 'ongoing' || (sim.ep.state === 'contained' && sim.on('M-REPAIR'));
      if (!active) pbRate = 1;
      const n0 = sim.events.length;
      sim.advance(real * speed * pbRate, true);
      pbRate = sim.events.length > n0 || !active ? 1 : Math.min(PB_MAX, pbRate * Math.pow(PB_GROW, real));
      if (stepMode) syncSteps();
      if (randomOn) { randomAcc += real * speed; if (randomAcc > 9) { randomAcc = 0; sim.injectRandom(); } }
    }
    const k = stepMode && pendingStep() ? Math.max(0, Math.min(1, (nextReveal - storyClock) / STEP_DWELL)) : 0;
    // 故障发生后过了多久（真实时间）；在快进时标出倍率，避免把快进误当成真实速度
    const ep = sim.ep, clk = ep.state === 'none' ? '' : `故障后 ${fmtClock(sim.t - ep.start)}${pbRate > 1.5 && !pendingStep() ? ` · 快进 ×${pbRate < 10 ? pbRate.toFixed(1) : Math.round(pbRate)}` : ''}`;
    if (clk !== tick.clk) { tick.clk = clk; $('#clock').textContent = clk; }
    if (k !== tick.k) { tick.k = k; dwellBar.style.transform = `scaleX(${k.toFixed(3)})`; }
  }
  twin.update(real);
}
function frame(now) {
  const real = Math.min(0.1, (now - last) / 1000); last = now;
  tick(real);
  uiAcc += real;
  if (uiAcc > 0.2) { uiAcc = 0; refresh(); }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
// 场景已经生成：先定下当前页，再让页面显形，画完头两帧后把启动画面淡出；第一次进 3D 给一条操作提示，12 秒后淡出
applyRoute(); syncBadges();
document.documentElement.classList.add('ready');
requestAnimationFrame(() => requestAnimationFrame(() => { const bt = $('#boot'); bt.classList.remove('in'); bt.classList.add('done'); syncNav(); }));
document.fonts?.ready?.then(syncNav);
{ const gd = $('#guide'); let seen = false; try { seen = !!localStorage.getItem('aidc.guide'); } catch {}
  if (gd && !seen) {
    gd.classList.remove('hidden');
    const close = () => { gd.classList.add('fade'); setTimeout(() => gd.remove(), 700); try { localStorage.setItem('aidc.guide', '1'); } catch {} };
    gd.querySelector('.x').onclick = close;
    const arm = () => { if (curView === 'twin') setTimeout(close, 12000); else addEventListener('hashchange', arm, { once: true }); };
    arm();
  } }
// 调试辅助：按固定帧长推进 sec 秒的现实时间（浏览器标签页在后台被限速时使用）。和正常运行走同一条路径，逐步讲解的定格和快进都照常生效
window.ff = (sec = 0) => { for (let i = 0, n = Math.round(sec / 0.05); i < n; i++) tick(0.05); refresh(); };
