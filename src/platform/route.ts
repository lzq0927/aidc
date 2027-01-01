// 全站路由。地址形如：
//   #/                      首页（3D 在后面当背景）
//   #/twin                  3D 数字孪生（可以带层级，例如 #/twin/pod/1）
//   #/analyze/<主页签>/<子页>  可靠性分析（就是原来的设计仿真工作台）
//   #/design、#/verify、#/field  另外三环
// 旧地址 #/workbench/... 仍然能打开，等同于 #/analyze/...

import type { StageId } from './stages.ts';

export type Route =
  | { view: 'portal' }
  | { view: 'twin'; rest: string[] }
  | { view: 'stage'; stage: StageId; rest: string[] };

const STAGE_IDS: StageId[] = ['analyze', 'design', 'verify', 'field'];

export function parse(hash = location.hash): Route {
  const segs = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  const head = segs[0] ?? '';
  if (head === 'twin') return { view: 'twin', rest: segs.slice(1) };
  if (head === 'workbench') return { view: 'stage', stage: 'analyze', rest: segs.slice(1) };
  if ((STAGE_IDS as string[]).includes(head)) return { view: 'stage', stage: head as StageId, rest: segs.slice(1) };
  return { view: 'portal' };
}

export function href(r: Route): string {
  if (r.view === 'portal') return '#/';
  if (r.view === 'twin') return ['#/twin', ...r.rest].join('/');
  return ['#' + '/' + r.stage, ...r.rest].join('/');
}

/** 换地址。replace = 不往历史里压一条（页签之间来回切用它）。 */
export function go(r: Route, replace = false) {
  const h = href(r);
  if (location.hash === h) return;
  if (replace) history.replaceState(null, '', location.pathname + location.search + h);
  else location.hash = h;
}

export function onRoute(cb: (r: Route) => void): () => void {
  const f = () => cb(parse());
  addEventListener('hashchange', f);
  return () => removeEventListener('hashchange', f);
}

export const isPortal = (r: Route) => r.view === 'portal';
