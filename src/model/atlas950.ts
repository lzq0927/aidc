// Atlas 950 SuperPoD（1024 卡超节点）：规格、组成、组网、通信层级、故障域。
// 只有数据和纯函数，不依赖渲染。3D 场景、组网详图和仿真都从这里取数，后续的方案设计和评估也以它为准。
// 每一项都标了来源：spec / intro / topo / sched / limit / fast 是官方资料；est 是由官方数字推算；asm 是官方没有公开、本模型自己的假设。

const HC = 'https://support.huaweicloud.com/resmgmt-modelarts/resmgmt-a5_000';
export type SrcKey = 'spec' | 'intro' | 'topo' | 'sched' | 'limit' | 'fast' | 'est' | 'asm';
export const SRC: Record<SrcKey, { tag: string; name: string; url?: string }> = {
  spec: { tag: '官方', name: '昇腾官网 · Atlas 950 SuperPoD 技术规格', url: 'https://www.hiascend.com/hardware/cluster' },
  intro: { tag: '官方', name: '华为云文档 · Atlas 950 SuperPoD 超节点介绍', url: `${HC}2.html` },
  topo: { tag: '官方', name: '华为云文档 · Atlas 950 SuperPoD 的组网拓扑', url: `${HC}3.html` },
  sched: { tag: '官方', name: '华为云文档 · 基于 Atlas 950 SuperPoD 的调度方式', url: `${HC}4.html` },
  limit: { tag: '官方', name: '华为云文档 · A5 系统约束', url: `${HC}5.html` },
  fast: { tag: '官方', name: '华为云文档 · 故障快恢', url: `${HC}7.html` },
  est: { tag: '推算', name: '由官方数字推算' },
  asm: { tag: '假设', name: '官方未公开，本模型的假设' },
};

// ---------- 数量（1024 卡超节点）----------
export const T = {
  cabs: 16,          // 计算柜
  icabs: 4,          // 灵衢互联柜（昇腾官网规格和华为云两张图都是 4 柜；华为云正文按"每柜 8 台设备"算出 2 柜）
  l2PerIcab: 4,      // 每个互联柜的灵衢互联设备（L2）台数
  planes: 8,         // 超平面
  l2PerPlane: 2,     // 每个平面 2 台灵衢互联设备
  nodes: 8,          // 每柜计算节点（1 块 NPU 刀片 + 1 块 CPU 刀片）
  npuPerNode: 8, cpuPerNode: 2,
  sfus: 4,           // 每柜灵衢互联刀片（L1）
  planesPerSfu: 2,   // 每块互联刀片提供 2 个平面的接口
  pics: 4,           // 每个平面 4 个 PIC 子卡
  picPorts: 4,       // 每个 PIC 子卡 4 个 UB 端口 = 一个 2+2 光模块保护组
  l2Rows: 8, l2Cols: 16,   // 灵衢互联设备面板：8 行 × 16 列 = 128 口，列对应计算柜
  ios: 2,            // 每柜灵衢 IO 转换刀片
  nicPerIo: 8,       // 每块 IO 转换刀片的 UB 网卡数（可选 8 或 16）
  nodesPerIo: 4,     // 一块 IO 转换刀片对应 4 个节点（半柜）
  portGbps: 800,     // 出柜光口速率
};
export const N = {
  npuPerCab: T.nodes * T.npuPerNode,                 // 64
  npus: T.cabs * T.nodes * T.npuPerNode,             // 1024
  cpus: T.cabs * T.nodes * T.cpuPerNode,             // 256
  nodes: T.cabs * T.nodes,                           // 128
  l2s: T.planes * T.l2PerPlane,                      // 16
  sfuPorts: T.planesPerSfu * T.pics * T.picPorts,    // 32
  cabUplinks: T.sfus * T.planesPerSfu * T.pics * T.picPorts,   // 128
  l2Ports: T.l2Rows * T.l2Cols,                      // 128
  links: T.cabs * T.sfus * T.planesPerSfu * T.pics * T.picPorts,   // 2048
  groups: T.cabs * T.planes * T.pics,                // 512 个 2+2 保护组
  optics: T.cabs * T.sfus * T.planesPerSfu * T.pics * T.picPorts * 2,   // 4096 只光模块（链路两端各一只）
};

