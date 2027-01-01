// 某一环收到的回馈：谁送来的、要做什么、采纳还是退回。四个环节都用这一个组件。
import { KIND, inbox, setStatus, reset, useFeedback, type Feedback } from '../../platform/feedback.ts';
import { STAGE, type StageId } from '../../platform/stages.ts';

const when = (iso: string) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

export function FeedbackItem({ f, showTo = false }: { f: Feedback; showTo?: boolean }) {
  const k = KIND[f.kind];
  return (
    <div className={'st-fb' + (f.status === 'open' ? '' : ' done')}>
      <div className="h">
        <span className={'k ' + f.kind}>{k.label}</span>
        <b>{f.title}</b>
        <span className="w">{showTo ? `送给${STAGE[f.to].name}` : `来自${STAGE[f.from].name}`} · {when(f.at)}{f.source === 'demo' ? ' · 示例' : f.source === 'embed' ? ' · 外部平台' : ''}</span>
      </div>
      <p>{f.detail}</p>
      {f.change && <div className="chg">{f.change.field}：{f.change.was} → <em>{f.change.now}</em></div>}
      {f.target && <div className="chg">指向：{f.target.name}（{f.target.id}）</div>}
      <div className="acts">
        {f.status === 'open' ? <>
          <button onClick={() => setStatus(f.id, 'accepted')} title={`采纳以后要做的是：${k.act}`}>采纳（{k.act}）</button>
          <button onClick={() => setStatus(f.id, 'rejected')}>退回</button>
        </> : <>
          <span className="st">{f.status === 'accepted' ? `已采纳 · 要做的是${k.act}` : '已退回'}</span>
          <button onClick={() => setStatus(f.id, 'open')}>撤销</button>
        </>}
      </div>
    </div>
  );
}

/** 收件箱。stage = 看哪一环收到的。 */
export function Inbox({ stage }: { stage: StageId }) {
  useFeedback();
  const list = inbox(stage);
  const open = list.filter((f) => f.status === 'open');
  if (!list.length) return <p className="hint">还没有别的环节回馈过来。设计、评测、现网反馈三环产生的问题会送到这里。</p>;
  return (
    <>
      <p className="hint">
        共 {list.length} 条，其中 {open.length} 条待处理。采纳只是记下"要做什么"，不会自动改模型的取值——改哪一页、改成多少由人决定，这样每个数的来历才说得清。
        <button className="link" style={{ marginLeft: 8 }} onClick={() => { if (confirm('把回馈列表恢复成内置的示例闭环？现有的条目会清掉。')) reset(); }}>恢复示例</button>
      </p>
      {[...open, ...list.filter((f) => f.status !== 'open')].map((f) => <FeedbackItem key={f.id} f={f} />)}
    </>
  );
}
