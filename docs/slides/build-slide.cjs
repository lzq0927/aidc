// 一页 PPT：AIDC 设施侧（供电、制冷）的分层架构、评估和薄弱点。数字来自 src/remap/aidc-scenario.ts 的输入假设和已启用的三项设施措施。
const pptxgen = require('pptxgenjs');
const { applyTheme } = require('/root/.claude/skills/synced/1064932a-c180-4e3d-bf31-eec13bdfda8c_afacf1c7-49ca-496e-977b-c3f193391d43/pptx/scripts/apply_theme.js');
(async () => {
const THEME = { name: 'AIDC', headFontFace: 'Microsoft YaHei', bodyFontFace: 'Microsoft YaHei',
  colors: { dk1: '1F2933', lt1: 'FFFFFF', dk2: '52606D', lt2: 'F1F4F7', accent1: 'B27A00', accent2: 'B3261E', accent3: '0E7490', accent4: 'FBF3DC', accent5: 'E0F2F7', accent6: 'D9E2EC', hlink: '0E7490', folHlink: '52606D' } };
const pres = new pptxgen(); pres.layout = 'LAYOUT_WIDE'; pres.theme = { headFontFace: THEME.headFontFace, bodyFontFace: THEME.bodyFontFace };
const C = pres.SchemeColor;
pres.defineSlideMaster({ title: 'ONE', background: { color: C.background1 }, objects: [
  { placeholder: { options: { name: 'title', type: 'title', x: 0.5, y: 0.28, w: 12.33, h: 0.8, fontSize: 22, bold: true, color: C.text1, align: 'left', valign: 'middle', margin: 0 }, text: '' } },
  { text: { text: '说明：每种设备多少年一遇、冗余能接住多少、修复多久，全部是假设，没有实测或厂商数据；数值是模型估算。计算、网络等 IT 侧不在本页范围。', options: { x: 0.5, y: 7.0, w: 12.33, h: 0.28, fontSize: 10, color: C.text2, margin: 0 } } } ] });
pres.addSection({ title: '设施侧' });
const s = pres.addSlide({ masterName: 'ONE', sectionTitle: '设施侧' });
s.addText('供电和制冷合计可用度约 99.96%，薄弱点在离机柜最近的液冷末端：二次侧漏液和 CDU', { placeholder: 'title' });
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
  { n: '① 园区', c: '1 个 · 52.4 万卡', h: 0.72, p: [['220kV 变电站', '3 座 · N-1', 0]], k: [], kn: '不设集中冷站', r: ['约 1/3 园区', '约 1300 年一次'] },
  { n: '② 组团', c: '8 个 · 各 2 栋楼', h: 0.72, p: [['110kV 降压站', '3 台主变', 0], ['柴发并机组', '4 组×12 台 · N+1', 0]], k: [], kn: '没有组团级设备', r: ['全园区（柴发没接上）', '约 1 万年一次'] },
  { n: '③ 机房楼', c: '16 栋 · 各 8 个 POD', h: 0.72, p: [['中压进线', 'A、B 两路 · 共 32 路', 0]], k: [], kn: '每个 POD 自带，楼内不共用', r: ['一栋楼 3.3 万卡', '约 160 年一次'] },
  { n: '④ POD', c: '128 个 · 四层堆叠\n各 4,096 卡', h: 1.2, p: [['干式变压器', '2 台 · 2N', 0], ['UPS', '2 套 · 2N', 0], ['锂电', '屋面 · 2 组', 0]], k: [['冷却塔', '3 用 1 备', 0], ['冷水机组', '3 用 1 备', 0], ['一次泵', 'N+1', 0], ['蓄冷罐', '切换时顶住', 0]], r: ['一个 POD 4,096 卡，停 4~8 小时', '全园区约 3 年一次'] },
  { n: '⑤ 超节点\n　 → 机柜', c: '512 个超节点\n10,240 台计算柜', h: 1.2, p: [['母线槽', 'A、B 两条', 0], ['柜内电源框', '2 个 · 各带整柜', 0]], k: [['CDU', '每超节点 1 台\n只接住 70%', 1], ['二次侧管路\n与快接头', '每柜一套 · 无冗余', 1]], r: ['超节点 1,024 卡：约 8 次/年', '机柜 64 卡：约 15 次/年'] } ];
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
  chips(r.p, XP, WP, C.accent4, C.accent1, ''); chips(r.k, XC, WC, C.accent5, C.accent3, r.kn);
  s.addText([{ text: r.r[0], options: { fontSize: 10, color: i === 4 ? C.accent2 : C.text1, bold: i === 4, breakLine: true } }, { text: r.r[1], options: { fontSize: 10, color: i === 4 ? C.accent2 : C.text2, bold: i === 4 } }], { isTextBox: true, x: XR, y, w: WR, h: r.h, margin: 0, valign: 'middle' });
  y += r.h + 0.07; });
