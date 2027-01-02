// 内存里的评测结果按输入缓存，切换环节后仍能查看。重载或切换布局会创建新会话。
import { useSyncExternalStore } from 'react';
import type { Case } from './cases.ts';
import type { CaseVerdict } from './verify.ts';
import type { Design } from './design.ts';

interface Evidence { key:string; verdict:CaseVerdict; scenario:Case; sec:number; design:Design }
const listeners = new Set<()=>void>();
function subscribe(fn:()=>void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
let evidence: Evidence[] = [];
let results: Record<string,CaseVerdict> = {};
export const useResults = () => useSyncExternalStore(subscribe,()=>results);
export const useEvidence = () => useSyncExternalStore(subscribe,()=>evidence);

export function record(key:string, verdict:CaseVerdict, scenario:Case, sec:number, design:Design) {
  evidence = [{key,verdict,scenario,sec,design}, ...evidence.filter(x=>x.key!==key)].slice(0,200);
  results = Object.fromEntries(evidence.map(e=>[e.key,e.verdict]));
  listeners.forEach(fn=>fn());
}
