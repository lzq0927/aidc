// Atlas 950 超节点详图：整机组网 / 计算柜内部 / 通信路径 / 故障域 / 规格。
// 一张按需打开的工程图，全部由 atlas950.js 的模型生成；悬停高亮相关连线，点击锁定，右侧给出说明和来源。
import { mountCkpt } from './ckptview.js';
import { T, N, SRC, SPEC, CHIP, PARTS, NETS, TIERS, SEMANTICS, FAULTS, FAULT_GROUPS, LIMITS, BW, planesOfSfu, sfuOfPlane, l2Of, l2Info, peerOfL2Port, route } from '../../model/atlas950.ts';

const PLANE_COLOR = ['#2b7fd9', '#6aa7e6', '#1f9e8f', '#5fc0b4', '#d98613', '#e6ae58', '#7a5bd0', '#a692e0'];
const C_UB = '#c9544a', C_ETH = '#5b6b7c';
const TABS = [['net', '整机组网'], ['cab', '计算柜内部'], ['path', '通信路径'], ['fault', '故障域'], ['spec', '规格与来源'], ['ckpt', 'CKPT 保存仿真']];
const rect = (x, y, w, h, cls, a = '') => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="3" class="${cls}" ${a}/>`;
const text = (x, y, s, cls = '', anchor = 'middle') => `<text x="${x}" y="${y}" text-anchor="${anchor}" class="${cls}">${s}</text>`;
const src = (k) => `<i class="src" data-tag="${SRC[k].tag}" title="${SRC[k].name}">${SRC[k].tag}</i>`;
const rows = (list) => `<table>${list.map(([k, v, s]) => `<tr><td>${k}</td><td>${v}${s ? ' ' + src(s) : ''}</td></tr>`).join('')}</table>`;
const f1 = (v) => (+v.toFixed(2)).toString();

// ---------- 整机组网 ----------
const NET = { cabX: (c) => 44 + (c - 1) * 70, cabY: 410, cabW: 62, cabH: 150, icX: (i) => 70 + (i - 1) * 270, icY: 36, icW: 250, devX: (d) => { const f = l2Info(d); return NET.icX(f.icab) + 9 + (f.slot - 1) * 59 + (f.slot > 2 ? 6 : 0); }, devY: 66, devW: 52, devH: 46 };
function drawNet() {
  let s = '', lines = '';
  for (let i = 1; i <= T.icabs; i++) {
    s += `<g data-k="ic${i}" data-t="ic${i}">${rect(NET.icX(i), NET.icY, NET.icW, 94, 'box')}${text(NET.icX(i) + NET.icW / 2, NET.icY + 18, `灵衢互联柜 ${i}`, 'cap')}</g>`;
    for (const p of planesOfSfu(i)) {
      const x0 = NET.devX(l2Of(p, 1)), x1 = NET.devX(l2Of(p, 2)) + NET.devW;
      s += `<g data-k="p${p}" data-t="p${p}"><line x1="${x0}" y1="122" x2="${x1}" y2="122" stroke="${PLANE_COLOR[p - 1]}" stroke-width="3"/>${text((x0 + x1) / 2, 150, `平面 ${p}`, 'sm')}<rect x="${x0}" y="116" width="${x1 - x0}" height="40" class="hit"/></g>`;
    }
  }
  for (let d = 1; d <= N.l2s; d++) {
    const f = l2Info(d);
    s += `<g data-k="d${d}" data-t="d${d} ic${f.icab} p${f.plane}">${rect(NET.devX(d), NET.devY, NET.devW, NET.devH, 'dev')}${text(NET.devX(d) + NET.devW / 2, NET.devY + 19, `设备 ${f.slot}`, 'sm')}${text(NET.devX(d) + NET.devW / 2, NET.devY + 34, '128 口', 'xs')}</g>`;
  }
  s += text(600, 22, `L1 → L2：每个计算柜每个平面 16 条 800G 光链路，分到这个平面的 2 台互联设备；全机 ${N.links} 条`, 'note');
  for (let c = 1; c <= T.cabs; c++) {
    const x = NET.cabX(c), y = NET.cabY;
    let g = rect(x, y, NET.cabW, NET.cabH, 'box');
    for (let sf = 1; sf <= T.sfus; sf++) g += rect(x + 3 + (sf - 1) * 14.25, y + 4, 13.25, 20, 'sfu');
    for (let p = 1; p <= T.planes; p++) g += `<rect x="${x + 4 + (p - 1) * 7.1}" y="${y - 3}" width="5" height="6" fill="${PLANE_COLOR[p - 1]}"/>`;
    for (let n = 0; n < T.nodes; n++) g += rect(x + 5, y + 30 + n * 11.5, NET.cabW - 10, 8.5, 'node');
    for (let io = 0; io < T.ios; io++) g += rect(x + 5 + io * 27, y + 126, 25, 12, 'io');
    g += text(x + NET.cabW / 2, y + NET.cabH + 15, `计算柜 ${c}`, 'sm');
    s += `<g data-k="c${c}" data-t="c${c}">${g}</g>`;
    for (let p = 1; p <= T.planes; p++) for (let k = 1; k <= T.l2PerPlane; k++) {
      const d = l2Of(p, k), x1 = x + 6.5 + (p - 1) * 7.1, y1 = y - 3, x2 = NET.devX(d) + 5 + (c - 0.5) * ((NET.devW - 10) / T.cabs), y2 = NET.devY + NET.devH;
      lines += `<path d="M${x1} ${y1} C${x1} ${y1 - 130} ${x2} ${y2 + 150} ${x2} ${y2}" stroke="${PLANE_COLOR[p - 1]}" data-t="c${c} p${p} d${d} ic${l2Info(d).icab} l${c}-${d}"/>`;
    }
  }
  // 下方三张网
  const bus = [['param', 612, '参数面（Scale-Out）· RoCE · Spine-Leaf，图示双网络 · 每柜经 2 块 IO 转换刀片接入', C_ETH], ['biz', 648, '业务面 / 存储面 · 以太网 · 每节点 2 × 25GE', '#8a94a0'], ['mgmt', 684, '带外管理 · 灵衢管理刀片汇聚 UBM / BMC', '#b3bac2']];
  for (const [id, y, label, col] of bus) {
    let g = `<line x1="44" y1="${y}" x2="1156" y2="${y}" stroke="${col}" stroke-width="${id === 'param' ? 3 : 2}"/>`;
    for (let c = 1; c <= T.cabs; c++) g += `<line x1="${NET.cabX(c) + (id === 'param' ? 18 : id === 'biz' ? 31 : 44)}" y1="${NET.cabY + NET.cabH + 21}" x2="${NET.cabX(c) + (id === 'param' ? 18 : id === 'biz' ? 31 : 44)}" y2="${y}" stroke="${col}" stroke-width="1" data-t="c${c} ${id}"/>`;
    g += `<circle cx="0" cy="0" r="0"/>` + Array.from({ length: T.cabs }, (_, c) => `<circle cx="${NET.cabX(c + 1) + (id === 'param' ? 18 : id === 'biz' ? 31 : 44)}" cy="${y}" r="2.6" fill="${col}"/>`).join('') + `<text x="600" y="${y - 7}" class="sm halo">${label}</text><rect x="44" y="${y - 18}" width="1112" height="24" class="hit"/>`;
    s += `<g data-k="${id}" data-t="${id}">${g}</g>`;
  }
  return `<svg viewBox="0 0 1200 700" class="draw"><g class="links">${lines}</g>${s}</svg>`;
}

// ---------- 计算柜内部 ----------
const CAB = { sfuX: (s) => 404 + (s - 1) * 198, nodeX: (n) => 404 + (n - 1) * 97, ioX: (i) => 404 + (i - 1) * 392 };
function drawCab() {
  let s = '', lines = '';
  // 左：正面 / 背面示意
  const fx = 34, bx = 208, y0 = 70, W = 150;
  s += text(fx + W / 2, 56, '正面', 'cap') + text(bx + W / 2, 56, '背面', 'cap') + rect(fx, y0, W, 562, 'box') + rect(bx, y0, W, 562, 'box');
  s += `<g data-k="mgmt" data-t="mgmt">${rect(fx + 8, y0 + 8, W - 16, 20, 'mg')}${text(fx + W / 2, y0 + 22, '管理刀片', 'xs')}</g>`;
  for (let n = T.nodes; n >= 1; n--) {
    const y = y0 + 36 + (T.nodes - n) * 56 + (n <= 4 ? 40 : 0);
    s += `<g data-k="n${n}" data-t="n${n}">${rect(fx + 8, y, W - 16, 30, 'npuB')}${rect(fx + 8, y + 33, W - 16, 17, 'cpuB')}${text(fx + W / 2, y + 19, `节点 ${n} · NPU 刀片`, 'xs')}${text(fx + W / 2, y + 45, 'CPU 刀片', 'xs')}</g>`;
  }
  for (let i = 1; i <= T.ios; i++) s += `<g data-k="io${i}" data-t="io${i}">${rect(fx + 8 + (i - 1) * 68, y0 + 264, 66, 28, 'io')}${text(fx + 41 + (i - 1) * 68, y0 + 282, `IO 转换 ${i}`, 'xs')}</g>`;
  s += `<g data-k="psu" data-t="psu">${rect(fx + 8, y0 + 534, W - 16, 20, 'mg')}${text(fx + W / 2, y0 + 548, '电源模块 N+1 · 54V', 'xs')}</g>`;
  for (let sf = 1; sf <= T.sfus; sf++) {
    const x = bx + 15 + (sf - 1) * 31;
    let g = rect(x, y0 + 36, 27, 490, 'sfu');
    planesOfSfu(sf).forEach((p, j) => { for (let r = 0; r < 16; r++) g += `<rect x="${x + 4 + j * 11}" y="${y0 + 46 + r * 29.5 + Math.floor(r / 4) * 4}" width="8" height="5" fill="${PLANE_COLOR[p - 1]}" data-t="p${p} s${sf}"/>`; });
    s += `<g data-k="s${sf}" data-t="s${sf}">${g}</g>`;
  }
  s += `<g data-k="manifold" data-t="manifold"><line x1="${bx + 7}" y1="${y0 + 30}" x2="${bx + 7}" y2="${y0 + 530}" stroke="#16b2f2" stroke-width="4"/><line x1="${bx + W - 7}" y1="${y0 + 30}" x2="${bx + W - 7}" y2="${y0 + 530}" stroke="#f5782a" stroke-width="4"/><rect x="${bx + 2}" y="${y0 + 30}" width="10" height="500" class="hit"/><rect x="${bx + W - 12}" y="${y0 + 30}" width="10" height="500" class="hit"/></g>`;
  s += `<g data-k="psu" data-t="psu">${rect(bx + 8, y0 + 534, W - 16, 20, 'mg')}${text(bx + W / 2, y0 + 548, '54V Busbar · 双路输入', 'xs')}</g>`;
  s += text(fx + W + 12, 650, '8 列 × 16 只 = 128 只 800G 光模块；槽位排布为示意', 'xs') + text(bx + W / 2, y0 + 24, '4 块灵衢互联刀片（竖插）', 'xs');
  // 右：柜内连接
  s += text(792, 40, '柜内连接：水平的计算刀片和竖直的互联刀片正交直连，每块 NPU 刀片接到全部 4 块互联刀片', 'note');
  for (let sf = 1; sf <= T.sfus; sf++) {
    const x = CAB.sfuX(sf), [pa, pb] = planesOfSfu(sf);
    let g = rect(x, 78, 180, 150, 'box') + text(x + 90, 150, `灵衢互联刀片 ${sf} · L1`, 'cap');
    [pa, pb].forEach((p, j) => {
      const px = x + 10 + j * 84;
      g += `<g data-k="p${p}" data-t="p${p} s${sf}">${rect(px, 86, 76, 46, 'slot')}${text(px + 38, 127, `平面 ${p} · 16 口`, 'xs')}`;
      for (let q = 0; q < T.pics; q++) for (let r = 0; r < T.picPorts; r++) g += `<rect x="${px + 5 + q * 18 + (r % 2) * 7}" y="${92 + Math.floor(r / 2) * 9}" width="5.5" height="6.5" fill="${PLANE_COLOR[p - 1]}"/>`;
      g += `<path d="M${px + 38} 86 V68" stroke="${PLANE_COLOR[p - 1]}" stroke-width="2.5" marker-end="url(#arr)"/></g>`;
    });
    for (let c = 0; c < 16; c++) g += rect(x + 10 + c * 10 + (c > 7 ? 4 : 0), 160, 8, 8, 'chip');
    for (let c = 0; c < 4; c++) g += rect(x + 10 + c * 10 + (c > 1 ? 4 : 0), 192, 8, 8, 'chip2');
    g += text(x + 10, 182, 'NPU 侧 Unions 8 + 8', 'xs', 'start') + text(x + 10, 214, 'CPU / IO 侧 Unions 2 + 2', 'xs', 'start');
    s += `<g data-k="s${sf}" data-t="s${sf}">${g}</g>`;
  }
  s += text(792, 58, '800G 光 · 2+2 保护 → 灵衢互联柜（每个平面 2 台互联设备）', 'xs');
  for (let n = 1; n <= T.nodes; n++) {
    const x = CAB.nodeX(n), io = Math.ceil(n / T.nodesPerIo);
    let g = rect(x, 318, 86, 78, 'npuB') + rect(x, 404, 86, 44, 'cpuB') + text(x + 43, 468, `节点 ${n}`, 'sm');
    for (let u = 0; u < T.npuPerNode; u++) g += rect(x + 8 + (u % 4) * 18.5, 338 + Math.floor(u / 4) * 26, 14, 20, 'npu');
    for (let u = 0; u < T.cpuPerNode; u++) g += rect(x + 14 + u * 32, 414, 26, 16, 'cpu');
    g += text(x + 43, 332, '8 × 昇腾 950DT', 'xs') + text(x + 43, 443, '2 × 鲲鹏 950', 'xs');
    s += `<g data-k="n${n}" data-t="n${n}">${g}</g>`;
    for (let sf = 1; sf <= T.sfus; sf++) lines += `<path d="M${x + 43} 318 C${x + 43} 280 ${CAB.sfuX(sf) + 90} 270 ${CAB.sfuX(sf) + 90} 228" stroke="${C_UB}" data-t="n${n} s${sf} ${planesOfSfu(sf).map((p) => 'p' + p).join(' ')}"/>`;
    lines += `<path d="M${x + 43} 448 C${x + 43} 500 ${CAB.ioX(io) + 60 + ((n - 1) % 4) * 20} 520 ${CAB.ioX(io) + 60 + ((n - 1) % 4) * 20} 560" stroke="${C_UB}" data-t="n${n} io${io}"/>`;
  }
  for (let i = 1; i <= T.ios; i++) {
    const x = CAB.ioX(i);
    let g = rect(x, 560, 376, 84, 'box') + text(x + 188, 578, `灵衢 IO 转换刀片 ${i} · 对应节点 ${(i - 1) * 4 + 1}–${i * 4}`, 'cap');
    for (let c = 0; c < 2; c++) g += rect(x + 54 + c * 12, 592, 9, 9, 'chip2');
    for (let c = 0; c < T.nicPerIo; c++) g += rect(x + 150 + c * 26, 588, 20, 14, 'nic') + `<rect x="${x + 156 + c * 26}" y="612" width="8" height="6" fill="${C_ETH}"/><path d="M${x + 160 + c * 26} 602 V612" stroke="${C_ETH}"/>`;
    g += text(x + 60, 618, 'Unions × 2', 'xs') + text(x + 250, 634, `UB 网卡（1825）× ${T.nicPerIo} · 光模块 × ${T.nicPerIo}`, 'xs');
    g += `<path d="M${x + 250} 644 V672" stroke="${C_ETH}" stroke-width="2.5" marker-end="url(#arr2)"/>`;
    s += `<g data-k="io${i}" data-t="io${i}">${g}</g>`;
    for (let sf = 1; sf <= T.sfus; sf++) {
      const gx = i === 1 ? 398 - sf * 5 : 1186 + sf * 5 - 20;
      lines += `<path d="M${i === 1 ? x : x + 376} ${584 + sf * 8} H${gx} V${250 - sf * 4} H${CAB.sfuX(sf) + (i === 1 ? 30 : 150)} V228" stroke="${C_UB}" stroke-dasharray="3 2" data-t="io${i} s${sf}"/>`;
    }
  }
  s += text(792, 690, '800G 光 · 端口 bond → 参数面 Leaf（RoCE）', 'xs');
  const defs = `<defs><marker id="arr" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0L8 4L0 8z" fill="#69727c"/></marker><marker id="arr2" viewBox="0 0 8 8" refX="4" refY="4" markerWidth="5" markerHeight="5" orient="auto"><path d="M0 0L8 4L0 8z" fill="${C_ETH}"/></marker></defs>`;
  return `<svg viewBox="0 0 1200 700" class="draw">${defs}<g class="links thin">${lines}</g>${s}</svg>`;
}

