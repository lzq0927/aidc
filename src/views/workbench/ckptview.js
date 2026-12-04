// CKPT 2D 仿真工作台：左边改参数，中间是数据路径和每个节点的状态，下面是全过程曲线，右边是结论和给 ReMAP 的参数。
// 两个场景：保存（可选内存副本、保存过程中掉电）和回滚加载。参数一改就重新算一遍（ckptflow.js），然后按时间回放。
import { T } from '../../model/atlas950.ts';
import { PARAMS, defaults, simulate, simulateLoad, faultOutcome, avgRework } from '../../sim/flow/ckptflow.ts';

const COL = { write: '#2b7fd9', drain: '#d98613', done: '#2f9e5b', wait: '#c9544a', ink: '#171b20', muted: '#69727c', line: '#dfe3e7', fault: '#d93a3a' };
const fmtT = (s) => (!Number.isFinite(s) ? '无法完成' : s < 1 ? `${(s * 1000).toFixed(0)} 毫秒` : s < 100 ? `${s.toFixed(1)} 秒` : `${(s / 60).toFixed(1)} 分钟`);
const fmtG = (g) => (g >= 1000 ? `${(g / 1000).toFixed(g >= 10000 ? 1 : 2)} TB` : `${g.toFixed(g < 10 ? 1 : 0)} GB`);
const fmtR = (g) => (Number.isFinite(g) ? `${fmtG(g)}/s` : '不限');
const pc = (v) => `${(v * 100).toFixed(v < 0.001 ? 3 : 2)}%`;
const BUF_NAME = { none: '不缓冲', node: '本节点 Host 内存', cab: '本柜内存池', sn: '超节点内存池' };
const TGT_NAME = { ssd: '本地 SSD', biz: '远端存储（业务面）', param: '远端存储（参数面）', mem: '内存池里留的一份' };
const W_LIMIT = { host: 'Host 内存写入带宽', buf: '缓冲容量：写满以后只能按排空的速度写', link: '落盘链路', up: '出柜带宽（跨柜副本）' };
const D_LIMIT = { link: '每个节点的落盘链路', backend: '存储后端总带宽' };
const L_LIMIT = { link: '每个节点的读取链路', backend: '存储后端总带宽', host: 'Host 内存带宽' };

