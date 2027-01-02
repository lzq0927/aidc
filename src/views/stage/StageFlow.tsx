// 这一环在闭环里的位置：承接谁、交给谁。放在每页说明那一行的右边，四环写法相同，点一下就过去。
import { FORWARD_TEXT, STAGES, type StageId } from '../../platform/stages.ts';
import { useDesign } from '../../platform/design.ts';
import { go } from '../../platform/route.ts';

const Arrow = () => <svg viewBox="0 0 12 7" aria-hidden="true"><path d="M0 3.5h10M7.4 1 10 3.5 7.4 6" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" /></svg>;

export function StageFlow({ stage }: { stage: StageId }) {
  const i = STAGES.findIndex((s) => s.id === stage), prev = STAGES[i - 1], next = STAGES[i + 1];
  const { risk } = useDesign();
  const forward = next?.id === 'field' ? ['evidence']
    : next?.id === 'verify' && risk ? ['cases', risk] : [];
  return (
    <span className="pg-flow">
      {prev && <>承接<button onClick={() => go({ view: 'stage', stage: prev.id, rest: [] })} title={`${prev.name}交过来的：${FORWARD_TEXT[`${prev.id}>${stage}`] ?? ''}`}>{prev.name}</button></>}
      {prev && next && <Arrow />}
      {next && <>交给<button onClick={() => go({ view: 'stage', stage: next.id, rest: forward })} title={`交给${next.name}的：${FORWARD_TEXT[`${stage}>${next.id}`] ?? ''}`}>{next.name}</button></>}
    </span>
  );
}
