// AIDC 多层仿真模型：园区 → 机房楼 → 冷源分区（图纸布局叫象限，POD 布局叫 POD）→ 超节点 → 机柜
// 当前一代的设施结构按华为公开的《3D数据中心概要设计图库》（读图记录见 docs/design/14）：
// 每个超节点一个供电单元（A/B 各一台变压器 + 5 台并联 UPS + 屋面电池柜）；每个冷源分区有自己的水力模块（板换 + 泵）和冷却塔，图纸上没有冷机和蓄冷罐。
// 超节点 = 计算柜 + 互联柜 + TMU。
// 当前一代的供电链路（部件编号见 reset()）：市电 / 本分区的柴发组 → 10kV 进线 mvf → 中压母线段 mvb（A、B 两段，中间母联 mvt）→ 变压器 tx（A、B 之间低压母联 lvt）
//   → UPS（5 台并联，modsOut）+ 电池柜 bat（5 个，cabsOut）→ 母线槽 bw → 机柜。冷源侧：每分区一套冷源 UPS cups，带冷却塔、水力模块水泵、TMU；风墙 fw；园区补水 water。
// 下一代（gen2）不建这些新部件，中压和柴发仍按园区一级合并。下一代自己的部件（没有图纸，结构和取值都是假设）：
//   供电：固态变压器 tx → 800V 直流母线段 ups（沿用编号）→ 每排机柜一条支路，支路上一台固态断路器 scb → 柜内 DC/DC 电源框（rack.psuOut）；
//        侧柜里的 CBU cbu（超级电容）和 BBU bat（锂电，4 个模组）；园区构网型储能 bess。
//   冷却：空冷岛干冷器 ct（沿用编号）+ 绝热喷淋 spray → 补冷冷机 ch（沿用编号）→ 蓄冷罐 tes → 水力模块一次泵组 hm → TMU cdu（两台泵 cdu_p1 / p2）→ 二次侧环路 sec。
// 逐柜仿真的规模跟着园区布局走（见下面 LAYOUT 的说明）：图纸布局是 1 号楼整栋，4 个象限 × 13 个超节点 = 52 个超节点；
//   POD 布局是 16 个 POD × 4 个超节点 = 64 个超节点。每个超节点 16 计算柜 + 4 互联柜，每计算柜 64 NPU。
// 园区级共享：市电变电站、园区补水；柴发 4 组，当前一代每组 9 台（需 8 台）只带自己的分区，下一代按园区合并（4 组需 3 组）。comps.mv 是园区一级的电源总览。
// 设施部件的按需动作（母联合闸、备机和柴发起动、转旁路）成不成，和现场更换要多久，取设施可靠性数据表（src/data/field-data.ts，见 docs/design/15）。
// 随机数全部走种子（主序列 + demand / bias / noise 三条独立子序列）：同一个种子两次运行结果相同。
// 这是因果模型而不是脚本动画：故障注入任意部件后，影响沿 供电→机柜→NPU→业务 或 冷却→温度→NPU→业务 自动传播。
// 时间是真实秒。用 advance(span) 往前走：内部按变步长推进，事件刚发生时步长小，之后放大。

import { FAULT_MODES, MODE, MECHANISMS, MECH, modeOfType, tDemo, fmtReal } from '../data/library.ts';
import { FIELD, LOGISTICS_HOURS, demandText, repairHoursOf } from '../data/field-data.ts';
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
export const N_GEN = 4;          // 柴发并机组。当前一代：每组带固定的分区；下一代：园区合并，3 用 1 备
export const GEN_SETS = 9;       // 当前一代每组的机组台数
export const GEN_SETS_NEED = 8;  // 每组要几台才带得动自己的分区（图纸：7～9 用 1 备；取 8 用 1 备）
export const BAT_CABS = 5;       // 每侧的电池柜数
export const N_TMU = 4;          // 当前一代每个超节点的 TMU 台数，3 用 1 备
export const N_FW = 4;           // 每个冷源分区的风墙台数，3 用 1 备（假设）
const FW_NEED = N_FW - 1;
/** 分区内的中压组：每组 A、B 两段 10kV 母线。wuhu 每象限 3 组（超节点 1–4、5–8、9–13），pod 每 POD 1 组。[起, 止] 是超节点序号。 */
export const MV_GROUPS = WUHU ? [[1, 4], [5, 8], [9, 13]] : [[1, SN_PER_POD]];
/** 带这个分区的柴发组序号（1..4）：wuhu 第 i 组带象限 i；pod 第 i 组带 POD (i-1)*4+1..i*4。 */
export const genOf = (p) => (WUHU ? +p : Math.ceil(+p / 4));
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
const BAT_AUTONOMY = 600;    // s，电池满载后备时间（10 分钟，假设）
const BAT_RECHARGE = 3600;   // s，电池回充到满（假设）
// ── 下一代设施（gen2）：800V 直流 + 侧柜（CBU + BBU）+ 园区储能，空冷岛（干冷器）+ 补冷冷机，TMU。取值都是假设，和 model/generation.ts 一致 ──
const BBU_AUTONOMY = 180;    // s，侧柜 BBU 满载后备时间（CBU 只管头十几秒，合在一起算）
const BESS_DELAY = 1;        // s，园区构网型储能从失压到带上负载
const BESS_AUTONOMY = 3600;  // s，园区储能满载能撑多久
const AMBIENT_SET = 25;      // °C，默认室外气温
export const BBU_PACKS = 4;  // 每台侧柜的 BBU 模组数（假设）：坏一个，这一侧的备电时间少四分之一
const CBU_HOLD = 15;         // s，BBU 全坏时 CBU 独自能顶多久（满载，假设）
const CBU_RECHARGE = 30;     // s，CBU 回充到满（假设）
const CBU_SAG = 2;           // s，没有 CBU 时输入中断的瞬间母线跌到欠压线以下，这一路柜内 DC/DC 闭锁到重新软启动的时间（假设）
const SPIKE = 0.3;           // 训练负载的瞬时尖峰比平均功率高多少（假设）。平时由 CBU 吸收
const DROOP = 0.14;          // 没有 CBU 时，额定负载的尖峰让母线电压跌多少（假设）
const V_DC = 800, V_UV = 720; // V，直流母线额定电压和欠压保护线（假设 90%）
const UV_HOLD = 10;          // s，尖峰反复把电压拉到欠压线以下，累计多久这一路保护跳闸（假设）
/** 没有 CBU 时，这一路带 load（kW，平均功率）在尖峰时的母线电压。 */
const sagVolt = (load, cap) => V_DC * (1 - DROOP * (1 + SPIKE) * (load / cap));
export const PSU_MODS = 6;   // 柜内 DC/DC 电源框的模块数：5 用 1 备（假设）
const DRY_DESIGN = 32;       // °C，空冷岛的设计气温（假设）：出水比室外高 8°C，正好是设计供水 40°C
const SPRAY_GAIN = 5;        // °C，绝热喷淋把干冷器的进风温度降低多少（假设；和空气湿度有关，这里取定值）
const TES_HOLD = 600;        // s，蓄冷罐满罐按设计热负荷能放冷多久（假设）
const TES_RECHARGE = 1800;   // s，蓄冷罐回充到满（假设）
const REFILL_HOLD = 4 * 3600; // s，二次侧漏液时 TMU 的补液箱够补多久（假设）
const SEC_HOLD = 180;        // s，不补液时二次侧液位从正常降到保护线要多久（假设）
const RISER_PAIRS = 8;       // 每个冷源分区的冷却水立管对数（图纸：每象限 8 对；POD 布局和下一代沿用这个数，假设）。各对平分流量，设计负载时正好带满（假设）
const POD_PEAK = SN_PER_POD * (RACKS_PER_SN * (RACK_IDLE + RACK_DYN) + ICS_PER_SN * IC_POWER);   // kW，一个冷源分区的设计热负荷（全部机柜满载）
const TRIM_CAP = 0.4 * POD_PEAK / 3;   // kW，单台补冷冷机的制冷量：4 台 3 用 1 备，3 台合起来带 40% 的设计热负荷（假设，和 generation.ts 的 trimShare 一致）
// 下一代里，沿用的部件编号对应的设备换了名字：日志里的称呼跟着换
const G2_TERMS = [[/UPS 是双变换在线式，负载一直由逆变器供电：电源从市电换成电池不需要切换动作，输出没有中断（0 毫秒）。/g, ''], [/双变换在线模式/g, '市电供电'], [/并机系统/g, ''], [/变压器 TX-/g, '固态变压器 SST-'], [/TX-/g, 'SST-'], [/UPS-/g, '直流电源 '], [/UPS/g, '直流电源'],
  [/电池(?!柜)/g, 'BBU'], [/冷却塔/g, '干冷器'], [/(?<!补冷)冷机/g, '补冷冷机'], [/CDU/g, 'TMU'], [/逆变器/g, '变换器']];
const GEN_START = 30;        // s，柴发启动并机时间（假设）
const GEN_NEED = N_GEN - 1;   // 下一代：园区合并，要几组才带得动
const CH_CAP = WUHU ? 2600 : 3300;   // kW，单台冷却塔（下一代是干冷器）的散热量。假设：N-1 台正好带得动一个分区的峰值
const CH_START = 300;        // s，冷机启动时间（假设；只有下一代的补冷冷机用）
const HM_CAP = 5000 * SN_PER_POD / 4;         // kW，水力模块一组泵 + 板换能带的热量（假设：2 组带得动一个 POD）
const HM_START = 30;         // s，备用泵组启动时间（假设）
const CT_START = 30;         // s，冷却塔风机启动时间（假设）
const T_FWS_SET = 25;        // °C，一次侧供水温度设定
const LOOP_C1 = 90000 * SN_PER_POD / 4;       // kJ/K，一次侧管路里的水的热容：冷源全停时满载约 3 分钟升 20°C（假设）。当前一代图纸上没有蓄冷罐；下一代的蓄冷罐单独算（pod.tes）
const COOL_UPS = 600;        // s，当前一代冷源 UPS 的电池能撑多久（图纸：冷却塔、水泵、TMU 接在冷源 UPS 输出上；时间是假设）
const MVTIE_DELAY = MECH['P-MVTIE'].real;   // s，一路进线失电到中压母联合上（假设）
const LVTIE_DELAY = MECH['P-LVTIE'].real;   // s，一台变压器失电到低压母联合上（假设）
const WATER_HOLD = 12 * 3600; // s，补水中断后蓄水池够用多久（假设）
const WATER_REFILL = 3600;    // s，补水恢复后蓄水池补满要多久（假设）
const T_AIR_SET = 25;        // °C，机房送风温度，正常值
const T_AIR_WARN = 35;       // °C，送风温度告警线（假设）
const T_AIR_CAP = 40;        // °C，超过后这个分区的机柜限频（假设）
const AIR_CAP_FREQ = 0.9;    // 送风温度过高时的限频值（假设）
const AIR_TAU = 300;         // s，机房空气温度的一阶时间常数（假设）
const AIR_RISE = 36;         // °C，风墙全停时送风温度最终升高多少（假设）；按缺的比例算，缺 1/3 升 12°C
const PUMP_DETECT = 3;       // s，TMU 故障检测时间（假设）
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

// ── 设施可靠性数据表（src/data/field-data.ts）在仿真里的两个用处 ──
// 1. 按需动作这一次成不成：母联合闸、备机起动、柴发起动、UPS 转旁路。失败概率取数据表的“按需失败概率”，用仿真自己的随机数抽样。
//    机制 → 数据表的行；备机自动投入（C-STANDBY）按部件类型和代际分。
const DEMAND_FIELD = { 'P-MVTIE': 'mvt', 'P-LVTIE': 'lvt', 'P-GEN': 'gen-start', 'P-BYP': 'ups-bypass', 'C-FW': 'fw', 'C-STANDBY': 'hm',
  // 下一代：储能黑启动、固态断路器切除、喷淋泵起动、补冷冷机起动、TMU 冗余接管。除冷机和喷淋泵以外没有公开数据，是假设
  'P-BESS': 'bess', 'P-SSCB': 'sscb', 'C-SPRAY': 'spray', 'C-TRIM': 'chiller', 'C-TMU2N': 'tmu-redund',
  // 两代都有：一对立管退出后其余立管带不带得动（假设）
  'C-RISER': 'riser-iso' };
const STANDBY_FIELD = { gen1: { chiller: 'hm', tower: 'tower' }, gen2: { chiller: 'chiller', tower: 'dry', hm: 'pump' } };
/** 可以用 forceFail 指定失败的按需动作（机制 id）。 */
export const DEMAND_MECHS = Object.keys(DEMAND_FIELD);
/** 这个机制的按需动作用数据表的哪一行（type = 备机的部件类型，只有 C-STANDBY 用）。 */
export const demandFieldOf = (mechId, gen = 'gen1', type = 'chiller') => (mechId === 'C-STANDBY' ? STANDBY_FIELD[gen === 'gen2' ? 'gen2' : 'gen1'][type] || 'hm' : DEMAND_FIELD[mechId]);
/** 抽样：u 是 [0, 1) 的随机数，p 是这个动作一次失败的概率。单独拿出来，测试直接验证它的失败比例。 */
export const demandFailed = (u, p) => u < p;
// 2. 现场更换要多久：设施部件按类型取数据表（公开的修理时间 + 到场和备件等待，假设）；计算侧的部件（机柜、互联柜、存储、管理）仍按 ReMAP 的 2 小时。
//    部件类型 → 数据表的行。母联换的是断路器；冷源 UPS 按 UPS 模块；TMU 组的公共部分、单台 TMU 各有一行。
const REPAIR_FIELD = { utility: 'hv-station', gen: 'gen-run', genbus: 'genbus', mv: 'mvb', mvf: 'mvf', mvb: 'mvb', mvt: 'mv-breaker', tx: 'tx', lvt: 'lv-breaker', ups: 'ups', bat: 'bat', bw: 'bw', cups: 'ups',
  chiller: 'hm', tower: 'tower', cdu: 'tmu-common', pump: 'tmu', fw: 'fw', water: 'water', bess: 'bess', sec: 'sec', riser: 'pipe' };
const REPAIR_FIELD_G2 = { psu: 'dcdc', tx: 'sst', ups: 'dcbus', bat: 'bbu', cbu: 'cbu', scb: 'sscb', chiller: 'chiller', tower: 'dry', hm: 'pump', tes: 'tes', spray: 'spray', sec: 'sec' };   // 下一代：同一个部件编号对应的设备换了，另有下一代才有的部件
/** 这种部件现场更换用数据表的哪一行；计算侧的部件返回 null。 */
export const repairFieldOf = (type, gen = 'gen1') => (gen === 'gen2' && REPAIR_FIELD_G2[type]) || REPAIR_FIELD[type] || null;
/** 这种部件从故障到换好要多久（秒）。 */
export const repairSecondsOf = (type, gen = 'gen1') => { const f = repairFieldOf(type, gen); return f && FIELD[f] && FIELD[f].mttrHours != null ? repairHoursOf(f) * 3600 : MECH['M-REPAIR'].real; };

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const pct = (v) => `${Math.round(v * 100)}%`;
const pad2 = (n) => String(n).padStart(2, '0');
const num = (n) => n.toLocaleString('en-US');
/** 计数类故障：部件里坏了几台（UPS 模块 / 电池柜 / 柴发机组）。检修退出的 UPS 模块（maint）不算故障。 */
const partsOut = (c) => (c.setsOut || 0) + (c.cabsOut || 0) + (c.psuOut || 0) + Math.max(0, (c.modsOut || 0) - (c.maint || 0));
/** 一批分区怎么称呼：全部 → “各分区”，否则逐个列出。 */
const zonesText = (ids) => (ids.length >= PODS.length ? '各分区' : ids.map(zoneName).join('、'));

const FAULT_DESC = {
  utility: '市电中断',
  bess: '变流器故障退出',
  gen: '柴发并机组故障，无法启动',
  mv: '中压母线故障',
  mvf: '进线回路故障', mvb: '中压母线段故障', mvt: '中压母联拒动', lvt: '低压母联拒动', bat: '电池柜故障', bw: '母线槽故障', genbus: '并机母线故障',
  cups: '冷源 UPS 故障', fw: '风机故障停转', water: '补水中断',
  tx: '变压器故障跳闸',
  ups: 'UPS 并机系统故障，输出电压波动',
  chiller: '压缩机故障停机',
  tower: '风机故障停机',
  cdu: '公共部分故障（二次侧断流）',
  pump: '故障停转',
  ic: '互联柜故障（光互联中断）',
  rack: '硬件故障（计算节点宕机 / NPU 掉卡）',
};

// 设施类故障由哪个监控系统发现、看到什么现象
const MONITOR = {
  bess: ['储能 EMS', '变流器停机'],
  utility: ['电力监控', '110kV 进线失压'], gen: ['动环监控', '机组启动失败'], mv: ['电力监控', '中压母线失压'], tx: ['动环监控', '保护跳闸，低压侧失压'],
  ups: ['动环监控', '输出电压越限'], chiller: ['冷站群控', '机组停机'], tower: ['冷站群控', '风机停转'], cdu: ['TMU 控制器', '二次侧流量为零'], pump: ['TMU 控制器', '一台 TMU 停转'],
  mvf: ['电力监控', '10kV 进线失压'], mvb: ['电力监控', '母线保护动作'], mvt: ['电力监控', '母联开关控制回路异常'], lvt: ['动环监控', '母联开关控制回路异常'], bat: ['电池管理系统', '电池柜告警并切除'],
  bw: ['动环监控', '母线槽 / 插接箱保护跳闸'], genbus: ['电力监控', '并机母线故障'], cups: ['动环监控', '冷源 UPS 故障'], fw: ['冷站群控', '风墙风机停转'], water: ['冷站群控', '补水压力低'],
  ic: ['网管', '端口全部 down'], sto: ['存储管理', '心跳丢失'], mgmt: ['管理面心跳', '主用管理柜失联'],
  riser: ['冷站群控', '立管压力 / 流量异常'],
};

// 下一代：同一种部件上有几条故障模式，监控看到的现象按故障模式写（没有列的按部件类型）
const MONITOR_G2 = {
  'SST-hard': ['动环监控', '固态变压器保护闭锁，800V 输出中断'], 'DCBUS-hard': ['动环监控', '800V 母线电压越限'], 'DCSHORT-hard': ['直流保护装置', '支路短路'], 'SSCB-hard': ['动环监控', '固态断路器分闸，支路失压'],
  'CBU-hard': ['侧柜管理单元', '超级电容容量 / 内阻越限'], 'BBU-hard': ['BBU 管理系统', '一个模组告警并切除'], 'DCDC-hard': ['机柜 BMC', '一个 DC/DC 电源模块故障'],
  'BESS-hard': ['储能 EMS', '变流器停机'], 'BESSGFM-hard': ['储能 EMS', '构网（黑启动）自检不通过'],
  'DRY-hard': ['冷站群控', '风机停转'], 'SPRAY-hard': ['冷站群控', '喷淋泵故障，喷淋压力低'], 'TRIM-hard': ['冷站群控', '机组故障停机'], 'TES-hard': ['冷站群控', '蓄冷罐阀组故障'], 'HMP-hard': ['冷站群控', '一次泵组停机'],
  'TMU-hard': ['TMU 控制器', '主控制器或一路供电故障'], 'TMUPUMP-hard': ['TMU 控制器', '一台循环泵停转'], 'SECLEAK-hard': ['TMU 控制器', '二次侧液位下降，漏液检测告警'],
};

const MODE_TEXT = {
  online: '在线（双变换）', battery: '电池放电', bypass: '静态旁路（无电池后备）', unstable: '输出不稳定', fault: '故障隔离', dead: '输出中断',
  standby: '备用', starting: '启动中', running: '运行', cooldown: '冷却停机中', nopower: '失电停机',
};
const CUPS_TEXT = { online: '在线（中压供电）', battery: '电池放电，带着冷源', bypass: '旁路（没有后备）', dead: '输出中断' };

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
const SN5 = WUHU ? '2-1' : '5-1';   // “两路 UPS 同时故障”用的超节点：pod 布局是 5-1，wuhu 布局没有 5 号分区，取 2-1
// 组合注入：同时注入多个故障（只是注入清单，不含任何预设过程）
// 每条故障 = [注入位置, 故障模式, 相对第一条延迟多少秒]；后两项可省
export const PRESETS = [
  { id: 'grid_ups', title: '市电中断，电池放电中超节点 1-1 两路 UPS 故障', pod: '1', faults: [['utility'], ['ups_1_1_A', 'UPSINV-hard', 15], ['ups_1_1_B', 'UPSINV-hard', 15]] },
  { id: 'ups_maint', title: '超节点 1-1 UPS-B 两台模块检修中，UPS-A 故障', pod: '1', maint: [['ups_1_1_B', 2]], faults: [['ups_1_1_A']] },
  { id: 'pod', title: `超节点 ${SN5} A/B 两路 UPS 同时故障`, pod: SN5.split('-')[0], faults: [[`ups_${SN5.replace('-', '_')}_A`], [`ups_${SN5.replace('-', '_')}_B`]] },
  { id: 'utility_gen', title: '市电中断 + 柴发 G2 一台机组起机失败', pod: null, faults: [['utility'], ['gen2']] },
  { id: 'ups_chiller', title: '超节点 1-1 UPS-A 故障 + 水力模块泵组 HM-1 故障', pod: '1', faults: [['ups_1_1_A'], ['ch_1_1']] },
];