T('冷机、冷却塔、一次泵从中压取电，不经过 UPS：市电切到柴发的几十秒里靠蓄冷罐供冷。', { x: X0, y: y - 0.02, w: 8.3, h: 0.26, fontSize: 10, color: C.text2 });
// ── 右：评估 ──
const RX = 9.15, RW = 3.68;
T('评估（只算供电和制冷）', { x: RX, y: 1.2, w: RW, h: 0.26, fontSize: 13, bold: true });
[['99.956%', '设施侧可用度'], ['3.8', '小时/年，折合整个任务停机'], ['94%', '来自最内一层的液冷末端']].forEach(([v, k], i) => { const x = RX + i * 1.25;
  box(x, 1.52, 1.18, 0.82, C.background2, C.background2); T(v, { x: x + 0.06, y: 1.56, w: 1.06, h: 0.38, fontSize: 16, bold: true, color: i === 2 ? C.accent2 : C.text1 }); T(k, { x: x + 0.06, y: 1.93, w: 1.06, h: 0.38, fontSize: 10, color: C.text2, valign: 'top' }); });
s.addChart(pres.charts.BAR, [{ name: '折合停机（小时/年）', labels: ['二次侧漏液', 'CDU', '机柜电源框', '其余 9 种合计'], values: [2.28, 1.31, 0.17, 0.07] }],
  { x: RX - 0.1, y: 2.4, w: RW + 0.1, h: 1.75, barDir: 'bar', chartColors: ['B3261E', 'B3261E', '9AA5B1', '9AA5B1'], showLegend: false, showTitle: true, title: '损失构成：折合整个任务停机（小时/年）', titleFontSize: 10, titleFontFace: '+mn-lt', titleColor: '52606D',
    showValue: true, dataLabelPosition: 'outEnd', dataLabelFontSize: 10, dataLabelFontFace: '+mn-lt', dataLabelColor: '1F2933', dataLabelFormatCode: '0.00',
    catAxisLabelFontSize: 10, catAxisLabelFontFace: '+mn-lt', catAxisLabelColor: '1F2933', catAxisOrientation: 'maxMin', valAxisHidden: true, valAxisMaxVal: 2.8, valGridLine: { style: 'none' }, catGridLine: { style: 'none' }, objectName: 'loss-chart' });
T('薄弱点', { x: RX, y: 4.22, w: RW, h: 0.26, fontSize: 13, bold: true });
const weak = [['二次侧管路与快接头', '没有冗余，漏了只能关这台柜。约 14 次/年（已按漏液检测减半），占设施损失 60%'], ['CDU', '双泵只接得住泵故障，换热器和控制器是单点。约 8 次/年，每次一个超节点，占 34%'], ['POD 级单元', '2N、N+1 接不住时整个 POD 停 4~8 小时，约 3 年一次，主要来自一次泵、UPS、冷机'], ['模型没覆盖的', 'A、B 两路同时失效的共因；检修时降冗余运行；切换期间蓄冷罐和柴发起机的时序配合']];
weak.forEach(([h, d], i) => { const yy = 4.52 + i * 0.6, last = i === 3;
  s.addShape(pres.ShapeType.ellipse, { x: RX, y: yy + 0.03, w: 0.28, h: 0.28, fill: { color: last ? C.text2 : C.accent2 }, line: { color: last ? C.text2 : C.accent2 }, objectName: 'weak-dot-' + i });
  s.addText(last ? '?' : String(i + 1), { isTextBox: true, x: RX, y: yy + 0.03, w: 0.28, h: 0.28, margin: 0, fontSize: 10.5, bold: true, color: C.background1, align: 'center', valign: 'middle' });
  s.addText([{ text: h + '：', options: { bold: true, fontSize: 10.5, color: C.text1 } }, { text: d, options: { fontSize: 10, color: C.text2 } }], { isTextBox: true, x: RX + 0.36, y: yy, w: RW - 0.5, h: 0.58, margin: 0, valign: 'top' }); });
s.addNotes('只看设施侧（供电、制冷）。次数 = 数量 ÷ 多少年一遇 ×（1 − 冗余接住比例）；一次折合任务停机 = 10 分钟任务级恢复 + 修复时间 × 受影响的卡占比。已计入三项设施措施：蓄冷罐连续供冷（冷源设备接住 99.9%）、柴发带载演练（接住 99.5%）、漏液检测与分支关断（漏液减半）。敏感性：把所有冗余的接住比例封顶到 90%，合计约 9 小时/年，可用度约 99.90%。');
const out = '/home/user/aidc/docs/slides/AIDC-分层架构与可靠性评估.pptx';
await pres.writeFile({ fileName: out }); await applyTheme(out, THEME); console.log('ok');
})();
