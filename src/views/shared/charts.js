// 轻量时间序列图（Canvas），无第三方依赖
export const SERIES_COLORS = ['#2b7fd9', '#d98613', '#8a5cd6', '#2f9e5b'];

export class Chart {
  // band = [下沿序列 key, 上沿序列 key]：把两条线之间的差距涂成浅色（例如实际进度和不出故障时的进度之间的落后量）
  constructor(parent, { title, unit = '', series, min = 0, max = 100, digits = 0, ref = null, window = 900, auto = false, span = 40, legend = '', band = null }) {
    Object.assign(this, { unit, series, min, max, digits, ref, window, auto, span, legend2: legend, band });
    const el = (this.el = document.createElement('div'));
    el.className = 'chart';
    el.innerHTML = `<div class="chart-head"><b>${title}</b><span class="unit">${unit}</span></div><div class="chart-legend"></div><canvas></canvas>`;
    parent.appendChild(el);
    this.canvas = el.querySelector('canvas');
    this.legend = el.querySelector('.chart-legend');
    this.unitEl = el.querySelector('.unit');
    this.setSeries(series);
  }

  // 切换数据序列（例如切换到另一个 POD）
  setSeries(series) {
    this.series = series;
    this.legend.innerHTML = '';
    this.vals = series.map((s, i) => {
      const item = document.createElement('span');
      // 紧凑图例：名字太长时只留色块和当前值，名字放到悬停提示里
      const short = this.legend2 === 'short' && s.label.length > 6 && series.length > 1;
      item.innerHTML = `<i style="background:${s.dash ? `repeating-linear-gradient(90deg, ${s.color || SERIES_COLORS[i]} 0 3px, transparent 3px 5px)` : s.color || SERIES_COLORS[i]}"></i>${short ? '' : s.label + ' '}<em></em>`;
      item.title = s.label;
      this.legend.appendChild(item);
      return item.querySelector('em');
    });
  }

  // range = { t0, t1, zero, marks: [{ t, label, color }], pins: [{ t, n, color, cur }] }：按时间画一段过程（横轴 T+秒）；不传则画整个滚动窗口
  // marks 是带文字的竖线；pins 是曲线上方带步骤编号的小圆点（只有 cur 那一个带一条浅竖线），用来把曲线和步骤对上
  // segs = [{ t0, t1, label, tint }]：把 t0..t1 分成首尾相接的几段，每段单独缩放（宽度按时长的 0.3 次方分配），
  // 这样 30 秒的降速和十几分钟的恢复能画在一张图上都看得清。每段下面写它的真实时长，不再画等间隔的时间刻度
  draw(hist, range = null) {
    const cv = this.canvas, dpr = Math.min(devicePixelRatio || 1, 2);
    const w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return;
    if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const g = cv.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);

