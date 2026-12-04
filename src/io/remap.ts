// 和 ReMAP 的文件对接（docs/design/07）。
// 导入：读 ReMAP 的统一模型（remap-core.v1），把每卡 FIT 对到 AIDC 的故障模式上，并取出检查点相关的参数作对照。
// 导出：把超节点形态的数量关系写成 ReMAP 的拓扑字段。
// ReMAP 的字段定义抄自 D:\code\sys_reliability\packages\core\src\model.ts（2026-12-04）；ReMAP 改了定义，这里要跟着改，tests/unit/remap.test.ts 用一份真实模型文件把关。
import { z } from 'zod';
import type { FaultMode } from '../data/library.ts';
import { derive, type SupernodeProfile } from '../model/profile.ts';

export const REMAP_VERSION = 'remap-core.v1';
export const REMAP_LEVELS = ['replay', 'process', 'elastic', 'restart', 'manual'] as const;
const LEVEL_FIELDS = ['success', 'hours', 'failHours', 'impact'] as const;
/** ReMAP 的措施可以改的参数。 */
export const REMAP_PARAMS: string[] = ['fit', 'coverage', 'detectHours', 'lateDetectHours', 'reworkHours', 'impact', 'overhead', ...REMAP_LEVELS.flatMap((l) => LEVEL_FIELDS.map((f) => `${l}.${f}`))];
export const REMAP_CATEGORIES = ['prevent', 'detect', 'recover', 'contain', 'checkpoint'] as const;
/** 比例类参数取值 0–1；其余是小时数（0–8760）或 FIT。 */
export const isRatioParam = (p: string) => p === 'coverage' || p === 'impact' || p === 'overhead' || p.endsWith('.success') || p.endsWith('.impact');

const level = z.object({ success: z.number(), hours: z.number(), failHours: z.number(), impact: z.number() }).passthrough();
const mode = z.object({
  id: z.string(), moduleId: z.string(), name: z.string(), kind: z.enum(['hard', 'slow', 'sdc']), fit: z.number(),
  coverage: z.number(), detectHours: z.number(), lateDetectHours: z.number(), reworkHours: z.number(), impact: z.number(),
  ladder: z.object({ replay: level, process: level, elastic: level, restart: level, manual: level }).passthrough(),
}).passthrough();
const measure = z.object({
  id: z.string(), name: z.string(), category: z.string(), modeIds: z.array(z.string()),
  effects: z.array(z.object({ param: z.string(), op: z.enum(['reduce', 'set', 'add', 'subtract']), value: z.number() })),
  enabled: z.boolean(), evidence: z.string(),
}).passthrough();
// 只校验 AIDC 用到的字段；多出来的字段原样保留
const remapModel = z.object({
  schemaVersion: z.string(), name: z.string().optional(),
  scenario: z.object({ cards: z.number(), hours: z.number(), overhead: z.number() }).passthrough(),
  modules: z.array(z.object({ id: z.string(), name: z.string() }).passthrough()),
  modes: z.array(mode), measures: z.array(measure),
}).passthrough();
export type RemapModel = z.infer<typeof remapModel>;

