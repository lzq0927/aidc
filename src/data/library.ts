// 故障模式库 + 可靠性机制库。
// 计算 / 网络 / 存储 / 管理 部分的对象划分、三类故障（中断 / 亚健康 / 静默）、每卡等效 FIT、恢复阶梯及其成功率和耗时，
// 取自 ReMAP（github.com/lzq0927/remap，references/expert-review-2026-10-09 与 packages/core/src/defaults.ts）。
// 供电 / 冷却的设施级条目是本仿真自己的因果模型，ReMAP 未给出 FIT（fit: null）。它们的故障率、按需失败概率、修复时间取设施可靠性数据表
// （src/data/field-data.ts，公开文献 / 换算 / 假设）：field 指向表里的一行，perYear / onDemand / repairHours 由它给出。
// 注意口径：fit 是“每卡等效 FIT”（ReMAP 的口径），perYear 是“每台设备每年几次”，两者不能放在一列里比。
// 仿真是注入式的：FIT 只用于展示和"按 FIT 加权随机注入"，不影响单次注入后的过程。
import { FIELD, LOGISTICS_HOURS, citeOf, demandText, failOnDemandOf, repairHoursOf } from './field-data.ts';

export type Layer = 'compute' | 'network' | 'storage' | 'power' | 'cooling' | 'mgmt';
export type FaultKind = 'hard' | 'slow' | 'sdc';
export const LAYERS: { id: Layer; name: string }[] = [
  { id: 'compute', name: '计算' }, { id: 'network', name: '网络' }, { id: 'storage', name: '存储' },
  { id: 'power', name: '供电' }, { id: 'cooling', name: '冷却' }, { id: 'mgmt', name: '管理与软件' },
];
export const FTYPE: Record<FaultKind, string> = { hard: '中断', slow: '亚健康', sdc: '静默' };

// 仿真内核用真实时间（秒）。demo 阶段这里做过平方根压缩，现在原样返回；演示时的快慢由回放层决定。保留这个函数只是为了少改调用处。
export const tDemo = (realSec: number) => realSec;
export const fmtReal = (s: number) => (s >= 3600 ? `${+(s / 3600).toFixed(1)} 小时` : s >= 60 ? `${+(s / 60).toFixed(1)} 分钟` : `${s} 秒`);

