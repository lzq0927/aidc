// 模型资产清单（docs/design/09 第 5 节）：哪种设备用哪个模型文件、真实尺寸、来源。
// 清单里没有的设备退回代码生成的外形，所以资产可以一台一台补。这里只有清单的定义和校验；加载和替换在 3D 一侧。
import { z } from 'zod';
import { derive, type SupernodeProfile } from './profile.ts';

export const ASSETS_VERSION = 'aidc-assets.v1';
const device = z.object({
  file: z.string().regex(/^[A-Za-z0-9_.\-/]+\.glb$/, '模型文件应是 .glb'),
  size: z.tuple([z.number().positive(), z.number().positive(), z.number().positive()]),   // 宽、高、深（米）
  route: z.enum(['vendor', 'modeled', 'procedural']),                                     // 厂商模型 / 参照建模 / 代码生成
  source: z.string().min(1).max(300),                                                     // 来源和授权说明
}).strict();
const fileName = (ext: string) => z.string().regex(new RegExp(`^[A-Za-z0-9_.\\-/]+\\.(${ext})$`)).refine((f) => !f.includes('..') && !f.startsWith('/'), '路径不能跳出资产目录');
/** 场景级素材：真实拍摄的天空（光照用 .hdr，背景用 .jpg）和成套的物理材质贴图。键是 3D 里的材质名。 */
const scene = z.object({
  sky: z.object({
    env: fileName('hdr'), background: fileName('jpg|png'),
    sunAzimuthDeg: z.number().min(-180).max(360), sunElevationDeg: z.number().min(5).max(90),   // 图里太阳的方位：主光和阴影要跟它一致
    source: z.string().min(1).max(300),
  }).strict().optional(),
  materials: z.record(z.string(), z.object({
    map: fileName('jpg|png').optional(), normal: fileName('jpg|png').optional(), rough: fileName('jpg|png').optional(),
    tile: z.number().positive(),                                                           // 一张贴图在现实里铺多少米
    source: z.string().min(1).max(300),
  }).strict()).optional(),
}).strict();
export const manifestSchema = z.object({ version: z.literal(ASSETS_VERSION), devices: z.record(z.string(), device), scene: scene.optional() }).strict();
/** 清单里引用到的全部文件。 */
export function manifestFiles(m: AssetManifest): string[] {
  const out = Object.values(m.devices).map((d) => d.file), sc = m.scene;
  if (sc?.sky) out.push(sc.sky.env, sc.sky.background);
  for (const t of Object.values(sc?.materials ?? {})) for (const f of [t.map, t.normal, t.rough]) if (f) out.push(f);
  return [...new Set(out)];
}
export type AssetManifest = z.infer<typeof manifestSchema>;

export function parseManifest(input: unknown): AssetManifest {
  const obj = typeof input === 'string' ? JSON.parse(input) : input;
  const r = manifestSchema.safeParse(obj);
  if (!r.success) throw new Error('资产清单不合法：' + r.error.issues.map((i) => `${i.path.join('.') || '(根)'} ${i.message}`).join('；'));
  return r.data;
}

/** 可交互部件的节点命名约定：程序靠名字找到要点击、抽出、变色的部件。数量取自超节点形态。 */
export function requiredNodes(kind: string, p: SupernodeProfile): string[] {
  const d = derive(p), n = <T,>(len: number, f: (i: number) => T): T[] => Array.from({ length: len }, (_, i) => f(i + 1));
  if (kind === 'rack') return [
    ...n(p.nodesPerCabinet, (i) => `node_${i}`), ...n(p.nodesPerCabinet, (i) => n(p.npusPerNode, (u) => `node_${i}/npu_${u}`)).flat(),
    ...n(p.scaleUp.bladesPerCabinet, (i) => `sfu_${i}`), ...n(p.scaleUp.bladesPerCabinet, (i) => n(d.bladePorts, (o) => `sfu_${i}/optic_${o}`)).flat(),
    ...n(p.scaleOut.ioBladesPerCabinet, (i) => `io_${i}`), 'anchor_supply', 'anchor_return', 'anchor_power_A', 'anchor_power_B', 'anchor_fiber',
  ];
  if (kind === 'ic') return [...n(p.scaleUp.l2PerInterconnectCabinet, (i) => `l2_${i}`), 'anchor_supply', 'anchor_return', 'anchor_power_A', 'anchor_power_B', 'anchor_fiber'];
  return [];
}

/**
 * 检查一个模型是否符合约定：外形尺寸和清单一致（允许 2% 误差），该有的命名节点都有。
 * nodeNames = 模型里全部节点的路径（父/子），bbox = 模型的包围盒尺寸 [宽, 高, 深]。返回问题列表，空表示通过。
 */
export function checkModel(kind: string, entry: AssetManifest['devices'][string], p: SupernodeProfile, nodeNames: string[], bbox: [number, number, number]): string[] {
  const bad: string[] = [], names = new Set(nodeNames);
  entry.size.forEach((v, i) => { if (Math.abs(bbox[i] - v) / v > 0.02) bad.push(`${['宽', '高', '深'][i]} ${bbox[i].toFixed(3)} 米，清单是 ${v} 米`); });
  if (entry.route !== 'procedural') {
    const missing = requiredNodes(kind, p).filter((x) => !names.has(x));
    if (missing.length) bad.push(`缺少 ${missing.length} 个命名节点：${missing.slice(0, 5).join('、')}${missing.length > 5 ? ' …' : ''}`);
  }
  return bad;
}

/** 内置清单：目前全部是代码生成的外形，尺寸取官方规格。有了模型文件，在这里登记即可。 */
export const BUILTIN_MANIFEST: AssetManifest = {
  version: ASSETS_VERSION,
  devices: {},
};
/** 某种设备现在走的是哪条路线。 */
export const routeOf = (m: AssetManifest, kind: string) => m.devices[kind]?.route ?? 'procedural';
