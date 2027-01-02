import { useSyncExternalStore } from 'react';
import { recoveryKey, parseRecoveryMap, validRecovery, type Recovery, type RecoveryMap } from '../../platform/impact.ts';
import type { GenId } from '../../remap/aidc-scenario.ts';
import { toast } from '../shared/toast.ts';

const cache = new Map<string,RecoveryMap>();
const listeners = new Set<()=>void>();
function subscribe(fn:()=>void) { listeners.add(fn); return ()=>{listeners.delete(fn);}; }
function read(gen:GenId) {
  const key = recoveryKey(gen);
  if (!cache.has(key)) {
    try { cache.set(key,parseRecoveryMap(JSON.parse(localStorage.getItem(key) ?? '{}'),gen)); }
    catch { cache.set(key,{}); }
  }
  return cache.get(key)!;
}
export const useRecovery = (gen:GenId) => useSyncExternalStore(subscribe,()=>read(gen));
export function updateRecovery(gen:GenId,id:string,input:Recovery|null) {
  const key = recoveryKey(gen), map = {...read(gen)};
  if (input && validRecovery(input)) map[id]=input;
  else if (input) throw new RangeError('请检查目标和情景参数');
  else delete map[id];
  cache.set(key,map);
  try { localStorage.setItem(key,JSON.stringify(map)); }
  catch { toast('浏览器存储不可用，参数仅在本次会话有效'); }
  listeners.forEach(fn=>fn());
}
