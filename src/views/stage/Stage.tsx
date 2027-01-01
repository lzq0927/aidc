// 可靠性设计 / 评测 / 现网反馈三环的外壳。可靠性分析是原来的工作台，另有外壳（Workbench.tsx），
// 但顶上那条导航（StageBar）是同一个组件，四环切换的位置和写法完全一样。
import { createRoot } from 'react-dom/client';
import './stage.css';
import { STAGE, type StageId } from '../../platform/stages.ts';
import { go } from '../../platform/route.ts';
import { StageBar } from './StageBar.tsx';
import { DesignStage } from './DesignStage.tsx';
import { VerifyStage } from './VerifyStage.tsx';
import { FieldStage } from './FieldStage.tsx';
import type { GenId } from '../../remap/aidc-scenario.ts';

function Stage({ stage, gen }: { stage: StageId; gen: GenId }) {
  const s = STAGE[stage];
  return (
    <>
      <header>
        <StageBar cur={stage} />
        <span className="st-title"><b>{s.no} {s.name}</b><span>{s.question}</span></span>
        <span className="grow" />
        <span className="hint" title={s.note}>{s.impl === 'local' ? '本平台已实现' : s.impl === 'partial' ? '本平台做了一部分，其余等内网接入' : '等内网接入'}</span>
        <button className="x" title="关闭（Esc 回首页）" onClick={() => go({ view: 'portal' })}>×</button>
      </header>
      <div className="st-body">
        {stage === 'design' ? <DesignStage gen={gen} /> : stage === 'verify' ? <VerifyStage gen={gen} /> : stage === 'field' ? <FieldStage gen={gen} /> : null}
      </div>
    </>
  );
}

/** 挂到 host 上。只管设计、评测、现网反馈三环；分析环由工作台自己管。 */
export function mountStages(host: HTMLElement, gen: GenId) {
  const root = createRoot(host);
  let cur: StageId | null = null;
  return {
    open(stage: StageId) {
      if (stage === 'analyze') return;
      cur = stage; host.classList.remove('hidden');
      root.render(<Stage stage={stage} gen={gen} key={stage} />);
    },
    close() { if (!cur) return; cur = null; host.classList.add('hidden'); root.render(null); },
    get current() { return cur; },
  };
}
