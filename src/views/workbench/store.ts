// 工作台的状态：当前形态、失效集合、流量和通信参数、保存的方案、导入的 ReMAP 对照值。
// 方案存在浏览器本地存储里；其余只在本次打开期间有效。
import { useSyncExternalStore } from 'react';
import { defaults as flowDefaults, type Params } from '../../sim/flow/ckptflow.ts';
import { COMM_DEFAULTS, type CommParams } from '../../sim/flow/comm.ts';
import type { FailedSet, SupernodeProfile } from '../../model/profile.ts';
import { ATLAS950, variant } from '../../data/profiles.ts';
import type { ImportReport } from '../../io/remap.ts';
import { FAULT_MODES, MODE } from '../../data/catalog.ts';
import { SPARE_DEFAULTS, type SpareUi } from '../../sim/flow/spare.ts';
import { CAMPUS } from '../../model/campus.ts';

/** 子页：编号、名称。编号沿用旧页签的，旧地址 #/workbench/<编号> 仍然能打开。 */
export const TABS = [['arch', '总体架构'], ['sum', '整座可靠性结论'], ['weak', '薄弱点排序'], ['risk', '年均风险'], ['impact', '单次后果'], ['inbox', '收到的回馈'], ['spec', '规格与来源'], ['src', '来源清单'],
  ['rela', '指标分解与分配'], ['fault', '故障域'], ['compare', '方案对比'],
  ['relc', '计算侧可靠性'], ['net', '组网详图'], ['cab', '计算柜内部'], ['path', '通信路径'], ['comm', '训练通信'], ['flow', '检查点流量'], ['train', '训练容错'], ['serve', '推理容错'], ['spare', '备份容量'],
  ['power', '供电单线图'], ['pfm', '供电故障与机制'], ['prel', '供电可靠性'],
  ['cool', '冷却系统图'], ['cfm', '制冷故障与机制'], ['crel', '制冷可靠性'],
  ['gen', '两代对比'], ['g2arch', '下一代架构图'], ['g2pfm', '下一代供电故障与机制'], ['g2cfm', '下一代制冷故障与机制'], ['g2risk', '下一代风险'], ['g2rel', '下一代可靠性']] as const;
/** 主页签：整体、分解、计算、供电、制冷；下一代放最后。整体与设施按全局代际计算。 */
export const GROUPS = [
  ['all', '整体', ['arch', 'sum', 'weak', 'risk', 'impact', 'inbox', 'spec', 'src']], ['split', '分解', ['rela', 'fault', 'compare']],
  ['compute', '计算', ['relc', 'net', 'cab', 'path', 'comm', 'flow', 'train', 'serve', 'spare']],
  ['power', '供电', ['power', 'pfm', 'prel']], ['cooling', '制冷', ['cool', 'cfm', 'crel']],
  ['next', '下一代', ['gen', 'g2arch', 'g2pfm', 'g2cfm', 'g2risk', 'g2rel']],
] as const;
export const groupOf = (tab: string) => GROUPS.find((g) => (g[2] as readonly string[]).includes(tab)) ?? GROUPS[0];
export type Tab = (typeof TABS)[number][0];

export interface Scheme { id: string; name: string; cabinets: number; l2PerIcab: 4 | 8; failed: FailedSet; flow: Params; comm: CommParams; spare?: SpareUi; createdAt: string }
export interface State {
  tab: Tab;
  cabinets: number;            // 1 / 4 / 8 / 16 个计算柜
  l2PerIcab: 4 | 8;            // 互联柜口径：每柜 4 台（图和官网规格）或 8 台（华为云正文）
  failed: FailedSet;           // 在组网图上标的失效，流量仿真和训练通信都用它
  flow: Params;
  comm: CommParams;
  spare: SpareUi;              // 备份容量页的参数
  schemes: Scheme[];
  remap: ImportReport | null;  // 导入的 ReMAP 模型给出的对照值
  /** 冷却 / 供电系统图：看哪个冷源分区（象限 / POD）、选中哪台设备（图上的节点编号或仿真部件编号）、放大第几个超节点（不写时跟着选中的设备，再不然是第 1 个）。 */
  plant: { pod: string; sel: string | null; focus?: number };
}