    const ht = hist.t;
    let k0 = 0, k1 = ht.length;
    if (range) { while (k0 < ht.length && ht[k0] < range.t0) k0++; while (k1 > k0 + 1 && ht[k1 - 1] > range.t1) k1--; }   // 只画 t0..t1 这一段
    let lo = this.auto ? Infinity : this.min, hi = this.auto ? -Infinity : this.max;
    for (const s of this.series) {
      const d = hist.data[s.key]; if (!d) continue;
      for (let k = k0; k < Math.min(k1, d.length); k++) { const v = d[k]; if (v < lo) lo = v; if (v > hi) hi = v; }   // 空值（NaN）两个比较都不成立，自动跳过
    }
    if (!(hi > lo)) { lo = this.min; hi = this.max; }
    if (this.auto && hi - lo < this.span) { const m = (hi + lo) / 2; lo = m - this.span / 2; hi = m + this.span / 2; }
    let gmin = this.auto ? lo : this.min, gmax = this.auto ? hi : this.max;
    if (range && !this.auto) { gmin = Math.min(gmin, lo); if (hi > gmax * 1.03) { const unit = hi >= 20 ? 10 : Math.pow(10, Math.floor(Math.log10(hi))) / 2; gmax = Math.ceil(hi / unit) * unit; } hi = Math.max(hi, gmax); }   // 数据明显超出预设上限时才把上限往上取整（正常的小幅抖动不算）
    const pad = (hi - lo) * 0.06; lo -= pad; hi += pad;
    const L = 30, R = 4, T = range ? (range.pins ? 17 : 13) : 4, B = range ? 13 : 4;
    const segs = range && range.segs && range.segs.length > 1 ? range.segs : null;
    let xt = range ? (t) => L + ((t - range.t0) / (range.t1 - range.t0)) * (w - L - R) : null, segX = null;
    if (segs) {
      // 有名字的阶段至少留出写得下名字和时长的宽度；正常运行的前后两段不用太宽
      const wt = segs.map((q) => { const p = Math.pow(Math.max(1, q.t1 - q.t0), 0.3); return q.label ? Math.max(4.2, p) : Math.min(3, p * 0.75); }), sum = wt.reduce((a, b) => a + b, 0);
      let acc = 0; segX = segs.map((q, i) => { const a = acc / sum; acc += wt[i]; return [L + a * (w - L - R), L + (acc / sum) * (w - L - R)]; });
      xt = (t) => { let i = segs.findIndex((q) => t < q.t1); if (i < 0) i = segs.length - 1; const q = segs[i], [a, b] = segX[i], k = Math.max(0, Math.min(1, (t - q.t0) / Math.max(1e-9, q.t1 - q.t0))); return a + (b - a) * k; };
    }
    if (this.unitEl) this.unitEl.textContent = this.unit + (segs ? ' · 横轴分段缩放' : '');
    const X = range ? (i) => xt(ht[i]) : (i, n) => L + ((this.window - n + i) / (this.window - 1)) * (w - L - R);
    const Yv = (v) => T + (1 - (v - lo) / (hi - lo)) * (h - T - B);
    if (segs) {
      const dur = (v) => (v < 90 ? `${Math.round(v)} 秒` : `${+(v / 60).toFixed(1)} 分钟`);
      g.font = '9px system-ui'; g.textBaseline = 'alphabetic'; g.textAlign = 'center';
      segs.forEach((q, i) => {
        const [a, b] = segX[i];
        if (q.tint) { g.fillStyle = q.tint; g.fillRect(a, T, b - a, h - T - B); }
        if (i) { g.strokeStyle = 'rgba(96,106,118,0.55)'; g.lineWidth = 1; g.beginPath(); g.moveTo(a, h - B); g.lineTo(a, h - B + 3); g.stroke(); }
        if (!q.label) return;
        const full = `${q.label} ${dur(q.t1 - q.t0)}`, text = g.measureText(full).width <= b - a - 4 ? full : g.measureText(dur(q.t1 - q.t0)).width <= b - a - 2 ? dur(q.t1 - q.t0) : '';
        if (text) { g.fillStyle = 'rgba(70,80,92,0.95)'; g.fillText(text, (a + b) / 2, h - 2); }
      });
    } else if (range) {
      // 时间轴（相对故障注入时刻）与事件竖线
      const span = range.t1 - range.t0, stepT = [2, 5, 10, 20, 30, 60, 120, 300, 600, 1200, 1800, 3600, 7200, 14400].find((v) => span / v <= 5) || 28800;
      const lab = (s) => (s < 60 ? `+${s}s` : s < 3600 ? `+${+(s / 60).toFixed(1)}分` : `+${+(s / 3600).toFixed(1)}时`);
      g.font = '9px system-ui'; g.textBaseline = 'alphabetic'; g.textAlign = 'center'; g.fillStyle = 'rgba(96,106,118,0.9)';
      for (let s = 0; range.zero + s < range.t1; s += stepT) { const x = xt(range.zero + s); if (x > L + 6) g.fillText(s ? lab(s) : '注入', x, h - 2); }
      const used = [[], []];
      for (const mk of range.marks || []) {
        if (mk.t < range.t0 || mk.t > range.t1) continue;
        const x = xt(mk.t), half = mk.label.length > 1 ? 10 : 5;
        g.strokeStyle = mk.color; g.globalAlpha = 0.5; g.lineWidth = 1;
        g.beginPath(); g.moveTo(x, T - 1); g.lineTo(x, h - B); g.stroke(); g.globalAlpha = 1;
        // 标号放在顶上一行；挤不下时放到第二行，再挤不下就只画线
        const row = used.findIndex((u) => !u.some(([ux, uh]) => Math.abs(ux - x) < uh + half + 1));
        if (row < 0) continue;
        used[row].push([x, half]);
        g.font = '600 9px system-ui';
        if (row) { const tw = half * 2 + 2; g.fillStyle = 'rgba(255,255,255,0.85)'; g.fillRect(x - tw / 2, T + 1, tw, 11); }
        g.fillStyle = mk.color; g.fillText(mk.label, x, row ? T + 10 : 9);
      }
    }

