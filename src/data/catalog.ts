// 所有消费者（含 Web Worker）从同一个入口取得启动时的库和按 id 建立的索引。
// 内网配置只允许覆盖已知类型的参数，新增行为仍需在仿真内核里实现。
import { z } from 'zod';
import { MODE as baseModes, MECH as baseMechs, type GenId } from './library.ts';
import { faultModes, mechanisms, register, subscribe } from '../platform/source.ts';
export * from './library.ts';

const text = z.string().min(1).max(2000).regex(/^[^<>]*$/);
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/).refine(s => !(s in Object.prototype));
const hours = z.number().nonnegative().max(1e6);
const probability = z.number().min(0).max(1);
const schema = z.strictObject({
  id, label: text, note: text, asOf: text.optional(),
  modes: z.array(z.strictObject({
    id, base: id.optional(), name: text, symptom: text.optional(), effect: text.optional(),
    fit: hours.optional(), detect: hours.optional(),
  })).default([]),
  rates: z.record(id,z.strictObject({
    perYear: hours.optional(), onDemand: probability.optional(), repairHours: hours.optional(),
  })).default({}),
  mechs: z.array(z.strictObject({
    id, p: probability.optional(), real: hours.optional(), desc: text.optional(), name: text.optional(),
  })).default([]),
  facility: z.array(z.strictObject({
    gen: z.enum(['gen1','gen2']), id, mtbfYears: hours.positive().optional(), repairHours: hours.optional(), absorbed: probability.optional(),
  })).default([]),
});

// 改名称或说明时保持按需动作采样原有的数据源。
const demandPatches = new WeakSet<object>();
export function parseCatalog(raw: unknown) {
  const cfg = schema.parse(raw);
  if (cfg.id === 'builtin') throw new Error('覆盖数据源不能使用 builtin 标识');
  const src = [cfg.label, cfg.asOf, cfg.note].filter(Boolean).join(' · ');
  const modes = cfg.modes.map(({base, ...patch}) => {
    const m = baseModes[base ?? patch.id];
    if (!m || (base && baseModes[patch.id])) throw new Error('无效的故障模板 ' + patch.id);
    return { ...m, ...patch, src, g2: undefined };
  });
  for (const key of Object.keys(cfg.rates)) {
    if (!baseModes[key] && !modes.some(m=>m.id === key)) throw new Error('未知故障码 ' + key);
  }
  const mechs = cfg.mechs.map(({id, ...patch}) => {
    const m = baseMechs[id];
    if (!m) throw new Error('未知机制 ' + id);
    const mech = { ...m, ...patch, src, g2: m.g2 && { ...m.g2, ...patch, src } };
    if (patch.p != null) demandPatches.add(mech);
    return mech;
  });
  for (const keys of [modes.map(m=>m.id), mechs.map(m=>m.id), cfg.facility.map(f=>f.gen+'/'+f.id)]) {
    if (new Set(keys).size !== keys.length) throw new Error('覆盖项重复');
  }
  return { ...cfg, modes, mechs, origin: 'intranet' as const };
}

const file = Object.values(import.meta.glob('../../data/platform.override.json', { eager: true, import: 'default' }))[0];
const config = file === undefined ? null : parseCatalog(file);
if (config) register(config);
export const facilityOverrides = (gen: GenId) => config?.facility.filter(f => f.gen === gen) ?? [];
export const catalogLabel = config?.label;

export let FAULT_MODES = faultModes();
export let MECHANISMS = mechanisms();
const index = <T extends { id:string }>(xs: T[]) => Object.fromEntries(xs.map(x => [x.id,x]));
export let MODE = index(FAULT_MODES);
export let MECH = index(MECHANISMS);
subscribe(() => {
  FAULT_MODES = faultModes();
  MECHANISMS = mechanisms();
  MODE = index(FAULT_MODES);
  MECH = index(MECHANISMS);
});

export function demandOverride(id: string, gen: GenId) {
  if (!demandPatches.has(MECH[id])) return undefined;
  const m = MECH[id];
  const p = gen === 'gen2' ? m?.g2?.p ?? m?.p : m?.p;
  return p == null ? undefined : 1 - p;
}
export function repairOverride(id?: string) {
  if (!id || MODE[id] === baseModes[id]) return undefined;
  const value = MODE[id]?.repairHours;
  if (value != null && value !== baseModes[id]?.repairHours) return value * 3600;
}
