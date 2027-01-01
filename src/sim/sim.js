// AIDC 多层仿真模型：园区 → 机房楼 → POD → 超节点 → 机柜
// 物理层级参考华为 AI DC「3D 数据中心」：每个 POD 是可独立运行的最小单元（故障域边界），
// 当前一代的设施结构按华为公开的《3D数据中心概要设计图库》（读图记录见 docs/design/14）：
// 每个超节点一个供电单元（A/B 各一台变压器 + 5 台并联 UPS + 屋面电池柜）；每个 POD 一个水力模块（板换 + 泵）和 4 台冷却塔，没有冷机和蓄冷罐。
// POD 内有若干超节点（计算柜 + 互联柜 + CDU）。中压和柴发仍按园区一级合并，没有按图纸分组。
// 规模：2 栋机房楼 × 8 个 POD（10MW 级）× 4 个超节点 ×（16 计算柜 + 4 互联柜，4:1），每计算柜 64 NPU。
// 园区级共享：市电变电站、柴发并机组(N+1)、中压配电/ATS。
// 这是因果模型而不是脚本动画：故障注入任意部件后，影响沿 供电→机柜→NPU→业务 或 冷却→温度→NPU→业务 自动传播。
// 时间是真实秒。用 advance(span) 往前走：内部按变步长推进，事件刚发生时步长小，之后放大。

import { FAULT_MODES, MODE, MODE_OF_TYPE, MECHANISMS, MECH, tDemo, fmtReal } from '../data/library.ts';
import { derive, topology } from '../model/profile.ts';
import { ATLAS950 } from '../data/profiles.ts';
import { speedByShare } from './flow/comm.ts';
import { LAYOUT, ZONE_WORD, zoneName } from './layout.js';
import { makeRng, makeScheduler, nextStep } from './kernel/kernel.ts';
import { workloadMethods, parseUnit, JOB_STATE, NODES_PER_SN, CORES_PER_NPU } from './workload.js';

const UNIT_AT = ['core', 'npu', 'node', 'opt', 'l1', 'sfu', 'rack', 'job'];   // 注入位置在计算柜内部的故障模式

/**
 * 园区布局，两种都保留（页面加载时定，换布局要重新加载）：
 *  - wuhu：按华为公开图纸。一栋楼 4 个象限，每个象限 13 个供电单元（= 13 个超节点），冷却塔和水力模块在象限内共用。逐柜仿真 1 号楼整栋（52 个超节点）。
 *  - pod ：本项目原来的划分。一栋楼 12 个 POD，每个 POD 4 个超节点、自带冷源。逐柜仿真 16 个 POD（1 号楼整栋 + 2 号楼南排）。
 * 代码里“pod”这个名字指“冷源分区”：wuhu 下是象限，pod 下是 POD。
 */