    g.font = '9.5px system-ui'; g.textBaseline = 'middle'; g.textAlign = 'right';
    for (let k = 0; k <= 2; k++) {
      const v = gmin + ((gmax - gmin) * k) / 2, y = Yv(v);
      g.strokeStyle = 'rgba(20,26,34,0.08)'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(L, y); g.lineTo(w - R, y); g.stroke();
      g.fillStyle = 'rgba(96,106,118,0.9)'; g.fillText(v.toFixed(this.digits), L - 4, y);
    }
    if (this.ref) {
      const y = Yv(this.ref.v);
      g.setLineDash([4, 3]); g.strokeStyle = 'rgba(217,58,58,0.6)';
      g.beginPath(); g.moveTo(L, y); g.lineTo(w - R, y); g.stroke(); g.setLineDash([]);
      g.textAlign = 'left'; g.fillStyle = 'rgba(200,50,50,0.85)'; g.fillText(this.ref.label, L + 3, y - 6); g.textAlign = 'right';
    }
    if (this.band) {
      const a = hist.data[this.band[0]], b = hist.data[this.band[1]], n = a && b ? Math.min(k1, a.length, b.length) : 0;
      if (n > k0 + 1) {
        g.fillStyle = 'rgba(217,134,19,0.16)'; g.beginPath();
        for (let k = k0; k < n; k++) { const x = X(k, a.length), y = Yv(b[k]); k > k0 ? g.lineTo(x, y) : g.moveTo(x, y); }
        for (let k = n - 1; k >= k0; k--) g.lineTo(X(k, a.length), Yv(a[k]));
        g.closePath(); g.fill();
      }
    }
    this.series.forEach((s, i) => {
      const d = hist.data[s.key]; if (!d || !d.length) return;
      const n = Math.min(k1, d.length); if (n <= k0) return;
      g.strokeStyle = s.color || SERIES_COLORS[i]; g.lineWidth = s.dash ? 1.2 : 1.8; g.lineJoin = 'round';
      g.setLineDash(s.dash ? [4, 3] : []);
      g.beginPath();
      // 空值（任务停着、没有这个量）处断开，不连线
      let pen = false;
      for (let k = k0; k < n; k++) { const v = d[k]; if (v !== v) { pen = false; continue; } const x = X(k, d.length), y = Yv(v); pen ? g.lineTo(x, y) : g.moveTo(x, y); pen = true; }
      g.stroke(); g.setLineDash([]);
      this.vals[i].textContent = d[n - 1] !== d[n - 1] ? '—' : d[n - 1].toFixed(this.digits);
    });
    if (range && range.pins) {
      const rows = [[], []];
      g.textAlign = 'center'; g.textBaseline = 'middle';
      for (const p of range.pins) {
        if (p.t < range.t0 || p.t > range.t1) continue;
        const x = Math.max(L + 7, Math.min(w - R - 7, xt(p.t)));
        if (p.cur) { g.strokeStyle = p.color; g.globalAlpha = 0.55; g.lineWidth = 1; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(x, T); g.lineTo(x, h - B); g.stroke(); g.setLineDash([]); g.globalAlpha = 1; }
        // 挨得太近的编号放到第二行
        const row = rows[0].some((ux) => Math.abs(ux - x) < 14) ? 1 : 0;
        if (row && rows[1].some((ux) => Math.abs(ux - x) < 14)) continue;
        rows[row].push(x);
        const y = 7 + row * 14, r = p.cur ? 6.5 : 5.5;
        g.fillStyle = '#fff'; g.beginPath(); g.arc(x, y, r + 1.5, 0, Math.PI * 2); g.fill();
        g.fillStyle = p.color; g.globalAlpha = p.cur ? 1 : 0.8; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); g.globalAlpha = 1;
        g.fillStyle = '#fff'; g.font = '600 9px system-ui'; g.fillText(String(p.n), x, y + 0.5);
      }
    }
  }
}

/**
 * 把记录下来的阶段编号（0 正常，1 降速，2 故障处理中，3 加载检查点，4 重算）切成首尾相接的几段，给 Chart.draw 的 range.segs 用。
 * 各阶段时长相差不大（不到 4 倍）时返回 null，照常按等比例画。
 */
