import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import {sceneLabel} from '../shell/scene-switch.ts';
import {get} from '../../platform/design.ts';
import {sources,originOf,BUILTIN} from '../../platform/source.ts';
import {CAMPUS,levels} from '../../model/campus.ts';
import {SOURCES, INCIDENTS, OUTAGE_STATS, FIELD_ROWS, LEVEL_NAME, citeOf, FIELD} from '../../data/field-data.ts';
import {FAULT_MODES, MECHANISMS, forGen, modeFor, modeOfType, mechFor} from '../../data/catalog.ts';
import {facilityOf, provenanceOf} from '../../remap/aidc-scenario.ts';
import {getState, hooks, TABS} from '../workbench/store.ts';
import './provenance.css';

type Entry = {label:string; text:string; url?:string};
const design = 'docs/design/';
const drawing = {label:'读图记录 · '+design+'14', text:'华为《3D 数据中心概要设计图库》强电与暖通。供电单元组成、柴发 8 用 1 备与单组带 4 个单元有放大复核记录。其余数量含读图计数。位置、时间与控制逻辑含假设。',url:'https://ccs.huaweicloud.com/ierp/index/3dDataCenterDesignDrawings.html'};
const concept = {label:'概念设计 · '+design+'12', text:'下一代的直流供电、储能和制冷采用项目推演方案。图中功能关系来自仿真，不能用于施工或保护整定。'};
const spec = {label:'规格与拓扑 · src/model/atlas950.ts', text:'Atlas 950 SuperPoD 的公开规格及差异对照见「整体 / 规格与来源」。机柜数与故障点可在工作台调整，通信时延和训练、推理吞吐为模型估算。'};
const annual = {label:'模型换算 · src/remap/aidc-scenario.ts', text:'按年折算任务损失。计算侧按每卡 FIT 与恢复阶梯，设施侧按设备数、事件频率、冗余接管及受影响范围换算。具体参数可在下方按设备名检索。'};
const single = {label:'条件情景 · src/platform/impact.ts',text:'假定自动接管已失败。单次卡时按受影响卡数乘受限小时计算。目标默认 60 分钟，延误、备用路径和证据为本浏览器录入。危险提示是工程复核清单，未评估人身伤害概率或安全等级。'};
const sim = {label:'离散仿真 · src/sim/sim.js', text:'设备状态、负荷、温度、动作与时间均为仿真值。计算柜模型的降频线 85 °C、保护线 105 °C，仅用于场景对比。'};
const assets = {label:'空间示意 · src/views/twin3d/site.js',text:'园区采用参数化几何，首组团细化到设备，其余为外观。建筑、道路、植被、管线走向和材质用于定位和演示，不能据此量测。外部素材见 assets/manifest.json。'};
const field = {label:'事件与回馈 · src/data/field-data.ts', text:'公开案例和统计含跨行业数据，原始出处及适用范围见完整清单。录入记录由本地用户或接入平台提供，引用、处置和复测需要责任人确认。'};
const library = {label:'故障与机制 · src/data/catalog.ts', text:'按架构筛选故障库与机制库。FIT 表示每十亿器件小时故障数，按需失败是单次动作概率。机制开关代表当前方案，演示值需要现网校准。'};

