// 回馈：某一环收到的（要它决定采纳还是退回）和它发出去的（看对方处理到哪了）。四个环节都用这一个组件。
import { useState } from 'react';
import { KIND, inbox, outbox, setStatus, reset, useFeedback, type Feedback } from '../../platform/feedback.ts';
import { STAGE, type StageId } from '../../platform/stages.ts';
import { go, type Route } from '../../platform/route.ts';
import { set as setDesign } from '../../platform/design.ts';
import { genNow, switchScene } from '../shell/scene-switch.ts';
import { toast } from '../shared/toast.ts';

const when = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const Arrow = () => <svg viewBox="0 0 12 7" aria-hidden="true"><path d="M0 3.5h10M7.4 1 10 3.5 7.4 6" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" /></svg>;

/** 这条回馈指的那个对象，在收到它的那一环里对应哪一页。找不到合适的页就不给"定位"。 */
export function routeOfTarget(f: Feedback): Route | null {
  if (f.to === 'verify' && f.modeId) {
    const key = f.target?.kind === 'risk' ? f.target.id + '|' + f.modeId : f.modeId;
    return { view: 'stage', stage: 'verify', rest: ['cases', key] };
  }
  const t = f.target; if (!t) return null;
  if (f.to === 'analyze') return { view: 'stage', stage: 'analyze', rest: ['all', 'risk'] };
  if (f.to === 'design') return t.kind === 'mech' ? { view: 'stage', stage: 'design', rest: ['mech', t.id] } : { view: 'stage', stage: 'design', rest: ['plan', ...(t.kind === 'risk' ? [t.id] : [])] };
  if (f.to === 'verify' && f.kind === 'scenario') return null;
  if (f.to === 'verify') return { view: 'stage', stage: 'verify', rest: ['cases', ...(t.kind === 'risk' || t.kind === 'mech' ? [t.id] : [])] };
  return null;
}

export function FeedbackItem({ f, mine }: { f: Feedback; /** 这一条是这一环发出去的（只看状态，不给采纳 / 退回） */ mine?: boolean }) {
  const other = f.gen && f.gen !== genNow();
  const k = KIND[f.kind], [open, setOpen] = useState(false), to = routeOfTarget(f);
  return (
    <div className={'st-fb' + (f.status === 'open' ? '' : ' done') + (open ? ' open' : '')}>
      <div className="h">
        <span className="route">{STAGE[f.from].name}<Arrow />{STAGE[f.to].name}</span>
        <span className={'k ' + f.kind} title={k.hint}>{k.label}</span>
        <span className="w">{f.gen && (f.gen === 'gen2' ? '下一代 · ' : '当前一代 · ')}{when(f.at)}{f.source === 'demo' ? ' · 示例' : f.source === 'embed' ? ' · 内网平台' : ''}</span>
      </div>
      <b>{f.title}</b>
      <p onClick={() => setOpen(!open)} title={open ? '点击收起' : '点击展开'}>{f.detail}</p>
      {f.change && <div className="chg">{f.change.field}：{f.change.was} → <em>{f.change.now}</em></div>}
      <div className="acts">
        {mine ? <span className="st">{f.status === 'open' ? '对方还没处理' : f.status === 'accepted' ? `对方已采纳 · ${k.act}` : '对方已退回'}</span>
          : f.status === 'open' ? <>
            <button className="primary" onClick={() => { setStatus(f.id, 'accepted'); toast(`已采纳。要做的是：${k.act}`); }} title={`采纳以后要做的是：${k.act}。采纳只记下要做什么，不会自动改模型的取值`}>采纳</button>
            <button onClick={() => setStatus(f.id, 'rejected')}>退回</button>
          </> : <>
            <span className="st">{f.status === 'accepted' ? `已采纳 · ${k.act}` : '已退回'}</span>
            <button onClick={() => setStatus(f.id, 'open')}>撤销</button>
          </>}
        <span className="grow" />
        {!mine && other && <button className="go" onClick={() => switchScene('aidc.gen', f.gen!)}>切换到对应代际</button>}
        {!mine && !other && !to && f.kind === 'scenario' && <span className="st">尚无对应仿真用例，需补充场景</span>}
        {to && !mine && !other && <button className="go" title={f.target?.name} onClick={() => { if ((f.to === 'design' || f.to === 'analyze') && f.target?.kind === 'risk') setDesign({ risk: f.target.id }); go(to); }}>{f.to === 'verify' ? '复现故障 ' + f.modeId : f.to === 'analyze' && f.target?.kind !== 'risk' ? '查看风险清单' : '定位到 ' + f.target?.name}</button>}
        {f.target && (mine || !to) && <span className="st" title={f.target.id}>指向 {f.target.name}</span>}
      </div>
    </div>
  );
}

/** stage = 看哪一环的。outgoing = 要不要把它发出去的也列出来（分析环没有往回发的对象）。 */
export function Inbox({ stage, outgoing = stage !== 'analyze' }: { stage: StageId; outgoing?: boolean }) {
  useFeedback();
  const list = inbox(stage), sent = outbox(stage);
  const open = list.filter((f) => f.status === 'open');
  const sorted = [...open, ...list.filter((f) => f.status !== 'open')];
  return (
    <div className={'st-fbs' + (outgoing ? '' : ' one')}>
      <section>
        <h4>收到的<span>{list.length ? `${open.length} 条待处理 · 共 ${list.length} 条` : ''}</span>
          <button onClick={() => { if (confirm('重置四条内置示例的处理状态？其他条目会保留。')) reset(); }} title="回到内置的 CBU 示例闭环">恢复示例</button></h4>
        {sorted.length ? sorted.map((f) => <FeedbackItem key={f.id} f={f} />)
          : <div className="st-empty">还没有别的环节回馈过来。<br />后面的环节发现问题时会送到这里，由这一环决定采纳还是退回。</div>}
      </section>
      {outgoing && (
        <section>
          <h4>发出的<span>{sent.length ? `共 ${sent.length} 条` : ''}</span></h4>
          {sent.length ? sent.map((f) => <FeedbackItem key={f.id} f={f} mine />)
            : <div className="st-empty">这一环还没有往前回馈过。<br />在这一环里发现的问题，可以就地"回馈给…"送给前面的环节。</div>}
        </section>
      )}
    </div>
  );
}