const PHASE = { 1: ['降速', 'rgba(217,134,19,0.11)'], 2: ['故障处理', 'rgba(120,130,140,0.13)'], 3: ['加载检查点', 'rgba(120,130,140,0.13)'], 4: ['重算', 'rgba(43,127,217,0.09)'], 5: ['任务中断', 'rgba(229,56,59,0.08)'] };
export function phaseSegs(hist, key, t0, t1) {
  const ph = hist.data[key], ht = hist.t; if (!ph) return null;
  const runs = [];
  for (let k = 0; k < Math.min(ht.length, ph.length); k++) {
    if (ht[k] < t0 || ht[k] > t1) continue;
    const c = ph[k], last = runs[runs.length - 1];
    if (last && last.c === c) continue;
    if (last) last.t1 = ht[k];
    runs.push({ c, t0: last ? ht[k] : t0, t1 });
  }
  // 一闪而过的片段（不到 2 秒）并到前一段里，免得切得太碎
  const out = [];
  for (const r of runs) { const p = out[out.length - 1]; if (p && (r.t1 - r.t0 < 2 || p.c === r.c)) p.t1 = r.t1; else out.push({ ...r }); }
  const named = out.filter((r) => PHASE[r.c]);
  if (named.length < 2) return null;
  const d = named.map((r) => r.t1 - r.t0);
  if (Math.max(...d) / Math.max(1, Math.min(...d)) < 4) return null;
  return out.map((r) => ({ t0: r.t0, t1: r.t1, label: PHASE[r.c] ? PHASE[r.c][0] : '', tint: PHASE[r.c] ? PHASE[r.c][1] : null }));
}

/**
 * NPU 频率聚类图：每条线是一张 NPU 的频率随时间的变化。
 * 所有卡一起降：一大束线从同一个高度同时折下来，落到同一个高度，还是一束；个别卡掉队：只有几条线离开大部队。
 * 线的颜色跟着频率走（接近额定是蓝色，降下来是橙色）。淡的是全部的卡，深的是抽出来的几十张，便于看清单张卡的走势。
 * 右边的小柱是最新一次采样的分布，也就是聚类看到的东西：一个峰就是一类。
 * 降频只有两三秒，判定要看三十秒，所以横轴分成两段：降下来的那几秒放大，后面稳住的部分压短，时间都标真实值。
 * cluster = { series: { t, f, n, k }, groups, n, drop, zero }（仿真里 clusterOf 的结果；zero 是故障注入的时刻）
 */
export class ClusterChart {
  constructor(parent, { title, cluster }) {
    this.cluster = cluster;
    const el = (this.el = document.createElement('div'));
    el.className = 'chart cluster';
    const num = (v) => v.toLocaleString('en-US'), p = (v) => `${Math.round(v * 100)}%`, d = cluster.drop;
    el.innerHTML = `<div class="chart-head"><b>${title}</b><span class="unit">% 额定频率 · 横轴分段缩放</span></div><div class="chart-legend"><span>每条线是一张 NPU，共 <em>${num(cluster.n)}</em> 张</span>`
      + (d ? `<span>降频前 <em>${p(d.from)}</em></span>` : '')
      + cluster.groups.map((q) => `<span><i style="background:${q.center < 0.95 ? '#d98613' : '#2b7fd9'}"></i>现在 ${num(q.n)} 张在 <em>${p(q.center)}</em></span>`).join('')
      + `<span>分出 <em>${cluster.groups.length}</em> 类</span></div><canvas></canvas>`;
    parent.appendChild(el);
    this.canvas = el.querySelector('canvas');
    this.drawn = '';
  }

