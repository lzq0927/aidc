// 四个环节共用的一条导航：回首页 · 四环切换（带待处理回馈的角标）· 进 3D。
// 可靠性分析（工作台）和另外三环都用它，切换的位置和写法完全一样。
import './stage.css';
import { STAGES, type StageId } from '../../platform/stages.ts';
import { useFeedback } from '../../platform/feedback.ts';
import { go } from '../../platform/route.ts';

export function StageBar({ cur }: { cur: StageId }) {
  const fb = useFeedback();
  return (
    <div className="stage-bar">
      <button className="sb-home" onClick={() => go({ view: 'portal' })} title="回首页：四个环节的总览和闭环">ReMAP-AIDC</button>
      <nav className="sb-nav">
        {STAGES.map((s) => {
          const n = fb.filter((f) => f.to === s.id && f.status === 'open').length;
          return (
            <button key={s.id} className={s.id === cur ? 'on' : ''} onClick={() => go({ view: 'stage', stage: s.id, rest: [] })}
              title={`${s.no} ${s.name}：${s.question}`}>
              {s.name}{n > 0 && <i className="sb-dot" title={`${n} 条回馈待处理`}>{n}</i>}
            </button>
          );
        })}
      </nav>
      <button className="sb-3d" onClick={() => go({ view: 'twin', rest: [] })} title="进 3D 数字孪生">3D</button>
    </div>
  );
}
