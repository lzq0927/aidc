// 内网平台的接入契约。
// 可靠性设计、可靠性评测、现网反馈三环在内网另有平台，这里约定怎么把它们嵌进来：
//   1. 在 embeds 配置里给出这一环的地址和 origin；
//   2. 本平台用 iframe 打开它，并通过 postMessage 把上下文（哪一代、哪个布局、top 风险、设计方案、目标）送过去；
//   3. 对方把回馈条目、跳转请求、需要的高度送回来。
// 协议号 remap-aidc/1。对方不认这个协议也能用——不回消息就只是一个嵌进来的页面，回馈靠本平台这边手工录。

import { add, type FeedbackInput } from './feedback.ts';
import type { StageId } from './stages.ts';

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
  | { p: typeof PROTOCOL; type: 'feedback'; items: FeedbackInput[] }
  | { p: typeof PROTOCOL; type: 'navigate'; stage: StageId; anchor?: string }
  | { p: typeof PROTOCOL; type: 'height'; px: number };

const KEY = 'remap-aidc.embeds.v1';

/** 读接入配置：先看本地存的（页面上可以填），再看部署时放的 /config/embeds.json。 */
export function loadEmbeds(): Embed[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(v) ? (v as Embed[]) : [];
  } catch { return []; }
}
export function saveEmbeds(list: Embed[]) { try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* 忽略 */ } }
export const embedOf = (stage: StageId) => loadEmbeds().find((e) => e.stage === stage && e.url);

/** 部署时在站点根下放 config/embeds.json 也能配，省得每个人自己填。启动时读一次。 */
export async function fetchEmbedConfig(): Promise<Embed[]> {
  try {
    const r = await fetch('config/embeds.json', { cache: 'no-store' });
    if (!r.ok) return [];
    const v: unknown = await r.json();
    return Array.isArray(v) ? (v as Embed[]) : [];
  } catch { return []; }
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
    const m = e.data as GuestMsg | undefined;
    if (!m || m.p !== PROTOCOL) return;
    if (m.type === 'ready') { h.onReady?.(m.name, m.version); post({ p: PROTOCOL, type: 'hello', stage: embed.stage, context: ctx() }); }
    else if (m.type === 'feedback') for (const it of m.items) add({ ...it, from: embed.stage, source: 'embed' });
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