// ---------- 整机规格 ----------
export const SPEC = [
  ['形态', '16 个计算柜 + 4 个灵衢互联柜，都是 44OU', 'spec'],
  ['NPU', '最多 1024 张昇腾 950DT（每柜 64 张）', 'spec'],
  ['CPU', '最多 256 个鲲鹏 950（每柜 16 个）', 'spec'],
  ['AI 算力', '1 EFLOPS（mxFP8 / FP8 / HiF8），2 EFLOPS（mxFP4）', 'spec'],
  ['片上内存', '1024 × 96 GB，带宽 4.0 TB/s', 'spec'],
  ['系统内存', '3072 个 DDR 插槽，单根最大 96 GB；全局内存统一编址 256 TB', 'spec'],
  ['互联带宽', '每张 NPU 1.68 TB/s（双向），整机 1.72 PB/s', 'spec'],
  ['本地存储', '512 块 2.5 英寸硬盘', 'spec'],
  ['供电', '380V AC / 336V DC / 240V DC 输入，柜内 54V DC 集中供电，电源模块 N+1，双路输入；单柜 100 kW', 'spec'],
  ['散热', '计算柜和互联柜都是液冷，计算柜液冷比 83.6%', 'intro'],
  ['机柜尺寸', '2250 × 600 × 1400 mm（高 × 宽 × 深）', 'spec'],
  ['可扩展规模', '64 / 256 / 512 / 1024 卡，按柜扩展；单个计算柜可以独立成为 64 卡超节点', 'topo'],
];

// 昇腾 950DT 芯片
export const CHIP = [
  ['封装', '2 个 AI Die + 2 个 IO Die + 4 个片上内存模块合封，Die 之间用 D2D Clink 连接，整片内存统一访问（UMA）', 'intro'],
  ['AI 计算', '36 个 AI 子系统，每个含 1 个 Cube Core 和 2 个 Vector Core', 'intro'],
  ['AI CPU', '4 个 Cluster，每个含 2 个 Linx816 双线程处理器和 4 MB L3 缓存', 'intro'],
  ['预处理', '4 个 DVPP 子系统：4 个 VPC、4 个 JPEG 编码、8 个 JPEG 解码', 'intro'],
  ['缓存', '128 MB 统一访问的 L2 缓存', 'intro'],
  ['片上内存', '96 GB，带宽 4 TB/s', 'intro'],
  ['灵衢 2.0', 'UB 2.0 协议：URMA 异步访存、UB Memory 全局内存语义', 'intro'],
  ['以太接入', '2 × 400Gbps UBoE，可拆成 1×400 或 2×200', 'intro'],
  ['PCIe', '复用端口提供 PCIe Gen5 x16，支持 EP 和 RC 模式', 'intro'],
];