export { LAYOUT, ZONE_WORD, zoneName };
const WUHU = LAYOUT === 'wuhu';
export const BUILDINGS = WUHU
  ? [{ id: '1', name: '1 号楼', pods: ['1', '2', '3', '4'] }]
  : [
    { id: '1', name: '1 号楼', pods: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'] },
    { id: '2', name: '2 号楼（南排）', pods: ['13', '14', '15', '16'] },
  ];
export const PODS = BUILDINGS.flatMap((b) => b.pods);
export const bldOf = (p) => (WUHU || +p <= 12 ? '1' : '2');
export const SN_PER_POD = WUHU ? 13 : 4;
// 超节点的规模取自形态数据（src/data/profiles.ts）：Atlas 950 SuperPoD 1024 卡形态是 16 个计算柜 + 4 个灵衢互联柜，每柜 8 节点 × 8 NPU
const D950 = derive(ATLAS950);
export const RACKS_PER_SN = ATLAS950.cabinets;
export const ICS_PER_SN = D950.interconnectCabinets;
export const NPU_PER_RACK = D950.npusPerCabinet;
export const SIDES = ['A', 'B'];
export const N_GEN = 4;          // 柴发并机组，3 用 1 备
export const N_CH = 4;           // 每个冷源分区的补冷冷机台数（只有下一代有）
export const N_CT = WUHU ? 13 : 4;   // 每个冷源分区的冷却塔（下一代是干冷器）：图纸每象限 13 台；留 1 台备用是假设
export const N_HM = 3;           // 当前一代：每 POD 一个水力模块，里面 3 组泵（冷冻泵 + 冷却泵 + 板换），按 2 用 1 备（图纸是每个撬块各 3 台泵，几用几备图上没有）

const RACK_IDLE = 35;        // kW，计算柜空载功耗
const RACK_DYN = 105;        // kW，满频满载动态功耗（峰值 140kW 液冷机柜）
const IC_POWER = 20;         // kW，互联柜功耗
export const UPS_CAP = 3000; // kW，一个供电单元单侧 UPS 的容量：5 台 600kVA 并联（华为公开图纸，强电第 16 页；kVA 按 kW 算、5 台全用是假设）。超节点峰值约 2.3MW，单侧带得动
export const UPS_PER_SIDE = 5;
/** 一侧 UPS 此刻的容量：有模块退出检修（modsOut）时按台数折减。 */
const capOf = (u) => (UPS_CAP * (UPS_PER_SIDE - (u.modsOut || 0))) / UPS_PER_SIDE;
const UPS_UNSTABLE = 0.5;    // s，UPS 故障后电压波动持续时间（随后保护隔离）
const BAT_AUTONOMY = 600;    // s，锂电满载后备时间（10 分钟，假设）
const BAT_RECHARGE = 3600;   // s，锂电回充到满（假设）
// ── 下一代设施（gen2）：800V 直流 + 侧柜（CBU + BBU）+ 园区储能，空冷岛（干冷器）+ 补冷冷机，TMU。取值都是假设，和 model/generation.ts 一致 ──
const BBU_AUTONOMY = 180;    // s，侧柜 BBU 满载后备时间（CBU 只管头十几秒，合在一起算）
const BESS_DELAY = 1;        // s，园区构网型储能从失压到带上负载
const BESS_AUTONOMY = 3600;  // s，园区储能满载能撑多久
const TRIM_CAP = 0.4 * 3300 * SN_PER_POD / 4; // kW，单台补冷冷机的制冷量：3 台合起来能带约 40% 的负载
const AMBIENT_SET = 25;      // °C，默认室外气温
const TMU_ABSORB = 0.95;     // TMU 故障时冗余能接住的比例（厂商口径，没有验证）
// 下一代里，沿用的部件编号对应的设备换了名字：日志里的称呼跟着换
const G2_TERMS = [[/UPS 是双变换在线式，负载一直由逆变器供电：电源从市电换成锂电不需要切换动作，输出没有中断（0 毫秒）。/g, ''], [/双变换在线模式/g, '市电供电'], [/并机系统/g, ''], [/变压器 TX-/g, '固态变压器 SST-'], [/TX-/g, 'SST-'], [/UPS-/g, '直流电源 '], [/UPS/g, '直流电源'],
  [/锂电/g, 'BBU'], [/冷却塔/g, '干冷器'], [/(?<!补冷)冷机/g, '补冷冷机'], [/CDU/g, 'TMU'], [/逆变器/g, '变换器']];
const GEN_START = 30;        // s，柴发启动并机时间（假设）
const GEN_NEED = N_GEN - 1;
const CH_CAP = WUHU ? 2600 : 3300;   // kW，单台冷却塔（下一代是干冷器）的散热量。假设：N-1 台正好带得动一个分区的峰值
const CH_START = 300;        // s，冷机启动时间（假设；只有下一代的补冷冷机用）
const HM_CAP = 5000 * SN_PER_POD / 4;         // kW，水力模块一组泵 + 板换能带的热量（假设：2 组带得动一个 POD）
const HM_START = 30;         // s，备用泵组启动时间（假设）
const CT_START = 30;         // s，冷却塔风机启动时间（假设）
const T_FWS_SET = 25;        // °C，一次侧供水温度设定
const LOOP_C = 270000 * SN_PER_POD / 4;       // kJ/K，下一代单 POD 一次侧水系统热容（含蓄冷罐）：冷站全停时满载约 10 分钟升 20°C（假设）
const LOOP_C1 = 90000 * SN_PER_POD / 4;       // kJ/K，当前一代：图纸上没有蓄冷罐，只有管路里的水，冷源全停时满载约 3 分钟升 20°C（假设）
const COOL_UPS = 600;        // s，当前一代冷源 UPS 的电池能撑多久（图纸：冷却塔、水泵、TMU 接在冷源 UPS 输出上；时间是假设）
const PUMP_DETECT = 3;       // s，CDU 泵故障检测时间
const T_THROTTLE = 85;       // °C，NPU 过温降频阈值
const T_SHUTDOWN = 105;      // °C，过温保护下电阈值
const TOPO = topology(ATLAS950);
const CROSS_SHARE = 0.2;      // 满带宽时跨柜通信占一个训练 step 的比例（假设）；出柜带宽剩 f 时速度 = 1 / (1 − c + c / f)
const SC_START = 3.5;        // s，场景开始后延迟注入故障（留出镜头到位的时间）
export const HIST_DT = 0.1;
export const HIST_MAX = 4000; // 曲线最多保留的点数；采样间隔随"距上一个事件多久"放大
// 功率封顶控制器：检测到过载后延迟下发限频，再按斜率把频率压下来；余量恢复后保持一段时间再慢慢放开
const CAP_DETECT = 4.0;      // s，过载检测 + 限频下发
const CAP_DOWN = 0.35;       // 每秒压低的频率比例
const CAP_HOLD = 30;         // s，余量恢复后的观察时间（假设）
const CAP_UP = 0.02;         // 每秒放开的频率比例（假设）
const DT_MIN = 0.05, DT_MAX = 20, DT_RATIO = 100, STEP_POLICY = { min: DT_MIN, max: DT_MAX, ratio: DT_RATIO };   // 变步长：距上一个事件的时间 ÷ DT_RATIO，夹在两者之间
// UPS 过载能力：125% 以内 10 分钟，150% 以内 1 分钟，超时保护跳闸
const ovlLimit = (k) => (k <= 1.25 ? tDemo(600) : tDemo(60));

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rnd = (a) => (Math.random() * 2 - 1) * a;
const pct = (v) => `${Math.round(v * 100)}%`;
const pad2 = (n) => String(n).padStart(2, '0');
const num = (n) => n.toLocaleString('en-US');

const FAULT_DESC = {
  utility: '市电中断',
  bess: '变流器故障退出',
  gen: '柴发并机组故障，无法启动',
  mv: '中压母线故障',
  tx: '变压器故障跳闸',
  ups: 'UPS 并机系统故障，输出电压波动',
  chiller: '压缩机故障停机',
  tower: '风机故障停机',
  cdu: '整机故障（双泵失效，二次侧断流）',
  pump: '泵故障停转',
  ic: '互联柜故障（光互联中断）',
  rack: '硬件故障（计算节点宕机 / NPU 掉卡）',
};

// 设施类故障由哪个监控系统发现、看到什么现象
const MONITOR = {
  bess: ['储能 EMS', '变流器停机'],
  utility: ['电力监控', '110kV 进线失压'], gen: ['动环监控', '机组启动失败'], mv: ['电力监控', '中压母线失压'], tx: ['动环监控', '保护跳闸，低压侧失压'],
  ups: ['动环监控', '输出电压越限'], chiller: ['冷站群控', '机组停机'], tower: ['冷站群控', '风机停转'], cdu: ['CDU 控制器', '二次侧流量为零'], pump: ['CDU 控制器', '泵停转，流量下降'],
  ic: ['网管', '端口全部 down'], sto: ['存储管理', '心跳丢失'], mgmt: ['管理面心跳', '主用管理柜失联'],
};

const MODE_TEXT = {
  online: '在线（双变换）', battery: '锂电放电', bypass: '静态旁路（无锂电后备）', unstable: '输出不稳定', fault: '故障隔离', dead: '输出中断',
  standby: '备用', starting: '启动中', running: '运行', cooldown: '冷却停机中', nopower: '失电停机',
};

export const STATUS_TEXT = { ok: '正常', warn: '降级', fault: '故障', standby: '备用', active: '动作中', off: '停机' };

// 业务模板：[名称, 类型, 优先级, 负载（训练=利用率 / 推理=需求占比）, 基线吞吐, 单位]。P2 为可容忍降级的批处理。
const JOB_TPL = [
  ['LLM 预训练', 'train', 0, 0.95, 12800, 'samples/s'],
  ['多模态预训练', 'train', 1, 0.9, 7400, 'samples/s'],
  ['在线推理服务', 'infer', 0, 0.7, 4200, 'QPS'],
  ['模型微调', 'train', 2, 0.85, 9600, 'samples/s'],
  ['推荐模型训练', 'train', 1, 0.9, 21000, 'samples/s'],
  ['智能体推理服务', 'infer', 0, 0.65, 2600, 'QPS'],
  ['具身智能训练', 'train', 1, 0.92, 5200, 'samples/s'],
  ['科学计算', 'train', 2, 0.8, 3100, 'tasks/h'],
  ['自动驾驶仿真训练', 'train', 1, 0.9, 6400, 'samples/s'],
  ['模型评测', 'train', 2, 0.75, 880, 'tasks/h'],
  ['代码大模型训练', 'train', 0, 0.93, 10400, 'samples/s'],
  ['语音大模型推理', 'infer', 0, 0.6, 3800, 'QPS'],
];
// 热备超节点。pod 布局：偶数 POD 的 4 号超节点（8 个，12.5%）；wuhu 布局：每个象限最后两个（8 个，15%）
export const STANDBY = new Set(WUHU ? PODS.flatMap((p) => [`${p}-12`, `${p}-13`]) : PODS.filter((p) => +p % 2 === 0).map((p) => `${p}-4`));
function makeJobs() {
  const jobs = [], seen = {};
  for (const p of PODS) for (let k = 1; k <= SN_PER_POD; k++) {
    const sn = `${p}-${k}`;
    if (STANDBY.has(sn)) continue;
    const [base, kind, prio, load, rate, unit] = JOB_TPL[jobs.length % JOB_TPL.length];
    const seq = (seen[base] = (seen[base] || 0) + 1);
    jobs.push({ id: `job${jobs.length + 1}`, name: `${base} ${String.fromCharCode(64 + seq)}`, kind, prio, sn, base: rate, unit, ...(kind === 'train' ? { util: load } : { demand: load }) });
  }
  return jobs;
}
// 组合注入：同时注入多个故障（只是注入清单，不含任何预设过程）
// 每条故障 = [注入位置, 故障模式, 相对第一条延迟多少秒]；后两项可省
export const PRESETS = [
  { id: 'grid_ups', title: '市电中断，电池放电中超节点 1-1 两路 UPS 故障', pod: '1', faults: [['utility'], ['ups_1_1_A', 'UPSINV-hard', 15], ['ups_1_1_B', 'UPSINV-hard', 15]] },
  { id: 'ups_maint', title: '超节点 1-1 UPS-B 两台模块检修中，UPS-A 故障', pod: '1', maint: [['ups_1_1_B', 2]], faults: [['ups_1_1_A']] },
  { id: 'pod', title: '超节点 5-1 A/B 两路 UPS 同时故障', pod: '5', faults: [['ups_5_1_A'], ['ups_5_1_B']] },
  { id: 'utility_gen', title: '市电中断 + 柴发 G2 无法启动', pod: null, faults: [['utility'], ['gen2']] },
  { id: 'ups_chiller', title: '超节点 1-1 UPS-A 故障 + 水力模块泵组 HM-1 故障', pod: '1', faults: [['ups_1_1_A'], ['ch_1_1']] },
];

/** 下一代设施的组合注入（只在下一代架构下有意义）。ambient = 室外气温。 */
export const PRESETS_GEN2 = [
  { id: 'g2_utility', gen: 'gen2', title: '市电中断：CBU / BBU → 园区储能 → 柴发接力', pod: null, faults: [['utility']] },
  { id: 'g2_no_bess', gen: 'gen2', title: '市电中断 + 园区储能故障：只靠 BBU 撑到柴发', pod: null, faults: [['bess'], ['utility', undefined, 5]] },
  { id: 'g2_no_bess_gen', gen: 'gen2', title: '市电中断 + 储能故障 + 两组柴发起不来：BBU 几分钟放空', pod: null, faults: [['bess'], ['gen1'], ['gen2'], ['utility', undefined, 5]] },
  { id: 'g2_heat', gen: 'gen2', title: '高温天 36°C：空冷岛带不动全部负载，补冷冷机投入', pod: '1', ambient: 36, faults: [] },
  { id: 'g2_heat_trim', gen: 'gen2', title: `高温天 36°C + ${zoneName('1')} 三台补冷冷机故障`, pod: '1', ambient: 36, faults: [['ch_1_1'], ['ch_1_2'], ['ch_1_3']] },
  { id: 'g2_heat_max', gen: 'gen2', title: '极端高温 40°C：补冷冷机全开也不够', pod: '1', ambient: 40, faults: [] },
  { id: 'g2_sst_dc', gen: 'gen2', title: '超节点 1-1 固态变压器 A 故障 + 直流电源 B 故障', pod: '1', faults: [['tx_1_1_A'], ['ups_1_1_B', undefined, 20]] },
  { id: 'g2_tmu', gen: 'gen2', title: '超节点 1-1 TMU 故障（冗余多数能接住）', pod: '1', faults: [['cdu_1_1']] },
];

export class Sim {
  constructor(seed = Date.now() & 0xffffff, opts = {}) {
    /** 设施架构：gen1 = 当前一代，gen2 = 下一代。默认当前一代。 */
    this.gen = opts.gen || 'gen1'; this.ambient = opts.ambient ?? AMBIENT_SET;
    // 可复现的随机数（恢复阶梯每一级是否成功由它抽样）
    this.rng = makeRng(seed);
    this.rand = this.rng.next;
    // 机制开关：复位时保留（用户关掉某个机制后可以反复注入对比）
    this.mech = Object.fromEntries(MECHANISMS.map((m) => [m.id, m.on]));
    this.podIds = PODS;
    this.reset();
  }

  reset() {
    this.t = 0;
    this.t0 = 0;
    this.silent = true;
    this.events = [];
    this.sched = makeScheduler();   // 定时事件：到点执行，按时间先后
    this.edges = {};
    this.coolBulk = false; this.plantDown = false; this.coolSoc = 1;
    this.mstat = {};   // 机制触发 / 成功次数
    this.comps = this.comps || {}; // 复位时保持对象引用不变（3D 场景持有这些引用）
    this.resetCount = (this.resetCount || 0) + 1;
    const C = (id, name, type, layer, extra = {}) => {
      const o = (this.comps[id] ||= {});
      for (const k in o) o[k] = undefined;   // 不用 delete：删除属性会让对象退化成字典模式，之后每一步仿真都变慢
      return Object.assign(o, { id, name, type, layer, pod: null, fault: false, status: 'ok', injectable: true, ...extra });
    };

    const G2 = this.gen === 'gen2';
    // ---- 园区级供电 ----
    C('utility', '110kV 变电站（市电）', 'utility', 'power', { short: '变电站' });
    this.gens = Array.from({ length: N_GEN }, (_, n) => n + 1).map((i) => C(`gen${i}`, `柴发并机组 G${i}`, 'gen', 'power', { mode: 'standby', timer: 0, short: `柴发 G${i}` }));
    C('mv', '中压配电 / ATS', 'mv', 'power', { source: 'utility', live: true, short: '中压配电/ATS' });
    if (G2) C('bess', '园区构网型储能', 'bess', 'power', { soc: 1, short: '储能' }); else delete this.comps.bess;
    this.lostT = null;

    // ---- POD ----
    // POD / 超节点对象同样保持引用不变（3D 场景的管路流动状态闭包引用它们）
    this.pods = this.pods || {}; this.sns = this.sns || {}; this.snList = []; this.racks = []; this.upss = [];
    for (const p of PODS) {
      const pod = Object.assign((this.pods[p] ||= {}), {
        id: p, name: zoneName(p), feeds: 2, capFreq: 1, power: 0, health: 'ok',
        tfws: T_FWS_SET, heat: 0, capacity: (N_CT - 1) * CH_CAP, nCH: G2 ? 0 : N_HM - 1, nCT: N_CT - 1, coolRed: 'N+1',
        upss: [], txList: [], chillers: [], towers: [], sns: [], racks: [], ics: [], stos: [], mgmts: [],
        stoState: 'ok', ctl: 'ok', mgmtAct: 0, mgmtT: 0, ovl: 0, capT: 0, relT: 0, capOK: false,
      });
      for (let i = 1; i <= 4; i++) pod.stos.push(C(`sto_${p}_${i}`, `${zoneName(p)} 存储柜 ${i}`, 'sto', 'storage', { pod: p, short: `存储 ${i}` }));
      for (let i = 1; i <= 2; i++) pod.mgmts.push(C(`mgmt_${p}_${i}`, `${zoneName(p)} 管理柜 ${i}`, 'mgmt', 'mgmt', { pod: p, short: `管理 ${i}` }));
      // 部件类型沿用 chiller：下一代是补冷冷机（4 台），当前一代是水力模块里的泵组（3 组，没有冷机）
      for (let i = N_HM + 1; i <= N_CH; i++) if (!G2) delete this.comps[`ch_${p}_${i}`];
      for (let i = 1; i <= Math.max(N_CH, N_CT); i++) {
        if (i <= (G2 ? N_CH : N_HM)) pod.chillers.push(C(`ch_${p}_${i}`, G2 ? `${zoneName(p)} 补冷冷机 CH-${i}` : `${zoneName(p)} 水力模块泵组 HM-${i}`, 'chiller', 'cooling',
          { pod: p, mode: !G2 && i < N_HM ? 'running' : 'standby', want: !G2 && i < N_HM, timer: 0, short: G2 ? `CH-${i}` : `HM-${i}` }));
        if (i <= N_CT) pod.towers.push(C(`ct_${p}_${i}`, G2 ? `${zoneName(p)} 干冷器 DRY-${i}` : `${zoneName(p)} 冷却塔 CT-${i}`, 'tower', 'cooling',
          { pod: p, mode: i < N_CT ? 'running' : 'standby', want: i < N_CT, timer: 0, short: G2 ? `DRY-${i}` : `CT-${i}` }));
      }
      for (let k = 1; k <= SN_PER_POD; k++) {
        const id = `${p}-${k}`;
        const sn = Object.assign((this.sns[id] ||= {}), { id, pod: p, k, name: `超节点 ${id}`, racks: [], ics: [], freq: 1, temp: 45, power: 0, healthy: RACKS_PER_SN, job: null, net: 1, reconv: 0, icUp: ICS_PER_SN, out: null,
          upss: [], txs: {}, feeds: 2, capFreq: 1, load: 0, ovl: 0, capT: 0, relT: 0, capOK: false });
        // 供电单元 = 一个超节点：A / B 各一台变压器、一组 UPS（5 台并联）、屋面电池间里的电池柜
        for (const side of SIDES) {
          sn.txs[side] = C(`tx_${p}_${k}_${side}`, G2 ? `超节点 ${id} 固态变压器 SST-${side}` : `超节点 ${id} 变压器 TX-${side}`, 'tx', 'power', { pod: p, sn: id, side, live: true, short: G2 ? `SST-${side}` : `TX-${side}` });
          const u = C(`ups_${p}_${k}_${side}`, G2 ? `超节点 ${id} 直流电源 ${side}（800V 母线 + 侧柜 CBU / BBU）` : `超节点 ${id} UPS-${side}`, 'ups', 'power',
            { pod: p, sn: id, side, mode: 'online', soc: 1, volt: G2 ? 800 : 400, load: 0, timer: 0, feedOK: true, short: G2 ? `DC-${side}` : `UPS-${side}` });
          sn.upss.push(u); pod.upss.push(u); pod.txList.push(sn.txs[side]); this.upss.push(u);
          C(`bat_${p}_${k}_${side}`, G2 ? `超节点 ${id} 侧柜 BBU ${side}` : `超节点 ${id} 电池柜 ${side}`, 'bat', 'power', { pod: p, sn: id, injectable: false, ups: u.id, short: G2 ? `BBU ${side}` : `电池 ${side}` });
        }
        sn.cdu = C(`cdu_${p}_${k}`, `${G2 ? 'TMU' : 'CDU'} ${id}`, 'cdu', 'cooling', { pod: p, sn: id, flow: 1, short: `${G2 ? 'TMU' : 'CDU'} ${id}` });
        sn.pumps = [1, 2].map((n) => C(`cdu_${p}_${k}_p${n}`, `${G2 ? 'TMU' : 'CDU'} ${id} 泵${n}`, 'pump', 'cooling',
          { pod: p, sn: id, speed: 0.5, boost: 0, boosted: false, short: `泵${n}` }));
        for (let i = 1; i <= ICS_PER_SN; i++) {
          const ic = C(`ic_${p}_${k}_${i}`, `互联柜 ${id} IC-${i}`, 'ic', 'compute', { pod: p, sn: id, powered: true, power: IC_POWER, short: `IC-${i}` });
          sn.ics.push(ic); pod.ics.push(ic);
        }
        for (let i = 0; i < RACKS_PER_SN; i++) {
          const r = C(`rack_${p}_${k}_${i + 1}`, `计算柜 ${id}-${pad2(i + 1)}`, 'rack', 'compute',
            { pod: p, sn: id, idx: i, freq: 1, limit: 1, temp: 45, power: RACK_IDLE, util: 0, off: false, powered: true, bias: rnd(1.6), short: `${id}-${pad2(i + 1)}` });
          sn.racks.push(r); pod.racks.push(r); this.racks.push(r);
        }
        this.sns[id] = sn; this.snList.push(sn); pod.sns.push(sn);
      }
    }

    // ---- 业务 ----
    this.initWorkload();
    this.jobs = makeJobs().map((j, i) => this.newJob(j, i));

    this.kpi = { itPower: 0, pue: 1.18, sla: 1, alarms: 0, powerRed: '2N', powerSt: 'ok', coolRed: 'N+1', coolSt: 'ok', podOk: PODS.length, spare: STANDBY.size, spareAll: STANDBY.size };
    this.ep = this.newEpisode();
    this.hist = { t: [], data: {} };
    this.histT = -Infinity; this.histForce = false; this.lastEvt = -Infinity;
    this.itPower = 0;

    // 预热到稳态，并填充一段历史曲线
    for (let i = 0; i < 400; i++) this.step(3);   // 20 分钟，各项温度和负载到稳态
    this.silent = false;
    this.events = [];
    this.incidents = [];
    this.mstat = {};
    this.ep = this.newEpisode();
    this.t0 = this.t;
  }

  /** 切换设施架构并复位。 */
  setGen(gen) { this.gen = gen === 'gen2' ? 'gen2' : 'gen1'; if (this.gen === 'gen1') this.ambient = AMBIENT_SET; this.reset(); }
  /** 室外气温（只影响下一代的空冷岛）。 */
  setAmbient(c) { this.ambient = +c; }

  newEpisode() {
    return { state: 'none', start: 0, pod: null, layer: null, faults: [], sns: new Set(), jobs: new Set(), pods: new Set(), minSla: 1, degr: 0, lost: 0, hit: false, svcRec: null, redRec: null };
  }

  get clock() { return this.t - this.t0; }

  // extra: { mech: 机制库 id, mode: 故障模式库 id }
  log(phase, comp, msg, extra = null) {
    if (this.silent) return;
    this.lastEvt = this.t; this.histForce = true;   // 事件之后步长和采样间隔都从最小值重新开始
    if (this.gen === 'gen2') for (const [a, b] of G2_TERMS) msg = msg.replace(a, b);
    this.events.push({ id: this.events.length, t: this.clock, phase, comp, msg, ...extra });
  }

  edge(key, cond, rise, fall) {
    const prev = this.edges[key] ?? false;
    if (cond && !prev && rise) rise();
    if (!cond && prev && fall) fall();
    this.edges[key] = cond;
  }

  schedule(delay, fn) { this.sched.at(this.t + delay, fn); }

  beginEpisode(name, pod, layer = 'compute') {
    if (this.ep.state !== 'ongoing') { this.ep = this.newEpisode(); this.ep.state = 'ongoing'; this.ep.start = this.t; for (const j of this.jobs || []) j.ideal = j.hw = j.step; }
    this.ep.faults.push(name);
    if (pod) { this.ep.pods.add(pod); this.ep.pod ||= pod; }
    this.ep.layer ||= layer;
  }

  // 给故障模式挑一个注入位置。ctx 可指定 pod / sn / rack / n / u / c，没指定的随机取
  pickTarget(modeId, ctx = {}) {
    const m = MODE[modeId], R = (n) => Math.floor(this.rand() * n);
    const sn = (ctx.sn && this.sns[ctx.sn]) || (() => { const pod = this.pods[ctx.pod || '1']; return pod.sns.find((s) => s.job && this.jobs.find((j) => j.id === s.job).kind === 'train') || pod.sns[0]; })();
    const p = sn.pod;
    switch (m.at) {
      case 'core': case 'npu': case 'node': case 'opt': case 'l1': case 'sfu': case 'rack': case 'job': {
        const rack = (ctx.rack && this.comps[ctx.rack]) || sn.racks[R(sn.racks.length)], n = ctx.n ?? R(8), u = ctx.u ?? R(8), c = ctx.c ?? R(CORES_PER_NPU);
        return m.at === 'rack' ? rack.id : m.at === 'node' ? `${rack.id}/n${n}` : m.at === 'opt' ? `${rack.id}/o${ctx.o ?? R(2)}` : m.at === 'sfu' ? `${rack.id}/s${ctx.s ?? R(4)}` : m.at === 'l1' ? `${rack.id}/l${ctx.l ?? R(2)}`
          : m.at === 'core' ? `${rack.id}/n${n}/u${u}/c${c}` : `${rack.id}/n${n}/u${u}`;
      }
      case 'ic': return sn.ics[0].id;
      case 'l2': return `${sn.ics[0].id}/d${ctx.d ?? 0}`;
      case 'cdu': return sn.cdu.id;
      case 'pump': return sn.pumps[0].id;
      case 'ups': return `ups_${p}_${sn.k}_A`;
      case 'tx': return `tx_${p}_${sn.k}_A`;
      case 'chiller': return `ch_${p}_1`;
      case 'tower': return `ct_${p}_1`;
      case 'sto': return `sto_${p}_1`;
      case 'mgmt': return `mgmt_${p}_${this.pods[p].mgmtAct + 1}`;
      case 'utility': return 'utility';
      case 'gen': return 'gen2';
    }
    return null;
  }

  // 注入故障。target = 设施部件 id，或机柜内单元路径（rack_x_x_x/n2/u5/c7）；modeId 缺省取该部件类型的默认故障模式
  inject(target, modeId) {
    let path = String(target);
    const c = this.comps[path.split('/')[0]];
    if (!c) return null;
    const m = MODE[modeId || MODE_OF_TYPE[c.type]];
    if (c.type === 'rack' && m && UNIT_AT.includes(m.at)) {
      // 路径没有细到故障模式要求的层级时，在给定范围内随机补全
      const u = parseUnit(path);
      path = this.pickTarget(m.id, { sn: c.sn, rack: c.id, n: u.n ?? undefined, u: u.u ?? undefined, c: u.c ?? undefined, o: u.o ?? undefined, l: u.l ?? undefined, s: u.s ?? undefined });
      return this.injectUnit(m.id, path);
    }
    // 互联柜里的单台互联设备（官方：柜外 5808）。只降带宽，作业不失败就继续运行
    if (c.type === 'ic' && m && m.at === 'l2') {
      c.devs ||= [false, false, false, false];
      const d = path.includes('/d') ? +path.split('/d')[1] : Math.max(0, c.devs.findIndex((v) => !v));   // 没指定哪一台：取第一台还在线的
      if (c.fault || c.devs[d]) return null;
      c.devs[d] = true; const sn = this.sns[c.sn], name = `${c.name} 互联设备 ${d + 1}`, plane = (+c.id.split('_').pop() - 1) * 2 + (d >> 1) + 1;
      this.beginEpisode(name, c.pod, c.layer);
      this.log('fault', c.id, `${name}：${m.name}`, { mode: m.id });
      sn.reconv = 2; for (const i of sn.ics) if (!i.fault) i.tk = this.t;
      this.hit('N-IC', true);
      this.log('action', c.id, `超节点 ${sn.id} 网络闪断约 2 秒后恢复：平面 ${plane} 少了一台互联设备，带宽减半，流量重分担。平台不处理，作业没有失败，继续运行`, { mech: 'N-IC' });
      this.schedule(MECH['D-FAC'].real, () => { if (c.devs && c.devs[d]) { this.hit('D-FAC', true); this.log('action', c.id, `监控告警：网管告警（设备离线），定位到 ${name}`, { mech: 'D-FAC', join: 'fault' }); } });
      if (this.on('M-REPAIR')) this.schedule(MECH['M-REPAIR'].real, () => { if (c.devs && c.devs[d]) { this.hit('M-REPAIR', true); this.repair(`${c.id}/d${d}`, '已现场更换'); } });
      return c;
    }
    if (!c.injectable || c.fault) return null;
    c.fault = true; c.faultSeq = (c.faultSeq || 0) + 1; c.fmode = m ? m.id : null;
    this.beginEpisode(c.name, c.pod, c.layer);
    this.log('fault', c.id, `${c.name}：${m ? m.name : FAULT_DESC[c.type] || '故障'}`, m ? { mode: m.id } : null);
    // 监控发现：动环 / 冷站群控 / 网管等监控系统在几秒内告警并定位到故障设备
    const mon = MONITOR[c.type];
    // 定位之后故障设备退出运行（3D 里变灰）；UPS 由自己的保护断路器隔离，见 stepPower
    if (mon) { const seq = c.faultSeq; this.schedule(tDemo(MECH['D-FAC'].real), () => { if (c.fault && c.faultSeq === seq) { this.hit('D-FAC', true); c.isolated = c.mode !== 'bypass'; this.log('action', c.id, `监控告警：${mon[0]}告警（${c.fmode === 'UPSINV-hard' ? (c.mode === 'bypass' ? '逆变器故障，已转旁路' : '逆变器故障，无输出') : mon[1]}），定位到 ${c.short || c.name}`, { mech: 'D-FAC', join: 'fault' }); } }); }
    if (this.on('M-REPAIR')) { const seq = c.faultSeq; this.schedule(tDemo(MECH['M-REPAIR'].real), () => { if (c.fault && c.faultSeq === seq) { this.hit('M-REPAIR', true); this.repair(c.id, '已现场更换'); } }); }
    return c;
  }

  repair(target, how = '故障已修复') {
    const path = String(target), c = this.comps[path.split('/')[0]];
    if (!c) return;
    if (c.type === 'rack') { for (const uf of c.uf.filter((x) => !x.cleared && x.path.startsWith(path))) this.repairUnit(uf, how); return; }
    if (c.type === 'ic' && c.devs && path.includes('/d')) { const d = +path.split('/d')[1]; if (c.devs[d]) { c.devs[d] = false; this.log('recover', c.id, `${c.name} 互联设备 ${d + 1} ${how}`, how.includes('更换') ? { mech: 'M-REPAIR' } : null); } return; }
    if (c.type === 'ic' && c.devs && !c.fault) { c.devs.forEach((v, d) => v && this.repair(`${c.id}/d${d}`, how)); return; }
    if (!c.fault) return;
    c.fault = false; c.isolated = false; c.fmode = null;
    // 市电不是换出来的：按"恢复供电"讲
    if (c.type === 'utility') { this.log('recover', c.id, `${c.name}恢复供电`, how.includes('更换') ? { mech: 'M-REPAIR', title: '市电恢复' } : null); return; }
    this.log('recover', c.id, `${c.name} ${how}`, how.includes('更换') ? { mech: 'M-REPAIR' } : null);
  }

  // 该位置上尚未清除的故障（设施部件或机柜内单元）
  hasFault(target) {
    const path = String(target), c = this.comps[path.split('/')[0]];
    if (!c) return false;
    if (c.type === 'ic' && c.devs) return path.includes('/d') ? !!c.devs[+path.split('/d')[1]] : c.fault || c.devs.some(Boolean);
    return c.type === 'rack' ? c.uf.some((x) => !x.cleared && x.path.startsWith(path)) : !!c.fault;
  }

  // 按清单注入。带延迟的那几条排到之后的时刻（例如市电中断 15 秒后 UPS 故障）
  injectPreset(p) {
    // 检修状态：某一侧 UPS 有几台模块退出（降冗余运行），之后再出故障
    for (const [id, n] of p.maint || []) { const u = this.comps[id]; u.modsOut = n; this.log('info', id, `${u.name} 有 ${n} 台模块退出检修，这一侧的容量从 ${num(UPS_CAP)} kW 降到 ${num(capOf(u))} kW`); }
    for (const [t, m, delay] of p.faults) { if (delay > 0) this.schedule(delay, () => this.inject(t, m)); else this.inject(t, m); }
  }

  runPreset(p) {
    if (p.gen && p.gen !== this.gen) this.gen = p.gen;
    this.ambient = AMBIENT_SET;
    this.reset();
    if (p.ambient != null) this.schedule(SC_START, () => { this.ambient = p.ambient; this.log('fault', 'ct_1_1', `室外气温升到 ${p.ambient}°C（空冷岛的设计点是 32°C）`); });
    this.log('info', p.faults[0]?.[0] || 'utility', `组合注入：${p.title}`);
    this.schedule(SC_START, () => this.injectPreset(p));
  }

  // 按故障模式库的 FIT 加权，随机挑一条计算 / 网络类故障注入到正在承载业务的超节点上
  injectRandom() {
    const pool = FAULT_MODES.filter((m) => m.fit && UNIT_AT.includes(m.at));
    let v = this.rand() * pool.reduce((s, m) => s + m.fit, 0), m = pool[0];
    for (const x of pool) { v -= x.fit; if (v < 0) { m = x; break; } }
    const busy = this.snList.filter((s) => s.job && !this.jobs.find((j) => j.id === s.job).inc);
    if (!busy.length) return null;
    const sn = busy[Math.floor(this.rand() * busy.length)];
    return this.inject(this.pickTarget(m.id, { sn: sn.id }), m.id);
  }

  // ------------------------------------------------------------------
  step(dt) {
    this.t += dt;
    const t = this.t;
    this.sched.run(t);
    this.stepPower(dt);
    this.stepCooling(dt);
    this.stepInfra(dt);
    this.stepRacks(dt);
    this.stepJobs(dt);
    this.stepKpi(dt);
  }

  // 往前走 span 秒（真实时间），内部按变步长分成若干步：离散事件刚发生时步长小，之后逐步放大，不越过定时事件。
  // stopOnEvent 时一出现新事件就停下。返回实际走了多久。
  advance(span, stopOnEvent = false) {
    const t0 = this.t, n0 = this.events.length, end = t0 + span;
    while (this.t < end - 1e-9) {
      // 这一步不越过：本次推进的终点、下一个定时事件、业务侧已知的时刻（下一次检查点、落盘完成、各级恢复动作结束、检出和更换）
      const due = this.sched.next() - this.t, h = Math.min(end - this.t, due > 0 ? due : Infinity, this.horizon());
      this.step(Math.max(1e-3, nextStep(this.t - this.lastEvt, Math.max(1e-3, h), STEP_POLICY)));
      if (stopOnEvent && this.events.length > n0) break;
    }
    return this.t - t0;
  }

  // ---------------- 供电 ----------------
  stepPower(dt) {
    const c = this.comps, t = this.t;
    const utilOK = !c.utility.fault;
    c.utility.status = utilOK ? 'ok' : 'fault';

    // 园区柴发（N+1）
    let gensRunning = 0;
    for (const g of this.gens) {
      if (g.fault) g.mode = 'fault';
      else if (!utilOK && this.on('P-GEN')) {
        if (g.mode === 'standby' || g.mode === 'fault' || g.mode === 'cooldown') { g.mode = 'starting'; g.timer = GEN_START; }
        else if (g.mode === 'starting') { g.timer -= dt; if (g.timer <= 0) g.mode = 'running'; }
      } else if (g.mode === 'running' || g.mode === 'starting') { g.mode = 'cooldown'; g.timer = 300; }
      else if (g.mode === 'cooldown') { g.timer -= dt; if (g.timer <= 0) g.mode = 'standby'; }
      else if (g.mode === 'fault') g.mode = 'standby';
      if (g.mode === 'running') gensRunning++;
      g.status = { standby: 'standby', starting: 'active', running: 'ok', cooldown: 'active', fault: 'fault' }[g.mode];
    }
    this.edge('gen_run', gensRunning >= GEN_NEED,
      () => { this.hit('P-GEN', true); this.log('action', 'gen1', `${gensRunning} 组柴发并机成功，电压建立（需 ${GEN_NEED} 组${this.gens.some((g) => g.fault) ? '，故障机组由备用机组补位' : ''}，N+1）`, { mech: 'P-GEN', flow: 'done' }); });
    this.edge('gen_cool', this.gens.some((g) => g.mode === 'cooldown'), null,
      () => this.log('recover', 'gen1', '柴发冷却停机，恢复备用'));
    this.edge('gen_short', !utilOK && this.gens.filter((g) => !g.fault).length < GEN_NEED,
      () => this.log('impact', 'gen1', `可用柴发不足 ${GEN_NEED} 组，无法承载园区负载`, { mech: 'P-GEN', flow: 'done', ok: false }));

    // 中压配电 / ATS
    const mv = c.mv, wasLive = mv.live, G2 = this.gen === 'gen2', bess = c.bess;
    // 下一代：市电失压约 1 秒后园区构网型储能带上负载，撑到柴发并上；储能自己故障或放空就接不上
    if (utilOK) this.lostT = null; else if (this.lostT == null) this.lostT = t;
    const bessOK = G2 && bess && !bess.fault && bess.soc > 0 && this.lostT != null && t - this.lostT >= BESS_DELAY;
    const src = mv.fault ? 'none' : utilOK ? 'utility' : gensRunning >= GEN_NEED ? 'gen' : bessOK ? 'bess' : 'none';
    if (bess) {
      bess.soc = src === 'bess' ? Math.max(0, bess.soc - dt / BESS_AUTONOMY) : Math.min(1, bess.soc + dt / (4 * BESS_AUTONOMY));
      bess.status = bess.fault ? 'fault' : src === 'bess' ? 'warn' : bess.soc < 0.995 ? 'active' : 'ok';
      this.edge('bess_empty', !bess.fault && bess.soc <= 0, () => this.log('impact', 'bess', '园区储能放空，中压母线失电'));
    }
    if (src !== mv.source) {
      if (src === 'gen') {
        // 输出已经关断并保持的 UPS 不会因为柴发并上而自动恢复
        const dark = this.snList.filter((x) => x.upss.every((u) => u.lock)).map((x) => x.id);
        mv.tk = this.t; this.log('action', 'mv', `ATS 切换至柴发供电，中压母线恢复带电${dark.length ? `。${dark.map((p) => `超节点 ${p}`).join('、')} 的两套 UPS 输出已经关断并保持，柴发并上后不会自动恢复，要等人工处理` : ''}`, { mech: 'P-GEN', join: 'P-GEN|gen1' });
      }
      else if (src === 'utility') this.log('recover', 'mv', '市电恢复，ATS 切回市电供电');
      else if (src === 'bess') { bess.tk = this.t; this.log('action', 'bess', `园区构网型储能带上负载：失压约 ${BESS_DELAY} 秒后储能建立电压，中压母线恢复带电，这 ${BESS_DELAY} 秒由各侧柜的 CBU 和 BBU 顶住。储能满载能撑 ${fmtReal(BESS_AUTONOMY)}，等柴发并机`); }
      else this.log('impact', 'mv', '中压母线失电，各供电单元的变压器输入中断');
      mv.source = src;
    }
    mv.live = src !== 'none';
    mv.status = mv.fault ? 'fault' : !mv.live ? 'off' : src === 'gen' || src === 'bess' ? 'warn' : 'ok';
    // 中压级事件会让所有 UPS 同时动作：合并成一条日志
    const bulk = !mv.live || !wasLive;
    this.edge('ups_bulk', !mv.live,
      () => {
        this.hit('P-2N', true); for (const u of this.upss) if (!u.fault) u.tk = this.t;
        if (G2) this.log('action', 'ups_1_1_A', `全部 ${this.upss.length} 路直流电源输入中断：侧柜里的 CBU（超级电容）毫秒级顶上，BBU 接力，800V 母线没有中断。BBU 满载可以放电 ${fmtReal(BBU_AUTONOMY)}（当前一代的集中电池是 ${fmtReal(BAT_AUTONOMY)}），用来等园区储能和柴发`, { mech: 'P-2N' });
        else this.log('action', 'ups_1_1_A', `全部 ${this.upss.length} 套 UPS 输入中断，转锂电放电。UPS 是双变换在线式，负载一直由逆变器供电：电源从市电换成锂电不需要切换动作，输出没有中断（0 毫秒）。锂电满载可以放电 ${fmtReal(BAT_AUTONOMY)}，用来等柴发并机`, { mech: 'P-2N' });
        // 几秒后看一眼业务监控：有没有业务受影响（算出来的，不是预设的）
        this.schedule(5, () => { if (!c.mv.live && this.jobs.every((j) => j.status === 'ok')) this.log('info', 'ups_1_1_A', `锂电放电 5 秒，业务监控没有告警：${this.jobs.length} 个业务全部正常，训练任务每个 step 的耗时没有变化`, { join: 'P-2N|ups_1_1_A' }); });
      },
      () => this.log('recover', 'ups_1_1_A', 'UPS 输入恢复，转回双变换在线模式，锂电回充'));
    this.edge('gen_start', this.gens.some((g) => g.mode === 'starting'),
      () => { for (const g of this.gens) if (!g.fault) g.tk = this.t; this.log('action', 'gen1', `柴发收到市电失压信号，自动启动。${N_GEN} 组机组起机、并机、带载约 ${GEN_START} 秒，这段时间全园区靠锂电供电`, { mech: 'P-GEN', flow: 'run' }); });
    this.edge('gen_off', !utilOK && !this.on('P-GEN'), () => this.log('impact', 'gen1', '柴发自启动已关闭：市电中断后只能靠锂电支撑'));

    // 供电单元 = 一个超节点。下面的 pod 指这个供电单元（沿用原来的变量名）
    for (const pod of this.snList) {
      const p = pod.id;
      for (const side of SIDES) {
        const tx = pod.txs[side];
        tx.live = mv.live && !tx.fault;
        tx.status = tx.fault ? 'fault' : tx.live ? 'ok' : 'off';
      }
      for (const u of pod.upss) {
        const inputOK = pod.txs[u.side].live;
        // 过载跳闸的 UPS：另一路恢复供电后自动重新合闸
        if (u.tripped && pod.upss.some((x) => x !== u && x.feedOK)) u.tripped = false;
        if (u.fault && u.fmode === 'UPSINV-hard' && !G2) {   // 下一代没有静态旁路：按一般故障隔离
          // 逆变器故障：输入有电就切到静态旁路（负载不断电，但没有锂电后备）；输入没有电，旁路也没有电，输出中断并保持关断
          if (u.mode !== 'bypass' && u.mode !== 'dead') {
            if (inputOK) {
              u.mode = 'bypass'; u.tk = this.t; this.hit('P-BYP', true);
              this.log('action', u.id, `转静态旁路：UPS-${u.side} 逆变器关闭，10 毫秒内切到静态旁路，由${mv.source === 'gen' ? '柴发' : '市电'}直接供电，${u.side} 路不断电。旁路期间没有锂电后备，输入一断这一路就掉电`, { mech: 'P-BYP', join: 'fault' });
            } else {
              const why = !utilOK ? (this.gens.some((g) => g.mode === 'starting') ? '市电已经中断，柴发还没有并上' : '市电已经中断，柴发没有带上负载') : pod.txs[u.side].fault ? `变压器 TX-${u.side} 已经失电` : '中压母线已经失电';
              u.mode = 'dead'; u.lock = true; this.hit('P-BYP', false);
              this.log('impact', u.id, `UPS-${u.side} 逆变器关闭，转静态旁路失败（${why}，旁路没有电），${u.side} 路输出中断`, { mech: 'P-BYP', ok: false, join: 'fault' });
            }
          } else if (u.mode === 'bypass' && !inputOK) {
            u.mode = 'dead'; u.lock = true;
            this.log('impact', u.id, `UPS-${u.side} 正由旁路供电，输入中断后没有锂电后备，${u.side} 路输出中断`);
          }
        } else if (u.fault || u.tripped) {
          if (u.mode !== 'unstable' && u.mode !== 'fault') { u.mode = 'unstable'; u.timer = UPS_UNSTABLE; }
          else if (u.mode === 'unstable') {
            u.timer -= dt;
            if (u.timer <= 0) { u.mode = 'fault'; u.isolated = true; this.log('action', u.id, `保护动作：UPS-${u.side} 输出断路器跳闸，已从母线上隔离`, u.fault ? { story: '故障隔离', cls: 'protect', join: 'fault' } : null); }
          }
        } else {
          if (u.mode === 'unstable' || u.mode === 'fault' || u.mode === 'bypass' || u.lock) {
            u.mode = inputOK ? 'online' : 'battery'; u.isolated = false; u.lock = false;
            this.log('recover', u.id, `${u.name} 重新并网，${u.side} 路母线恢复供电`);
          }
          if (inputOK) {
            if (u.mode === 'battery' || u.mode === 'dead') {
              u.mode = 'online';
              if (!bulk) this.log('recover', u.id, `${u.name} 输入恢复，转回双变换在线模式，锂电回充`);
            }
            u.soc = Math.min(1, u.soc + dt / BAT_RECHARGE);
          } else {
            if (u.mode === 'online') { u.mode = 'battery'; if (!bulk) { u.tk = this.t; this.hit('P-2N', true); this.log('action', u.id, `${u.name} 输入中断，无缝转锂电放电`, { mech: 'P-2N' }); } }
            if (u.mode === 'battery') {
              u.soc -= (dt / (G2 ? BBU_AUTONOMY : BAT_AUTONOMY)) * Math.max(0.2, u.load / UPS_CAP);
              if (u.soc <= 0) { u.soc = 0; u.mode = 'dead'; this.log('impact', u.id, `${u.name} 锂电耗尽，输出中断`); }
            }
          }
        }
        if (G2) u.volt = u.mode === 'online' ? 800 + rnd(2) : u.mode === 'battery' ? 790 + rnd(3) : u.mode === 'unstable' ? clamp(700 + 90 * Math.sin(t * 11) + rnd(16), 500, 860) : 0;
        else u.volt = u.mode === 'online' ? 400 + rnd(1.2)
          : u.mode === 'bypass' ? 400 + rnd(4)
          : u.mode === 'battery' ? 397 + rnd(1.5)
            : u.mode === 'unstable' ? clamp(352 + 46 * Math.sin(t * 11) + 22 * Math.sin(t * 23.7) + rnd(8), 250, 430)
              : 0;
        u.feedOK = u.mode === 'online' || u.mode === 'battery' || u.mode === 'bypass';
        u.status = u.fault ? 'fault' : { online: 'ok', battery: 'warn', unstable: 'fault', fault: 'fault', dead: 'off' }[u.mode];
        const bat = c[`bat_${pod.pod}_${pod.k}_${u.side}`];
        bat.status = u.mode === 'battery' ? 'warn' : u.mode === 'dead' ? 'off' : u.soc < 0.995 ? 'active' : 'ok';
      }

      // 供电与功率封顶：单路 UPS 容量不足以承载负载时，BMC 按比例限制 NPU 频率（按图纸的容量，单路带得动，正常不会触发）
      const feeds = pod.upss.filter((u) => u.feedOK);
      pod.feeds = feeds.length;
      for (const u of pod.upss) u.takeover = feeds.length === 1 && u.feedOK;   // 独自带起全部负载的那一路（3D 里高亮）
      let idle = 0, dyn = 0;
      for (const r of pod.racks) {
        r.powered = feeds.length > 0;
        if (r.powered && !r.fault && !r.off) { idle += RACK_IDLE; dyn += RACK_DYN * r.util; }
      }
      for (const ic of pod.ics) { ic.powered = feeds.length > 0; if (ic.powered && !ic.fault) idle += IC_POWER; }
      const capacity = feeds.reduce((a, u) => a + capOf(u), 0) * 0.95;
      const need = feeds.length === 0 ? 0 : dyn <= 0 ? 1 : clamp((capacity - idle) / dyn, 0.3, 1);
      const lostU = pod.upss.filter((u) => !u.feedOK);
      const lost = lostU.map((u) => u.side).join('/');
      // 一路失电：机柜电源框无缝切到另一路，剩下的 UPS 负载翻倍（可能超过额定容量）
      const loadK = feeds.length ? pod.load / feeds.reduce((a, u) => a + capOf(u), 0) : 0;   // 在供电的每套 UPS 的负载率
      this.edge(`feed1_${p}`, feeds.length === 1,
        () => {
          feeds[0].tk = this.t; this.hit('P-2N', true); this.hit('P-PSU', true);
          this.log('action', feeds[0].id, `电源框切换：机柜电源框里 A、B 两路电源模块平时各带一半负载。${lost} 路失电后，${feeds[0].side} 路的电源模块立即带满，IT 不断电。UPS-${feeds[0].side} 独自带超节点 ${p} 的全部负载，负载率 ${pct(loadK / 2)} → ${pct(loadK)}`
            + (loadK > 1 ? `，超过额定容量：靠短时过载能力最多撑 ${fmtReal(loadK <= 1.25 ? 600 : 60)}，超时会跳闸${this.on('I-PCAP') ? '' : '。功率封顶已关闭，没有机制把负载降下来'}` : ''), { mech: 'P-PSU' });
        },
        () => feeds.length === 2 && this.log('recover', pod.upss[0].id, `超节点 ${p} 恢复 A/B 双路供电，每套 UPS 负载率回到 ${pct(loadK)}，2N 冗余恢复`));
      this.edge(`feed0_${p}`, feeds.length === 0,
        () => { const fu = pod.upss.find((u) => u.fault); this.log('impact', fu ? fu.id : pod.racks[0].id, `超节点 ${p} A/B 两路都没有电，整个超节点掉电：${num(pod.racks.length * NPU_PER_RACK)} 张 NPU 全部下电。其他超节点各有自己的变压器和 UPS，不受影响`, fu ? { join: 'fault' } : null); },
        () => this.log('recover', pod.racks[0].id, `超节点 ${p} 恢复供电，机柜重新上电`));
      // UPS 过载：超过额定容量后只能短时运行，超时保护跳闸
      const over = feeds.length === 1 && loadK > 1.0;
      pod.ovl = over ? pod.ovl + dt : 0;
      this.edge(`ovl_${p}`, over,
        () => this.log('impact', feeds[0].id, `UPS 过载：UPS-${feeds[0].side} 负载率 ${pct(loadK)}，超过额定容量。靠短时过载能力最多撑 ${fmtReal(loadK <= 1.25 ? 600 : 60)}，超时跳闸，整个超节点掉电${this.on('I-PCAP') ? '' : '。功率封顶已关闭，没有机制把负载降下来'}`, { mech: 'P-OVL', flow: 'run', hide: true }),
        () => { if (feeds.length === 1) { this.hit('P-OVL', true); this.log('recover', feeds[0].id, `过载解除：UPS-${feeds[0].side} 负载率回落到 ${pct(loadK)}，没有跳闸`, { mech: 'P-OVL', flow: 'done', hide: true }); } });
      if (over && pod.ovl > ovlLimit(loadK)) {
        feeds[0].tripped = true; pod.ovl = 0;
        this.hit('P-OVL', false);
        if (pod.capFreq < 0.999) this.hit('I-PCAP', false);
        this.log('impact', feeds[0].id, `UPS-${feeds[0].side} 过载超时，保护跳闸`, { mech: 'P-OVL', flow: 'done', ok: false });
      }
      // 功率封顶：检测到过载 → 延迟下发限频 → 按斜率压低 NPU 频率；余量恢复后观察一段时间再逐步放开
      // 事件挂在本 POD 最重要的那个训练任务所在的超节点上（故障过程跟着这个任务讲）
      const hero = () => pod.racks[0].id;
      if (!this.on('I-PCAP')) { pod.capFreq = 1; pod.capT = 0; pod.relT = 0; }
      else if (feeds.length) {
        if (need < pod.capFreq - 0.004) {
          pod.relT = 0; pod.capT += dt;
          if (pod.capFreq < 0.999 || pod.capT >= CAP_DETECT) {
            if (pod.capFreq >= 0.999) this.log('action', (pod.capAt = hero()), `功率封顶启动：UPS-${feeds[0].side} 过载，功率封顶控制器向超节点 ${p} 的 ${num(pod.racks.length * NPU_PER_RACK)} 张 NPU 卡下发限频，把 UPS-${feeds[0].side} 的负载压回额定容量以内`, { mech: 'I-PCAP', flow: 'run' });
            pod.capFreq = Math.max(need, pod.capFreq - dt * CAP_DOWN);
          }
        } else {
          pod.capT = 0;
          if (need > pod.capFreq + 0.004) { pod.relT += dt; if (pod.relT >= CAP_HOLD) pod.capFreq = Math.min(need, pod.capFreq + dt * CAP_UP); } else pod.relT = 0;
        }
      }
      // 封顶到位：NPU 频率降到目标值，UPS 负载回到额定以内
      // 频率在目标值上稳住 2 秒才算到位，这样报出来的数和后面看到的一致
      pod.capStable = pod.capFreq < 0.98 && Math.abs(pod.capFreq - need) < 0.004 ? (pod.capStable || 0) + dt : 0;
      if (pod.capFreq >= 0.98 || !feeds.length) pod.capOK = false;
      else if (!pod.capOK && !over && pod.capStable >= 2) {
        pod.capOK = true; this.hit('I-PCAP', true);
        this.log('action', pod.capAt || pod.racks[0].id, `功率封顶到位：超节点 ${p} 的 NPU 频率稳定在 ${pct(pod.capFreq)}，UPS-${feeds[0].side} 负载率回到 ${pct(loadK)}，不再过载`, { mech: 'I-PCAP', flow: 'done' });
      }
      this.edge(`capoff_${p}`, pod.capFreq < 0.98 && feeds.length > 0, null,
        () => feeds.length > 0 && this.log('recover', pod.racks[0].id, `功率封顶解除：超节点 ${p} 负载降到单路 UPS 容量以内（${feeds.length === 1 ? `UPS-${feeds[0].side} 负载率 ${pct(loadK)}` : '双路供电已恢复'}），NPU 恢复满频，这个超节点上的业务恢复正常速度`, pod.migKey ? { join: pod.migKey } : null));
    }
    // POD 一级的汇总（一个 POD 4 个供电单元）：feeds 取最差的，live = 还有供电单元有电
    for (const p of PODS) { const pod = this.pods[p]; let mn = 2, mx = 0, cf = 1; for (const x of pod.sns) { mn = Math.min(mn, x.feeds); mx = Math.max(mx, x.feeds); cf = Math.min(cf, x.capFreq); } pod.feeds = mn; pod.feedsMax = mx; pod.capFreq = cf; }
  }

  // ---------------- 冷却 ----------------
  stepCooling(dt) {
    const c = this.comps, G1 = this.gen !== 'gen2';
    // 当前一代：冷却塔、水力模块水泵、TMU 接在冷源 UPS 的输出上，中压失电时靠电池继续转；下一代冷源直接跟着中压
    if (G1) this.coolSoc = c.mv.live ? Math.min(1, this.coolSoc + dt / BAT_RECHARGE) : Math.max(0, this.coolSoc - dt / COOL_UPS);
    const mvLive = c.mv.live || (G1 && this.coolSoc > 0);
    if (!mvLive) { this.coolBulk = true; this.plantDown = true; }
    if (G1) this.edge('cool_ups', !c.mv.live && mvLive, () => this.log('action', 'ch_1_1', `冷源由 UPS 供电：冷却塔、水力模块的水泵和 TMU 接在冷源 UPS 的输出上，中压失电后不停机，供水温度不变。冷源 UPS 的电池能撑 ${fmtReal(COOL_UPS)}（假设）`));
    this.edge('plant_nopower', !mvLive,
      () => this.log('impact', 'ch_1_1', G1 ? '冷源 UPS 的电池放空，各分区 的冷却塔和水泵停机。没有蓄冷罐，只靠管路里的水，供水温度很快上升' : '各分区 冷站（冷机/冷却塔）失电停机，蓄冷罐放冷维持供水'),
      () => this.log('action', 'ch_1_1', G1 ? '冷源恢复供电，水泵和冷却塔重新启动' : '冷站恢复供电，冷机重启中'));

    let allRunning = true, anyHot = false;
    for (const p of PODS) {
      const pod = this.pods[p];
      const heat = pod.power;
      const G2 = this.gen === 'gen2';
      // 下一代：干冷器的能力随气温下降（出水比室外高 8℃，供回水温差 10℃，设计供水 40℃）；不够的部分由补冷冷机补
      const needTrim = G2 ? clamp((this.ambient + 8 - 40) / 10, 0, 1) : 0;
      let required = Math.max(1, Math.ceil(heat / CH_CAP - 0.02));
      const plant = (units, startTime, label) => {
        for (const u of units) if (u.fault) u.want = false;
        if (units.filter((u) => u.want).length < required) {
          const sb = this.on('C-STANDBY') ? units.find((u) => !u.want && !u.fault) : null;
          if (sb) { sb.want = true; sb.announce = true; sb.tk = this.t; this.hit('C-STANDBY', true); this.log('action', sb.id, `${zoneName(p)} 备用${label} ${sb.short} 自动投入（N+1 冗余）`, { mech: 'C-STANDBY' }); }
          else if (!this.on('C-STANDBY')) this.edge(`nosb_${p}_${label}`, true, () => this.log('impact', units[0].id, `${zoneName(p)} 备用${label}自动投入已关闭：制冷量不足`));
        }
        let running = 0;
        for (const u of units) {
          if (u.fault) u.mode = 'fault';
          else if (!mvLive) u.mode = u.want ? 'nopower' : 'standby';
          else if (u.want) {
            if (u.mode === 'starting') {
              u.timer -= dt;
              if (u.timer <= 0) {
                u.mode = 'running';
                if (u.announce) { u.announce = false; this.log('recover', u.id, `${u.name} 启动完成，投入运行`); }
              }
            } else if (u.mode !== 'running') { u.mode = 'starting'; u.timer = startTime; }
          } else u.mode = 'standby';
          if (u.mode === 'running') running++;
          else if (u.want) allRunning = false;
          u.status = { running: 'ok', standby: 'standby', starting: 'active', fault: 'fault', nopower: 'off' }[u.mode];
        }
        return running;
      };
      let nCH, nCT;
      if (G2) {
        nCT = plant(pod.towers, CT_START, '冷却塔');
        required = needTrim > 0 ? Math.min(N_CH, Math.ceil((needTrim * heat) / TRIM_CAP - 0.02)) : 0;
        if (!required) for (const u of pod.chillers) u.want = false;
        else for (const u of pod.chillers.filter((x) => !x.fault).slice(0, required)) if (!u.want) { u.want = true; u.announce = true; }
        this.edge(`trim_${p}`, required > 0,
          () => p === PODS[0] && this.log('action', pod.chillers[0].id, `室外 ${this.ambient}°C，超过空冷岛的设计点：干冷器只能带 ${pct(1 - needTrim)} 的负载，各分区 的补冷冷机启动（约 ${fmtReal(CH_START)}），这段时间靠蓄冷罐`),
          () => p === PODS[0] && this.log('recover', pod.chillers[0].id, '气温回落，补冷冷机退出，干冷器带全部负载'));
        nCH = plant(pod.chillers, CH_START, '冷机');
        pod.capacity = nCT * CH_CAP * (1 - needTrim) + nCH * TRIM_CAP;
      } else {
        const needCT = required;
        required = Math.max(1, Math.ceil(heat / HM_CAP - 0.02));
        nCH = plant(pod.chillers, HM_START, '水力模块泵组');
        required = needCT;
        nCT = plant(pod.towers, CT_START, '冷却塔');
        pod.capacity = Math.min(nCH * HM_CAP, nCT * CH_CAP);
      }
      pod.heat = heat; pod.nCH = nCH; pod.nCT = nCT;
      if (pod.capacity >= heat) pod.tfws += (T_FWS_SET - pod.tfws) * Math.min(1, dt / 60);
      else pod.tfws = Math.min(60, pod.tfws + ((heat - pod.capacity) / (G2 ? LOOP_C : LOOP_C1)) * dt);
      const hot = pod.tfws > 25.8;
      if (hot) anyHot = true;
      this.edge(`tfws_${p}`, hot,
        () => !this.coolBulk && this.log('impact', pod.chillers[0].id, `${zoneName(p)} 制冷量不足，一次侧供水温度开始上升`),
        () => !this.coolBulk && this.log('recover', pod.chillers[0].id, `${zoneName(p)} 一次侧供水温度回落至 ${pod.tfws.toFixed(1)}°C，恢复正常`));
      const spare = G2 ? pod.towers.filter((u) => !u.fault && !u.want).length : Math.min(pod.chillers.filter((u) => !u.fault && !u.want).length, pod.towers.filter((u) => !u.fault && !u.want).length);
      pod.coolRed = pod.capacity < heat ? '不足' : spare > 0 ? 'N+1' : 'N';

      for (const sn of pod.sns) {
        const cdu = sn.cdu, [p1, p2] = sn.pumps;
        // 下一代的 TMU：控制器和供电有冗余，故障时多数情况由备用路接管，流量只短暂下降（接住的比例是厂商口径，没有验证）
        if (G2 && cdu.fault && cdu.tmuSeq !== cdu.faultSeq) {
          cdu.tmuSeq = cdu.faultSeq; cdu.absorbed = this.rand() < TMU_ABSORB; cdu.dipT = cdu.absorbed ? 3 : 0;
          this.log(cdu.absorbed ? 'action' : 'impact', cdu.id, cdu.absorbed ? `${cdu.name} 主控制器故障，备用控制器和另一路供电约 3 秒内接管，二次侧流量短暂下降后恢复` : `${cdu.name} 故障，冗余没有接住（换热器或公共管路的故障），二次侧断流`, { join: 'fault' });
        }
        if (!cdu.fault) cdu.absorbed = false;
        if (cdu.dipT > 0) cdu.dipT -= dt;
        const cduDead = cdu.fault && !(G2 && cdu.absorbed);
        for (const [a, b] of [[p1, p2], [p2, p1]]) {
          let target = 0.5;
          if (a.fault || cduDead) { target = 0; a.boost = 0; a.boosted = false; }
          else if (b.fault) {
            a.boost += dt;
            if (a.boost >= PUMP_DETECT && this.on('C-PUMP')) {
              target = 1;
              if (!a.boosted) { a.boosted = true; a.tk = this.t; this.hit('C-PUMP', true); this.log('action', a.id, `${a.name} 检测到流量下降，升速接管（泵 N+1 冗余）`, { mech: 'C-PUMP' }); }
            }
          } else { a.boost = 0; a.boosted = false; }
          a.speed += clamp(target - a.speed, -dt * 0.6, dt * 0.35);
          a.status = a.fault ? 'fault' : cduDead ? 'off' : a.boosted ? 'active' : 'ok';
        }
        const target = cduDead ? 0.05 : cdu.dipT > 0 ? 0.6 : clamp(p1.speed + p2.speed, 0.05, 1);
        cdu.flow += (target - cdu.flow) * Math.min(1, dt / 0.6);
        cdu.status = cdu.fault ? 'fault' : cdu.flow < 0.9 ? 'warn' : 'ok';
        this.edge(`flow_${sn.id}`, cdu.flow < 0.8,
          () => this.log('impact', cdu.id, `${cdu.name} 二次侧流量下降，超节点 ${sn.id} 冷板散热能力下降`),
          () => this.log('recover', cdu.id, `${cdu.name} 二次侧流量恢复`));
      }
    }
    this.edge('tfws_bulk', this.coolBulk && anyHot,
      () => this.log('impact', 'ch_1_1', G1 ? '冷源停机，各分区 一次侧供水温度上升' : '冷站停机期间各分区 一次侧供水温度上升（蓄冷罐放冷）'),
      () => this.log('recover', 'ch_1_1', '各分区 一次侧供水温度回落至设定值'));
    if (this.plantDown && mvLive && allRunning) { this.plantDown = false; this.log('recover', 'ch_1_1', G1 ? '各分区 水泵和冷却塔启动完成，恢复制冷' : '各分区 冷机重启完成，恢复制冷'); }
    if (this.coolBulk && mvLive && allRunning && !anyHot) this.coolBulk = false;
  }

  // ---------------- 机柜 / NPU / 超节点 ----------------
  stepRacks(dt) {
    let itPower = 0;
    for (const p of PODS) {
      const pod = this.pods[p];
      let podPower = 0;
      for (const sn of pod.sns) {
        const cdu = sn.cdu;
        for (const r of sn.racks) {
          const alive = r.powered && !r.fault && !r.off;
          const thermal = r.temp > T_THROTTLE ? clamp(1 - ((r.temp - T_THROTTLE) / 12) * 0.7, 0.3, 1) : 1;
          r.limit = alive ? Math.min(sn.capFreq, thermal) : 0;
          r.thermalLimited = alive && thermal < 0.98;
          if (alive && !r.alive) r.freq = r.limit;   // 修复 / 重新上电后在下一个 Checkpoint 周期以当前限频并入
          r.alive = alive;
          r.freq += (r.limit - r.freq) * Math.min(1, dt / 0.5);
          r.power = alive ? RACK_IDLE + RACK_DYN * r.util * r.freq : r.powered && !r.fault ? 2 : 0;
          const target = Math.min(115, pod.tfws + 8 + (0.22 * r.power) / Math.max(0.05, cdu.flow)) + r.bias;
          r.temp += (target - r.temp) * Math.min(1, dt / 30);
          if (!r.off && r.temp >= T_SHUTDOWN) r.off = true;
          if (r.off && r.temp < 55 && cdu.flow > 0.8) r.off = false;
          podPower += r.power;
          // 柜内单元故障：中断类或已检出的才显示（没检出的静默 / 亚健康从外面看不出来）
          const seen = r.uf.some((x) => !x.cleared && (x.mode.type === 'hard' || x.detected));
          r.status = r.fault ? 'fault' : !r.powered || r.off ? 'off' : seen || r.limit < 0.97 ? 'warn' : r.util < 0.05 ? 'standby' : 'ok';
        }
        for (const ic of sn.ics) {
          ic.power = ic.powered && !ic.fault ? IC_POWER : 0;
          podPower += ic.power;
          ic.status = ic.fault ? 'fault' : !ic.powered ? 'off' : ic.devs && ic.devs.some(Boolean) ? 'warn' : 'ok';
        }
        const rs = sn.racks, ok = rs.filter((r) => r.powered && !r.fault && !r.off);
        sn.freq = ok.length ? ok.reduce((s, r) => s + r.freq, 0) / ok.length : 0;
        sn.temp = Math.max(...rs.map((r) => r.temp));
        sn.power = rs.reduce((s, r) => s + r.power, 0);
        sn.healthy = ok.length;
        this.edge(`thermal_${sn.id}`, rs.some((r) => r.thermalLimited),
          () => this.log('impact', rs[3].id, `超节点 ${sn.id} NPU 结温超过 ${T_THROTTLE}°C，触发过温降频`),
          () => ok.length && this.log('recover', rs[3].id, `超节点 ${sn.id} NPU 温度回落，过温降频解除`));
        this.edge(`off_${sn.id}`, rs.every((r) => r.off || r.fault),
          () => this.log('action', rs[3].id, `超节点 ${sn.id} 过温保护动作：机柜下电，避免硬件损坏`),
          () => this.log('recover', rs[3].id, `超节点 ${sn.id} 温度恢复正常，机柜重新上电，转为热备`));

        // 超节点内互联（互联柜多活，光路保护）
        const up = sn.ics.filter((i) => !i.fault).length;
        if (up !== sn.icUp) {
          const alive = sn.ics.find((i) => !i.fault), dead = sn.ics.filter((i) => i.fault).map((i) => i.short).join('/');
          if (up < sn.icUp && up > 0) {
            sn.reconv = 2;   // 官方：5808 故障造成超节点内网络闪断 2 秒
            for (const i of sn.ics) if (!i.fault) i.tk = this.t;
            this.hit('N-IC', true);
            this.log('action', alive.id, `超节点 ${sn.id} 检测到 ${dead} 离线，少了 ${(ICS_PER_SN - up) * 2} 个平面，流量重分担到其余 ${up * 2} 个平面`, { mech: 'N-IC' });
            this.schedule(2, () => sn.icUp === up && this.log('recover', alive.id, `超节点 ${sn.id} 网络闪断后恢复，业务不中断；出柜带宽下降（在线平面 ${up * 2}/${ICS_PER_SN * 2}）`));
          } else if (up === 0) this.log('impact', sn.ics[0].id, `超节点 ${sn.id} 互联柜全部故障，超节点内互联中断，无法作为整体提供算力`);
          else if (up === ICS_PER_SN) this.log('recover', sn.ics[0].id, `超节点 ${sn.id} 互联柜全部恢复，互联冗余恢复`);
          sn.icUp = up;
        }
        sn.reconv = Math.max(0, sn.reconv - dt);
        // 出柜带宽：由失效集合算（互联柜、单台互联设备、互联刀片上的互联芯片），取最紧的那个柜；失效集合变了才重算
        const sig = sn.ics.map((i) => (i.fault || !i.powered ? 'x' : (i.devs || []).map((d) => (d ? 1 : 0)).join(''))).join('|') + '#' + sn.racks.map((r) => r.uf.filter((x) => !x.cleared && x.kind === 'sfu' && x.mode.bandwidth).map((x) => x.s).join('')).join(',');
        if (sig !== sn.netSig) {
          sn.netSig = sig;
          const failed = { icab: [], l2: [], blade: [] };
          sn.ics.forEach((i, n) => { if (i.fault || !i.powered) failed.icab.push(n + 1); else (i.devs || []).forEach((d, k) => d && failed.l2.push(n * 4 + k + 1)); });
          for (const r of sn.racks) for (const x of r.uf) if (!x.cleared && x.kind === 'sfu' && x.mode.bandwidth) failed.blade.push(`${r.idx + 1}-${x.s + 1}`);
          sn.upFrac = TOPO.health(failed).minFraction;
        }
        sn.net = up === 0 ? 0 : sn.reconv > 0 ? 0.35 : speedByShare(CROSS_SHARE, sn.upFrac);
      }
      pod.power = podPower;
      itPower += podPower;
      for (const x of pod.sns) { x.load = x.racks.reduce((a, r) => a + r.power, 0); for (const u of x.upss) u.load = u.feedOK ? x.load / x.feeds : 0; }
    }
    this.itPower = itPower;
  }

  // ---------------- 存储与管理面 ----------------
  stepInfra(dt) {
    for (const p of PODS) {
      const pod = this.pods[p], powered = pod.feedsMax > 0;
      if (!powered) { for (const x of pod.stos.concat(pod.mgmts)) x.status = x.fault ? 'fault' : 'off'; continue; }   // 整个 POD 失电：业务已中断，不再单独报存储 / 管理面
      // 检查点存储：4 柜纠删码，容忍 1 柜
      let up = 0;
      for (const s of pod.stos) { if (!s.fault && powered) up++; s.status = s.fault ? 'fault' : !powered ? 'off' : 'ok'; }
      const st = up >= pod.stos.length ? 'ok' : up === pod.stos.length - 1 ? 'degraded' : 'down';
      if (st !== pod.stoState) {
        if (powered && st === 'degraded' && pod.stoState === 'ok') {
          for (const s of pod.stos) if (!s.fault) s.tk = this.t;
          this.hit('S-EC', true);
          this.log('action', pod.stos.find((s) => !s.fault).id, `${zoneName(p)} 存储纠删码降级运行：其余 ${up} 柜承担读写并重构数据，检查点保存 / 加载变慢，业务不中断`, { mech: 'S-EC' });
        } else if (powered && st === 'down') {
          this.hit('S-EC', false);
          this.log('impact', pod.stos[0].id, `${zoneName(p)} 存储超出纠删码容忍范围（在线 ${up}/${pod.stos.length}），检查点无法保存和加载`);
        } else if (st === 'ok' && powered) this.log('recover', pod.stos[0].id, `${zoneName(p)} 存储恢复冗余`);
        pod.stoState = st;
      }
      if (st === 'degraded') for (const s of pod.stos) if (s.status === 'ok') s.status = 'active';
      // 管理面：2 柜主备
      const ok = pod.mgmts.map((m) => !m.fault && powered);
      if (!ok[pod.mgmtAct]) {
        const other = 1 - pod.mgmtAct;
        if (ok[other]) {
          pod.mgmtT += dt; pod.ctl = 'switch';
          if (pod.mgmtT >= 30) {   // 管理面主备倒换约 30 秒（假设）
            pod.mgmtAct = other; pod.mgmtT = 0; pod.ctl = 'ok'; pod.mgmts[other].tk = this.t; this.hit('M-HA', true);
            this.log('action', pod.mgmts[other].id, `${zoneName(p)} 管理面主备倒换：${pod.mgmts[other].short} 接管，调度与恢复编排继续可用`, { mech: 'M-HA' });
          }
        } else if (pod.ctl !== 'down') {
          pod.ctl = 'down';
          if (powered) { this.hit('M-HA', false); this.log('impact', pod.mgmts[0].id, `${zoneName(p)} 两个管理柜都不可用：调度与恢复编排中断，已在运行的业务不受影响`); }
        }
      } else {
        if (pod.ctl === 'down' && powered) this.log('recover', pod.mgmts[pod.mgmtAct].id, `${zoneName(p)} 管理面恢复`);
        pod.ctl = 'ok'; pod.mgmtT = 0;
      }
      pod.mgmts.forEach((m, i) => { m.status = m.fault ? 'fault' : !powered ? 'off' : i === pod.mgmtAct ? 'ok' : 'standby'; });
    }
  }

  // ---------------- 指标 ----------------
  stepKpi(dt) {
    const c = this.comps, k = this.kpi;
    k.itPower = this.itPower;
    let coolP = 0, minFeeds = 2, nMin = 0, worstCool = 2, nCool = 0, podOk = 0, hotSn = 0, capped = 0, redundant = true;
    const coolRank = { '不足': 0, N: 1, 'N+1': 2 };
    for (const p of PODS) {
      const pod = this.pods[p];
      coolP += this.gen === 'gen2' ? pod.nCH * 55 + Math.min(pod.heat, pod.capacity) * 0.105 + pod.nCT * 30 + 90
        : pod.nCH * 150 + Math.min(pod.heat, pod.capacity) * 0.03 + pod.nCT * 60 + 90;   // 当前一代没有冷机：只有水泵、冷却塔风机和 TMU（系数是假设）
      if (pod.feeds < minFeeds) { minFeeds = pod.feeds; nMin = 1; } else if (pod.feeds === minFeeds) nMin++;
      const cr = coolRank[pod.coolRed];
      if (cr < worstCool) { worstCool = cr; nCool = 1; } else if (cr === worstCool) nCool++;
      const faulty = pod.upss.some((u) => u.status !== 'ok') || pod.txList.some((x) => x.status !== 'ok')
        || pod.chillers.concat(pod.towers).some((u) => u.status === 'fault' || u.status === 'off')
        || pod.sns.some((s) => s.cdu.status !== 'ok' || s.pumps.some((x) => x.status !== 'ok') || s.icUp < ICS_PER_SN);
      const snBad = pod.sns.some((s) => s.healthy < RACKS_PER_SN || s.freq < 0.97 || s.temp > T_THROTTLE || s.iso.size > 0 || s.racks.some((r) => r.uf.some((x) => x.mode.type === 'hard' || x.detected)));
      pod.health = pod.feeds === 0 || pod.sns.some((s) => s.healthy === 0 || s.icUp === 0) ? 'fault'
        : pod.feeds < 2 || pod.coolRed !== 'N+1' || faulty || snBad || pod.stoState !== 'ok' || pod.ctl !== 'ok' || pod.mgmts.some((m) => m.fault) ? 'warn' : 'ok';
      if (pod.health === 'ok') podOk++;
      if (pod.capFreq < 0.98) capped++;
      hotSn += pod.sns.filter((s) => s.temp > T_THROTTLE).length;
      if (pod.feeds < 2 || pod.coolRed !== 'N+1' || pod.tfws > 25.8 || pod.upss.some((u) => u.mode !== 'online') || pod.stoState !== 'ok' || pod.mgmts.some((m) => m.fault) || pod.sns.some((s) => s.iso.size > 0)) redundant = false;
    }
    k.pue = (this.itPower * 1.035 + coolP) / Math.max(1, this.itPower);
    k.sla = this.jobs.reduce((s, j) => s + Math.min(1, j.thr), 0) / this.jobs.length;
    k.powerRed = ['失电', 'N', '2N'][minFeeds] + (minFeeds < 2 ? ` ×${nMin}` : '');
    k.powerSt = ['fault', 'warn', 'ok'][minFeeds];
    k.coolRed = ['不足', 'N', 'N+1'][worstCool] + (worstCool < 2 ? ` ×${nCool}` : '');
    k.coolSt = ['fault', 'warn', 'ok'][worstCool];
    k.podOk = podOk;
    k.spare = this.snList.filter((s) => !s.job && s.healthy === RACKS_PER_SN && s.icUp > 0 && s.temp < T_THROTTLE && s.feeds > 0).length;
    k.spareAll = this.snList.length - this.jobs.length;
    k.alarms = Object.values(c).filter((x) => x.status === 'fault').length + this.unitFaults.filter((x) => !x.cleared && x.kind !== 'rack' && (x.mode.type === 'hard' || x.detected)).length
      + this.jobs.filter((j) => j.status === 'warn' || j.status === 'fault').length + capped + hotSn;

    // 本次故障影响统计
    const ep = this.ep;
    if (ep.state !== 'none') {
      const impacted = this.jobs.filter((j) => j.status !== 'ok');
      for (const j of impacted) ep.jobs.add(j.name);
      for (const sn of this.snList) {
        if (sn.healthy < RACKS_PER_SN || sn.freq < 0.97 || sn.net < 1 || sn.temp > T_THROTTLE) { ep.sns.add(sn.id); ep.pods.add(sn.pod); }
      }
      for (const p of PODS) if (this.pods[p].feeds < 2 || this.pods[p].coolRed !== 'N+1') ep.pods.add(p);
      ep.minSla = Math.min(ep.minSla, k.sla);
      if (ep.state === 'ongoing' || ep.state === 'contained') {
        for (const j of this.jobs) ep.lost += (1 - Math.min(1, j.thr)) * dt;
        if (impacted.length) { ep.degr += dt; ep.hit = true; ep.svcRec = null; }
        else if (ep.hit && ep.svcRec == null) ep.svcRec = this.t - ep.start;
        const anyFault = Object.values(c).some((x) => x.fault || (x.devs && x.devs.some(Boolean))) || this.unitFaults.some((x) => !x.cleared) || this.jobs.some((j) => j.inc || j.dirty);
        // 处置完成（contained）：业务都正常、各项冗余动作都已到位并稳定 3 秒。故障件此时只是被隔离，系统在降级冗余下运行，等待更换
        const settled = !impacted.length && c.mv.live && !this.upss.some((u) => u.mode === 'unstable' || u.mode === 'battery') && !this.gens.some((g) => g.mode === 'starting')
          && !PODS.some((p) => { const pod = this.pods[p]; return pod.tfws > 26.5 || pod.ctl === 'switch' || pod.sns.some((x) => x.ovl > 0 || (x.feeds > 0 && x.capT > 0)); });
        ep.calm = settled ? (ep.calm || 0) + dt : 0;
        if (!settled && ep.state === 'contained') ep.state = 'ongoing';
        if (!anyFault && redundant && !impacted.length && c.mv.source === 'utility' && k.alarms === 0) {
          ep.state = 'recovered'; ep.redRec = this.t - ep.start;
        } else if (ep.state === 'ongoing' && ep.calm >= 10) { ep.state = 'contained'; ep.conRec = this.t - ep.start - 10; }
      }
    }

    // 曲线采样：事件刚发生时密，平稳以后稀
    if (this.histForce || this.t - this.histT >= Math.min(DT_MAX, Math.max(HIST_DT, (this.t - this.lastEvt) / 300))) {
      this.histForce = false; this.histT = this.t;
      const h = this.hist, put = (key, v) => (h.data[key] ||= []).push(v);
      h.t.push(this.t);
      for (const u of this.upss) { put('v_' + u.id, u.volt); put('load_' + u.id, (u.load / UPS_CAP) * 100); put('soc_' + u.id, u.soc * 100); }
      for (const p of PODS) { put('tfws_' + p, this.pods[p].tfws); put('pw_' + p, this.pods[p].power / 1000); }
      for (const sn of this.snList) {
        put('freq_' + sn.id, sn.freq * 100);
        put('temp_' + sn.id, sn.temp);
        put('flow_' + sn.id, sn.cdu.flow * 100);
      }
      for (const j of this.jobs) { put('thr_' + j.id, j.thr * 100); if (j.kind === 'train') { put('loss_' + j.id, j.loss + (Math.random() - 0.5) * 0.05); put('step_' + j.id, j.step); put('ideal_' + j.id, j.ideal); put('prog_' + j.id, j.hw); put('stime_' + j.id, j.state === 'running' ? j.stime * (1 + (Math.random() - 0.5) * 0.024) : NaN); put('ph_' + j.id, j.phase || 0); } else { put('lat_' + j.id, j.latency); put('err_' + j.id, j.errRate * 100); } }
      put('sla', k.sla * 100);
      put('it', this.itPower / 1000);
      if (h.t.length > HIST_MAX) { h.t.splice(0, 500); for (const key in h.data) h.data[key].splice(0, 500); }
    }
  }

  // 部件所在 POD（业务按当前所在超节点）
  podOf(id) {
    const job = this.jobs.find((j) => j.id === id);
    if (job) return this.sns[job.sn].pod;
    return this.comps[String(id).split('/')[0]]?.pod || null;
  }

  // 选中部件的详情
  describe(id) {
    if (String(id).includes('/')) return this.describeUnit(id);
    const c = this.comps[id];
    const job = this.jobs.find((j) => j.id === id);
    if (job) {
      const sn = this.sns[job.sn], train = job.kind === 'train';
      const st = job.inc ? `${JOB_STATE.incident}：${job.inc.cur.name}` : JOB_STATE[job.state];
      const rows = [['类型', train ? (job.prio >= 2 ? '同步训练（批处理）' : '同步训练') : '在线推理'], ['优先级', 'P' + job.prio], ['所在超节点', `${job.sn}（${ZONE_WORD === 'POD' ? 'POD-' : '象限 '}${sn.pod}）`], ['状态', st]];
      if (train) rows.push(['训练进度', `step ${Math.floor(job.step).toLocaleString('en-US')}`], ['loss', job.loss.toFixed(3) + (job.dirty ? '（疑似被污染）' : '')],
        ['参与节点 / rank', `${NODES_PER_SN - sn.iso.size} / ${NODES_PER_SN} 节点 · ${(NODES_PER_SN - sn.iso.size) * 8} rank`], ['step 速度', pct(job.speed) + (job.speed < 0.97 ? '（被最慢的 rank 拖慢）' : '')],
        ['最近检查点', `step ${Math.floor(job.ckptStep).toLocaleString('en-US')}${job.saving > 0 ? ' · 保存中' : ` · ${job.ckptT.toFixed(0)}s 前`}`], ['累计回滚', `${job.lostTotal} step`]);
      else rows.push(['副本组', `${NODES_PER_SN - sn.iso.size} / ${NODES_PER_SN}`], ['P99 时延', `${Math.round(job.latency)} ms`], ['请求错误率', `${(job.errRate * 100).toFixed(1)}%`]);
      return { name: job.name, status: job.status, rows, injectable: false, layer: 'business', type: 'job', sn: job.sn, kind: job.kind };
    }
    if (!c) return null;
    const rows = [];
    const pod = c.pod && this.pods[c.pod], sn = c.sn && this.sns[c.sn];
    const u = c.type === 'bat' ? this.comps[c.ups] : c;
    switch (c.type) {
      case 'ups': case 'bat':
        rows.push(['运行模式', MODE_TEXT[u.mode]], ['输出电压', `${u.volt.toFixed(0)} V`],
          ['负载', `${(u.load / 1000).toFixed(2)} MW（${pct(u.load / UPS_CAP)}）`], ['容量', this.gen === 'gen2' ? '3 MW' : `${UPS_PER_SIDE} 台 600kVA 并联`], [this.gen === 'gen2' ? 'BBU 电量' : '锂电 SOC', pct(u.soc)], ['供电范围', `超节点 ${u.sn} · ${u.side} 路`]);
        if (this.gen === 'gen2') { rows[0][1] = { online: '市电供电（800V 直流）', battery: 'CBU / BBU 放电' }[u.mode] || MODE_TEXT[u.mode]; rows.push(['备电', `侧柜：CBU 顶头十几秒，BBU 满载撑 ${fmtReal(BBU_AUTONOMY)}`]); }
        break;
      case 'bess': rows.push(['状态', c.fault ? '故障' : this.comps.mv.source === 'bess' ? '构网带载' : '待命（削峰、电网支撑）'], ['电量', pct(c.soc)], ['满载能撑', fmtReal(BESS_AUTONOMY)], ['作用', '市电失压后约 1 秒带上负载，撑到柴发并机']); break;
      case 'gen': rows.push(['运行模式', MODE_TEXT[c.mode]], ['配置', `${N_GEN} 组并机，${GEN_NEED} 用 1 备`]); break;
      case 'utility': rows.push(['状态', c.fault ? '失压' : '正常供电'], ['园区 IT 负载', `${(this.itPower / 1000).toFixed(1)} MW`]); break;
      case 'mv': rows.push(['当前电源', { utility: '市电', gen: '柴发', bess: '园区储能', none: '无' }[c.source]], ['母线', c.live ? '带电' : '失电'], ['下游', `${this.snList.length} 个供电单元的 A/B 变压器`]); break;
      case 'tx': rows.push(['状态', c.live ? '带电' : '失电'], ['下游', `超节点 ${c.sn} UPS-${c.side}`]); break;
      case 'chiller': case 'tower':
        rows.push(['运行模式', MODE_TEXT[c.mode]], [`${ZONE_WORD} 一次侧供水`, `${pod.tfws.toFixed(1)} °C`],
          ['制冷量 / 热负荷', `${(pod.capacity / 1000).toFixed(1)} / ${(pod.heat / 1000).toFixed(1)} MW`], ['冷却冗余', pod.coolRed]);
        if (this.gen === 'gen2') rows.push(['室外气温', `${this.ambient} °C`], [c.type === 'tower' ? '干冷器能带' : '要补冷', c.type === 'tower' ? pct(1 - clamp((this.ambient + 8 - 40) / 10, 0, 1)) : pct(clamp((this.ambient + 8 - 40) / 10, 0, 1))]);
        break;
      case 'cdu':
        rows.push(['二次侧流量', pct(c.flow)], ['泵1 / 泵2 转速', `${pct(sn.pumps[0].speed)} / ${pct(sn.pumps[1].speed)}`],
          ['服务对象', sn.name], ['最高结温', `${sn.temp.toFixed(1)} °C`]);
        break;
      case 'pump': rows.push(['转速', pct(c.speed)], ['角色', c.boosted ? '升速接管' : '并联运行']); break;
      case 'ic': if (c.devs && c.devs.some(Boolean)) rows.push(['失效的互联设备', c.devs.map((v, d) => (v ? d + 1 : 0)).filter(Boolean).join('、')], ['出柜带宽', pct(sn.upFrac ?? 1)]);
        rows.push(['所属', sn.name], ['互联设备（L2）', '4 台 · 每台 128 个 800G 光口'], ['在线互联柜', `${sn.icUp} / ${ICS_PER_SN}`], ['在线平面', `${sn.icUp * 2} / ${ICS_PER_SN * 2}`], ['互联带宽系数', pct(sn.net)]); break;
      case 'sto': rows.push(['角色', '检查点与数据集存储'], [`本${ZONE_WORD}存储`, { ok: '4/4 在线，冗余正常', degraded: '降级运行（容忍 1 柜）', down: '不可用' }[pod.stoState]], ['纠删码', '4 柜，容忍 1 柜离线']); break;
      case 'mgmt': rows.push(['角色', pod.mgmts[pod.mgmtAct] === c ? '主用' : '备用'], [`本${ZONE_WORD}管理面`, { ok: '正常', switch: '主备倒换中', down: '不可用' }[pod.ctl]], ['职责', '调度、健康检查、恢复编排']); break;
      case 'rack': {
        const j = this.jobs.find((x) => x.sn === c.sn);
        rows.push(['NPU', `${NPU_PER_RACK} 卡（8 节点 × 8）`], ['NPU 频率', pct(c.freq)], ['NPU 利用率', pct(c.util)], ['机柜功率', `${c.power.toFixed(0)} kW`],
          ['NPU 结温', `${c.temp.toFixed(1)} °C`], ['供电', `超节点 ${c.sn} · ${['失电', '单路', 'A/B 双路'][this.sns[c.sn].feeds]}`],
          ['承载业务', j ? j.name : '无（热备）'], ['互联刀片（L1）', '4 块 · 128 个 800G 光口 · 8 个平面'], ['IO 转换刀片', '2 块 · 16 张 UB 网卡接参数面']);
        { const n = c.uf.filter((x) => !x.cleared && (x.mode.type === 'hard' || x.detected)); if (n.length) rows.push(['柜内故障', n.map((x) => `${this.unitName(x.path).split(' / ').slice(1).join(' / ') || '整柜'}：${x.mode.name}`).join('；')]); }
        break;
      }
    }
    return { name: c.name, status: c.status, rows, injectable: c.injectable, fault: c.fault, layer: c.layer, type: c.type, sn: c.sn || null };
  }
}

Object.assign(Sim.prototype, workloadMethods);
