// 场景文件：一次仿真的全部输入。可以保存、加载，随证据包一起导出，在别处重新打开复算。
import { z } from 'zod';

export const SCENARIO_VERSION = 'aidc-scenario.v1';

const id = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_.-]+$/, '标识只能包含字母、数字、点、下划线和连字符');
const source = z.object({ kind: z.enum(['official', 'derived', 'assumed', 'remap']), ref: z.string().optional(), note: z.string().optional() }).strict();
/** 带来源的数值。 */
const sourced = z.object({ value: z.number().finite(), unit: z.string().max(16), src: source }).strict();

export const checkpointSchema = z.object({
  intervalSec: z.number().positive().max(86400),                 // 保存间隔
  sizeGB: z.number().positive().max(1e7),                        // 整份检查点大小
  buffer: z.enum(['none', 'node', 'cabinet', 'supernode']),      // 缓冲位置
  bufferPerNodeGB: z.number().min(0).max(1e5),
  target: z.enum(['ssd', 'service', 'param']),                   // 落盘位置和走哪张网
  replica: z.enum(['none', 'cabinet', 'supernode']),             // 内存副本
  restoreFixedSec: z.number().min(0).max(86400),                 // 加载以外的固定耗时
}).strict();
export type CheckpointPolicy = z.infer<typeof checkpointSchema>;

export const jobSchema = z.object({
  id, name: z.string().trim().min(1).max(80),
  kind: z.enum(['train', 'infer']),
  sn: z.string().regex(/^\d+-\d+$/),                             // 所在超节点 'POD-序号'
  tier: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]).default(2),   // 调度的网络层级约束
  priority: z.number().int().min(0).max(3),
  load: z.number().min(0).max(1),                                // 训练：NPU 利用率；推理：负载占容量的比例
  checkpoint: checkpointSchema.optional(),
}).strict();
export type Job = z.infer<typeof jobSchema>;

export const scenarioSchema = z.object({
  version: z.literal(SCENARIO_VERSION),
  name: z.string().trim().min(1).max(120),
  seed: z.number().int().min(0).max(0xffffffff),
  site: z.object({
    buildings: z.number().int().min(1).max(8), podsPerBuilding: z.number().int().min(1).max(16), supernodesPerPod: z.number().int().min(1).max(8),
    upsRatedKW: z.number().positive(), chillersPerPod: z.number().int().min(1).max(8), standbySupernodes: z.array(z.string()).default([]),
  }).strict(),
  profile: id,                                                   // 超节点形态的标识
  jobs: z.array(jobSchema).max(256),
  mechanisms: z.record(id, z.object({ on: z.boolean().optional(), params: z.record(z.string(), z.number().finite()).optional() }).strict()).default({}),   // 只写和默认不同的
  assumptions: z.record(z.string(), sourced).default({}),         // 官方没给的数：存储侧带宽等
  faults: z.array(z.object({ at: z.string().min(1).max(120), mode: id.optional(), timeSec: z.number().min(0) }).strict()).default([]),   // 空表示交互注入
}).strict();
export type Scenario = z.infer<typeof scenarioSchema>;

/** 官方没给、需要按项目改的数。键在流量仿真和事件仿真里使用。 */
export const DEFAULT_ASSUMPTIONS: Scenario['assumptions'] = {
  hostMemGBs: { value: 600, unit: 'GB/s', src: { kind: 'derived', note: '每节点 Host 内存读写带宽：2 个 CPU × 12 通道 × DDR5-6400 理论约 1200 GB/s，取一半' } },
  ssdGBs: { value: 12, unit: 'GB/s', src: { kind: 'assumed', note: '每节点 SSD 读写带宽：4 块盘 × 每块约 3 GB/s' } },
  storageBackendGBs: { value: 400, unit: 'GB/s', src: { kind: 'assumed', note: '远端存储集群能承受的总读写速率' } },
  crossCabinetShare: { value: 0.2, unit: '', src: { kind: 'assumed', note: '满带宽时跨柜通信占一个训练 step 的比例' } },
};
export const DEFAULT_CHECKPOINT: CheckpointPolicy = { intervalSec: 600, sizeGB: 10000, buffer: 'node', bufferPerNodeGB: 128, target: 'service', replica: 'none', restoreFixedSec: 240 };