// ---------- 组成 ----------
// 部件：id、名称、每柜数量、说明、来源。3D 内部视图和组网详图的悬停说明都取自这里。
export const PARTS = {
  cab: { name: '计算柜', per: '超节点', n: T.cabs, src: 'spec',
    desc: '44OU 整柜预集成，64 张 NPU + 16 个 CPU + 电源；正交架构，水平的计算刀片和竖直的互联刀片直接对插，柜内全电互连、没有线缆。调度层级里是一个 Slice。' },
  npuBlade: { name: 'NPU 计算刀片', per: '柜', n: T.nodes, src: 'topo', desc: '每块 8 张昇腾 950DT，冷板液冷。和同一槽位的 CPU 刀片组成一个计算节点。' },
  cpuBlade: { name: 'CPU 计算刀片', per: '柜', n: T.nodes, src: 'topo', desc: '每块 2 个鲲鹏 950。内存条和硬盘按整机总数平均是每块 24 条 DDR、4 块盘（推算）。' },
  sfu: { name: '灵衢互联刀片（L1 交换）', per: '柜', n: T.sfus, src: 'topo',
    desc: `每块 ${N.sfuPorts} 个 800G 光口，提供 2 个平面的接口；板上 16 颗 NPU 侧互联芯片（Unions）和 4 颗 CPU / IO 侧互联芯片。8 块 NPU 刀片都和它直连。` },
  io: { name: '灵衢 IO 转换刀片', per: '柜', n: T.ios, src: 'topo',
    desc: `做 UB 和 RoCE 的协议转换，把节点接到参数面。每块 ${T.nicPerIo} 张 UB 网卡（1825，可配 16 张）和同样数量的光模块，2 颗互联芯片；一块对应 ${T.nodesPerIo} 个节点（半柜）。` },
  mgmt: { name: '灵衢管理刀片', per: '柜', n: 1, src: 'intro', desc: '汇聚柜内 UBM / BMC 网口和带内管理网口，对外提供 Redfish、SNMP、NETCONF，由 CCAE 或第三方网管纳管。数量官方未给，这里按每柜 1 块画。' },
  psu: { name: '电源模块', per: '柜', n: null, src: 'intro', desc: '双路交流输入，N+1 冗余，输出 54V DC，通过 Busbar 盲插给所有刀片供电。' },
  manifold: { name: '液冷 Manifold', per: '柜', n: 2, src: 'intro', desc: '供、回水各一根，刀片通过无滴漏快接头盲插。' },
  icab: { name: '灵衢互联柜', per: '超节点', n: T.icabs, src: 'spec', desc: `44OU，液冷。每柜 ${T.l2PerIcab} 台灵衢互联设备，对应 2 个平面。只有多柜组网才需要。` },
  l2: { name: '灵衢互联设备（L2 交换）', per: '互联柜', n: T.l2PerIcab, src: 'topo',
    desc: `基于 5808 高阶交换芯片（112G SerDes，51.2T）。面板 ${N.l2Ports} 个 800G 光口，8 行 × 16 列，每列对应一个计算柜。` },
};

// ---------- 四张网 ----------
export const NETS = [
  { id: 'up', name: '超平面（Scale-Up）', proto: '灵衢 UB 2.0', src: 'topo',
    desc: '超节点内 NPU、CPU 之间的总线级互联。柜内是 L1（互联刀片，全电），跨柜是 L1 → L2（互联设备，800G 光，2+2 保护）。8 个平面同时工作。',
    rows: [['L1 超平面', '同一个计算柜内，经灵衢互联刀片'], ['L2 超平面', '同一个超节点的不同计算柜之间，经灵衢互联设备'], ['出柜光链路', `每柜 ${N.cabUplinks} 条 800G，整机 ${N.links} 条、${N.optics} 只光模块`]] },
  { id: 'param', name: '参数面（Scale-Out）', proto: 'RoCE', src: 'topo',
    desc: '超节点之间的互联。节点经 IO 转换刀片上的 UB 网卡出柜，接 Spine-Leaf 网络；Leaf 上行不收敛，到每台 Spine 的链路数相同。图示为双网络，端口 bond 保护。',
    rows: [['出柜端口', `每柜 ${T.ios * T.nicPerIo} 个（每块 IO 转换刀片 ${T.nicPerIo} 张 UB 网卡），可配到 ${T.ios * 16} 个`], ['Leaf', '64 × 800G 下行 + 64 × 800G 上行（图示款型 XH9330）'], ['Spine', '128 × 800G']] },
  { id: 'biz', name: '业务面（含带内管理）与存储面', proto: '以太网', src: 'topo',
    desc: '计算节点每个 2 × 25GE 接入交换机（CE6865，成对），再用 100G 上联汇聚交换机（CE9860）。检查点和数据集走这张网到存储。',
    rows: [['接入', '2 × 25GE / 节点'], ['上联', '100G']] },
  { id: 'mgmt', name: '带外管理', proto: 'Redfish / SNMP / NETCONF', src: 'intro',
    desc: '灵衢管理刀片汇聚柜内 UBM 和 BMC 网口，统一由 CCAE 纳管。', rows: [] },
];

