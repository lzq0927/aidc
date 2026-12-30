const pptxgen = require('pptxgenjs');
const { applyTheme } = require('/root/.claude/skills/synced/1064932a-c180-4e3d-bf31-eec13bdfda8c_afacf1c7-49ca-496e-977b-c3f193391d43/pptx/scripts/apply_theme.js');
(async () => {
const THEME = { name: 'AIDC', headFontFace: 'Microsoft YaHei', bodyFontFace: 'Microsoft YaHei',
  colors: { dk1: '1F2933', lt1: 'FFFFFF', dk2: '52606D', lt2: 'F1F4F7', accent1: '0F766E', accent2: 'B3261E', accent3: 'C77700', accent4: '1D4ED8', accent5: '9AA5B1', accent6: 'D9E2EC', hlink: '0F766E', folHlink: '52606D' } };
const pres = new pptxgen(); pres.layout = 'LAYOUT_WIDE'; pres.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace };
const C = pres.SchemeColor;
pres.defineSlideMaster({ title: 'ONE', background: { color: C.background1 }, objects: [
  { placeholder: { options: { name: 'title', type: 'title', x: 0.5, y: 0.3, w: 12.33, h: 0.95, fontSize: 24, bold: true, color: C.text1, align: 'left', valign: 'middle', margin: 0 }, text: '' } },
  { text: { text: '计算侧取自 ReMAP 组网口径（Atlas 950 参考设计）；设施侧的失效率、冗余接住比例、修复时间都是假设，没有实测或厂商数据。数值是模型估算。', options: { x: 0.5, y: 6.95, w: 12.33, h: 0.3, fontSize: 10, color: C.text2, margin: 0 } } } ] });
pres.addSection({ title: '评估' });
const s = pres.addSlide({ masterName: 'ONE', sectionTitle: '评估' });
s.addText('整座 AIDC 设计后可用度 88.8%，离 94.9% 的目标差 6 个百分点，差距集中在光链路', { placeholder: 'title' });
const T = (t, o) => s.addText(t, { isTextBox: true, margin: 0, color: C.text1, ...o });
// 指标行
const stats = [['规模', '524,288 卡', '8 组团 · 16 栋楼 · 128 POD', C.text1], ['目标', '94.89%', '每周最多损失 8.6 小时', C.text1], ['现状', '47.95%', '每 17 分钟一次中断，每次 17.5 分钟', C.accent2], ['设计后', '88.79%', '每 85 分钟一次，每次 2.7 分钟', C.accent3], ['措施库做到头', '89.58%', '仍差 5.3 个百分点', C.accent2]];
stats.forEach(([k, v, n, col], i) => { const x = 0.5 + i * 2.5;
  s.addShape(pres.ShapeType.roundRect, { x, y: 1.4, w: 2.33, h: 1.05, rectRadius: 0.06, fill: { color: C.background2 }, line: { color: C.background2 }, objectName: 'stat-bg-' + i });
  T(k, { x: x + 0.15, y: 1.46, w: 2.1, h: 0.24, fontSize: 10.5, color: C.text2 }); T(v, { x: x + 0.15, y: 1.68, w: 2.1, h: 0.44, fontSize: 22, bold: true, color: col }); T(n, { x: x + 0.15, y: 2.13, w: 2.1, h: 0.26, fontSize: 10, color: C.text2 }); });
// 左：分层架构
T('分层架构：从外到内', { x: 0.5, y: 2.68, w: 4.6, h: 0.3, fontSize: 14, bold: true });
const layers = [['① 园区外电', '3 座 220kV 站、中压环网 · N-1', '≈100%', '≈0'], ['② 后备电源', '柴发并机组 · N+1，锂电过渡', '≈100%', '≈0'], ['③ POD 供电', '干变、UPS、锂电、母线槽 · 2N', '99.998%', '0.003'], ['④ 冷却', '塔、冷机、泵、CDU、二次侧 · N+1', '99.959%', '0.062'], ['⑤ 计算侧', '计算、网络、存储、管理面、软件', '89.4%', '17.8']];
T('设计后', { x: 3.45, y: 3.02, w: 0.8, h: 0.22, fontSize: 10, color: C.text2, align: 'right' }); T('损失 h/周', { x: 4.3, y: 3.02, w: 0.75, h: 0.22, fontSize: 10, color: C.text2, align: 'right' });
layers.forEach(([n, d, a, l], i) => { const y = 3.27 + i * 0.7, x = 0.5 + i * 0.1, weak = i === 4;
  s.addShape(pres.ShapeType.roundRect, { x, y, w: 4.6 - i * 0.1, h: 0.62, rectRadius: 0.05, fill: { color: weak ? C.accent2 : C.background2, transparency: weak ? 88 : 0 }, line: { color: weak ? C.accent2 : C.accent6, width: weak ? 1.5 : 0.75 }, objectName: 'layer-' + i });
  T(n, { x: x + 0.12, y: y + 0.06, w: 2.7, h: 0.26, fontSize: 12, bold: true, color: weak ? C.accent2 : C.text1 }); T(d, { x: x + 0.12, y: y + 0.32, w: 3.0 - i * 0.1, h: 0.24, fontSize: 10, color: C.text2 });
  T(a, { x: 3.45, y: y + 0.17, w: 0.8, h: 0.28, fontSize: 12, bold: true, align: 'right', color: weak ? C.accent2 : C.accent1 }); T(l, { x: 4.3, y: y + 0.17, w: 0.7, h: 0.28, fontSize: 12, bold: true, align: 'right', color: weak ? C.accent2 : C.text1 }); });
// 中：评估
T('评估：每周损失对照预算（小时）', { x: 5.45, y: 2.68, w: 4.1, h: 0.3, fontSize: 14, bold: true });
s.addChart(pres.charts.BAR, [{ name: '设计后', labels: ['光链路', 'AICore', '软件', 'NPU 其余', '节点与板级'], values: [12.99, 1.46, 1.17, 0.75, 0.69] }, { name: '预算', labels: ['光链路', 'AICore', '软件', 'NPU 其余', '节点与板级'], values: [5.48, 0.62, 0.5, 0.32, 0.29] }],
  { x: 5.35, y: 3.0, w: 4.2, h: 3.05, barDir: 'bar', barGrouping: 'clustered', chartColors: ['B3261E', '9AA5B1'], showLegend: true, legendPos: 'b', legendFontSize: 10, legendFontFace: '+mn-lt', legendColor: '52606D',
    showValue: true, dataLabelPosition: 'outEnd', dataLabelFontSize: 10, dataLabelFontFace: '+mn-lt', dataLabelColor: '1F2933', dataLabelFormatCode: '0.0#',
    catAxisLabelFontSize: 10.5, catAxisLabelFontFace: '+mn-lt', catAxisLabelColor: '1F2933', catAxisOrientation: 'maxMin', valAxisHidden: true, valAxisMaxVal: 15, valGridLine: { style: 'none' }, catGridLine: { style: 'none' }, objectName: 'loss-chart' });
T('设施四层合计 0.065 小时/周，不到故障损失的 1%；计算侧各模块的损失都是预算的约 2.4 倍。', { x: 5.45, y: 6.1, w: 4.1, h: 0.6, fontSize: 11, color: C.text2 });
// 右：薄弱点
T('薄弱点与下一步', { x: 9.9, y: 2.68, w: 2.93, h: 0.3, fontSize: 14, bold: true });
const weak = [['1', '光链路', '占设计后故障损失的 73%：295 次/周，损失 13.0 小时，预算 5.5 小时'], ['2', '措施库不够用', '现有措施全部做到头只到 89.6%；要先降光链路的条数和故障率'], ['3', '二次侧漏液', '设施里唯一没有冗余的环节，占设施损失的六成']];
weak.forEach(([k, h, d], i) => { const y = 3.1 + i * 0.98;
  s.addShape(pres.ShapeType.ellipse, { x: 9.9, y: y + 0.03, w: 0.36, h: 0.36, fill: { color: C.accent2 }, line: { color: C.accent2 }, objectName: 'weak-dot-' + i });
  s.addText(k, { isTextBox: true, x: 9.9, y: y + 0.03, w: 0.36, h: 0.36, margin: 0, fontSize: 12, bold: true, color: C.background1, align: 'center', valign: 'middle' });
  T(h, { x: 10.38, y, w: 2.45, h: 0.28, fontSize: 12.5, bold: true }); T(d, { x: 10.38, y: y + 0.29, w: 2.45, h: 0.62, fontSize: 10.5, color: C.text2, valign: 'top' }); });
s.addShape(pres.ShapeType.roundRect, { x: 9.9, y: 6.02, w: 2.93, h: 0.72, rectRadius: 0.05, fill: { color: C.accent1, transparency: 88 }, line: { color: C.accent1, width: 0.75 }, objectName: 'next-bg' });
T('下一步：补 ABFT 校验、网络静默检测等 5 项候选措施；用实测数据替换设施侧假设', { x: 10.02, y: 6.05, w: 2.7, h: 0.66, fontSize: 10.5, valign: 'middle' });
s.addNotes('数字来自 src/remap/aidc-scenario.ts 的模型（analyze）。设施侧输入全部是假设。计算侧是 ReMAP 组网口径 Atlas 950 参考设计、512 个超节点。');
const out = '/home/user/aidc/docs/slides/AIDC-分层架构与可靠性评估.pptx';
await pres.writeFile({ fileName: out }); await applyTheme(out, THEME); console.log('ok');
})();
