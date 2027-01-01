// 一页 PPT：AIDC 设施侧（供电、制冷）的分层架构、评估和薄弱点。当前一代为主，右下角给下一代对比。
// 数字是 2027-01-01 按默认的图纸布局用 src/remap/aidc-scenario.ts 的 facilityLoss('gen1' / 'gen2') 算的（见 docs/design/13）；模型改了以后要重算再改这里。
// 用法：NODE_PATH=<装了 pptxgenjs 的 node_modules> node docs/slides/build-slide.cjs
const pptxgen = require('pptxgenjs');
const { applyTheme } = require(process.env.PPTX_SKILL + '/scripts/apply_theme.js');   // PPTX_SKILL = pptx 技能所在目录
(async () => {
const THEME = { name: 'AIDC', headFontFace: 'Microsoft YaHei', bodyFontFace: 'Microsoft YaHei',
  colors: { dk1: '1F2933', lt1: 'FFFFFF', dk2: '52606D', lt2: 'F1F4F7', accent1: 'B27A00', accent2: 'B3261E', accent3: '0E7490', accent4: 'FBF3DC', accent5: 'E0F2F7', accent6: 'D9E2EC', hlink: '0E7490', folHlink: '52606D' } };
const pres = new pptxgen(); pres.layout = 'LAYOUT_WIDE'; pres.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace };
const C = pres.SchemeColor;
pres.defineSlideMaster({ title: 'ONE', background: { color: C.background1 }, objects: [
  { placeholder: { options: { name: 'title', type: 'title', x: 0.5, y: 0.28, w: 12.33, h: 0.8, fontSize: 22, bold: true, color: C.text1, align: 'left', valign: 'middle', margin: 0 }, text: '' } },
  { text: { text: '说明：数字是模型估算，不是实测，也不是芜湖现场的数。台数和分区按华为公开图纸；故障率和修复时间取公开文献（不是数据中心专有的）；冗余能接住的比例和图纸上没有的数（几用几备等）是假设。计算、网络等 IT 侧不在本页范围。', options: { x: 0.5, y: 6.92, w: 12.33, h: 0.4, fontSize: 9, color: C.text2, margin: 0, valign: 'top' } } } ] });
pres.addSection({ title: '设施侧' });
const s = pres.addSlide({ masterName: 'ONE', sectionTitle: '设施侧' });
s.addText('当前一代供电和制冷：一年折合停 5.1 小时，近九成来自液冷末端（二次侧管路和 TMU）', { placeholder: 'title' });
const T = (t, o) => s.addText(t, { isTextBox: true, margin: 0, color: C.text1, valign: 'middle', ...o });
let nid = 0;
const box = (x, y, w, h, fill, line, lw) => s.addShape(pres.ShapeType.roundRect, { x, y, w, h, rectRadius: 0.04, fill: { color: fill }, line: { color: line, width: lw || 0.75 }, objectName: 'box-' + nid++ });
// ── 左：分层架构 ──
const X0 = 0.5, WL = 1.25, XP = 1.83, WP = 2.5, XC = 4.41, WC = 2.5, XR = 6.99, WR = 1.75, Y0 = 1.5;
T('层', { x: X0, y: 1.2, w: WL, h: 0.26, fontSize: 11, bold: true, color: C.text2 });
T('供电', { x: XP, y: 1.2, w: WP, h: 0.26, fontSize: 11, bold: true, color: C.accent1 });
T('制冷', { x: XC, y: 1.2, w: WC, h: 0.26, fontSize: 11, bold: true, color: C.accent3 });
T('接不住时：波及 · 频次', { x: XR, y: 1.2, w: WR + 0.1, h: 0.26, fontSize: 10, bold: true, color: C.text2 });
// 每个设备：[名称, 数量和冗余, 是否薄弱]
const rows = [
  { n: '① 园区', c: '6 组团 12 栋楼\n63.9 万卡', h: 0.72, p: [['220kV 变电站', '3 座 · 互为备用', 0]], k: [], kn: '不设集中冷站', r: ['约 1/3 园区', '约 1,300 年一次'] },
  { n: '② 机房楼', c: '12 栋 · 四层堆叠\n各 4 个象限', h: 1.0, p: [['10kV 市电', '每栋 18 回', 0], ['中压母线 + 母联', '每栋 12 对 A / B', 0], ['柴发并机组', '9 台需 8 台', 0], ['柴发并机母线', '每对中压母线一组', 0]], k: [], kn: '冷源按象限设，楼内不共用', r: ['1/12 栋楼', '0.3 次/年，主要是中压母联'] },
  { n: '③ 象限', c: '48 个\n各 13 超节点', h: 1.0, p: [], pn: '供电按超节点设，象限没有共用设备', k: [['冷却塔', '13 台含 1 备', 0], ['水力模块', '3 个，泵有备用', 0], ['立管', '8 对', 0], ['冷源 UPS', '带冷源设备', 0]], r: ['一个象限或它的一部分', '合计 0.1 次/年'] },
  { n: '④ 超节点', c: '624 个\n各 1,024 卡', h: 1.05, p: [['变压器', '2 台 · 2N', 0], ['UPS', '每侧 5 台', 0], ['电池柜', '每侧 5 个 · 屋面', 0], ['低压母联', 'A、B 的耦合点', 0]], k: [['TMU', '4 台，3 用 1 备\n只接住 90%', 1]], r: ['一个超节点 1,024 卡', 'TMU 8.4 次/年 · 供电 1.6 次/年'] },
  { n: '⑤ 机柜', c: '9,984 台计算柜\n各 64 卡', h: 0.85, p: [['母线槽、插接箱', 'A、B 两路', 0], ['柜内电源框', '双输入', 0]], k: [['二次侧管路\n与快接头', '没有冗余', 1]], r: ['一台柜 64 卡', '漏液 16.6 次/年 · 供电 1.2 次/年'] } ];
let y = Y0;
rows.forEach((r, i) => {
  box(X0, y, XR + WR - X0 + 0.1, r.h, C.background2, C.accent6);
  T(r.n, { x: X0 + 0.1, y: y + 0.08, w: WL - 0.1, h: r.n.includes('\n') ? 0.48 : 0.28, fontSize: 12, bold: true });
  T(r.c, { x: X0 + 0.1, y: y + (r.n.includes('\n') ? 0.58 : 0.38), w: WL - 0.1, h: r.h - (r.n.includes('\n') ? 0.66 : 0.46), fontSize: 10, color: C.text2, valign: 'top' });
  const chips = (list, x, w, fill, line, note) => {
    if (!list.length) { T(note, { x: x + 0.05, y, w: w - 0.1, h: r.h, fontSize: 10, color: C.text2, italic: true }); return; }
    const per = list.length > 2 ? 2 : list.length, nr = Math.ceil(list.length / per), gap = 0.07, cw = (w - gap * (per - 1)) / per, ch = (r.h - 0.16 - gap * (nr - 1)) / nr;
    list.forEach(([a, b, weak], j) => { const cx = x + (j % per) * (cw + gap), cy = y + 0.08 + Math.floor(j / per) * (ch + gap);
      box(cx, cy, cw, ch, weak ? C.accent2 : fill, weak ? C.accent2 : line, weak ? 1.25 : 0.75);
      s.addText([{ text: a, options: { bold: true, fontSize: 10.5, color: weak ? C.background1 : C.text1, breakLine: true } }, { text: b, options: { fontSize: 10, color: weak ? C.background1 : C.text2 } }], { isTextBox: true, x: cx + 0.04, y: cy, w: cw - 0.08, h: ch, margin: 0, align: 'center', valign: 'middle' }); }); };
  chips(r.p, XP, WP, C.accent4, C.accent1, r.pn || ''); chips(r.k, XC, WC, C.accent5, C.accent3, r.kn);
  s.addText([{ text: r.r[0], options: { fontSize: 10, color: i === 4 ? C.accent2 : C.text1, bold: i === 4, breakLine: true } }, { text: r.r[1], options: { fontSize: 10, color: i === 4 ? C.accent2 : C.text2, bold: i === 4 } }], { isTextBox: true, x: XR, y, w: WR, h: r.h, margin: 0, valign: 'middle' });
  y += r.h + 0.07; });
T('红色 = 薄弱点。几用几备、TMU 接住 90%、“一个供电单元带一个超节点”是假设；图纸上没有冷机和蓄冷罐。', { x: X0, y: y - 0.02, w: 8.3, h: 0.26, fontSize: 10, color: C.text2 });
// ── 右：评估 ──
const RX = 9.15, RW = 3.68;
T('评估（只算供电和制冷）', { x: RX, y: 1.2, w: RW, h: 0.26, fontSize: 13, bold: true });
[['99.94%', '设施侧可用度'], ['5.06', '小时/年，折合整个任务停'], ['88%', '来自二次侧管路和 TMU']].forEach(([v, k], i) => { const x = RX + i * 1.25;
  box(x, 1.52, 1.18, 0.8, C.background2, C.background2); T(v, { x: x + 0.06, y: 1.56, w: 1.06, h: 0.36, fontSize: 16, bold: true, color: i === 2 ? C.accent2 : C.text1 }); T(k, { x: x + 0.06, y: 1.91, w: 1.06, h: 0.38, fontSize: 10, color: C.text2, valign: 'top' }); });
s.addChart(pres.charts.BAR, [{ name: '折合停机（小时/年）', labels: ['二次侧管路与快接头', 'TMU', '母线与机柜电源框', '低压母联', '其余 14 项合计'], values: [2.78, 1.67, 0.21, 0.21, 0.20] }],
  { x: RX - 0.1, y: 2.36, w: RW + 0.1, h: 1.62, barDir: 'bar', chartColors: ['B3261E', 'B3261E', '9AA5B1', '9AA5B1', '9AA5B1'], showLegend: false, showTitle: true, title: '损失构成：折合整个任务停（小时/年）', titleFontSize: 10, titleFontFace: '+mn-lt', titleColor: '52606D',
    showValue: true, dataLabelPosition: 'outEnd', dataLabelFontSize: 10, dataLabelFontFace: '+mn-lt', dataLabelColor: '1F2933', dataLabelFormatCode: '0.00',
    catAxisLabelFontSize: 9, catAxisLabelFontFace: '+mn-lt', catAxisLabelColor: '1F2933', catAxisOrientation: 'maxMin', valAxisHidden: true, valAxisMaxVal: 3.4, valGridLine: { style: 'none' }, catGridLine: { style: 'none' }, objectName: 'loss-chart' });
T('薄弱点', { x: RX, y: 4.0, w: RW, h: 0.26, fontSize: 13, bold: true });
const weak = [['二次侧管路与快接头', '没有冗余，漏了只能停这台柜。16.6 次/年（已按漏液检测减半），占 55%'], ['TMU', '接不住时停一个超节点。8.4 次/年，占 33%；3 用 1 备和接住 90% 都是假设'], ['A、B 的耦合点', '低压、中压母联一次误动同时影响两路；单台设备的故障 2N 都接得住。占 6%'], ['模型没覆盖的', '其他共因、检修时降冗余运行、人为失误']];
weak.forEach(([h, d], i) => { const yy = 4.3 + i * 0.47, last = i === 3;
  s.addShape(pres.ShapeType.ellipse, { x: RX, y: yy + 0.02, w: 0.26, h: 0.26, fill: { color: last ? C.text2 : C.accent2 }, line: { color: last ? C.text2 : C.accent2 }, objectName: 'weak-dot-' + i });
  s.addText(last ? '?' : String(i + 1), { isTextBox: true, x: RX, y: yy + 0.02, w: 0.26, h: 0.26, margin: 0, fontSize: 10, bold: true, color: C.background1, align: 'center', valign: 'middle' });
  s.addText([{ text: h + '：', options: { bold: true, fontSize: 10, color: C.text1 } }, { text: d, options: { fontSize: 10, color: C.text2 } }], { isTextBox: true, x: RX + 0.34, y: yy, w: RW - 0.36, h: 0.45, margin: 0, valign: 'top' }); });
// ── 右下角：下一代对比 ──
box(RX - 0.05, 6.14, RW + 0.1, 0.72, C.background1, C.accent6);
s.addText([{ text: '对比 · 下一代（800V 直流 + 侧柜，空冷岛）', options: { bold: true, fontSize: 9.5, color: C.text1, breakLine: true } },
  { text: '假设都兑现：2.83 小时/年（供电 0.49 → 0.97，冷却 4.48 → 1.76）。新设备打折：9.13。没有图纸和运行数据，全是假设。', options: { fontSize: 9, color: C.text2 } }],
  { isTextBox: true, x: RX + 0.03, y: 6.16, w: RW - 0.06, h: 0.68, margin: 0, valign: 'middle' });
s.addNotes('只看设施侧（供电、制冷），当前一代，默认的图纸布局（624 个超节点、638,976 卡）。次数 = 台数 × 每台每年的故障率 ×（1 − 冗余接住的比例）；一次折合任务停 = 10 分钟任务级恢复 + 修复时间 × 受影响的卡占比。已计入默认启用的三项措施：备用冷却塔、水泵、水力模块自动投入，柴发带载演练，漏液检测与分支关断（漏液减半）。按层：外电与中压 0.09、后备电源不到 0.01、供电单元 0.49、冷却 4.48 小时/年。敏感性：不上措施 7.85 小时/年；所有冗余只接住 90% 时 12.0 小时/年。下一代：二次侧管路 1.40、CBU 0.35、直流母线与保护 0.28、TMU 0.21、侧柜 0.17、固态变压器 0.13、极端高温 0.12 小时/年。数字是模型估算，不是实测，也不是芜湖现场的数。');
const out = require('path').join(__dirname, 'AIDC-分层架构与可靠性评估.pptx');
await pres.writeFile({ fileName: out }); await applyTheme(out, THEME); console.log('ok');
})();