// ---------- 通信层级（对应调度器的网络拓扑层级）----------
export const TIERS = [
  { tier: 0, name: 'Node', scope: '同一个计算节点（一块 NPU 刀片的 8 张卡）', net: 'L1 超平面', sem: 'UB Memory / URMA', src: 'sched' },
  { tier: 1, name: 'Slice', scope: '同一个计算柜（64 张卡）', net: 'L1 超平面', sem: 'UB Memory / URMA', src: 'sched' },
  { tier: 2, name: 'HyperInstanceGroup', scope: '同一个超节点（1024 张卡）', net: 'L2 超平面', sem: 'UB Memory / URMA', src: 'sched' },
  { tier: 3, name: 'HyperCluster', scope: '同一个参数面网络（多个超节点）', net: '参数面', sem: 'RoCE', src: 'sched' },
];
// 通信语义与软件栈
export const SEMANTICS = [
  ['UB Memory', '低时延的同步内存语义（Load / Store），最大支持 1K 超节点范围', 'intro'],
  ['URMA', '大规模异步访存，支持 8K 超节点范围', 'intro'],
  ['HCCL', '集合通信库，做多卡之间的数据并行和模型并行；底层是 HCOMM 通信库和 HCCP 适配协议', 'intro'],
  ['CCU', 'NPU 里加速集合通信的硬件单元', 'intro'],
  ['UBoE / UB2E', '以太网上的 UB / UB 到以太网的转换桥，NPU 经它们接入参数面', 'intro'],
];

// ---------- 端口级连线（官方表 1 的规则）----------
/** 一条出柜光链路：计算柜一侧的位置，和它接到的互联设备端口。 */
export interface Link { cab: number; sfu: number; plane: number; pic: number; port: number; l2: number; row: number; col: number; l2port: number; group: string }
/** 一张 NPU 的位置（都从 1 起；sn 缺省视为同一个超节点）。 */
export interface NpuRef { sn?: number; cab: number; node: number; npu: number }
/** 失效集合：互联刀片 '柜-刀片'、互联设备编号、互联柜编号、光链路 '柜-平面-PIC-口'。 */
export interface FailedSet { sfu?: string[]; l2?: number[]; icab?: number[]; link?: string[] }

export const sfuOfPlane = (p: number) => Math.ceil(p / T.planesPerSfu);
export const planesOfSfu = (s: number): [number, number] => [s * 2 - 1, s * 2];
export const l2Of = (plane: number, k: number) => (plane - 1) * T.l2PerPlane + k;   // 超节点内的灵衢互联设备编号 1…16；k = 平面内第几台
export const l2Info = (d: number) => ({ d, plane: Math.ceil(d / T.l2PerPlane), k: ((d - 1) % T.l2PerPlane) + 1, icab: Math.ceil(d / T.l2PerIcab), slot: ((d - 1) % T.l2PerIcab) + 1 });
export const l2Name = (d: number) => { const i = l2Info(d); return `互联柜 ${i.icab} · 设备 ${i.slot}`; };
// 计算柜 cab 的平面 plane、PIC 子卡 pic、端口 port（都从 1 起）接到哪台设备的哪个口。
// 规则：PIC 的 1/2 口去平面的第 1 台设备，3/4 口去第 2 台；奇数口接奇数行，偶数口接偶数行；设备端口按列编号，一列 8 个口对应一个计算柜。
export function linkOf(cab: number, plane: number, pic: number, port: number): Link {
  const k = port <= 2 ? 1 : 2, row = (pic - 1) * 2 + (port % 2 ? 1 : 2), d = l2Of(plane, k);
  return { cab, sfu: sfuOfPlane(plane), plane, pic, port, l2: d, row, col: cab, l2port: (cab - 1) * T.l2Rows + row, group: `${cab}-${plane}-${pic}` };
}
export function peerOfL2Port(d: number, n: number): Link {
  const { plane, k } = l2Info(d), cab = Math.ceil(n / T.l2Rows), row = ((n - 1) % T.l2Rows) + 1;
  return linkOf(cab, plane, Math.ceil(row / 2), (k - 1) * 2 + (row % 2 ? 1 : 2));
}
export function allLinks(): Link[] {
  const out: Link[] = [];
  for (let c = 1; c <= T.cabs; c++) for (let p = 1; p <= T.planes; p++) for (let q = 1; q <= T.pics; q++) for (let r = 1; r <= T.picPorts; r++) out.push(linkOf(c, p, q, r));
  return out;
}

