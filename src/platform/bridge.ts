// 内网平台的接入契约。
// 可靠性设计、可靠性评测、现网运行三环在内网另有平台，这里约定怎么把它们嵌进来：
//   1. 在 embeds 配置里给出这一环的地址和 origin；
//   2. 本平台用 iframe 打开它，并通过 postMessage 把上下文（哪一代、哪个布局、top 风险、设计方案、目标）送过去；
//   3. 对方把回馈条目、跳转请求、需要的高度送回来。
// 协议号 remap-aidc/1。对方不认这个协议也能用——不回消息就只是一个嵌进来的页面，回馈靠本平台这边手工录。

import { z } from 'zod';
import { add, payload } from './feedback.ts';
import { STAGE, type StageId } from './stages.ts';

export const PROTOCOL = 'remap-aidc/1';

/** 一环的接入配置。 */
export interface Embed {
  stage: StageId;
  /** 内网地址。本平台不校验能不能通，打不开时页面上会提示。 */
  url: string;
  /** 允许与之通信的 origin（postMessage 的 targetOrigin，也是收消息时的校验值）。必须写，不接受 '*'。 */
  origin: string;
  title: string;
  note?: string;
}

/** 送给对方的上下文：对方据此知道现在看的是哪一座、哪一代、当前的风险和设计。 */
export interface EmbedContext {
  gen: 'gen1' | 'gen2';
  layout: string;
  /** 分析排出来的 top 风险（id、名称、年损失小时）。 */
  risks: { id: string; name: string; hours: number }[];
  /** 当前的指标目标和现状。 */
  target: { facilityHours: number; availability: number };
  /** 设计环选中的机制和措施。 */
  design?: { mechOff: string[]; measures: string[] };
}

export type HostMsg =
  | { p: typeof PROTOCOL; type: 'hello'; stage: StageId; context: EmbedContext }
  | { p: typeof PROTOCOL; type: 'context'; stage: StageId; context: EmbedContext };

export type GuestMsg =
  | { p: typeof PROTOCOL; type: 'ready'; name: string; version: string }
  | { p: typeof PROTOCOL; type: 'feedback'; items: z.infer<typeof payload>[] }
  | { p: typeof PROTOCOL; type: 'navigate'; stage: StageId; anchor?: string }
  | { p: typeof PROTOCOL; type: 'height'; px: number };

const KEY = 'remap-aidc.embeds.v1';

/** 校验一条配置：地址要能解析，origin 不写就取地址的，'*' 不接受。不合格的返回 null。 */
export function normalize(e: Partial<Embed> | null | undefined): Embed | null {
  if (!e || typeof e.url !== 'string' || !e.stage) return null;
  if (!['analyze', 'design', 'verify', 'field'].includes(e.stage)) return null;
  try {
    const u = new URL(e.url);
    if (!/^https?:$/.test(u.protocol) || u.username || u.password || (e.origin != null && e.origin !== u.origin)) return null;
    return { stage: e.stage, url: u.href, origin: u.origin, title: typeof e.title === 'string' && e.title || '内网平台' };
  } catch { return null; }
}

/** 本人在页面上填的（存在浏览器里）。 */
export function loadEmbeds(): Embed[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(v) ? (v as Embed[]).map(normalize).filter((e): e is Embed => !!e) : [];
  } catch { return []; }
}
/** 部署时在站点根目录 config/embeds.json 里统一配的。启动时读一次（initEmbeds）。 */
let site: Embed[] = [];
const subs = new Set<() => void>();
let version = 0;
const fire = () => { version++; subs.forEach((f) => f()); };

export function saveEmbeds(list: Embed[]) { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* 忽略 */ } fire(); }
/** 某一环现在接的是谁：本人填的优先，其次是站点统一配的。from 说明是哪来的。 */
export const embedOf = (stage: StageId): (Embed & { from: 'local' | 'site' }) | undefined => {
  const mine = loadEmbeds().find((e) => e.stage === stage);
  if (mine) return { ...mine, from: 'local' };
  const s = site.find((e) => e.stage === stage);
  return s ? { ...s, from: 'site' } : undefined;
};
export const subscribeEmbeds = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const embedsVersion = () => version;

/** 读站点统一配置。文件不存在、格式不对都当作没配，不报错。 */
export async function fetchEmbedConfig(): Promise<Embed[]> {
  try {
    const r = await fetch('config/embeds.json', { cache: 'no-store' });
    if (!r.ok || !(r.headers.get('content-type') ?? '').includes('json')) return [];
    const v: unknown = await r.json();
    return Array.isArray(v) ? (v as Embed[]).map(normalize).filter((e): e is Embed => !!e) : [];
  } catch { return []; }
}
export async function initEmbeds() { site = await fetchEmbedConfig(); if (site.length) fire(); }

const guest = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ready'), name: z.string().max(128), version: z.string().max(48) }),
  z.object({ type: z.literal('height'), px: z.number().int().min(100).max(8000) }),
  z.object({ type: z.literal('navigate'), stage: z.enum(['analyze','design','verify','field']), anchor: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional() }),
  z.object({ type: z.literal('feedback'), items: z.array(payload).min(1).max(50) }),
]);

export function parseGuest(data: unknown, from: StageId) {
  if (!data || typeof data !== 'object' || !('p' in data) || data.p !== PROTOCOL) return null;
  const result = guest.safeParse(data);
  if (!result.success) return null;
  const m = result.data;
  if (m.type === 'feedback' && m.items.some(it => !STAGE[from].feedback.includes(it.to))) return null;
  return m;
}

export interface BridgeHandlers {
  onReady?: (name: string, version: string) => void;
  onNavigate?: (stage: StageId, anchor?: string) => void;
  onHeight?: (px: number) => void;
}

/**
 * 把一个 iframe 接上协议。回馈条目直接进回馈总线，其余交给 handlers。
 * 返回两个东西：dispose（解绑）和 send（上下文变了时再推一次）。
 */
export function connect(frame: HTMLIFrameElement, embed: Embed, ctx: () => EmbedContext, h: BridgeHandlers = {}) {
  const post = (m: HostMsg) => frame.contentWindow?.postMessage(m, embed.origin);
  const onMsg = (e: MessageEvent) => {
    if (e.source !== frame.contentWindow || e.origin !== embed.origin) return;   // 只认这个 iframe 和配置里的 origin
    const m = parseGuest(e.data, embed.stage);
    if (!m) return;
    if (m.type === 'ready') { clearTimeout(t); h.onReady?.(m.name, m.version); post({ p: PROTOCOL, type: 'hello', stage: embed.stage, context: ctx() }); }
    else if (m.type === 'feedback') for (const it of m.items) add({ ...it, from: embed.stage, gen: ctx().gen, source: 'embed' });
    else if (m.type === 'navigate') h.onNavigate?.(m.stage, m.anchor);
    else if (m.type === 'height') h.onHeight?.(m.px);
  };
  addEventListener('message', onMsg);
  // 对方不回 ready 也给它推一次，省得双方都在等
  const t = setTimeout(() => post({ p: PROTOCOL, type: 'hello', stage: embed.stage, context: ctx() }), 1200);
  return {
    dispose() { removeEventListener('message', onMsg); clearTimeout(t); },
    send() { post({ p: PROTOCOL, type: 'context', stage: embed.stage, context: ctx() }); },
  };
}
