// 总览（首页）：压在 3D 场景上的一层，背景透明，底下的园区慢慢转。
// 这一页只回答两件事：这个平台是干什么的、四个环节怎么连。不放任何分析结果——结果在各环节里看。
// 四个环节排成一条轨：从左往右是"交给下一环"，轨上方的弧线是"回馈给前面的环节"（六条，见 platform/stages.ts）。
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './portal.css';
import { FEEDBACK_EDGES, FORWARD_TEXT, STAGE, STAGES, type StageId } from '../../platform/stages.ts';
import { useFeedback } from '../../platform/feedback.ts';

const ARC_H = 92;
const idx = (s: StageId) => STAGES.findIndex((x) => x.id === s);

/** 轨上方的回馈弧线。跨得越远拱得越高；悬停某一环时只点亮和它相连的。 */
function Arcs({ width, lit }: { width: number; lit: StageId | null }) {
  if (width <= 0) return <svg className="pt-arcs" height={ARC_H} />;
  const col = width / 4, cx = (i: number) => i * col + col / 2;
  const geo = FEEDBACK_EDGES.map((e) => {
    const a = idx(e.from), b = idx(e.to), hop = a - b;
    // 同一环上发出和收到的弧线错开一点，不叠在同一个点上
    return { key: `${e.from}-${e.to}`, what: e.what, on: lit === e.from || lit === e.to,
      x1: cx(a) - 10 - (hop - 1) * 9, x2: cx(b) + 10 + (hop - 1) * 9, top: ARC_H - 8 - hop * 26, y0: ARC_H - 3 };
  });
  return (
    <svg className={'pt-arcs' + (lit ? ' has-lit' : '')} width={width} height={ARC_H} viewBox={`0 0 ${width} ${ARC_H}`} aria-hidden="true">
      <defs>
        <marker id="pt-head" viewBox="0 0 8 8" refX="4" refY="6.4" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M1 6.6 4 1.6 7 6.6" fill="none" stroke="context-stroke" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </marker>
      </defs>
      {/* 先画完所有弧线，再画说明文字：文字永远压在线上面 */}
      {geo.map((g) => <path key={g.key} className={g.on ? 'lit' : ''} markerEnd="url(#pt-head)" d={`M ${g.x1} ${g.y0} C ${g.x1} ${g.top - 14}, ${g.x2} ${g.top - 14}, ${g.x2} ${g.y0 - 3}`} />)}
      {geo.map((g) => <text key={g.key} className={g.on ? 'lit' : ''} x={(g.x1 + g.x2) / 2} y={g.top + 2} textAnchor="middle">{g.what}</text>)}
    </svg>
  );
}

function Portal({ onTwin, onStage }: { onTwin: () => void; onStage: (s: StageId, rest?: string[]) => void }) {
  const fb = useFeedback();
  const [lit, setLit] = useState<StageId | null>(null);
  const [w, setW] = useState(0);
  const rail = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = rail.current; if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el); setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  useEffect(() => { document.title = 'ReMAP-AIDC · AIDC 端到端可靠性平台'; }, []);
  const openOf = (s: StageId) => fb.filter((f) => f.to === s && f.status === 'open').length;
  const linked = (s: StageId) => lit != null && (lit === s || FEEDBACK_EDGES.some((e) => (e.from === lit && e.to === s) || (e.to === lit && e.from === s)));
  const L = lit ? STAGE[lit] : null;

  return (
    <div className="pt">
      <section className="pt-hero">
        <p className="pt-eyebrow"><i />AIDC 端到端可靠性平台</p>
        <h1>从风险到设计，<br />从验证到现网。</h1>
        <p className="pt-sub">分析、设计、评测、现网运行连成一条闭环：每一环的结论都能回馈给前面的环节，保障 AIDC 的可靠性与 Safety 目标达成。</p>
        <div className="pt-cta">
          <button className="pt-primary" onClick={onTwin} title="逐级进入园区、机房楼、超节点、机柜，注入故障看过程">
            进入 3D 孪生
            <svg viewBox="0 0 16 10" aria-hidden="true"><path d="M0 5h14M10 1l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
          </button>
          <button className="pt-ghost" onClick={() => onStage('analyze')}>从可靠性分析开始</button>
        </div>
      </section>

      <section className="pt-loop" onMouseLeave={() => setLit(null)}>
        <Arcs width={w} lit={lit} />
        <div ref={rail} className={'pt-rail' + (lit ? ' dim' : '')}>
          {STAGES.map((s, i) => {
            const n = openOf(s.id), next = STAGES[i + 1];
            return (
              <button key={s.id} className={'pt-stage' + (linked(s.id) ? ' lit' : '') + (lit === s.id ? ' cur' : '')} onClick={() => onStage(s.id)}
                onMouseEnter={() => setLit(s.id)} onFocus={() => setLit(s.id)} onBlur={() => setLit(null)}>
                <span className="pt-no">{s.no}<em>{s.en}</em></span>
                <span className="pt-name">{s.name}
                  <svg viewBox="0 0 16 10" aria-hidden="true"><path d="M0 5h14M10 1l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </span>
                <span className="pt-brief">{s.brief}</span>
                {n > 0 && <span className="pt-badge" title={`${n} 条回馈等这一环处理`}><i />{n} 条回馈待处理</span>}
                {next && <span className="pt-next" title={`交给${next.name}：${FORWARD_TEXT[`${s.id}>${next.id}`] ?? ''}`} aria-hidden="true">
                  <svg viewBox="0 0 8 12"><path d="M1.5 1.5 6 6l-4.5 4.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </span>}
              </button>
            );
          })}
        </div>
        <p className="pt-cap">
          {L ? <>
            <b>{L.name}</b>
            {STAGES[idx(L.id) + 1] && <span><i className="f" />交给{STAGES[idx(L.id) + 1].name}：{FORWARD_TEXT[`${L.id}>${STAGES[idx(L.id) + 1].id}`]}</span>}
            {L.feedback.length > 0 && <span><i className="b" />回馈给{L.feedback.map((t) => STAGE[t].name.replace('可靠性', '')).join('、')}</span>}
            {L.feedback.length === 0 && <span><i className="b" />接收设计、评测、现网运行的回馈</span>}
          </> : <>
            <span><i className="f" />从左到右，交给下一环</span>
            <span><i className="b" />弧线，回馈给前面的环节</span>
            <span className="pt-tip">悬停任一环节查看它的联动</span>
          </>}
          <button className="pt-src" onClick={() => onStage('analyze', ['all', 'src'])} title="页面上每个数出自哪份公开资料、哪些是推算、哪些是假设">数据口径与来源</button>
        </p>
      </section>
    </div>
  );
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