// ---------- 通信路径 ----------
// a / b = { sn, cab, node, npu }（从 1 起，sn 缺省视为同一个超节点）
export function route(a: NpuRef, b: NpuRef) {
  const tier = (a.sn ?? 1) !== (b.sn ?? 1) ? 3 : a.cab !== b.cab ? 2 : a.node !== b.node ? 1 : 0;
  const A = `NPU ${a.npu}`, B = `NPU ${b.npu}`, at = (x: NpuRef) => `计算柜 ${x.cab} · 节点 ${x.node}`;
  const el = { m: '电', t: '柜内正交直连，UB' }, opt = { m: '光', t: '800G，2+2 保护，UB' };
  if (tier <= 1) return { tier, sw: 1, paths: T.sfus, pathsText: `${T.sfus} 块互联刀片都可达`,
    chain: [{ n: A, s: at(a), k: 'npu' }, el, { n: '灵衢互联刀片', s: 'L1 · 互联芯片 Unions', k: 'sfu' }, el, { n: B, s: at(b), k: 'npu' }] };
  if (tier === 2) return { tier, sw: 3, paths: N.l2s, pathsText: `${T.planes} 个平面 × 每平面 ${T.l2PerPlane} 台设备 = ${N.l2s} 台互联设备可选`,
    chain: [{ n: A, s: at(a), k: 'npu' }, el, { n: '灵衢互联刀片', s: `计算柜 ${a.cab} · L1`, k: 'sfu' }, opt, { n: '灵衢互联设备', s: '互联柜 · L2 · 5808', k: 'l2' }, opt, { n: '灵衢互联刀片', s: `计算柜 ${b.cab} · L1`, k: 'sfu' }, el, { n: B, s: at(b), k: 'npu' }] };
  const eth = { m: '光', t: '800G，RoCE' };
  return { tier, sw: 7, paths: null, pathsText: 'Spine-Leaf 无阻塞，等价多路径',
    chain: [{ n: A, s: `超节点 ${a.sn} · ${at(a)}`, k: 'npu' }, el, { n: '互联刀片', s: 'L1', k: 'sfu' }, el, { n: 'IO 转换刀片', s: 'UB 网卡 · UB→RoCE', k: 'io' }, eth, { n: 'Leaf', s: '参数面', k: 'sw' }, eth, { n: 'Spine', s: '参数面', k: 'sw' }, eth, { n: 'Leaf', s: '参数面', k: 'sw' }, eth,
      { n: 'IO 转换刀片', s: 'UB 网卡 · RoCE→UB', k: 'io' }, el, { n: '互联刀片', s: 'L1', k: 'sfu' }, el, { n: B, s: `超节点 ${b.sn} · ${at(b)}`, k: 'npu' }] };
}

// ---------- 带宽 ----------
const TB = (gbps: number) => gbps / 8000;   // Gbps → TB/s
export const BW = {
  npu: { v: 1.68, unit: 'TB/s', text: '每张 NPU 的互联带宽（双向）', src: 'spec' },
  cabUp: { v: TB(N.cabUplinks * T.portGbps), unit: 'TB/s', text: `每柜出柜带宽（单向）：${N.cabUplinks} × 800G`, src: 'est' },
  // 柜内不收敛；跨柜时每柜 64 张卡共用 128 条 800G，出柜带宽约为卡侧总带宽的四分之一
  crossRatio: { v: TB(N.cabUplinks * T.portGbps) / (N.npuPerCab * 0.84), text: '出柜带宽 ÷ 本柜 NPU 单向总带宽', src: 'est' },
  l2: { v: TB(N.l2Ports * T.portGbps), unit: 'TB/s', text: `每台灵衢互联设备的端口总带宽：${N.l2Ports} × 800G`, src: 'est' },
  paramCab: { v: TB(T.ios * T.nicPerIo * T.portGbps), unit: 'TB/s', text: `每柜参数面出口：${T.ios * T.nicPerIo} × 800G（图示速率）`, src: 'est' },
};