// ---------- 说明面板 ----------
function infoOf(key) {
  const m = /^([a-z]+)(\d*)$/.exec(key) || [], k = m[1], i = +m[2];
  if (k === 'c') return { title: `计算柜 ${i}`, sub: '调度层级 Slice（tier 1）', desc: PARTS.cab.desc, src: 'spec', rows: [
    ['NPU', `${N.npuPerCab} 张昇腾 950DT（${T.nodes} 节点 × ${T.npuPerNode}）`, 'spec'], ['CPU', `${T.nodes * T.cpuPerNode} 个鲲鹏 950`, 'spec'], ['互联刀片（L1）', `${T.sfus} 块，每块 ${N.sfuPorts} 个 800G 光口`, 'topo'],
    ['出柜光链路', `${N.cabUplinks} 条 800G，${T.planes} 个平面各 16 条`, 'topo'], ['出柜带宽', `${f1(BW.cabUp.v)} TB/s（单向），约为本柜 NPU 总带宽的 ${Math.round(BW.crossRatio.v * 100)}%`, 'est'],
    ['2+2 保护组', `${T.planes * T.pics} 个，每组 4 只光模块`, 'topo'], ['参数面出口', `${T.ios} 块 IO 转换刀片 × ${T.nicPerIo} 张 UB 网卡`, 'topo'], ['供电 / 散热', '100 kW · 54V DC · 液冷', 'spec']] };
  if (k === 'ic') return { title: `灵衢互联柜 ${i}`, sub: `承载平面 ${planesOfSfu(i).join('、')}`, desc: PARTS.icab.desc, src: 'spec', rows: [['互联设备（L2）', `${T.l2PerIcab} 台，每台 ${N.l2Ports} 个 800G 光口`, 'topo'], ['接入光链路', `${T.l2PerIcab * N.l2Ports} 条，来自全部 ${T.cabs} 个计算柜`, 'topo'], ['整柜失效', `全机少 2 个平面，每个计算柜出柜带宽剩 ${Math.round(100 - 200 / T.planes)}%`, 'est'], ['部署差异', '官方正文按每柜 8 台设备算出 2 个互联柜；昇腾官网规格和两张图都是 4 柜、每柜 4 台。这里按 4 柜画', 'topo']] };
  if (k === 'd') { const f = l2Info(i); return { title: `互联柜 ${f.icab} · 设备 ${f.slot}`, sub: `灵衢互联设备（L2）· 平面 ${f.plane} 的第 ${f.k} 台`, desc: PARTS.l2.desc, src: 'topo', ports: i, rows: [['端口', `${N.l2Ports} × 800G，共 ${f1(BW.l2.v)} TB/s`, 'est'], ['每个计算柜', `8 条链路（4 个保护组各 2 条），占面板的一列`, 'topo'], ['对端', `所有计算柜的互联刀片 ${sfuOfPlane(f.plane)}，PIC 子卡的 ${f.k === 1 ? '1/2' : '3/4'} 口`, 'topo'], ['失效影响', '超节点内网络闪断约 2 秒，这个平面带宽减半；作业不失败就继续运行', 'limit']] }; }
  if (k === 'p') return { title: `平面 ${i}`, sub: '超平面（Scale-Up）· 灵衢 UB 2.0', desc: `每个计算柜的互联刀片 ${sfuOfPlane(i)} 为这个平面提供 16 个光口（4 个 PIC 子卡 × 4 口），连到互联柜 ${l2Info(l2Of(i, 1)).icab} 里的 2 台互联设备。8 个平面同时转发，任意 2 台互联设备都可以组成一个平面。`, src: 'topo', rows: [['互联设备', `${[1, 2].map((x) => `设备 ${l2Info(l2Of(i, x)).slot}`).join('、')}（互联柜 ${l2Info(l2Of(i, 1)).icab}）`, 'topo'], ['光链路', `${T.cabs * 16} 条（${T.cabs} 柜 × 16）`, 'topo'], ['保护', '每个 PIC 子卡的 4 个口是一个 2+2 保护组：1/2 口去第 1 台设备，3/4 口去第 2 台；单只光模块故障业务不中断', 'topo']] };
  if (k === 's') return { title: `灵衢互联刀片 ${i}`, sub: `L1 交换 · 平面 ${planesOfSfu(i).join('、')}`, desc: PARTS.sfu.desc, src: 'topo', rows: [['光口', `${N.sfuPorts} × 800G（两个平面各 16 口）`, 'topo'], ['互联芯片', 'Unions：NPU 侧 8 + 8 颗，CPU / IO 侧 2 + 2 颗；112G SerDes，400Gbps × 18', 'intro'], ['下行', '8 块 NPU 刀片直连；每张 NPU 到每块刀片的端口数官方未公开', 'asm'], ['整板失效', '超过 5 秒整柜上报卡 Unhealth，隔离整柜节点并重调度；维修要授权整柜', 'fast']] };
  if (k === 'n') return { title: `计算节点 ${i}`, sub: '调度层级 Node（tier 0）· NPU 刀片 + CPU 刀片', desc: `${PARTS.npuBlade.desc} ${PARTS.cpuBlade.desc}`, src: 'topo', rows: [['NPU', '8 张昇腾 950DT，每张互联带宽 1.68 TB/s（双向）', 'spec'], ['CPU', '2 个鲲鹏 950', 'spec'], ['超平面', '接到本柜全部 4 块互联刀片', 'topo'], ['参数面', `经 IO 转换刀片 ${Math.ceil(i / T.nodesPerIo)}（和另外 3 个节点共用）`, 'fast'], ['业务面', '2 × 25GE', 'topo']] };
  if (k === 'io') return { title: `灵衢 IO 转换刀片 ${i}`, sub: `UB ↔ RoCE · 对应节点 ${(i - 1) * 4 + 1}–${i * 4}`, desc: PARTS.io.desc, src: 'topo', rows: [['UB 网卡', `${T.nicPerIo} 张 1825（可配 16 张）`, 'topo'], ['光模块', `${T.nicPerIo} 只，接参数面 Leaf`, 'topo'], ['保护', '端口 bond：光模块故障业务不感知，带宽减半', 'fast'], ['整板失效', '4 个节点上报卡 Unhealth 并被隔离；维修要授权半柜', 'fast']] };
  if (PARTS[k]) return { title: PARTS[k].name, sub: PARTS[k].n ? `每${PARTS[k].per} ${PARTS[k].n} 个` : '', desc: PARTS[k].desc, src: PARTS[k].src, rows: [] };
  const net = NETS.find((x) => x.id === key);
  if (net) return { title: net.name, sub: net.proto, desc: net.desc, src: net.src, rows: net.rows };
  return null;
}
function portGrid(d) {
  let g = '';
  for (let r = 1; r <= T.l2Rows; r++) for (let c = 1; c <= T.l2Cols; c++) g += `<i data-port="${(c - 1) * T.l2Rows + r}" class="${Math.ceil(r / 2) % 2 ? '' : 'alt'}"></i>`;
  return `<h5>面板端口：8 行 × 16 列，一列对应一个计算柜</h5><div class="ports" data-d="${d}">${g}</div><p class="port-tip">把指针移到端口上，看它接到哪里</p>`;
}