  draw() {
    const cv = this.canvas, dpr = Math.min(devicePixelRatio || 1, 2), w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return;
    const key = `${w}x${h}@${dpr}`; if (key === this.drawn) return;   // 数据是判定那一刻的快照，尺寸不变就不用重画
    this.drawn = key;
    cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const { series: S, zero } = this.cluster, { t, f, n: N, k: K } = S;
    // 纵轴范围
    let lo = 1; for (let i = 0; i < f.length; i++) if (f[i] < lo) lo = f[i];
    lo = Math.max(0, Math.floor((lo - 0.04) * 20) / 20); const hi = 1.03;
    const L = 30, HIST = 34, R = 4 + HIST, T = 6, B = 14, PW = w - L - R, Y = (v) => T + (1 - (v - lo) / (hi - lo)) * (h - T - B);
    // 横轴：找到开始下降的时刻，把它前 2 秒到后 5 秒放大到 58% 的宽度
    const mean = (j) => { let s = 0, c = 0; for (let i = 0; i < N; i++) { const v = f[i * K + j]; if (v === v) { s += v; c++; } } return c ? s / c : NaN; };
    const m0 = mean(0); let jd = -1; for (let j = 1; j < K; j++) if (mean(j) < m0 - 0.02) { jd = j; break; }
    const t0 = t[0], t1 = t[K - 1], za = jd > 0 ? Math.max(t0, t[jd] - 2) : t0, zb = jd > 0 ? Math.min(t1, t[jd] + 5) : t1;
    const split = jd > 0 && t1 - zb > 6, pre = za - t0, wPre = split ? Math.min(0.1, pre / 20) : 0, wZoom = split ? 0.58 : 1;
    const X = (x) => L + PW * (!split ? (x - t0) / (t1 - t0)
      : x < za ? (wPre * (x - t0)) / Math.max(1e-9, pre)
        : x <= zb ? wPre + (wZoom * (x - za)) / (zb - za)
          : wPre + wZoom + ((1 - wPre - wZoom) * (x - zb)) / (t1 - zb));
    // 网格和纵轴
    g.font = '9.5px system-ui'; g.textBaseline = 'middle'; g.textAlign = 'right';
    for (const v of [lo, (lo + 1) / 2, 1]) { const y = Y(v); g.strokeStyle = 'rgba(20,26,34,0.08)'; g.lineWidth = 1; g.beginPath(); g.moveTo(L, y); g.lineTo(L + PW, y); g.stroke(); g.fillStyle = 'rgba(96,106,118,0.9)'; g.fillText(String(Math.round(v * 100)), L - 4, y); }
    if (split) { g.fillStyle = 'rgba(20,26,34,0.035)'; g.fillRect(X(zb), T, L + PW - X(zb), h - T - B); }   // 压短的那一段铺一层浅底色
    // 线的颜色跟着频率走
    const grad = (alpha) => { const q = g.createLinearGradient(0, Y(1), 0, Y(lo)), stop = (v) => Math.max(0, Math.min(1, (1 - v) / (1 - lo))); q.addColorStop(0, `rgba(43,127,217,${alpha})`); q.addColorStop(stop(0.96), `rgba(43,127,217,${alpha})`); q.addColorStop(stop(0.88), `rgba(217,134,19,${alpha})`); q.addColorStop(1, `rgba(217,134,19,${alpha})`); return q; };
    const line = (i) => { let pen = false; g.beginPath(); for (let j = 0; j < K; j++) { const v = f[i * K + j]; if (v !== v) { pen = false; continue; } const x = X(t[j]), y = Y(v); pen ? g.lineTo(x, y) : g.moveTo(x, y); pen = true; } g.stroke(); };
    g.lineJoin = 'round'; g.lineWidth = 1; g.strokeStyle = grad(0.045);
    for (let i = 0; i < N; i++) line(i);
    g.lineWidth = 0.8; g.strokeStyle = grad(0.8);
    for (let i = 5; i < N; i += 27) line(i);   // 抽出约 40 张，分布在各个机柜
    // 右边：最新一次采样的分布（每 1 个百分点一格）
    const bins = new Map(); let top = 0;
    for (let i = 0; i < N; i++) { const v = f[i * K + K - 1]; if (v !== v) continue; const b = Math.round(v * 100), c = (bins.get(b) || 0) + 1; bins.set(b, c); if (c > top) top = c; }
    const x0 = L + PW + 4, bh = Math.max(1.5, Math.abs(Y(0.01) - Y(0)) - 0.5);
    for (const [b, c] of bins) { g.fillStyle = b < 95 ? 'rgba(217,134,19,0.8)' : 'rgba(43,127,217,0.8)'; g.fillRect(x0, Y(b / 100) - bh / 2, Math.max(1.5, (c / top) * (HIST - 8)), bh); }
    g.strokeStyle = 'rgba(96,106,118,0.5)'; g.lineWidth = 1; g.beginPath(); g.moveTo(x0 - 0.5, T); g.lineTo(x0 - 0.5, h - B); g.stroke();
    // 横轴：真实时间（相对故障注入）
    const lab = (x) => { const s = Math.round(x - zero); return s === 0 ? '注入' : `${s > 0 ? '+' : ''}${s}s`; };
    g.font = '9px system-ui'; g.textBaseline = 'alphabetic'; g.fillStyle = 'rgba(96,106,118,0.9)'; g.textAlign = 'center';
    const ticks = split ? [za, za + 2, (za + 2 + zb) / 2, zb, t1] : [t0, (t0 + t1) / 2, t1];
    let lastX = -99;
    for (const x of ticks) { const px = X(x); if (px - lastX < 26) continue; lastX = px; g.strokeStyle = 'rgba(96,106,118,0.55)'; g.beginPath(); g.moveTo(px, h - B); g.lineTo(px, h - B + 3); g.stroke(); g.fillText(lab(x), Math.min(L + PW - 10, Math.max(L + 8, px)), h - 2); }
    g.textAlign = 'center'; g.fillText('现在', x0 + HIST / 2 - 2, h - 2);
  }
}