/** 下一代设施的组合注入（只在下一代架构下有意义）。ambient = 室外气温。 */
export const PRESETS_GEN2 = [
  { id: 'g2_utility', gen: 'gen2', title: '市电中断：CBU / BBU → 园区储能 → 柴发接力', pod: null, faults: [['utility']] },
  { id: 'g2_no_bess', gen: 'gen2', title: '市电中断 + 储能构网失败：只靠 BBU 撑到柴发', pod: null, faults: [['bess', 'BESSGFM-hard'], ['utility', undefined, 5]] },
  { id: 'g2_no_bess_gen', gen: 'gen2', title: '市电中断 + 储能故障 + 两组柴发起不来：BBU 几分钟放空', pod: null, faults: [['bess'], ['gen1'], ['gen2'], ['utility', undefined, 5]] },
  { id: 'g2_sst_dc', gen: 'gen2', title: '超节点 1-1 固态变压器 A 故障 + 直流母线 B 故障', pod: '1', faults: [['tx_1_1_A'], ['ups_1_1_B', undefined, 20]] },
  { id: 'g2_short', gen: 'gen2', title: '超节点 1-1 直流支路短路：固态断路器选择性切除', pod: '1', faults: [['scb_1_1_A_1']] },
  { id: 'g2_cbu', gen: 'gen2', title: '超节点 1-1 CBU-B 失效 + 直流母线 A 故障：尖峰欠压，削峰限频', pod: '1', faults: [['cbu_1_1_B'], ['ups_1_1_A', undefined, 10]] },
  { id: 'g2_heat', gen: 'gen2', title: '高温天 36°C：绝热喷淋投入，干冷器带得动', pod: '1', ambient: 36, faults: [] },
  { id: 'g2_heat_trim', gen: 'gen2', title: '高温天 40°C：喷淋之后还差一截，补冷冷机投入', pod: '1', ambient: 40, faults: [] },
  { id: 'g2_heat_nospray', gen: 'gen2', title: `高温天 40°C + ${zoneName('1')} 喷淋故障 + 三台补冷冷机故障：蓄冷罐放空`, pod: '1', ambient: 40, faults: [['spray_1'], ['ch_1_1'], ['ch_1_2'], ['ch_1_3']] },
  { id: 'g2_heat_max', gen: 'gen2', title: '极端高温 44°C：喷淋和补冷冷机全开也不够', pod: '1', ambient: 44, faults: [] },
  { id: 'g2_tmu', gen: 'gen2', title: '超节点 1-1 TMU 故障（冗余多数能接住）', pod: '1', faults: [['cdu_1_1']] },
  { id: 'g2_leak', gen: 'gen2', title: '超节点 1-1 二次侧漏液：TMU 不停机补液', pod: '1', faults: [['sec_1_1']] },
];

export class Sim {
  constructor(seed = Date.now() & 0xffffff, opts = {}) {
    /** 设施架构：gen1 = 当前一代，gen2 = 下一代。默认当前一代。 */
    this.gen = opts.gen || 'gen1'; this.ambient = opts.ambient ?? AMBIENT_SET;
    // 可复现的随机数（恢复阶梯每一级是否成功由它抽样）
    this.rng = makeRng(seed);
    this.rand = this.rng.next;
    // 按需动作成不成用一条独立的子序列抽样：同一个种子结果相同；在这里多抽一次，不会改变恢复阶梯等别处的抽样结果
    this.demandRng = this.rng.fork('demand');
    // 仪表读数上的抖动（电压、损失曲线）也走种子的一条独立子序列：同一个种子两次运行的读数逐位相同，又不占用主序列
    this.noiseRng = this.rng.fork('noise');
    /** 按需动作是否按概率抽样（默认是）。关掉后动作只在被 forceFail 指定时才失败。 */
    this.sampleDemand = opts.sampleDemand ?? true;
    /** forceFail 指定的：机制 id → 接下来还有几次动作要失败。复位时保留（和机制开关一样），可以先指定再跑组合注入。 */
    this.forced = {};
    // 机制开关：复位时保留（用户关掉某个机制后可以反复注入对比）
    this.mech = Object.fromEntries(MECHANISMS.map((m) => [m.id, m.on]));
    this.podIds = PODS; this.standby = STANDBY;
    this.reset();
  }

