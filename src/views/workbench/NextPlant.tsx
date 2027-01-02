// 下一代使用运行时的真实组件 ID。所有连线是仿真依赖关系，不能作为现场接线和控制图。
import { useEffect, useReducer, useRef } from 'react';
import { modeOfType } from '../../data/catalog.ts';
import { hooks, setState, useStore } from './store.ts';
import { exportSvg } from './TopologyTab.tsx';
import { Diagram } from './Diagram.tsx';
import { Cite } from './Cite.tsx';
import { openImpact } from '../stage/ImpactTab.tsx';

type Device = {id:string; name:string; short:string; type:string; status:string; mode?:string; feedOK?:boolean; live?:boolean; open?:boolean};
interface Block { x:number; y:number; name:string; devices:Device[]; risk:string; note?:string }
type Edge = [number,number,string];
const states:Record<string,string>={ok:'正常',active:'动作中',fault:'故障',warn:'降级',standby:'备用',off:'停机'};
const colors:Record<string,string>={ok:'#168569',active:'#245eca',fault:'#c83134',warn:'#ab640b',standby:'#607590',off:'#63718a'};
const pct=(n:number)=>Math.round(n*100)+'%';
const mw=(kw:number)=>(kw/1000).toFixed(2)+' MW';
export function NextPlant({sys}:{sys:'power'|'cooling'}) {
  const H=hooks.plant!,sim=H.sim,plant=useStore(s=>s.plant),c=sim.comps,cool=sys==='cooling';
  const [,tick]=useReducer((x:number)=>x+1,0), svg=useRef<SVGSVGElement>(null);
  useEffect(()=>{const t=setInterval(tick,500);return()=>clearInterval(t)},[]);
  const pod=sim.pods[plant.pod]??Object.values(sim.pods)[0] as any;
  const selected=c[plant.sel??''];
  const sn=sim.sns[selected?.sn]?.pod===pod.id?sim.sns[selected.sn]:pod.sns[(plant.focus??1)-1]??pod.sns[0];
  const id=sn.id;
  const choose=(sel:string|null,focus=sn.k,p=pod.id)=>setState({plant:{pod:p,sel,focus}});
  const blocks:Block[]=[], edges:Edge[]=[];
  const group=(x:number,y:number,name:string,risk:string,devices:Device[],note?:string)=>blocks.push({x,y,name,risk,devices,note});
  const water='#1386a3', blue='#2b64d0', violet='#7353ba';
  if(cool){
    group(30,100,'干冷器组','cool-dry',pod.towers,pod.nCT+' 台运行');
    group(30,280,'绝热喷淋','cool-heat',[pod.spray]);
    group(30,460,'补冷冷机组','cool-trim',pod.chillers,pod.nCH+' 台运行');
    group(330,190,'水力模块泵组','cool-pump',pod.hms,pod.nHM+' 组运行');
    group(330,400,'蓄冷罐','',[pod.tes],'蓄冷余量 '+pct(pod.tes.level));
    group(630,190,'热管理单元','cool-tmu',[sn.cdu],'相对流量 '+pct(sn.cdu.flow));
    group(630,400,'TMU 循环泵','cool-tmu',sn.pumps);
    group(930,190,'二次侧环路','cool-loop',[sn.sec],'液位 '+pct(sn.sec.level));
    group(930,400,'计算柜冷板','cool-loop',sn.racks,'最高结温 '+sn.temp.toFixed(1)+' ℃');
    edges.push([1,0,water],[0,3,water],[2,3,water],[4,3,water],[3,5,water],[6,5,water],[5,7,water],[7,8,water]);
  }else{
    group(30,95,'市电进线','hv-station',[c.utility]);
    group(30,245,'园区构网储能','bess',[c.bess],'SOC '+pct(c.bess.soc));
    group(30,395,'柴油发电机组','gen-set',sim.gens);
    group(30,545,'中压配电 / ATS','mv-bus',[c.mv],c.mv.live?'母线带电':'母线失电');
    for(const [i,side] of ['A','B'].entries()){
      const u=c['ups_'+id.replace('-','_')+'_'+side],x=330+i*300;
      group(x,95,'固态变压器 '+side,'pod-sst',[sn.txs[side]]);
      group(x,245,'800 V 直流母线 '+side,'pod-dcbus',[u],Math.round(u.volt)+' V · '+mw(u.load));
      group(x,395,'侧柜 CBU / BBU '+side,'sn-sidecar',[c[u.cbu],c[u.bat]],'电容 '+pct(c[u.cbu].charge)+' · 电池 '+pct(u.soc));
      group(x,545,'固态断路器 '+side,'sn-sidecar',sn.scbs[side]);
      const n=4+i*4,col=i? violet:blue;
      edges.push([3,n,col],[n,n+1,col],[n+2,n+1,col],[n+1,n+3,col],[n+3,12,col]);
    }
    group(930,545,'计算柜双路输入','rack-feed',sn.racks,mw(sn.power));
    edges.push([0,3,'#647a96'],[1,3,'#647a96'],[2,3,'#647a96']);
  }
  const idx=blocks.findIndex(b=>b.devices.some(d=>d.id===plant.sel));
  const block=blocks[idx], dev=block?selected:null;
  const related=new Set([idx]);
  for(const direction of [0,1] as const){
    const seen=new Set<number>();
    const visit=(i:number)=>{if(seen.has(i))return;seen.add(i);related.add(i);
      for(const edge of edges) if(edge[direction]===i)visit(edge[direction===1?0:1]);};
    visit(idx);
  }
  const details=dev?H.describe(dev.id):null, mode=dev && modeOfType(dev.type,'gen2');
  const risk=dev?.type==='cbu'?'sn-cbu':dev?.type==='bat'?'sn-bbu':block?.risk;
  const label=cool?'下一代制冷依赖图':'下一代供电依赖图';
  const metrics=cool?
    [['一次侧供水',pod.tfws.toFixed(1)+' ℃'],['热负荷',mw(pod.heat)],['散热能力',mw(pod.capacity)],['最高结温',sn.temp.toFixed(1)+' ℃']]:
    [['中压来源',({utility:'市电',gen:'柴发',bess:'储能'} as Record<string,string>)[c.mv.source]??'无供电'],['分区负荷',mw(pod.power)],['超节点负荷',mw(sn.power)],['可用供电',sn.feeds+' 路']];
  return <div className="wb-two pl">
    <aside className="ck-par">
      <h4>{label}<Cite level="assumed" text="下一代为项目研究情景。设备、角色、状态来自 sim.js 的 gen2 逻辑。节点位置与连线为依赖示意，未获取施工图。"/></h4>
      <label>{cool?"供冷":"供电"}分区<select value={pod.id} onChange={e=>choose(null,1,e.target.value)}>{Object.keys(sim.pods).map(p=><option key={p} value={p}>{sim.pods[p].name}</option>)}</select></label>
      <label>超节点<select value={sn.k} onChange={e=>choose(null,+e.target.value)}>{pod.sns.map((s:{id:string;k:number})=><option key={s.id} value={s.k}>{s.id}</option>)}</select></label>
      <label>设备<select value={dev?.id??''} onChange={e=>choose(e.target.value||null)}><option value="">选择设备</option>
        {blocks.map(b=><optgroup key={b.name} label={b.name}>{b.devices.map(x=><option key={x.id} value={x.id}>{x.short||x.id} · {states[x.status]??x.status}</option>)}</optgroup>)}</select></label>
      {dev && <><h4>{dev.name}</h4><p>{dev.id} · {states[dev.status]}</p>
        <table className="pl-rows"><tbody>{details?.rows.map(([key,v],i)=><tr key={i}><td>{key}</td><td>{v}</td></tr>)}</tbody></table></>}
      <div className="tr-btns">
        <button onClick={()=>H.locate(dev?.id??null,pod.id,sys)}>3D 定位</button>
        {dev && details?.injectable && mode && dev.type!=='rack' && (H.hasFault(dev.id)?
          <button onClick={()=>{H.repair(dev.id);tick()}}>修复</button>:
          <button className="danger" title={mode} onClick={()=>{H.inject(dev.id);tick()}}>注入故障</button>)}
        {risk && <button onClick={()=>openImpact(risk)}>单次后果</button>}
      </div>
      <p className="hint">节点内每个小方块对应一台设备。点击查编号、读数与故障状态。连线表示功能依赖，未模拟实际接线位置与管线长度。</p>
      <p className="hint">绿色正常，蓝色动作中，灰色备用或停机，橙色降级，红色故障。图中仅展开选中超节点的设备。</p>
    </aside>
    <main className="wb-main"><div className="wb-cards">{metrics.map(([k,v])=><div key={k}><b>{k}</b><em>{v}</em></div>)}</div>
      <div className="pl-bar"><span className="hint">模型假设 · {cool?'冷量与辅助设备关系，省略回水管':'A / B 双路供电与备电依赖，未展开中压分段'}</span><span className="grow"/>
        <button onClick={()=>choose(null)}>清除选择</button>
        <button onClick={()=>svg.current&&exportSvg(svg.current,'gen2-'+sys+'-'+id+'.svg')}>导出 SVG</button></div>
      <Diagram title={label+' · '+id}><svg className="wb-chart pl-svg" ref={svg} viewBox="0 0 1200 696" role="group" aria-label={label}>
        <defs><marker id="ng-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="10" markerHeight="10" orient="auto-start-reverse">
          <path d="M0 0L10 5L0 10Z" fill="#406184"/></marker></defs>
        <rect width="1200" height="696" fill="#fbfdff"/>
        {(cool?['冷源侧','一次侧','热交换与循环','二次侧与负载']:['园区电源','A 路','B 路','计算负载']).map((v,i)=><g key={v}>
          <rect x={18+i*300} y={20} width={264} height={650} rx={14} fill={['#f0f4f9','#edf5ff','#f1f2ff','#edf7f7'][i]}/>
          <text x={34+i*300} y={54} className="ng-label">{'0'+(i+1)+'   '+v}</text>
        </g>)}
        {edges.map(([a,b,color],i)=>{
          const A=blocks[a],B=blocks[b], same=A.x===B.x,up=A.y>B.y,hot=idx<0||related.has(a)&&related.has(b);
          const bypass=!cool&&[0,1].includes(a), trunk=!cool&&a===3,load=!cool&&b===12;
          const d=bypass?`M${A.x+240} ${A.y+47} H${276+a*7} V${B.y+38+a*10} H${B.x+240}`:
            trunk?`M150 545 V${515+i%2*8} H${B.x-24} V150 H${B.x}`:
            load?`M${A.x+120} 660 V${667+i} H1050 V660`:
            !cool&&b===a+2?`M${A.x+240} ${A.y+57} h22 V${B.y+55} H${B.x+240}`:
            same?`M${A.x+120} ${A.y+(up?0:115)} V${B.y+(up?115:0)}`:
            `M${A.x+240} ${A.y+55} H${A.x+268} V${B.y+55} H${B.x}`;
          return <path key={i} d={d} markerEnd="url(#ng-arrow)" fill="none" stroke={color} opacity={hot?1:.14} strokeWidth={hot?2.8:1.5} className={idx>=0&&hot?'ng-route':''}/>;
        })}
        {blocks.map((b,i)=>{
          const active=idx===i;
          const bad=b.devices.filter(x=>x.status==='fault'||x.status==='warn').length;
          const select=(x:Device)=>choose(x.id);
          return <g key={b.name} transform={`translate(${b.x},${b.y})`} opacity={idx<0||related.has(i)?1:.45}>
            <rect width={240} height={115} rx={10} fill="white" stroke={active?'#266ada':bad?'#d38240':'#cfdaea'} strokeWidth={active?2:1}/>
            <text x={14} y={24} className="ng-label">{b.name}</text>
            <text x={14} y={44} className="ng-code">{b.note??b.devices[0].id}</text>
            {b.devices.map((x,j)=>{
              const w=Math.min(90,211/Math.min(8,b.devices.length)),multi=b.devices.length>8;
              return <g key={x.id} className="ng-item" role="button" tabIndex={0} data-device={x.id} aria-label={x.name+' '+states[x.status]} onClick={()=>select(x)}
                onKeyDown={e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();select(x);}}}
                transform={`translate(${14+j%8*w},${54+Math.floor(j/8)*19})`}>
                <title>{x.name} · {x.id} · {states[x.status]}</title>
                <rect width={w-3} height={multi?16:26} rx={4} fill={colors[x.status]??'#668099'} stroke={x===dev?'#102849':'none'} strokeWidth={2}/>
                <text x={(w-3)/2} y={multi?12:17} textAnchor="middle" fill="white" fontSize="11">{w>72?x.short?.slice(0,9)||j+1:j+1}</text>
              </g>;
            })}
            <text x={14} y={105} className="ng-state" fill={bad?'#b24918':'#55718d'}>{bad?bad+' 台异常':b.devices.length===1?states[b.devices[0].status]:'共 '+b.devices.length+' 台'}</text>
          </g>})}
      </svg></Diagram>
    </main>
  </div>;
}