// 给定失效集合，算每个计算柜还剩多少出柜链路。failed = { sfu: ['cab-sfu'], l2: [d], icab: [i], link: ['cab-plane-pic-port'] }
export function uplinkHealth(failed: FailedSet = {}) {
  const F = { sfu: new Set(failed.sfu), l2: new Set(failed.l2), icab: new Set(failed.icab), link: new Set(failed.link) };
  const cabs = [];
  for (let c = 1; c <= T.cabs; c++) {
    let up = 0; const planes = new Set(); let groupsDown = 0;
    for (let p = 1; p <= T.planes; p++) for (let q = 1; q <= T.pics; q++) {
      let g = 0;
      for (let r = 1; r <= T.picPorts; r++) {
        const l = linkOf(c, p, q, r);
        if (F.sfu.has(`${c}-${l.sfu}`) || F.l2.has(l.l2) || F.icab.has(l2Info(l.l2).icab) || F.link.has(`${c}-${p}-${q}-${r}`)) continue;
        up++; g++; planes.add(p);
      }
      if (!g) groupsDown++;
    }
    cabs.push({ cab: c, up, frac: up / N.cabUplinks, planes: planes.size, groupsDown });
  }
  return { cabs, min: Math.min(...cabs.map((x) => x.frac)), planesMin: Math.min(...cabs.map((x) => x.planes)) };
}

