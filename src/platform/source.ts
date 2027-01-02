// 数据源：故障模式、故障率、机制从哪来。
// 外网这一版全部用公开资料和本项目的假设（builtin）。同步到内网以后，这些会换成内网的数据：
// 故障模式库增量、实测故障率和修复时长、机制的成功率。换的办法是在启动时注册一个覆盖层，
// 页面和模型都只问这里要值，不直接读 library.ts 的常量，这样内网那一版只改这一个文件的入口。

import { FAULT_MODES, MECHANISMS, type FaultMode, type Mechanism } from '../data/library.ts';

/** 对某一条故障模式的取值覆盖。只写要改的字段。 */
export interface RateOverride { perYear?: number | null; onDemand?: number | null; repairHours?: number | null; src?: string }

export interface Source {
  id: string;
  label: string;
  /** builtin = 外网这一版的公开资料和假设；intranet = 内网数据；file = 手工导入的文件。 */
  origin: 'builtin' | 'intranet' | 'file';
  /** 这一批数据的口径说明，页面上照原样显示。 */
  note: string;
  /** 数据截止到什么时候。 */
  asOf?: string;
  /** 新增或替换的故障模式（按 id 合并）。 */
  modes?: FaultMode[];
  /** 新增或替换的机制（按 id 合并）。 */
  mechs?: Mechanism[];
  /** 故障率和修复时长的覆盖（键是故障模式 id）。 */
  rates?: Record<string, RateOverride>;
}

export const BUILTIN: Source = {
  id: 'builtin', label: '外网公开资料 + 本项目假设', origin: 'builtin',
  note: '故障率和修复时长取公开文献和厂商手册，不是数据中心专有的，更不是现场实测；台数和分区按公开图纸；图纸上没有的是本项目的假设。',
};

let layers: Source[] = [BUILTIN];
const subs = new Set<() => void>();
const fire = () => subs.forEach((f) => f());

/** 现在生效的数据源，按叠加顺序（后面的覆盖前面的）。 */
export const sources = (): readonly Source[] => layers;
export const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

/** 叠一层数据源。内网那一版在启动时调它；同 id 的替换掉。 */
export function register(s: Source) {
  if (s.id === 'builtin') throw new Error('数据源：builtin 是底层，不能替换，只能往上叠');
  layers = [...layers.filter((l) => l.id !== s.id), s];
  fire();
}
export function unregister(id: string) { if (id === 'builtin') return; layers = layers.filter((l) => l.id !== id); fire(); }

const merge = <T extends { id: string }>(base: T[], add: T[] | undefined): T[] => {
  if (!add?.length) return base;
  const by = new Map(base.map((x) => [x.id, x]));
  for (const x of add) by.set(x.id, x);
  return [...by.values()];
};

/** 叠完覆盖层以后的故障模式库。页面和模型都应该问它要，而不是直接 import FAULT_MODES。 */
export function faultModes(): FaultMode[] {
  let out = FAULT_MODES;
  for (const l of layers) {
    out = merge(out, l.modes);
    if (l.rates) out = out.map((m) => (l.rates![m.id] ? { ...m, ...l.rates![m.id] } : m));
  }
  return out;
}

/** 叠完覆盖层以后的机制库。 */
export function mechanisms(): Mechanism[] {
  let out = MECHANISMS;
  for (const l of layers) out = merge(out, l.mechs);
  return out;
}

/** 某一条故障模式的取值现在是谁给的：底层还是某个覆盖层。页面上标出处用。 */
export function originOf(modeId: string): Source {
  for (let i = layers.length - 1; i >= 0; i--) {
    const l = layers[i];
    if (l.rates?.[modeId] || l.modes?.some((m) => m.id === modeId)) return l;
  }
  return BUILTIN;
}

/** 覆盖层改了多少条，用于页面上一行提示。 */
export function summary() {
  const extra = layers.filter((l) => l.id !== 'builtin');
  return {
    layers: extra.length,
    modes: new Set(extra.flatMap((l) => (l.modes ?? []).map((m) => m.id))).size,
    mechs: new Set(extra.flatMap((l) => (l.mechs ?? []).map((m) => m.id))).size,
    rates: new Set(extra.flatMap((l) => Object.keys(l.rates ?? {}))).size,
  };
}