// at = 注入位置的层级：core AICore / npu NPU 模组 / node 计算节点 / opt 出柜 800G 光模块 / l1 柜内灵衢 IO 转换刀片 / rack 整柜 / job 业务进程，其余为设施部件类型（和 sim.comps 里的 type 一致）
// gen = 只在哪一代设施下有（不写 = 两代都有）。当前一代的设施结构按华为公开图纸，图纸上没有的取值在说明里写“假设”
// persist = 瞬态（重试后不再复现）还是持续（硬件已坏）；replay / process / elastic = 恢复阶梯的这一级是否适用（取自 ReMAP 逐事件标注）；slow = 亚健康时的速度系数
/** 故障模式。at = 注入位置的层级；type = 中断 / 亚健康 / 静默；fit = 每卡等效 FIT（设施级条目 ReMAP 未给，为 null）。 */
export interface FaultMode {
  id: string; layer: Layer; obj: string; at: string; type: FaultKind; name: string; fit: number | null;
  persist: 'transient' | 'persistent';
  replay: boolean; process: boolean; elastic: boolean;   // 恢复阶梯的这一级是否适用
  slow: number;                                           // 亚健康时的速度系数
  part: string | null;                                    // 落在 NPU 的哪个部位
  symptom?: string; effect?: string;
  detect?: number;      // 设备上报不健康的门限（秒）；官方对若干链路类故障是"超过 5 秒上报"
  bandwidth?: boolean;  // 只降带宽：平台不处理，作业不失败就继续运行
  src?: string;         // 出处；不写表示取自 ReMAP 故障事件库
  gen?: 'gen1' | 'gen2'; // 只在这一代设施下适用；不写 = 两代都适用
  /** 两代都适用的条目，在下一代里换一套说法（对象、名称、现象、影响）。用 modeFor(m, 'gen2') 取。 */
  g2?: Partial<Pick<FaultMode, 'obj' | 'name' | 'symptom' | 'effect'>>;
  /** 设施级条目：故障率 / 按需失败概率取数据表（src/data/field-data.ts）的哪一行。不写 = 表里没有对应的数据。 */
  field?: string;
  /** 每台设备每年几次（数据表的运行期故障率）。和 fit（每卡等效 FIT）口径不同，不要放在一列。没有数 = null。 */
  perYear: number | null;
  /** 按需动作一次失败的概率（拒动、起动失败这类故障用它，不用 perYear）。没有数 = null。 */
  onDemand: number | null;
  /** 现场修复要多久（小时）= 数据表的修理时间 + 到场和备件等待。没有数 = null。 */
  repairHours: number | null;
}
const M = (id: string, layer: Layer, obj: string, at: string, type: FaultKind, name: string, fit: number | null, o: Partial<FaultMode> = {}): FaultMode => {
  const r = o.field ? FIELD[o.field] : null; if (o.field && !r) throw new Error(`故障库：数据表里没有 ${o.field}`);
  return { id, layer, obj, at, type, name, fit, persist: 'persistent', replay: false, process: false, elastic: false, slow: 1, part: null,
    perYear: r?.ratePerYear ?? null, onDemand: r?.failOnDemand ?? null, repairHours: r && r.mttrHours != null ? repairHoursOf(r.id) : null, ...o };
};
export const FAULT_MODES: FaultMode[] = [
  // ---------- 计算：NPU 芯片内 ----------
  M('CORE-hard', 'compute', 'AICore 计算核', 'core', 'hard', 'AICore 运行异常 / 算子中断', 466.7, { persist: 'transient', replay: true, process: true, elastic: true, symptom: '计算核挂死或算子执行报错，所在 NPU 的训练进程退出', effect: '所在 rank 失联；同步训练的一个 step 无法完成，整个任务暂停' }),
  M('CORE-slow', 'compute', 'AICore 计算核', 'core', 'slow', 'AICore DVFS 异常降频', 14.2, { persist: 'transient', replay: false, process: true, elastic: true, slow: 0.6, symptom: '单个计算核频率被异常压低，无告警', effect: '所在 rank 变慢；同步训练每个 step 都要等最慢的 rank，整个任务被拖慢' }),
  M('CORE-sdc', 'compute', 'AICore 计算核', 'core', 'sdc', 'AICore 计算结果无告警错误', 41.1, { persist: 'transient', replay: false, process: false, elastic: true, symptom: '计算结果出错但没有任何告警', effect: '错误梯度进入全局参数，之后的训练进度被污染；检查点也可能存下被污染的参数' }),
  M('SRAM-hard', 'compute', '片内 SRAM / 缓存', 'npu', 'hard', '片内缓存不可纠正错误', 166.7, { persist: 'transient', replay: true, process: true, elastic: true, part: 'sram', symptom: 'SRAM 多比特错误，超出 ECC 纠错能力', effect: '所在 rank 失联，任务暂停' }),
  M('IOD-hard', 'compute', 'IO Die / D2D 通路', 'npu', 'hard', 'D2D / IO 通路失效', 200, { persist: 'transient', replay: true, process: true, elastic: true, part: 'iod', symptom: '芯片内 Die 间互联链路训练失败或误码超限', effect: '所在 rank 无法收发梯度，任务暂停' }),
  M('MEMT-hard', 'compute', 'HBM 内存', 'npu', 'hard', 'HBM 可恢复瞬态 UCE', 400, { persist: 'transient', replay: true, process: true, elastic: true, part: 'hbm', symptom: '偶发不可纠正错误，重新加载后不再复现', effect: '所在 rank 进程退出，任务暂停' }),
  M('MEMP-hard', 'compute', 'HBM 内存', 'npu', 'hard', 'HBM 持续 UCE / 器件失效', 173.3, { persist: 'persistent', replay: false, process: true, elastic: true, part: 'hbm', symptom: '同一地址反复不可纠正错误，器件损坏', effect: '所在 rank 失联，且在这块 NPU 上重试无效' }),
  M('MODULE-hard', 'compute', 'HiAM 模组 / 板级连接', 'npu', 'hard', 'NPU 模组或连接故障', 170, { persist: 'persistent', replay: false, process: true, elastic: true, part: 'module', symptom: '模组掉卡、连接器接触不良', effect: '所在 rank 失联，任务暂停' }),
  // ---------- 计算：节点与板级 ----------
  M('CPU-hard', 'compute', 'CPU 计算刀片', 'node', 'hard', '处理器 / 主机中断', 166.7, { persist: 'persistent', replay: false, process: true, elastic: true, symptom: '主机宕机或重启', effect: '节点上 8 个 rank 同时失联，任务暂停' }),
  M('DDR-hard', 'compute', 'CPU DDR 内存', 'node', 'hard', '主机内存 UCE 导致进程退出', 200, { persist: 'persistent', replay: false, process: true, elastic: true, symptom: '主机内存不可纠正错误，内核杀掉进程或主机宕机', effect: '节点上 8 个 rank 同时失联，任务暂停' }),
  M('SSD-hard', 'compute', '本地 SSD / 系统盘', 'node', 'hard', '系统盘故障或 IO 超时', 166.7, { persist: 'persistent', replay: false, process: true, elastic: true, symptom: '系统盘掉盘、IO 挂死', effect: '节点上 8 个 rank 同时失联，任务暂停' }),
  M('NODE-slow', 'compute', '计算节点', 'node', 'slow', '节点亚健康降速', 13.6, { persist: 'transient', replay: false, process: true, elastic: true, slow: 0.7, symptom: '主机降频、供给不足或 IO 延迟上升', effect: '节点上 8 个 rank 变慢，整个任务被拖慢' }),
  // ---------- 网络 ----------
  M('NIC-hard', 'network', 'UB 网卡', 'node', 'hard', '网卡接口 / 连接中断', 100, { persist: 'transient', replay: true, process: true, elastic: true, symptom: '网卡端口 down', effect: '节点上 8 个 rank 无法通信，任务暂停' }),
  M('OPT-hard', 'network', '光模块 / 光纤', 'opt', 'hard', '光模块失效', 66.7, { persist: 'transient', replay: true, process: false, elastic: false, symptom: '光功率跌落、链路 down', effect: '每 4 只光模块是一个 2+2 保护组，坏 1～2 只降 lane 运行、业务不中断；一组用尽后出柜链路中断，本柜 64 个 rank 的集合通信失败' }),
  M('BOXIO-hard', 'network', '灵衢 IO 转换刀片（框内 IO）', 'l1', 'hard', 'IO 转换刀片失效', 46.7, { persist: 'persistent', replay: false, process: false, elastic: false, symptom: '框内 UB ↔ RoCE 协议转换板失效', effect: '这块刀片对应的 4 个节点（32 个 rank）上报不健康并被隔离，任务暂停；维修要授权半柜' }),
  // ---------- 官方故障快恢清单里的对象（华为云文档）。FIT 官方和 ReMAP 都没有给，为 null ----------
  M('NPUBOARD-hard', 'compute', 'NPU 板', 'node', 'hard', 'NPU 板故障', null, { persist: 'persistent', elastic: true, symptom: '整块 NPU 刀片失效，8 张卡同时掉线', effect: '节点上 8 个 rank 失联；隔离节点，任务重调度', src: '官方故障快恢 #3' }),
  M('NPULINK-hard', 'network', 'NPU 到互联刀片 / CPU 的链路', 'node', 'hard', 'NPU 的灵衢链路中断', null, { persist: 'persistent', elastic: true, detect: 5, symptom: 'NPU 到 L1 或到 CPU 的链路中断', effect: '超过 5 秒上报不健康；隔离节点，任务重调度', src: '官方故障快恢 #4、#11' }),
  M('SFU-hard', 'network', '灵衢互联刀片（交换板整体）', 'sfu', 'hard', '互联刀片整板失效', null, { persist: 'persistent', elastic: true, detect: 5, symptom: '一块互联刀片整板失效，本柜少 2 个平面', effect: '超过 5 秒后整柜 8 个节点上报不健康并被隔离，任务重调度；维修要授权整柜', src: '官方故障快恢 #10' }),
  M('UNIONS-hard', 'network', 'L1 / L2 Unions 互联芯片', 'sfu', 'hard', '互联芯片失效（带宽下降）', null, { persist: 'persistent', bandwidth: true, symptom: '互联刀片上的互联芯片或它的链路失效', effect: '本柜出柜带宽下降；平台不处理，作业不失败就继续运行', src: '官方故障快恢 #5–#7' }),
  M('L2DEV-hard', 'network', '灵衢互联设备（柜外 5808）', 'l2', 'hard', '单台互联设备失效', null, { persist: 'persistent', bandwidth: true, symptom: '互联柜里一台互联设备离线', effect: '超节点内网络闪断约 2 秒，这个平面带宽减半；作业不失败就继续运行', src: '官方故障快恢 #9、系统约束 #1' }),
  M('PARAMLINK-hard', 'network', '参数面出柜链路（1825）', 'node', 'hard', '参数面光模块或链路失效', null, { persist: 'persistent', bandwidth: true, symptom: 'UB 网卡出柜的光模块或链路失效', effect: '端口 bond 保护，业务不感知，这个节点的参数面带宽减半；只影响跨超节点的通信', src: '官方故障快恢 #13–#19' }),
  M('FABRIC-hard', 'network', 'L2 互联设备（互联柜）', 'ic', 'hard', '互联柜故障', 66.7, { symptom: '互联柜整柜离线', effect: '4 个互联柜各承载 2 个平面：超节点内网络闪断约 2 秒，流量重分担到其余平面，出柜带宽下降；全部故障则超节点无法作为整体提供算力' }),
  // ---------- 存储 ----------
  M('STORAGE-hard', 'storage', '检查点存储', 'sto', 'hard', '存储柜故障', 133.3, { symptom: '存储节点整柜离线', effect: '纠删码容忍 1 柜：保存和加载变慢；2 柜以上故障时检查点无法保存，也无法回滚' }),
  // ---------- 供电 ----------
  M('POWER-hard', 'power', '机柜（柜级供电 / 整柜）', 'rack', 'hard', '整柜掉电', 166.7, { persist: 'persistent', replay: false, process: false, elastic: false, symptom: '柜内电源框保护后掉电', effect: '整柜 64 个 rank 失联，任务暂停',
    g2: { obj: '机柜（柜内 DC/DC 电源框 / 整柜）', symptom: '柜内 DC/DC 电源框（800V → 50V）保护后整柜掉电' } }),
  M('UPS-hard', 'power', 'UPS', 'ups', 'hard', 'UPS 并机系统故障', null, { gen: 'gen1', symptom: '输出电压波动，随后保护跳闸隔离', effect: '这个超节点失去一路供电（2N → N），另一路 UPS 独自带全部负载' }),
  M('UPSINV-hard', 'power', 'UPS', 'ups', 'hard', 'UPS 逆变器故障', null, { field: 'ups-inv', gen: 'gen1', symptom: '逆变器保护关闭，UPS 在 10 毫秒内切到静态旁路，由输入电源直接供电；输入没有电时旁路也没有电，输出中断', effect: '输入有电时这一路不断电，只是失去电池后备；电池放电期间发生，这一路直接掉电' }),
  M('UPSMOD-hard', 'power', 'UPS 功率模块', 'ups', 'hard', '单台 UPS 模块故障', null, { field: 'ups', gen: 'gen1', symptom: '一侧 5 台并联 UPS 里的一台故障退出，其余模块均分负载', effect: '这一侧的容量按台数折减（5 台 3,000 kW → 4 台 2,400 kW）。两侧都在时业务无感；另一侧再失电时，剩下这一侧可能带不动峰值负载，要靠功率封顶' }),
  M('BAT-hard', 'power', '电池柜', 'bat', 'hard', '电池柜故障', null, { field: 'bat', gen: 'gen1', symptom: '一侧 5 个电池柜里的一个被电池管理系统切除', effect: '这一侧的备电时间按柜数比例缩短（5 柜约 10 分钟，假设）；5 个全坏则这一侧没有备电，输入一断就掉电。平时不影响供电' }),
  M('BUSWAY-hard', 'power', '母线槽 / 插接箱', 'bw', 'hard', '母线槽故障', null, { field: 'bw', gen: 'gen1', symptom: 'UPS 输出到机柜之间的母线槽或插接箱保护跳闸', effect: '这个超节点这一路没有电（UPS 本身没坏），机柜电源框切到另一路，另一路 UPS 独自带全部负载' }),
  M('TX-hard', 'power', '变压器', 'tx', 'hard', '变压器故障跳闸', null, { field: 'tx', gen: 'gen1', symptom: '变压器保护跳闸，低压侧失压', effect: '这一侧 UPS 输入中断，转电池。约 3 秒后低压母联合闸（假设），由另一台变压器带两侧 UPS 的输入；母联不可用时电池放空，另一路独自带' }),
  M('LVT-hard', 'power', '低压母联', 'lvt', 'hard', '低压母联拒动', null, { field: 'lvt', gen: 'gen1', symptom: '母联开关或电气联锁回路故障，需要时合不上', effect: '平时分闸，不影响供电；之后一台变压器失电时，这一侧 UPS 的输入恢复不了，只能靠电池，放空后由另一路独自带' }),
  M('MVF-hard', 'power', '10kV 进线回路', 'mvf', 'hard', '进线回路故障', null, { field: 'mvf', gen: 'gen1', symptom: '一段中压母线的进线失压（电缆、开关或上级出线故障）', effect: '这一段母线失电，这一组超节点同侧的变压器输入中断、UPS 转电池；约 5 秒后中压母联自投（假设），由另一段进线带。母联不可用时这一侧变压器持续失电，转由低压母联或电池处理' }),
  M('MVB-hard', 'power', '10kV 中压母线段', 'mvb', 'hard', '中压母线段故障', null, { field: 'mvb', gen: 'gen1', symptom: '母线段本身故障，母线保护动作', effect: '这一段母线退出，母联不能合（合上会把故障带到另一段）；这一组超节点同侧的变压器失电，由各超节点的低压母联或电池处理' }),
  M('MVT-hard', 'power', '中压母联', 'mvt', 'hard', '中压母联拒动', null, { field: 'mvt', gen: 'gen1', symptom: '母联开关或自投装置故障，需要时合不上', effect: '平时分闸，不影响供电；之后一路进线失电时这一段母线无法转供，同侧变压器持续失电' }),
  M('UTIL-hard', 'power', '市电 / 变电站', 'utility', 'hard', '市电中断', null, { field: 'hv-station', symptom: '110kV 进线失压', effect: '全园区中压失电，UPS 转电池，各组柴发起机；每组柴发只带自己的分区',
    g2: { effect: '全园区中压失电：侧柜 CBU 毫秒级顶上、BBU 接力，约 1 秒后园区构网型储能黑启动带上中压母线，柴发约 30 秒并机后接管、储能退出回充。储能构网失败时只靠 BBU（满载 3 分钟，假设）撑到柴发并机' } }),
  M('GEN-hard', 'power', '柴发并机组', 'gen', 'hard', '本组一台机组起机失败', null, { field: 'gen-start', symptom: '这一组 9 台机组里有一台起不来', effect: '每组 9 台需 8 台（图纸是 7～9 用 1 备）：坏一台由组内备用机组补位；再坏一台这一组带不动，它带的分区在市电中断时没有柴发',
    g2: { name: '柴发并机组起机失败', symptom: '这一组柴发起不来（下一代的柴发按园区合并，一组按一次起动算）', effect: '4 组需 3 组（假设）：坏一组由备用组补位；再坏一组柴发带不动园区负载，市电中断时只剩园区储能（满载约 1 小时，假设）和侧柜 BBU' } }),
  M('GENBUS-hard', 'power', '柴发并机母线', 'genbus', 'hard', '柴发并机母线故障', null, { field: 'genbus', gen: 'gen1', symptom: '并机母线或并机柜故障，这一组机组并不上', effect: '平时不影响供电；市电中断时这一组带的分区 A、B 两侧都没有柴发，UPS 电池放空后这些超节点掉电，其他分区正常' }),
  // ---------- 供电 · 下一代（800V 直流 + 侧柜 + 园区储能）。设备没有长期运行数据，取值都是假设；过程是本仿真的因果模型，没有真机实测 ----------
  M('SST-hard', 'power', '固态变压器 SST', 'tx', 'hard', '固态变压器故障退出', null, { field: 'sst', gen: 'gen2', symptom: '功率模块或控制故障，保护闭锁，800V 输出中断', effect: '这一路直流母线失去输入：侧柜 CBU 毫秒级顶上，BBU 接力放电（满载 3 分钟，假设）；BBU 放空后这一路失电，由另一路固态变压器独自带全部负载（2N → N）。下一代没有低压母联' }),
  M('DCBUS-hard', 'power', '800V 直流母线段', 'ups', 'hard', '直流母线段故障', null, { field: 'dcbus', gen: 'gen2', symptom: '母线本体短路或绝缘故障，电压波动，约 0.5 秒后固态变压器输出保护把整段母线切除', effect: '故障在母线本体上，支路的固态断路器切不掉：这个超节点失去一路供电（2N → N），柜内 DC/DC 电源框切到另一路，另一路独自带全部负载' }),
  M('DCSHORT-hard', 'power', '800V 直流支路（一排机柜的小母线）', 'scb', 'hard', '直流支路短路', null, { gen: 'gen2', src: '本项目的因果模型；直流支路的短路率没有查到公开数据', symptom: '一排机柜上方的 800V 小母线或下引线短路。直流没有过零点，电弧不自熄', effect: '这条支路的固态断路器选择性切除：只有这一排机柜的这一路失电，由另一路带；母线段其余部分不受影响。固态断路器没有切除时（拒动，假设每次 0.1%），上一级把整段母线切掉，这个超节点失去一路供电' }),
  M('SSCB-hard', 'power', '固态断路器', 'scb', 'hard', '固态断路器误跳', null, { field: 'sscb', gen: 'gen2', symptom: '没有短路，固态断路器误动作跳开（电流检测或驱动故障）', effect: '这一排机柜的这一路失电，柜内 DC/DC 电源框切到另一路，机柜不断电；同一排的另一路再出问题，这一排 8 台计算柜和 2 台互联柜掉电' }),
  M('CBU-hard', 'power', '侧柜 CBU（超级电容）', 'cbu', 'hard', 'CBU 容量衰减失效', null, { field: 'cbu', gen: 'gen2', symptom: '超级电容容量衰减到顶不住负载尖峰，或模组故障退出', effect: '平时两路各带一半，尖峰时这一路母线电压有跌落但不到欠压线。之后两种情况会出事：这一路独自带全部负载时，尖峰把电压拉到欠压线以下，要靠削峰限频（功率封顶），否则欠压保护跳闸；这一路输入中断时没有毫秒级支撑，母线瞬时跌落，这一路闭锁约 2 秒（假设）' }),
  M('BBU-hard', 'power', '侧柜 BBU（锂电）', 'bat', 'hard', 'BBU 模组故障', null, { field: 'bbu', gen: 'gen2', symptom: '一侧侧柜 4 个 BBU 模组（假设）里的一个被电池管理系统切除', effect: '这一侧的备电时间按模组数比例缩短（4 个约 3 分钟，假设）；4 个全坏则这一侧只剩 CBU 的十几秒。平时不影响供电' }),
  M('DCDC-hard', 'power', '柜内 DC/DC 电源框', 'psu', 'hard', '一个 DC/DC 电源模块故障', null, { field: 'dcdc', gen: 'gen2', symptom: '机柜电源框 6 个 800V → 50V 模块（5 用 1 备，假设）里的一个故障退出', effect: '坏一个由备用模块补位，机柜无感；再坏，这台柜的供电能力按模块数折减，BMC 把这一柜的 NPU 限频（坏 2 个限到 80%）。同步训练每个 step 等最慢的 rank，整个任务被这一柜拖慢；6 个全坏整柜掉电' }),
  M('BESS-hard', 'power', '园区构网型储能', 'bess', 'hard', '储能变流器故障退出', null, { field: 'bess', gen: 'gen2', symptom: '变流器或电池簇故障，储能退出运行', effect: '平时不影响供电（失去削峰和电网支撑）。之后市电中断时没有储能黑启动：中压母线要等柴发并机（约 30 秒，假设），这段时间全园区只靠侧柜 BBU' }),
  M('BESSGFM-hard', 'power', '园区构网型储能', 'bess', 'hard', '储能构网（黑启动）失败', null, { field: 'bess', gen: 'gen2', symptom: '市电失压后储能该在约 1 秒内建立电压，没有建起来（构网控制或并网开关故障）。平时跟网运行看不出来', effect: '市电中断时中压母线要等柴发并机，这段时间全园区只靠侧柜 BBU（满载 3 分钟，假设）；柴发再起不来，BBU 放空后掉电' }),
  // ---------- 冷却 ----------
  M('CDU-hard', 'cooling', 'TMU（CDU）组', 'cdu', 'hard', 'TMU 组公共部分故障', null, { field: 'tmu-common', gen: 'gen1', symptom: '集管或控制部分故障，4 台 TMU 一起停，二次侧断流', effect: '所服务超节点的冷板失去冷却，机柜很快过温降频、保护下电' }),
  M('PUMP-hard', 'cooling', 'TMU（CDU）', 'pump', 'hard', '一台 TMU 故障', null, { field: 'tmu', gen: 'gen1', symptom: '每个超节点 4 台 TMU（3 用 1 备）里的一台停转', effect: '其余 3 台升速，流量不变；升速关掉时流量降到 75%。再坏一台流量不足，机柜温度上升' }),
  M('CHILLER-hard', 'cooling', '水力模块泵组', 'chiller', 'hard', '故障停机', null, { field: 'hm', gen: 'gen1', symptom: '这一组泵停机', effect: '本分区制冷量下降，备用泵组自动投入' }),
  M('TOWER-hard', 'cooling', '冷却塔', 'tower', 'hard', '风机故障停机', null, { field: 'tower', gen: 'gen1', symptom: '冷却塔停机', effect: '本分区散热量下降，备用冷却塔自动投入' }),
  M('CUPS-hard', 'cooling', '冷源 UPS', 'cups', 'hard', '冷源 UPS 故障', null, { field: 'ups', gen: 'gen1', symptom: '冷源 UPS 故障，转旁路由中压直接供电', effect: '中压正常时冷却塔、水泵、TMU 不停，只是没有后备；之后中压一失电（例如市电中断、柴发还没并上），这个分区的冷源立即停机' }),
  M('FANWALL-hard', 'cooling', '风墙', 'fw', 'hard', '风墙故障', null, { field: 'fw', gen: 'gen1', symptom: '一台风墙的风机停转', effect: '每个分区 4 台风墙 3 用 1 备（假设），带机房里约 10% 的风冷热量：备机自动投入则送风温度不变；不够时送风温度上升，超过 35°C 告警，超过 40°C 这个分区的机柜限频到 90%（假设）' }),
  M('CABLEAK-hard', 'cooling', '二次侧管路与快接头（一台计算柜的支路）', 'sec', 'hard', '计算柜二次侧漏液', null, { field: 'sec', gen: 'gen1', src: '本项目的因果模型；冷板和快接头的泄漏率没有查到公开数据', symptom: '一台计算柜的快接头、软管或冷板渗漏，冷却液滴到柜底的集液盘', effect: '漏液传感器约 30 秒（假设）告警，关断这台柜的二次侧支路阀并把这台柜下电：损失一台计算柜，同一个超节点其余的柜流量不变，任务按柜故障的恢复流程走。检测和关断关掉时没人发现漏点，二次侧液位约 3 分钟（假设）降到保护线，TMU 停泵，整个超节点断流、过温降频、保护下电' }),
  M('RISER-hard', 'cooling', '冷却水立管与干管（一对）', 'riser', 'hard', '一对立管泄漏或阀门故障', null, { field: 'pipe', src: '本项目的因果模型；每个分区 8 对立管按图纸，阀门和分段图上没有', symptom: '一对冷却水立管泄漏或阀门故障，这一对退出', effect: '关断这一对立管的隔离阀，其余 7 对加大流量带走全部热量（能不能带得动图上看不出，按十次里九次能带得动算，假设）。隔离互带关掉或没带得动时，这个分区能带走的热量只剩设计值的 7/8：负载高于这个数时一次侧供水温度上升，整个分区的机柜过温降频' }),
  M('WATER-hard', 'cooling', '园区补水', 'water', 'hard', '补水中断', null, { field: 'water', gen: 'gen1', symptom: '市政补水中断，冷却塔靠蓄水池补水', effect: '蓄水够 12 小时（假设）；放空后全园区冷却塔的散热量降到 0（闭式 / 干工况不考虑），供水温度上升，机柜过温' }),
  // ---------- 冷却 · 下一代（空冷岛 + 绝热喷淋 + 补冷冷机 + 蓄冷罐，TMU）。取值都是假设 ----------
  M('DRY-hard', 'cooling', '空冷岛干冷器', 'tower', 'hard', '干冷器风机故障停机', null, { field: 'dry', gen: 'gen2', symptom: '一台干冷器的风机停转', effect: '本分区散热量下降，备用干冷器自动投入；备用也起不来时散热量不足，由补冷冷机和蓄冷罐补' }),
  M('SPRAY-hard', 'cooling', '空冷岛绝热喷淋', 'spray', 'hard', '绝热喷淋故障', null, { field: 'spray', gen: 'gen2', symptom: '喷淋泵或阀组故障，喷淋投不上', effect: '气温不高时没有影响。室外超过设计点（32°C，假设）时没有喷淋给进风降温，干冷器能带的负载更少，差的部分要靠补冷冷机；补冷冷机也不够时蓄冷罐放冷，放空后供水温度上升、机柜过温降频' }),
  M('TRIM-hard', 'cooling', '补冷冷机', 'chiller', 'hard', '补冷冷机故障', null, { field: 'chiller', gen: 'gen2', symptom: '压缩机或控制故障，这台冷机起不来或运行中停机', effect: '补冷冷机平时不开，气温不高时没有影响。高温天需要补冷时少一台：其余冷机带得动就没有影响，带不动时蓄冷罐放冷，放空后供水温度上升' }),
  M('TES-hard', 'cooling', '蓄冷罐', 'tes', 'hard', '蓄冷罐故障退出', null, { field: 'tes', gen: 'gen2', symptom: '充放冷阀组故障，蓄冷罐放不出冷', effect: '平时没有影响。冷站失电、补冷冷机还在起动或制冷量不足时没有缓冲：只靠管路里的水，供水温度约 3 分钟升 20°C（满载，假设），机柜很快过温降频' }),
  M('HMP-hard', 'cooling', '水力模块一次泵组', 'hm', 'hard', '一次泵组故障', null, { field: 'pump', gen: 'gen2', symptom: '这一组一次泵停机', effect: '每个分区 3 组 2 用 1 备（假设）：备用泵组自动投入；备用也起不来时一次侧流量不足，带不走的热量让供水温度上升（蓄冷罐放冷也要靠一次泵）' }),
  M('TMU-hard', 'cooling', 'TMU（热管理单元）', 'cdu', 'hard', 'TMU 主控制器或一路供电故障', null, { field: 'tmu-common', gen: 'gen2', symptom: 'TMU 的主控制器或一路供电故障', effect: '备用控制器和另一路供电约 3 秒内接管，二次侧流量短暂下降后恢复（接住 95% 是假设，厂商口径没有验证）；没接住时二次侧断流，这个超节点的机柜很快过温降频、保护下电' }),
  M('TMUPUMP-hard', 'cooling', 'TMU 循环泵', 'pump', 'hard', 'TMU 一台泵故障', null, { field: 'tmu', gen: 'gen2', symptom: 'TMU 两台循环泵（1 用 1 备，各出一半流量运行，假设）里的一台停转', effect: '另一台升速到满速，二次侧流量不变；升速关掉时流量降到 50%，机柜温度上升' }),
  M('SECLEAK-hard', 'cooling', '二次侧环路（集管、软管、快接头、冷板）', 'sec', 'hard', '二次侧漏液', null, { field: 'sec', gen: 'gen2', symptom: '快接头或软管渗漏，二次侧冷却液持续流失', effect: 'TMU 不停机补液，液位保持，流量不变；补液箱够约 4 小时（假设），要在这之前修好。补液关掉或补液箱放空后，约 3 分钟（假设）液位降到保护线，TMU 停泵，二次侧断流，机柜过温降频、保护下电' }),
  // ---------- 管理与软件 ----------
  M('MGMT-hard', 'mgmt', '管理面（管理柜）', 'mgmt', 'hard', '管理柜故障', 133.3, { symptom: '管理节点 / 管理交换离线', effect: '主备倒换；两柜都故障时调度和恢复编排不可用' }),
  M('SW-hard', 'mgmt', '训练进程 / 框架', 'job', 'hard', '训练进程异常退出', 410, { persist: 'transient', replay: false, process: true, elastic: false, symptom: '框架、驱动或未归因原因导致进程崩溃', effect: '一个 rank 失联，任务暂停' }),
];
export const MODE: Record<string, FaultMode> = Object.fromEntries(FAULT_MODES.map((m) => [m.id, m]));
// 部件类型 → 默认故障模式（点设备"注入故障"时用）
export const MODE_OF_TYPE: Record<string, string> = { ups: 'UPS-hard', tx: 'TX-hard', utility: 'UTIL-hard', gen: 'GEN-hard', cdu: 'CDU-hard', pump: 'PUMP-hard', chiller: 'CHILLER-hard', tower: 'TOWER-hard', rack: 'POWER-hard', ic: 'FABRIC-hard', sto: 'STORAGE-hard', mgmt: 'MGMT-hard',
  bat: 'BAT-hard', bw: 'BUSWAY-hard', lvt: 'LVT-hard', mvf: 'MVF-hard', mvb: 'MVB-hard', mvt: 'MVT-hard', genbus: 'GENBUS-hard', cups: 'CUPS-hard', fw: 'FANWALL-hard', water: 'WATER-hard',
  sec: 'CABLEAK-hard', riser: 'RISER-hard' };