const KEY = 'aidc.workbench.schemes.v1';
const loadSchemes = (): Scheme[] => { try { const v = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };

let state: State = { tab: 'arch', cabinets: 16, l2PerIcab: 4, failed: {}, flow: flowDefaults(), comm: { ...COMM_DEFAULTS }, spare: { ...SPARE_DEFAULTS, supernodes: CAMPUS.snPerPod * CAMPUS.simulatedPods /* 备份容量页默认算逐柜仿真的范围 */ }, schemes: typeof localStorage === 'undefined' ? [] : loadSchemes(), remap: null, plant: { pod: '1', sel: null } };
const subs = new Set<() => void>();

export const getState = () => state;
export function setState(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const p = typeof patch === 'function' ? patch(state) : patch;
  state = { ...state, ...p };
  if (p.cabinets != null && p.cabinets !== state.flow.cabs) state = { ...state, flow: { ...state.flow, cabs: p.cabinets }, failed: {} };   // 换规模：失效集合里的编号不再对得上，清空
  if (p.schemes) try { localStorage.setItem(KEY, JSON.stringify(state.schemes)); } catch { /* 存不下就只留在内存里 */ }
  subs.forEach((f) => f());
}
export const useStore = <T,>(sel: (s: State) => T): T => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => sel(state));

/** 外壳接进来的回调：在 3D 里定位某个机柜。 */
export const hooks: { locate: null | ((kind: 'rack' | 'ic', index: number) => void); /** 推理容错页：回到 3D 看同一时刻；ep 是要定位的卡，null 只进机柜。 */ serve3d: null | ((ep: number | null) => void); /** 训练容错页：回到 3D 看出故障的那张卡；rank 为 null 只进机柜。 */ train3d: null | ((rank: number | null) => void); /** 冷却 / 供电系统图：读正在运行的仿真，并能跳回 3D。 */ plant: null | PlantHooks; /** 总体架构页：跳到 3D 里对应的层级。 */ arch: null | ((level: 'park' | 'group' | 'building' | 'pod' | 'sn') => void) } = { locate: null, serve3d: null, train3d: null, plant: null, arch: null };
/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
export interface PlantHooks { sim: any; describe(id: string): { name: string; status: string; rows: [string, string][]; injectable: boolean } | null; hasFault(id: string): boolean; inject(id: string): void; repair(id: string): void; /** 回到 3D：comp 为 null 时只定位到 POD。 */ locate(comp: string | null, pod: string, sys: 'cooling' | 'power'): void }
/** 把导入报告里对上的每卡 FIT 写进运行中的故障模式库（故障库面板和"按 FIT 加权随机注入"随之变化）。返回写了几条。 */
export function applyRemapFit(): number {
  const rep = state.remap; if (!rep) return 0;
  let n = 0;
  for (const x of rep.matched) { const m = MODE[x.aidc]; if (m) { m.fit = x.fitNew; m.src = `ReMAP · ${rep.model}`; n++; } }
  setState({ remap: { ...rep, applied: true } as ImportReport & { applied: boolean } });
  return n;
}
/** 故障模式库里每卡 FIT 的合计（没有 FIT 的设施级条目不计）。备份容量页用它做默认故障率。 */
export const libraryFit = () => FAULT_MODES.reduce((a, m) => a + (m.fit ?? 0), 0);
/** 当前的超节点形态。 */
export const profileOf = (s: Pick<State, 'cabinets' | 'l2PerIcab' | 'flow'>): SupernodeProfile => variant(ATLAS950, { cabinets: s.cabinets, nics: s.flow.nic === 16 ? 16 : 8, l2PerInterconnectCabinet: s.l2PerIcab });

export const failedCount = (f: FailedSet) => (f.icab?.length ?? 0) + (f.l2?.length ?? 0) + (f.blade?.length ?? 0) + (f.link?.length ?? 0) + (f.io?.length ?? 0) + (f.paramPort?.length ?? 0);
/** 在失效集合里切换一项。 */
export function toggleFailed(kind: keyof FailedSet, id: string | number) {
  setState((s) => { const list = [...((s.failed[kind] as (string | number)[] | undefined) ?? [])], i = list.indexOf(id); if (i >= 0) list.splice(i, 1); else list.push(id); return { failed: { ...s.failed, [kind]: list } }; });
}

export function saveScheme(name: string) {
  const s = state, sc: Scheme = { id: `s${Date.now().toString(36)}`, name: name.trim() || `方案 ${s.schemes.length + 1}`, cabinets: s.cabinets, l2PerIcab: s.l2PerIcab, failed: structuredClone(s.failed), flow: { ...s.flow }, comm: { ...s.comm }, spare: { ...s.spare }, createdAt: new Date().toISOString() };
  setState({ schemes: [...s.schemes, sc] });
  return sc;
}
export const removeScheme = (id: string) => setState((s) => ({ schemes: s.schemes.filter((x) => x.id !== id) }));
/** 把保存的方案载回当前状态。换规模会清空失效集合，所以失效集合放在第二步写。 */
export function loadScheme(sc: Scheme) {
  setState({ cabinets: sc.cabinets, l2PerIcab: sc.l2PerIcab, flow: { ...sc.flow }, comm: { ...sc.comm }, spare: { ...SPARE_DEFAULTS, ...sc.spare } });   // 旧方案没有存备份参数，按默认
  setState({ failed: structuredClone(sc.failed) });
}
