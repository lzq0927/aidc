import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import './portal.css';
import { FEEDBACK_EDGES, STAGE, STAGES, type StageId } from '../../platform/stages.ts';
import { useFeedback } from '../../platform/feedback.ts';
import { Building } from './Building.tsx';
import { genNow } from '../shell/scene-switch.ts';
import { levels } from '../../model/campus.ts';

const Arrow = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h16m-6-6 6 6-6 6"/></svg>;
const glyphs = {
  analyze: 'M4 19v-6m5 6V9m5 6v-4m5 0V5M3 8l6-5 5 3 6-4M18 18l4 4 M19 16a4 4 0 1 1-8 0 4 4 0 1 1 8 0',
  design: 'M12 2 1 8l11 6 11-6zM2 12l10 5.5L22 12M2 16l10 5.5L22 16',
  verify: 'M12 2 3.5 5v6q0 7 8.5 11 8.5-4 8.5-11V5zM8 11l3 3 5-5',
  field: 'M3 12h4l3-6 4 12 3-6h4M4 7a10 10 0 0 1 16 0m0-4v4h-4M20 17a10 10 0 0 1-16 0m0 4v-4h4',
};
const label = (id: StageId) => STAGE[id].name.replace('可靠性', '');
const scale = levels().filter(x => ['building','sn','campus'].includes(x.id));
function Portal({ onTwin, onStage }: { onTwin: () => void; onStage: (s: StageId, rest?: string[]) => void }) {
  const feedback = useFeedback();
  const [links, showLinks] = useState(false);
  const next = genNow()==='gen2';
  const pages = next ? ['g2cfm','net','g2pfm','g2arch'] : ['cool','net','power','arch'];
  return <main className="pt">
    <section className="pt-main">
      <div className="pt-hero">
        <div className="pt-eyebrow"><i/> RELIABILITY &amp; SAFETY</div>
        <h1><span>AIDC</span> 端到端<br/>可靠性平台</h1>
        <p>从风险识别到现网验证，贯通数据中心可靠性全流程。</p>
        <div className="pt-cta">
          <button className="pt-primary" onClick={onTwin}>
            <svg viewBox="0 0 24 24"><path d="M12 2 3 7v10l9 5 9-5V7L12 2ZM3 7l9 5 9-5M12 12v10"/></svg>进入 3D 孪生<Arrow/>
          </button>
          <button onClick={()=>onStage('analyze',['all','risk'])}>查看风险排行<Arrow/></button>
        </div>
        <div className="pt-stats" aria-label="园区模型规模">
          {['building','sn','campus'].map((id,i)=>{
            const l = scale.find(x=>x.id===id)!;
            return <div key={id}><b>{(i===2?l.cards:l.count).toLocaleString('en-US')}</b>{['栋机房楼','个超节点','张算力卡'][i]}</div>;
          })}
        </div>
      </div>
      <Building onLayer={i=>onStage('analyze',[pages[i]])}/>
    </section>
    <section className="pt-loop">
      <div className="pt-heading"><h2>可靠性闭环</h2>
        <button aria-expanded={links} onClick={()=>{
          showLinks(!links);
          if (!links) requestAnimationFrame(()=>document.querySelector('.pt-feedback')?.scrollIntoView({block:'nearest'}));
        }}><svg viewBox="0 0 24 24"><path d="m2 8 4-4m-4 4 4 4M2 8h14a6 6 0 0 1 0 12H8"/></svg>{links?'收起回馈路径':'查看回馈路径'}</button>
      </div>
      <div className="pt-rail">
        {STAGES.map((s,i)=>{
          const n=feedback.filter(f=>f.source!=='demo' && f.status==='open' && f.to===s.id).length;
          return <button className="pt-stage" key={s.id} onClick={()=>onStage(s.id,s.id==='analyze'?['all','risk']:[])}>
            <span className="pt-symbol"><svg viewBox="0 0 24 24" aria-hidden="true"><path d={glyphs[s.id]}/></svg></span>
            <span className="pt-seq">{s.no} / {s.en}</span>
            <strong>{s.name}{!!n && <small>{n} 待办</small>}</strong>
            <span className="pt-brief">{s.brief}</span>
            <Arrow/>
          </button>;
        })}
      </div>
      {links && <div className="pt-feedback">{FEEDBACK_EDGES.map(e=>
        <button key={e.from+e.to} onClick={()=>onStage(e.to,e.to==='analyze'?['all','inbox']:['inbox'])}>
          <b>{label(e.from)} → {label(e.to)}</b>{e.what}</button>)}</div>}
    </section>
    <footer><span><i/> {next?'下一代设施 · 方案推演':'当前一代 · 仿真模型'}</span>
      <button onClick={()=>onStage('analyze',['all','src'])}>数据口径与来源 ↗</button>
    </footer>
  </main>;
}

/** 挂到 host 上。open / close 由外壳的路由调。 */
export function mountPortal(host: HTMLElement, hooks: { onTwin: () => void; onStage: (s: StageId, rest?: string[]) => void }) {
  const root = createRoot(host);
  let open = false;
  return {
    open() { if (open) return; open = true; host.classList.remove('hidden'); root.render(<Portal {...hooks} />); },
    close() { if (!open) return; open = false; host.classList.add('hidden'); root.render(null); },
    get isOpen() { return open; },
  };
}