function context() {
  const view=document.body.dataset.view;
  const key=view==='analyze'?getState().tab:view;
  const {gen,risk}=get();
  const g=key?.startsWith('g2')?'gen2':gen;
  const structure=g==='gen2'?concept:drawing;
  const lv=levels(), count=(id:string)=>lv.find(x=>x.id===id)!.count;
  const scale:Entry={label:'模型规模 · src/model/campus.ts',
    text:`${count('building')} 栋 × ${CAMPUS.podsPerBuilding} 个分区 × ${CAMPUS.snPerPod} 个超节点 × ${lv.find(x=>x.id==='sn')!.cards} 卡 = ${lv[0].cards.toLocaleString('zh-CN')} 卡。设施后果和 3D 按此折算。整座模型另有可选计算拓扑，切换后卡数会变化。`};
  const electrical:Entry={label:'供电边界 · 园区模型假设',text:'年均分析从园区 220 kV 站评估，单线图和事件模型从组团 110 kV 进线展开。两者仅作停电场景对照。上级电源配置、站间独立性和切换策略均待现场确认。'};
  const pages:Record<string,Entry[]>={
    portal:[scale,structure,assets],twin:[sim,assets,scale,structure,library],arch:[scale,structure,spec],sum:[annual,scale,library],weak:[annual,scale,library],
    gen:[drawing,concept,annual],g2arch:[concept],spec:[spec],src:[field,drawing],
    fault:[structure,annual,spec],power:[structure,electrical,sim],cool:[structure,sim],impact:[single,annual,scale],risk:[annual,single],
    design:[{label:'方案输入 · src/platform/design.ts',text:'年度目标和措施来自本地方案。预计收益按当前措施重算，变更后需重新评测。'},annual,single,library],
    verify:[{label:'验证口径 · src/platform/verify.ts',text:'按选定时间窗对比机制开关。业务结论、设备暴露与未完成的恢复过程分别记录。'},sim,single,library],
    field:[field,sim],inbox:[field],
  };
  const entries=pages[key??'']??('net cab path comm flow train serve spare compare'.split(' ').includes(key??'')?[spec,sim]:[annual,structure,library]);
  const rows:Entry[]=[];
  const tab=TABS.find(t=>t[0]===key);
  const focus=document.querySelector<HTMLElement>(view==='analyze'?'.wb-body .st-pick.on[data-risk]':'#stages .st-pick.on[data-risk]')?.dataset.risk;
  const comp=key==='twin'?document.querySelector<HTMLElement>('#twin-ui')?.dataset.selected:key==='power'||key==='cool'?getState().plant.sel:null;
  const type=comp && hooks.plant?.sim.comps[comp]?.type;
  const mode=type && modeOfType(type,g);
  for(const f of facilityOf(g)){
    const record={label:f.name+' · '+f.id,text:f.unitNote+'。'+provenanceOf(f)};
    rows.push(record);
    if(f.id===(focus||risk)&&['impact','risk','design','verify'].includes(key??'')) entries.unshift(record);
  }
  for(const m0 of forGen(FAULT_MODES,g)){
    const m=modeFor(m0,g);
    const source=originOf(m.id);
    const record={label:m.obj+' · '+m.name+' · '+m.id,text:[source!==BUILTIN&&source.label,m.src||(!m.field?'ReMAP 故障库 · src/data/library.ts':''),m.field&&citeOf(m.field),m.fit!=null&&m.fit+' FIT',m.perYear!=null&&m.perYear+' 次/年',m.onDemand!=null&&'按需失败 '+m.onDemand].filter(Boolean).join(' · ')};
    if(m.id===mode)entries.unshift({...record,label:comp+' / '+record.label});
    rows.push(record);
  }
  for(const m0 of forGen(MECHANISMS,g)){
    const m=mechFor(m0,g);
    rows.push({label:'机制 · '+m.name+' · '+m.id,text:[m.src||'项目机制库 · src/data/library.ts',m.field&&FIELD[m.field]&&citeOf(m.field),m.desc].filter(Boolean).join(' · ')});
  }
  for(const r of FIELD_ROWS) rows.push({label:r.name+' · '+r.id,text:citeOf(r.id)+' '+r.refs.join(' ')});
  for(const s of SOURCES) rows.push({label:s.device+' · '+s.id,text:LEVEL_NAME[s.verified]+' · '+s.source+' '+s.note,url:s.url});
  for(const i of INCIDENTS) rows.push({label:i.date+' · '+i.operator+' · '+i.site,text:LEVEL_NAME[i.verified]+' · '+i.cause+' · '+i.source,url:i.url});
  for(const o of OUTAGE_STATS) rows.push({label:o.dataYear+' · '+o.metric,text:LEVEL_NAME[o.verified]+' · '+o.source+' · '+o.note,url:o.url});
  return {entries,rows,title:tab?.[1]??document.querySelector('#ab-nav button.on')?.textContent??'本页'};
}

function Panel({citation,close}:{citation?:Entry;close:()=>void}){
  const [data]=useState(context), [q,Q]=useState('');
  const search=q.trim().toLowerCase();
  const hits=search?data.rows.filter(r=>(r.label+' '+r.text).toLowerCase().includes(search)):[...(citation?[citation]:[]),...data.entries];
  return <>
    <header><strong id="origin-title">信息来源</strong><button aria-label="关闭信息来源" onClick={close}>×</button></header>
    <small>{sceneLabel()}　/　{data.title}</small>
    <input type="search" aria-label="检索来源" value={q} placeholder="查设备、故障、机制、事故、文献编号…" onChange={e=>Q(e.target.value)}/>
    <div className="origin-list" key={search}>
      {search&&<small>找到 {hits.length} 项</small>}
      {hits.map((r,i)=><article key={i}><b>{r.label}</b><p>{r.text}</p>
        {r.url&&/^https?:\/\//i.test(r.url)&&<a target="_blank" rel="noopener noreferrer" href={r.url}>查看公开资料 ↗</a>}</article>)}
    </div>
    <footer>{sources().map(s=><small key={s.id}>{s.label} {s.asOf}</small>)}<a href="#/analyze/all/src" onClick={close}>完整来源清单 →</a></footer>
  </>;
}
export function showSources(citation?:Entry){
  if(document.querySelector('#origin'))return;
  const dialog=document.createElement('dialog');
  dialog.id='origin';dialog.setAttribute('aria-labelledby','origin-title');
  document.body.append(dialog);
  const root=createRoot(dialog);
  dialog.onclose=()=>{root.unmount();dialog.remove();};
  dialog.onkeydown=e=>{
    e.stopPropagation();
    if(e.key==='Escape'){e.preventDefault();dialog.close();}
  };
  dialog.onclick=e=>{
    if(e.target!==dialog)return;
    const r=dialog.getBoundingClientRect();
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();
  };
  root.render(<Panel citation={citation} close={()=>dialog.close()}/>);
  dialog.showModal();
}
