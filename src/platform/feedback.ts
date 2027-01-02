// 回馈总线：四个环节之间往回送的条目。
// 谁都可以往里写（本平台的某一环、或者 iframe 接进来的内网平台），收的那一环在自己的页面上看到并决定采纳还是退回。
// 存在浏览器本地存储里；内网接入后由各自的平台持久化，这里只作为展示和中转。

import { useSyncExternalStore } from 'react';
import { z } from 'zod';
import { STAGE, type StageId } from './stages.ts';

/** 回馈的种类。决定收到的那一环要做什么。 */
export type FeedbackKind = 'review' | 'defect' | 'gap' | 'fail' | 'rate' | 'mode' | 'scenario';

export const KIND: Record<FeedbackKind, { label: string; hint: string; act: string }> = {
  review: { label: '结果复核', hint: '核对评测证据与模型假设', act: '复核评测结果' },
  defect: { label: '设计有错', hint: '自检或评测发现设计本身的问题', act: '改设计' },
  gap: { label: '收益不够', hint: '按现在的设计算出来离目标还差一截', act: '重排优先级或加措施' },
  fail: { label: '评测没过', hint: '机制在这条故障下没兜住，或者动作比设计慢', act: '改设计参数或换机制' },
  rate: { label: '取值要改', hint: '现网实测的故障率、修复时长和模型里的不一样', act: '换取值重算' },
  mode: { label: '要补故障', hint: '现网出现了库里没有的故障模式', act: '补进故障库' },
  scenario: { label: '要还原场景', hint: '现网这个场景要在评测里跑一遍', act: '加一条评测用例' },
};

/** 回馈指向的对象：风险项、故障模式、机制、措施或者某一层。 */
export interface FeedbackTarget { kind: 'risk' | 'mode' | 'mech' | 'measure' | 'layer'; id: string; name: string }

export interface Feedback {
  id: string;
  gen?: 'gen1' | 'gen2';
  modeId?: string;
  from: StageId;
  to: StageId;
  kind: FeedbackKind;
  title: string;
  detail: string;
  target?: FeedbackTarget;
  /** 建议把什么改成什么（有具体取值时才写）。 */
  change?: { field: string; was: string; now: string };
  at: string;
  status: 'open' | 'accepted' | 'rejected';
  /** demo = 内置的示例闭环；local = 本平台某一环自己产生；embed = iframe 接进来的平台送来。 */
  source: 'demo' | 'local' | 'embed';
}

export type FeedbackInput = Omit<Feedback, 'id' | 'at' | 'status'> & { at?: string; status?: Feedback['status'] };

const KEY = 'remap-aidc.feedback.v1';

/** 内置的示例闭环：下一代侧柜超级电容（CBU）。用的是模型里真有的风险项和取值，不是编的场景。 */
export const SEED: Feedback[] = [
  {
    id: 'seed-cbu-gap', gen: 'gen2', from: 'design', to: 'analyze', kind: 'gap', source: 'demo',
    at: '2026-11-18T02:10:00.000Z', status: 'open',
    title: 'CBU 只上在线健康监测，离设施侧目标还差一截',
    detail: '按"在线健康监测 + 分批更换"这一条措施算，侧柜超级电容这一项的年损失从 0.353 小时降到约 0.18 小时，整座设施侧从 2.83 降到约 2.65 小时。目标是 2.63 小时以内（设施侧可用度 99.97%，本项目定的标准），单靠这一条差一点，要么把削峰限频的门限往前提，要么同时处理二次侧管路。',
    target: { kind: 'risk', id: 'sn-cbu', name: '侧柜超级电容（CBU）' },
    change: { field: '设施侧年损失（小时）', was: '2.83', now: '约 2.65（目标 2.63）' },
  },
  {
    id: 'seed-cbu-fail', gen: 'gen2', from: 'verify', to: 'design', kind: 'fail', source: 'demo',
    at: '2026-12-02T07:40:00.000Z', status: 'open',
    title: '关掉削峰限频后，CBU 不可用叠加母线故障会把训练打断',
    detail: '拿组合场景 g2_cbu（超节点 1-1 的 CBU-B 失效，随后直流母线 A 故障）跑两遍。开着削峰限频（I-PCAP）：另一路接管后尖峰时母线欠压，限频动作 1 次并成功，训练只是变慢；关掉以后同一时刻变成"训练中断，step 数停止增长"。两种情况最后都靠倒换到热备超节点恢复，2 小时窗口下的结论一样，差别在过程——所以这条机制要算在"保住任务不断"里，不能只当成优化。',
    target: { kind: 'mech', id: 'I-PCAP', name: '尖峰限频（削峰）' },
  },
  {
    id: 'seed-cbu-rate', gen: 'gen2', from: 'field', to: 'analyze', kind: 'rate', source: 'demo',
    at: '2026-12-20T09:05:00.000Z', status: 'open',
    title: '现网实测：超级电容容量衰减比手册快，建议把寿命按 8 年算',
    detail: '现网同批侧柜运行两年后抽检，容量保持率低于手册给的曲线，按现在的衰减速度推到容量告警门限大约是 8 年，不是模型里用的 12 年。换成 8 年后，CBU 这一项的年损失从 0.353 小时涨到约 0.53 小时，在下一代设施侧里从第二位升到和二次侧管路同一量级。',
    target: { kind: 'mode', id: 'CBU', name: '侧柜超级电容（CBU）失效' },
    change: { field: '更换前寿命（年）', was: '12', now: '8' },
  },
  {
    id: 'seed-cbu-scenario', gen: 'gen2', from: 'field', to: 'verify', kind: 'scenario', source: 'demo',
    at: '2026-12-20T09:20:00.000Z', status: 'open',
    title: '要求评测还原：CBU 容量衰减到门限以下时遇到市电晃电',
    detail: '现网出现过一次晃电，衰减后的 CBU 支撑时间不足，靠柜内 BBU 顶住。希望评测里按"CBU 容量降到 60% + 市电晃电 2 秒"跑一遍，看备电接力的顺序和时间。',
    target: { kind: 'mech', id: 'P-CBU', name: '侧柜超级电容支撑' },
  },
];

