import { useEffect, useMemo, useState } from 'react';
import { useDesign, set } from '../../platform/design.ts';
import { campusCards, consequence, example, hazardOf, impacts, validRecovery, type Recovery } from '../../platform/impact.ts';
import { facilityOf, type GenId, type FacilitySpec } from '../../remap/aidc-scenario.ts';
import { CAMPUS } from '../../model/campus.ts';
import { risks } from '../../platform/risks.ts';
import { go } from '../../platform/route.ts';
import { add } from '../../platform/feedback.ts';
import { Cite } from '../workbench/Cite.tsx';
import { toast } from '../shared/toast.ts';
import { updateRecovery, useRecovery } from './recovery.ts';
import './impact.css';

const fmt = (v:number, digits=1) => v.toLocaleString('zh-CN',{maximumFractionDigits:digits});
export const duration = (m:number) => m>0 && m*60<0.01 ? '<0.01 秒' : m>=60 ? fmt(m/60,2)+' 小时' : m>0 && m<1 ? fmt(m*60,2)+' 秒' : fmt(m,2)+' 分钟';
export function openImpact(id:string) {
  set({risk:id});
  go({view:'stage',stage:'analyze',rest:['all','impact']});
}

type Item = ReturnType<typeof impacts>[number];
export function ImpactStrip({groups}:{groups?:string[]}) {
  const d = useDesign(), conf = useRecovery(d.gen);
  const items = impacts(d.gen,conf,d.measures).filter(x=>!groups || groups.includes(x.spec.group));
  const top = items[0];
  if (!top) return null;
  return <div className="im-strip">
    <span><b>自动恢复失效时</b> · 按单次卡时，{top.spec.name}影响最大。{top.spec.blast}，设施恢复 {duration(top.restore)}，损失约 {fmt(top.cardHours)} 卡时。</span>
    <button onClick={()=>openImpact(top.spec.id)}>单次后果与 Safety ↗</button>
  </div>;
}

