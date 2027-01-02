// 每次单故障试验独享一个可取消的 Worker，先传布局再加载仿真模块。
import type { GenId } from '../data/catalog.ts';
import type { Run } from './verify.ts';

export type TrialRequest = {layout:string; gen:GenId; mode:string; off:string[]; fail:string[]; sec:number};
export type TrialResponse = {result:Run}|{error:string};
const reply=(msg:TrialResponse)=>(self as unknown as {postMessage(m:TrialResponse):void}).postMessage(msg);

self.onmessage=async ({data}:MessageEvent<TrialRequest>)=>{
  const {layout,mode,gen,off,fail,sec}=data;
  try{
    (globalThis as typeof globalThis & {__AIDC_LAYOUT__:string}).__AIDC_LAYOUT__=layout;
    const {runCase}=await import('./verify.ts');
    const r=runCase(mode,{off,fail,gen,sec});
    reply({result:{...r,steps:r.steps.map(({cluster:_cluster,...s})=>s)}});
  }catch(e){
    reply({error:e instanceof Error?e.message:String(e)});
  }
};