const JOB_TPL: [string, 'train' | 'infer', number, number][] = [
  ['LLM 预训练', 'train', 0, 0.95], ['多模态预训练', 'train', 1, 0.9], ['在线推理服务', 'infer', 0, 0.7], ['模型微调', 'train', 2, 0.85], ['推荐模型训练', 'train', 1, 0.9], ['智能体推理服务', 'infer', 0, 0.65],
  ['具身智能训练', 'train', 1, 0.92], ['科学计算', 'train', 2, 0.8], ['自动驾驶仿真训练', 'train', 1, 0.9], ['模型评测', 'train', 2, 0.75], ['代码大模型训练', 'train', 0, 0.93], ['语音大模型推理', 'infer', 0, 0.6],
];

/** 默认场景：2 栋楼 × 8 个 POD × 4 个超节点，偶数 POD 的 4 号超节点做热备，其余每个超节点一个任务。 */
export function defaultScenario(): Scenario {
  const site = { buildings: 2, podsPerBuilding: 8, supernodesPerPod: 4, upsRatedKW: 7200, chillersPerPod: 4, standbySupernodes: [] as string[] };
  const pods = site.buildings * site.podsPerBuilding, jobs: Job[] = [], seen: Record<string, number> = {};
  for (let p = 1; p <= pods; p++) for (let k = 1; k <= site.supernodesPerPod; k++) {
    const sn = `${p}-${k}`;
    if (p % 2 === 0 && k === site.supernodesPerPod) { site.standbySupernodes.push(sn); continue; }
    const [base, kind, priority, load] = JOB_TPL[jobs.length % JOB_TPL.length], seq = (seen[base] = (seen[base] || 0) + 1);
    jobs.push({ id: `job${jobs.length + 1}`, name: `${base} ${String.fromCharCode(64 + seq)}`, kind, sn, tier: 2, priority, load, ...(kind === 'train' ? { checkpoint: { ...DEFAULT_CHECKPOINT } } : {}) });
  }
  return { version: SCENARIO_VERSION, name: '默认场景', seed: 42, site, profile: 'atlas950-1024', jobs, mechanisms: {}, assumptions: structuredClone(DEFAULT_ASSUMPTIONS), faults: [] };
}

/** 读入并校验。不合法时抛出带字段路径的说明。 */
export function parseScenario(input: unknown): Scenario {
  const obj = typeof input === 'string' ? JSON.parse(input) : input;
  const version = (obj as { version?: unknown } | null)?.version;
  if (version !== SCENARIO_VERSION) throw new Error(`不认识的场景文件版本：${String(version)}（需要 ${SCENARIO_VERSION}）`);
  const r = scenarioSchema.safeParse(obj);
  if (!r.success) throw new Error('场景文件不合法：' + r.error.issues.map((i) => `${i.path.join('.') || '(根)'} ${i.message}`).join('；'));
  const ids = new Set<string>();
  for (const j of r.data.jobs) { if (ids.has(j.id)) throw new Error(`场景文件不合法：任务标识重复 ${j.id}`); ids.add(j.id); }
  return r.data;
}

// 键按字母序输出，同一份场景得到同一段文字，哈希才稳定
const stable = (v: unknown): unknown => (Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as object).sort().map((k) => [k, stable((v as Record<string, unknown>)[k])])) : v);
export const serializeScenario = (s: Scenario, pretty = true) => JSON.stringify(stable(s), null, pretty ? 2 : undefined);

/** 场景的指纹：写进证据包，证明结果对应哪份输入。 */
export async function scenarioHash(s: Scenario): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(serializeScenario(s, false)));
  return 'sha256:' + [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