// ---------- 通信路径 / 故障域 / 规格（文字页）----------
function pagePath() {
  const cases = [[{ cab: 1, node: 1, npu: 1 }, { cab: 1, node: 1, npu: 5 }], [{ cab: 1, node: 1, npu: 1 }, { cab: 1, node: 6, npu: 3 }], [{ cab: 1, node: 1, npu: 1 }, { cab: 12, node: 4, npu: 2 }], [{ sn: 1, cab: 1, node: 1, npu: 1 }, { sn: 2, cab: 7, node: 3, npu: 8 }]];
  const lane = ([a, b]) => {
    const r = route(a, b), t = TIERS[r.tier];
    const chain = r.chain.map((x) => (x.n ? `<div class="hop" data-k="${x.k}"><b>${x.n}</b><span>${x.s}</span></div>` : `<div class="wire" data-m="${x.m}"><span>${x.t}</span></div>`)).join('');
    return `<section class="lane"><header><b>tier ${t.tier} · ${t.scope}</b><span>${t.name} · ${t.net} · ${r.sw} 级交换 · ${r.pathsText} ${src(t.src)}</span></header><div class="chain">${chain}</div></section>`;
  };
  return `<div class="page wide"><p class="lead">两张 NPU 之间怎么通信，取决于它们在不同层级上是否同属一个单元。调度器按同样的层级放置任务：约束到 tier 越低，通信越快。</p>${cases.map(lane).join('')}
    <h4>带宽</h4>${rows([[BW.npu.text, `${BW.npu.v} TB/s`, 'spec'], [BW.cabUp.text, `${f1(BW.cabUp.v)} TB/s`, 'est'], ['柜内', '不经过出柜链路，64 张卡之间走互联刀片', 'topo'], ['跨柜', `64 张卡共用 ${N.cabUplinks} 条 800G，出柜带宽约为卡侧总带宽的 ${Math.round(BW.crossRatio.v * 100)}%`, 'est'], [BW.paramCab.text, `${f1(BW.paramCab.v)} TB/s`, 'est']])}
    <h4>通信语义与软件栈</h4>${rows(SEMANTICS)}</div>`;
}
function pageFault() {
  const byId = Object.fromEntries(FAULTS.map((f) => [f.id, f]));
  const body = FAULT_GROUPS.map(([g, ids]) => `<tr class="grp"><td colspan="7">${g}</td></tr>` + ids.map((id) => { const f = byId[id]; return `<tr><td>${f.obj}</td><td>${f.effect}</td><td><i class="rad" data-r="${f.radius.includes('超节点') ? 3 : f.radius.includes('柜') ? 2 : 1}">${f.radius}</i></td><td>${f.dp}</td><td>${f.maos}</td><td>${f.train}</td><td>${f.infer}</td></tr>`; }).join('')).join('');
  return `<div class="page wide"><p class="lead">故障对象、影响和处理方式取自华为云文档的故障快恢清单 ${src('fast')}；爆炸半径一列是按清单和系统约束整理的。</p>
    <table class="fdom"><thead><tr><th>故障对象</th><th>影响</th><th>爆炸半径</th><th>设备插件</th><th>平台</th><th>训练侧恢复</th><th>推理侧恢复</th></tr></thead><tbody>${body}</tbody></table>
    <h4>和组网有关的系统约束 ${src('limit')}</h4>${rows(LIMITS)}</div>`;
}
function pageSpec() {
  const gaps = [['互联柜数量', '官方正文按每柜 8 台互联设备算出 2 个互联柜；昇腾官网规格、外观图和两张组网图都是 4 个互联柜、每柜 4 台。本模型按 4 柜，改 T.icabs 和 T.l2PerIcab 可切换'], ['互联刀片内部连线', '官方只给出芯片数量（NPU 侧 8 + 8，CPU / IO 侧 2 + 2）和 32 个光口，没有给出每张 NPU 接几个口、芯片之间怎么连'], ['柜内槽位排布', '官方说明是正交架构、全盲插，没有给出各刀片的具体槽位；3D 和示意图里的上下位置是本模型的假设'], ['管理刀片数量', '官方未给，按每柜 1 块'], ['参数面端口速率', '图示 Leaf 为 64 × 800G 下行，据此按 800G 计'], ['出柜带宽占比', '由 128 × 800G 和每张 NPU 1.68 TB/s 推算，不是官方给出的收敛比']];
  return `<div class="page"><h4>整机规格</h4>${rows(SPEC)}<h4>昇腾 950DT 芯片</h4>${rows(CHIP)}<h4>四张网</h4>${rows(NETS.map((n) => [n.name, `${n.proto}。${n.desc}`, n.src]))}
    <h4>官方没有公开、本模型自己定的地方</h4>${rows(gaps)}
    <h4>资料来源</h4><ul class="srcs">${Object.values(SRC).filter((x) => x.url).map((x) => `<li><a href="${x.url}" target="_blank" rel="noopener">${x.name}</a></li>`).join('')}</ul></div>`;
}