// ---------- 故障域（官方"故障快恢"两张表）----------
// part = 对应本模型的哪个部件；radius = 爆炸半径；dp / maos = 设备插件和平台的处理；train / infer = 训练侧和推理侧的恢复策略
const F = (id: number, obj: string, part: string, effect: string, radius: string, dp: string, maos: string, train: string, infer: string) => ({ id, obj, part, effect, radius, dp, maos, train, infer });
const ISO = '隔离节点 + Job 重调度', ISO_I = '隔离节点 + 按配置的策略重调度', KEEP = '作业失败就重调度，不失败继续运行', RE = '作业失败，重调度', UNH = '超过 5 秒上报卡 Unhealth';
export const FAULTS = [
  F(1, 'NPU 模组', 'npu', '中断 / 亚健康', '节点', '上报卡 Unhealth', '隔离节点', ISO, ISO_I),
  F(2, 'D2D 链路（芯片内 Die 之间）', 'npu', '中断', '节点', UNH, '隔离节点', ISO, ISO_I),
  F(3, 'NPU 板', 'npuBlade', '中断', '节点', '上报卡 Unhealth', '隔离节点', ISO, ISO_I),
  F(4, 'NPU 到 L1 的链路', 'npuLink', '中断', '节点', UNH, '隔离节点', ISO, ISO_I),
  F(5, 'L1 Unions 芯片', 'sfu', '中断，带宽下降', '节点或柜', UNH, '不处理', KEEP, '不处理'),
  F(6, 'L1 到 L2 的链路（互联刀片内两级芯片之间）', 'sfu', '中断，带宽下降', '柜', '无处理', '不处理', KEEP, '不处理'),
  F(7, 'L2 Unions 芯片', 'sfu', '中断，带宽下降', '柜', '无处理', '不处理', KEEP, '不处理'),
  F(8, 'L1 出柜链路（800G 光）', 'optic', '中断 / 亚健康，带宽下降；光模块 2+2 保护，降 lane 运行', '柜', '无处理', '不处理', KEEP, '不处理'),
  F(9, '柜外 5808（灵衢互联设备）', 'l2', '中断 / 亚健康，带宽下降；超节点内网络闪断 2 秒', '超节点', '无处理', '不处理', KEEP, '不处理'),
  F(10, '交换板整体（灵衢互联刀片）', 'sfu', '中断，带宽下降；维修要授权整柜', '柜', `${UNH}（整柜）`, '隔离节点', ISO, ISO_I),
  F(11, 'NPU 到 CPU 的链路', 'cpuLink', '中断，带宽下降', '节点', '无处理', '隔离节点', RE, ISO_I),
  F(12, 'CPU 芯片', 'cpuBlade', '中断', '节点', '无处理', '隔离节点', RE, ISO_I),
  F(13, 'CPU 到 1825 的链路', 'io', '中断 / 亚健康', '节点', '无处理', '不处理', RE, '不处理'),
  F(14, '1825 芯片', 'io', '中断 / 亚健康', '节点（维修涉及 4 个节点）', '无处理', '不处理', RE, '不处理'),
  F(15, '1825 之间的板内 Unions', 'io', '中断，参数面带宽下降', '半柜', '无处理', '不处理', RE, '不处理'),
  F(16, '1825 单板（IO 转换刀片）', 'io', '中断；维修要授权半柜', '4 个节点', '4 个节点上报卡 Unhealth', '隔离 4 个节点', ISO, ISO_I),
  F(17, '1825 网卡', 'io', '中断，参数面带宽下降', '节点', '无处理', '不处理', RE, '不处理'),
  F(18, '1825 网卡出柜链路', 'paramLink', '亚健康，参数面带宽下降；端口 bond 保护，带宽减半', '节点', '无处理', '不处理', RE, '不处理'),
  F(19, '1825 到交换板的链路', 'io', '中断，参数面带宽下降', '节点', '无处理', '不处理', RE, '不处理'),
  F(20, '参数面 Leaf / Spine 交换机', 'paramSw', '性能下降', '多个节点', '—', '—', '—', '—'),
];
export const FAULT_GROUPS: [string, number[]][] = [['计算节点', [1, 2, 3, 4, 11, 12]], ['计算柜内灵衢总线', [5, 6, 7, 10]], ['出柜光链路与互联柜', [8, 9]], ['参数面', [13, 14, 15, 16, 17, 18, 19, 20]]];

// 系统约束里和组网有关的几条
export const LIMITS = [
  ['5808 故障会造成超节点内网络闪断 2 秒', '影响整个 1K 超节点，业务性能少量下降；业务闪断，要靠重启或 Token 级重推这类特性容错'],
  ['互联刀片和 RoCE 板故障会造成超节点内网络闪断', '性能下降程度随故障模式不同；维修要授权整柜（互联刀片）或半柜（RoCE 板）'],
  ['亲和调度约束到同一个机柜（Slice）时', '只能保证一个 Group 在同一柜内，不能保证各个柜都在同一个超节点'],
  ['小规格（8 / 16 / 32 / 40 / 48 卡）只用于 POC', '整柜 64 卡及以上才可商用'],
];

// 模型自检：端口不重不漏
export function selfCheck() {
  const links = allLinks(), seen = new Set<string>(), per: Record<number, number> = {};
  for (const l of links) {
    const key = `${l.l2}:${l.l2port}`; if (seen.has(key)) throw new Error(`重复端口 ${key}`); seen.add(key);
    per[l.l2] = (per[l.l2] || 0) + 1;
    const back = peerOfL2Port(l.l2, l.l2port);
    if (back.cab !== l.cab || back.plane !== l.plane || back.pic !== l.pic || back.port !== l.port) throw new Error(`反查不一致 ${key}`);
  }
  if (links.length !== N.links || Object.keys(per).length !== N.l2s || Object.values(per).some((v) => v !== N.l2Ports)) throw new Error('数量不符');
  return { links: links.length, l2: Object.keys(per).length, portsPerL2: N.l2Ports };
}