  reset() {
    this.t = 0;
    this.t0 = 0;
    this.silent = true;
    this.events = [];
    this.sched = makeScheduler();   // 定时事件：到点执行，按时间先后
    this.edges = {};
    this.lvtQ = { close: [], open: [] };   // 这一步里合上 / 分开的低压母联，攒起来合并成一条日志
    this.mstat = {};   // 机制触发 / 成功次数
    this.comps = this.comps || {}; // 复位时保持对象引用不变（3D 场景持有这些引用）
    this.resetCount = (this.resetCount || 0) + 1;
    const built = new Set();
    // 每柜的温度偏差用种子的一条独立子序列（以前用 Math.random，同一个种子在“全园区过温”这类场景里每次事件数都不一样）
    const biasRng = this.rng.fork('bias');
    const C = (id, name, type, layer, extra = {}) => {
      const o = (this.comps[id] ||= {}); built.add(id);
      for (const k in o) o[k] = undefined;   // 不用 delete：删除属性会让对象退化成字典模式，之后每一步仿真都变慢
      return Object.assign(o, { id, name, type, layer, pod: null, fault: false, status: 'ok', injectable: true, ...extra });
    };

    const G2 = this.gen === 'gen2';
    // ---- 园区级供电 ----
    C('utility', '110kV 变电站（市电）', 'utility', 'power', { short: '变电站' });
    // 柴发：当前一代每组 9 台（setsOut = 起不来的台数），每组只带自己的分区（zones）；下一代按园区合并，4 组需 3 组
    this.gens = Array.from({ length: N_GEN }, (_, n) => n + 1).map((i) => C(`gen${i}`, `柴发并机组 G${i}`, 'gen', 'power',
      { mode: 'standby', timer: 0, setsOut: 0, sets: G2 ? 1 : GEN_SETS, carry: false, zones: G2 ? PODS : PODS.filter((p) => genOf(p) === i), short: `柴发 G${i}` }));
    if (!G2) for (const g of this.gens) C(`genbus${g.id.slice(3)}`, `柴发并机母线 G${g.id.slice(3)}`, 'genbus', 'power', { live: false, gen: g.id, short: `并机母线 G${g.id.slice(3)}` });
    C('mv', '中压配电 / ATS', 'mv', 'power', { source: 'utility', live: true, short: '中压配电/ATS' });
    if (G2) C('bess', '园区构网型储能', 'bess', 'power', { soc: 1, short: '储能' });
    else C('water', '园区补水', 'water', 'cooling', { level: 1, short: '补水' });   // level = 蓄水池水位（1 = 满）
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
        // 分区的中压电源（当前一代按分区判断：市电 / 带它的柴发组）、冷源是否有电、送风温度和它引起的限频
        mvLive: true, mvSrc: 'utility', coolOn: true, coolBulk: false, plantDown: false, tair: T_AIR_SET, airCap: 1,
        gen: G2 ? null : this.gens[genOf(p) - 1], cups: null, fws: [], mvGroups: [], facil: [], hms: [], tes: null, spray: null, nHM: 0, risers: [], riserLost: 0,
      });
      // 冷却水立管（下一代是一次侧立管）：每个分区 RISER_PAIRS 对。absorbed = 这一对退出后其余立管带住了
      for (let i = 1; i <= RISER_PAIRS; i++) pod.risers.push(C(`riser_${p}_${i}`, `${zoneName(p)} ${G2 ? '一次侧' : '冷却水'}立管 ${i}`, 'riser', 'cooling', { pod: p, absorbed: false, short: `立管 ${i}` }));
      pod.facil.push(...pod.risers);
      for (let i = 1; i <= 4; i++) pod.stos.push(C(`sto_${p}_${i}`, `${zoneName(p)} 存储柜 ${i}`, 'sto', 'storage', { pod: p, short: `存储 ${i}` }));
      for (let i = 1; i <= 2; i++) pod.mgmts.push(C(`mgmt_${p}_${i}`, `${zoneName(p)} 管理柜 ${i}`, 'mgmt', 'mgmt', { pod: p, short: `管理 ${i}` }));
      // 部件类型沿用 chiller：下一代是补冷冷机（4 台），当前一代是水力模块里的泵组（3 组，没有冷机）
      for (let i = 1; i <= Math.max(N_CH, N_CT); i++) {
        if (i <= (G2 ? N_CH : N_HM)) pod.chillers.push(C(`ch_${p}_${i}`, G2 ? `${zoneName(p)} 补冷冷机 CH-${i}` : `${zoneName(p)} 水力模块泵组 HM-${i}`, 'chiller', 'cooling',
          { pod: p, mode: !G2 && i < N_HM ? 'running' : 'standby', want: !G2 && i < N_HM, timer: 0, short: G2 ? `CH-${i}` : `HM-${i}` }));
        if (i <= N_CT) pod.towers.push(C(`ct_${p}_${i}`, G2 ? `${zoneName(p)} 干冷器 DRY-${i}` : `${zoneName(p)} 冷却塔 CT-${i}`, 'tower', 'cooling',
          { pod: p, mode: i < N_CT ? 'running' : 'standby', want: i < N_CT, timer: 0, short: G2 ? `DRY-${i}` : `CT-${i}` }));
      }
      if (G2) {
        // 下一代的冷源：水力模块的一次泵组（3 组 2 用 1 备，假设）、蓄冷罐（level = 蓄冷量，1 = 满）、空冷岛的绝热喷淋
        for (let i = 1; i <= N_HM; i++) pod.hms.push(C(`hm_${p}_${i}`, `${zoneName(p)} 水力模块一次泵组 HM-${i}`, 'hm', 'cooling', { pod: p, mode: i < N_HM ? 'running' : 'standby', want: i < N_HM, timer: 0, short: `HM-${i}` }));
        pod.tes = C(`tes_${p}`, `${zoneName(p)} 蓄冷罐`, 'tes', 'cooling', { pod: p, level: 1, out: 0, short: '蓄冷罐' });
        pod.spray = C(`spray_${p}`, `${zoneName(p)} 空冷岛绝热喷淋`, 'spray', 'cooling', { pod: p, mode: 'standby', short: '喷淋' });
        pod.nHM = N_HM - 1; pod.facil.push(...pod.hms, pod.tes, pod.spray);
      }
      if (!G2) {
        // 冷源 UPS：带这个分区的冷却塔、水力模块水泵、TMU（和风墙，假设）
        pod.cups = C(`cups_${p}`, `${zoneName(p)} 冷源 UPS`, 'cups', 'cooling', { pod: p, soc: 1, mode: 'online', short: '冷源 UPS' });
        for (let i = 1; i <= N_FW; i++) pod.fws.push(C(`fw_${p}_${i}`, `${zoneName(p)} 风墙 FW-${i}`, 'fw', 'cooling', { pod: p, mode: i < N_FW ? 'running' : 'standby', want: i < N_FW, short: `FW-${i}` }));
        // 中压组：A、B 两段母线各一路进线，中间母联（平时分）
        MV_GROUPS.forEach(([k0, k1], n) => {
          const g = n + 1, grp = { g, k0, k1, sns: [], bus: {}, feeder: {}, tie: null, span: '' }, span = grp.span = `超节点 ${p}-${k0}～${p}-${k1}`;
          for (const side of SIDES) {
            grp.feeder[side] = C(`mvf_${p}_${g}_${side}`, `${zoneName(p)} 中压组 ${g} 进线 ${side}`, 'mvf', 'power', { pod: p, g, side, live: true, span, short: `进线 ${g}${side}` });
            grp.bus[side] = C(`mvb_${p}_${g}_${side}`, `${zoneName(p)} 中压组 ${g} 母线 ${side} 段`, 'mvb', 'power', { pod: p, g, side, live: true, span, short: `母线 ${g}${side}` });
          }
          grp.tie = C(`mvt_${p}_${g}`, `${zoneName(p)} 中压组 ${g} 母联`, 'mvt', 'power', { pod: p, g, closed: false, armed: false, pending: false, seq: 0, span, short: `中压母联 ${g}` });
          pod.mvGroups.push(grp); pod.facil.push(grp.feeder.A, grp.feeder.B, grp.bus.A, grp.bus.B, grp.tie);
        });
        pod.facil.push(pod.cups, ...pod.fws);
      }
      for (let k = 1; k <= SN_PER_POD; k++) {
        const id = `${p}-${k}`;
        const sn = Object.assign((this.sns[id] ||= {}), { id, pod: p, k, name: `超节点 ${id}`, racks: [], ics: [], freq: 1, temp: 45, power: 0, healthy: RACKS_PER_SN, job: null, net: 1, reconv: 0, icUp: ICS_PER_SN, out: null,
          upss: [], txs: {}, bws: {}, lvt: null, mvg: 0, feeds: 2, capFreq: 1, load: 0, ovl: 0, capT: 0, relT: 0, capOK: false, scbs: {}, rowFeeds: [2, 2], uvT: 0, sec: null });
        // 供电单元 = 一个超节点：A / B 各一台变压器、一组 UPS（5 台并联）、屋面电池间里的电池柜、到机柜的母线槽；两台变压器低压侧之间有母联
        for (const side of SIDES) {
          sn.txs[side] = C(`tx_${p}_${k}_${side}`, G2 ? `超节点 ${id} 固态变压器 SST-${side}` : `超节点 ${id} 变压器 TX-${side}`, 'tx', 'power', { pod: p, sn: id, side, live: true, short: G2 ? `SST-${side}` : `TX-${side}` });
          const u = C(`ups_${p}_${k}_${side}`, G2 ? `超节点 ${id} 直流电源 ${side}（800V 母线段）` : `超节点 ${id} UPS-${side}`, 'ups', 'power',
            { pod: p, sn: id, side, mode: 'online', soc: 1, volt: G2 ? 800 : 400, load: 0, timer: 0, feedOK: true, modsOut: 0, maint: 0, short: G2 ? `DC-${side}` : `UPS-${side}` });
          sn.upss.push(u); pod.upss.push(u); pod.txList.push(sn.txs[side]); this.upss.push(u);
          u.bat = C(`bat_${p}_${k}_${side}`, G2 ? `超节点 ${id} 侧柜 BBU ${side}` : `超节点 ${id} 电池柜 ${side}`, 'bat', 'power', { pod: p, sn: id, side, cabsOut: 0, ups: u.id, short: G2 ? `BBU ${side}` : `电池 ${side}` }).id;
          if (G2) {
            // 侧柜里的 CBU（charge = 电量）；这一段母线到两排机柜各一条支路，支路上一台固态断路器（open = 已经跳开）
            u.cbu = C(`cbu_${p}_${k}_${side}`, `超节点 ${id} 侧柜 CBU ${side}`, 'cbu', 'power', { pod: p, sn: id, side, ups: u.id, charge: 1, short: `CBU ${side}` }).id;
            sn.scbs[side] = [1, 2].map((r) => C(`scb_${p}_${k}_${side}_${r}`, `超节点 ${id} 固态断路器 ${side}${r}（第 ${r} 排支路）`, 'scb', 'power', { pod: p, sn: id, side, row: r - 1, open: false, ups: u.id, short: `SSCB ${side}${r}` }));
            pod.facil.push(this.comps[u.bat], this.comps[u.cbu], ...sn.scbs[side]);
          }
          if (!G2) { sn.bws[side] = C(`bw_${p}_${k}_${side}`, `超节点 ${id} 母线槽 ${side}`, 'bw', 'power', { pod: p, sn: id, side, live: true, ups: u.id, short: `母线槽 ${side}` }); pod.facil.push(sn.bws[side], this.comps[u.bat]); }
        }
        if (!G2) {
          sn.lvt = C(`lvt_${p}_${k}`, `超节点 ${id} 低压母联`, 'lvt', 'power', { pod: p, sn: id, closed: false, armed: false, seq: 0, short: '低压母联' });
          sn.mvg = MV_GROUPS.findIndex(([k0, k1]) => k >= k0 && k <= k1) + 1; pod.mvGroups[sn.mvg - 1].sns.push(sn); pod.facil.push(sn.lvt);
        }
        // TMU（CDU）：当前一代每个超节点 4 台、3 用 1 备，4 台平时都转、各出 1/4 的流量；下一代每个超节点一台 TMU，里面两台循环泵 1 用 1 备（假设）
        const nT = G2 ? 2 : N_TMU;
        sn.cdu = C(`cdu_${p}_${k}`, G2 ? `TMU ${id}` : `TMU（CDU）组 ${id}`, 'cdu', 'cooling', { pod: p, sn: id, flow: 1, short: `TMU ${id}` });
        sn.pumps = Array.from({ length: nT }, (_, n) => n + 1).map((n) => C(`cdu_${p}_${k}_p${n}`, G2 ? `TMU ${id} 泵${n}` : `超节点 ${id} TMU-${n}`, 'pump', 'cooling',
          { pod: p, sn: id, speed: (nT - 1) / nT, boost: 0, boosted: false, short: G2 ? `泵${n}` : `TMU-${n}` }));
        // 下一代的二次侧环路（集管、软管、快接头、冷板）：level = 环路液位，reserve = TMU 补液箱的余量
        // 当前一代也有这个部件：一台计算柜的支路漏液（leak = 漏的那台柜，cut = 支路已经关断），没有补液箱
        sn.sec = C(`sec_${p}_${k}`, G2 ? `超节点 ${id} 二次侧环路` : `超节点 ${id} 二次侧管路`, 'sec', 'cooling', { pod: p, sn: id, level: 1, reserve: 1, leak: null, cut: false, detT: 0, short: `二次侧 ${id}` }); pod.facil.push(sn.sec);
        // 机柜分两排（和 3D、2D 的排布一致）：前一半计算柜和互联柜在第 1 排，后一半在第 2 排。下一代的直流支路按排分
        for (let i = 1; i <= ICS_PER_SN; i++) {
          const ic = C(`ic_${p}_${k}_${i}`, `互联柜 ${id} IC-${i}`, 'ic', 'compute', { pod: p, sn: id, powered: true, power: IC_POWER, row: i <= ICS_PER_SN / 2 ? 0 : 1, short: `IC-${i}` });
          sn.ics.push(ic); pod.ics.push(ic);
        }
        for (let i = 0; i < RACKS_PER_SN; i++) {
          const r = C(`rack_${p}_${k}_${i + 1}`, `计算柜 ${id}-${pad2(i + 1)}`, 'rack', 'compute',
            { cut: false, pod: p, sn: id, idx: i, row: i < RACKS_PER_SN / 2 ? 0 : 1, psuOut: 0, freq: 1, limit: 1, temp: 45, power: RACK_IDLE, util: 0, off: false, powered: true, bias: (biasRng.next() * 2 - 1) * 1.6, short: `${id}-${pad2(i + 1)}` });
          sn.racks.push(r); pod.racks.push(r); this.racks.push(r);
        }
        this.sns[id] = sn; this.snList.push(sn); pod.sns.push(sn);
      }
    }
    // 这一代没有的部件（切换设施架构以后留下来的）删掉
    for (const id in this.comps) if (!built.has(id)) delete this.comps[id];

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
  /** 下一代：室外气温升到 c °C，当成一次事件来讲（高温不是哪台设备坏了，但它是这一串过程的起因）。 */
  heatWave(c) {
    this.ambient = +c;
    if (this.gen !== 'gen2' || this.ambient <= DRY_DESIGN) return;
    this.beginEpisode(`室外高温 ${c}°C`, null, 'cooling');
    this.log('fault', 'ct_1_1', `室外气温升到 ${c}°C，超过空冷岛的设计点 ${DRY_DESIGN}°C（假设）：干冷器的出水温度跟着进风温度走，能带的负载下降`);
  }

  newEpisode() {
    return { state: 'none', start: 0, pod: null, layer: null, faults: [], sns: new Set(), jobs: new Set(), pods: new Set(), minSla: 1, degr: 0, lost: 0, hit: false, svcRec: null, redRec: null };
  }

  get clock() { return this.t - this.t0; }
  /** 兼容旧的读法：冷源 UPS 现在每个分区一套（pods[p].cups.soc），这里给出各分区里最低的电量。 */
  get coolSoc() { let v = 1; if (this.gen !== 'gen2') for (const p of PODS) v = Math.min(v, this.pods[p].cups.soc); return v; }

  // extra: { mech: 机制库 id, mode: 故障模式库 id }
  /** 仪表读数的抖动：±a，走种子。 */
  noise(a) { return (this.noiseRng.next() * 2 - 1) * a; }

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

  /**
   * 指定某个按需动作接下来 n 次失败（演示和测试用，稳定复现“拒动 / 没接住”的分支）。
   * mechId：P-MVTIE 中压母联自投 / P-LVTIE 低压母联合闸 / P-GEN 柴发起动 / P-BYP UPS 转旁路 / C-STANDBY 备用泵组、冷却塔（干冷器）投入 / C-FW 备用风墙投入；
   * 下一代：P-BESS 储能黑启动 / P-SSCB 固态断路器切除 / C-SPRAY 喷淋投入 / C-TRIM 补冷冷机起动 / C-TMU2N TMU 冗余接管。
   * n = 0 取消。返回是否认识这个机制。
   */
  forceFail(mechId, n = 1) { if (!(mechId in DEMAND_FIELD)) return false; this.forced[mechId] = Math.max(0, n | 0); return true; }

  /**
   * 一次按需动作成不成。成功返回 null；失败返回一句说明（写进日志）。
   * 先看有没有被 forceFail 指定；否则按数据表的“按需失败概率”抽样（type = 备机的部件类型）。预热阶段不抽。
   */
  demandFail(mechId, type) {
    if (this.silent) return null;
    const field = demandFieldOf(mechId, this.gen, type), p = (FIELD[field] && FIELD[field].failOnDemand) || 0, stat = p > 0 ? demandText(field) : '数据表里没有这个动作的失败概率';
    if (this.forced[mechId] > 0) { this.forced[mechId]--; return `这次动作失败（演示：用 forceFail 指定的失败；${stat}）`; }
    return this.sampleDemand && p > 0 && demandFailed(this.demandRng.next(), p) ? `这次动作失败（${stat}）` : null;
  }

  /** 设施部件从故障到现场换好要多久（秒）：按部件类型取数据表。 */
  repairSeconds(c) { return repairSecondsOf(c.type === 'rack' && c.psuOut ? 'psu' : c.type, this.gen); }
  /** 现场更换的说明：日志里写明这段时间是怎么来的。 */
  repairHow(c) {
    const f = repairFieldOf(c.type === 'rack' && c.psuOut ? 'psu' : c.type, this.gen), r = f && FIELD[f];
    if (!r || r.mttrHours == null) return '已现场更换';
    if (c.type === 'utility' || c.type === 'water') return `已现场更换（${fmtReal(this.repairSeconds(c))}后恢复，${r.level === 'assumed' ? '假设' : '公开数据的平均值'}）`;
    return r.level === 'assumed' || r.mttrIncludesWait ? `已现场更换（用时 ${fmtReal(this.repairSeconds(c))}，${r.level === 'assumed' ? '假设' : '现网数据'}）`
      : `已现场更换（用时 ${fmtReal(this.repairSeconds(c))}：${r.level === 'user' ? '现网数据' : '公开数据'}的修理时间 ${r.mttrHours} 小时 + 到场和备件等待 ${LOGISTICS_HOURS} 小时，后者是假设）`;
  }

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
      // 当前一代新增的部件（下一代没有这些部件，注入会返回 null）
      case 'bat': return `bat_${p}_${sn.k}_A`;
      case 'bw': return `bw_${p}_${sn.k}_A`;
      case 'lvt': return `lvt_${p}_${sn.k}`;
      case 'mvf': return `mvf_${p}_${sn.mvg || 1}_A`;
      case 'mvb': return `mvb_${p}_${sn.mvg || 1}_A`;
      case 'mvt': return `mvt_${p}_${sn.mvg || 1}`;
      case 'genbus': return `genbus${genOf(p)}`;
      case 'cups': return `cups_${p}`;
      case 'fw': return `fw_${p}_1`;
      case 'water': return 'water';
      // 下一代才有的部件（当前一代没有这些部件，注入会返回 null）；最后两条 sec、riser 两代都有
      case 'scb': return `scb_${p}_${sn.k}_A_1`;
      case 'cbu': return `cbu_${p}_${sn.k}_A`;
      case 'psu': return sn.racks[0].id;
      case 'bess': return 'bess';
      case 'spray': return `spray_${p}`;
      case 'tes': return `tes_${p}`;
      case 'hm': return `hm_${p}_1`;
      case 'sec': return `sec_${p}_${sn.k}`;
      case 'riser': return `riser_${p}_1`;
    }
    return null;
  }

  // 注入故障。target = 设施部件 id，或机柜内单元路径（rack_x_x_x/n2/u5/c7）；modeId 缺省取该部件类型的默认故障模式
  // opts.demand = 这不是用户注入的，是一次按需动作失败（母联拒动、备机起不来）：文字按动作失败写，之后的过程和注入的拒动故障相同
  inject(target, modeId, opts = {}) {
    let path = String(target);
    const c = this.comps[path.split('/')[0]];
    if (!c) return null;
    const m = MODE[modeId || modeOfType(c.type, this.gen)];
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
    if (m && m.gen && m.gen !== this.gen) return null;   // 这一代设施没有这种故障
    if (this.gen === 'gen2' && m && m.at !== c.type && !(c.type === 'rack' && m.at === 'psu')) return null;   // 下一代：同一种部件有几条故障模式，不是这种部件的不收
    // 计数类故障：部件没有整个坏，只是里面坏了一台——当前一代的 UPS 模块、电池柜、柴发机组；下一代的 BBU 模组、柜内 DC/DC 电源模块。可以重复注入，直到坏完
    const part = !m ? null : this.gen !== 'gen2' ? { 'UPSMOD-hard': ['modsOut', UPS_PER_SIDE], 'BAT-hard': ['cabsOut', BAT_CABS], 'GEN-hard': ['setsOut', GEN_SETS] }[m.id]
      : { 'BBU-hard': ['cabsOut', BBU_PACKS], 'DCDC-hard': ['psuOut', PSU_MODS] }[m.id];
    if (part) {
      if (!c.injectable || c.fault || (c[part[0]] || 0) >= part[1]) return null;
      c[part[0]] = (c[part[0]] || 0) + 1;
    } else {
      if (!c.injectable || c.fault) return null;
      c.fault = true;
    }
    c.faultSeq = (c.faultSeq || 0) + 1; c.fmode = m ? m.id : null; c.demandFail = !!opts.demand;
    this.beginEpisode(c.name, c.pod, c.layer);
    if (opts.demand) { this.hit(opts.mech, false); this.log('fault', c.id, `${c.name}：${opts.demand}`, { mode: m ? m.id : undefined, mech: opts.mech, ok: false }); }
    else this.log('fault', c.id, `${c.name}：${m ? m.name : FAULT_DESC[c.type] || '故障'}`, m ? { mode: m.id } : null);
    // 平时看不出后果的故障（备用件、冗余件）：注入时说明现在怎样、之后什么情况下会出事
    const note = opts.demand ? '' : this.faultNote(c, m);
    if (note) this.log('action', c.id, note, { join: 'fault' });
    // 监控发现：动环 / 冷站群控 / 网管等监控系统在几秒内告警并定位到故障设备
    const mon = (m && MONITOR_G2[m.id]) || MONITOR[c.type];
    // 定位之后故障设备退出运行（3D 里变灰）；UPS 由自己的保护断路器隔离，见 stepPower
    if (mon) { const seq = c.faultSeq; this.schedule(tDemo(MECH['D-FAC'].real), () => { if ((c.fault || partsOut(c)) && c.faultSeq === seq) { this.hit('D-FAC', true); c.isolated = c.fault && c.mode !== 'bypass'; this.log('action', c.id, `监控告警：${mon[0]}告警（${c.fmode === 'UPSINV-hard' ? (c.mode === 'bypass' ? '逆变器故障，已转旁路' : '逆变器故障，无输出') : c.fmode === 'UPSMOD-hard' ? '一台 UPS 模块故障退出' : mon[1]}），定位到 ${c.short || c.name}`, { mech: 'D-FAC', join: 'fault' }); } }); }
    if (this.on('M-REPAIR')) { const seq = c.faultSeq; this.schedule(this.repairSeconds(c), () => { if ((c.fault || partsOut(c)) && c.faultSeq === seq) { this.hit('M-REPAIR', true); this.repair(c.id, this.repairHow(c)); } }); }
    return c;
  }

  // 注入时的说明：这个故障此刻有没有后果，之后在什么情况下才会有（算出来的，不是预设的结局）
  faultNote(c, m) {
    if (!m) return '';
    const sn = c.sn && this.sns[c.sn], zone = c.pod && this.pods[c.pod];
    if (this.gen === 'gen2') switch (m.id) {
      case 'BBU-hard': {
        const left = BBU_PACKS - c.cabsOut;
        return left > 0 ? `BBU ${c.side} 的 ${BBU_PACKS} 个模组里有 ${c.cabsOut} 个被切除，剩 ${left} 个：这一侧的满载备电时间从 ${fmtReal(BBU_AUTONOMY)}缩短到约 ${fmtReal(Math.round((BBU_AUTONOMY * left) / BBU_PACKS))}（按模组数比例，假设）。输入正常时不影响供电`
          : `BBU ${c.side} 的 ${BBU_PACKS} 个模组全部切除，这一侧只剩 CBU 的约 ${CBU_HOLD} 秒（满载，假设）：输入一断，十几秒后这一路掉电`;
      }
      case 'CBU-hard': {
        const u = this.comps[c.ups], v = Math.round(sagVolt(sn.load / 2, capOf(u))), v1 = Math.round(sagVolt(sn.load, capOf(u)));
        return `CBU ${c.side} 不可用。此刻 A、B 两路各带一半，训练负载的瞬时尖峰（比平均高 ${pct(SPIKE)}，假设）让这一路母线电压跌到约 ${v} V，高于欠压线 ${V_UV} V（假设），不影响供电。之后有两种情况会出事：这一路独自带超节点 ${sn.id} 时，尖峰电压约 ${v1} V${v1 < V_UV ? '，低于欠压线，要靠削峰限频' : ''}；这一路输入中断时没有毫秒级支撑，母线瞬时跌落，这一路闭锁约 ${CBU_SAG} 秒（假设）`;
      }
      case 'DCDC-hard': {
        const left = PSU_MODS - c.psuOut;
        return c.psuOut === 1 ? `${c.name} 的电源框 ${PSU_MODS} 个 DC/DC 模块里有 1 个退出，备用模块补位（${PSU_MODS - 1} 用 1 备，假设），机柜无感`
          : left > 0 ? `${c.name} 的电源框 ${PSU_MODS} 个 DC/DC 模块里有 ${c.psuOut} 个退出，剩 ${left} 个，带不动整柜：BMC 把这一柜的 NPU 限频到 ${pct(left / (PSU_MODS - 1))}（按模块数比例，假设）。同步训练每个 step 等最慢的 rank，超节点 ${sn.id} 上的任务被这一柜拖慢`
            : `${c.name} 的电源框 ${PSU_MODS} 个 DC/DC 模块全部退出，整柜掉电`;
      }
      case 'BESS-hard': case 'BESSGFM-hard': return this.comps.utility.fault ? '' : `${m.id === 'BESS-hard' ? '储能退出后平时不影响供电（失去削峰和电网支撑）' : '构网控制的故障平时看不出来（跟网运行正常）'}。之后市电中断时没有储能黑启动：中压母线要等柴发并机（约 ${GEN_START} 秒，假设），这段时间全园区只靠侧柜 BBU（满载 ${fmtReal(BBU_AUTONOMY)}，假设）`;
      case 'GEN-hard': { const left = this.gens.filter((g) => !g.fault).length; return left >= GEN_NEED ? `${c.short} 起不来，剩 ${left} 组，需 ${GEN_NEED} 组（假设）：由备用组补位，市电中断时仍然带得动园区` : `${c.short} 起不来，只剩 ${left} 组，需 ${GEN_NEED} 组（假设），柴发带不动园区：市电中断时只剩园区储能（满载 ${fmtReal(BESS_AUTONOMY)}，假设）和侧柜 BBU`; }
      case 'SPRAY-hard': return this.ambient > DRY_DESIGN ? '' : `此刻室外 ${this.ambient}°C，没有超过空冷岛的设计点 ${DRY_DESIGN}°C（假设），喷淋本来就不开，没有影响。之后气温超过设计点时没有喷淋给进风降温，干冷器带不动的部分要靠补冷冷机，再不够靠蓄冷罐`;
      case 'TRIM-hard': return c.want ? '' : `补冷冷机平时不开，此刻没有影响。高温天需要补冷时，${zone.name} 的 ${N_CH} 台里只剩 ${zone.chillers.filter((x) => !x.fault).length} 台能起`;
      case 'TES-hard': return zone.tes.out > 0 ? '' : '蓄冷罐平时不放冷，此刻没有影响。之后冷站失电、补冷冷机还在起动或制冷量不足时没有缓冲，一次侧供水温度会立即上升';
      default: return '';
    }
    switch (m.id) {
      case 'UPSMOD-hard': {
        const cap = capOf(c), peak = sn.racks.length * (RACK_IDLE + RACK_DYN) + sn.ics.length * IC_POWER;
        return `UPS-${c.side} 的 ${UPS_PER_SIDE} 台模块里有 ${c.modsOut} 台退出，其余 ${UPS_PER_SIDE - c.modsOut} 台均分负载，这一侧的容量从 ${num(UPS_CAP)} kW 降到 ${num(cap)} kW。${cap <= 0 ? '这一侧已经没有容量' : `A、B 两侧都在，业务不受影响；如果另一侧再失电，这一侧独自带超节点 ${sn.id}（此刻 ${num(Math.round(sn.load))} kW，峰值约 ${num(peak)} kW）${cap * 0.95 >= peak ? '仍然带得动' : cap * 0.95 >= sn.load ? '此刻带得动，到峰值要靠功率封顶' : '带不动，要靠功率封顶降频'}`}`;
      }
      case 'BAT-hard': {
        const left = BAT_CABS - c.cabsOut;
        return left > 0 ? `电池 ${c.side} 的 ${BAT_CABS} 个电池柜里有 ${c.cabsOut} 个被切除，剩 ${left} 个：这一侧的满载备电时间从 ${fmtReal(BAT_AUTONOMY)}缩短到约 ${fmtReal(Math.round((BAT_AUTONOMY * left) / BAT_CABS))}（按柜数比例，假设）。UPS 输入正常时不影响供电`
          : `电池 ${c.side} 的 ${BAT_CABS} 个电池柜全部切除，这一侧没有备电：UPS-${c.side} 输入一断，这一路立即掉电`;
      }
      case 'GEN-hard': {
        const left = GEN_SETS - c.setsOut, zs = zonesText(c.zones);
        return left >= GEN_SETS_NEED ? `${c.short} 的 ${GEN_SETS} 台机组里有 ${c.setsOut} 台起不来，剩 ${left} 台，需 ${GEN_SETS_NEED} 台：由组内备用机组补位（N+1），市电中断时这一组仍然带得动 ${zs}`
          : `${c.short} 只剩 ${left} 台能起机，需 ${GEN_SETS_NEED} 台，这一组带不动：市电中断时它带的 ${zs} 没有柴发`;
      }
      case 'GENBUS-hard': return `并机母线故障，${this.comps[c.gen].short} 的机组并不上。平时不影响供电；市电中断时它带的 ${zonesText(this.comps[c.gen].zones)} A、B 两侧都没有柴发，UPS 电池放空后这些超节点掉电`;
      case 'MVT-hard': return `母联平时是分开的，此刻不影响供电；但这一组（${c.span}）失去了自投能力：之后一路进线失电，那一段母线无法由另一段带`;
      case 'LVT-hard': return `低压母联平时是分开的，此刻不影响供电；之后超节点 ${sn.id} 的一台变压器失电时母联合不上，那一侧的 UPS 只能靠电池，放空后由另一路独自带`;
      case 'CUPS-hard': return zone.mvLive ? `冷源 UPS 转旁路，由中压直接带 ${zone.name} 的冷却塔、水泵和 TMU，冷源不停；但没有后备，之后中压一失电冷源就停` : '';
      case 'WATER-hard': return `冷却塔改由蓄水池补水：蓄水够用约 ${fmtReal(WATER_HOLD)}（假设），倒计时开始。放空以后全园区冷却塔的散热量降到 0`;
    }
    return '';
  }

  repair(target, how = '故障已修复') {
    const path = String(target), c = this.comps[path.split('/')[0]];
    if (!c) return;
    if (c.type === 'rack') {
      if (c.psuOut && path === c.id) { c.psuOut = 0; c.fmode = null; this.log('recover', c.id, `${c.name} 的 DC/DC 电源模块${how}`, how.includes('更换') ? { mech: 'M-REPAIR' } : null); }
      for (const uf of c.uf.filter((x) => !x.cleared && x.path.startsWith(path))) this.repairUnit(uf, how); return;
    }
    if (c.type === 'ic' && c.devs && path.includes('/d')) { const d = +path.split('/d')[1]; if (c.devs[d]) { c.devs[d] = false; this.log('recover', c.id, `${c.name} 互联设备 ${d + 1} ${how}`, how.includes('更换') ? { mech: 'M-REPAIR' } : null); } return; }
    if (c.type === 'ic' && c.devs && !c.fault) { c.devs.forEach((v, d) => v && this.repair(`${c.id}/d${d}`, how)); return; }
    if (!c.fault && !partsOut(c)) return;
    c.fault = false; c.isolated = false; c.fmode = null; c.demandFail = false;
    if (c.setsOut) c.setsOut = 0; if (c.cabsOut) c.cabsOut = 0; if (c.modsOut) c.modsOut = c.maint || 0;
    // 市电不是换出来的：按"恢复供电"讲
    if (c.type === 'utility') { this.log('recover', c.id, `${c.name}恢复供电`, how.includes('更换') ? { mech: 'M-REPAIR', title: '市电恢复' } : null); return; }
    this.log('recover', c.id, `${c.name} ${how}`, how.includes('更换') ? { mech: 'M-REPAIR' } : null);
  }

  // 该位置上尚未清除的故障（设施部件或机柜内单元）
  hasFault(target) {
    const path = String(target), c = this.comps[path.split('/')[0]];
    if (!c) return false;
    if (c.type === 'ic' && c.devs) return path.includes('/d') ? !!c.devs[+path.split('/d')[1]] : c.fault || c.devs.some(Boolean);
    return c.type === 'rack' ? c.uf.some((x) => !x.cleared && x.path.startsWith(path)) || (path === c.id && c.psuOut > 0) : !!c.fault || partsOut(c) > 0;
  }

  // 按清单注入。带延迟的那几条排到之后的时刻（例如市电中断 15 秒后 UPS 故障）
  injectPreset(p) {
    // 检修状态：某一侧 UPS 有几台模块退出（降冗余运行），之后再出故障
    // 和“单台 UPS 模块故障”用同一个字段 modsOut；maint 记下其中几台是检修退出的（不算故障，修复时不恢复）
    for (const [id, n] of p.maint || []) { const u = this.comps[id]; u.modsOut = u.maint = n; this.log('info', id, `${u.name} 有 ${n} 台模块退出检修，这一侧的容量从 ${num(UPS_CAP)} kW 降到 ${num(capOf(u))} kW`); }
    for (const [t, m, delay] of p.faults) { if (delay > 0) this.schedule(delay, () => this.inject(t, m)); else this.inject(t, m); }
  }

  runPreset(p) {
    if (p.gen && p.gen !== this.gen) this.gen = p.gen;
    this.ambient = AMBIENT_SET;
    this.reset();
    if (p.ambient != null) this.schedule(SC_START, () => this.heatWave(p.ambient));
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

    const G2 = this.gen === 'gen2', mv = c.mv, wasLive = mv.live, bess = c.bess;
    // 柴发。下一代：园区合并，4 组需 3 组，g.fault = 整组起不来。
    // 当前一代：每组 9 台需 8 台（setsOut = 起不来的台数），并机母线坏了整组并不上；每组只带自己的分区（g.zones）
    let gensRunning = 0, gensAvail = 0;
    for (const g of this.gens) {
      const bus = G2 ? null : c[`genbus${g.id.slice(3)}`];
      const avail = G2 ? !g.fault : GEN_SETS - g.setsOut >= GEN_SETS_NEED && !bus.fault;
      if (avail) gensAvail++;
      if (!avail && (G2 || (!utilOK && this.on('P-GEN')))) g.mode = 'fault';
      else if (!utilOK && this.on('P-GEN')) {
        if (g.mode === 'standby' || g.mode === 'fault' || g.mode === 'cooldown') {
          g.mode = 'starting'; g.timer = GEN_START;
          // 每台机组这一次起动都可能失败：当前一代逐台抽样（起不来的由组内备用机组补位，坏到带不动就走“这一组不可用”的分支）；下一代一组按一次起动算
          for (let i = G2 ? 1 : GEN_SETS - g.setsOut; i > 0; i--) { const why = this.demandFail('P-GEN'); if (why) this.inject(g.id, 'GEN-hard', { mech: 'P-GEN', demand: G2 ? `市电失压后这一组柴发起动失败。${why}` : `市电失压后有一台机组起动失败。${why}` }); }
        }
        else if (g.mode === 'starting') { g.timer -= dt; if (g.timer <= 0) g.mode = 'running'; }
      } else if (g.mode === 'running' || g.mode === 'starting') { g.mode = 'cooldown'; g.timer = 300; }
      else if (g.mode === 'cooldown') { g.timer -= dt; if (g.timer <= 0) g.mode = 'standby'; }
      else if (g.mode === 'fault') g.mode = 'standby';
      if (g.mode === 'running') gensRunning++;
      g.carry = g.mode === 'running';
      g.status = { standby: 'standby', starting: 'active', running: 'ok', cooldown: 'active', fault: 'fault' }[g.mode];
      if (!G2) {
        if (g.setsOut > 0 && g.status !== 'fault') g.status = avail ? 'warn' : 'fault';
        bus.live = g.carry; bus.status = bus.fault ? 'fault' : g.carry ? 'ok' : 'standby';
        // 这一组不可用：只有它带的分区没有柴发
        this.edge(`gen_na_${g.id}`, !avail && !utilOK && this.on('P-GEN'),
          () => this.log('impact', g.id, `${g.short} ${bus.fault ? '并机母线故障，机组并不上' : `只有 ${GEN_SETS - g.setsOut} 台能起机，需 ${GEN_SETS_NEED} 台，带不动`}：它带的 ${zonesText(g.zones)} 在市电中断期间没有柴发，UPS 电池放空后这些超节点掉电。其他分区由各自的柴发组带，不受影响`, { mech: 'P-GEN', ok: false, title: `${g.short} 不可用` }));
      }
    }
    const gensOK = G2 ? gensRunning >= GEN_NEED : gensAvail > 0 && gensRunning >= gensAvail;   // 能带载的机组都并上了
    const shortSets = G2 ? [] : this.gens.filter((g) => g.setsOut > 0 && g.carry);
    this.edge('gen_run', gensOK,
      () => {
        this.hit('P-GEN', true);
        if (G2) this.log('action', 'gen1', `${gensRunning} 组柴发并机成功，电压建立（需 ${GEN_NEED} 组${this.gens.some((g) => g.fault) ? '，故障机组由备用机组补位' : ''}，N+1）`, { mech: 'P-GEN', flow: 'done' });
        else this.log('action', 'gen1', `${gensRunning} 组柴发并机成功，电压建立，各带自己的分区（每组 ${GEN_SETS} 台需 ${GEN_SETS_NEED} 台${shortSets.length ? `；${shortSets.map((g) => `${g.short} 有 ${g.setsOut} 台起机失败`).join('，')}，由组内备用机组补位` : ''}，N+1）`, { mech: 'P-GEN', flow: 'done' });
      });
    this.edge('gen_cool', this.gens.some((g) => g.mode === 'cooldown'), null,
      () => this.log('recover', 'gen1', '柴发冷却停机，恢复备用'));
    this.edge('gen_short', !utilOK && (G2 ? this.gens.filter((g) => !g.fault).length < GEN_NEED : this.on('P-GEN') && gensAvail === 0),
      () => this.log('impact', 'gen1', G2 ? `可用柴发不足 ${GEN_NEED} 组，无法承载园区负载` : `${N_GEN} 组柴发都不可用，全园区没有柴发`, { mech: 'P-GEN', flow: 'done', ok: false }));

    // 中压配电 / ATS。mv 是园区一级的总览；当前一代每个分区有没有中压电单独判断（pod.mvLive）
    // 下一代：市电失压约 1 秒后园区构网型储能带上负载，撑到柴发并上；储能自己故障或放空就接不上
    if (utilOK) this.lostT = null; else if (this.lostT == null) this.lostT = t;
    if (bess) {
      // 黑启动：失压约 1 秒后储能自己建立电压。这一次成不成按数据表抽样（假设 1%）；每次失压只试一次，储能修好以后可以再试
      const key = this.lostT == null ? null : `${this.lostT}|${bess.fault ? bess.faultSeq : 'ok'}`;
      if (key == null || bess.soc <= 0) bess.forming = false;
      if (key == null) bess.tried = null;
      else if (bess.tried !== key && !bess.forming && t - this.lostT >= BESS_DELAY && gensRunning < GEN_NEED && !mv.fault) {
        bess.tried = key;
        const late = `中压母线要等柴发并机（约 ${GEN_START} 秒，假设），这段时间全园区只靠侧柜 BBU（满载 ${fmtReal(BBU_AUTONOMY)}，假设）`;
        if (!this.on('P-BESS')) this.log('impact', 'bess', `园区储能黑启动已关闭：${late}`);
        else if (bess.fault) { if (!bess.demandFail) { this.hit('P-BESS', false); this.log('impact', 'bess', `园区储能${bess.fmode === 'BESSGFM-hard' ? '构网失败，建立不了电压' : '已经故障退出，没有黑启动'}：${late}`, { mech: 'P-BESS', ok: false }); } }
        else if (bess.soc > 0) {
          const why = this.demandFail('P-BESS');
          if (why) { this.inject('bess', 'BESSGFM-hard', { mech: 'P-BESS', demand: `市电失压约 ${BESS_DELAY} 秒后储能该建立电压，没有建起来（构网失败）。${why}。${late}` }); bess.tried = `${this.lostT}|${bess.faultSeq}`; }
          else bess.forming = true;
        }
      }
    }
    const bessOK = G2 && bess && bess.forming && !bess.fault && bess.soc > 0;
    const src = mv.fault ? 'none' : utilOK ? 'utility' : (G2 ? gensRunning >= GEN_NEED : gensRunning > 0) ? 'gen' : bessOK ? 'bess' : 'none';
    if (bess) {
      // 放电按满载算；只有中压由市电或柴发带着的时候才回充
      if (src === 'bess') bess.soc = Math.max(0, bess.soc - dt / BESS_AUTONOMY); else if (src !== 'none') bess.soc = Math.min(1, bess.soc + dt / (4 * BESS_AUTONOMY));
      bess.status = bess.fault ? 'fault' : src === 'bess' ? 'warn' : bess.soc < 0.995 ? 'active' : 'ok';
      this.edge('bess_empty', !bess.fault && bess.soc <= 0, () => this.log('impact', 'bess', '园区储能放空，中压母线失电', { mech: 'P-BESS', ok: false, title: '园区储能放空' }));
    }
    const darkZ = [];   // 园区有电、但自己没有中压电的分区（带它的柴发组不可用）
    for (const p of PODS) {
      const z = this.pods[p];
      z.mvSrc = G2 || src !== 'gen' ? src : z.gen.carry ? 'gen' : 'none';
      z.wasLive = z.mvLive; z.mvLive = z.mvSrc !== 'none';
      if (!z.mvLive && src !== 'none') darkZ.push(p);
      if (!G2) this.edge(`zdark_${p}`, !z.mvLive && src !== 'none', null, () => z.mvLive && this.log('recover', z.upss[0].id, `${z.name} 中压恢复带电，UPS 输入恢复，电池回充`));
    }
    if (src !== mv.source) {
      if (src === 'gen') {
        // 输出已经关断并保持的 UPS 不会因为柴发并上而自动恢复
        const dark = this.snList.filter((x) => x.upss.every((u) => u.lock)).map((x) => x.id);
        mv.tk = this.t; this.log('action', 'mv', `ATS 切换至柴发供电，中压母线恢复带电${darkZ.length ? `（${zonesText(darkZ)} 除外：带它的柴发组不可用）` : ''}${dark.length ? `。${dark.map((p) => `超节点 ${p}`).join('、')} 的两套 UPS 输出已经关断并保持，柴发并上后不会自动恢复，要等人工处理` : ''}`, { mech: 'P-GEN', join: 'P-GEN|gen1' });
      }
      else if (src === 'utility') this.log('recover', 'mv', '市电恢复，ATS 切回市电供电');
      else if (src === 'bess') { bess.tk = this.t; this.hit('P-BESS', true); this.log('action', 'bess', `园区构网型储能带上负载：失压约 ${BESS_DELAY} 秒后储能黑启动、建立电压，中压母线恢复带电，这 ${BESS_DELAY} 秒由各侧柜的 CBU 和 BBU 顶住。储能满载能撑 ${fmtReal(BESS_AUTONOMY)}（假设），等柴发并机`, { mech: 'P-BESS' }); }
      else this.log('impact', 'mv', '中压母线失电，各供电单元的变压器输入中断');
      mv.source = src;
    }
    mv.live = src !== 'none';
    mv.status = mv.fault ? 'fault' : !mv.live ? 'off' : src === 'gen' || src === 'bess' ? 'warn' : 'ok';
    // 中压级事件会让所有 UPS 同时动作：合并成一条日志
    this.edge('ups_bulk', !mv.live,
      () => {
        this.hit('P-2N', true); for (const u of this.upss) if (!u.fault) u.tk = this.t;
        if (G2) this.log('action', 'ups_1_1_A', `全部 ${this.upss.length} 路直流电源输入中断：${this.on('P-CBU') ? '侧柜里的 CBU（超级电容）毫秒级顶上，BBU 接力，800V 母线没有中断' : 'BBU 接力放电'}。BBU 满载可以放电 ${fmtReal(BBU_AUTONOMY)}（假设；当前一代的集中蓄电是 ${fmtReal(BAT_AUTONOMY)}），用来等园区储能和柴发`, { mech: 'P-2N' });
        else this.log('action', 'ups_1_1_A', `全部 ${this.upss.length} 套 UPS 输入中断，转电池放电。UPS 是双变换在线式，负载一直由逆变器供电：电源从市电换成电池不需要切换动作，输出没有中断（0 毫秒）。电池满载可以放电 ${fmtReal(BAT_AUTONOMY)}，用来等柴发并机`, { mech: 'P-2N' });
        // 几秒后看一眼业务监控：有没有业务受影响（算出来的，不是预设的）
        this.schedule(5, () => { if (!c.mv.live && this.jobs.every((j) => j.status === 'ok')) this.log('info', 'ups_1_1_A', `${G2 ? 'BBU ' : '电池'}放电 5 秒，业务监控没有告警：${this.jobs.length} 个业务全部正常，训练任务每个 step 的耗时没有变化`, { join: 'P-2N|ups_1_1_A' }); });
      },
      () => this.log('recover', 'ups_1_1_A', G2 ? '各路直流电源输入恢复，BBU 和 CBU 回充' : darkZ.length ? `有柴发的分区 UPS 输入恢复，转回双变换在线模式，电池回充；${zonesText(darkZ)} 仍然没有中压电，继续靠电池` : 'UPS 输入恢复，转回双变换在线模式，电池回充'));
    this.edge('gen_start', this.gens.some((g) => g.mode === 'starting'),
      () => { for (const g of this.gens) if (g.mode === 'starting') g.tk = this.t; this.log('action', 'gen1', G2 ? `柴发收到市电失压信号，自动启动。${N_GEN} 组机组（需 ${GEN_NEED} 组，假设）起机、并机、带载约 ${GEN_START} 秒（假设），这段时间由园区储能带；储能不在时只靠侧柜 BBU` : `柴发收到市电失压信号，自动启动。${N_GEN} 组并机组（每组 ${GEN_SETS} 台，需 ${GEN_SETS_NEED} 台）起机、并机、带载约 ${GEN_START} 秒（假设），这段时间全园区靠电池供电`, { mech: 'P-GEN', flow: 'run' }); });
    this.edge('gen_off', !utilOK && !this.on('P-GEN'), () => this.log('impact', 'gen1', G2 ? `柴发自启动已关闭：市电中断后只能靠园区储能（满载 ${fmtReal(BESS_AUTONOMY)}，假设）和侧柜 BBU 支撑` : '柴发自启动已关闭：市电中断后只能靠电池支撑'));

    // 当前一代：分区里的中压组。每组 A、B 两段母线各一路进线，中间母联平时分开
    if (!G2) for (const p of PODS) {
      const z = this.pods[p];
      for (const grp of z.mvGroups) {
        const { feeder: f, bus: b, tie } = grp;
        for (const side of SIDES) { f[side].live = z.mvLive && !f[side].fault; f[side].status = f[side].fault ? 'fault' : f[side].live ? 'ok' : 'off'; }
        // 母联自投：只有一路进线有电、两段母线本身都没坏（母线段故障时合上会把故障带过去）、母联没坏
        const one = f.A.live !== f.B.live, lost = f.A.live ? 'B' : 'A', busBad = b.A.fault || b.B.fault;
        const can = this.on('P-MVTIE') && !tie.fault && !busBad;
        if (one && can) {
          if (!tie.closed && !tie.armed) {
            tie.armed = true; const seq = ++tie.seq;
            this.schedule(MVTIE_DELAY, () => {
              if (!tie.armed || tie.seq !== seq) return;
              tie.armed = false;
              // 合闸这个动作本身成不成：失败就是母联拒动，这一段母线转不过去，接下来看各超节点的低压母联
              const why = this.demandFail('P-MVTIE');
              if (why) { this.inject(tie.id, 'MVT-hard', { mech: 'P-MVTIE', demand: `中压母联自投失败：${b[lost].name} 的进线失电约 ${fmtReal(MVTIE_DELAY)}后母联该合上，没有合上。${why}。这一段母线转不到另一段进线上，${grp.sns.length} 个超节点 ${lost} 侧的变压器持续失电，接下来看各超节点的低压母联` }); return; }
              tie.closed = true; tie.tk = this.t; this.hit('P-MVTIE', true);
              this.log('action', tie.id, `中压母联自投：${b[lost].name} 的进线失电约 ${fmtReal(MVTIE_DELAY)}后母联合上（假设），这一段由 ${lost === 'A' ? 'B' : 'A'} 段的进线带（假设带得动两段的负载）。${grp.sns.length} 个超节点 ${lost} 侧的变压器恢复带电，UPS-${lost} 转回在线；这 ${fmtReal(MVTIE_DELAY)}靠电池，IT 没有断电`, { mech: 'P-MVTIE' });
            });
          }
        } else {
          tie.armed = false;
          if (tie.closed) { tie.closed = false; if (f.A.live && f.B.live) this.log('recover', tie.id, `${tie.name}：两路进线都恢复，母联分闸，A、B 两段恢复分列运行`); }
        }
        tie.pending = one && can && !tie.closed;
        tie.status = tie.fault ? 'fault' : tie.closed ? 'active' : 'standby';
        for (const side of SIDES) {
          const bus = b[side], other = side === 'A' ? 'B' : 'A';
          bus.live = !bus.fault && (f[side].live || (tie.closed && f[other].live));
          bus.status = bus.fault ? 'fault' : bus.live ? 'ok' : 'off';
          // 分区有电、这一段却没电：原因在进线或母线段本身。合并成一条，不逐台 UPS 报
          this.edge(`mvb_${bus.id}`, !bus.live && z.mvLive,
            () => {
              this.hit('P-2N', true); for (const x of grp.sns) x.upss.find((u) => u.side === side).tk = this.t;
              const why = bus.fault ? '母线段本身故障，母联不能合（合上会把故障带到另一段）' : !this.on('P-MVTIE') ? '中压母联自投已关闭' : tie.fault ? '中压母联拒动' : b[other].fault ? '另一段母线也有故障，母联不能合' : '';
              const tieFail = !bus.fault && this.on('P-MVTIE') && tie.fault && !tie.demandFail && !b[other].fault;   // 该合的时候合不上
              if (tieFail) this.hit('P-MVTIE', false);
              this.log(why ? 'impact' : 'action', bus.id, `${bus.name} 失电：${grp.span} 共 ${grp.sns.length} 个超节点 ${side} 侧的变压器输入中断，${grp.sns.length} 套 UPS-${side} 无缝转电池放电，IT 不断电。`
                + (why ? `${why}，这一侧的变压器持续失电，接下来看各超节点的低压母联` : `中压母联约 ${fmtReal(MVTIE_DELAY)}后自投（假设），低压母联先等它`), tieFail ? { mech: 'P-MVTIE', ok: false } : { mech: 'P-2N' });
            },
            () => bus.live && !tie.closed && this.log('recover', bus.id, `${bus.name} 恢复带电，${grp.sns.length} 个超节点 ${side} 侧的变压器输入恢复`));
        }
      }
    }
    // 低压母联这一步里的动作：同一时刻合上 / 分开的并成一条
    const lq = this.lvtQ;
    if (lq.close.length) {
      const x0 = lq.close[0], names = lq.close.map((x) => x.sn.id).join('、'), many = lq.close.length > 1;
      this.hit('P-LVTIE', true);
      this.log('action', x0.sn.lvt.id, `低压母联合闸：${many ? `超节点 ${names}` : `超节点 ${x0.sn.id}`} 的 TX-${x0.side} 失电约 ${fmtReal(LVTIE_DELAY)}后母联合上（假设），由 TX-${x0.side === 'A' ? 'B' : 'A'} 带两侧 UPS 的输入（假设带得动）。UPS-${x0.side} 输入恢复，转回在线，电池回充；这 ${fmtReal(LVTIE_DELAY)}靠电池，IT 没有断电`, { mech: 'P-LVTIE' });
      lq.close.length = 0;
    }
    if (lq.open.length) { this.log('recover', lq.open[0].lvt.id, `超节点 ${lq.open.map((x) => x.id).join('、')}：两台变压器都恢复带电，低压母联分闸，恢复分列运行`); lq.open.length = 0; }

    // 下一代：侧柜 CBU 是否可用（关掉“CBU 毫秒级支撑和削峰”或 CBU 失效都算不可用）
    const cbuBad = (u) => !this.on('P-CBU') || c[u.cbu].fault;
    if (G2) {
      // 输入中断的那一刻（这一步里直流电源从在线转 BBU 放电）：CBU 可用就毫秒级顶住；不可用，母线瞬时跌到欠压线以下，这一路闭锁 CBU_SAG 秒。同一时刻的并成一条日志
      const sag = [];
      for (const x of this.snList) for (const u of x.upss) {
        if (u.sagT > 0) u.sagT -= dt;
        const lose = u.mode === 'online' && !u.fault && !u.tripped && !u.busTrip && !(mv.live && !x.txs[u.side].fault) && c[u.bat].cabsOut < BBU_PACKS;
        if (!lose) continue;
        if (cbuBad(u)) { u.sagT = CBU_SAG; sag.push(u); } else this.cbuHeld = true;
      }
      if (this.cbuHeld) { this.cbuHeld = false; this.hit('P-CBU', true); }
      if (sag.length) {
        const both = this.snList.filter((x) => x.upss.every((u) => u.sagT > 0 || !u.feedOK)).map((x) => x.id);
        this.hit('P-CBU', false);
        this.log('impact', sag[0].id, `没有 CBU 的毫秒级支撑（${this.on('P-CBU') ? 'CBU 失效' : '这个机制已关闭'}）：${sag.length > 4 ? `${sag.length} 路直流电源` : sag.map((u) => `超节点 ${u.sn} 直流电源 ${u.side}`).join('、')}输入中断的瞬间，BBU 的变换器接上之前母线电压跌到欠压线（${V_UV} V，假设）以下，这一路的柜内 DC/DC 闭锁约 ${CBU_SAG} 秒（假设）后重新软启动。`
          + (both.length ? `${both.length > 4 ? `${both.length} 个超节点` : both.map((x) => `超节点 ${x}`).join('、')}两路同时闭锁，瞬时掉电` : '另一路正常，机柜不断电'), { mech: 'P-CBU', ok: false, title: '母线瞬时跌落' });
      }
    }
    // 供电单元 = 一个超节点。下面的 pod 指这个供电单元（沿用原来的变量名）
    for (const pod of this.snList) {
      const p = pod.id, zone = this.pods[pod.pod], grp = G2 ? null : zone.mvGroups[pod.mvg - 1], lvt = pod.lvt;
      for (const side of SIDES) {
        const tx = pod.txs[side];
        tx.live = (G2 ? mv.live : grp.bus[side].live) && !tx.fault;
        tx.status = tx.fault ? 'fault' : tx.live ? 'ok' : 'off';
      }
      // 下一代：每段 800V 母线到两排机柜各一条支路，支路上一台固态断路器
      if (G2) for (const u of pod.upss) for (const b of pod.scbs[u.side]) {
        if (b.fault && b.doneSeq !== b.faultSeq) {
          b.doneSeq = b.faultSeq;
          if (b.fmode !== 'DCSHORT-hard') b.open = true;   // 误跳：没有短路，断路器自己跳开
          else {
            // 支路短路：固态断路器选择性切除。这一次动作成不成按数据表抽样（假设 0.1%）；没有切除就由上一级把整段母线切掉
            const off = !this.on('P-SSCB'), why = off ? null : this.demandFail('P-SSCB');
            if (!off && !why) {
              b.open = true; b.tk = this.t; this.hit('P-SSCB', true);
              this.log('action', b.id, `固态断路器选择性切除：${b.short} 在微秒级切断短路支路（直流没有过零点，靠电力电子器件强制关断）。只有第 ${b.row + 1} 排机柜的 ${u.side} 路失电，由另一路带；800V 母线段 ${u.side} 的另一条支路不受影响`, { mech: 'P-SSCB' });
            } else {
              u.busTrip = b.id; if (!off) this.hit('P-SSCB', false);
              this.log('impact', b.id, `${off ? '固态断路器选择性切除已关闭' : `固态断路器 ${b.short} 没有切除短路（拒动）。${why}`}：短路电流由上一级切除，固态变压器 SST-${u.side} 的输出保护把整段 800V 母线 ${u.side} 切掉，超节点 ${p} 失去 ${u.side} 路供电（2N → N）`, off ? null : { mech: 'P-SSCB', ok: false });
            }
          }
        }
        if (!b.fault) { b.open = false; if (u.busTrip === b.id) u.busTrip = null; }
        b.status = b.fault ? 'fault' : 'ok';
      }
      if (lvt) {
        // 低压母联：只有一台变压器有电时合上，由它带两侧 UPS 的输入。上级中压母联正在自投时先等它（级差配合）
        const tA = pod.txs.A, tB = pod.txs.B, one = tA.live !== tB.live, lost = tA.live ? 'B' : 'A';
        const waitUp = one && !pod.txs[lost].fault && grp.tie.pending, can = this.on('P-LVTIE') && !lvt.fault;
        if (one && can && !waitUp) {
          if (!lvt.closed && !lvt.armed) {
            lvt.armed = true; const seq = ++lvt.seq;
            this.schedule(LVTIE_DELAY, () => {
              if (!lvt.armed || lvt.seq !== seq) return;
              lvt.armed = false;
              // 合闸这个动作本身成不成：失败就是低压母联拒动，后果由下面“母联拒动”那条日志说
              const why = this.demandFail('P-LVTIE');
              if (why) { this.inject(lvt.id, 'LVT-hard', { mech: 'P-LVTIE', demand: `低压母联合闸失败：超节点 ${p} 的 TX-${lost} 失电约 ${fmtReal(LVTIE_DELAY)}后母联该合上，没有合上。${why}` }); return; }
              lvt.closed = true; lvt.tk = this.t; this.lvtQ.close.push({ sn: pod, side: lost });
            });
          }
        } else {
          lvt.armed = false;
          if (lvt.closed) { lvt.closed = false; if (tA.live && tB.live) this.lvtQ.open.push(pod); }
        }
        lvt.status = lvt.fault ? 'fault' : lvt.closed ? 'active' : 'standby';
        this.edge(`lvtno_${p}`, one && !can && !waitUp && zone.mvLive,
          () => {
            if (lvt.fault && this.on('P-LVTIE') && !lvt.demandFail) this.hit('P-LVTIE', false);   // 按需动作失败的那一次已经记过
            this.log('impact', lvt.id, `${lvt.fault ? '低压母联拒动' : '低压母联合闸已关闭'}：超节点 ${p} 的 TX-${lost} 失电，UPS-${lost} 的输入恢复不了，只能靠电池；放空以后由 ${lost === 'A' ? 'B' : 'A'} 路独自带`, lvt.fault && this.on('P-LVTIE') ? { mech: 'P-LVTIE', ok: false } : null);
          });
      }
      for (const u of pod.upss) {
        const tx = pod.txs[u.side], bat = c[u.bat], bw = pod.bws[u.side];
        const inputOK = tx.live || (!!lvt && lvt.closed && pod.txs[u.side === 'A' ? 'B' : 'A'].live);
        const batFrac = G2 ? (BBU_PACKS - bat.cabsOut) / BBU_PACKS : (BAT_CABS - bat.cabsOut) / BAT_CABS;   // 还剩几成电池柜（下一代：BBU 模组）：备电时间按比例缩短
        const cb = G2 ? c[u.cbu] : null;
        const bulk = !zone.mvLive || !zone.wasLive;   // 分区一级的事件：所有 UPS 同时动作，日志已经合并
        // 过载跳闸的 UPS：另一路恢复供电后自动重新合闸
        if (u.tripped && pod.upss.some((x) => x !== u && x.feedOK)) u.tripped = false;
        if (u.fault && u.fmode === 'UPSINV-hard' && !G2) {   // 下一代没有静态旁路：按一般故障隔离
          // 逆变器故障：输入有电就切到静态旁路（负载不断电，但没有电池后备）；输入没有电，旁路也没有电，输出中断并保持关断
          if (u.mode !== 'bypass' && u.mode !== 'dead') {
            // 输入有电时，静态开关这一次切换本身也可能失败
            const bypFail = inputOK ? this.demandFail('P-BYP') : null;
            if (inputOK && !bypFail) {
              u.mode = 'bypass'; u.tk = this.t; this.hit('P-BYP', true);
              this.log('action', u.id, `转静态旁路：UPS-${u.side} 逆变器关闭，10 毫秒内切到静态旁路，由${zone.mvSrc === 'gen' ? '柴发' : '市电'}直接供电，${u.side} 路不断电。旁路期间没有电池后备，输入一断这一路就掉电`, { mech: 'P-BYP', join: 'fault' });
            } else {
              const why = !utilOK ? ((G2 ? this.gens.some((g) => g.mode === 'starting') : zone.gen.mode === 'starting') ? '市电已经中断，柴发还没有并上' : '市电已经中断，柴发没有带上负载') : pod.txs[u.side].fault ? `变压器 TX-${u.side} 已经失电` : '中压母线已经失电';
              u.mode = 'dead'; u.lock = true; this.hit('P-BYP', false);
              this.log('impact', u.id, bypFail ? `UPS-${u.side} 逆变器关闭，转静态旁路失败：输入有电，但静态开关没有切过去。${bypFail}。${u.side} 路输出中断并保持关断，由另一路独自带` : `UPS-${u.side} 逆变器关闭，转静态旁路失败（${why}，旁路没有电），${u.side} 路输出中断`, { mech: 'P-BYP', ok: false, join: 'fault' });
            }
          } else if (u.mode === 'bypass' && !inputOK) {
            u.mode = 'dead'; u.lock = true;
            this.log('impact', u.id, `UPS-${u.side} 正由旁路供电，输入中断后没有电池后备，${u.side} 路输出中断`);
          }
        } else if (u.fault || u.tripped || u.busTrip) {
          if (u.busTrip) { if (u.mode !== 'fault') { u.mode = 'fault'; u.isolated = true; } }   // 支路短路没有切除：上一级已经把整段母线切掉（日志在上面）
          else if (u.mode !== 'unstable' && u.mode !== 'fault') { u.mode = 'unstable'; u.timer = UPS_UNSTABLE; }
          else if (u.mode === 'unstable') {
            u.timer -= dt;
            if (u.timer <= 0) {
              u.mode = 'fault'; u.isolated = true;
              this.log('action', u.id, G2 ? (u.fault ? `保护动作：固态变压器 SST-${u.side} 的输出保护把 800V 母线段 ${u.side} 整段切除（故障在母线本体上，支路的固态断路器切不掉）` : `保护动作：800V 母线段 ${u.side} 欠压保护跳闸，已经切除`)
                : `保护动作：UPS-${u.side} 输出断路器跳闸，已从母线上隔离`, u.fault ? { story: '故障隔离', cls: 'protect', join: 'fault' } : null);
            }
          }
        } else {
          if (u.mode === 'unstable' || u.mode === 'fault' || u.mode === 'bypass' || u.lock) {
            u.mode = inputOK ? 'online' : 'battery'; u.isolated = false; u.lock = false;
            this.log('recover', u.id, `${u.name} 重新并网，${u.side} 路母线恢复供电`);
          }
          if (inputOK) {
            if (u.mode === 'battery' || u.mode === 'dead') {
              u.mode = 'online';
              // 上游（中压组、分区）引起的失电和母联合闸带来的恢复，各有一条合并的日志，这里不逐台报
              if (!bulk && !u.quiet && !(lvt && lvt.closed)) this.log('recover', u.id, `${u.name} 输入恢复，转回双变换在线模式，电池回充`);
            }
            u.soc = Math.min(1, u.soc + dt / BAT_RECHARGE);
            if (cb && !cb.fault) cb.charge = Math.min(1, cb.charge + dt / CBU_RECHARGE);
          } else {
            if (u.mode === 'online') {
              u.mode = 'battery'; u.quiet = bulk || !tx.fault;   // 不是自己的变压器坏了：原因在上游，由上游那条日志说
              if (!u.quiet) {
                u.tk = this.t; this.hit('P-2N', true);
                if (G2) this.log('action', u.id, `超节点 ${p} 直流电源 ${u.side} 输入中断（固态变压器 SST-${u.side} 没有输出）：${batFrac <= 0 ? `BBU 模组全部故障，只剩 CBU 顶着，约 ${CBU_HOLD} 秒（满载，假设）` : `${u.sagT > 0 ? '' : '侧柜 CBU 毫秒级顶上，'}BBU 接力放电${batFrac < 1 ? `（${BBU_PACKS} 个模组只剩 ${BBU_PACKS - bat.cabsOut} 个，备电时间按比例缩短）` : ''}，满载能撑 ${fmtReal(Math.round(BBU_AUTONOMY * batFrac))}（假设）`}。下一代没有低压母联，这一路放空后由 ${u.side === 'A' ? 'B' : 'A'} 路独自带`, { mech: 'P-2N' });
                else this.log('action', u.id, `${u.name} 输入中断，无缝转电池放电${batFrac < 1 ? `（${BAT_CABS} 个电池柜只剩 ${BAT_CABS - bat.cabsOut} 个，备电时间按比例缩短）` : ''}`, { mech: 'P-2N' });
              }
            }
            if (u.mode === 'battery' && G2 && batFrac <= 0) {
              // BBU 全坏：只剩 CBU 的十几秒；CBU 也不可用就立即掉电
              u.soc = 0;
              if (!cbuBad(u)) cb.charge = Math.max(0, cb.charge - (dt / CBU_HOLD) * Math.max(0.2, u.load / UPS_CAP));
              if (cbuBad(u) || cb.charge <= 0) { u.mode = 'dead'; this.log('impact', u.id, `${u.name} 输入中断，BBU 模组全部故障，${cbuBad(u) ? 'CBU 也不可用，没有备电' : 'CBU 放空'}，输出中断`); }
            } else if (u.mode === 'battery') {
              if (batFrac <= 0) u.soc = 0;
              else u.soc -= (dt / ((G2 ? BBU_AUTONOMY : BAT_AUTONOMY) * batFrac)) * Math.max(0.2, u.load / UPS_CAP);
              if (u.soc <= 0) { u.soc = 0; u.mode = 'dead'; this.log('impact', u.id, G2 ? `超节点 ${p} 直流电源 ${u.side} 的 BBU 放空，这一路输出中断` : batFrac <= 0 ? `${u.name} 输入中断，电池柜全部故障，没有备电，输出中断` : `${u.name} 电池耗尽，输出中断`); }
            }
          }
        }
        // 下一代的母线电压：CBU 不可用时显示尖峰时刻跌到的值（平均功率 × (1 + 尖峰) 的压降，假设）；输入中断的瞬间没有 CBU，跌到欠压线以下
        const sagged = G2 && u.sagT > 0, vNow = G2 && cbuBad(u) ? sagVolt(u.load, capOf(u)) : V_DC;
        if (G2) u.volt = sagged ? 560 + this.noise(20) : u.mode === 'online' ? vNow + this.noise(2) : u.mode === 'battery' ? vNow - 10 + this.noise(3) : u.mode === 'unstable' ? clamp(700 + 90 * Math.sin(t * 11) + this.noise(16), 500, 860) : 0;
        else u.volt = u.mode === 'online' ? 400 + this.noise(1.2)
          : u.mode === 'bypass' ? 400 + this.noise(4)
          : u.mode === 'battery' ? 397 + this.noise(1.5)
            : u.mode === 'unstable' ? clamp(352 + 46 * Math.sin(t * 11) + 22 * Math.sin(t * 23.7) + this.noise(8), 250, 430)
              : 0;
        const outOK = (u.mode === 'online' || u.mode === 'battery' || u.mode === 'bypass') && !sagged;
        // 母线槽故障：UPS 本身没坏，但这一路到不了机柜
        if (bw) { bw.live = outOK && !bw.fault; bw.status = bw.fault ? 'fault' : outOK ? 'ok' : 'off'; }
        u.feedOK = outOK && !(bw && bw.fault);
        u.status = u.fault ? 'fault' : u.mode === 'online' && partsOut(u) > 0 ? 'warn' : { online: 'ok', battery: 'warn', unstable: 'fault', fault: 'fault', dead: 'off' }[u.mode];
        bat.status = bat.cabsOut >= (G2 ? BBU_PACKS : BAT_CABS) ? 'fault' : u.mode === 'battery' ? 'warn' : u.mode === 'dead' ? 'off' : bat.cabsOut > 0 ? 'warn' : u.soc < 0.995 ? 'active' : 'ok';
        if (cb) cb.status = cb.fault ? 'fault' : u.mode === 'battery' && batFrac <= 0 ? 'warn' : cb.charge < 0.995 ? 'active' : 'ok';
      }

      // 供电与功率封顶：单路 UPS 容量不足以承载负载时，BMC 按比例限制 NPU 频率（按图纸的容量，单路带得动，正常不会触发）
      const feeds = pod.upss.filter((u) => u.feedOK);
      pod.feeds = feeds.length;
      for (const u of pod.upss) u.takeover = feeds.length === 1 && u.feedOK;   // 独自带起全部负载的那一路（3D 里高亮）
      let idle = 0, dyn = 0;
      // 下一代：每排机柜看自己这条支路。一排的两路都没电（母线段失电或固态断路器跳开），这一排掉电
      if (G2) for (const row of [0, 1]) pod.rowFeeds[row] = pod.upss.filter((u) => u.feedOK && !pod.scbs[u.side][row].open).length;
      for (const r of pod.racks) {
        r.powered = G2 ? pod.rowFeeds[r.row] > 0 && r.psuOut < PSU_MODS : feeds.length > 0 && !r.cut;   // 当前一代：漏液的那台柜关断支路后下电
        if (r.powered && !r.fault && !r.off) { idle += RACK_IDLE; dyn += RACK_DYN * r.util; }
      }
      for (const ic of pod.ics) { ic.powered = G2 ? pod.rowFeeds[ic.row] > 0 : feeds.length > 0; if (ic.powered && !ic.fault) idle += IC_POWER; }
      if (G2) for (const row of [0, 1]) {
        const n = pod.rowFeeds[row], ok = pod.upss.find((u) => u.feedOK && !pod.scbs[u.side][row].open), cut = pod.upss.find((u) => pod.scbs[u.side][row].open);
        this.edge(`row1_${p}_${row}`, n === 1 && feeds.length === 2,
          () => { ok.tk = this.t; this.hit('P-PSU', true); this.log('action', ok.id, `电源框切换：超节点 ${p} 第 ${row + 1} 排机柜的 ${cut.side} 路失电（固态断路器 ${pod.scbs[cut.side][row].short} 已经跳开），柜内 DC/DC 电源框切到 ${ok.side} 路，这一排 ${RACKS_PER_SN / 2} 台计算柜和 ${ICS_PER_SN / 2} 台互联柜不断电。直流电源 ${ok.side} 多带这一排的另一半负载`, { mech: 'P-PSU' }); },
          () => pod.rowFeeds[row] === 2 && this.log('recover', pod.scbs.A[row].id, `超节点 ${p} 第 ${row + 1} 排机柜恢复 A/B 双路供电`));
        this.edge(`row0_${p}_${row}`, n === 0 && feeds.length > 0,
          () => this.log('impact', pod.scbs.A[row].id, `超节点 ${p} 第 ${row + 1} 排机柜 A、B 两路都没有电：这一排 ${RACKS_PER_SN / 2} 台计算柜和 ${ICS_PER_SN / 2} 台互联柜掉电，${num((RACKS_PER_SN / 2) * NPU_PER_RACK)} 张 NPU 下电。另一排不受影响`),
          () => pod.rowFeeds[row] > 0 && this.log('recover', pod.scbs.A[row].id, `超节点 ${p} 第 ${row + 1} 排机柜恢复供电，重新上电`));
      }
      // 下一代：只剩一路而且这一路的 CBU 不可用时，负载尖峰直接落在母线上。尖峰时的电压不能低于欠压线，折成这一路能带的平均功率
      const uvU = G2 && feeds.length === 1 && cbuBad(feeds[0]) ? feeds[0] : null, uvLimit = uvU ? (capOf(uvU) * (1 - V_UV / V_DC)) / (DROOP * (1 + SPIKE)) : Infinity;
      const capacity = Math.min(feeds.reduce((a, u) => a + capOf(u), 0) * 0.95, uvLimit);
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
        () => { const fu = pod.upss.find((u) => u.fault) || SIDES.map((x) => pod.bws[x]).find((x) => x && x.fault); this.log('impact', fu ? fu.id : pod.racks[0].id, `超节点 ${p} A/B 两路都没有电，整个超节点掉电：${num(pod.racks.length * NPU_PER_RACK)} 张 NPU 全部下电。其他超节点各有自己的变压器和 UPS，不受影响`, fu ? { join: 'fault' } : null); },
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
      // 下一代：尖峰欠压。超过欠压线对应的功率后只能撑 UV_HOLD 秒，留给削峰限频把尖峰压下来；超时这一路欠压保护跳闸
      if (G2) {
        const uv = !!uvU && pod.load > uvLimit * 1.01;
        pod.uvT = uv ? pod.uvT + dt : 0;
        this.edge(`uv_${p}`, uv,
          () => { this.hit('P-CBU', false); this.log('impact', uvU.id, `负载尖峰时母线电压跌落：直流电源 ${uvU.side} 独自带超节点 ${p} 的全部负载，这一路侧柜的 CBU 不可用，训练负载的瞬时尖峰（比平均高 ${pct(SPIKE)}，假设）直接落在母线上，电压跌到约 ${Math.round(sagVolt(pod.load, capOf(uvU)))} V，低于欠压线 ${V_UV} V（假设）。欠压累计约 ${UV_HOLD} 秒（假设）这一路保护跳闸，整个超节点掉电${this.on('I-PCAP') ? '' : '。功率封顶已关闭，没有机制把尖峰压下来'}`, { mech: 'P-CBU', ok: false, title: '尖峰时母线欠压' }); },
          () => feeds.length === 1 && uvU && this.log('recover', feeds[0].id, `尖峰时的母线电压回到约 ${Math.round(sagVolt(pod.load, capOf(feeds[0])))} V，高于欠压线 ${V_UV} V`));
        if (uv && pod.uvT > UV_HOLD) {
          uvU.tripped = true; pod.uvT = 0;
          if (pod.capFreq < 0.999) this.hit('I-PCAP', false);
          this.log('impact', uvU.id, `800V 母线段 ${uvU.side} 欠压超时，保护跳闸：超节点 ${p} 最后一路也没有电`);
        }
      }
      // 功率封顶：检测到过载 → 延迟下发限频 → 按斜率压低 NPU 频率；余量恢复后观察一段时间再逐步放开
      // 事件挂在本 POD 最重要的那个训练任务所在的超节点上（故障过程跟着这个任务讲）
      const hero = () => pod.racks[0].id;
      if (!this.on('I-PCAP')) { pod.capFreq = 1; pod.capT = 0; pod.relT = 0; }
      else if (feeds.length) {
        if (need < pod.capFreq - 0.004) {
          pod.relT = 0; pod.capT += dt;
          if (pod.capFreq < 0.999 || pod.capT >= CAP_DETECT) {
            if (pod.capFreq >= 0.999) this.log('action', (pod.capAt = hero()), G2 ? `削峰限频启动：直流电源 ${feeds[0].side} 的母线在负载尖峰时欠压，功率封顶控制器向超节点 ${p} 的 ${num(pod.racks.length * NPU_PER_RACK)} 张 NPU 卡下发限频，把尖峰压到欠压线以上`
              : `功率封顶启动：UPS-${feeds[0].side} 过载，功率封顶控制器向超节点 ${p} 的 ${num(pod.racks.length * NPU_PER_RACK)} 张 NPU 卡下发限频，把 UPS-${feeds[0].side} 的负载压回额定容量以内`, { mech: 'I-PCAP', flow: 'run' });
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
        this.log('action', pod.capAt || pod.racks[0].id, G2 ? `削峰限频到位：超节点 ${p} 的 NPU 频率稳定在 ${pct(pod.capFreq)}，尖峰时直流电源 ${feeds[0].side} 的母线电压回到约 ${Math.round(sagVolt(pod.load, capOf(feeds[0])))} V，不再欠压`
          : `功率封顶到位：超节点 ${p} 的 NPU 频率稳定在 ${pct(pod.capFreq)}，UPS-${feeds[0].side} 负载率回到 ${pct(loadK)}，不再过载`, { mech: 'I-PCAP', flow: 'done' });
      }
      this.edge(`capoff_${p}`, pod.capFreq < 0.98 && feeds.length > 0, null,
        () => feeds.length > 0 && this.log('recover', pod.racks[0].id, G2 ? `削峰限频解除：超节点 ${p} ${feeds.length === 2 ? '双路供电已恢复' : '这一路的 CBU 已恢复或负载已经降下来'}，尖峰不再让母线欠压，NPU 恢复满频，这个超节点上的业务恢复正常速度`
          : `功率封顶解除：超节点 ${p} 负载降到单路 UPS 容量以内（${feeds.length === 1 ? `UPS-${feeds[0].side} 负载率 ${pct(loadK)}` : '双路供电已恢复'}），NPU 恢复满频，这个超节点上的业务恢复正常速度`, pod.migKey ? { join: pod.migKey } : null));
    }
    // POD 一级的汇总（一个 POD 4 个供电单元）：feeds 取最差的，live = 还有供电单元有电
    for (const p of PODS) { const pod = this.pods[p]; let mn = 2, mx = 0, cf = 1; for (const x of pod.sns) { mn = Math.min(mn, x.feeds); mx = Math.max(mx, x.feeds); cf = Math.min(cf, x.capFreq); } pod.feeds = mn; pod.feedsMax = mx; pod.capFreq = cf; }
  }

  // ---------------- 冷却 ----------------
  stepCooling(dt) {
    const c = this.comps, G1 = this.gen !== 'gen2', G2 = !G1;
    // 园区补水（当前一代）：中断后靠蓄水池，放空以后冷却塔失去蒸发补水，散热量降到 0（闭式 / 干工况不考虑）
    const water = c.water;
    if (water) {
      water.level = water.fault ? Math.max(0, water.level - dt / WATER_HOLD) : Math.min(1, water.level + dt / WATER_REFILL);
      water.status = water.fault ? 'fault' : water.level < 0.995 ? 'active' : 'ok';
      const left = water.level * WATER_HOLD;
      for (const h of [6, 1]) this.edge(`water_${h}h`, water.fault && left <= h * 3600 && left > 0, () => this.log('info', 'water', `补水仍然中断：蓄水池还能撑约 ${h} 小时（假设），放空以后全园区冷却塔的散热量降到 0`));
      this.edge('water_dry', water.level <= 0,
        () => this.log('impact', 'water', `蓄水池放空（补水中断已经 ${fmtReal(WATER_HOLD)}，假设）：全园区的冷却塔失去补水，散热量降到 0。各分区一次侧供水温度开始上升`),
        () => this.log('recover', 'water', '补水恢复，冷却塔恢复散热，蓄水池开始补水'));
    }
    const dry = !!water && water.level <= 0;

    let anyHot = false;
    const toBat = [], stop = { empty: [], off: [], fault: [] }, back = [], restarted = [], cooled = [];
    // 下一代：各分区同时发生的事（气温是全园区的，市电中断也是）攒起来，循环之后合并成一条日志
    const g2 = { sprayOn: [], noSpray: [], trimOn: {}, trimOff: [], noTrim: [], tesOn: [], tesOff: [], tesEmpty: [], tesNone: [] };
    const dryFracAt = (tin) => clamp(1 - (tin - DRY_DESIGN) / 10, 0, 1);
    for (const p of PODS) {
      const pod = this.pods[p];
      // 冷源的电。当前一代：冷却塔、水力模块水泵、TMU（和风墙，假设）接在本分区冷源 UPS 的输出上，分区中压失电时靠它的电池继续转；
      // 冷源 UPS 故障时转旁路（中压有电就不停，没有后备）。下一代：冷源直接跟着中压
      let powered = G2 ? c.mv.live : pod.mvLive, why = '';
      if (G1) {
        const cu = pod.cups, was = cu.mode;
        if (pod.mvLive) { cu.mode = cu.fault ? 'bypass' : 'online'; if (!cu.fault) cu.soc = Math.min(1, cu.soc + dt / BAT_RECHARGE); }
        else if (this.on('C-CUPS') && !cu.fault && cu.soc > 0) {
          cu.mode = 'battery'; cu.soc = Math.max(0, cu.soc - dt / COOL_UPS); powered = true;
          if (was !== 'battery') { cu.tk = this.t; toBat.push(p); }
        } else { cu.mode = 'dead'; why = cu.fault ? 'fault' : !this.on('C-CUPS') ? 'off' : 'empty'; }
        cu.status = cu.fault ? 'fault' : cu.mode === 'battery' ? 'warn' : cu.mode === 'dead' ? 'off' : cu.soc < 0.995 ? 'active' : 'ok';
      }
      if (!powered && pod.coolOn) stop[why || 'empty'].push(p);
      if (powered && !pod.coolOn) back.push(p);
      pod.coolOn = powered;
      if (!powered) { pod.coolBulk = true; pod.plantDown = true; }
      if (dry) pod.coolBulk = true;

      const heat = pod.power;
      let allRunning = true;
      const plantOn = powered;
      let required = Math.max(1, Math.ceil(heat / CH_CAP - 0.02));
      const plant = (units, startTime, label, powered = plantOn, auto = true) => {
        for (const u of units) if (u.fault) u.want = false;
        if (auto && units.filter((u) => u.want).length < required) {
          const sb = this.on('C-STANDBY') ? units.find((u) => !u.want && !u.fault) : null;
          // 备机这一次起动成不成：失败就把它记成故障，下一步再找别的备机；没有了就是制冷量不足
          const why = sb ? this.demandFail('C-STANDBY', sb.type) : null;
          if (why) this.inject(sb.id, modeOfType(sb.type, this.gen), { mech: 'C-STANDBY', demand: `${zoneName(p)} 备用${label} ${sb.short} 自动投入失败，没有起来。${why}` });
          else if (sb) { sb.want = true; sb.announce = true; sb.tk = this.t; this.hit('C-STANDBY', true); this.log('action', sb.id, `${zoneName(p)} 备用${label} ${sb.short} 自动投入（N+1 冗余）`, { mech: 'C-STANDBY' }); }
          else if (!this.on('C-STANDBY')) this.edge(`nosb_${p}_${label}`, true, () => this.log('impact', units[0].id, `${zoneName(p)} 备用${label}自动投入已关闭：制冷量不足`));
        }
        let running = 0;
        for (const u of units) {
          if (u.fault) u.mode = 'fault';
          else if (!powered) u.mode = u.want ? 'nopower' : 'standby';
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
      // 立管：一对退出时关断隔离阀，其余各对加大流量互带（带不带得动是假设的概率）。没带住的每一对让这个分区能带走的热量少 1/RISER_PAIRS；
      // 互带只够顶一对（假设）：已经有一对靠互带顶着，再坏的都算没带住
      let lostR = 0, heldR = 0;
      for (const rz of pod.risers) {
        if (rz.fault && rz.isoSeq !== rz.faultSeq) {
          rz.isoSeq = rz.faultSeq;
          const off = !this.on('C-RISER'), busy = pod.risers.some((x) => x !== rz && x.fault), why = off || busy ? null : this.demandFail('C-RISER');
          rz.absorbed = !off && !busy && !why;
          if (!off && !busy) this.hit('C-RISER', rz.absorbed);
          if (rz.absorbed) { rz.tk = this.t; this.log('action', rz.id, `立管隔离与互带：关断${rz.name}的隔离阀，其余 ${RISER_PAIRS - 1} 对立管加大流量，${zoneName(p)}能带走的热量不变（带得动是假设）。这一对等现场修；修好之前再坏一对就带不动了`, { mech: 'C-RISER' }); }
          else this.log('impact', rz.id, off ? `立管隔离与互带已关闭：${rz.name}退出，其余立管不加大流量，${zoneName(p)}能带走的热量少 1/${RISER_PAIRS}`
            : busy ? `${zoneName(p)}已经有一对立管退出、靠其余立管顶着，${rz.name}再退出就带不动了（互带只够顶一对，假设）：能带走的热量少 1/${RISER_PAIRS}`
              : `${rz.name}退出后其余立管没有带得动。${why}。${zoneName(p)}能带走的热量少 1/${RISER_PAIRS}`, off || busy ? null : { mech: 'C-RISER', ok: false, title: '立管没有带得动' });
        }
        if (!rz.fault) rz.absorbed = false;
        if (rz.fault) { if (rz.absorbed) heldR++; else lostR++; }
        rz.status = rz.fault ? 'fault' : 'ok';
      }
      pod.riserLost = lostR;
      const riserCap = lostR > 0 ? ((RISER_PAIRS - lostR) / RISER_PAIRS) * POD_PEAK : Infinity;
      this.edge(`riser_${p}`, lostR > 0, null, () => this.log('recover', pod.risers[0].id, `${zoneName(p)} 的立管恢复，能带走的热量回到设计值`));
      let nCH, nCT;
      if (G2) {
        // 空冷岛：干冷器留 1 台备用。干冷器的能力随进风温度下降：出水比进风高 8°C，供回水温差 10°C，设计点 DRY_DESIGN 时正好带满（都是假设）
        nCT = plant(pod.towers, CT_START, '冷却塔');
        // 绝热喷淋：气温超过设计点时投入，把进风温度降 SPRAY_GAIN。喷淋泵这一次起动可能失败
        const sp = pod.spray, hotDay = this.ambient > DRY_DESIGN;
        if (sp.fault) sp.mode = 'fault';
        else if (!hotDay || !this.on('C-SPRAY')) sp.mode = 'standby';
        else if (sp.mode !== 'running') {
          const why = this.demandFail('C-SPRAY');
          if (why) { this.inject(sp.id, 'SPRAY-hard', { mech: 'C-SPRAY', demand: `${zoneName(p)} 室外 ${this.ambient}°C，绝热喷淋该投入，喷淋泵没有起来。${why}` }); sp.mode = 'fault'; }
          else { sp.mode = 'running'; sp.tk = this.t; g2.sprayOn.push(p); }
        }
        const spraying = sp.mode === 'running' && powered;
        sp.status = sp.fault ? 'fault' : sp.mode === 'running' ? (powered ? 'active' : 'off') : 'standby';
        this.edge(`nospray_${p}`, hotDay && !spraying && powered, () => g2.noSpray.push(p));
        const dryFrac = dryFracAt(this.ambient - (spraying ? SPRAY_GAIN : 0)), needTrim = 1 - dryFrac;
        pod.dryFrac = dryFrac;
        // 补冷冷机：平时不开，干冷器（加喷淋）带不动时按缺口起动。每台这一次起动可能失败，失败的记成故障，由别的冷机顶上
        required = needTrim > 0 && this.on('C-TRIM') ? Math.min(N_CH - 1, Math.ceil((needTrim * heat) / TRIM_CAP - 0.02)) : 0;
        let nWant = 0;
        for (const u of pod.chillers) { if (u.fault) u.want = false; else if (u.want && nWant >= required) u.want = false; else if (u.want) nWant++; }
        for (const u of pod.chillers) {
          if (nWant >= required) break;
          if (u.fault || u.want) continue;
          const why = this.demandFail('C-TRIM');
          if (why) this.inject(u.id, 'TRIM-hard', { mech: 'C-TRIM', demand: `${zoneName(p)} 补冷冷机 ${u.short} 需要时起动失败。${why}` });
          else { u.want = true; u.announce = p === PODS[0]; u.tk = this.t; nWant++; g2.trimOn[p] = (g2.trimOn[p] || 0) + 1; }
        }
        this.edge(`trim_${p}`, required > 0, null, () => g2.trimOff.push(p));
        this.edge(`notrim_${p}`, needTrim > 0 && !this.on('C-TRIM'), () => g2.noTrim.push(p));
        this.edge(`trimshort_${p}`, required > 0 && nWant < required, () => this.log('impact', pod.chillers[0].id, `${zoneName(p)} 要 ${required} 台补冷冷机，能起的只有 ${nWant} 台：补冷量不够，差的部分靠蓄冷罐`));
        nCH = plant(pod.chillers, CH_START, '冷机', plantOn, false);
        // 水力模块的一次泵组：3 组 2 用 1 备（假设）。接在有 BBU 后备的直流母线上（假设），中压失电时不停
        const hmOn = pod.sns.some((x) => x.feeds > 0);
        required = N_HM - 1;
        const nHM = plant(pod.hms, HM_START, '一次泵组', hmOn);
        pod.nHM = nHM;
        this.edge(`hmshort_${p}`, hmOn && nHM < required && !pod.hms.some((u) => u.mode === 'starting'),
          () => this.log('impact', pod.hms[0].id, `${zoneName(p)} 只有 ${nHM} 组一次泵在转（需 ${required} 组）：一次侧流量不足，带不走的热量让供水温度上升；蓄冷罐放冷也要靠一次泵，帮不上`));
        // 冷源带得走多少：干冷器 + 补冷冷机；差的部分由蓄冷罐放冷补；再受一次泵流量限制
        // 超过设计点以后按“干冷器只能带负载的 dryFrac”算：在转的干冷器是按负载配的，备用的那台不另外多带（假设）
        const dryCap = dryFrac >= 1 ? nCT * CH_CAP : dryFrac * Math.min(heat, nCT * CH_CAP);
        const plantCap = Math.min(dryCap + nCH * TRIM_CAP, riserCap), pumpCap = nHM * HM_CAP, gap = Math.max(0, Math.min(heat, pumpCap) - plantCap);   // 立管少一对：空冷岛到水力模块这一段带得走的热量受限
        const tes = pod.tes, tesOK = this.on('C-TES') && !tes.fault;
        tes.out = gap > 0 && tesOK && tes.level > 0 ? gap : 0;
        if (tes.out > 0) tes.level = Math.max(0, tes.level - (dt / TES_HOLD) * (gap / POD_PEAK));
        else if (gap <= 0 && !tes.fault && powered) tes.level = Math.min(1, tes.level + dt / TES_RECHARGE);
        tes.status = tes.fault ? 'fault' : gap > 0 ? 'warn' : tes.level < 0.995 ? 'active' : 'ok';
        this.edge(`tes_${p}`, tes.out > 0, () => { tes.tk = this.t; g2.tesOn.push([p, gap, tes.level]); }, () => gap <= 0 && g2.tesOff.push(p));
        // 蓄冷罐放空（或没有蓄冷罐可用）以后供水温度上升：这两条日志已经说了，不再逐个分区报“制冷量不足”
        this.edge(`tesempty_${p}`, gap > 0 && tesOK && tes.level <= 0, () => { g2.tesEmpty.push(p); pod.coolBulk = true; });
        this.edge(`tesnone_${p}`, gap > 0 && !tesOK, () => { g2.tesNone.push(p); pod.coolBulk = true; });
        pod.capacity = Math.min(pumpCap, plantCap + tes.out);
        pod.tesOut = tes.out;
      } else {
        const needCT = required;
        required = Math.max(1, Math.ceil(heat / HM_CAP - 0.02));
        nCH = plant(pod.chillers, HM_START, '水力模块泵组');
        required = needCT;
        nCT = plant(pod.towers, CT_START, '冷却塔');
        pod.capacity = Math.min(nCH * HM_CAP, dry ? 0 : nCT * CH_CAP, riserCap);
      }
      pod.heat = heat; pod.nCH = nCH; pod.nCT = nCT;
      if (pod.capacity >= heat) pod.tfws += (T_FWS_SET - pod.tfws) * Math.min(1, dt / 60);
      else pod.tfws = Math.min(60, pod.tfws + ((heat - pod.capacity) / LOOP_C1) * dt);
      const hot = pod.tfws > 25.8;
      if (hot && pod.coolBulk) anyHot = true;
      this.edge(`tfws_${p}`, hot,
        () => !pod.coolBulk && this.log('impact', pod.chillers[0].id, `${zoneName(p)} 制冷量不足，一次侧供水温度开始上升`),
        () => !pod.coolBulk && this.log('recover', pod.chillers[0].id, `${zoneName(p)} 一次侧供水温度回落至 ${pod.tfws.toFixed(1)}°C，恢复正常`));
      const spare = G2 ? Math.min(pod.towers.filter((u) => !u.fault && !u.want).length, pod.hms.filter((u) => !u.fault && !u.want).length) : Math.min(pod.chillers.filter((u) => !u.fault && !u.want).length, pod.towers.filter((u) => !u.fault && !u.want).length);
      pod.coolRed = pod.capacity < heat ? '不足' : spare > 0 && !(G2 && pod.tesOut > 0) ? 'N+1' : 'N';
      if (pod.plantDown && powered && allRunning) { pod.plantDown = false; restarted.push(p); }
      if (pod.coolBulk && powered && !dry && allRunning && !hot) { pod.coolBulk = false; cooled.push(p); }

      // 风墙（当前一代）：4 台 3 用 1 备（假设），带机房里的风冷热量。不够时送风温度按一阶模型上升；冷冻水温度升高时送风温度跟着升
      if (G1) {
        const fws = pod.fws;
        for (const f of fws) if (f.fault) f.want = false;
        if (fws.filter((f) => f.want).length < FW_NEED) {
          const sb = fws.find((f) => !f.want && !f.fault);
          const why = sb && this.on('C-FW') ? this.demandFail('C-FW') : null;
          if (why) this.inject(sb.id, 'FANWALL-hard', { mech: 'C-FW', demand: `${zoneName(p)} 备用风墙 ${sb.short} 自动投入失败，没有起来。${why}` });
          else if (sb && this.on('C-FW')) { sb.want = true; sb.tk = this.t; this.hit('C-FW', true); this.log('action', sb.id, `${zoneName(p)} 备用风墙 ${sb.short} 自动投入（${N_FW} 台 ${FW_NEED} 用 1 备，假设），送风温度不变`, { mech: 'C-FW' }); }
          else if (sb) this.edge(`nofw_${p}`, true, () => this.log('impact', sb.id, `${zoneName(p)} 风墙备机自动投入已关闭：只有 ${fws.filter((f) => f.want).length} 台风墙在转，风量不够，机房送风温度开始上升`));
          else this.edge(`fwshort_${p}`, true, () => this.log('impact', fws[0].id, `${zoneName(p)} 只剩 ${fws.filter((f) => f.want).length} 台风墙，没有备机可投，风量不够，机房送风温度开始上升`));
        } else { this.edges[`nofw_${p}`] = false; this.edges[`fwshort_${p}`] = false; }
        let run = 0;
        for (const f of fws) {
          f.mode = f.fault ? 'fault' : !f.want ? 'standby' : powered ? 'running' : 'nopower';
          if (f.mode === 'running') run++;
          f.status = { running: 'ok', standby: 'standby', fault: 'fault', nopower: 'off' }[f.mode];
        }
        const target = Math.min(55, T_AIR_SET + (pod.tfws - T_FWS_SET) + (1 - Math.min(1, run / FW_NEED)) * AIR_RISE);
        pod.tair += (target - pod.tair) * Math.min(1, dt / AIR_TAU);
        this.edge(`tair_${p}`, pod.tair > T_AIR_WARN,
          () => this.log('impact', fws[0].id, `${zoneName(p)} 机房送风温度超过 ${T_AIR_WARN}°C（此刻 ${pod.tair.toFixed(1)}°C），高温告警。超过 ${T_AIR_CAP}°C 这个分区的机柜要限频`),
          () => this.log('recover', fws[0].id, `${zoneName(p)} 机房送风温度回落到 ${pod.tair.toFixed(1)}°C，告警解除`));
        // 送风温度过高：这个分区的机柜限频（属于过温降频，关掉“过温降频”就不限）
        const capWant = this.on('I-THERM') && (pod.tair > T_AIR_CAP || (pod.airCap < 1 && pod.tair > T_AIR_CAP - 2));
        pod.airCap = capWant ? AIR_CAP_FREQ : 1;
        this.edge(`aircap_${p}`, capWant,
          () => { this.hit('I-THERM', true); this.log('action', pod.racks[0].id, `${zoneName(p)} 机房送风温度超过 ${T_AIR_CAP}°C：这个分区的 ${pod.racks.length} 个计算柜限频到 ${pct(AIR_CAP_FREQ)}（假设），减少发热`, { mech: 'I-THERM', title: '送风温度过高，限频' }); },
          () => this.log('recover', pod.racks[0].id, `${zoneName(p)} 机房送风温度回落，机柜限频解除`));
      }

      for (const sn of pod.sns) {
        const cdu = sn.cdu, pumps = sn.pumps, N = pumps.length, need = N - 1, base = need / N;   // N 台里 N-1 台就够：平时都转，各出 1/N 的流量
        // 下一代的 TMU：控制器和供电有冗余，故障时多数情况由备用路接管，流量只短暂下降（接住的比例是厂商口径，没有验证）
        if (G2 && cdu.fault && cdu.tmuSeq !== cdu.faultSeq) {
          cdu.tmuSeq = cdu.faultSeq;
          const off = !this.on('C-TMU2N'), why = off ? null : this.demandFail('C-TMU2N');
          cdu.absorbed = !off && !why; cdu.dipT = cdu.absorbed ? MECH['C-TMU2N'].real : 0;
          if (!off) this.hit('C-TMU2N', cdu.absorbed);
          if (cdu.absorbed) { cdu.tk = this.t; this.log('action', cdu.id, `TMU 冗余接管：${cdu.name} 的备用控制器和另一路供电约 ${MECH['C-TMU2N'].real} 秒内接管，二次侧流量短暂下降后恢复。故障的那一路等更换，这之前没有冗余`, { mech: 'C-TMU2N' }); }
          else this.log('impact', cdu.id, off ? `TMU 冗余接管已关闭：${cdu.name} 停止工作，二次侧断流` : `${cdu.name} 的冗余没有接住。${why}。二次侧断流`, off ? null : { mech: 'C-TMU2N', ok: false, title: 'TMU 冗余没有接住' });
        }
        if (!cdu.fault) cdu.absorbed = false;
        if (cdu.dipT > 0) cdu.dipT -= dt;
        // 下一代的二次侧环路：漏液时 TMU 从补液箱不停机补液；补液关掉或补液箱放空后液位下降，到保护线 TMU 停泵
        const sec = sn.sec;
        if (G1) {
          // 当前一代：一台计算柜的支路漏液。柜底漏液传感器告警后关断这台柜的支路阀并把它下电（检测时间是假设，开着就按检出算，不抽样）；
          // 检测和关断关掉时漏点没人处理，环路液位持续下降，到保护线 TMU 停泵，整个超节点断流
          if (sec.fault && sec.leakSeq !== sec.faultSeq) { sec.leakSeq = sec.faultSeq; sec.leak = sn.racks[(sec.faultSeq - 1) % sn.racks.length]; sec.cut = false; sec.detT = 0; }
          const lk = sec.leak;
          if (sec.fault && !sec.cut) {
            if (this.on('C-LEAK')) {
              sec.detT += dt;
              if (sec.detT >= MECH['C-LEAK'].real) {
                sec.cut = true; lk.cut = true; sec.tk = this.t; this.hit('C-LEAK', true);
                this.log('action', lk.id, `漏液检测与分支关断：${lk.name} 柜底的漏液传感器告警，关断这台柜的二次侧支路阀，这台柜下电退出（从漏液到关断约 ${MECH['C-LEAK'].real} 秒，假设）。漏点被隔离，超节点 ${sn.id} 其余 ${sn.racks.length - 1} 台计算柜的流量不变；这台柜等现场换接头`, { mech: 'C-LEAK' });
              }
            } else sec.detT = 0;
            sec.level = Math.max(0, sec.level - dt / SEC_HOLD);
          } else if (!sec.fault || sec.cut) sec.level = Math.min(1, sec.level + dt / 60);
          if (!sec.fault && lk) { this.log('recover', lk.id, `${lk.name} 的漏点已经修好：${lk.cut ? '支路阀打开，重新上电' : '不再漏液'}`); lk.cut = false; sec.leak = null; sec.cut = false; }
          if (sec.level <= 0) sec.dry = true; else if (sec.level >= 1 && (!sec.fault || sec.cut)) sec.dry = false;
          this.edge(`noleak_${sn.id}`, sec.fault && !sec.cut && !this.on('C-LEAK'), () => this.log('impact', sec.id, `漏液检测与分支关断已关闭：${lk.name} 在漏液，没有传感器告警，也没有关断支路。超节点 ${sn.id} 二次侧液位持续下降，约 ${fmtReal(SEC_HOLD)}（假设）到保护线`));
          this.edge(`secdry_${sn.id}`, !!sec.dry,
            () => this.log('impact', sec.id, `超节点 ${sn.id} 二次侧液位降到保护线：${cdu.name} 停泵保护（防止泵吸空），整个超节点二次侧断流`),
            () => this.log('recover', sec.id, `超节点 ${sn.id} 二次侧补液完成，${cdu.name} 重新启动`));
          sec.status = sec.fault ? 'fault' : sec.level < 0.995 ? 'active' : 'ok';
        } else if (sec) {
          const refill = sec.fault && this.on('C-REFILL') && sec.reserve > 0;
          if (refill) sec.reserve = Math.max(0, sec.reserve - dt / REFILL_HOLD);
          else if (sec.fault) sec.level = Math.max(0, sec.level - dt / SEC_HOLD);
          else { sec.level = Math.min(1, sec.level + dt / 60); sec.reserve = Math.min(1, sec.reserve + dt / 600); }
          if (sec.level <= 0) sec.dry = true; else if (!sec.fault && sec.level >= 1) sec.dry = false;
          this.edge(`refill_${sn.id}`, refill, () => { sec.tk = this.t; this.hit('C-REFILL', true); this.log('action', sec.id, `TMU 不停机补液：${cdu.name} 检测到二次侧液位下降，从补液箱补液，液位保持，流量不变。补液箱够补约 ${fmtReal(REFILL_HOLD)}（假设），要在这之前找到漏点修好`, { mech: 'C-REFILL' }); });
          this.edge(`refill1h_${sn.id}`, refill && sec.reserve * REFILL_HOLD <= 3600, () => this.log('info', sec.id, `超节点 ${sn.id} 二次侧还在漏：补液箱还能撑约 1 小时（假设），放空以后液位约 ${fmtReal(SEC_HOLD)}降到保护线`));
          this.edge(`refill0_${sn.id}`, sec.fault && this.on('C-REFILL') && sec.reserve <= 0, () => { this.hit('C-REFILL', false); this.log('impact', sec.id, `补液箱放空（漏液已经 ${fmtReal(REFILL_HOLD)}，假设）：超节点 ${sn.id} 二次侧液位开始下降，约 ${fmtReal(SEC_HOLD)}（假设）到保护线`, { mech: 'C-REFILL', ok: false, title: '补液箱放空' }); });
          this.edge(`norefill_${sn.id}`, sec.fault && !this.on('C-REFILL'), () => this.log('impact', sec.id, `TMU 不停机补液已关闭：超节点 ${sn.id} 二次侧液位持续下降，约 ${fmtReal(SEC_HOLD)}（假设）到保护线`));
          this.edge(`secdry_${sn.id}`, !!sec.dry,
            () => this.log('impact', sec.id, `超节点 ${sn.id} 二次侧液位降到保护线：${cdu.name} 停泵保护（防止泵吸空），二次侧断流`),
            () => this.log('recover', sec.id, `超节点 ${sn.id} 二次侧环路补液完成，${cdu.name} 重新启动`));
          sec.status = sec.fault ? 'fault' : sec.level < 0.995 ? 'active' : 'ok';
        }
        const cduDead = (cdu.fault && !(G2 && cdu.absorbed)) || !!(sec && sec.dry), noPower = G1 ? !powered : sn.feeds === 0;   // 当前一代的 TMU 接在冷源 UPS 上，冷源没电它也停；下一代接在直流母线上（假设）
        let okN = 0, sum = 0, first = null;
        for (const a of pumps) if (!a.fault) okN++;
        for (const a of pumps) {
          let target = base;
          if (a.fault || cduDead || noPower) { target = 0; a.boost = 0; a.boosted = false; }
          else if (okN < N) {
            a.boost += dt;
            if (a.boost >= PUMP_DETECT && this.on('C-PUMP')) {
              target = 1;
              if (!a.boosted) { a.boosted = true; a.tk = this.t; first ||= a; }
            }
          } else { a.boost = 0; a.boosted = false; }
          a.speed += clamp(target - a.speed, -dt * 0.6, dt * 0.35);
          a.status = a.fault ? 'fault' : cduDead || noPower ? 'off' : a.boosted ? 'active' : 'ok';
          sum += a.speed;
        }
        if (first) {
          this.hit('C-PUMP', okN >= need);
          this.log('action', first.id, G2 ? `${cdu.name}：检测到 ${pumps.filter((a) => a.fault).map((a) => a.short).join('、')} 停转，${first.short} 升到满速接管（两台泵 1 用 1 备，假设），二次侧流量回到正常`
            : `${cdu.name}：检测到 ${pumps.filter((a) => a.fault).map((a) => a.short).join('、')} 停转，其余 ${okN} 台升速接管${okN >= need ? `（${N} 台 ${need} 用 1 备），二次侧流量回到正常` : `；升到满速也只有 ${pct(okN / need)} 的流量，流量不足`}`, { mech: 'C-PUMP', ok: okN >= need ? undefined : false });
        }
        this.edge(`tmu2_${sn.id}`, okN < need && !cduDead,
          () => this.log('impact', cdu.id, G2 ? `${cdu.name} 的两台循环泵都停了：二次侧断流，超节点 ${sn.id} 的机柜温度上升` : `${cdu.name} 只剩 ${okN} 台 TMU 能转（需 ${need} 台）：二次侧流量不足，超节点 ${sn.id} 的机柜温度上升`));
        this.edge(`nopump_${sn.id}`, okN < N && okN >= need && !this.on('C-PUMP') && !cduDead,
          () => this.log('impact', cdu.id, `${G2 ? 'TMU 泵' : 'TMU '}升速接管已关闭：${cdu.name} 坏了 ${N - okN} 台${G2 ? '泵' : ''}，其余不升速，二次侧流量降到 ${pct((okN * base) / need)}`));
        const target = cduDead || noPower ? 0.05 : cdu.dipT > 0 ? 0.6 : clamp(sum / need, 0.05, 1);
        cdu.flow += (target - cdu.flow) * Math.min(1, dt / 0.6);
        cdu.status = cdu.fault ? 'fault' : noPower ? 'off' : cdu.flow < 0.9 ? 'warn' : 'ok';
        // 冷源整体没电时不逐个超节点报（已经有一条合并的）
        if (cdu.flow < 0.8 && !cdu.lowFlow && !noPower) { cdu.lowFlow = true; this.log('impact', cdu.id, `${cdu.name} ${cduDead ? '二次侧断流' : '二次侧流量下降'}，超节点 ${sn.id} 冷板散热能力下降`); }
        else if (cdu.flow >= 0.8 && cdu.lowFlow) { cdu.lowFlow = false; this.log('recover', cdu.id, `${cdu.name} 二次侧流量恢复`); }
      }
    }
    if (G2) {
      const z1 = (ids) => this.pods[ids[0]];
      if (g2.sprayOn.length) { this.hit('C-SPRAY', true); this.log('action', z1(g2.sprayOn).spray.id, `绝热喷淋投入：室外 ${this.ambient}°C，超过空冷岛的设计点 ${DRY_DESIGN}°C（假设），${zonesText(g2.sprayOn)}的喷淋泵起动，把干冷器的进风温度降低约 ${SPRAY_GAIN}°C（假设）。干冷器能带 ${pct(dryFracAt(this.ambient - SPRAY_GAIN))} 的负载${dryFracAt(this.ambient - SPRAY_GAIN) < 1 ? '，其余要靠补冷冷机' : ''}`, { mech: 'C-SPRAY' }); }
      if (g2.noSpray.length) {
        const off = !this.on('C-SPRAY');
        if (!off) this.hit('C-SPRAY', false);
        this.log('impact', z1(g2.noSpray).spray.id, `${off ? '绝热喷淋已关闭' : '喷淋投不上'}：室外 ${this.ambient}°C，${zonesText(g2.noSpray)}的干冷器没有喷淋给进风降温，只能带 ${pct(dryFracAt(this.ambient))} 的负载，其余要靠补冷冷机`, off ? null : { mech: 'C-SPRAY', ok: false, title: '没有喷淋' });
      }
      const trimZ = Object.keys(g2.trimOn);
      if (trimZ.length) {
        const z = z1(trimZ); this.hit('C-TRIM', true);
        this.log('action', z.chillers.find((u) => u.want).id, `补冷冷机起动：干冷器只能带 ${pct(z.dryFrac)} 的负载，${zonesText(trimZ)}按缺口起动补冷冷机（${zoneName(trimZ[0])} ${g2.trimOn[trimZ[0]]} 台），起动约 ${fmtReal(CH_START)}（假设），这段时间差的部分靠蓄冷罐`, { mech: 'C-TRIM', flow: 'run' });
      }
      if (g2.trimOff.length) this.log('recover', z1(g2.trimOff).chillers[0].id, `${zonesText(g2.trimOff)}干冷器带得动全部负载，补冷冷机退出`);
      if (g2.noTrim.length) this.log('impact', z1(g2.noTrim).chillers[0].id, `补冷冷机按需起动已关闭：${zonesText(g2.noTrim)}干冷器带不动的部分没有冷机补，只能靠蓄冷罐`);
      if (g2.tesOn.length) {
        const [p0, gap, level] = g2.tesOn[0], ids = g2.tesOn.map((x) => x[0]);
        this.hit('C-TES', true);
        this.log('action', this.pods[p0].tes.id, `蓄冷罐放冷：${zonesText(ids)}冷源带不走的热量（${zoneName(p0)}约 ${(gap / 1000).toFixed(1)} MW）由蓄冷罐补上，一次侧供水温度不变。按这个缺口还能放约 ${fmtReal(Math.round((level * TES_HOLD * POD_PEAK) / gap / 10) * 10)}（满罐按设计负载 ${fmtReal(TES_HOLD)}，假设）`, { mech: 'C-TES' });
      }
      if (g2.tesOff.length) this.log('recover', z1(g2.tesOff).tes.id, `${zonesText(g2.tesOff)}冷源带得动全部负载，蓄冷罐停止放冷，开始回充（约 ${fmtReal(TES_RECHARGE)}充满，假设）`);
      if (g2.tesEmpty.length) {
        // 各分区负载不一样，放空的时刻前后差几分钟：第一个分区讲一步，后面的只进“全部事件”
        const first = !PODS.some((p) => !g2.tesEmpty.includes(p) && this.edges[`tesempty_${p}`]);
        if (first) this.hit('C-TES', false);
        this.log('impact', z1(g2.tesEmpty).tes.id, `蓄冷罐放空：${zonesText(g2.tesEmpty)}只剩管路里的水，一次侧供水温度开始上升（满载约 3 分钟升 20°C，假设）`, first ? { mech: 'C-TES', ok: false, title: '蓄冷罐放空' } : { hide: true });
      }
      if (g2.tesNone.length) { const z = z1(g2.tesNone); this.log('impact', z.tes.id, `${z.tes.fault ? '蓄冷罐故障退出' : '蓄冷罐放冷已关闭（旁通）'}：${zonesText(g2.tesNone)}冷源带不走的热量没有缓冲，只靠管路里的水，一次侧供水温度立即上升`); }
    }
    // 分区一级的事件合并成一条（市电中断时所有分区同时发生）
    const at = (ids) => (G1 ? this.pods[ids[0]].cups.id : 'ch_1_1');
    if (toBat.length) { this.hit('C-CUPS', true); this.log('action', at(toBat), `冷源由 UPS 供电：${zonesText(toBat)}中压失电，冷却塔、水力模块的水泵和 TMU 接在冷源 UPS 的输出上，不停机，供水温度不变。冷源 UPS 的电池能撑 ${fmtReal(COOL_UPS)}（假设）`, { mech: 'C-CUPS' }); }
    if (stop.empty.length) this.log('impact', at(stop.empty), G1 ? `冷源 UPS 的电池放空，${zonesText(stop.empty)}的冷却塔、水泵和 TMU 停机。没有蓄冷罐，只靠管路里的水，供水温度很快上升；TMU 停转后二次侧断流，机柜温度上升得更快` : '中压失电，各分区的干冷器、喷淋和补冷冷机停机。一次泵和 TMU 接在有 BBU 后备的直流母线上（假设），继续转', G1 ? { mech: 'C-CUPS', ok: false, title: '冷源 UPS 放空' } : null);
    if (stop.off.length) this.log('impact', at(stop.off), `冷源接 UPS 已关闭：${zonesText(stop.off)}中压一失电，冷却塔、水泵和 TMU 立即停机，二次侧断流，机柜温度上升`);
    if (stop.fault.length) { this.hit('C-CUPS', false); this.log('impact', at(stop.fault), `${zonesText(stop.fault)}的冷源 UPS 有故障，中压失电后没有后备：冷却塔、水泵和 TMU 立即停机，二次侧断流，机柜温度上升`, { mech: 'C-CUPS', ok: false, title: '冷源没有后备' }); }
    if (back.length) this.log('action', at(back), G1 ? `${zonesText(back)}冷源恢复供电，水泵、冷却塔和 TMU 重新启动` : '中压恢复带电，干冷器重新启动');
    if (restarted.length) this.log('recover', at(restarted), G1 ? `${zonesText(restarted)}水泵和冷却塔启动完成，恢复制冷` : '各分区干冷器启动完成，恢复散热');
    this.edge('tfws_bulk', anyHot,
      () => this.log('impact', G1 ? PODS.map((p) => this.pods[p]).find((z) => z.coolBulk).chillers[0].id : 'ch_1_1', G1 ? `冷源停止散热，${zonesText(PODS.filter((p) => this.pods[p].coolBulk))}一次侧供水温度上升` : `冷源带不走全部热量，蓄冷罐也补不上，${zonesText(PODS.filter((p) => this.pods[p].coolBulk))}一次侧供水温度上升`),
      () => this.log('recover', 'ch_1_1', '一次侧供水温度回落至设定值'));
  }

  // ---------------- 机柜 / NPU / 超节点 ----------------
  stepRacks(dt) {
    let itPower = 0;
    const thermOn = this.on('I-THERM');
    for (const p of PODS) {
      const pod = this.pods[p];
      let podPower = 0;
      for (const sn of pod.sns) {
        const cdu = sn.cdu;
        for (const r of sn.racks) {
          const alive = r.powered && !r.fault && !r.off;
          // 过温降频关掉时不降频：温度一路升到下电线，直接保护下电
          const thermal = thermOn && r.temp > T_THROTTLE ? clamp(1 - ((r.temp - T_THROTTLE) / 12) * 0.7, 0.3, 1) : 1;
          // 下一代：柜内 DC/DC 电源框坏了不止一个模块（备用的已经用掉），这一柜按剩下的模块数限频
          const psu = r.psuOut > 1 ? (PSU_MODS - r.psuOut) / (PSU_MODS - 1) : 1;
          r.limit = alive ? Math.min(sn.capFreq, thermal, pod.airCap, psu) : 0;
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
          r.status = r.fault ? 'fault' : !r.powered || r.off ? 'off' : seen || r.limit < 0.97 || r.psuOut > 0 ? 'warn' : r.util < 0.05 ? 'standby' : 'ok';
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
          () => { this.hit('I-THERM', true); this.log('impact', rs[3].id, `超节点 ${sn.id} NPU 结温超过 ${T_THROTTLE}°C，触发过温降频`, { mech: 'I-THERM' }); },
          () => ok.length && this.log('recover', rs[3].id, `超节点 ${sn.id} NPU 温度回落，过温降频解除`));
        this.edge(`off_${sn.id}`, rs.every((r) => r.off || r.fault),
          () => this.log('action', rs[3].id, `超节点 ${sn.id} 过温保护动作：${thermOn ? '' : '过温降频已关闭，温度直接升到下电线，'}NPU 结温达到 ${T_SHUTDOWN}°C，机柜下电，避免硬件损坏`, { story: '过温保护下电', cls: 'protect' }),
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
    let coolP = 0, minFeeds = 2, nMin = 0, worstCool = 2, nCool = 0, podOk = 0, hotSn = 0, hotAir = 0, capped = 0, redundant = true;
    // 分区里当前一代新增的设施部件（进线、母线段、母联、母线槽、电池柜、冷源 UPS、风墙）：有没有不在正常状态的。母联合上算降级（冗余已经用掉）
    const degraded = (x) => x.status === 'fault' || x.status === 'off' || x.status === 'warn' || x.closed;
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
        || pod.sns.some((s) => s.cdu.status !== 'ok' || s.pumps.some((x) => x.status !== 'ok') || s.icUp < ICS_PER_SN)
        || pod.facil.some(degraded) || pod.tair > T_AIR_WARN;
      const snBad = pod.sns.some((s) => s.healthy < RACKS_PER_SN || s.freq < 0.97 || s.temp > T_THROTTLE || s.iso.size > 0 || s.racks.some((r) => r.uf.some((x) => x.mode.type === 'hard' || x.detected)));
      pod.health = pod.feeds === 0 || pod.sns.some((s) => s.healthy === 0 || s.icUp === 0) ? 'fault'
        : pod.feeds < 2 || pod.coolRed !== 'N+1' || faulty || snBad || pod.stoState !== 'ok' || pod.ctl !== 'ok' || pod.mgmts.some((m) => m.fault) ? 'warn' : 'ok';
      if (pod.health === 'ok') podOk++;
      if (pod.capFreq < 0.98) capped++;
      hotSn += pod.sns.filter((s) => s.temp > T_THROTTLE).length;
      if (pod.tair > T_AIR_WARN) hotAir++;
      if (pod.feeds < 2 || pod.coolRed !== 'N+1' || pod.tfws > 25.8 || pod.facil.some(degraded) || pod.tair > T_AIR_WARN || pod.upss.some((u) => u.mode !== 'online') || pod.stoState !== 'ok' || pod.mgmts.some((m) => m.fault) || pod.sns.some((s) => s.iso.size > 0)) redundant = false;
    }
    k.pue = (this.itPower * 1.035 + coolP) / Math.max(1, this.itPower);
    k.sla = this.jobs.reduce((s, j) => s + Math.min(1, j.thr), 0) / this.jobs.length;
    k.powerRed = ['失电', 'N', '2N'][minFeeds] + (minFeeds < 2 ? ` ×${nMin}` : '');
    k.powerSt = ['fault', 'warn', 'ok'][minFeeds];
    k.coolRed = ['不足', 'N', 'N+1'][worstCool] + (worstCool < 2 ? ` ×${nCool}` : '');
    k.coolSt = ['fault', 'warn', 'ok'][worstCool];
    k.podOk = podOk;
    k.spare = this.on('R-SPARE') ? this.snList.filter((s) => !s.job && s.healthy === RACKS_PER_SN && s.icUp > 0 && s.temp < T_THROTTLE && s.feeds > 0).length : 0;
    k.spareAll = this.snList.length - this.jobs.length;
    k.alarms = Object.values(c).filter((x) => x.status === 'fault').length + this.unitFaults.filter((x) => !x.cleared && x.kind !== 'rack' && (x.mode.type === 'hard' || x.detected)).length
      + this.jobs.filter((j) => j.status === 'warn' || j.status === 'fault').length + capped + hotSn + hotAir;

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
        const anyFault = Object.values(c).some((x) => x.fault || partsOut(x) > 0 || (x.devs && x.devs.some(Boolean))) || this.unitFaults.some((x) => !x.cleared) || this.jobs.some((j) => j.inc || j.dirty);
        // 处置完成（contained）：业务都正常、各项冗余动作都已到位并稳定 3 秒。故障件此时只是被隔离，系统在降级冗余下运行，等待更换
        const settled = !impacted.length && c.mv.live && !(this.gen === 'gen2' && PODS.some((p) => this.pods[p].tesOut > 0 || this.pods[p].sns.some((x) => x.sec.fault && x.sec.level < 1))) && !this.upss.some((u) => u.mode === 'unstable' || u.mode === 'battery') && !this.gens.some((g) => g.mode === 'starting')
          && !PODS.some((p) => { const pod = this.pods[p]; return pod.tfws > 26.5 || pod.tair > T_AIR_WARN || pod.ctl === 'switch' || pod.mvGroups.some((g) => g.tie.armed) || pod.sns.some((x) => x.ovl > 0 || (x.feeds > 0 && x.capT > 0)); });
        ep.calm = settled ? (ep.calm || 0) + dt : 0;
        if (!settled && ep.state === 'contained') ep.state = 'ongoing';
        if (!anyFault && redundant && !impacted.length && c.mv.source === 'utility' && k.alarms === 0 && !(this.gen === 'gen2' && this.ambient > DRY_DESIGN)) {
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
      for (const p of PODS) { put('tfws_' + p, this.pods[p].tfws); put('pw_' + p, this.pods[p].power / 1000); put('tair_' + p, this.pods[p].tair); }
      for (const sn of this.snList) {
        put('freq_' + sn.id, sn.freq * 100);
        put('temp_' + sn.id, sn.temp);
        put('flow_' + sn.id, sn.cdu.flow * 100);
      }
      for (const j of this.jobs) { put('thr_' + j.id, j.thr * 100); if (j.kind === 'train') { put('loss_' + j.id, j.loss + (this.noiseRng.next() - 0.5) * 0.05); put('step_' + j.id, j.step); put('ideal_' + j.id, j.ideal); put('prog_' + j.id, j.hw); put('stime_' + j.id, j.state === 'running' ? j.stime * (1 + (this.noiseRng.next() - 0.5) * 0.024) : NaN); put('ph_' + j.id, j.phase || 0); } else { put('lat_' + j.id, j.latency); put('err_' + j.id, j.errRate * 100); } }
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
    if (String(id).includes('/')) { const u = this.describeUnit(id); if (u) return u; id = String(id).split('/')[0]; }   // 互联柜里的单台互联设备没有单独的详情：给所在互联柜的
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
          ['负载', `${(u.load / 1000).toFixed(2)} MW（${pct(u.load / UPS_CAP)}）`], ['容量', this.gen === 'gen2' ? '3 MW' : `${UPS_PER_SIDE} 台 600kVA 并联${u.modsOut ? `，${u.modsOut} 台退出，剩 ${num(capOf(u))} kW` : ''}`], [this.gen === 'gen2' ? 'BBU 电量' : '电池 SOC', pct(u.soc)], ['供电范围', `超节点 ${u.sn} · ${u.side} 路`]);
        if (this.gen !== 'gen2') { const b = this.comps[u.bat]; rows.push(['电池柜', `${BAT_CABS - b.cabsOut} / ${BAT_CABS} 可用，满载备电约 ${fmtReal(Math.round((BAT_AUTONOMY * (BAT_CABS - b.cabsOut)) / BAT_CABS))}（假设）`]); }
        if (this.gen === 'gen2') {
          const b = this.comps[u.bat], cb = this.comps[u.cbu];
          rows[0][1] = { online: '市电供电（800V 直流）', battery: 'CBU / BBU 放电', fault: u.busTrip ? '整段母线已切除（支路短路没有切掉）' : MODE_TEXT.fault }[u.mode] || MODE_TEXT[u.mode];
          rows.push(['BBU 模组', `${BBU_PACKS - b.cabsOut} / ${BBU_PACKS} 可用，满载备电约 ${fmtReal(Math.round((BBU_AUTONOMY * (BBU_PACKS - b.cabsOut)) / BBU_PACKS))}（假设）`], ['CBU', cb.fault ? '故障' : !this.on('P-CBU') ? '已关闭' : `可用，电量 ${pct(cb.charge)}`],
            ['支路固态断路器', sn.scbs[u.side].map((x) => `${x.short} ${x.open ? '分闸' : '合闸'}`).join(' · ')]);
        }
        break;
      case 'cbu': rows.push(['状态', c.fault ? '容量衰减失效' : !this.on('P-CBU') ? '已关闭' : '可用'], ['电量', pct(c.charge)], ['作用', '输入中断的瞬间顶住母线；吸收负载尖峰'], ['尖峰时母线电压', `${Math.round(this.comps[c.ups].volt)} V（欠压线 ${V_UV} V，假设）`], ['所属', `超节点 ${c.sn} · ${c.side} 路侧柜`]); break;
      case 'scb': rows.push(['位置', c.open ? '分闸' : '合闸'], ['状态', c.fault ? (c.fmode === 'DCSHORT-hard' ? (c.open ? '支路短路，已切除' : '支路短路，没有切除（上一级已切掉整段母线）') : '误跳') : '正常'], ['带的负载', `超节点 ${c.sn} 第 ${c.row + 1} 排机柜的 ${c.side} 路`], ['这一排还有几路', `${sn.rowFeeds[c.row]} 路`]); break;
      case 'spray': rows.push(['运行模式', c.fault ? '故障' : c.mode === 'running' ? '喷淋中' : '备用（气温不高，不开）'], ['室外气温', `${this.ambient} °C（设计点 ${DRY_DESIGN} °C，假设）`], ['进风降温', `约 ${SPRAY_GAIN} °C（假设）`], ['干冷器能带', pct(pod.dryFrac ?? 1)]); break;
      case 'tes': rows.push(['状态', c.fault ? '故障退出' : !this.on('C-TES') ? '已旁通' : c.out > 0 ? '放冷中' : c.level < 0.995 ? '回充中' : '满罐待命'], ['蓄冷量', pct(c.level)], ['此刻放冷', `${(c.out / 1000).toFixed(1)} MW`], ['满罐能放', `按设计负载约 ${fmtReal(TES_HOLD)}（假设）`]); break;
      case 'hm': rows.push(['运行模式', MODE_TEXT[c.mode]], ['配置', `${N_HM} 组 ${N_HM - 1} 用 1 备（假设）`], ['在转', `${pod.nHM} 组`], [`${ZONE_WORD} 一次侧供水`, `${pod.tfws.toFixed(1)} °C`]); break;
      case 'riser': rows.push(['状态', c.fault ? (c.absorbed ? '已隔离，其余立管带着' : '退出，没有带住') : '正常'], ['配置', `每个${ZONE_WORD} ${RISER_PAIRS} 对，各带 1/${RISER_PAIRS}（对数按图纸，余量是假设）`], [`${ZONE_WORD}能带走的热量`, pod.riserLost > 0 ? `设计值的 ${RISER_PAIRS - pod.riserLost}/${RISER_PAIRS}` : '设计值'], [`${ZONE_WORD} 一次侧供水`, `${pod.tfws.toFixed(1)} °C`]); break;
      case 'sec': if (this.gen !== 'gen2') { rows.push(['状态', c.fault ? (c.cut ? '漏液，支路已关断' : '漏液') : '正常'], ['环路液位', pct(c.level)], ['漏液的柜', c.leak ? c.leak.name : '—'], ['检测与关断', this.on('C-LEAK') ? `约 ${MECH['C-LEAK'].real} 秒关断这台柜（假设）` : '已关闭']); break; }
        rows.push(['状态', c.fault ? '漏液' : '正常'], ['环路液位', pct(c.level)], ['补液箱余量', pct(c.reserve)], ['还能补', c.fault ? (c.reserve > 0 && this.on('C-REFILL') ? `约 ${fmtReal(Math.round((c.reserve * REFILL_HOLD) / 60) * 60)}（假设）` : '没有在补') : '—'], ['二次侧流量', pct(sn.cdu.flow)]); break;
      case 'bess': rows.push(['状态', c.fault ? '故障' : this.comps.mv.source === 'bess' ? '构网带载' : '待命（削峰、电网支撑）'], ['电量', pct(c.soc)], ['满载能撑', fmtReal(BESS_AUTONOMY)], ['构网（黑启动）', c.fmode === 'BESSGFM-hard' && c.fault ? '失败' : this.on('P-BESS') ? '启用' : '已关闭'], ['作用', '市电失压后约 1 秒带上负载，撑到柴发并机']); break;
      case 'gen':
        if (this.gen === 'gen2') rows.push(['运行模式', MODE_TEXT[c.mode]], ['配置', `${N_GEN} 组并机，${GEN_NEED} 用 1 备`]);
        else rows.push(['运行模式', MODE_TEXT[c.mode]], ['配置', `${GEN_SETS} 台并机，${GEN_SETS_NEED} 用 1 备（图纸 7～9 用 1 备）`], ['能起机的机组', `${GEN_SETS - c.setsOut} / ${GEN_SETS}${GEN_SETS - c.setsOut < GEN_SETS_NEED ? '，带不动' : ''}`], ['带的分区', zonesText(c.zones)]);
        break;
      case 'genbus': { const g = this.comps[c.gen]; rows.push(['状态', c.fault ? '故障，机组并不上' : c.live ? '带电（柴发带载）' : '备用'], ['所属', g.name], ['带的分区', zonesText(g.zones)]); break; }
      case 'mvf': rows.push(['状态', c.fault ? '故障' : c.live ? '带电' : '失电'], ['电源', { utility: '市电', gen: '柴发', bess: '园区储能', none: '无' }[pod.mvSrc]], ['下游', `${c.side} 段母线 · ${c.span}`]); break;
      case 'mvb': rows.push(['状态', c.fault ? '故障退出' : c.live ? '带电' : '失电'], ['由谁带', c.live ? (pod.mvGroups[c.g - 1].tie.closed && !pod.mvGroups[c.g - 1].feeder[c.side].live ? '母联（另一段的进线）' : '本段进线') : '无'], ['下游', `${c.span} 的 ${c.side} 侧变压器`]); break;
      case 'mvt': rows.push(['位置', c.closed ? '合闸（一段进线失电，由另一段带）' : c.armed ? '自投延时中' : '分闸（平时分列运行）'], ['自投', c.fault ? '拒动' : this.on('P-MVTIE') ? `启用，延时约 ${fmtReal(MVTIE_DELAY)}（假设）` : '已关闭'], ['范围', c.span]); break;
      case 'lvt': rows.push(['位置', c.closed ? '合闸（一台变压器带两侧 UPS 的输入）' : c.armed ? '合闸延时中' : '分闸（平时分列运行）'], ['联锁', c.fault ? '拒动' : this.on('P-LVTIE') ? `启用，延时约 ${fmtReal(LVTIE_DELAY)}（假设）` : '已关闭'], ['所属', sn.name]); break;
      case 'bw': rows.push(['状态', c.fault ? '故障，这一路到不了机柜' : c.live ? '带电' : '失电'], ['上游', this.comps[c.ups].short], ['下游', `${sn.name} 的机柜 ${c.side} 路`]); break;
      case 'cups': rows.push(['运行模式', CUPS_TEXT[c.mode]], ['电量', pct(c.soc)], ['满电能撑', `${fmtReal(COOL_UPS)}（假设）`], ['带的负载', `${pod.name} 的冷却塔、水力模块水泵、TMU、风墙`], ['冷源接 UPS', this.on('C-CUPS') ? '启用' : '已关闭']); break;
      case 'fw': rows.push(['运行模式', MODE_TEXT[c.mode]], ['配置', `${N_FW} 台 ${FW_NEED} 用 1 备（假设）`], ['机房送风温度', `${pod.tair.toFixed(1)} °C（告警 ${T_AIR_WARN}，限频 ${T_AIR_CAP}）`], ['机柜限频', pod.airCap < 1 ? pct(pod.airCap) : '无']); break;
      case 'water': rows.push(['状态', c.fault ? '补水中断' : '正常'], ['蓄水池', pct(c.level)], ['还能撑', c.fault ? (c.level > 0 ? `约 ${fmtReal(Math.round((c.level * WATER_HOLD) / 60) * 60)}（假设满池 ${fmtReal(WATER_HOLD)}）` : '已经放空，冷却塔散热量为 0') : '—']); break;
      case 'utility': rows.push(['状态', c.fault ? '失压' : '正常供电'], ['园区 IT 负载', `${(this.itPower / 1000).toFixed(1)} MW`]); break;
      case 'mv': rows.push(['当前电源', { utility: '市电', gen: '柴发', bess: '园区储能', none: '无' }[c.source]], ['母线', c.live ? '带电' : '失电'], ['下游', `${this.snList.length} 个供电单元的 A/B 变压器`]); break;
      case 'tx': rows.push(['状态', c.live ? '带电' : '失电'], ['下游', `超节点 ${c.sn} UPS-${c.side}`]);
        if (sn.lvt) rows.push(['上游', this.comps[`mvb_${c.pod}_${sn.mvg}_${c.side}`].short], ['低压母联', sn.lvt.closed ? '合闸' : '分闸']);
        break;
      case 'chiller': case 'tower':
        rows.push(['运行模式', MODE_TEXT[c.mode]], [`${ZONE_WORD} 一次侧供水`, `${pod.tfws.toFixed(1)} °C`],
          ['制冷量 / 热负荷', `${(pod.capacity / 1000).toFixed(1)} / ${(pod.heat / 1000).toFixed(1)} MW`], ['冷却冗余', pod.coolRed]);
        if (this.gen === 'gen2') rows.push(['室外气温', `${this.ambient} °C`], [c.type === 'tower' ? '干冷器能带' : '要补冷', pct(c.type === 'tower' ? pod.dryFrac ?? 1 : 1 - (pod.dryFrac ?? 1))], ['蓄冷罐', pod.tes.out > 0 ? `放冷中，剩 ${pct(pod.tes.level)}` : pct(pod.tes.level)]);
        break;
      case 'cdu':
        if (this.gen === 'gen2') rows.push(['控制器 / 供电', !c.fault ? '主备都正常' : c.absorbed ? '备用已接管（没有冗余）' : '停止工作']);
        rows.push(['二次侧流量', pct(c.flow)], [this.gen === 'gen2' ? '泵1 / 泵2 转速' : `TMU 1–${sn.pumps.length} 转速`, sn.pumps.map((x) => (x.fault ? '故障' : pct(x.speed))).join(' / ')],
          ['服务对象', sn.name], ['最高结温', `${sn.temp.toFixed(1)} °C`]);
        break;
      case 'pump': rows.push(['转速', pct(c.speed)], ['角色', c.boosted ? '升速接管' : '并联运行'], ...(this.gen === 'gen2' ? [] : [['配置', `${sn.pumps.length} 台 ${sn.pumps.length - 1} 用 1 备`]])); break;
      case 'ic': if (c.devs && c.devs.some(Boolean)) rows.push(['失效的互联设备', c.devs.map((v, d) => (v ? d + 1 : 0)).filter(Boolean).join('、')], ['出柜带宽', pct(sn.upFrac ?? 1)]);
        rows.push(['所属', sn.name], ['互联设备（L2）', '4 台 · 每台 128 个 800G 光口'], ['在线互联柜', `${sn.icUp} / ${ICS_PER_SN}`], ['在线平面', `${sn.icUp * 2} / ${ICS_PER_SN * 2}`], ['互联带宽系数', pct(sn.net)]); break;
      case 'sto': rows.push(['角色', '检查点与数据集存储'], [`本${ZONE_WORD}存储`, { ok: '4/4 在线，冗余正常', degraded: '降级运行（容忍 1 柜）', down: '不可用' }[pod.stoState]], ['纠删码', '4 柜，容忍 1 柜离线']); break;
      case 'mgmt': rows.push(['角色', pod.mgmts[pod.mgmtAct] === c ? '主用' : '备用'], [`本${ZONE_WORD}管理面`, { ok: '正常', switch: '主备倒换中', down: '不可用' }[pod.ctl]], ['职责', '调度、健康检查、恢复编排']); break;
      case 'rack': {
        const j = this.jobs.find((x) => x.sn === c.sn);
        rows.push(['NPU', `${NPU_PER_RACK} 卡（8 节点 × 8）`], ['NPU 频率', pct(c.freq)], ['NPU 利用率', pct(c.util)], ['机柜功率', `${c.power.toFixed(0)} kW`],
          ['NPU 结温', `${c.temp.toFixed(1)} °C`], ['供电', `超节点 ${c.sn} · ${['失电', '单路', 'A/B 双路'][this.gen === 'gen2' ? this.sns[c.sn].rowFeeds[c.row] : this.sns[c.sn].feeds]}`],
          ...(this.gen === 'gen2' ? [['DC/DC 电源模块', `${PSU_MODS - c.psuOut} / ${PSU_MODS} 可用（${PSU_MODS - 1} 用 1 备，假设）`]] : []),
          ['承载业务', j ? j.name : '无（热备）'], ['互联刀片（L1）', '4 块 · 128 个 800G 光口 · 8 个平面'], ['IO 转换刀片', '2 块 · 16 张 UB 网卡接参数面']);
        { const n = c.uf.filter((x) => !x.cleared && (x.mode.type === 'hard' || x.detected)); if (n.length) rows.push(['柜内故障', n.map((x) => `${this.unitName(x.path).split(' / ').slice(1).join(' / ') || '整柜'}：${x.mode.name}`).join('；')]); }
        break;
      }
    }
    return { name: c.name, status: c.status, rows, injectable: c.injectable, fault: c.fault || partsOut(c) > 0, layer: c.layer, type: c.type, sn: c.sn || null };
  }
}

Object.assign(Sim.prototype, workloadMethods);