// ---------- 装配 ----------
export function initSn950(host) {
  host.innerHTML = `<header><div><b>Atlas 950 SuperPoD</b><span>1024 卡超节点 · ${T.cabs} 计算柜 + ${T.icabs} 灵衢互联柜 · ${T.planes} 个超平面</span></div>
    <div class="seg">${TABS.map(([id, n]) => `<button data-tab="${id}">${n}</button>`).join('')}</div><span class="grow"></span><button class="x" title="关闭（Esc）">×</button></header>
    <div class="body"><div class="stage"></div><aside class="info"></aside></div>`;
  const stage = host.querySelector('.stage'), info = host.querySelector('.info');
  let tab = 'net', lock = null, svg = null, ck = null;
  const DEF = {
    net: { title: '整机组网', sub: '悬停看连线，点击锁定', desc: `上面是 ${T.icabs} 个灵衢互联柜里的 ${N.l2s} 台互联设备（L2），下面是 ${T.cabs} 个计算柜（L1 在柜内的互联刀片上）。每条线是一个计算柜到一台互联设备的 8 条 800G 光链路，颜色区分 8 个平面。最下面三条线是参数面、业务面和带外管理。`, src: 'topo',
      rows: [['NPU / CPU', `${N.npus} / ${N.cpus}`, 'spec'], ['出柜光链路', `${N.links} 条 800G`, 'topo'], ['光模块', `${N.optics} 只`, 'est'], ['2+2 保护组', `${N.groups} 个`, 'topo'], ['整机互联带宽', '1.72 PB/s', 'spec']] },
    cab: { title: '计算柜内部', sub: '悬停看连线，点击锁定', desc: '左边是正面和背面的示意，右边是柜内连接：红色实线是 NPU 刀片到互联刀片、CPU 刀片到 IO 转换刀片的 UB 电连接，虚线是 UB 网卡到互联刀片；彩色箭头是出柜的 800G 光口。', src: 'topo',
      rows: [['计算节点', `${T.nodes} 个 = ${T.nodes} 块 NPU 刀片 + ${T.nodes} 块 CPU 刀片`, 'topo'], ['互联刀片', `${T.sfus} 块，共 ${N.cabUplinks} 个 800G 光口`, 'topo'], ['IO 转换刀片', `${T.ios} 块，共 ${T.ios * T.nicPerIo} 张 UB 网卡`, 'topo'], ['柜内互连', '全电，没有线缆', 'intro']] },
  };
  const show = (key) => {
    const d = (key && infoOf(key)) || DEF[tab]; if (!d) return;
    info.innerHTML = `<b class="t">${d.title}</b><span class="s">${d.sub || ''}</span><p>${d.desc} ${src(d.src)}</p>${d.rows.length ? rows(d.rows) : ''}${d.ports ? portGrid(d.ports) : ''}`;
  };
  const light = (key) => {
    if (!svg) return;
    svg.querySelectorAll('.hi').forEach((e) => e.classList.remove('hi'));
    svg.classList.toggle('dim', !!key);
    if (key) svg.querySelectorAll(`[data-t~="${key}"]`).forEach((e) => e.classList.add('hi'));
  };
  const render = () => {
    host.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
    lock = null; if (ck) { ck.dispose(); ck = null; }
    const body = host.querySelector('.body'); body.classList.toggle('sim', tab === 'ckpt');
    if (tab === 'ckpt') { body.classList.add('text'); stage.innerHTML = ''; svg = null; ck = mountCkpt(stage); api.ckpt = ck; return; }
    const draw = tab === 'net' ? drawNet() : tab === 'cab' ? drawCab() : null;
    host.querySelector('.body').classList.toggle('text', !draw);
    stage.innerHTML = draw || (tab === 'path' ? pagePath() : tab === 'fault' ? pageFault() : pageSpec());
    svg = stage.querySelector('svg'); stage.scrollTop = 0;
    if (draw) show(null);
  };
  const keyAt = (e) => { const g = e.target.closest && e.target.closest('[data-k]'); return g && stage.contains(g) ? g.dataset.k : null; };
  stage.addEventListener('mousemove', (e) => { if (!svg || lock) return; const k = keyAt(e); if (k !== stage._k) { stage._k = k; light(k); show(k); } });
  stage.addEventListener('mouseleave', () => { if (!lock) { stage._k = null; light(null); show(null); } });
  stage.addEventListener('click', (e) => { if (!svg) return; const k = keyAt(e); lock = k && k !== lock ? k : null; stage._k = lock; light(lock); show(lock); });
  info.addEventListener('mousemove', (e) => {
    const p = e.target.dataset && e.target.dataset.port, grid = info.querySelector('.ports'), tip = info.querySelector('.port-tip');
    if (!grid) return;
    if (!p) { if (grid._p) { grid._p = null; light(lock); tip.textContent = '把指针移到端口上，看它接到哪里'; } return; }
    if (p === grid._p) return; grid._p = p;
    const l = peerOfL2Port(+grid.dataset.d, +p);
    tip.innerHTML = `端口 ${p} ← 计算柜 ${l.cab} · 互联刀片 ${l.sfu} · 平面 ${l.plane} · PIC 子卡 ${l.pic} 的 ${l.port} 口`;
    light(`l${l.cab}-${grid.dataset.d}`);
  });
  host.querySelector('.seg').addEventListener('click', (e) => { if (e.target.dataset.tab) { tab = e.target.dataset.tab; render(); } });
  const api = {
    open(t) { if (t) tab = t; host.classList.remove('hidden'); render(); api.onToggle && api.onToggle(true); },
    close() { if (ck) { ck.dispose(); ck = null; } host.classList.add('hidden'); api.onToggle && api.onToggle(false); },
    get isOpen() { return !host.classList.contains('hidden'); },
  };
  host.querySelector('header .x').onclick = api.close;
  return api;
}

