// 每次交互式评测使用独立进程，取消单个长窗口时不会清掉其他运行的结果。
import { verifyCase, type CaseVerdict, type VerifyProgress } from './verify.ts';
import type { Req, Res } from './verify.worker.ts';
import type { GenId } from '../data/catalog.ts';
import { CAMPUS } from '../model/campus.ts';

interface Options {
  signal?: AbortSignal;
  progress?: (p:VerifyProgress)=>void;
}

export async function run(modeId:string, mechIds:string[], gen:GenId, sec?:number, disabled:string[]=[], options:Options={}):Promise<CaseVerdict> {
  const {signal,progress}=options;
  signal?.throwIfAborted();
  if(typeof Worker==='undefined'){
    if(typeof document!=='undefined')throw new Error('浏览器不支持后台评测，请启用 Web Worker。');
    return verifyCase(modeId,mechIds,gen,sec,disabled,progress);
  }
  const worker=new Worker(new URL('./verify.worker.ts',import.meta.url),{type:'module'});
  const request:Req={modeId,mechIds,gen,sec,disabled,layout:CAMPUS.layout};
  let abort:()=>void;
  try{
    return await new Promise<CaseVerdict>((resolve,reject)=>{
      abort=()=>reject(signal?.reason??new DOMException('取消评测','AbortError'));
      signal?.addEventListener('abort',abort,{once:true});
      worker.onmessage=({data}:MessageEvent<Res>)=>{
        if('progress' in data)progress?.(data.progress);
        else if(data.ok)resolve(data.v);
        else reject(new Error(data.error));
      };
      worker.onerror=()=>reject(new Error('评测进程运行失败'));
      worker.onmessageerror=()=>reject(new Error('无法读取评测结果'));
      worker.postMessage(request);
    });
  }finally{
    signal?.removeEventListener('abort',abort!);
    worker.terminate();
  }
}