const stage = z.enum(['analyze', 'design', 'verify', 'field']);
const name = z.string().trim().min(1).max(512);
const id = z.string().regex(/^[a-zA-Z0-9_.:-]{1,128}$/);
export const payload = z.object({
  to: stage, kind: z.enum(['review', 'defect', 'gap', 'fail', 'rate', 'mode', 'scenario']),
  title: name, detail: z.string().max(16000), modeId: id.optional(),
  target: z.object({ kind: z.enum(['risk', 'mode', 'mech', 'measure', 'layer']), id, name }).optional(),
  change: z.object({ field: name, was: z.string().max(512), now: name }).optional(),
});
const stored = payload.extend({
  id, from: stage, gen: z.enum(['gen1','gen2']).optional(),
  at: z.iso.datetime(), source: z.enum(['demo','local','embed']), status: z.enum(['open','accepted','rejected']),
}).refine(f => STAGE[f.from].feedback.includes(f.to));

const load = (): Feedback[] => {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw == null) return SEED.slice();
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.flatMap(raw => {
      const parsed = stored.safeParse(raw);
      return parsed.success ? [parsed.data] : [];
    }) : SEED.slice();
  } catch { return SEED.slice(); }
};

let items: Feedback[] = typeof localStorage === 'undefined' ? SEED.slice() : load();
const subs = new Set<() => void>();
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(items)); } catch { if (typeof window !== 'undefined') window.dispatchEvent(new Event('aidc:feedback-unsaved')); } };
const fire = () => { save(); subs.forEach((f) => f()); };

export const all = (): readonly Feedback[] => items;
/** 某一环收到的回馈。only 不写时连已处理的一起给。 */
export const inbox = (to: StageId, only?: Feedback['status']) => items.filter((f) => f.to === to && (!only || f.status === only));
/** 某一环发出去的回馈。 */
export const outbox = (from: StageId) => items.filter((f) => f.from === from);
/** 某一环有几条还没处理——首页和各环顶栏上的角标。 */
export const openCount = (to: StageId) => items.filter((f) => f.to === to && f.status === 'open').length;

export function add(input: FeedbackInput): Feedback {
  if (!STAGE[input.from].feedback.includes(input.to)) throw new Error('不支持此回馈方向');
  const f: Feedback = { ...input, at: input.at ?? new Date().toISOString(), status: input.status ?? 'open', id: `fb-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}` };
  items = [f, ...items];
  fire();
  return f;
}

export function setStatus(id: string, status: Feedback['status']) {
  items = items.map((f) => (f.id === id ? { ...f, status } : f));
  fire();
}

export function remove(id: string) { items = items.filter((f) => f.id !== id); fire(); }

/** 回到内置的示例闭环。页面上给一个"恢复示例"按钮用。 */
export function reset() { items = [...items.filter(x => !SEED.some(s => s.id === x.id)), ...SEED]; fire(); }

export const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
/** 整张表。引用只在内容变化时才换，组件自己筛（筛出来的新数组不能直接当快照，会一直重渲染）。 */
export const useFeedback = (): readonly Feedback[] => useSyncExternalStore(subscribe, () => items, () => items);