export function ImpactBrief({id,gen,stage}:{id:string;gen:GenId;stage:'design'|'verify'|'analyze'}) {
  const conf = useRecovery(gen), f=facilityOf(gen).find(x=>x.id===id);
  if (!f) return null;
  const r=conf[id]??example, x=consequence(f,r), h=hazardOf(f,gen);
  function send() {
    if (stage==='analyze') return;
    add({gen,from:stage,to:'analyze',kind:'review',source:'local',target:{kind:'risk',id,name:f!.name},
      title:'复核单次后果 · '+f!.name,detail:impactText(f!,r,gen)});
    toast('已送达分析收件箱');
  }
  return <div className="im-brief">
    <div><strong>自动恢复失效</strong> · {f.blast} · {duration(x.restore)} · {fmt(x.cardHours)} 卡时
      <button onClick={()=>openImpact(id)}>查看情景 ↗</button></div>
    <div><b>Safety 待核验</b> · {h.title} · {r.evidence?'已登记参考记录':'缺少现场记录'}{x.late>0?' · 超出'+(conf[id]?'设定':'示例')+'目标 '+duration(x.late):''}
    {stage!=='analyze' && <button onClick={send}>提请复核</button>}</div>
  </div>;
}
function impactText(f:FacilitySpec,r:Recovery,gen:GenId) {
  const x=consequence(f,r),h=hazardOf(f,gen);
  return [f.blast,'自动恢复失效后预计 '+duration(x.restore),'单次损失约 '+fmt(x.cardHours)+' 卡时',
    '情景目标 '+duration(r.rto),'附加延误 '+duration(r.delay),'替代路径 '+(r.alternate==null?'无':duration(r.alternate)),
    h.threat,'需核对 '+h.required,'记录 '+(r.evidence||'待补')].join(' · ');
}
function Editor({item,gen}:{item:Item;gen:GenId}) {
  const {spec:f,input:r,hazard}=item;
  const [rto,R]=useState(String(r.rto)),[delay,D]=useState(String(r.delay)),[alt,A]=useState(String(r.alternate??'')),[evidence,E]=useState(r.evidence);
  const draft={rto:Number(rto),delay:Number(delay),alternate:alt===''?null:Number(alt),evidence:evidence.trim()};
  const valid=delay!=='' && validRecovery(draft);
  const changed=JSON.stringify(r)!==JSON.stringify(draft);
  const x=valid?consequence(f,draft):null;
  const base=consequence(f);
  const {targetHours}=useDesign();
  const max=Math.max(x?.restore??0,base.restore,draft.rto||0,1);
  return <>
    <div className="im-inputs">
      <label>恢复目标 · 分钟<input type="number" min="0.01" step="any" value={rto} onChange={e=>R(e.target.value)}/></label>
      <label>额外延误 · 分钟<input type="number" min="0" step="any" value={delay} onChange={e=>D(e.target.value)}/></label>
      <label>替代路径可用 · 分钟<input type="number" min="0.01" step="any" placeholder="无替代路径" value={alt} onChange={e=>A(e.target.value)}/></label>
    </div>
    {x ? <div className="im-chart">
      <div className="im-chart-header"><strong>{f.noRestart?'受限运行':'设施功能恢复'}</strong>
        <span className={x.late?'im-warn':''}>{x.late?'超过目标 '+duration(x.late):'在情景目标内'}{changed?' · 未保存':''}</span></div>
      {([['恢复目标',draft.rto],['原模型估时',base.restore],['本次情景',x.restore]] as const).map(([name,m],i)=>
        <div key={name} className="im-bar"><span>{name}</span><div><i style={{width:(100*m/max)+'%',background:['#7992ac','#3470dd',x.late?'#d87a24':'#088778'][i]}}/></div><b>{duration(m)}</b></div>)}
      <div className="im-stats">
        <span>受影响等效卡数<b>{fmt(f.blastCards)}</b></span>
        <span>损失卡时<b>{fmt(x.cardHours)}</b></span>
        <span>全任务等效损失<b>{duration(x.taskHours*60)}</b></span>
      </div>
      <div className="im-compare">
        <div>所选措施下，该项年均损失 <b>{duration(item.annual.hoursPerYear*60)}</b>。本次情景等效损失相当于设施全年预算的 <b>{fmt(100*x.taskHours/targetHours,2)}%</b>。</div>
        <small>预算按当前设计目标 {duration(targetHours*60)} 计算。比例用于比较单次冲击，未乘发生概率。</small>
      </div>
    </div>:<p role="alert">目标与替代路径用时须大于零，额外延误不能为负，最长 525,600 分钟。</p>}
    <p className="im-hint">恢复时间取修复加额外延误与替代路径就绪时间中的较早值。默认 60 分钟目标仅供演示。替代路径须具备独立供给能力，填写自事件起的总用时。</p>
    <div className="im-hazard">
      <strong>Safety 复核 · {hazard.title}</strong>
      <p>{hazard.threat}</p><p>需要核验{hazard.required}。时间达标不能代替安全审核。</p>
      <label>演练或审核依据<input value={evidence} maxLength={240} placeholder="记录编号、日期或来源，限本机保存" onChange={e=>E(e.target.value)}/></label>
    </div>
    {changed&&<p className="im-hint" role="status">当前为试算，切换设施前请保存。上方汇总和导出仅使用已保存值与示例值。</p>}
    <div className="im-actions"><button className="primary" disabled={!valid||!changed} onClick={()=>{updateRecovery(gen,f.id,draft);toast('已更新情景，年均基线不变')}}>保存情景</button>
      <button onClick={()=>{R(String(example.rto));D(String(example.delay));A('');E('');}}>填入示例值</button>
      <button disabled={!valid} onClick={()=>{if(changed)updateRecovery(gen,f.id,draft); set({risk:f.id});go({view:'stage',stage:'design',rest:['plan',f.id]})}}>{changed?'保存并进入设计':'进入设计'} →</button>
    </div>
    <details className="im-method"><summary>计算过程与数据出处</summary>
      <p>{f.fault}。{f.redundancy}</p>
      <p>规模按 {fmt(campusCards)} 卡计算，{f.unitNote}。<Cite level={f.basis} text={f.unitNote}/>影响范围采用设施模型的情景假设。{f.noRestart?'降频损失按等效卡数计算，不加重启。':'任务重启按项目假设增加 10 分钟。'}</p>
      <p>原模型恢复用时 {duration(f.repairHours*60)}<Cite level={f.repairLevel} text={f.repairNote}/> · {f.repairNote}</p>
      <p>单次卡时 = 等效卡数 × 受限小时。全任务等效损失 = 单次卡时 ÷ 园区总卡数 + 任务重启时间。原模型年损失另按设计措施下未兜住的频率 {item.annual.perYear.toPrecision(3)} 次/年计算。<Cite level={f.level} text={f.rateNote}/><Cite level={f.absorbLevel} text={f.absorbNote}/></p>
      <p>危险提示为项目工程检查清单，未定量计算伤害概率，未认定 SIL 等级。</p>
    </details>
  </>;
}