// 给 React 工作台用：只渲染一个页签（cab / path / fault / spec）到 host，返回卸载函数
export function mountLegacyTab(host, tab) {
  host.innerHTML = '<div class="body"><div class="stage"></div><aside class="info"></aside></div>';
  const body = host.firstChild, stage = body.querySelector('.stage'), info = body.querySelector('.info');
  const draw = tab === 'cab' ? drawCab() : null;
  body.classList.toggle('text', !draw);
  stage.innerHTML = draw || (tab === 'path' ? pagePath() : tab === 'fault' ? pageFault() : pageSpec());
  if (!draw) return () => { host.innerHTML = ''; };
  const svg = stage.querySelector('svg');
  const DEF = { title: '计算柜内部', sub: '悬停看连线，点击锁定', desc: '左边是正面和背面的示意，右边是柜内连接：红色实线是 NPU 刀片到互联刀片、CPU 刀片到 IO 转换刀片的 UB 电连接，虚线是 UB 网卡到互联刀片；彩色箭头是出柜的 800G 光口。', src: 'topo',
    rows: [['计算节点', `${T.nodes} 个 = ${T.nodes} 块 NPU 刀片 + ${T.nodes} 块 CPU 刀片`, 'topo'], ['互联刀片', `${T.sfus} 块，共 ${N.cabUplinks} 个 800G 光口`, 'topo'], ['IO 转换刀片', `${T.ios} 块，共 ${T.ios * T.nicPerIo} 张 UB 网卡`, 'topo'], ['柜内互连', '全电，没有线缆', 'intro']] };
  let lock = null, cur;
  const show = (key) => { const d = (key && infoOf(key)) || DEF; info.innerHTML = `<b class="t">${d.title}</b><span class="s">${d.sub || ''}</span><p>${d.desc} ${src(d.src)}</p>${d.rows.length ? rows(d.rows) : ''}`; };
  const light = (key) => { svg.querySelectorAll('.hi').forEach((e) => e.classList.remove('hi')); svg.classList.toggle('dim', !!key); if (key) svg.querySelectorAll(`[data-t~="${key}"]`).forEach((e) => e.classList.add('hi')); };
  const keyAt = (e) => { const g = e.target.closest && e.target.closest('[data-k]'); return g && stage.contains(g) ? g.dataset.k : null; };
  stage.addEventListener('mousemove', (e) => { if (lock) return; const k = keyAt(e); if (k !== cur) { cur = k; light(k); show(k); } });
  stage.addEventListener('mouseleave', () => { if (!lock) { cur = null; light(null); show(null); } });
  stage.addEventListener('click', (e) => { const k = keyAt(e); lock = k && k !== lock ? k : null; cur = lock; light(lock); show(lock); });
  show(null);
  return () => { host.innerHTML = ''; };
}
