import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';
import { number, percent, escapeHtml, scaleChart, riskChart, riskRows, comparisonRows } from './report.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const out = resolve(root, '../../public/reports/spare-cards');
const { stdout } = await promisify(execFile)('python3', ['-c', 'import json; from calculate import build_data; print(json.dumps(build_data(), ensure_ascii=False))'], { cwd: root, encoding: 'utf8' });
const data = JSON.parse(stdout);
const row = data.rows.find(r => r.k === 4096), rows = comparisonRows(row, 'year', 7);
const files = Object.fromEntries(['calculate.py', 'annual_bounds.py'].map(name => [name, readFileSync(join(root, name), 'utf8')]));
const tableRows = data.rows.map(r => `<tr><th scope="row">${number(r.k)}</th><td>${number(r.m)}</td>${['day', 'year'].map(h => `<td>${r[h].domain_spares}</td><td>${number(r[h].total_spares)}</td><td>${percent(r[h].ratio, 3)}</td>`).join('')}</tr>`).join('\n');
const json = value => JSON.stringify(value).replace(/</g, '\\u003c');
const replacements = {
  STYLE: readFileSync(join(root, 'style.css'), 'utf8'),
  SCRIPT: readFileSync(join(root, 'report.js'), 'utf8').replace(/^export /gm, '').replace(/<\/script/gi, '<\\/script'),
  DATA: json(data),
  SIZE_OPTIONS: data.rows.map(r => `<option value="${r.k}"${r.k === 4096 ? ' selected' : ''}>${number(r.k)} 卡 / 域</option>`).join(''),
  SCALE_CHART: scaleChart(data, 4096), SCALE_ROWS: tableRows,
  RISK_CHART: riskChart(rows, 'year', 7), RISK_ROWS: riskRows(rows, 'year', 7),
  SENSITIVITY: data.sensitivity.map(({ label, kind, detail, result: r }) => `<div class="sensitivity-row"><div class="sensitivity-name"><strong>${escapeHtml(label)}</strong><span>${escapeHtml(kind)}</span><p>${escapeHtml(detail)}</p></div><div class="saving-bar-wrap"><div class="saving-track"><span style="width:${r.total_spares / 6832 * 100}%"></span></div><b>${number(r.total_spares)} 张</b></div><div class="saving-label">${percent(1 - r.total_spares / 6832, 1)}<small>${r.s} 组 × ${r.g} 张 / 池 · 节省比例</small></div></div>`).join('\n'),
  STRESS_ROWS: data.stress.map(({ label, fixed: f, recommended: r }) => `<tr><th scope="row">${escapeHtml(label)}</th><td>${percent(f.annual_lower, 4)} ～ ${percent(f.annual_upper, 4)}</td><td><strong>${r.domain_spares} 张</strong> / ${r.s} 组</td></tr>`).join('\n'),
  PROOF_ROWS: data.rows.map(r => `<tr><th scope="row">${number(r.k)}</th><td>${r.year.s}</td><td>${percent(r.year.annual_lower)}</td><td>${percent(r.previous_year.annual_upper)}</td><td>${r.annual_minimum_proven ? '已证明最小' : '尚未证明最小'}</td></tr>`).join('\n'),
};
const html = readFileSync(join(root, 'template.html'), 'utf8').replace(/@@([A-Z_]+)@@/g, (_, name) => {
  if (!(name in replacements)) throw new Error(`Unknown placeholder: ${name}`);
  return replacements[name];
}).replace('<script type="application/json" id="model-data">', `<script type="application/json" id="reproduction-files">${json(files)}</script>\n<script type="application/json" id="model-data">`);
const outputs = { 'index.html': html, 'data.json': JSON.stringify(data, null, 2) + '\n', ...files };
if (process.argv.includes('--check')) {
  for (const [name, contents] of Object.entries(outputs)) {
    if (readFileSync(join(out, name), 'utf8') !== contents) throw new Error(`${name} is stale. Run npm run report:build.`);
  }
  console.log('Report HTML, data and downloadable scripts match their sources.');
} else {
  mkdirSync(out, { recursive: true });
  for (const [name, contents] of Object.entries(outputs)) writeFileSync(join(out, name), contents);
  console.log('Built public/reports/spare-cards/index.html (self-contained, no network dependencies).');
}