/** 下一代：同一种部件编号对应的设备换了，默认故障模式也换；新增的部件（储能、CBU、固态断路器、喷淋、蓄冷罐、一次泵、二次侧）只有下一代有。 */
export const MODE_OF_TYPE_G2: Record<string, string> = { ups: 'DCBUS-hard', tx: 'SST-hard', bat: 'BBU-hard', cbu: 'CBU-hard', scb: 'DCSHORT-hard', bess: 'BESS-hard',
  cdu: 'TMU-hard', pump: 'TMUPUMP-hard', chiller: 'TRIM-hard', tower: 'DRY-hard', spray: 'SPRAY-hard', tes: 'TES-hard', hm: 'HMP-hard', sec: 'SECLEAK-hard', riser: 'RISER-hard' };
export type GenId = 'gen1' | 'gen2';
/** 这一代设施下适用的条目（故障模式或机制）：不写 gen 的两代都适用。 */
export const forGen = <T extends { gen?: GenId }>(list: readonly T[], gen: GenId = 'gen1'): T[] => list.filter((m) => !m.gen || m.gen === gen);
/** 点设备“注入故障”时用哪条故障模式：下一代先查自己的表；当前一代专有的模式在下一代里不用。没有返回 undefined。 */
export const modeOfType = (type: string, gen: GenId = 'gen1'): string | undefined => {
  if (gen !== 'gen2') return MODE_OF_TYPE[type];
  const id = MODE_OF_TYPE_G2[type] ?? MODE_OF_TYPE[type];
  return id && MODE[id].gen !== 'gen1' ? id : undefined;
};
/** 一条故障模式在这一代下的说法：两代共用的条目在下一代里换对象、现象、影响的文字。 */
export const modeFor = (m: FaultMode, gen: GenId = 'gen1'): FaultMode => (gen === 'gen2' && m.g2 ? { ...m, ...m.g2 } : m);

