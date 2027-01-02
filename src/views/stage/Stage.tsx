// 可靠性设计 / 评测 / 现网运行三环的外壳。全站导航栏在上面（index.html 的 #appbar），这里和可靠性分析一样只有两行：
// 一行子页签，一行"这一页回答什么问题 + 它承接谁、交给谁"。地址是 #/<环>/<子页>/<参数>。
import { useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import './stage.css';
import { STAGE, type StageId } from '../../platform/stages.ts';
import { useFeedback } from '../../platform/feedback.ts';
import { StageFlow } from './StageFlow.tsx';
import { DesignStage } from './DesignStage.tsx';
import { VerifyStage } from './VerifyStage.tsx';
import { FieldStage } from './FieldStage.tsx';
import { Inbox } from './Inbox.tsx';
import { EmbedSlot, useEmbed } from './Embed.tsx';
import type { GenId } from '../../remap/aidc-scenario.ts';

type Sid = Exclude<StageId, 'analyze'>;
/** 每一环的子页：编号、名称、这一页回答什么。最后两页（回馈、内网平台）三环相同。 */
export const SUBS: Record<Sid, [string, string, string][]> = {
  design: [
    ['plan', '方案', '针对分析交来的 top 风险选措施，收益实时重算，看够不够目标。勾选只改算出来的数，不改现场。'],
    ['mech', '机制', '兜住这些风险靠哪些机制：各自的成功率、耗时、出处，以及它兜着哪几条风险。'],
    ['check', '自检', '按现在的方案逐条检查设计本身说不说得通；有问题的直接回馈给可靠性分析。'],
  ],
  verify: [
    ['cases', '用例', '同一条故障跑两遍——机制都开着、把可开关的关掉——比较结论、影响范围和时序。仿真推演，不是真机实测。'],
  ],
  field: [
    ['incidents', '故障事件', '现网真发生过的故障：对应模型里的哪一项、库里有没有这条故障模式，逐条回馈给前三环。'],
    ['rates', '实测对照', '现网实测的故障率、修复时长和模型取值并排放；不一致的回馈给可靠性分析换取值重算。'],
  ],
};
const COMMON: [string, string, string][] = [
  ['inbox', '回馈', '别的环节送来的（由这一环决定采纳还是退回），和这一环发出去的。'],
  ['embed', '内网平台', '这一环的完整能力在内网，以 iframe 接进来；也可以只接数据。'],
];
export const subsOf = (stage: Sid) => [...SUBS[stage], ...COMMON];

// ---- 当前看的是哪一环、哪一页（地址栏和它双向同步） ----
interface View { stage: Sid; sub: string; param?: string }
let view: View = { stage: 'design', sub: 'plan' };
const subs = new Set<() => void>();
const fire = () => subs.forEach((f) => f());
const hashOf = (v: View) => ['#', v.stage, v.sub, ...(v.param ? [v.param] : [])].join('/');
/** 页内切子页：不往历史里压。 */
export function setSub(sub: string, param?: string) {
  view = { ...view, sub, param };
  if (location.hash !== hashOf(view)) history.replaceState(null, '', location.pathname + location.search + hashOf(view));
  fire();
}
const useView = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => view, () => view);

function Stage({ gen }: { gen: GenId }) {
  const v = useView(), s = STAGE[v.stage], tabs = subsOf(v.stage);
  const cur = tabs.find((t) => t[0] === v.sub) ?? tabs[0];
  const openFb = useFeedback().filter((f) => f.to === v.stage && f.status === 'open').length;
  const embed = useEmbed(v.stage);
  return (
    <>
      <nav className="pg-nav">
        <div className="pg-tabs">
          {tabs.map(([id, name]) => (
            <button key={id} className={cur[0] === id ? 'on' : ''} onClick={() => setSub(id)}>
              {id === 'embed' && embed ? embed.title : name}
              {id === 'inbox' && openFb > 0 && <i>{openFb}</i>}
              {id === 'embed' && embed && <i className="dot" title="已接入" />}
            </button>
          ))}
        </div>
        <span className="grow" />
        <div className="pg-tools">
          {v.stage === 'field' && <span className="pg-chip" title="这一环的两张表是照着模型里真有的设施项编的示例，用来把闭环走通；真数据在内网，接进来以后会换掉">示例数据 · 真数据在内网</span>}
          {s.impl === 'partial' && <span className="st-tag" title={s.note}>本平台实现了一部分 · 其余在内网</span>}
        </div>
      </nav>
      <p className="pg-lead"><b>{cur[1]}</b><span title={cur[2]}>{cur[2]}</span><StageFlow stage={v.stage} /></p>
      <div className={'st-body' + (cur[0] === 'embed' && embed ? ' flush' : '')} key={`${v.stage}/${cur[0]}`}>
        {cur[0] === 'inbox' ? <div className="st-page"><Inbox stage={v.stage} /></div>
          : cur[0] === 'embed' ? <EmbedSlot stage={v.stage} gen={gen} />
            : v.stage === 'design' ? <DesignStage gen={gen} sub={cur[0]} param={v.param} />
              : v.stage === 'verify' ? <VerifyStage gen={gen} param={v.param} />
                : <FieldStage gen={gen} sub={cur[0]} />}
      </div>
    </>
  );
}

/** 挂到 host 上。只管设计、评测、现网运行三环；分析环由工作台自己管。 */
export function mountStages(host: HTMLElement, gen: GenId) {
  const root = createRoot(host);
  let cur: StageId | null = null;
  return {
    open(stage: StageId, rest: string[] = []) {
      if (stage === 'analyze') return;
      const ok = subsOf(stage).some((t) => t[0] === rest[0]);
      view = { stage, sub: ok ? rest[0] : subsOf(stage)[0][0], param: ok ? rest[1] : undefined };
      if (cur == null) { host.classList.remove('hidden'); root.render(<Stage gen={gen} />); }
      cur = stage; fire();
    },
    close() { if (!cur) return; cur = null; host.classList.add('hidden'); root.render(null); },
    get current() { return cur; },
  };
}