export function parseRemapModel(input: unknown): RemapModel {
  const obj = typeof input === 'string' ? JSON.parse(input) : input;
  const v = (obj as { schemaVersion?: unknown } | null)?.schemaVersion;
  if (v !== REMAP_VERSION) throw new Error(`不认识的 ReMAP 模型版本：${String(v)}（需要 ${REMAP_VERSION}）`);
  const r = remapModel.safeParse(obj);
  if (!r.success) throw new Error('ReMAP 模型文件不合法：' + r.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || '(根)'} ${i.message}`).join('；'));
  return r.data;
}

/**
 * AIDC 的故障模式对到 ReMAP 的哪一条。两边粒度不同：AIDC 为了能注入到具体位置拆得更细，所以多条 AIDC 模式可以对到同一条 ReMAP 模式，
 * 导入时把那一条的 FIT 按 AIDC 现有的比例分给它们。null 表示 ReMAP 里没有（设施级条目、官方清单新补的对象）。
 */
export const MODE_MAP: Record<string, string | null> = {
  'CORE-sdc': 'aicore-sdc',
  'CORE-hard': 'npu-fault', 'SRAM-hard': 'npu-fault', 'MODULE-hard': 'npu-fault',
  'MEMT-hard': 'hbm-uce', 'MEMP-hard': 'hbm-uce',
  'CPU-hard': 'node-fault', 'DDR-hard': 'node-fault', 'SSD-hard': 'node-fault', 'NIC-hard': 'node-fault',
  'CORE-slow': 'node-slow', 'NODE-slow': 'node-slow',
  'IOD-hard': 'iod-fault', 'BOXIO-hard': 'iod-fault',
  'OPT-hard': 'optical-fault', 'FABRIC-hard': 'fabric-fault', 'STORAGE-hard': 'storage-fault',
  'POWER-hard': 'power-fault', 'MGMT-hard': 'management-fault', 'SW-hard': 'software-fault',
  'UTIL-hard': 'site-power-outage',
};

export interface ImportReport {
  model: string;
  matched: { aidc: string; remap: string; fitOld: number | null; fitNew: number }[];
  aidcOnly: string[];        // AIDC 有、ReMAP 没有：保持原值
  remapOnly: string[];       // ReMAP 有、AIDC 没有对应：不导入
  /** ReMAP 现在的检查点相关取值（秒），给工作台做对照。baseline = 没有启用措施时；measure = 启用的检查点措施给出的值。 */
  checkpoint: { overhead: number; restartSec: number; reworkSec: number; measure: null | { id: string; name: string; overhead?: number; restartSec?: number; reworkSec?: number; evidence: string } };
}

/** 对照 ReMAP 模型和 AIDC 的故障模式库，给出导入报告。不改动任何数据。 */
export function importReport(model: RemapModel, library: FaultMode[]): ImportReport {
  const byId = new Map(model.modes.map((m) => [m.id, m])), used = new Set<string>();
  const groups = new Map<string, FaultMode[]>(), aidcOnly: string[] = [];
  for (const m of library) {
    const r = MODE_MAP[m.id];
    if (!r || !byId.has(r)) { aidcOnly.push(m.id); continue; }
    groups.set(r, [...(groups.get(r) ?? []), m]); used.add(r);
  }
  const matched: ImportReport['matched'] = [];
  for (const [rid, list] of groups) {
    const total = list.reduce((s, m) => s + (m.fit ?? 0), 0), fit = byId.get(rid)!.fit;
    for (const m of list) matched.push({ aidc: m.id, remap: rid, fitOld: m.fit, fitNew: +(total > 0 ? (fit * (m.fit ?? 0)) / total : fit / list.length).toFixed(1) });
  }
  const ref = model.modes.find((m) => m.kind === 'hard' && m.ladder.restart.success > 0) ?? model.modes[0];
  const ck = model.measures.find((m) => m.category === 'checkpoint' && m.enabled) ?? model.measures.find((m) => m.category === 'checkpoint') ?? null;
  const eff = (p: string) => ck?.effects.find((e) => e.param === p && e.op === 'set')?.value;
  return {
    model: model.name ?? '(未命名)', matched, aidcOnly, remapOnly: model.modes.map((m) => m.id).filter((id) => !used.has(id)),
    checkpoint: {
      overhead: model.scenario.overhead, restartSec: ref.ladder.restart.hours * 3600, reworkSec: ref.reworkHours * 3600,
      measure: ck ? { id: ck.id, name: ck.name, overhead: eff('overhead'), restartSec: eff('restart.hours') != null ? eff('restart.hours')! * 3600 : undefined, reworkSec: eff('reworkHours') != null ? eff('reworkHours')! * 3600 : undefined, evidence: ck.evidence } : null,
    },
  };
}

/** 按报告生成一份新的故障模式库：只换 FIT，其余不动；来源标成 ReMAP 模型的名字。 */
export function applyImport(report: ImportReport, library: FaultMode[]): FaultMode[] {
  const fit = new Map(report.matched.map((x) => [x.aidc, x.fitNew]));
  return library.map((m) => (fit.has(m.id) ? { ...m, fit: fit.get(m.id)!, src: `ReMAP · ${report.model}` } : m));
}

/** 超节点形态 → ReMAP 的 SupernodeTopology 字段。supernodesPerPod 不导出：ReMAP 的 Pod 是平台分组，和 AIDC 的 POD 不是一个概念。 */
export function topologyForRemap(p: SupernodeProfile) {
  const d = derive(p);
  return {
    cardsPerSupernode: d.npus, cardsPerRack: d.npusPerCabinet, cardsPerNode: p.npusPerNode, cardsPerBoard: p.npusPerNode,
    scaleUpSwitchesPerRack: p.scaleUp.bladesPerCabinet, interconnectRacksPerSupernode: d.interconnectCabinets, l2DevicesPerSupernode: d.l2Devices,
    ioBladesPerRack: p.scaleOut.ioBladesPerCabinet, planesPerSupernode: d.planes,
    opticalLinksPerNode: d.links ? d.cabinetUplinks / p.nodesPerCabinet : 0,
    source: `AIDC 形态 ${p.id}（${p.name}）；数量取自昇腾官网规格和华为云组网拓扑文档。互联柜按每柜 ${p.scaleUp.l2PerInterconnectCabinet} 台互联设备计`,
  };
}
