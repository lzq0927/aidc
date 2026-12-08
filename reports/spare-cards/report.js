/* Shared renderers: used at build time and in the self-contained offline report. */
export const number = (value) => value.toLocaleString('zh-CN');
export const percent = (value, digits = 6) => `${(value * 100).toFixed(digits)}%`;
// Preserve a positive tail risk in chart descriptions instead of rounding to 0%.
export const riskPercent = value => value > 0 && value * 100 < .000001 ? `${(value * 100).toExponential(2)}%` : percent(value);
export const escapeHtml = (value) => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const statusText = { pass: '已证明达标', fail: '已证明不足', uncertain: '界限不足以判定' };
export function bounds(r, horizon) {
  return horizon === 'day' ? [r.window_safe, r.window_safe] : [r.annual_lower, r.annual_upper];
}
export function status(r, horizon, target = .999) {
  const [lo, hi] = bounds(r, horizon);
  return lo >= target ? 'pass' : hi < target ? 'fail' : 'uncertain';
}
export function comparisonRows(row, horizon, selected) {
  const recommended = row[horizon].s;
  const groups = new Set([selected]);
  for (let s = Math.max(0, recommended - 2); s <= Math.min(10, recommended + 1); s++) groups.add(s);
  return [...groups].sort((a, b) => a - b).map(s => row.candidates[s]);
}
export function scaleChart(data, k, metric = 'total') {
  const field = metric === 'total' ? 'total_spares' : 'domain_spares';
  const max = Math.max(...data.rows.map(row => row.year[field]));
  return data.rows.map(row => `<button class="scale-row" data-size="${row.k}" aria-pressed="${k === row.k}" aria-label="${number(row.k)}卡域，${metric === 'total' ? '全群' : '单域'}日目标${number(row.day[field])}张，年目标${number(row.year[field])}张"><span class="scale-name">${number(row.k)}${k === row.k ? '<small>已选域</small>' : ''}</span><span class="bar-pair">${['day', 'year'].map(h => `<span class="bar-track"><span class="bar ${h}" style="width:${(row[h][field] / max * 100).toFixed(4)}%"><span class="bar-value">${number(row[h][field])}</span></span></span>`).join('')}</span></button>`).join('');
}
export function riskRows(rows, horizon, selected) {
  return rows.map(r => `<tr${r.s === selected ? ' class="selected"' : ''}><th scope="row"><button class="text-button inventory-choice" data-inventory="${r.s}" aria-pressed="${r.s === selected}" aria-label="选择每域${r.domain_spares}张备卡">${r.s} 组 / ${r.domain_spares} 张${r.s === selected ? ' · 当前' : ''}</button></th><td>${number(r.total_spares)}</td><td>${percent(r.window_safe)}</td><td>${percent(r.annual_lower)} ～ ${percent(r.annual_upper)}</td><td><span class="badge ${status(r, horizon)}">${statusText[status(r, horizon)]}</span></td></tr>`).join('');
}
export function riskChart(rows, horizon, selected, compact = false) {
  const width = compact ? 350 : 680, left = compact ? 60 : 78, right = width - 20;
  const top = 56, gap = compact ? 49 : 46, bottom = top + rows.length * gap;
  const risks = rows.map(r => ({ r, low: horizon === 'day' ? r.window_risk : r.annual_risk_lower, high: horizon === 'day' ? r.window_risk : r.annual_risk_upper }));
  const positive = risks.flatMap(r => [r.low, r.high]).filter(v => v > 0);
  const minExp = Math.max(-14, Math.min(-4, Math.floor(Math.log10(Math.min(.001, ...positive)))));
  const maxExp = Math.min(0, Math.max(-2, Math.ceil(Math.log10(Math.max(.001, ...positive)))));
  const x = v => left + (Math.log10(Math.max(10 ** minExp, v)) - minExp) / (maxExp - minExp) * (right - left);
  const target = x(.001);
  let svg = `<svg viewBox="0 0 ${width} ${bottom + 57}" role="img" aria-labelledby="risk-svg-title risk-svg-desc"><title id="risk-svg-title">${number(rows[0].k)}卡域，${horizon === 'year' ? '全年短缺风险的解析区间' : '24小时短缺风险的精确值'}</title><desc id="risk-svg-desc">横轴为至少一次短缺概率，对数刻度。越靠左风险越低。目标为0.1%。${risks.map(v => `${v.r.domain_spares}张：${riskPercent(v.low)}至${riskPercent(v.high)}，${statusText[status(v.r, horizon)]}`).join('；')}。</desc><rect x="${left}" y="38" width="${target - left}" height="${bottom - 24}" fill="#f0f5e9" rx="3"/><text x="${left}" y="18" fill="#6d8067" font-size="${compact ? 10 : 11}">← 风险更低</text><text x="${right}" y="18" text-anchor="end" fill="#867565" font-size="${compact ? 10 : 11}">风险更高 →</text>`;
  for (let e = minExp; e <= maxExp; e++) {
    const px = x(10 ** e);
    svg += `<line x1="${px}" x2="${px}" y1="38" y2="${bottom + 8}" stroke="#e0e6dc" stroke-dasharray="3 4"/>`;
    if (!compact || (e - minExp) % Math.max(1, Math.ceil((maxExp - minExp) / 4)) === 0 || e === maxExp) {
      const label = e >= -4 ? `${Number((10 ** (e + 2)).toPrecision(2))}%` : `10<tspan baseline-shift="super" font-size="8">${e + 2}</tspan>%`;
      svg += `<text x="${px}" y="${bottom + 29}" text-anchor="middle" fill="#75816e" font-size="${compact ? 9 : 11}">${label}</text>`;
    }
  }
  svg += `<line x1="${target}" x2="${target}" y1="32" y2="${bottom + 8}" stroke="#b8602c" stroke-width="1.5" stroke-dasharray="4 4"/><text x="${target}" y="31" text-anchor="middle" fill="#b8602c" font-size="${compact ? 9 : 10}">目标 0.1%</text>`;
  risks.forEach(({ r, low, high }, i) => {
    const y = top + i * gap + 12, color = { pass: '#1b735b', fail: '#b8602c', uncertain: '#997c27' }[status(r, horizon)];
    const a = x(low), b = x(high), current = r.s === selected;
    if (current) svg += `<rect x="1" y="${y - 17}" width="${width - 2}" height="34" fill="#e7eee0" opacity=".55" rx="4"/>`;
    svg += `<text x="${left - 13}" y="${y + 4}" text-anchor="end" fill="${current ? '#1b735b' : '#63715e'}" font-size="12" font-weight="${current ? 700 : 400}">${r.domain_spares} 张</text><line x1="${left}" x2="${right}" y1="${y}" y2="${y}" stroke="#dce4d7" stroke-width=".6"/>`;
    svg += `<g><title>${r.domain_spares}张：短缺风险 ${riskPercent(low)}～${riskPercent(high)}</title><line x1="${a}" x2="${b}" y1="${y}" y2="${y}" stroke="${color}" stroke-width="7" stroke-linecap="round"/>`;
    if (horizon === 'day') svg += `<circle cx="${a}" cy="${y}" r="4.5" fill="${color}"/>`;
    else svg += `<path d="M${a} ${y - 7}v14 M${b} ${y - 7}v14" stroke="${color}" stroke-width="1.5"/>`;
    if (low < 10 ** minExp) svg += `<path d="M${left + 5} ${y - 5}l-5 5 5 5" stroke="${color}" fill="none" stroke-width="1.5"/>`;
    svg += '</g>';
  });
  return svg + `<text x="${(left + right) / 2}" y="${bottom + 51}" text-anchor="middle" font-size="${compact ? 9 : 10}" fill="#75816e">至少一次短缺概率 · 对数刻度（相邻整档相差 10 倍）</text></svg>`;
}

