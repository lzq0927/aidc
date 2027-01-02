// 评测的用例在这个 worker 里跑：一条用例要把整座园区的仿真推进一两个小时，同步跑会把界面卡住。
// 布局（象限 / POD）在 worker 里读不到本地存储，所以由主线程在第一条消息里带过来，之后才 import 仿真。
import type { CaseVerdict, Run } from './verify.ts';
import type { GenId } from '../data/catalog.ts';

export interface Req { id: number; modeId: string; mechIds: string[]; gen: GenId; sec?: number; disabled: string[]; layout: string }
export type Res = { id: number; ok: true; v: CaseVerdict } | { id: number; ok: false; error: string };

type Mod = typeof import('./verify.ts');
let mod: Mod | null = null;

/** Step 里的 cluster 字段可能放着不能结构化克隆的东西，回传前去掉。 */
const clean = (r: Run | null): Run | null => (r ? { ...r, steps: r.steps.map(({ cluster: _c, ...s }) => s) } : null);

self.onmessage = async (e: MessageEvent<Req>) => {
  const { id, modeId, mechIds, gen, sec, disabled, layout } = e.data;
  try {
    if (!mod) {
      (globalThis as unknown as { __AIDC_LAYOUT__?: string }).__AIDC_LAYOUT__ = layout;
      mod = await import('./verify.ts');
    }
    const v = mod.verifyCase(modeId, mechIds, gen, sec, disabled);
    const res: Res = { id, ok: true, v: { ...v, on: clean(v.on)!, off: clean(v.off) } };
    (self as unknown as { postMessage(m: Res): void }).postMessage(res);
  } catch (err) {
    (self as unknown as { postMessage(m: Res): void }).postMessage({ id, ok: false, error: String((err as Error)?.message ?? err) });
  }
};
