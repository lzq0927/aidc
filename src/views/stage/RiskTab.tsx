// 同一条设施风险贯穿分析、方案、评测。保留默认措施基线，敏感性试算只改局部输入。
import { useEffect, useMemo, useState } from 'react';
import { risks } from '../../platform/risks.ts';
import { go } from '../../platform/route.ts';
import { set, useDesign } from '../../platform/design.ts';
import { facilityLoss, facilityOf } from '../../remap/aidc-scenario.ts';
import { ImpactBrief, ImpactStrip } from './ImpactTab.tsx';
import { catalogLabel } from '../../data/catalog.ts';

const hours = (v: number) => v > 0 && v < .001 ? '<0.001' : v.toFixed(3);

export function RiskTab() {
  const { gen, risk, targetHours } = useDesign();
  const rs = useMemo(() => risks(gen), [gen]);
  const loss = useMemo(() => facilityLoss(gen), [gen]);
  const [search, filter] = useState('');
  const [gap, onlyGap] = useState(false);
  const shown = rs.filter(r => (!gap || !r.drive) && [r.name, r.groupName, r.id, ...r.modes.map(m=>m.id), ...r.mechs.map(m=>m.id)]
    .join(' ').toLowerCase().includes(search.trim().toLowerCase()));
  const sel = shown.find(r => r.id === risk) ?? shown[0];
  const [trial, change] = useState('');
  useEffect(() => {
    change('');
    document.querySelector('.risk-list .on')?.scrollIntoView({ block:'nearest' });
  }, [sel?.id]);
  const spec = facilityOf(gen).find(f => f.id === sel?.id);
  const years = Number(trial);
  const estimate = spec && years >= 0.01 && years <= 1e6 ? facilityLoss(gen,{ mtbf: { id: spec.id, years } }) : null;
  return <div className="wb-page risk-page">
    <div className="st-page">
      <div className="st-kpis">
        <div className="st-kpi"><span>设施侧等效年损失</span><b>{hours(loss.hoursPerYear)}<small> 小时 / 年</small></b><em>{gen==='gen2'?'下一代':'当前一代'} · 默认措施</em></div>
        <div className="st-kpi"><span>设施侧可用度</span><b>{(loss.availability*100).toFixed(3)}%</b><em>目标 {(100-targetHours/87.6).toFixed(3)}%</em></div>
        <div className="st-kpi"><span>前三项损失占比</span><b>{(rs.slice(0,3).reduce((s,r)=>s+r.share,0)*100).toFixed(1)}%</b><em>按年损失降序排列</em></div>
        <div className="st-kpi"><span>可仿真风险</span><b>{rs.filter(r=>r.drive).length}<small> / {rs.length} 项</small></b><em>供电与制冷 · 不含计算侧</em></div>
      </div>
      <ImpactStrip/>
      <div className="st-split">
        <div className="st-panel risk-list">
          <div className="risk-search">
            <input type="search" placeholder="搜索风险、故障码或机制" aria-label="搜索风险" value={search} onChange={e=>filter(e.target.value)} />
            <button className={gap?'on':''} aria-pressed={gap} onClick={()=>onlyGap(!gap)}>仅缺口</button>
          </div>
          {shown.map(r=><button key={r.id} data-risk={r.id} className={'st-pick'+(r===sel?' on':'')} onClick={()=>set({risk:r.id})}>
            <span className="r1"><b>{r.name}</b><span className="num">{hours(r.hours)} h</span></span>
            <span className="r2">{r.groupName} · {(r.share*100).toFixed(1)}% {!r.drive && ' · 待建模'}</span>
            <span className="bar"><i style={{width:100*r.hours/(rs[0].hours||1)+'%'}}/></span>
          </button>)}
          {!shown.length && <p className="st-empty">没有匹配的风险</p>}
        </div>
        {sel && spec && <section className="st-panel risk-detail">
          <div className="st-head">
            <div><h3>{sel.name}</h3><div className="sub">{sel.groupName} · 台数{sel.basis==='drawing'?'按公开图纸':'为假设'}{sel.novel?' · 新形态设备，缺少长期实测':''}</div></div>
            <div className="acts">
              {sel.modes.length>0 && <button onClick={()=>go({view:'twin',rest:['mode',sel.modes[0].id]})}>3D 定位</button>}
              <button className="primary" onClick={()=>{ set({risk:sel.id}); go({view:'stage',stage:'design',rest:['plan',sel.id]}); }}>去设计 →</button>
            </div>
          </div>
          <p>{spec.fault}。冗余失效预计每年 <b>{sel.perYear.toFixed(3)} 次</b>，每次影响{sel.blast}，折合任务损失 <b>{hours(sel.hours)} 小时 / 年</b>。</p>
          <ImpactBrief id={sel.id} gen={gen} stage="analyze"/>
          <h4>保护机制</h4>
          <div className="st-tags">{sel.mechs.map(m=><button className="go" key={m.id} onClick={()=>go({view:'stage',stage:'design',rest:['mech',m.id]})}>{m.name} · {m.id}</button>)}{!sel.mechs.length && '暂无对应机制'}</div>
          <h4>设计措施 · 基线</h4>
          {sel.measures.map(m=><p key={m.id}>{m.name} · {m.effect} <span className="st-tag">{m.enabled?'默认启用':'可增选'}</span></p>)}
          {!sel.measures.length && '暂无对应措施，可在设计自检中反馈。'}
          <h4>故障评测</h4>
          <div className="st-tags">
            {[...sel.modes,...sel.presets.map(p=>({id:'preset:'+p.id,name:p.title}))].map(m=>
              <button key={m.id} className="go" title={m.id} onClick={()=>go({view:'stage',stage:'verify',rest:['cases',sel.id+'|'+m.id]})}>{m.name} ↗</button>)}
          </div>
          {!sel.drive && <div className="st-verdict wait">尚无对应的事件仿真模型。当前年损失来自可用度估算，需补充用例后验证。</div>}
          <h4>现场数据试算</h4>
          <div className="st-row"><label>单台平均故障间隔（年）
            <input type="number" value={trial} placeholder={String(+spec.mtbfYears.toFixed(3))} min=".01" max="1000000" step="any" onChange={e=>change(e.target.value)}/>
          </label><button onClick={()=>change('')}>还原</button></div>
          <p className="st-hint">{spec.rateNote} · 仅试算，不写入基线。</p>
          {trial && (estimate ? <div className={'st-verdict '+(estimate.hoursPerYear<=targetHours?'ok':'no')}>
            本项 {hours(sel.hours)} → {hours(estimate.rows.find(r=>r.id===sel.id)!.hoursPerYear)} 小时 / 年，设施合计 {hours(estimate.hoursPerYear)} 小时 / 年，{estimate.hoursPerYear<=targetHours?'达标':'未达标'}。
          </div> : <p role="alert">请输入 0.01 至 1,000,000 年。</p>)}
          <button className="go" onClick={()=>go({view:'stage',stage:'analyze',rest:['all','src']})}>{catalogLabel || '数据来源与假设'} ↗</button>
        </section>}
      </div>
    </div>
  </div>;
}
