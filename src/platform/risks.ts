// top 风险清单：分析环交给设计环的东西。
// 每条风险 = 可用度模型里的一个设施项（年损失多少小时）+ 事件仿真里对应的故障码 + 兜它的机制 + 能削它的措施。
// 设施项和故障码之间没有公共键，下面这张表是人工对的，改任何一边都要回来核一次。

import { facilityGroupsOf, facilityLoss, facilityMeasures, facilityOf, type GenId } from '../remap/aidc-scenario.ts';
import { MECH, MODE, modeFor, mechFor } from '../data/catalog.ts';
import { presetById } from './verify.ts';

/**
 * 设施项 → 事件仿真里的故障码、兜它的机制、相关的组合场景。键是 "<代>:<设施项>"，没有带代的条目按 "<设施项>" 找。
 * presets 很重要：不少机制单注一条故障看不出作用（例如 CBU 要市电那一路也掉了才用得上），要靠组合场景才压得到。
 * drive 是"拿哪条故障去压它的机制"。多数项就是它自己那条故障，但有几项不是：
 * 母联这类设施项，它自己的故障就是"该动的时候拒动"，要验的是上一级故障发生时它会不会自投，
 * 所以 drive 指向上一级的故障（例如低压母联的 drive 是变压器故障）。不写 = 用 modes 的第一条。
 */
