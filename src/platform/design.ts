// 设计环的状态：针对哪条风险、上了哪些措施、目标定在哪。评测环要读它，所以放在平台层而不是某一页里。
import { MECHANISMS, forGen } from '../data/catalog.ts';
import { useSyncExternalStore } from 'react';
import { facilityLoss, facilityMeasures, type GenId } from '../remap/aidc-scenario.ts';

/** 设施侧的可用度目标。图纸和公开资料里都没有给，这是本项目定的一个标准，页面上可以改。 */
export const DEFAULT_TARGET_AVAIL = 0.9997;
export const YEAR_HOURS = 8760;
export const hoursOfAvail = (a: number) => (1 - a) * YEAR_HOURS;

export interface Design {
  gen: GenId;
  /** 上了哪些措施（可用度模型里的措施 id）。 */
  measures: string[];
  mechOff: string[];
  /** 设施侧年损失的目标小时数。 */
  targetHours: number;
  /** 当前在看哪条风险。 */
  risk: string | null;
}

const KEY = 'remap-aidc.design.v1';
const initial = (gen: GenId): Design => ({ gen, mechOff: [], measures: facilityMeasures(gen).filter((m) => m.enabled).map((m) => m.id), targetHours: +hoursOfAvail(DEFAULT_TARGET_AVAIL).toFixed(3), risk: null });

const load = (gen: GenId): Design => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY + '.' + gen) ?? localStorage.getItem(KEY) ?? 'null') as Design | null;
    if (v?.gen === gen && Array.isArray(v.measures)) {
      const defaults = initial(gen);
      return {
        gen, measures: facilityMeasures(gen).filter(m => v.measures.includes(m.id)).map(m => m.id),
        risk: typeof v.risk === 'string' ? v.risk : null,
        mechOff: forGen(MECHANISMS, gen).filter(m => m.toggle && m.on && Array.isArray(v.mechOff) && v.mechOff.includes(m.id)).map(m => m.id),
        targetHours: Number.isFinite(v.targetHours) && v.targetHours > 0 && v.targetHours <= YEAR_HOURS ? v.targetHours : defaults.targetHours,
      };
    }
  } catch { /* 读不出来就用默认 */ }
  return initial(gen);
};

let gen: GenId = 'gen1';
let state: Design = initial('gen1');
const subs = new Set<() => void>();
const fire = () => { try { localStorage.setItem(KEY + '.' + gen, JSON.stringify(state)); } catch { /* 忽略 */ } subs.forEach((f) => f()); };

/** 外壳启动时告诉它现在是哪一代（换代会重新加载页面，所以只在启动时调一次）。 */
export function init(g: GenId) { gen = g; state = load(g); subs.forEach((f) => f()); }

export const get = (): Design => state;
export const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useDesign = (): Design => useSyncExternalStore(subscribe, get, get);

export function set(patch: Partial<Design>) { state = { ...state, ...patch, gen }; fire(); }
export function toggleMechanism(id: string) {
  const m = forGen(MECHANISMS, gen).find(x => x.id === id);
  if (m?.toggle && m.on) set({ mechOff: state.mechOff.includes(id) ? state.mechOff.filter(x => x !== id) : [...state.mechOff, id] });
}
export function toggleMeasure(id: string) {
  state = { ...state, measures: state.measures.includes(id) ? state.measures.filter((m) => m !== id) : [...state.measures, id] };
  fire();
}
export function resetMeasures() { state = { ...state, measures: initial(gen).measures }; fire(); }

/** 按当前选的措施算出来的收益。base = 一条措施都不上，now = 现在选的这些，all = 全上。 */
export function benefit(d: Omit<Design, 'mechOff'> = state) {
  const base = facilityLoss(d.gen, { on: new Set() });
  const now = facilityLoss(d.gen, { on: new Set(d.measures) });
  const all = facilityLoss(d.gen, { on: new Set(facilityMeasures(d.gen).map((m) => m.id)) });
  const dflt = facilityLoss(d.gen);
  return {
    baseHours: base.hoursPerYear, hours: now.hoursPerYear, allHours: all.hoursPerYear, defaultHours: dflt.hoursPerYear,
    availability: now.availability, cut: base.hoursPerYear - now.hoursPerYear,
    gap: now.hoursPerYear - d.targetHours, meets: now.hoursPerYear <= d.targetHours,
    rows: now.rows,
  };
}