export function mountCkpt(host, opts = {}) {
  const p = { ...defaults(), ...(opts.params || {}) };
  host.innerHTML = `<div class="ck"><aside class="ck-par" data-mode="save"></aside>
    <main class="ck-main"><div class="ck-path"></div><canvas class="ck-grid"></canvas>
      <div class="ck-ctl"><button class="ck-play">暂停</button><input type="range" min="0" max="1000" value="0"><b class="ck-time"></b>
        <div class="seg ck-win"><button data-w="all" class="on">全程</button><button data-w="write">只看写入阶段</button></div></div>
      <canvas class="ck-charts"></canvas></main>
    <aside class="ck-kpi"></aside></div>`;
  const $ = (s) => host.querySelector(s), par = $('.ck-par'), pathEl = $('.ck-path'), grid = $('.ck-grid'), charts = $('.ck-charts'), kpi = $('.ck-kpi'), slider = $('.ck-ctl input');
  let mode = 'save', R = null, RS = null, RL = null, fo = null, cur = 0, playing = true, win = 'all', sel = 0, raf = 0, last = 0, timer = 0;

  // ---------- 参数 ----------
  const groups = [...new Set(PARAMS.map((x) => x.g))];
  par.innerHTML = '<div class="seg ck-mode"><button data-m="save" class="on">保存</button><button data-m="load">回滚加载</button></div>'
    + groups.map((g) => { const list = PARAMS.filter((x) => x.g === g), gm = list.every((x) => x.m === list[0].m) ? list[0].m || '' : '';
      return `<h4 data-m="${gm}">${g}</h4>` + list.map((x) => `<label title="${x.why}" data-m="${x.m || ''}"><span>${x.name}<i class="src" data-tag="${x.tag === '官方' || x.tag === 'ReMAP' ? '官方' : x.tag}">${x.tag}</i></span>${
        x.opts ? `<select data-id="${x.id}">${x.opts.map(([v, n]) => `<option value="${v}"${v === x.v ? ' selected' : ''}>${n}</option>`).join('')}</select>`
          : `<div class="rng"><input type="range" data-id="${x.id}" min="${x.min}" max="${x.max}" step="${x.step}" value="${x.v}"><em data-val="${x.id}">${x.v} ${x.unit}</em></div>`}</label>`).join(''); }).join('')
    + '<p class="hint">把指针停在参数名上可以看到取值依据。标"官方"的来自昇腾官网和华为云文档，"推算"是由官方数字算出来的，"假设"是官方没给、需要按实际项目改的。</p>';
  par.addEventListener('input', (e) => {
    const id = e.target.dataset.id; if (!id) return;
    const def = PARAMS.find((x) => x.id === id);
    p[id] = def.opts && typeof def.v === 'string' ? e.target.value : +e.target.value;
    const em = par.querySelector(`[data-val="${id}"]`); if (em) em.textContent = id === 'faultAt' && !p[id] ? '不注入' : `${p[id]} ${def.unit}`;
    clearTimeout(timer); timer = setTimeout(run, 60);
  });
  // 外面给了初始参数：把控件的值对上
  for (const x of PARAMS) { const el = par.querySelector(`[data-id="${x.id}"]`); if (el) el.value = p[x.id]; const em = par.querySelector(`[data-val="${x.id}"]`); if (em) em.textContent = `${p[x.id]} ${x.unit}`; }
  if (!p.faultAt) par.querySelector('[data-val="faultAt"]').textContent = '不注入';
  par.querySelector('.ck-mode').onclick = (e) => { const m = e.target.dataset.m; if (!m) return; mode = m; par.dataset.mode = m; par.querySelectorAll('.ck-mode button').forEach((b) => b.classList.toggle('on', b.dataset.m === m)); win = 'all'; run(); };

  // ---------- 计算 ----------
  // 走不通时（时间是无穷大）时间轴取仿真实际算到的时刻
  const fin = (v) => (Number.isFinite(v) ? v : Math.max(1, R.S.t[R.S.t.length - 1]));
  const tEnd = () => { const d = fin(R.tDurable), b = fin(R.tBlock); return win === 'write' && mode === 'save' ? Math.min(d * 1.03, Math.max(b * 1.8, d * 0.002)) : d * 1.03; };
  const idxAt = (t) => { const a = R.S.t; let lo = 0, hi = a.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (a[m] <= t) lo = m; else hi = m - 1; } return lo; };
  function run() {
    const q = opts.failed ? { ...p, failed: opts.failed } : p;   // 工作台里标的网络失效
    RS = simulate(q); RL = simulateLoad(q); R = mode === 'save' ? RS : RL;
    if (opts.onChange) opts.onChange({ ...p });
    sel = Math.min(sel, R.C.nodes - 1); fo = mode === 'save' ? faultOutcome(RS, sel) : null;
    cur = 0; playing = true; $('.ck-play').textContent = '暂停';
    const save = mode === 'save', off = {
      bufCap: p.buffer === 'none', replica: p.buffer === 'none', faultScope: !p.faultAt,
      ssdBw: save ? p.target !== 'ssd' : p.source !== 'ssd', backend: save ? p.target === 'ssd' : p.source === 'ssd' || p.source === 'mem',
      nic: save ? p.target !== 'param' : p.source !== 'param', icabUp: !save || (p.buffer !== 'sn' && p.replica !== 'sn'),
    };
    for (const id in off) par.querySelector(`[data-id="${id}"]`).closest('label').classList.toggle('off', off[id]);
    $('.ck-win').classList.toggle('hidden', !save);
    host.querySelectorAll('[data-w]').forEach((b) => b.classList.toggle('on', b.dataset.w === win));
    renderKpi(); draw();
  }

  // ---------- 结论 ----------
  const row = (k, v, note = '') => `<tr><td>${k}</td><td><b>${v}</b>${note ? `<span>${note}</span>` : ''}</td></tr>`;
  function remapBlock() {
    const a = avgRework(RS), impact = RL.restore + a.avg;
    return `<h4>给 ReMAP 的参数</h4><table>
      ${row('每次保存阻塞', fmtT(RS.tBlock), 'ReMAP 基线 4 秒，优化后 0.1 秒')}
      ${row('保存开销', pc(RS.overhead), 'ReMAP 基线 0.66%，优化后 0.08%')}
      ${row('恢复时间', fmtT(RL.restore), `固定 ${fmtT(p.fixed)} + 加载 ${fmtT(RL.tBlock)}；ReMAP 取 5 分钟`)}
      ${row('平均重算', fmtT(a.avg), `间隔的一半 ${fmtT(p.interval / 2)} + 这份还不能用的时间 ${fmtT(a.win)}`)}
      ${row('一次回滚平均影响', fmtT(impact), 'ReMAP 取 5 + 5 = 10 分钟')}</table>`;
  }
  function renderKpi() {
    const C = R.C;
    if (mode === 'load') {
      kpi.innerHTML = `<h4>结论</h4><p class="lead">${C.cross ? '任务倒换到热备超节点，在那边' : ''}从${TGT_NAME[C.loadSource]}把 ${fmtG(R.total)} 读回 ${C.npus} 张 NPU。${C.cross ? (C.loadSource !== p.source ? `热备超节点上没有${TGT_NAME[p.source]}，改从远端存储走业务面加载。` : '') + (p.failed ? '组网图上标的失效在原超节点，不影响这次加载。' : '') : p.source === 'ssd' || p.source === 'mem' ? '这个来源只有原节点还在时才可用，倒换到别的超节点用不上。' : ''}</p><table>
        ${row('加载检查点', fmtT(R.tBlock))}${row('固定耗时', fmtT(p.fixed), '进程拉起、建链、图编译等，假设值')}
        ${row('恢复时间合计', fmtT(R.restore), 'ReMAP 取 5 分钟，原始基线 10 分钟')}${row('加载卡在', L_LIMIT[R.loadLimit])}</table>
        ${remapBlock()}<h4>各段能力</h4><table>
        ${row('读取链路', `${fmtR(C.loadNode)} / 节点`, Number.isFinite(C.loadBackend) ? `合计 ${fmtR(C.loadNode * C.nodes)}，存储后端 ${fmtR(C.loadBackend)}` : '')}
        ${row('Host 内存', `${fmtR(C.hostFull)} / 节点`)}</table><h4>选中的节点</h4><div class="ck-sel"></div>`;
      return;
    }
    const direct = p.buffer === 'none', gap = R.tDurable - R.tBlock;
    const dead = !Number.isFinite(R.tDurable);
    const verdict = dead ? '落盘走不通：有节点的落盘链路全部失效（看组网图上标的失效），数据排不出去。这种配置下得不到可用的检查点。' : direct ? '直接落盘：数据全部写到落盘位置之前训练一直停着。'
      : R.backP ? `缓冲被写满，后面的数据只能等前面的排出去才能写，训练停顿被拉长。${C.rep ? '做了副本以后可用的缓冲只剩一半。' : ''}可以加大缓冲、扩大内存池范围，或者换更快的落盘位置。`
        : '缓冲装得下整份检查点：训练只停写内存的这一小段，落盘在后台慢慢排。';
    let fb = '';
    if (fo) {
      const where = p.faultScope === 'cab' ? `计算柜 ${Math.floor(sel / T.nodes) + 1} 整柜` : `计算柜 ${Math.floor(sel / T.nodes) + 1} 的节点 ${(sel % T.nodes) + 1}`;
      const why = fo.writing ? '这时检查点还没写完。' : fo.lost > R.total * 1e-6 ? `掉电范围的内存里还有 ${fmtG(fo.lost)} 没落盘，${fo.prot ? '但别处有副本。' : '这份检查点不完整。'}` : '这时掉电范围里的数据已经全部落盘。';
      fb = `<h4>掉电后果</h4><p class="lead">${fmtT(fo.at)} 时${where}掉电。${why}</p><table>
        ${row('这份检查点', fo.usable ? '还能用' : '作废')}${row('回到', fo.usable ? '这一份' : '上一份')}${row('要重算', fmtT(fo.rework), fo.usable ? '只重算保存之后的这一段' : `多退一个保存间隔 ${fmtT(p.interval)}`)}</table>`;
    }
    kpi.innerHTML = `<h4>结论</h4><p class="lead">${verdict}</p><table>
      ${row('训练停顿', fmtT(R.tBlock))}
      ${row('全部落盘', fmtT(R.tDurable), dead ? '有节点的落盘链路全部失效' : R.fits ? '在下一次保存之前排完' : '下一次保存到来时还没排完，会越积越多')}
      ${direct ? '' : row('只在内存里的时间', fmtT(gap), C.rep ? '有副本，副本范围以内的掉电不丢' : '这段时间里持有数据的节点掉电，这份检查点就作废')}
      ${direct ? '' : row('缓冲峰值', `${fmtG(R.peak)} / ${fmtG(R.cap)}`, R.backP ? '写满，出现反压' : `占 ${Math.round((R.peak / R.cap) * 100)}%`)}
      ${row('写入卡在', W_LIMIT[R.writeLimit])}${row('排空卡在', D_LIMIT[R.drainLimit])}</table>
      ${fb}${remapBlock()}<h4>各段能力</h4><table>
      ${row('NPU 灵衢带宽', `${fmtR(C.npuUb)} / 张`, '官方 1.68 TB/s 双向的一半')}
      ${row('Host 内存写入', `${fmtR(C.hostNode)} / 节点`, `合计 ${fmtR(C.hostNode * C.nodes)}${C.rep ? '，另一半留给别人的副本' : ''}`)}
      ${row('落盘链路', `${fmtR(C.drainNode)} / 节点`, `合计 ${fmtR(C.drainNode * C.nodes)}${C.backend < Infinity ? `，存储后端 ${fmtR(C.backend)}` : ''}`)}
      ${p.buffer === 'sn' || p.replica === 'sn' ? row('出柜带宽', `${fmtR(C.cabUp)} / 柜`, '出柜光链路，单向') : ''}</table>
      <h4>选中的节点</h4><div class="ck-sel"></div>`;
  }

  // ---------- 画 ----------
  const fit = (cv) => { const r = cv.getBoundingClientRect(), d = devicePixelRatio || 1; if (cv.width !== Math.round(r.width * d) || cv.height !== Math.round(r.height * d)) { cv.width = Math.round(r.width * d); cv.height = Math.round(r.height * d); } const c = cv.getContext('2d'); c.setTransform(d, 0, 0, d, 0, 0); return [c, r.width, r.height]; };
  const tiles = [];
  function draw() {
    if (!R) return;
    const k = idxAt(cur), S = R.S, sn = S.snaps[k], C = R.C, load = mode === 'load', direct = !load && p.buffer === 'none', N = C.nodes, U = T.npuPerNode;
    const done = S.done[k], writing = S.writing[k], waiting = S.waiting[k], occ = S.occ[k], per = S.persisted[k], dead = fo && cur >= fo.at;
    const phase = load ? (done < C.npus ? '正在加载检查点' : '加载完成') : dead ? `掉电 · 这份检查点${fo.usable ? '还能用' : '作废'}`
      : done < C.npus ? (direct ? '直接落盘，训练停着' : waiting ? '缓冲写满，写入在等排空' : '写入缓冲，训练停着') : per < R.total * 0.999999 ? '训练已恢复，后台排空' : '全部落盘';
    slider.value = Math.round((cur / tEnd()) * 1000); $('.ck-time').textContent = `${fmtT(cur)} · ${phase}`;
    // 数据路径
    const bar = (v, col) => `<i class="bar"><u style="width:${Math.min(100, v * 100).toFixed(1)}%;background:${col}"></u></i>`;
    const dot = (col) => `<i class="dot" style="background:${col}"></i>`;
    if (load) {
      const cap = Math.min(C.loadNode * N, C.loadBackend, C.hostFull * N);
      pathEl.innerHTML = `<div class="st"><b>来源</b><em>${TGT_NAME[p.source]}</em><span>已读出 ${fmtG(per)} / ${fmtG(R.total)}</span>${bar(per / R.total, COL.drain)}</div>
        <div class="ar"><span>读取 <b>${fmtR(S.drain[k])}</b></span>${bar(S.drain[k] / cap, COL.drain)}<small>能力 ${fmtR(cap)}</small></div>
        <div class="st"><b>中转</b><em>Host 内存</em><span>数据不停留，直接写进 NPU</span>${bar(0, COL.write)}</div>
        <div class="ar"><span>写入 <b>${fmtR(S.write[k])}</b></span>${bar(S.write[k] / cap, COL.write)}<small>能力 ${fmtR(C.hostFull * N)}</small></div>
        <div class="st"><b>NPU 片上内存</b><em>${C.npus} 张</em><span>${dot(COL.write)}加载中 ${writing}${dot(COL.done)}已加载 ${done}</span>${bar(done / C.npus, COL.done)}</div>`;
    } else {
      const wCap = direct ? Math.min(C.drainNode * N, C.backend) : C.hostNode * N, dCap = Math.min(C.drainNode * N, C.backend);
      pathEl.innerHTML = `<div class="st"><b>NPU 片上内存</b><em>${C.npus} 张</em><span>${dot(COL.write)}写入中 ${writing}${dot(COL.wait)}等待 ${waiting}${dot(COL.done)}已写完 ${done}</span>${bar(done / C.npus, COL.done)}</div>
        <div class="ar"><span>写入 <b>${fmtR(S.write[k])}</b></span>${bar(S.write[k] / wCap, COL.write)}<small>能力 ${fmtR(wCap)}</small></div>
        <div class="st${direct ? ' off' : ''}"><b>缓冲</b><em>${BUF_NAME[p.buffer]}${C.rep ? ' · 有副本' : ''}</em><span>${direct ? '数据不在内存里停留' : `水位 ${fmtG(occ)} / ${fmtG(R.cap)}`}</span>${bar(direct ? 0 : occ / R.cap, COL.write)}</div>
        <div class="ar"><span>排空 <b>${fmtR(S.drain[k])}</b></span>${bar(S.drain[k] / dCap, COL.drain)}<small>能力 ${fmtR(dCap)}</small></div>
        <div class="st"><b>落盘</b><em>${TGT_NAME[p.target]}</em><span>已落盘 ${fmtG(per)} / ${fmtG(R.total)}</span>${bar(per / R.total, COL.done)}</div>`;
    }
    // 节点网格：一列一个计算柜，一格一个节点。保存时格子里的水位是这个节点的缓冲占用；加载时是已加载的比例。上面一排 8 个点是 8 张 NPU
    {
      const [c, W, H] = fit(grid); c.clearRect(0, 0, W, H);
      const cw = Math.min(74, (W - 8) / p.cabs), x0 = (W - cw * p.cabs) / 2, th = (H - 22) / T.nodes;
      c.font = '11px system-ui'; c.textAlign = 'center'; tiles.length = 0;
      for (let n = 0; n < N; n++) {
        const cb = Math.floor(n / T.nodes), r = n % T.nodes, x = x0 + cb * cw + 2, y = 4 + (T.nodes - 1 - r) * th, w = cw - 4, h = th - 3;
        const rem = sn.rem[n], o = sn.occ[n], st = rem > 1e-6 ? 'write' : !load && o > R.need[n] * 1e-4 ? 'drain' : 'done', gone = dead && fo.failed.includes(n);
        c.fillStyle = '#fff'; c.fillRect(x, y, w, h);
        const lvl = load || direct ? 0 : Math.min(1, o / C.bufNode);
        if (lvl > 0) { c.fillStyle = st === 'drain' ? 'rgba(217,134,19,0.32)' : 'rgba(43,127,217,0.28)'; c.fillRect(x, y + h * (1 - lvl), w, h * lvl); }
        if ((load || direct) && rem > 1e-6) { c.fillStyle = 'rgba(43,127,217,0.18)'; c.fillRect(x, y, w * (1 - rem / R.need[n]), h); }
        const dw = Math.min(5, (w - 6) / U - 1);
        for (let u = 0; u < U; u++) { c.fillStyle = (sn.done[n] >> u) & 1 ? COL.done : COL.write; c.fillRect(x + 3 + u * (dw + 1), y + 3, dw, 4); }
        if (gone) { c.fillStyle = 'rgba(217,58,58,0.3)'; c.fillRect(x, y, w, h); c.strokeStyle = COL.fault; c.lineWidth = 1.5; c.beginPath(); c.moveTo(x + 3, y + 3); c.lineTo(x + w - 3, y + h - 3); c.moveTo(x + w - 3, y + 3); c.lineTo(x + 3, y + h - 3); c.stroke(); }
        c.strokeStyle = gone ? COL.fault : n === sel ? COL.ink : st === 'write' ? COL.write : st === 'drain' ? COL.drain : COL.done; c.lineWidth = n === sel || gone ? 2 : 1; c.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
        tiles.push([x, y, w, h, n]);
        if (r === 0) { c.fillStyle = COL.muted; c.fillText(p.cabs > 8 ? `${cb + 1}` : `计算柜 ${cb + 1}`, x + w / 2, H - 5); }
      }
    }
    // 选中节点
    const box = kpi.querySelector('.ck-sel');
    if (box) {
      const n = sel, rem = sn.rem[n], o = sn.occ[n], st = load ? (rem > 1e-6 ? '加载中' : '已加载') : rem > 1e-6 ? '写入中' : o > R.need[n] * 1e-4 ? '排空中' : '已落盘';
      box.innerHTML = `<b>计算柜 ${Math.floor(n / T.nodes) + 1} · 节点 ${(n % T.nodes) + 1}</b><span class="pill" data-st="${rem > 1e-6 ? 'active' : st === '排空中' ? 'warn' : 'ok'}">${st}</span>
        <table><tr><td>${load ? '要加载' : '要保存'}</td><td>${fmtG(R.need[n])}</td></tr><tr><td>${load ? '已加载' : '已写入'}</td><td>${fmtG(R.need[n] - rem)}（${Math.round((1 - rem / R.need[n]) * 100)}%）</td></tr>
        ${load ? '' : `<tr><td>缓冲占用</td><td>${direct ? '—' : `${fmtG(o)} / ${fmtG(C.bufNode)}${o > C.bufNode * 1.001 ? '，超出部分借用池里别的节点' : ''}`}</td></tr>`}
        <tr><td>8 张 NPU</td><td>${Array.from({ length: U }, (_, u) => dot((sn.done[n] >> u) & 1 ? COL.done : COL.write)).join('')} ${load ? '加载完' : '写完'} ${Array.from({ length: U }, (_, u) => (sn.done[n] >> u) & 1).reduce((a, b) => a + b, 0)} / ${U}</td></tr></table>`;
    }
    // 曲线
    {
      const [c, W, H] = fit(charts); c.clearRect(0, 0, W, H);
      const t1 = tEnd(), prog = { title: '进度', unit: '%', ser: [[S.done.map((v) => (v / C.npus) * 100), COL.write, load ? '加载完的 NPU' : '写完的 NPU'], [S.persisted.map((v) => (v / R.total) * 100), COL.done, load ? '已加载的数据' : '已落盘']] };
      const defs = load ? [{ title: '加载速率', unit: 'r', ser: [[S.write, COL.write, '读出并写入 NPU']] }, prog] : [
        { title: '写入速率', unit: 'r', ser: [[S.write, COL.write, '写入'], ...(p.buffer === 'sn' || p.replica === 'sn' ? [[S.cross, '#7a5bd0', p.replica === 'sn' ? '跨柜副本流量' : '其中跨柜借用']] : [])] },
        { title: '排空速率', unit: 'r', ser: [[S.drain, COL.drain, '排空']] },
        { title: '缓冲水位', unit: 'g', ser: [[S.occ, COL.write, '水位']], cap: direct ? null : R.cap }, prog];
      const cols = 2, rowsN = defs.length / 2, gw = W / cols, gh = H / rowsN;
      defs.forEach((d, i) => chart(c, (i % cols) * gw + 6, Math.floor(i / cols) * gh + 4, gw - 12, gh - 8, d, S.t, t1));
    }
  }
  function chart(c, x, y, w, h, d, tt, t1) {
    const L = 70, Tp = 26, B = 20, px = x + L, py = y + Tp, pw = w - L - 8, ph = h - Tp - B, load = mode === 'load';
    const i1 = Math.min(tt.length - 1, idxAt(t1) + 1);
    let max = d.cap || 0; for (const [a] of d.ser) for (let i = 0; i <= i1; i++) if (a[i] > max) max = a[i];
    if (d.unit === '%') max = 100; max = max * 1.08 || 1;
    const X = (t) => px + (t / t1) * pw, Y = (v) => py + ph - (v / max) * ph;
    c.fillStyle = '#fff'; c.fillRect(x, y, w, h); c.strokeStyle = COL.line; c.lineWidth = 1; c.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    // 训练停着的这一段垫一层底色
    if (!load) { c.fillStyle = 'rgba(201,84,74,0.09)'; c.fillRect(px, py, Math.min(pw, (R.tBlock / t1) * pw), ph); }
    c.font = '600 12px system-ui'; c.fillStyle = COL.ink; c.textAlign = 'left'; c.fillText(d.title, x + 8, y + 16);
    c.font = '11px system-ui'; let lx = x + 8 + c.measureText(d.title).width + 30;
    for (const [, col, name] of d.ser) { c.fillStyle = col; c.fillRect(lx, y + 10, 10, 3); c.fillStyle = COL.muted; c.fillText(name, lx + 14, y + 16); lx += c.measureText(name).width + 30; }
    const lab = (v) => (d.unit === '%' ? `${Math.round(v)}%` : d.unit === 'g' ? fmtG(v) : fmtR(v));
    c.textAlign = 'right'; c.fillStyle = COL.muted;
    for (const f of [0, 0.5, 1]) { const v = (max / 1.08) * f, yy = Y(v); c.fillText(f ? lab(v) : '0', px - 5, yy + 4); c.strokeStyle = COL.line; c.beginPath(); c.moveTo(px, yy + 0.5); c.lineTo(px + pw, yy + 0.5); c.stroke(); }
    c.textAlign = 'center'; for (const f of [0, 0.5, 1]) c.fillText(fmtT(t1 * f).replace(' ', ''), px + pw * f - (f === 1 ? 14 : f ? 0 : -8), y + h - 5);
    if (d.cap) { c.strokeStyle = COL.wait; c.setLineDash([4, 3]); c.beginPath(); c.moveTo(px, Y(d.cap)); c.lineTo(px + pw, Y(d.cap)); c.stroke(); c.setLineDash([]); c.fillStyle = COL.wait; c.textAlign = 'right'; c.fillText('缓冲容量', px + pw - 4, Y(d.cap) - 4); }
    c.save(); c.beginPath(); c.rect(px, py - 2, pw, ph + 4); c.clip();
    for (const [a, col] of d.ser) { c.strokeStyle = col; c.lineWidth = 1.8; c.beginPath(); for (let i = 0; i <= i1; i++) { const xx = X(tt[i]), yy = Y(a[i]); if (i) c.lineTo(xx, yy); else c.moveTo(xx, yy); } c.stroke(); }
    if (fo && fo.at <= t1) { c.strokeStyle = COL.fault; c.lineWidth = 1.5; c.setLineDash([5, 3]); c.beginPath(); c.moveTo(X(fo.at), py); c.lineTo(X(fo.at), py + ph); c.stroke(); c.setLineDash([]); }
    c.strokeStyle = COL.ink; c.lineWidth = 1; c.beginPath(); c.moveTo(X(cur) + 0.5, py); c.lineTo(X(cur) + 0.5, py + ph); c.stroke();
    c.restore();
    c.textAlign = 'left'; c.font = '10.5px system-ui';
    if (!load && R.tBlock < t1) { c.fillStyle = COL.wait; c.fillText('训练恢复', Math.min(px + pw - 50, X(R.tBlock) + 4), py + 11); }
    if (fo && fo.at <= t1) { c.fillStyle = COL.fault; c.fillText('掉电', Math.min(px + pw - 28, X(fo.at) + 4), py + 24); }
  }

  // ---------- 回放 ----------
  const frame = (now) => {
    raf = requestAnimationFrame(frame);
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (!R) return;
    if (playing) { cur += (tEnd() / 12) * dt; if (cur >= tEnd()) { cur = tEnd(); playing = false; $('.ck-play').textContent = '重放'; } draw(); }
  };
  $('.ck-play').onclick = () => { if (cur >= tEnd() - 1e-9) cur = 0; playing = !playing; $('.ck-play').textContent = playing ? '暂停' : '播放'; draw(); };
  slider.oninput = () => { playing = false; $('.ck-play').textContent = '播放'; cur = (slider.value / 1000) * tEnd(); draw(); };
  $('.ck-win').onclick = (e) => { const w = e.target.dataset.w; if (!w) return; win = w; host.querySelectorAll('[data-w]').forEach((b) => b.classList.toggle('on', b.dataset.w === w)); cur = 0; playing = true; $('.ck-play').textContent = '暂停'; draw(); };
  grid.onclick = (e) => {
    const r = grid.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, hit = tiles.find((q) => x >= q[0] && x <= q[0] + q[2] && y >= q[1] && y <= q[1] + q[3]);
    if (!hit) return; sel = hit[4];
    if (mode === 'save' && p.faultAt) { fo = faultOutcome(RS, sel); renderKpi(); }   // 掉电位置跟着选中的节点走
    draw();
  };
  const ro = new ResizeObserver(() => draw()); ro.observe(host);
  run(); last = performance.now(); raf = requestAnimationFrame(frame);
  return { dispose() { cancelAnimationFrame(raf); ro.disconnect(); clearTimeout(timer); }, get state() { return { R, RS, RL, fo, cur, p, mode }; }, seek(t) { playing = false; $('.ck-play').textContent = '播放'; cur = t; draw(); } };
}
