import './style.css';
import { Sim, PRESETS, PODS, BUILDINGS, SN_PER_POD, RACKS_PER_SN, ICS_PER_SN, NPU_PER_RACK, UPS_CAP, STATUS_TEXT } from './sim.js';
import { LAYERS, FTYPE, FAULT_MODES, MODE, MODE_OF_TYPE, MCLASS, MECHANISMS, MECH, tDemo, fmtReal } from './library.js';
import { initSn950 } from './sn950.js';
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
// 调试辅助 window.ff 在文件末尾定义（按固定步长推进，浏览器标签页在后台被限速时使用）

let speed = 1, paused = false, selected = null, curPod = '1', follow = true, randomOn = false, randomAcc = 0;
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
    if (v.npu != null) return [`${c.short} · 节点 ${v.node + 1} · NPU ${v.npu + 1}`, `<em>${CORES_PER_NPU} 个 AICore</em> （2 个 AI Die）· 4 个片上内存模块 · 2 个 IO Die · 悬停看每个核的频率，点击可在核上注入故障`];
    if (v.node != null) return [`${c.short} · 节点 ${v.node + 1}`, `NPU 刀片 <em>8 张昇腾 950DT</em>（冷板液冷）+ CPU 刀片 2 个鲲鹏 950 · 点击 NPU 可打开看到 AICore`];
    return [c.name, `8 个计算节点 × 8 卡 = <em>${NPU_PER_RACK} 张 NPU 卡</em> · ${c.power.toFixed(0)} kW · 背部 4 块灵衢互联刀片（128 个 800G 光口）· 2 块 IO 转换刀片 · 点击节点可抽出`];
  }
  if (c.type === 'ic') return [c.name, `4 台灵衢互联设备（L2）· 每台 128 个 800G 光口 · 承载 2 个平面 · ${c.power.toFixed(0)} kW · 连接本超节点 ${RACKS_PER_SN} 个计算柜`];
  if (c.type === 'cdu') return [c.name, `冷量分配单元 · 板式换热器 + 双泵（N+1）· 二次侧流量 ${pct(c.flow)}`];
  if (c.type === 'ups') return [c.name, `3 × 2.4 MW 电力模块并机 · 负载 ${mw(c.load)} MW（${pct(c.load / UPS_CAP)}）· 屋面锂电备电`];
  if (c.type === 'sto') return [c.name, `12 个存储节点 × 24 块 NVMe 盘 · 存放检查点和数据集 · 本 POD 4 柜纠删码（容忍 1 柜）`];
  return [c.name, ''];
}
function updateScale() { const [t, s] = scaleInfo(); $('#scale').innerHTML = `<b>${t}</b><span>${s}</span>`; }

