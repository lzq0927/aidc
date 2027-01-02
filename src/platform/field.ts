// 现网运行环的数据。外网这一版只有示例，真数据在内网（见 bridge.ts 的接入契约和 source.ts 的覆盖层）。
// 示例是照着模型里真有的设施项和取值编的，为的是把闭环走通时看得明白；每一条都标着"示例"，不要当成现网数据。
import type { GenId } from '../data/library.ts';

/** 现网报上来的一起故障。 */
export interface Incident {
  id: string;
  at: string;
  site: string;
  /** 对应可用度模型里的哪个设施项（对不上就是空）。 */
  facility: string | null;
  /** 对应故障模式库里的哪一条（对不上就是空——这本身就是要回馈的事）。 */
  mode: string | null;
  title: string;
  what: string;
  impact: string;
  handled: string;
  /** 从发现到恢复多久（小时）。 */
  hours: number;
  gen: GenId;
}

/** 现网实测的故障率或修复时长，和模型里的取值对照。 */
export interface FieldRate {
  id: string;
  facility: string;
  label: string;
  /** 模型里现在用的值。 */
  model: string;
  /** 现网实测的值。 */
  field: string;
  samples: string;
  note: string;
  gen: GenId;
}

export const INCIDENTS: Incident[] = [
  {
    id: 'inc-1', at: '2026-07-18', site: '一期 1 号楼 象限 2', facility: 'cool-loop', mode: null, gen: 'gen1',
    title: '快接头渗漏发展成停柜',
    what: '巡检发现接头处有水渍，两小时后液位告警，支路关断前已经有两台机柜的冷板断流。',
    impact: '2 台计算柜停机，一个超节点降容运行 3 小时。',
    handled: '关断支路、换接头、补液后恢复。',
    hours: 3.2,
  },
  {
    id: 'inc-2', at: '2026-09-03', site: '一期 2 号楼 象限 1', facility: 'cool-cdu', mode: 'PUMP-hard', gen: 'gen1',
    title: 'TMU 一台循环泵停转，备泵接上',
    what: '泵的轴承异响后停转，备泵 3 秒内接上，流量没掉下来。',
    impact: '没有影响业务。',
    handled: '计划窗口里换泵。',
    hours: 0.05,
  },
  {
    id: 'inc-3', at: '2026-10-22', site: '一期 1 号楼 供电单元 3', facility: 'pod-ups', mode: 'UPSMOD-hard', gen: 'gen1',
    title: 'UPS 单模块故障，同侧容量下降但没有切换',
    what: '一台功率模块报故障退出，这一侧从 5 用 1 备变成 5 用 0 备。',
    impact: '没有影响业务；期间另一侧做检修被推迟。',
    handled: '48 小时内换模块。',
    hours: 0.0,
  },
  {
    id: 'inc-4', at: '2026-12-11', site: '一期 1 号楼 象限 4', facility: null, mode: null, gen: 'gen1',
    title: '冷冻水侧加药泵故障导致水质劣化，换热效率下降',
    what: '加药泵故障两周没发现，板换侧结垢，供回水温差变小，末端进水温度升高 1.5°C。',
    impact: '没有中断，但高温时段的余量被吃掉了。',
    handled: '换泵、清洗板换。',
    hours: 0,
  },
];

export const RATES: FieldRate[] = [
  {
    id: 'rate-1', facility: 'cool-loop', gen: 'gen1', label: '二次侧快接头渗漏率',
    model: '每套 35 年一次（假设）', field: '每套约 22 年一次', samples: '一期 2 年、约 1.1 万套接头、9 起渗漏',
    note: '现网口径包含了"滴漏阶段就处理掉、没发展成停柜"的，和模型里"发展成停柜"的口径不是一回事，换算时要先对齐口径。',
  },
  {
    id: 'rate-2', facility: 'cool-loop', gen: 'gen1', label: '漏液从发现到支路关断',
    model: '检测加关断一半能在滴漏阶段拦住（假设 cut 0.5）', field: '9 起里 7 起在滴漏阶段拦住', samples: '一期 2 年 9 起',
    note: '和模型里 50% 的假设相比偏乐观，但样本太少，单看这一个数不足以改取值。',
  },
  {
    id: 'rate-3', facility: 'sn-cbu', gen: 'gen2', label: '超级电容容量衰减到告警门限的年限',
    model: '12 年（按手册的循环寿命曲线推）', field: '按实测衰减速度外推约 8 年', samples: '试点侧柜 2 年、48 套抽检',
    note: '实测的衰减比手册曲线快，原因可能是现场温升比手册工况高。换成 8 年后 CBU 这一项的年损失从 0.353 涨到约 0.53 小时。',
  },
  {
    id: 'rate-4', facility: 'pod-ups', gen: 'gen1', label: 'UPS 功率模块故障率',
    model: '每台 25 年一次（公开文献）', field: '每台约 27 年一次', samples: '一期 2 年、1,536 台模块',
    note: '和模型里的取值基本对得上，不用改。',
  },
];

export const incidentsOf = (gen: GenId) => INCIDENTS.filter((i) => i.gen === gen);
export const ratesOf = (gen: GenId) => RATES.filter((r) => r.gen === gen);