const LINK: Record<string, { modes: string[]; mechs: string[]; presets?: string[]; drive?: string }> = {
  // 两代共用
  'gen1:hv-station': { modes: ['UTIL-hard'], mechs: ['P-GEN'], presets: ['utility_gen', 'grid_ups'] },
  'gen2:hv-station': { modes: ['UTIL-hard'], mechs: ['P-GEN'], presets: ['g2_utility', 'g2_no_bess'] },
  'mv-feed': { modes: ['MVF-hard'], mechs: ['P-MVTIE'] },
  'mv-bus': { modes: ['MVB-hard'], mechs: ['P-MVTIE'] },
  'mv-tie': { modes: ['MVT-hard'], mechs: ['P-MVTIE'], drive: 'MVB-hard' },   // 同上：中压母线段故障时中压母联自投
  'gen-bus': { modes: ['GENBUS-hard'], mechs: ['P-GEN'] },
  'gen-group': { modes: ['GEN-hard'], mechs: ['P-GEN'], presets: ['utility_gen'], drive: 'UTIL-hard' },   // 起机失败本身就是机制没成，要验的是市电中断时它起得来
  'gen-set': { modes: ['GEN-hard'], mechs: ['P-GEN'], drive: 'UTIL-hard' },
  'cool-riser': { modes: [], mechs: [] },
  // 当前一代
  'gen1:pod-tx': { modes: ['TX-hard'], mechs: ['P-2N', 'P-LVTIE'] },
  'gen1:lv-tie': { modes: ['LVT-hard'], mechs: ['P-LVTIE'], drive: 'TX-hard' },   // 它自己的故障是拒动，要验的是变压器故障时它自投
  'gen1:pod-ups': { modes: ['UPS-hard', 'UPSINV-hard', 'UPSMOD-hard'], mechs: ['P-2N', 'P-BYP', 'P-OVL'], presets: ['ups_maint', 'grid_ups', 'pod'] },
  'gen1:pod-bat': { modes: ['BAT-hard'], mechs: ['P-2N'] },
  'gen1:rack-feed': { modes: ['POWER-hard', 'BUSWAY-hard'], mechs: ['P-PSU'] },
  'gen1:cool-tower': { modes: ['TOWER-hard'], mechs: ['C-STANDBY'] },
  'gen1:cool-module': { modes: ['CHILLER-hard', 'FANWALL-hard'], mechs: ['C-PUMP', 'C-FW', 'C-CUPS'] },
  'gen1:cool-pump': { modes: ['CHILLER-hard'], mechs: ['C-PUMP'], presets: ['ups_chiller'] },
  'gen1:cool-cdu': { modes: ['CDU-hard', 'PUMP-hard'], mechs: ['C-PUMP'] },
  'gen1:cool-loop': { modes: [], mechs: [] },
  // 下一代
  'gen2:pod-sst': { modes: ['SST-hard'], mechs: ['P-2N'], presets: ['g2_sst_dc'] },
  'gen2:pod-dcbus': { modes: ['DCBUS-hard', 'DCSHORT-hard', 'SSCB-hard'], mechs: ['P-SSCB', 'P-2N'], presets: ['g2_short', 'g2_sst_dc'] },
  'gen2:sn-sidecar': { modes: ['DCBUS-hard'], mechs: ['P-CBU', 'P-2N'] },
  'gen2:sn-cbu': { modes: ['CBU-hard'], mechs: ['P-CBU', 'I-PCAP'], presets: ['g2_cbu'], drive: 'preset:g2_cbu' },   // 单注一条 CBU 失效，另一台侧柜就顶上了，压不到机制
  'gen2:sn-bbu': { modes: ['BBU-hard'], mechs: ['P-CBU', 'P-GEN'], presets: ['g2_no_bess', 'g2_no_bess_gen'], drive: 'preset:g2_no_bess' },
  'gen2:rack-feed': { modes: ['DCDC-hard'], mechs: ['P-PSU'] },
  'gen2:bess': { modes: ['BESS-hard', 'BESSGFM-hard'], mechs: ['P-BESS', 'P-GEN'], presets: ['g2_no_bess', 'g2_no_bess_gen'], drive: 'UTIL-hard' },   // 储能平时不工作，市电中断才用得上
  'gen2:cool-dry': { modes: ['DRY-hard'], mechs: ['C-STANDBY', 'C-SPRAY'], presets: ['g2_heat', 'g2_heat_trim'] },
  'gen2:cool-heat': { modes: ['SPRAY-hard'], mechs: ['C-SPRAY', 'C-TRIM', 'I-THERM'], presets: ['g2_heat_nospray', 'g2_heat_max', 'g2_heat_trim'], drive: 'preset:g2_heat_trim' },   // 不热的时候喷淋根本不投
  'gen2:cool-trim': { modes: ['TRIM-hard'], mechs: ['C-TRIM', 'C-TES'], presets: ['g2_heat_nospray', 'g2_heat_trim'], drive: 'preset:g2_heat_nospray' },
  'gen2:cool-module': { modes: ['TES-hard'], mechs: ['C-TES'], presets: ['g2_heat_nospray'], drive: 'preset:g2_heat_nospray' },
  'gen2:cool-pump': { modes: ['HMP-hard'], mechs: ['C-PUMP', 'C-STANDBY'] },
  'gen2:cool-tmu': { modes: ['TMU-hard', 'TMUPUMP-hard'], mechs: ['C-TMU2N'], presets: ['g2_tmu'] },
  'gen2:cool-loop': { modes: ['SECLEAK-hard'], mechs: ['C-REFILL'], presets: ['g2_leak'] },
  // 两代共用但只有下一代建了模
  bess: { modes: ['BESS-hard'], mechs: ['P-BESS'] },
};

