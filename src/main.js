import './style.css';
import { Sim, PRESETS, PODS, BUILDINGS, SN_PER_POD, RACKS_PER_SN, ICS_PER_SN, NPU_PER_RACK, UPS_CAP, STATUS_TEXT } from './sim.js';
import { LAYERS, FTYPE, FAULT_MODES, MODE, MODE_OF_TYPE, MCLASS, MECHANISMS, MECH, tDemo, fmtReal } from './library.js';
import { parseUnit, JOB_STATE, NODES_PER_SN, CORES_PER_NPU } from './workload.js';
import { Twin, STATUS_COLOR } from './scene.js';
import { Chart } from './charts.js';

const $ = (s) => document.querySelector(s);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const hex = (n) => '#' + n.toString(16).padStart(6, '0');
const num = (n) => n.toLocaleString('en-US');
const mw = (kw) => (kw / 1000).toFixed(1);
const pct = (v) => `${Math.round(v * 100)}%`;

const sim = new Sim();
const twin = new Twin($('#view'), sim);
window.sim = sim; window.twin = twin; // 便于调试
// 调试辅助：按固定步长推进仿真 simSec 秒、画面 max(simSec, viewSec) 秒（浏览器标签页在后台被限速时使用）
window.ff = (simSec = 0, viewSec = 0) => {
  const n = Math.round(Math.max(simSec, viewSec) / 0.05), ns = Math.round(simSec / 0.05);
  for (let i = 0; i < n; i++) { if (i < ns) sim.step(0.05); twin.update(0.05); }
  refresh();
};

let speed = 1, paused = false, selected = null, curPod = '1', follow = true, followKey = '', randomOn = false, randomAcc = 0;
const LV = ['campus', 'building', 'pod', 'sn', 'rack'];
let view = { ...twin.view };