// ---------- 状态 + 指标抽屉 ----------
const KPIS = [
  ['it', 'IT 负载', 'MW'], ['pue', 'PUE', ''], ['sla', '业务正常', ''], ['pod', 'POD 健康', ''],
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
  st.lastChild.textContent = k.alarms ? `${k.alarms} 项告警` : bad ? `冗余降级 · ${bad} 个 POD` : `运行正常 · ${mw(k.itPower)} MW · PUE ${k.pue.toFixed(2)}`;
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
// Atlas 950 超节点详图
const sn950 = initSn950($('#sn950')); window.sn950 = sn950;
sn950.onToggle = (on) => $('#btn-950').classList.toggle('on', on);
// 在机柜内部打开时直接看计算柜内部那一页，其余层级看整机组网
$('#btn-950').onclick = () => (sn950.isOpen ? sn950.close() : sn950.open(view.level === 'rack' && sim.comps[view.rack]?.type === 'rack' ? 'cab' : 'net'));
addEventListener('keydown', (e) => {
  if (sn950.isOpen) { if (e.key === 'Escape') sn950.close(); return; }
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
    r.children[3].textContent = j.kind === 'train' ? `step ${num(Math.floor(j.step))}${j.speed > 0.05 && j.speed < 0.97 ? ` · step 耗时 ×${(1 / j.speed).toFixed(1)}` : ''}` : `P99 ${Math.round(j.latency)}ms`;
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
$('#legend').innerHTML = Object.entries(STATUS_TEXT).map(([k, v]) => `<span><i style="background:${hex(STATUS_COLOR[k])}"></i>${v}</span>`).join('');

// ---------- 指标曲线：园区总览 + 当前 POD ----------
const charts = [];
const mk = (parent, cfg) => { const c = new Chart(typeof parent === 'string' ? $(parent) : parent, cfg); charts.push(c); return c; };
mk('#charts-global', { title: 'IT 负载', unit: 'MW', min: 0, max: 160, digits: 1, series: [{ key: 'it', label: '总功率' }] });

const group = (title) => $('#charts-pod').appendChild(el('h5', '', title));
const AB = (prefix) => (p) => ['A', 'B'].map((s) => ({ key: `${prefix}_ups_${p}_${s}`, label: `UPS-${s}` }));
const SN = (prefix) => (p) => Array.from({ length: SN_PER_POD }, (_, i) => ({ key: `${prefix}_${p}-${i + 1}`, label: `${p}-${i + 1}` }));
const podCharts = [];
const addPod = (cfg, series) => podCharts.push({ chart: mk('#charts-pod', { ...cfg, series: series(curPod) }), series });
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
const INC_MECH = new Set(['D-HARD', 'R-REPLAY', 'R-PROCESS', 'R-ELASTIC', 'R-CKPT', 'R-MANUAL', 'R-SDC', 'I-LB', 'R-MIGRATE']);   // 恢复阶梯里的这些步骤由 incident 记录给出，事件里不带 flow 的不重复算
const CLS_NAME = { fault: '故障', detect: '监控发现', protect: '冗余接管', degrade: '降级运行', impact: '业务影响', recover: '恢复', result: '结果' };
const CLS_COLOR = { fault: '#d93a3a', detect: '#8a5cd6', protect: '#2b7fd9', degrade: '#d98613', impact: '#d98613', recover: '#2b7fd9', result: '#2f9e5b' };
const clsOf = (mech) => { const c = MECH[mech] ? MECH[mech].cls : 'recover'; return c === 'detect' ? 'detect' : c === 'protect' ? 'protect' : c === 'contain' && mech !== 'I-LB' ? 'degrade' : 'recover'; };
// 步骤标题用的短名
const SHORT = {
  'P-2N': 'UPS 转锂电', 'P-OVL': 'UPS 短时过载', 'P-PSU': '另一路 UPS 接管', 'P-GEN': '柴发启动', 'C-STANDBY': '备机投入', 'C-PUMP': '另一台泵升速', 'C-TES': '蓄冷罐放冷',
  'N-OPT': '光链路保护倒换', 'N-IC': '其余互联柜分担', 'S-EC': '纠删码降级读写', 'M-HA': '管理面主备倒换',
  'D-FAC': '设施监控告警', 'D-SLA': '业务监控告警', 'D-DEGR': '集群劣化检测', 'D-HARD': '中断检测', 'D-SLOW': '亚健康检测', 'D-SDC': '静默故障检测',
  'R-REPLAY': '重执行', 'R-PROCESS': '进程重调度', 'R-ELASTIC': '弹性恢复', 'R-MIGRATE': '任务倒换到热备超节点', 'R-SDC': '干净 step 恢复', 'R-CKPT': 'CKPT 回滚', 'R-MANUAL': '人工恢复',
  'I-PCAP': '功率封顶，NPU 降频', 'I-THERM': '过温降频', 'I-PRIO': '按优先级调度', 'I-LB': '摘除失效副本', 'M-REPAIR': '现场更换', 'C-CKPT': '保存检查点', 'SNAPSHOT': '保存快照并隔离慢节点',
};
// 恢复阶梯每一级在做什么（只说这一级本身，不说结果）
const INC_TEXT = {
  'D-HARD': (inc) => `${inc.jobName} 暂停：${inc.where} 上的 rank 失联，同步训练无法完成当前 step。靠心跳丢失和错误日志检出并定位`,
  'R-REPLAY': () => '原地重执行出错的算子 / 通信：成功就从当前 step 继续，不回滚',
  'R-PROCESS': () => '重新拉起故障 rank 的进程并重新加载：成功就继续训练，不回滚',
  'R-ELASTIC': (inc) => `隔离故障资源所在的节点，重建通信域，让 ${inc.jobName} 在剩余节点上继续`,
  'R-CKPT': () => '从最近的检查点重新加载，再重算检查点之后的进度',
  'R-MIGRATE': (inc, x) => `${inc.where} 无法就地隔离，${inc.jobName} 换到热备超节点 ${x.to || ''} 从检查点重启`,
  'R-MANUAL': (inc, x) => `自动恢复没有成功${x.note ? `（${x.note}）` : ''}，转人工诊断处理`,
  'R-SDC': () => '从内存里的上一个干净 step 恢复，只重算被污染的几步，不回滚到检查点',
  'I-LB': (inc) => `${inc.jobName}：${inc.where} 上的副本失效，健康检查把它们从负载均衡摘除，流量分到其余副本`,
  'SNAPSHOT': (inc) => `${inc.jobName} 暂停并保存快照，准备隔离掉队的慢节点`,
};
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
// 步骤说明里去掉事件开头和标题重复的短标签（"功率封顶启动：…"）
const body = (msg) => msg.replace(/^[^：。，；（]{2,10}：/, '');

function buildSteps() {
  const ep = sim.ep, out = [];
  if (ep.state === 'none') return out;
  const T0 = ep.start - 0.01, byKey = new Map(), faults = new Map();
  for (const e of sim.events) {
    const t = e.t + sim.t0;
    if (t < T0 || e.hide) continue;
    if (e.phase === 'fault') {
      const m = MODE[e.mode];
      const s = { id: 'f' + e.id, t, cls: 'fault', stage: '故障', title: e.msg, desc: m ? `${m.symptom}。${m.effect}。` : '', comp: e.comp, st: 'fault', parts: [] };
      faults.set(e.comp, s); out.push(s);
      continue;
    }
    // 保护隔离、监控告警并到它所属的故障那一步里
    if (e.join === 'fault' && faults.has(e.comp)) { const f = faults.get(e.comp); f.parts.push(body(e.msg)); f.res = f.parts.join('；'); f.st = 'ok-fault'; continue; }
    if (e.story) { out.push({ id: 's' + e.id, t, cls: e.cls || 'protect', stage: e.cls === 'recover' ? '恢复' : '保护动作', title: e.story, desc: body(e.msg), comp: e.comp, st: 'ok' }); continue; }
    if (!e.mech || !MECH[e.mech] || (INC_MECH.has(e.mech) && !e.flow)) continue;
    const k = e.mech + '|' + e.comp, old = byKey.get(k);
    // 同一个机制在同一个对象上：run 之后的那条记录是它的结果
    if (old && old.st === 'run') { if (e.flow !== 'run') { old.st = e.ok === false ? 'fail' : 'ok'; old.t1 = t; old.res = body(e.msg); } continue; }
    if (old && e.flow !== 'run') continue;
    const cls = e.cls || clsOf(e.mech);
    const s = { id: 'e' + e.id, t, cls, stage: CLS_NAME[cls], title: e.title || SHORT[e.mech] || MECH[e.mech].name, desc: body(e.msg), comp: e.comp, mech: e.mech, st: e.flow === 'run' ? 'run' : e.ok === false ? 'fail' : 'ok', from: e.from, to: e.to, sn: e.sn };
    byKey.set(k, s); out.push(s);
  }
  // 恢复阶梯：每一级一步，带成功 / 失败
  for (const inc of sim.incidents) {
    if (inc.t0 < T0) continue;
    inc.steps.forEach((x, k) => {
      const cls = x.mech === 'SNAPSHOT' ? 'recover' : clsOf(x.mech), em = x.mech === 'SNAPSHOT' ? 'R-ELASTIC' : x.mech;
      const ev = x.t1 != null ? sim.events.find((e) => e.mech === em && Math.abs(e.t + sim.t0 - x.t1) < 0.08 && (e.comp === inc.job || e.comp === inc.path)) : null;
      out.push({
        id: `i${inc.id}.${k}`, t: x.t0, t1: x.t1, cls, stage: CLS_NAME[cls], title: SHORT[x.mech] || x.name, desc: (INC_TEXT[x.mech] || (() => x.name))(inc, x),
        res: x.ok == null ? '' : ev ? body(ev.msg) : x.ok ? '完成' : `失败${x.note ? `：${x.note}` : ''}`, comp: x.mech === 'D-HARD' || x.mech === 'R-ELASTIC' || x.mech === 'I-LB' ? inc.path : inc.job,
        mech: x.mech === 'SNAPSHOT' ? null : x.mech, st: x.ok == null ? 'run' : x.ok ? 'ok' : 'fail', job: inc.job, from: x.from, to: x.to,
      });
    });
  }
  out.sort((a, b) => a.t - b.t);
  if (ep.state === 'contained' || ep.state === 'recovered') {
    const t = ep.start + (ep.hit && ep.svcRec != null ? ep.svcRec : ep.conRec ?? ep.redRec ?? 0);
    // 这次故障里被处理的那个业务（倒换 / 回滚 / 恢复阶梯的对象）
    const hero = [...out].reverse().map((s) => sim.jobs.find((j) => j.id === (s.job || s.comp))).find(Boolean);
    out.push({
      id: 'result', t, cls: 'result', stage: '结果', title: ep.hit ? '业务恢复' : '业务无感', st: 'ok', comp: null, job: hero ? hero.id : null,
      desc: (ep.hit ? (hero ? `${hero.name} 在超节点 ${hero.sn} 正常运行${hero.kind === 'train' ? '，训练速度恢复' : ''}。` : '全部业务回到 SLA 以内。') : '业务全程没有受影响。')
        + (ep.state === 'recovered' ? '故障已消除，冗余恢复。' : '故障件保持隔离，系统在降级冗余下运行，等待更换。'),
    });
  }
  return out;
}

// 每一步对应哪张曲线：讲供电的看 UPS，讲降频的看 NPU 频率，讲训练变慢、倒换、回滚和恢复的看训练进度
function chartIdOf(s) {
  const p = sim.ep.pod || curPod, base = String(s.comp ?? '').split('/')[0], c = sim.comps[base];
  const job = sim.jobs.find((j) => j.id === (s.job || base)), pp = (c && c.pod) || p;
  const prog = (j) => (j ? (j.kind === 'train' ? 'step:' : 'lat:') + j.id : null);
  if (s.cls === 'result') return prog(job);
  if (s.mech === 'D-DEGR' && s.sn) return 'freq:' + s.sn;
  if (job && s.mech === 'D-SLA' && job.kind === 'train') return 'stime:' + job.id;   // 训练变慢：直接看每个 step 的耗时
  if (job) return prog(job);
  if (s.cls === 'fault') {
    if (!c) return null;
    if (['ups', 'tx', 'utility', 'gen', 'mv'].includes(c.type)) return 'volt:' + pp;
    if (c.type === 'chiller' || c.type === 'tower') return 'tfws:' + pp;
    if (c.type === 'cdu' || c.type === 'pump') return 'flow:' + c.sn;
    if (c.type === 'rack') return prog(sim.jobs.find((x) => x.sn === c.sn || x.from === c.sn));
    return null;
  }
  switch (s.mech) {
    case 'P-PSU': case 'P-OVL': return 'load:' + pp;
    case 'P-2N': return 'soc:' + pp;
    case 'P-GEN': return 'volt:' + p;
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
    case 'volt': return { title: `UPS 输出电压 · POD-${key}`, unit: 'V', min: 0, max: 400, series: AB('v')(key) };
    case 'load': return { title: `UPS 负载率 · POD-${key}`, unit: '% 额定', min: 0, max: 100, ref: { v: 100, label: '额定容量' }, series: AB('load')(key) };
    case 'soc': return { title: `锂电 SOC · POD-${key}`, unit: '%', min: 0, max: 100, series: AB('soc')(key) };
    case 'freq': return { title: `NPU 频率 · 超节点 ${key}`, unit: '% 额定', min: 0, max: 100, series: [{ key: 'freq_' + key, label: 'NPU 频率' }] };
    case 'tfws': return { title: `一次侧供水温度 · POD-${key}`, unit: '°C', min: 20, max: 40, digits: 1, series: [{ key: 'tfws_' + key, label: '供水' }] };
    case 'flow': return { title: `CDU 二次侧流量 · 超节点 ${key}`, unit: '%', min: 0, max: 100, series: [{ key: 'flow_' + key, label: '流量' }] };
    // 训练进度：实线是实际进度，虚线是不出故障时本该到的进度，两条线之间涂色的部分就是落后的量。降频后每个 step 变慢，实线斜率变平；加载检查点和重算期间实线走平，重算完接着上升（画的是已经达到过的最远进度，不画回滚时往回掉的那一下）
    case 'step': return job && { title: `训练进度 · ${job.name}`, unit: 'step', auto: true, span: 24, series: [{ key: 'ideal_' + job.id, label: '不出故障时', color: '#98a0a8', dash: true }, { key: 'prog_' + job.id, label: '实际进度', color: '#2b7fd9' }], band: ['prog_' + job.id, 'ideal_' + job.id] };
    case 'stime': return job && { title: `每个 step 的耗时 · ${job.name}`, unit: '% 正常值', min: 80, max: 160, series: [{ key: 'stime_' + job.id, label: 'step 耗时', color: '#d98613' }] };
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
  steps = buildSteps();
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
  } else if (c) { key = c.sn ? `sn|${c.sn}` : c.pod ? `fac|${c.pod}|${['ups', 'tx'].includes(c.type) ? 'power' : c.type}` : `campus|${c.type}`; go = () => twin.focus(comp); }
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
    li.dataset.c = s.cls; li.dataset.st = s.st;
    li.firstChild.textContent = i + 1;
    const [sm, b, em] = li.children[1].children;
    sm.textContent = s.stage; b.textContent = s.title; em.textContent = s.st === 'run' ? '进行中' : s.st === 'fail' ? '✗ 失败' : s.st === 'ok' && s.cls !== 'result' && s.res ? '✓' : '';
    if (s === open) {
      const add = (cls, text) => { const p = el('p', cls); p.textContent = text; li.appendChild(p); };
      if (s.desc) add('desc', s.desc);
      if (s.res) add('res', `${s.st === 'fail' ? '✗' : '✓'} ${s.res}`);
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
    stepChart = { id: open.chart, chart: new Chart(host, { ...def, legend: 'short' }) }; pSnap = null;
  } else if (stepChart.chart.el.parentNode !== host) host.appendChild(stepChart.chart.el);
  // 处置完成几秒后把这段曲线定格，便于对照；再次注入时重新开始
  let hist = sim.hist, end = sim.t;
  const done = ep.state === 'recovered' || ep.state === 'contained', doneT = ep.state === 'recovered' && ep.conRec == null ? ep.redRec : ep.conRec ?? ep.redRec;
  if (done && !pendingStep()) {
    if (!pSnap && sim.t > ep.start + doneT + 6) pSnap = { end: sim.t, t: hist.t.slice(), data: Object.fromEntries(Object.entries(hist.data).filter(([k]) => /^(v|load|soc)_ups_/.test(k) || /^(freq|flow|tfws|thr|step|ideal|prog|stime|lat)_/.test(k)).map(([k, v]) => [k, v.slice()])) };
    if (pSnap) { hist = pSnap; end = pSnap.end; }
  } else pSnap = null;
  // 每一步只看它自己那一段：从注入前几秒到下一步开始（当前步骤、最后一步看到此刻）。这样降频后变慢的那一段不会被后面长时间的停顿压扁
  const next = list[list.indexOf(open) + 1];
  let t1 = Math.max(ep.start + 5, end + 1);
  if (next) t1 = Math.min(t1, Math.max(next.t, open.t1 ?? 0, open.t) + 1);
  const t0 = Math.max(ep.start - 3, t1 - 86, hist.t[0] || 0);
  const pins = list.map((s, i) => ({ s, n: i + 1 })).filter((x) => x.s.chart === open.chart && x.s.t <= t1).map((x) => ({ t: x.s.t, n: x.n, color: CLS_COLOR[x.s.cls], cur: x.s === open }));
  stepChart.chart.draw(hist, { t0, t1, zero: ep.start, pins });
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
  const [st, text] = ep.state === 'none' ? ['standby', '即将注入'] : ep.state === 'recovered' ? ['ok', '已完全恢复'] : ep.state === 'contained' ? ['ok', ep.hit ? '业务已恢复 · 故障件已隔离' : '业务无感 · 故障件已隔离'] : hurt ? ['fault', '业务受影响'] : ['warn', ep.hit ? '业务已恢复 · 冗余未恢复' : '业务无感 · 冗余降级'];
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
  updateKpis(); updateNav(); updateStory(); updateScale(); renderInspector(false); refreshLib(false);
  // 右侧的过程面板和底部的曲线占掉一部分画面：3D 的画面中心相应移开
  twin.setInset(0, $('#story').classList.contains('hidden') ? 0 : $('#story').offsetWidth + 10);
  const open = $('#drawer').classList.contains('open');
  if (open) updateImpact();
  for (const c of charts) if (open || jobCharts.includes(c)) c.draw(sim.hist);
}
twin.onView(twin.view);
let last = performance.now(), acc = 0, uiAcc = 1;
const dwellBar = $('#dwell i');
// 推进一小段时间：有还没讲到的步骤时仿真定格，等上一步停留够了再讲下一步；没有时仿真正常往前走
function tick(real) {
  if (!paused) {
    storyClock += real * speed;
    syncSteps();
    if (!stepMode) while (pendingStep()) revealStep();
    else if (pendingStep() && storyClock >= nextReveal) revealStep();
    if (!pendingStep()) {
      acc += real * speed;
      for (let n = 0; acc >= 0.05 && n < 24; n++) {
        sim.step(0.05); acc -= 0.05;
        if (stepMode && syncSteps() && pendingStep()) { acc = 0; break; }
      }
      if (randomOn) { randomAcc += real * speed; if (randomAcc > 9) { randomAcc = 0; sim.injectRandom(); } }
    }
    const k = stepMode && pendingStep() ? Math.max(0, Math.min(1, (nextReveal - storyClock) / STEP_DWELL)) : 0;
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
// 调试辅助：按固定步长推进 sec 秒（浏览器标签页在后台被限速时使用）。和正常运行走同一条路径，逐步讲解的定格也照常生效
window.ff = (sec = 0) => { for (let i = 0, n = Math.round(sec / 0.05); i < n; i++) tick(0.05); refresh(); };
