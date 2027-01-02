// 主线程这边调 worker 跑评测用例。worker 起不来（例如在没有 worker 的环境里）就退回到同步跑。
import { verifyCase, type CaseVerdict } from './verify.ts';
import type { Req, Res } from './verify.worker.ts';
import type { GenId } from '../data/catalog.ts';

let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, { ok: (v: CaseVerdict) => void; no: (e: Error) => void }>();

function ensure(): Worker | null {
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./verify.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<Res>) => {
      const w = waiting.get(e.data.id); if (!w) return;
      waiting.delete(e.data.id);
      if (e.data.ok) w.ok(e.data.v); else w.no(new Error(e.data.error));
    };
    worker.onerror = () => { for (const w of waiting.values()) w.no(new Error('评测进程起不来')); waiting.clear(); worker = null; };
  } catch { worker = null; }
  return worker;
}

const layoutOf = () => { try { return localStorage.getItem('aidc.layout') === 'pod' ? 'pod' : 'wuhu'; } catch { return 'wuhu'; } };

/** 跑一条用例。modeId 以 preset: 开头的是组合场景。 */
export async function run(modeId: string, mechIds: string[], gen: GenId, sec?: number, disabled: string[] = []): Promise<CaseVerdict> {
  const w = ensure();
  if (!w) return verifyCase(modeId, mechIds, gen, sec, disabled);
  const id = ++seq;
  const req: Req = { id, modeId, mechIds, gen, sec, disabled, layout: layoutOf() };
  return new Promise<CaseVerdict>((ok, no) => { waiting.set(id, { ok, no }); w.postMessage(req); });
}