export interface Risk {
  id: string;
  name: string;
  /** 属于哪一层（fac-grid / fac-backup / fac-power / fac-cooling）。 */
  group: string;
  groupName: string;
  /** 一年折合整个任务停多少小时。 */
  hours: number;
  /** 占设施侧总损失的比例。 */
  share: number;
  /** 一年接不住几次。 */
  perYear: number;
  blast: string;
  /** 新形态设备：没有长期运行数据。 */
  novel: boolean;
  /** 台数和分区是从图纸上读的还是假设的。 */
  basis: 'drawing' | 'assumed';
  /** 事件仿真里对应的故障码。空 = 分析里算了，但仿真里还没有这条，评测也就跑不了。 */
  modes: { id: string; name: string }[];
  /** 兜它的机制。 */
  mechs: { id: string; name: string; toggle: boolean; cls: string }[];
  /** 压得到它的组合场景（事件仿真里的 preset id）。 */
  presets: { id: string; title: string }[];
  /** 拿哪条故障去压它的机制：多数就是 modes 的第一条，母联、柴发、储能这类要用上一级的故障或组合场景。空 = 没有可用的。 */
  drive: string | null;
  /** drive 和它自己的故障不是同一条时，一句话说明为什么。 */
  driveNote: string | null;
  /** 能削它的措施（可用度模型里的），enabled = 现在默认算没算进去。 */
  measures: { id: string; name: string; enabled: boolean; effect: string }[];
}

/** 按年损失从大到小排出来的风险清单。n 不写给全部。 */
export function risks(gen: GenId = 'gen1', n?: number): Risk[] {
  const loss = facilityLoss(gen), specs = new Map(facilityOf(gen).map((f) => [f.id, f]));
  const groups = new Map<string, string>(facilityGroupsOf(gen).map((g) => [g.id, g.name]));
  const ms = facilityMeasures(gen);
  const out = loss.rows.slice().sort((a, b) => b.hoursPerYear - a.hoursPerYear).map((r) => {
    const link = LINK[`${gen}:${r.id}`] ?? LINK[r.id] ?? { modes: [], mechs: [] };
    const spec = specs.get(r.id);
    const supports = (item: {gen?:GenId} | undefined) => item && (!item.gen || item.gen === gen);
    const modes = link.modes.filter(id => supports(MODE[id])).map(id => ({id, name:modeFor(MODE[id],gen).name}));
    const drive = link.drive && (link.drive.startsWith('preset:') ? presetById(link.drive.slice(7),gen) : supports(MODE[link.drive]))
      ? link.drive : modes[0]?.id ?? null;
    return {
      id: r.id, name: r.name, group: r.group, groupName: groups.get(r.group) ?? r.group,
      hours: r.hoursPerYear, share: r.share, perYear: r.perYear, blast: r.blast, novel: r.novel,
      basis: spec?.basis ?? 'assumed',
      modes, drive,
      mechs: link.mechs.filter(id => supports(MECH[id])).map(id => ({id, name:mechFor(MECH[id],gen).name, toggle:MECH[id].toggle, cls:MECH[id].cls})),
      presets: (link.presets ?? []).map((id) => presetById(id, gen)).filter((p) => p != null).map((p) => ({ id: p.id, title: p.title })),
      driveNote: drive && drive === link.drive ? '用上游故障或组合场景触发保护动作，单一设备故障可能无法覆盖该机制。' : null,
      measures: ms.filter((m) => m.ids.includes(r.id)).map((m) => ({ id: m.id, name: m.name, enabled: m.enabled,
        effect: m.absorbTo != null ? `冗余接住的比例提到 ${(m.absorbTo * 100).toFixed(1)}%` : `故障率降 ${Math.round((m.cut ?? 0) * 100)}%` })),
    } satisfies Risk;
  });
  return n == null ? out : out.slice(0, n);
}

/** 分析环交给设计环的一句话结论：现在多少小时、前几项占多少。 */
export function headline(gen: GenId = 'gen1') {
  const loss = facilityLoss(gen), top = risks(gen, 3);
  return {
    hours: loss.hoursPerYear, availability: loss.availability,
    topShare: top.reduce((a, r) => a + r.share, 0),
    topNames: top.map((r) => r.name),
  };
}

/** 分析自己能看出来的缺口：算了损失、但事件仿真里没有对应故障的项（评测也就无从跑起）。 */
export const gaps = (gen: GenId = 'gen1') => risks(gen).filter((r) => r.modes.length === 0 && r.hours > 0.01);
