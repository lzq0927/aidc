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
      for (let k = k0; k < Math.min(k1, d.length); k++) { const v = d[k]; if (v < lo) lo = v; if (v > hi) hi = v; }
    }
    if (!(hi > lo)) { lo = this.min; hi = this.max; }
    if (this.auto && hi - lo < this.span) { const m = (hi + lo) / 2; lo = m - this.span / 2; hi = m + this.span / 2; }
    let gmin = this.auto ? lo : this.min, gmax = this.auto ? hi : this.max;
    if (range && !this.auto) { gmin = Math.min(gmin, lo); gmax = Math.max(gmax, Math.ceil(hi / 10) * 10); hi = Math.max(hi, gmax); }
    const pad = (hi - lo) * 0.06; lo -= pad; hi += pad;
    const L = 30, R = 4, T = range ? (range.pins ? 17 : 13) : 4, B = range ? 13 : 4;
    const X = range
      ? (i) => L + ((ht[i] - range.t0) / (range.t1 - range.t0)) * (w - L - R)
      : (i, n) => L + ((this.window - n + i) / (this.window - 1)) * (w - L - R);
    const Yv = (v) => T + (1 - (v - lo) / (hi - lo)) * (h - T - B);
    if (range) {
      // 时间轴（相对故障注入时刻）与事件竖线
      const xt = (t) => L + ((t - range.t0) / (range.t1 - range.t0)) * (w - L - R);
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
      for (let k = k0; k < n; k++) { const x = X(k, d.length), y = Yv(d[k]); k > k0 ? g.lineTo(x, y) : g.moveTo(x, y); }
      g.stroke(); g.setLineDash([]);
      this.vals[i].textContent = d[n - 1].toFixed(this.digits);
    });
    if (range && range.pins) {
      const xt = (t) => L + ((t - range.t0) / (range.t1 - range.t0)) * (w - L - R);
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