// ---------- 顶栏：层级路径 ----------
function renderCrumbs() {
  const v = view, idx = LV.indexOf(v.level);
  const items = [['园区', () => twin.overview()]];
  if (idx >= 1) items.push([BUILDINGS.find((b) => b.id === v.bld).name, () => twin.building(v.bld)]);
  if (idx >= 2) items.push([`POD-${v.pod}`, () => twin.focusPod(v.pod)]);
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
const N = { pod: PODS.length, sn: PODS.length * SN_PER_POD };
function scaleInfo() {
  const v = view, racks = (sns) => `${num(sns * RACKS_PER_SN)} 计算柜 + ${num(sns * ICS_PER_SN)} 互联柜`, cards = (sns) => `<em>${num(sns * RACKS_PER_SN * NPU_PER_RACK)} 张 NPU 卡</em>`;
  if (v.level === 'campus') return ['AIDC 园区', `${BUILDINGS.length} 栋机房楼 · ${N.pod} 个 POD · ${N.sn} 个超节点 · ${racks(N.sn)} · ${cards(N.sn)} · IT 负载 ${mw(sim.kpi.itPower)} MW`];
  if (v.level === 'building') {
    const b = BUILDINGS.find((x) => x.id === v.bld), p = b.pods.reduce((s, x) => s + sim.pods[x].power, 0), n = b.pods.length * SN_PER_POD;
    return [b.name, `${b.pods.length} 个 POD · ${n} 个超节点 · ${racks(n)} · ${cards(n)} · IT 负载 ${mw(p)} MW`];
  }
  const pod = sim.pods[v.pod];
  if (v.level === 'pod') return [`POD-${v.pod}`, `10MW 级独立单元 · ${SN_PER_POD} 个超节点 · ${racks(SN_PER_POD)} · ${cards(SN_PER_POD)} · 4 存储柜 · ${mw(pod.power)} MW · 供电 ${['失电', 'N（单路）', '2N'][pod.feeds]} · 冷却 ${pod.coolRed}`];
  if (v.level === 'sn') {
    const sn = sim.sns[v.sn], j = sim.jobs.find((x) => x.sn === v.sn);
    return [`超节点 ${v.sn}`, `${racks(1)} · ${cards(1)} · ${mw(sn.power)} MW · ${j ? `承载 ${j.name}（${j.kind === 'train' ? `同步训练，${(NODES_PER_SN - sn.iso.size) * 8} rank` : `在线推理，${NODES_PER_SN - sn.iso.size} 组副本`}）` : '热备'}`];
  }
  const c = sim.comps[v.rack];
  if (c.type === 'rack') {
    if (v.npu != null) return [`${c.short} · 节点 ${v.node + 1} · NPU ${v.npu + 1}`, `<em>${CORES_PER_NPU} 个 AICore</em> · 4 组 HBM · IO Die · 片内缓存 · 悬停看每个核的频率，点击可在核上注入故障`];
    if (v.node != null) return [`${c.short} · 节点 ${v.node + 1}`, `<em>8 张 NPU 卡</em>（冷板液冷）· 2 颗 CPU · 内存 · 系统盘 · 点击 NPU 可打开看到 AICore`];
    return [c.name, `8 个计算节点 × 8 卡 = <em>${NPU_PER_RACK} 张 NPU 卡</em> · ${c.power.toFixed(0)} kW · 4 块 L1 互联板 · 4 条上行光链路（2+2）· 点击节点可抽出`];
  }
  if (c.type === 'ic') return [c.name, `6 个灵衢交换框 · ${c.power.toFixed(0)} kW · 连接本超节点 ${RACKS_PER_SN} 个计算柜`];
  if (c.type === 'cdu') return [c.name, `冷量分配单元 · 板式换热器 + 双泵（N+1）· 二次侧流量 ${pct(c.flow)}`];
  if (c.type === 'ups') return [c.name, `3 × 2.4 MW 电力模块并机 · 负载 ${mw(c.load)} MW（${pct(c.load / UPS_CAP)}）· 屋面锂电备电`];
  if (c.type === 'sto') return [c.name, `12 个存储节点 × 24 块 NVMe 盘 · 存放检查点和数据集 · 本 POD 4 柜纠删码（容忍 1 柜）`];
  return [c.name, ''];
}
function updateScale() { const [t, s] = scaleInfo(); $('#scale').innerHTML = `<b>${t}</b><span>${s}</span>`; }

// ---------- 状态 + 指标抽屉 ----------
const KPIS = [
  ['it', 'IT 负载', 'MW'], ['pue', 'PUE', ''], ['sla', '业务吞吐达成', '%'], ['pod', 'POD 健康', ''],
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
  set('sla', (k.sla * 100).toFixed(1), k.sla < 0.95 ? 'fault' : k.sla < 0.995 ? 'warn' : 'ok');
  set('pod', `${k.podOk} / ${PODS.length}`, k.podOk < PODS.length ? 'warn' : 'ok');
  set('spare', `${k.spare} / ${k.spareAll}`, k.spare === 0 ? 'fault' : k.spare < k.spareAll ? 'warn' : 'ok');
  set('pred', k.powerRed, k.powerSt);
  set('cred', k.coolRed, k.coolSt);
  set('alarm', String(k.alarms), k.alarms ? 'fault' : 'ok');
  const st = $('#status'), bad = PODS.length - k.podOk;
  st.dataset.st = k.alarms ? 'fault' : bad ? 'warn' : 'ok';
  st.lastChild.textContent = k.alarms ? `${k.alarms} 项告警 · 业务吞吐 ${(k.sla * 100).toFixed(1)}%` : bad ? `冗余降级 · ${bad} 个 POD` : `运行正常 · ${mw(k.itPower)} MW · PUE ${k.pue.toFixed(2)}`;
}

const podTiles = {};
for (const b of BUILDINGS) {
  $('#podgrid').appendChild(el('div', 'bldname', b.name));
  for (const p of b.pods) {
    const t = el('button', 'podtile', p); t.title = `进入 POD-${p}`;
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
  $('#pod-title').textContent = `POD-${p}`;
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
addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { userMoved(); closePop(); twin.up(); }
  else if ((e.key === 't' || e.key === 'T') && !e.ctrlKey && !e.metaKey && !e.target.closest?.('input')) { userMoved(); twin.setTop(!twin.top); }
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
  $('#inj-ctx').innerHTML = `注入位置：<b>${sel && sel.type !== 'job' ? sel.name : ctx.rack ? sim.comps[ctx.rack].name : ctx.sn ? `超节点 ${ctx.sn}` : `POD-${ctx.pod}`}</b><span>没有指定到的层级（机柜 / 节点 / NPU / 核）随机选取。先在 3D 里选中设备或进入内部，可以精确指定。</span>`;
}
function doInject(m, target) {
  const t = target || targetFor(m);
  if (!t) return;
  setPaused(false); follow = true; followKey = '';
  const r = sim.inject(t, m.id);
  if (!r) return;
  const path = r.path || r.id;
  twin.select(path);
  // 镜头：机柜内的故障到所在超节点，设施故障到所在位置
  if (view.level !== 'rack' || view.rack !== String(path).split('/')[0]) twin.focus(path);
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
          <tr><td>FIT</td><td>${m.fit ? `${m.fit.toFixed(1)}（每卡等效，ReMAP 万卡基线）` : 'ReMAP 未给出'}</td></tr>
        </table><div class="mode-act"><button class="danger">注入</button></div></div>`);
      row.querySelector('.mode-head').onclick = () => { openMode = openMode === m.id ? null : m.id; box.querySelectorAll('.mode').forEach((x) => x.classList.toggle('open', x === row && openMode === m.id)); };
      row.querySelector('.danger').onclick = () => doInject(m);
      box.appendChild(row);
    }
  }
  box.appendChild(el('div', 'lib-group', '组合注入<small>同时注入多个故障</small>'));
  for (const p of PRESETS) {
    const b = el('button', 'preset', p.title);
    b.onclick = () => { sim.runPreset(p); setPaused(false); follow = true; followKey = ''; twin.select(null); if (p.pod) twin.focusPod(p.pod, true); else twin.overview(); refresh(); };
    box.appendChild(b);
  }
}
$('#btn-random').onclick = () => { const r = sim.injectRandom(); if (r) { setPaused(false); follow = true; followKey = ''; twin.select(r.path); twin.focus(r.path); } };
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
      if (m.real != null) par.push(`真实 ${fmtReal(m.real)} → 仿真 ${tDemo(m.real).toFixed(1)}s`);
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
    r.children[3].textContent = j.kind === 'train' ? `step ${num(Math.floor(j.step))} · ${pct(j.thr)}` : `${Math.round(j.value)} QPS · P99 ${Math.round(j.latency)}ms`;
  }
}
function refreshLib(force) {
  if (!libTab) return;
  if (libTab === 'fault') renderCtx(); else if (libTab === 'mech') updateMechLib(); else updateJobs();
  if (force) $('#lib .drawer-body').scrollTop = 0;
}
buildFaultLib(); buildMechLib(); buildJobs();

// 业务倒换时镜头跟随：把源和目标超节点一起放进画面
function director() {
  if (!follow) return;
  const ids = new Set();
  for (const j of sim.jobs) {
    if ((j.state === 'checkpoint' || j.state === 'scaling') && j.target) { ids.add(j.sn); ids.add(j.target); }
    else if (j.state === 'migrating' && j.from && j.from !== j.sn) { ids.add(j.from); ids.add(j.sn); }
  }
  const key = [...ids].sort().join(',');
  if (!ids.size || key === followKey) return;
  followKey = key;
  twin.frameSns([...ids]);
}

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
const setPaused = (p) => { paused = p; $('#btn-pause').textContent = p ? '继续' : '暂停'; };
const togglePause = () => setPaused(!paused);
$('#btn-pause').onclick = togglePause;
$('#btn-reset').onclick = () => {
  follow = true; followKey = '';
  sim.reset(); setPaused(false); twin.select(null); twin.overview();
  $('#story').classList.add('hidden');
};
$('#btn-log').onclick = () => { const h = $('#events').classList.toggle('hidden'); $('#btn-log').textContent = h ? '全部事件' : '收起事件'; if (!h) $('#events').scrollTop = 1e6; };
$('#legend').innerHTML = Object.entries(STATUS_TEXT).map(([k, v]) => `<span><i style="background:${hex(STATUS_COLOR[k])}"></i>${v}</span>`).join('');

// ---------- 指标曲线：园区总览 + 当前 POD ----------
const charts = [];
const mk = (parent, cfg) => { const c = new Chart(typeof parent === 'string' ? $(parent) : parent, cfg); charts.push(c); return c; };
mk('#charts-global', { title: `业务吞吐达成（${sim.jobs.length} 个业务平均）`, unit: '%', min: 85, max: 100, digits: 1, ref: { v: 90, label: 'SLA 90%' }, series: [{ key: 'sla', label: '平均' }] });
mk('#charts-global', { title: 'IT 负载', unit: 'MW', min: 0, max: 160, digits: 1, series: [{ key: 'it', label: '总功率' }] });

const group = (title) => $('#charts-pod').appendChild(el('h5', '', title));
const AB = (prefix) => (p) => ['A', 'B'].map((s) => ({ key: `${prefix}_ups_${p}_${s}`, label: `UPS-${s}` }));
const SN = (prefix) => (p) => Array.from({ length: SN_PER_POD }, (_, i) => ({ key: `${prefix}_${p}-${i + 1}`, label: `${p}-${i + 1}` }));
const podCharts = [];
const addPod = (cfg, series) => podCharts.push({ chart: mk('#charts-pod', { ...cfg, series: series(curPod) }), series });
group('业务（初始部署在本 POD）');
addPod({ title: '业务吞吐', unit: '% 基线', min: 0, max: 100, ref: { v: 90, label: 'SLA 90%' } },
  (p) => sim.jobs.filter((j) => j.home.startsWith(p + '-')).map((j) => ({ key: 'thr_' + j.id, label: j.name })));
group('计算（按超节点）');
addPod({ title: 'NPU 频率', unit: '% 额定', min: 0, max: 100 }, SN('freq'));
addPod({ title: 'NPU 最高结温', unit: '°C', min: 30, max: 90, ref: { v: 85, label: '降频阈值 85°C' } }, SN('temp'));
group('供电');
addPod({ title: 'UPS 输出电压', unit: 'V', min: 0, max: 400 }, AB('v'));
addPod({ title: 'UPS 负载率', unit: '%', min: 0, max: 100, ref: { v: 100, label: '额定容量' } }, AB('load'));
addPod({ title: '锂电 SOC', unit: '%', min: 0, max: 100 }, AB('soc'));
group('冷却');
addPod({ title: '一次侧供水温度', unit: '°C', min: 20, max: 40, digits: 1 }, (p) => [{ key: 'tfws_' + p, label: '供水' }]);
addPod({ title: 'CDU 二次侧流量', unit: '%', min: 0, max: 100 }, SN('flow'));

// ---------- 本次故障影响（抽屉内）----------
const sec = (v) => `${v.toFixed(1)} s`;
function updateImpact() {
  const ep = sim.ep;
  $('#impact-wrap').classList.toggle('hidden', ep.state === 'none');
  if (ep.state === 'none') return;
  const rows = [
    ['故障点', ep.faults.join('、')],
    ['影响范围', `${ep.pods.size}/${PODS.length} 个 POD · ${ep.sns.size}/${sim.snList.length} 个超节点 · ${ep.jobs.size}/${sim.jobs.length} 个业务`],
    ['最低业务吞吐', `${(ep.minSla * 100).toFixed(1)}%（全园区平均）`],
    ['业务降级时长', ep.hit ? sec(ep.degr) : '无影响'],
    ['业务恢复用时', !ep.hit ? '—' : ep.svcRec != null ? sec(ep.svcRec) : '恢复中…'],
    ['冗余', ep.redRec != null ? `已恢复，用时 ${sec(ep.redRec)}` : ep.state === 'contained' ? '降级运行，故障件待更换' : '处置中…'],
    ['算力损失', `${ep.lost.toFixed(1)} 超节点·秒`],
  ];
  $('#impact').innerHTML = `<table>${rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('')}</table>`;
}

// ---------- 故障过程：只显示实际发生的事 ----------
// 上面一行是"已经触发的机制"，按发生顺序逐个出现：恢复阶梯的每一级带成功 / 失败，设施的冗余动作带接管对象
const LADDER = new Set(['D-HARD', 'R-REPLAY', 'R-PROCESS', 'R-ELASTIC', 'R-CKPT', 'R-MANUAL', 'R-SDC', 'I-LB']);
let shown = 0, shownReset = -1, lastEvent = null, chipKey = '', chipItems = [], chipStages = [], stgEp = -1;
const stgSeen = new Set();
const locate = (comp) => { userMoved(); twin.select(comp); twin.focus(comp, true); };
function renderChips() {
  const items = [];
  for (const inc of sim.incidents) for (const s of inc.steps) items.push({ t: s.t0, name: s.name, ok: s.ok, dur: s.t1 != null ? s.t1 - s.t0 : null, note: s.note, comp: inc.path, title: `${inc.jobName} · ${inc.where}`, mech: s.mech });
  // 调度器发起的恢复（保存检查点 / CKPT 回滚）带 flow 标记：run = 开始，done = 完成
  const seen = new Map();
  for (const e of sim.events) {
    if (!e.mech || !MECH[e.mech] || (LADDER.has(e.mech) && !e.flow)) continue;
    const k = e.mech + '|' + e.comp, old = seen.get(k);
    if (old) { if (e.flow === 'done' && old.ok == null) { old.ok = true; old.dur = e.t + sim.t0 - old.t; } continue; }
    const it = { t: e.t + sim.t0, name: MECH[e.mech].name, ok: e.flow === 'run' ? null : true, dur: null, note: '', comp: e.comp, title: e.msg, mech: e.mech };
    seen.set(k, it); items.push(it);
  }
  items.sort((a, b) => a.t - b.t);
  chipItems = items;
  if (stgEp !== sim.ep.start) { stgEp = sim.ep.start; stgSeen.clear(); }
  // 过程条只显示几个阶段（按实际发生的先后）：故障 → 监控发现 / 冗余接管 / 降级运行 / 倒换恢复 → 业务恢复。每一步的细节在"全部事件"里
  const ep = sim.ep, done = ep.state === 'contained' || ep.state === 'recovered';
  const stages = [];
  for (const it of items) {
    const cls = MECH[it.mech] ? MECH[it.mech].cls : 'recover';
    const sid = cls === 'detect' ? 'detect' : cls === 'protect' ? 'protect' : cls === 'contain' && it.mech !== 'I-LB' ? 'degrade' : 'recover';
    let s = stages.find((x) => x.id === sid); if (!s) stages.push((s = { id: sid, t: it.t, items: [] }));
    const short = SHORT[it.mech] || it.name, old = s.items.find((x) => x.short === short);
    if (old) { old.ok = old.ok === false || it.ok === false ? false : old.ok == null || it.ok == null ? null : true; old.it = it; old.n++; } else s.items.push({ short, ok: it.ok, it, n: 1 });
    s.last = it.t;
  }
  chipStages = stages;
  const key = stages.map((s) => s.id + s.items.map((x) => x.short + x.ok + x.n + (x.it.dur != null)).join()).join('|') + ep.state + ep.faults.length;
  if (key === chipKey) return;
  chipKey = key;
  const box = $('#chips'); box.innerHTML = '';
  const cur = done ? null : stages.reduce((a, s) => (!a || s.last >= a.last ? s : a), null);
  const add = (id, cap, body, time, title, comp) => {
    if (box.children.length) box.appendChild(el('u', '', '→'));
    const b = el(comp ? 'button' : 'span', 'stg', '<small></small><b></b>');
    b.dataset.s = id; if (!stgSeen.has(id)) { stgSeen.add(id); b.classList.add('new'); }
    b.firstChild.textContent = time ? `${cap} · ${time}` : cap; b.lastChild.textContent = body; b.title = title;
    if (comp) b.onclick = () => locate(comp);
    box.appendChild(b); return b;
  };
  const first = sim.events.find((e) => e.phase === 'fault');
  add('fault', '故障', ep.faults.length > 1 ? `${ep.faults.length} 处故障` : ep.faults[0] || '', 'T+0', ep.faults.join('\n'), first && first.comp);
  for (const s of stages) {
    // 恢复阶梯逐级显示（ReMAP：重执行 → 进程重调度 → 弹性恢复 → CKPT 回滚 → 人工），每一级带成功 / 失败和用时
    if (s.id === 'recover') {
      for (const x of s.items.slice(-5)) {
        const it = x.it, b = add('recover:' + x.short, `恢复 · T+${(it.t - ep.start).toFixed(1)}s${it.dur != null ? ` · 用时 ${it.dur.toFixed(1)}s` : ''}`,
          x.short + (x.n > 1 ? ` ×${x.n}` : '') + (x.ok === false ? ' ✗' : x.ok == null ? ' …' : ' ✓'), '', `${it.title}${it.note ? `（${it.note}）` : ''}\n点击定位`, it.comp);
        b.dataset.s = x.ok === false ? 'fail' : 'recover';
        if (x.ok == null && !done) b.classList.add('cur');
      }
      continue;
    }
    const list = s.items.slice(-3).map((x) => x.short + (x.ok === false ? ' ✗' : x.ok == null ? ' …' : s.id === 'recover' && LADDER.has(x.it.mech) ? ' ✓' : ''));
    const b = add(s.id, STAGE_NAME[s.id], (s.items.length > 3 ? '… ' : '') + list.join(s.id === 'recover' ? ' → ' : ' · '), `T+${(s.t - sim.t0 - (ep.start - sim.t0)).toFixed(1)}s`,
      s.items.map((x) => `T+${(x.it.t - ep.start).toFixed(1)}s ${x.it.title}`).join('\n') + '\n点击定位', s.items[s.items.length - 1].it.comp);
    if (s === cur) b.classList.add('cur');
  }
  if (done) add('result', '结果', ep.hit ? '业务恢复' : '业务无感', ep.hit ? `T+${ep.svcRec.toFixed(1)}s` : '', ep.hit ? '全部业务回到 SLA 以内；故障件保持隔离，等待更换' : '业务全程未受影响', null);
}
const STAGE_NAME = { detect: '监控发现', protect: '冗余接管', degrade: '降级运行', recover: '倒换恢复' };
// 过程条上用的短名
const SHORT = {
  'P-2N': 'UPS 转锂电', 'P-OVL': 'UPS 短时过载', 'P-PSU': '另一路 UPS 接管', 'P-GEN': '柴发启动', 'C-STANDBY': '备机投入', 'C-PUMP': '另一台泵升速', 'C-TES': '蓄冷罐放冷',
  'N-OPT': '光链路保护倒换', 'N-IC': '其余互联柜分担', 'S-EC': '纠删码降级读写', 'M-HA': '管理面主备倒换',
  'D-FAC': '设施监控告警', 'D-SLA': '业务监控告警', 'D-HARD': '中断检测', 'D-SLOW': '亚健康检测', 'D-SDC': '静默故障检测',
  'R-REPLAY': '重执行', 'R-PROCESS': '进程重调度', 'R-ELASTIC': '弹性恢复', 'R-MIGRATE': '任务倒换到热备', 'R-SDC': '干净 step 恢复', 'R-CKPT': 'CKPT 回滚', 'R-MANUAL': '人工恢复',
  'I-PCAP': '功率封顶', 'I-THERM': '过温降频', 'I-PRIO': '按优先级调度', 'I-LB': '摘除失效副本', 'M-REPAIR': '现场更换', 'C-CKPT': '保存检查点', 'SNAPSHOT': '保存快照',
};
// ---------- 过程曲线：和故障过程放在一起。横轴是注入后的时间，竖线上的编号对应上面一行已触发的机制 ----------
let pKey = '', pCharts = [], pSnap = null, curveOn = true;
function processDefs() {
  const ep = sim.ep, p = ep.pod || curPod;
  const home = sim.jobs.filter((j) => j.home.startsWith(p + '-'));
  const inc = [...sim.incidents].reverse().find((x) => x.t0 >= ep.start - 0.01);
  const job = (inc && sim.jobs.find((j) => j.id === inc.job)) || home.filter((j) => j.kind === 'train').sort((a, b) => a.prio - b.prio)[0] || home[0];
  const thr = { title: `业务吞吐 · POD-${p}`, unit: '% 基线', min: 0, max: 100, ref: { v: 90, label: 'SLA 90%' }, series: home.map((j) => ({ key: 'thr_' + j.id, label: j.name })) };
  const freq = { title: `NPU 频率 · POD-${p}`, unit: '% 额定', min: 0, max: 100, series: SN('freq')(p) };
  const train = job.kind === 'train';
  const prog = train
    ? { title: `训练进度 · ${job.name}`, unit: 'step', auto: true, span: 60, series: [{ key: 'step_' + job.id, label: 'step' }] }
    : { title: `P99 时延 · ${job.name}`, unit: 'ms', min: 0, max: 300, series: [{ key: 'lat_' + job.id, label: 'P99' }] };
  if (ep.layer === 'power') return [{ title: `UPS 负载率 · POD-${p}`, unit: '% 额定', min: 0, max: 100, ref: { v: 100, label: '额定容量' }, series: AB('load')(p) }, freq, thr, prog];
  if (ep.layer === 'cooling') return [{ title: `一次侧供水温度 · POD-${p}`, unit: '°C', min: 20, max: 40, digits: 1, series: [{ key: 'tfws_' + p, label: '供水' }] },
    { title: 'NPU 最高结温', unit: '°C', min: 30, max: 90, ref: { v: 85, label: '降频阈值 85°C' }, series: SN('temp')(p) }, freq, thr];
  const second = train ? { title: `loss · ${job.name}`, unit: '', min: 1.5, max: 8, digits: 2, series: [{ key: 'loss_' + job.id, label: 'loss' }] }
    : { title: `请求错误率 · ${job.name}`, unit: '%', min: 0, max: 5, digits: 1, series: [{ key: 'err_' + job.id, label: '错误率' }] };
  return [prog, second, thr, freq];
}
function updateProcessCharts() {
  const ep = sim.ep, box = $('#pcharts');
  const on = curveOn && ep.state !== 'none';
  box.classList.toggle('hidden', !on);
  if (!on) return;
  const defs = processDefs(), key = `${sim.resetCount}|${ep.start}|` + defs.map((d) => d.title + d.series.map((s) => s.key).join()).join('|');
  if (key !== pKey) {
    const fresh = !pKey.startsWith(`${sim.resetCount}|${ep.start}|`);
    pKey = key; box.innerHTML = ''; if (fresh) pSnap = null;
    pCharts = defs.map((d) => new Chart(box, { ...d, legend: 'short' }));
  }
  // 完全恢复几秒后把这段曲线定格，便于对照；再次注入时重新开始
  let hist = sim.hist, end = sim.t;
  const done = ep.state === 'recovered' || ep.state === 'contained', doneT = ep.state === 'recovered' && ep.conRec == null ? ep.redRec : ep.conRec ?? ep.redRec;
  if (done) {
    if (!pSnap && sim.t > ep.start + doneT + 6) pSnap = { end: sim.t, t: hist.t.slice(), data: Object.fromEntries(pCharts.flatMap((c) => c.series.map((s) => [s.key, (hist.data[s.key] || []).slice()]))) };
    if (pSnap) { hist = pSnap; end = pSnap.end; }
  } else pSnap = null;
  const t1 = Math.max(ep.start + 20, end + 1.5), t0 = Math.max(ep.start - 4, t1 - 86, hist.t[0] || 0);
  const marks = [];
  for (const e of sim.events) if (e.phase === 'fault') marks.push({ t: e.t + sim.t0, label: '故障', color: '#d93a3a' });
  // 竖线只留三类：故障、监控发现、业务恢复
  const det = chipStages.find((s) => s.id === 'detect');
  if (det) marks.push({ t: det.t, label: '发现', color: '#8a5cd6' });
  if (done && ep.hit && ep.svcRec != null) marks.push({ t: ep.start + ep.svcRec, label: '恢复', color: '#2f9e5b' });
  for (const c of pCharts) c.draw(hist, { t0, t1, zero: ep.start, marks });
}
$('#btn-curve').onclick = () => { curveOn = !curveOn; $('#btn-curve').classList.toggle('on', curveOn); updateProcessCharts(); };

function updateStory() {
  const box = $('#events');
  if (shownReset !== sim.resetCount || sim.events.length < shown) { shownReset = sim.resetCount; shown = 0; lastEvent = null; box.innerHTML = ''; chipKey = ''; chipItems = []; chipStages = []; stgSeen.clear(); stgEp = -1; }
  for (; shown < sim.events.length; shown++) {
    const e = sim.events[shown];
    const row = el('div', 'ev', `<time>T+${e.t.toFixed(1)}s</time><i></i><span></span>`); row.dataset.p = e.phase;
    row.lastChild.textContent = e.msg; row.title = '点击定位到相关设备';
    row.onclick = () => locate(e.comp);
    box.appendChild(row);
    if (e.phase !== 'info') lastEvent = e;
    if (!box.classList.contains('hidden')) box.scrollTop = box.scrollHeight;
  }
  if (!sim.events.length) { $('#story').classList.add('hidden'); return; }
  $('#story').classList.remove('hidden');
  const ep = sim.ep, hurt = ep.hit && ep.svcRec == null;
  $('#story-title').textContent = ep.faults.length ? (ep.faults.length > 1 ? `${ep.faults.length} 个故障：${ep.faults[ep.faults.length - 1]} 等` : ep.faults[0]) : '等待注入';
  const pill = $('#story-state');
  const [st, text] = ep.state === 'none' ? ['standby', '即将注入'] : ep.state === 'recovered' ? ['ok', '已完全恢复'] : ep.state === 'contained' ? ['ok', ep.hit ? '业务已恢复 · 故障件已隔离' : '业务无感 · 故障件已隔离'] : hurt ? ['fault', '业务受影响'] : ['warn', ep.hit ? '业务已恢复 · 冗余未恢复' : '业务无感 · 冗余降级'];
  pill.dataset.st = st; pill.textContent = text;
  $('#clock').textContent = `T+${sim.clock.toFixed(1)}s`;
  renderChips();
  updateProcessCharts();
  const now = $('#now');
  if (ep.state === 'recovered' || ep.state === 'contained') {
    now.dataset.p = 'recover';
    now.lastChild.textContent = `实测结果：${ep.hit ? `业务降级 ${sec(ep.degr)} 后恢复，最低吞吐 ${(ep.minSla * 100).toFixed(1)}%（全园区平均）` : '业务全程无感'}；`
      + (ep.state === 'recovered' ? `冗余已恢复，用时 ${sec(ep.redRec)}` : '故障件已隔离，系统在降级冗余下运行，等待更换（不计入本次处置）');
  } else if (lastEvent) { now.dataset.p = lastEvent.phase; now.lastChild.textContent = lastEvent.msg; }
  else { now.dataset.p = 'info'; now.lastChild.textContent = ''; }
  now.lastChild.title = now.lastChild.textContent;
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
  if (c.type === 'rack') return FAULT_MODES.filter((m) => ['rack', 'opt', 'l1', 'node', 'npu', 'core'].includes(m.at));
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
    if (d.type !== 'job' && !isRack && d.type !== 'unit' && d.injectable && !faulty && MODE_OF_TYPE[d.type]) btn('注入故障', 'danger', () => doInject(MODE[MODE_OF_TYPE[d.type]], selected));
    if (faulty) btn('修复', '', () => { sim.repair(selected); renderInspector(); });
    btn('定位', '', () => { userMoved(); twin.focus(selected, true); });
  }
}

// ---------- 主循环 ----------
function refresh() {
  updateKpis(); updateNav(); updateStory(); updateScale(); renderInspector(false); director(); refreshLib(false);
  twin.setInset($('#story').classList.contains('hidden') ? 0 : $('#story').offsetHeight + 10);
  const open = $('#drawer').classList.contains('open');
  if (open) updateImpact();
  for (const c of charts) if (open || jobCharts.includes(c)) c.draw(sim.hist);
}
twin.onView(twin.view);
let last = performance.now(), acc = 0, uiAcc = 1;
function frame(now) {
  const real = Math.min(0.1, (now - last) / 1000); last = now;
  if (!paused) {
    acc += real * speed;
    for (let n = 0; acc >= 0.05 && n < 24; n++) { sim.step(0.05); acc -= 0.05; }
    if (randomOn) { randomAcc += real * speed; if (randomAcc > 9) { randomAcc = 0; sim.injectRandom(); } }
  }
  twin.update(real);
  uiAcc += real;
  if (uiAcc > 0.2) { uiAcc = 0; refresh(); }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