function initReport() {
  const data = JSON.parse(document.getElementById('model-data').textContent);
  const files = JSON.parse(document.getElementById('reproduction-files').textContent);
  const state = { k: 4096, horizon: 'year', stock: 7, metric: 'total' };
  const $ = id => document.getElementById(id);
  const currentRow = () => data.rows.find(row => row.k === state.k);
  const visibleRows = () => comparisonRows(currentRow(), state.horizon, state.stock);
  function updateRisk() {
    $('risk-chart').innerHTML = riskChart(visibleRows(), state.horizon, state.stock, $('risk-chart').clientWidth < 450);
  }
  function render() {
    const row = currentRow(), r = row.candidates[state.stock], recommended = row[state.horizon], [lo, hi] = bounds(r, state.horizon);
    const verdict = status(r, state.horizon), isMinimum = state.stock === recommended.s;
    $('size').value = String(state.k);
    $('stock').innerHTML = `${state.stock}<span>组 × 8 张</span>`;
    $('less-stock').disabled = state.stock === 0;
    $('more-stock').disabled = state.stock === 10;
    $('live-domain').innerHTML = `${number(r.domain_spares)}<small> 张</small>`;
    $('live-total').innerHTML = `${number(r.total_spares)}<small> 张</small>`;
    $('live-ratio').innerHTML = `${(r.ratio * 100).toFixed(3)}<small>%</small>`;
    $('domain-count').textContent = `${number(row.m)} 个独立本域`;
    $('proof').dataset.status = verdict;
    $('proof-title').textContent = statusText[verdict] + (isMinimum ? ' · 最小配置' : verdict === 'pass' ? ' · 高于最小配置' : '');
    let proof = state.horizon === 'day' ? `24 小时满足率 ${percent(lo)}` : `全年满足率区间 ${percent(lo)}～${percent(hi)}`;
    proof += verdict === 'pass' ? '，达到 99.9% 目标。' : verdict === 'fail' ? '，低于 99.9% 目标。' : '，现有界限不能判定是否达到 99.9%。';
    if (isMinimum && r.s > 0) {
      const previous = row.candidates[r.s - 1], upper = bounds(previous, state.horizon)[1];
      proof += ` 少一组的${state.horizon === 'year' ? '全年上界' : '日满足率'}为 ${percent(upper)}。`;
    } else proof += ` 已证明的最小配置为每域 ${recommended.domain_spares} 张。`;
    $('proof-detail').textContent = proof;
    const extra = row.year.total_spares - row.day.total_spares;
    $('budget-note').textContent = `当前含备卡的物理卡总量为 ${number(data.assumptions.main_cards + r.total_spares)} 张；本规模从日目标升级至年度目标，最小库存增加 ${number(extra)} 张（${percent(extra / row.day.total_spares, 1)}）。`;
    document.querySelectorAll('[data-horizon]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.horizon === state.horizon)));
    document.querySelectorAll('[data-metric]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.metric === state.metric)));
    $('scale-title').textContent = state.metric === 'total' ? '全群备卡总量' : '单域备卡数量';
    $('scale-subtitle').textContent = state.metric === 'total' ? '相同的 499,712 张主卡，不同的库存分散程度' : '每个独立本域需要的完整备份组';
    $('scale-chart').innerHTML = scaleChart(data, state.k, state.metric);
    $('scale-caption').textContent = `同一线性刻度 · 单位：${state.metric === 'total' ? '张' : '张 / 域'}。柱形始终表示各档最小配置；试算库存显示在上方指标中。`;
    $('risk-scope').textContent = `${number(state.k)} 卡域 · ${state.horizon === 'year' ? '全年' : '24 小时'}`;
    $('interval-label').textContent = state.horizon === 'year' ? '年度风险的解析上下界' : '24 小时风险的精确值';
    $('risk-caption').textContent = state.horizon === 'year' ? '区间整体位于目标线左侧才可保证达标；整体位于右侧可证明不足。该区间不是仿真置信区间，也不代表区间中点是精确概率。左箭头表示风险下界小于图轴最小值。' : '实心点表示连续 24 小时至少一次短缺的精确概率，位于目标线左侧即达标。年度区间仍可在下表中对照。';
    $('risk-table-caption').textContent = `${number(state.k)} 卡域的库存比较 · 当前判断目标：${state.horizon === 'year' ? '全年' : '24 小时'} 99.9%`;
    $('risk-table').querySelector('tbody').innerHTML = riskRows(visibleRows(), state.horizon, state.stock);
    updateRisk();
  }
  function selectSize(k) { state.k = k; state.stock = currentRow()[state.horizon].s; render(); }
  $('size').addEventListener('change', e => selectSize(Number(e.target.value)));
  document.querySelectorAll('[data-horizon]').forEach(button => button.addEventListener('click', () => { state.horizon = button.dataset.horizon; state.stock = currentRow()[state.horizon].s; render(); }));
  document.querySelectorAll('[data-metric]').forEach(button => button.addEventListener('click', () => { state.metric = button.dataset.metric; render(); }));
  $('scale-chart').addEventListener('click', e => { const button = e.target.closest('[data-size]'); if (button) selectSize(Number(button.dataset.size)); });
  $('risk-table').addEventListener('click', e => { const button = e.target.closest('[data-inventory]'); if (button) { state.stock = Number(button.dataset.inventory); render(); } });
  $('less-stock').addEventListener('click', () => { state.stock = Math.max(0, state.stock - 1); render(); });
  $('more-stock').addEventListener('click', () => { state.stock = Math.min(10, state.stock + 1); render(); });
  $('reset-stock').addEventListener('click', () => { state.stock = currentRow()[state.horizon].s; render(); });
  const save = (name, text, type) => { const a = document.createElement('a'), url = URL.createObjectURL(new Blob([text], { type })); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); };
  $('download-data').addEventListener('click', e => { e.preventDefault(); save('备份卡策略_完整计算数据.json', JSON.stringify(data, null, 2), 'application/json;charset=utf-8'); });
  document.querySelectorAll('a[download][href$=".py"]').forEach(a => a.addEventListener('click', e => { e.preventDefault(); const name = a.getAttribute('href'); save(name, files[name], 'text/x-python;charset=utf-8'); }));
  $('download-csv').addEventListener('click', () => {
    const rows = [['域主卡数', '域数', '组数', '备卡/域', '全群备卡', '备卡/主卡', '24小时满足率', '全年满足率下界', '全年满足率上界', '当前目标', '判定']];
    visibleRows().forEach(r => rows.push([r.k, r.m, r.s, r.domain_spares, r.total_spares, percent(r.ratio, 3), percent(r.window_safe), percent(r.annual_lower), percent(r.annual_upper), state.horizon === 'year' ? '全年99.9%' : '24小时99.9%', statusText[status(r, state.horizon)]]));
    save(`备份卡策略_${state.k}卡域_${state.horizon}.csv`, '\uFEFF' + rows.map(row => row.map(value => `"${String(value).replaceAll('"', '""')}"`).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
  });
  $('print').addEventListener('click', () => window.print());
  let printClosed = [];
  window.addEventListener('beforeprint', () => { printClosed = [...document.querySelectorAll('details:not([open])')]; printClosed.forEach(e => { e.open = true; }); $('risk-chart').innerHTML = riskChart(visibleRows(), state.horizon, state.stock); });
  window.addEventListener('afterprint', () => { printClosed.forEach(e => { e.open = false; }); updateRisk(); });
  new ResizeObserver(updateRisk).observe($('risk-chart'));
  const nav = [...document.querySelectorAll('.nav a')];
  const observer = new IntersectionObserver(entries => { for (const entry of entries) if (entry.isIntersecting) nav.forEach(a => { const active = a.hash === '#' + entry.target.id; a.classList.toggle('active', active); if (active) a.setAttribute('aria-current', 'location'); else a.removeAttribute('aria-current'); }); }, { rootMargin: '-10% 0px -60% 0px' });
  nav.forEach(a => observer.observe(document.querySelector(a.hash)));
  render();
}
if (typeof document !== 'undefined') initReport();