// ---------- 可靠性机制库 ----------
export type MechClass = 'protect' | 'detect' | 'recover' | 'contain' | 'ckpt' | 'maint';
export const MCLASS: { id: MechClass; name: string; note: string }[] = [
  { id: 'protect', name: '冗余保护', note: '硬件有备份，单点故障不影响业务' },
  { id: 'detect', name: '故障检测', note: '多快、多大比例发现故障' },
  { id: 'recover', name: '恢复阶梯', note: '粒度由小到大逐级尝试，前一级失败才进入下一级' },
  { id: 'contain', name: '隔离与降级', note: '限制影响范围，带病运行' },
  { id: 'ckpt', name: '检查点', note: '决定回滚时丢多少进度' },
  { id: 'maint', name: '维护', note: '更换故障硬件，恢复冗余' },
];
// toggle = 可在界面上开关（用来对比有 / 没有这个机制时的结果）；real = 真实耗时（秒）；p = 成功率或检出率
/** 可靠性机制。real = 真实耗时（秒）；p = 成功率或检出率；late = 漏检后多久发现（秒）；block = 每次保存阻塞（秒）；restore = 加载时间（秒）。 */
export interface Mechanism {
  id: string; cls: MechClass; layer: Layer; name: string; desc: string;
  on: boolean; toggle: boolean; src: string;
  real?: number; p?: number; late?: number; block?: number; restore?: number; fail?: number;
  /** 成功率取数据表（src/data/field-data.ts）哪一行的按需失败概率：p = 1 − 每次失败概率。仿真里这个动作成不成也按它抽样。 */
  field?: string;
  /** 只在这一代设施下适用；不写 = 两代都适用。 */
  gen?: 'gen1' | 'gen2';
  /** 两代都适用的机制，在下一代里换一套名称和说明（设备换了）。用 mechFor(m, 'gen2') 取。 */
  g2?: Partial<Pick<Mechanism, 'name' | 'desc' | 'real' | 'p' | 'field' | 'src'>>;
}
const R = (id: string, cls: MechClass, layer: Layer, name: string, desc: string, o: Partial<Mechanism> = {}): Mechanism => ({ id, cls, layer, name, desc, on: true, toggle: false, src: '', ...o });
/** 按需动作类机制的成功率和出处：p = 1 − 数据表里这个动作一次失败的概率。 */
const D = (field: string): Pick<Mechanism, 'field' | 'p' | 'src'> => ({ field, p: +(1 - failOnDemandOf(field)).toFixed(6), src: `成功率 = 1 − ${demandText(field)}（${FIELD[field].name}）。${citeOf(field)}` });
/** 现场维修更换：计算侧按 ReMAP 的 2 小时；设施部件按数据表（修理时间 + 到场和备件等待）。 */
export const REPAIR_NOTE = `设施部件的更换时间按部件类型取设施可靠性数据表：公开数据的修理时间 + 到场和备件等待 ${LOGISTICS_HOURS} 小时（假设）`;
export const MECHANISMS: Mechanism[] = [
  // 冗余保护
  R('P-2N', 'protect', 'power', 'UPS 2N + 屋面电池', '每个超节点一个供电单元：A/B 两路各一台变压器、5 台 600kVA 并联的 UPS（单侧约 3,000 kW，kVA 按 kW 算是假设）和屋面电池柜，单侧带得动这个超节点的峰值负载。UPS 是双变换在线式，负载一直由逆变器供电：输入中断时电源从市电换成电池，不需要切换动作，输出不中断（0 毫秒）；电池满载可放电 10 分钟（假设），用来等母联合闸或柴发并机',
    { g2: { name: '800V 直流 2N + 侧柜 BBU', desc: '每个超节点 A/B 两路各一台固态变压器、一段 800V 直流母线和一台侧柜（CBU + BBU），单路带得动这个超节点的峰值负载。输入中断时侧柜的 CBU 毫秒级顶上、BBU 接力，母线不中断；BBU 满载可放电 3 分钟（假设，4 个模组，坏一个少四分之一），用来等园区储能或柴发。下一代没有低压母联：一台固态变压器故障，这一路 BBU 放空后由另一路独自带' } }),
  R('P-BYP', 'protect', 'power', 'UPS 静态旁路', '逆变器故障或过载超时后，UPS 在 10 毫秒内切到静态旁路，由输入电源（市电或柴发）直接供电，负载不断电；旁路期间没有电池后备。输入电源没有电时旁路也没有电，输出中断并保持关断，等人工处理。静态开关这一次切换也可能失败，仿真里按厂商白皮书的“行业平均”失败概率抽样', { ...D('ups-bypass'), gen: 'gen1' }),
  R('P-OVL', 'protect', 'power', 'UPS 短时过载能力', '超过额定容量后还能短时运行：125% 以内 10 分钟，150% 以内 1 分钟，超时保护跳闸。这段时间留给功率封顶把负载降下来', { real: 60, gen: 'gen1' }),
  R('P-GEN', 'protect', 'power', '柴发 N+1 自启动 + ATS', '市电失压后各组柴发自动启动并机，约 30 秒后切到柴发（假设），这 30 秒靠 UPS 电池。当前一代：4 组，每组 9 台需 8 台（图纸是 7～9 用 1 备），每组只带自己的分区，某一组起不来或并不上，只有它带的分区没有柴发。下一代仍按园区合并：4 组需 3 组。每台机组每次起动都可能失败，仿真里按公开的起动失败概率逐台抽样', { toggle: true, ...D('gen-start'),
    g2: { desc: '市电失压后各组柴发自动启动并机，约 30 秒后接管中压母线（假设）。下一代按园区合并：4 组需 3 组（假设），这 30 秒由园区储能带；储能不在时只靠侧柜 BBU。柴发并上后储能退出回充。每组每次起动都可能失败，仿真里一组按一次起动、用公开的起动失败概率抽样' } }),
  R('P-MVTIE', 'protect', 'power', '中压母联自投', '每个中压组 A、B 两段 10kV 母线各有一路进线，平时分列运行。一路进线失电约 5 秒后母联合上（假设），由另一段进线带两段母线（假设带得动）；这 5 秒靠 UPS 电池。母线段本身故障时母联不合，避免把故障带到另一段。只有当前一代。合闸这个动作本身也可能失败（拒动），仿真里按公开的失败概率抽样', { toggle: true, real: 5, ...D('mvt'), gen: 'gen1' }),
  R('P-LVTIE', 'protect', 'power', '低压母联合闸', '每个超节点 A、B 两台变压器的低压侧之间有母联（电气联锁）。一台变压器失电约 3 秒后母联合闸（假设），由另一台变压器带两侧 UPS 的输入（假设带得动），这 3 秒靠电池；上级中压母联正在自投时先等它。关掉或拒动时，这一侧 UPS 电池放空后由另一路独自带。只有当前一代。合闸这个动作本身也可能失败，仿真里按公开的失败概率抽样', { toggle: true, real: 3, ...D('lvt'), gen: 'gen1' }),
  R('P-PSU', 'protect', 'power', '机柜电源框 A/B 双输入', '柜内电源框同时接 A/B 两路，平时各带一半；一路失电时另一路无缝带起全部负载，那一路 UPS 的负载随之翻倍',
    { g2: { name: '柜内 DC/DC 电源框 A/B 双输入', desc: '柜内 DC/DC 电源框（800V → 50V）同时接 A/B 两路直流母线，平时各带一半；一路失电（母线段故障、固态断路器跳开、BBU 放空）时另一路无缝带起全部负载。电源框里 6 个模块 5 用 1 备（假设）' } }),
  R('P-BESS', 'protect', 'power', '园区构网型储能黑启动', '下一代：市电失压约 1 秒后，园区构网型储能自己建立电压（黑启动），带上中压母线，撑到柴发并机（满载约 1 小时，假设）；这 1 秒由侧柜的 CBU 和 BBU 顶住。关掉或构网失败时，中压母线要等柴发并机，这段时间全园区只靠侧柜 BBU。构网这一次也可能失败，仿真里按 1% 抽样（假设，没有公开数据）', { toggle: true, real: 1, gen: 'gen2', ...D('bess') }),
  R('P-CBU', 'protect', 'power', '侧柜 CBU 毫秒级支撑和削峰', '下一代：侧柜里的超级电容做两件事。一是输入中断的瞬间顶住母线，等 BBU 的变换器接上（毫秒级）；二是吸收训练负载的瞬时尖峰（假设比平均功率高 30%），上游只看到平均功率。关掉或 CBU 失效后：输入中断时母线瞬时跌到欠压线以下，这一路闭锁约 2 秒（假设）；单路带全部负载时尖峰把电压拉到欠压线（720V，假设）以下，要靠削峰限频', { toggle: true, gen: 'gen2' }),
  R('P-SSCB', 'protect', 'power', '固态断路器选择性切除', '下一代：每段 800V 母线到每排机柜的支路上有一台固态断路器。支路短路时它在微秒级切断（直流没有过零点，靠电力电子器件强制关断），只有这一排的这一路失电，母线段其余部分不受影响。关掉或拒动时，上一级（固态变压器输出保护）把整段母线切掉，这个超节点失去一路供电。这一次动作也可能失败，仿真里按 0.1% 抽样（假设，没有公开数据）', { toggle: true, gen: 'gen2', ...D('sscb') }),
  R('C-STANDBY', 'protect', 'cooling', '水泵 / 冷却塔备机自动投入', '每个冷源分区的水力模块 3 组泵 2 用 1 备，冷却塔留 1 台备用（几用几备是假设），运行机组故障时备机自动启动。备机这一次起动也可能失败，仿真里按公开的起动失败概率抽样：成功率一栏是备用泵组的；备用冷却塔风机是 ' + (100 - failOnDemandOf('tower') * 100).toFixed(2) + '%', { toggle: true, ...D('hm'),
    g2: { name: '干冷器 / 一次泵备机自动投入', desc: '下一代每个冷源分区的干冷器留 1 台备用、水力模块 3 组一次泵 2 用 1 备（都是假设），运行机组故障时备机自动启动。备机这一次起动也可能失败，仿真里按公开的起动失败概率抽样：成功率一栏是备用泵组的；备用干冷器风机是 ' + (100 - failOnDemandOf('dry') * 100).toFixed(2) + '%（借用备用冷却塔风机的数）' } }),
  R('C-PUMP', 'protect', 'cooling', 'TMU 升速接管', '每个超节点 4 台 TMU（CDU）3 用 1 备：一台停转时其余 3 台升速，二次侧流量不变；关掉后流量降到 75%。再坏一台，升到满速也只有约 67% 的流量', { toggle: true,
    g2: { name: 'TMU 泵升速接管', desc: '下一代每个超节点一台 TMU，里面两台循环泵 1 用 1 备（平时各出一半流量，假设）：一台停转时另一台升到满速，二次侧流量不变；关掉后流量降到 50%，机柜温度上升' } }),
  R('C-CUPS', 'protect', 'cooling', '冷源接 UPS', '当前一代每个冷源分区一套冷源 UPS，带这个分区的冷却塔、水力模块水泵和 TMU：分区中压失电时冷源不停，电池约 10 分钟（假设）。关掉后中压一失电冷源就停，供水温度上升、二次侧断流，机柜很快过温。只有当前一代', { toggle: true, real: 600, gen: 'gen1' }),
  R('C-FW', 'protect', 'cooling', '风墙 N+1', '每个冷源分区 4 台风墙 3 用 1 备（假设），带机房里约 10% 的风冷热量；运行的风墙故障时备机自动投入。关掉后备机不自动投入，送风温度上升：超过 35°C 告警，超过 40°C 这个分区的机柜限频到 90%（假设）。备机这一次起动也可能失败，仿真里按公开的风机起动失败概率抽样。只有当前一代', { toggle: true, ...D('fw'), gen: 'gen1' }),
  R('C-LEAK', 'protect', 'cooling', '漏液检测与分支关断', '当前一代：每台计算柜柜底有集液盘和漏液传感器，二次侧支路上有关断阀。快接头、软管或冷板渗漏时约 30 秒（假设）告警，关断这台柜的支路并把这台柜下电，漏点被隔离，损失一台柜。关掉后没人发现漏点，二次侧液位约 3 分钟（假设）降到保护线，TMU 停泵，整个超节点断流。传感器和关断阀图纸上没有，是假设；仿真里不抽样，开着就按检出算', { toggle: true, real: 30, gen: 'gen1' }),
  R('C-RISER', 'protect', 'cooling', '立管隔离与互带', '每个冷源分区 8 对冷却水立管（图纸）。一对泄漏或阀门故障时关断它的隔离阀，其余 7 对加大流量带走全部热量。阀门和分段在另一张系统图上，本册没有，“十次里九次能隔离并带得动”是假设，仿真里按它抽样。关掉或没带得动时这个分区能带走的热量只剩设计值的 7/8', { toggle: true, real: 60, ...D('riser-iso'),
    g2: { name: '立管隔离与互带', desc: '下一代沿用每个分区 8 对一次侧立管（假设）。一对泄漏或阀门故障时关断它的隔离阀，其余 7 对加大流量带走全部热量；“十次里九次能隔离并带得动”是假设，仿真里按它抽样。关掉或没带得动时这个分区能带走的热量只剩设计值的 7/8，差的部分先靠蓄冷罐' } }),
  R('C-TES', 'protect', 'cooling', '蓄冷罐放冷', '下一代：冷站失电、补冷冷机还在起动或制冷量不足时，差的那部分由蓄冷罐放冷补上，供水温度不变；满罐按满载可放约 10 分钟（假设），缺口小就撑得久。放空以后只靠管路里的水，供水温度约 3 分钟升 20°C（满载，假设）。放冷要靠一次泵（假设一次泵和 TMU 接在有 BBU 后备的直流母线上）。关掉后蓄冷罐旁通。当前一代图纸上没有蓄冷罐，靠冷源 UPS', { toggle: true, real: 600, gen: 'gen2' }),
  R('C-SPRAY', 'protect', 'cooling', '空冷岛绝热喷淋', '下一代：室外气温超过空冷岛的设计点（32°C，假设）时喷淋投入，把干冷器的进风温度降低约 5°C（假设），干冷器能多带一部分负载；还不够的由补冷冷机补。空冷岛有没有绝热喷淋没有查到公开资料，是假设。喷淋泵这一次起动也可能失败，仿真里借用备用电动泵的起动失败概率抽样；喷淋用水和补水没有建模', { toggle: true, gen: 'gen2', ...D('spray') }),
  R('C-TRIM', 'protect', 'cooling', '补冷冷机按需起动', '下一代：干冷器（加喷淋）带不动全部负载时，按缺口起动补冷冷机（每个分区 4 台 3 用 1 备，3 台合起来带 40% 的设计负荷，假设），起动约 5 分钟（假设），这段时间靠蓄冷罐。关掉后补冷冷机不起动。每台这一次起动也可能失败，仿真里按公开的冷水机组起动失败概率抽样，失败的那台记成故障，由别的冷机顶上', { toggle: true, real: 300, gen: 'gen2', ...D('chiller') }),
  R('C-TMU2N', 'protect', 'cooling', 'TMU 冗余接管', '下一代的 TMU 双路供电、主备控制器：主控制器或一路供电故障时，备用控制器和另一路供电约 3 秒内接管，二次侧流量短暂下降后恢复。关掉或没接住时二次侧断流。“接住 95%”是本项目的假设（厂商口径，没有独立验证），仿真里按它抽样', { toggle: true, real: 3, gen: 'gen2', ...D('tmu-redund') }),
  R('C-REFILL', 'protect', 'cooling', 'TMU 不停机补液', '下一代：二次侧漏液时 TMU 从补液箱不停机补液，液位保持，流量不变；补液箱够约 4 小时（假设），要在这之前修好。关掉后约 3 分钟（假设）液位降到保护线，TMU 停泵，二次侧断流。不停机补液是厂商口径，没有独立验证', { toggle: true, real: 14400, gen: 'gen2' }),
  R('N-OPT', 'protect', 'network', '光模块 2+2 保护倒换', '每柜 128 只 800G 出柜光模块，4 只一组（2+2）同时工作、互为备份；单只失效时流量切到同组其余光模块，业务不中断', { toggle: true, real: 0.05, src: 'ReMAP H-PROTECT' }),
  R('N-IC', 'protect', 'network', '互联柜多活', '每超节点 4 个互联柜、16 台互联设备组成 8 个平面同时转发；一个互联柜离线少 2 个平面，流量重分担到其余平面'),
  R('S-EC', 'protect', 'storage', '存储纠删码（容忍 1 柜）', '每个分区 4 个存储柜，任意 1 柜离线数据仍可读写'),
  R('M-HA', 'protect', 'mgmt', '管理面主备', '每个分区 2 个管理柜，主用故障时备用接管'),
  R('R-SPARE', 'protect', 'compute', '热备超节点', '8 个超节点不承载业务，随时可接收倒换过来的任务。关掉后没有热备超节点：需要倒换的任务只能原地等修复或排队', { toggle: true }),
  // 检测
  R('D-FAC', 'detect', 'power', '设施监控告警', '动环监控、冷站群控、网管、存储管理持续采集电压、流量、端口和心跳，设施故障约 2 秒内告警并定位到设备', { p: 1, real: 2 }),
  R('D-SLA', 'detect', 'compute', '业务性能监控', '持续监控训练每个 step 的耗时和推理服务的时延；明显变慢、超出 SLA 时告警', { p: 1, real: 4 }),
  R('D-DEGR', 'detect', 'compute', '集群劣化检测（NPU 频率聚类）', '任务每个 step 的耗时持续高于正常值时，对超节点内全部 NPU 的频率聚类（相差 3 个百分点以内归为一类）。分出两类、少数偏低，是个别卡掉队，交给亚健康检测去隔离；只有一类而且整体偏低，是所有卡同步降频，原因在公共的供电或冷却上，隔离节点解决不了，触发整任务倒换', { p: 1, real: 30 }),
  R('D-HARD', 'detect', 'compute', '中断检测（心跳 / 错误日志）', '中断类故障一定会被发现；10 秒内检出，超时兜底 60 秒。整个超节点掉电时，监控上先看到训练的 step 数不再增长，心跳连续 10 秒超时后判定任务中断', { p: 1, real: 10, late: 60, src: 'ReMAP D-HARD' }),
  R('D-SLOW', 'detect', 'compute', '亚健康检测', '比较各 rank 的 step 耗时找出掉队者；检出率 80%，5 分钟检出；漏检的要到 24 小时后才被发现', { toggle: true, p: 0.8, real: 300, late: 86400, src: 'ReMAP D-SLOW' }),
  R('D-SDC', 'detect', 'compute', '静默故障在线检测', '在线校验发现静默错误；检出率 90%，10 秒检出；漏检的要到 48 小时后（精度异常）才被发现', { toggle: true, p: 0.9, real: 10, late: 172800, src: 'ReMAP D-SDC' }),
  // 恢复阶梯
  R('R-REPLAY', 'recover', 'compute', '通信 / 算子重执行', '瞬态故障先原地重执行：成功则 5 秒恢复且不回滚，失败白费 10 秒后进入下一级', { toggle: true, on: false, p: 0.9, real: 5, fail: 10, src: 'ReMAP R-REPLAY' }),
  R('R-PROCESS', 'recover', 'compute', '进程重调度', '重新拉起进程并重新加载，成功后不回滚；现状成功率 30%，耗时 240 秒。硬件已坏时在原处重试必然失败', { toggle: true, p: 0.3, real: 240, src: 'ReMAP R-PROCESS' }),
  R('D-CLASSIFY', 'recover', 'compute', '故障分类与恢复动作匹配', '先判断故障是瞬态还是持续：硬件已坏时跳过重执行和进程重调度，直接隔离，不白费时间', { toggle: true, on: false, src: 'ReMAP D-RECOVERY-CLASSIFY' }),
  R('R-ELASTIC', 'recover', 'compute', '弹性恢复', '隔离故障资源所在的节点，重建通信域，任务在剩余节点上继续；成功率 99%，耗时 60 秒，之后回滚到检查点', { toggle: true, p: 0.99, real: 60, src: 'ReMAP R-ELASTIC' }),
  R('R-MIGRATE', 'recover', 'compute', '任务倒换到热备超节点', '判定集群劣化、超节点失电或故障无法就地隔离时，把整个任务倒换到热备超节点，在那里从最近一次检查点恢复（CKPT 回滚）', { toggle: true, real: 240 }),
  R('R-SDC', 'recover', 'compute', '静默故障干净 step 恢复', '已检出的静默故障从内存里的上一个干净 step 恢复，只重算被污染的几步，不回滚到检查点', { toggle: true, on: false, p: 0.9, real: 2, src: 'ReMAP R-SDC' }),
  R('R-CKPT', 'recover', 'compute', 'CKPT 回滚', '回到最近一次检查点：加载检查点 5 分钟，再重算检查点之后的进度；成功率 99%。保存间隔 10 分钟，故障落在周期里的位置是随机的，平均回到 5 分钟前，所以一次回滚平均影响 5 + 5 = 10 分钟', { p: 0.99, real: 300, src: 'ReMAP R-CKPT' }),
  R('R-MANUAL', 'recover', 'compute', '人工恢复', '自动恢复全部失败后人工诊断处理，4 小时', { real: 14400, src: 'ReMAP R-MANUAL' }),
  // 隔离与降级
  R('I-PCAP', 'contain', 'power', '功率封顶', '超节点只剩一路 UPS 且过载时（例如这一路有模块退出），约 4 秒内向这个超节点的全部 NPU 下发限频，把负载压到这一路 UPS 当前容量的 95% 以内；余量恢复后再逐步放开。关闭后 UPS 过载超时跳闸，整个超节点掉电', { toggle: true, real: 4,
    g2: { name: '功率封顶（削峰限频）', desc: '下一代：超节点只剩一路直流电源，而且这一路侧柜的 CBU 不可用时，负载尖峰会把母线电压拉到欠压线（720V，假设）以下。约 4 秒内向这个超节点的全部 NPU 下发限频，把尖峰压到欠压线以上；CBU 或另一路恢复后再逐步放开。关闭后欠压累计约 10 秒（假设）这一路保护跳闸，整个超节点掉电' } }),
  R('I-THERM', 'contain', 'cooling', '过温降频与保护下电', 'NPU 结温超过 85°C 降频，超过 105°C 机柜下电；机房送风温度超过 40°C 时这个分区的机柜限频到 90%（假设）。关掉后不降频，温度到下电线直接保护下电', { toggle: true,
    g2: { desc: 'NPU 结温超过 85°C 降频，超过 105°C 机柜下电。下一代里一次侧供水温度升高（极端高温补冷不足、蓄冷罐放空）或二次侧断流都走这条路。关掉后不降频，温度到下电线直接保护下电' } }),
  R('I-POD', 'contain', 'cooling', '冷源分区隔离', '每个冷源分区（POD / 象限）有自己的水力模块、冷却塔、风墙和冷源 UPS，一个分区的冷源故障不影响别的分区。结构性的，不能关',
    { g2: { desc: '每个冷源分区（POD / 象限）有自己的干冷器、绝热喷淋、补冷冷机、蓄冷罐和一次泵，一个分区的冷源故障不影响别的分区。极端高温是全园区同时发生的，分区隔离解决不了。结构性的，不能关' } }),
  R('I-PRIO', 'contain', 'compute', '按优先级调度', 'P2 批处理容忍降级或排队，不和 P0 / P1 抢热备超节点；排队 10 秒后热备仍有 3 个以上空闲，才允许占用一个', { toggle: true }),
  R('I-LB', 'contain', 'compute', '推理副本摘除与重建', '健康检查发现副本失效后从负载均衡摘除，流量分到其余副本，再重建副本', { real: 10 }),
  // 检查点
  R('C-CKPT', 'ckpt', 'storage', '周期检查点', '每 10 分钟保存一次，每次阻塞训练 4 秒（保存开销 0.66%）。回滚和倒换都只能回到最近一次保存的进度', { real: 600, block: 4, src: 'ReMAP 默认场景' }),
  R('C-TIER', 'ckpt', 'storage', '检查点分层保存', '先写 Host 内存、训练马上继续，再在后台落盘到远端存储。每次保存让训练停多久、多久落盘、加载要多久，由流量仿真按带宽算出（默认 10 TB：停约 0.2 秒，落盘约 26 秒，加载约 28 秒，加固定耗时共约 5 分钟）。落盘之前持有数据的节点掉电，这份检查点作废，回到上一份', { toggle: true, on: false, src: '本仿真模型（流量仿真）' }),
  R('C-FAST', 'ckpt', 'storage', 'CKPT 回滚优化', '保存间隔缩到 2 分钟（平均重算 5 分钟 → 1 分钟），每次保存阻塞 0.1 秒；加载时间不变（5 分钟）', { toggle: true, on: false, real: 120, restore: 300, block: 0.1, src: 'ReMAP C-FAST' }),
  // 维护
  R('M-REPAIR', 'maint', 'mgmt', '现场维修更换', '故障硬件由现场更换，真实需要数小时，不属于一次故障的自动处置过程。默认关闭：故障件被隔离后系统在降级冗余下运行，可在设备上手动点"修复"模拟更换完成；打开后按真实耗时自动更换，回放时自动快进：计算侧的部件 2 小时（ReMAP）；设施部件按类型取公开数据的修理时间，再加到场和备件等待（假设）', { toggle: true, on: false, real: 7200, src: `计算侧：ReMAP。${REPAIR_NOTE}` }),
];
export const MECH: Record<string, Mechanism> = Object.fromEntries(MECHANISMS.map((m) => [m.id, m]));
/** 一条机制在这一代下的说法：两代共用的机制在下一代里换名称和说明。 */
export const mechFor = (m: Mechanism, gen: GenId = 'gen1'): Mechanism => (gen === 'gen2' && m.g2 ? { ...m, ...m.g2 } : m);