export function ImpactTab() {
  const d=useDesign(), conf=useRecovery(d.gen);
  const [filter,F]=useState('all'),[sort,S]=useState<'cardHours'|'restore'|'late'>('cardHours');
  const rows=useMemo(()=>impacts(d.gen,conf,d.measures),[d.gen,conf,d.measures]);
  const list=rows.filter(x=>filter==='all'||(filter==='cooling'?x.spec.group==='fac-cooling':x.spec.group!=='fac-cooling')).sort((a,b)=>b[sort]-a[sort]);
  const chosen=list.find(x=>x.spec.id===d.risk)??list[0], f=chosen.spec;
  const risk=risks(d.gen).find(x=>x.id===f.id)!;
  const rank=list.indexOf(chosen);
  useEffect(()=>{document.querySelector('.im-list .on')?.scrollIntoView({block:'nearest'})},[f.id,rank,sort]);
  function exportReport(){
    const a=document.createElement('a');
    const report={createdAt:new Date().toISOString(),gen:d.gen,layout:CAMPUS.layout,campusCards,targetHours:d.targetHours,measures:d.measures,mechOff:d.mechOff,
      basis:'自动恢复已失效的条件情景。恢复用分钟、卡时及任务损失用小时。年均值采用原模型与选定措施。Safety 需独立审核。',
      items:rows.map(x=>({...x,custom:!!conf[x.spec.id]}))};
    a.href=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));a.download='AIDC-'+d.gen+'-impact.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
  }
  return <div className="wb-page risk-page"><div className="st-page im-page">
    <div className="im-title"><div><h3>设施单次后果</h3><p>假定自动接管失败，按受限时长与影响范围排查。年均损失和单次后果分别判断。</p></div>
      <button onClick={exportReport}>导出情景与依据 ↓</button></div>
    <div className="st-kpis">
      <div className="st-kpi"><span>最大单次损失</span><b>{fmt(rows[0].cardHours,0)} <small>卡时</small></b><em>{rows[0].spec.name}</em></div>
      <div className="st-kpi"><span>最长恢复时间</span><b>{duration(Math.max(...rows.map(x=>x.restore)))}</b><em>含未修改的示例情景</em></div>
      <div className="st-kpi"><span>超过恢复目标</span><b>{rows.filter(x=>x.late).length} <small>/ {rows.length} 项</small></b><em>含未设置的示例目标</em></div>
      <div className="st-kpi"><span>未登记 Safety 依据</span><b>{rows.filter(x=>!x.input.evidence).length} <small>项</small></b><em>登记后仍需安全评审</em></div>
    </div>
    <div className="st-split"><div className="st-panel im-list">
      <div className="im-filters"><select value={filter} onChange={e=>F(e.target.value)} aria-label="设施范围"><option value="all">全部设施</option><option value="power">供电</option><option value="cooling">制冷</option></select>
      <select aria-label="排序" value={sort} onChange={e=>S(e.target.value as typeof sort)}><option value="cardHours">按卡时排序</option><option value="restore">按恢复时长</option><option value="late">按超时排序</option></select></div>
      {list.map(x=><button key={x.spec.id} data-risk={x.spec.id} className={'st-pick'+(x===chosen?' on':'')} onClick={()=>set({risk:x.spec.id})}>
        <span className="r1"><b>{x.spec.name}</b></span>
        <span className="r2">{fmt(x.cardHours,0)} 卡时 · {duration(x.restore)} {x.late>0&&<strong className="im-warn">超时</strong>}</span>
        <span className="bar"><i style={{width:100*x[sort]/(list[0][sort]||1)+'%'}}/></span>
      </button>)}
    </div><div className="st-panel im-detail">
      <div className="st-head"><div><h3>{f.name}</h3><div className="sub">{risk.groupName} · {f.blast} · {conf[f.id]?'本机已保存':'示例参数'}</div></div>
        <div className="acts"><button onClick={()=>{set({risk:f.id});go({view:'stage',stage:'analyze',rest:['all','risk']})}}>年均风险</button>
        {risk.drive && <button onClick={()=>go({view:'stage',stage:'verify',rest:['cases',f.id]})}>评测场景 ↗</button>}</div></div>
      <Editor key={f.id} item={chosen} gen={d.gen}/>
    </div></div>
  </div></div>;
}
