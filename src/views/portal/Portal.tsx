// 首页：压在 3D 场景上的一层。四个环节横着排成一条链，上面是往前走的箭头，下面是往回馈的弧线。
// 上面的数是模型现算的，不是写死的字。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './portal.css';
import { FEEDBACK_EDGES, FORWARD_TEXT, STAGES, type StageId } from '../../platform/stages.ts';
import { useFeedback } from '../../platform/feedback.ts';
import { headline, risks } from '../../platform/risks.ts';
import { facilityMeasures, type GenId } from '../../remap/aidc-scenario.ts';
import { MECHANISMS, forGen } from '../../data/library.ts';
import { TABS } from '../workbench/store.ts';
import { CAMPUS } from '../../model/campus.ts';

const GAP = 16;

/** 每张卡右下角的一行字：这一环现在有多少东西。 */
function counts(gen: GenId) {
  const mech = forGen(MECHANISMS, gen), ms = facilityMeasures(gen);
  return {
    analyze: `${TABS.length} 个子页 · ${risks(gen).length} 项设施风险`,
    design: `${mech.filter((m) => m.toggle).length} 条可开关机制 · ${ms.length} 项措施`,
    verify: `${mech.filter((m) => m.toggle).length} 条机制各跑开 / 关两遍`,
    field: '示例数据（真数据在内网）',
  } as Record<StageId, string>;
}

function Arcs({ width, lit }: { width: number; lit: StageId | null }) {
  if (width <= 0) return <svg className="pt-arcs" />;
  const col = (width - GAP * 3) / 4;
  const cx = (i: number) => i * (col + GAP) + col / 2;
  const idx = (s: StageId) => STAGES.findIndex((x) => x.id === s);
  const H = 132;
  return (
    <svg className="pt-arcs" width={width} height={H} viewBox={`0 0 ${width} ${H}`}>
      <defs>
        <marker id="pt-head" viewBox="0 0 8 8" refX="4" refY="7" markerWidth="7" markerHeight="7" orient="auto">
          <path d="M0.5 7.5 L4 1 L7.5 7.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </marker>
      </defs>
      {FEEDBACK_EDGES.map((e) => {
        const a = idx(e.from), b = idx(e.to), hop = Math.abs(a - b);
        const x1 = cx(a), x2 = cx(b), d = hop === 1 ? 36 : hop === 2 ? 76 : 116;
        const on = lit === e.from || lit === e.to;
        const cls = on ? 'lit' : '';
        return (
          <g key={`${e.from}-${e.to}`} style={{ color: 'var(--back)' }}>
            <path className={cls} markerEnd="url(#pt-head)" d={`M ${x1} 2 C ${x1} ${d + 12}, ${x2} ${d + 12}, ${x2} 8`} />
            <text className={cls} x={(x1 + x2) / 2} y={d + 4} textAnchor="middle">{e.what}</text>
          </g>
        );
      })}
    </svg>
  );
}

function Portal({ onTwin, onStage }: { onTwin: () => void; onStage: (s: StageId, rest?: string[]) => void }) {
  const gen: GenId = useMemo(() => { try { return localStorage.getItem('aidc.gen') === 'gen2' ? 'gen2' : 'gen1'; } catch { return 'gen1'; } }, []);
  const fb = useFeedback();
  const [lit, setLit] = useState<StageId | null>(null);
  const [w, setW] = useState(0);
  const cards = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = cards.current; if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el); setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  useEffect(() => { document.title = 'ReMAP-AIDC · AIDC 端到端可靠性平台'; }, []);

  const h = headline(gen), c = counts(gen), genName = gen === 'gen2' ? '下一代' : '当前一代';
  const openOf = (s: StageId) => fb.filter((f) => f.to === s && f.status === 'open').length;
  const col = w > 0 ? (w - GAP * 3) / 4 : 0;

  return (
    <>
      <div className="pt-top">
        <span className="pt-brand">
          <svg className="pt-mark" viewBox="0 0 16 16" aria-hidden="true">
            <circle cx="8" cy="8" r="6.4" fill="none" stroke="#e9b949" strokeWidth="1.1" strokeDasharray="26 6" strokeLinecap="round" />
            <circle cx="8" cy="8" r="2.1" fill="#58cbe6" />
          </svg>
          <b>ReMAP-AIDC</b><i>AIDC 端到端可靠性平台</i>
        </span>
        <span className="grow" />
        <nav>
          <button className="pt-link" onClick={() => onStage('analyze', ['all', 'src'])} title="页面上每个数出自哪份公开资料、哪些是推算、哪些是假设">数据来源</button>
          <button className="pt-link" onClick={() => onStage('analyze', ['all', 'arch'])}>分层架构</button>
          <button className="pt-3d" onClick={onTwin} title="进入 3D 数字孪生：逐级进入园区、机房楼、分区、超节点、机柜，可以注入故障看过程">
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M7 1.2 12.4 4.3v5.4L7 12.8 1.6 9.7V4.3Z" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" /><path d="M1.6 4.3 7 7.4l5.4-3.1M7 7.4v5.4" fill="none" stroke="currentColor" strokeWidth="1.1" strokeLinejoin="round" /></svg>
            3D 数字孪生
          </button>
        </nav>
      </div>

      <div className="pt-hero">
        <span className="pt-eyebrow">园区按{CAMPUS.layoutName}口径 · {genName}设施</span>
        <h1>保障 AIDC 端到端可靠性的<em>四步闭环</em>：分析、设计、评测、现网反馈。</h1>
        <p className="pt-sub">
          一座 AIDC 的可用度由计算、供电、制冷三部分共同决定。这个平台把"现在能做到多少、先改哪里、改完够不够、真上线以后对不对"串成一条闭环：
          每一步的结论都能往回送，前一步据此重算。下面的数由模型现算，只看供电和制冷。
        </p>
        <div className="pt-stats">
          <div className="pt-stat"><b>{(h.availability * 100).toFixed(3)}<small>%</small></b><span>设施侧可用度（{genName}）</span></div>
          <div className="pt-stat"><b>{h.hours.toFixed(2)}<small> 小时 / 年</small></b><span>供电和制冷折合整个任务停多久</span></div>
          <div className="pt-stat"><b>{Math.round(h.topShare * 100)}<small>%</small></b><span>前三项占的比重：{h.topNames.join('、')}</span></div>
        </div>
      </div>

      <div className="pt-flow">
        <div ref={cards} className={'pt-cards' + (lit ? ' dim' : '')}>
          {STAGES.map((s) => {
            const n = openOf(s.id);
            const on = lit != null && (lit === s.id || FEEDBACK_EDGES.some((e) => (e.from === lit && e.to === s.id) || (e.to === lit && e.from === s.id)));
            return (
              <button key={s.id} className={'pt-card' + (on ? ' lit' : '')} onClick={() => onStage(s.id)}
                onMouseEnter={() => setLit(s.id)} onMouseLeave={() => setLit(null)} onFocus={() => setLit(s.id)} onBlur={() => setLit(null)}>
                <div className="pt-card-h"><span className="pt-no">{s.no}</span><h2>{s.name}</h2><span className="pt-en">{s.en}</span></div>
                <p className="pt-q">{s.question}</p>
                <div className="pt-io">
                  <div><b>要什么</b><span>{s.inputs.join('、')}</span></div>
                  <div><b>给什么</b><span>{s.outputs.join('、')}</span></div>
                </div>
                <div className="pt-foot">
                  <span className={'pt-tag ' + s.impl}>{s.impl === 'local' ? '本平台已实现' : s.impl === 'partial' ? '本平台做了一部分' : '等内网接入'}</span>
                  <span className="pt-tag">{c[s.id]}</span>
                  {n > 0 && <span className="pt-badge"><i />{n} 条回馈待处理</span>}
                </div>
              </button>
            );
          })}
        </div>
        <div className="pt-arrows">
          {STAGES.slice(0, -1).map((s, i) => {
            const on = lit === s.id || lit === STAGES[i + 1].id;
            return (
              <span key={s.id} className={'pt-arrow' + (on ? ' lit' : '')} style={{ left: col > 0 ? `${(i + 1) * (col + GAP) - GAP / 2}px` : `${(i + 1) * 25}%` }}
                title={`${s.name} → ${STAGES[i + 1].name}：${FORWARD_TEXT[`${s.id}>${STAGES[i + 1].id}`] ?? ''}`}>
                <svg width="22" height="9" viewBox="0 0 22 9" aria-hidden="true"><path d="M0 4.5h19M15.4 1 19 4.5 15.4 8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
              </span>
            );
          })}
        </div>
        <Arcs width={w} lit={lit} />
        <div className="pt-arcs-cap">
          <span className="f"><i />往前一步交出去的：{Object.values(FORWARD_TEXT).join(' · ')}</span>
          <span className="b"><i />往回馈的六条线：鼠标放到任一环上看它连着谁</span>
        </div>
        <div className="pt-story">
          <b>一条真实的例子</b>
          <p>
            分析排出下一代设施侧的第二大项是<em>侧柜超级电容（CBU）</em>，一年折合停 {risks('gen2').find((r) => r.id === 'sn-cbu')?.hours.toFixed(2) ?? '0.35'} 小时 →
            设计选"在线健康监测 + 分批更换"，算完发现离目标还差，回馈给分析重排优先级 →
            评测把同一条故障开关削峰限频各跑一遍，关掉以后训练从“变慢”变成“中断”，回馈给设计说这条机制要算在“保住任务不断”里 →
            现网反馈报来容量衰减比手册快，建议寿命按 8 年算，回馈给分析换取值重算。
          </p>
        </div>
      </div>

      <div className="pt-note">
        <p>
          <b>这些数怎么来的：</b>耗时和可用度是仿真和模型的估算，没有真机实测；故障率和修复时长取公开文献与厂商手册，不是数据中心专有的数，更不是现场实测；
          台数和分区按公开图纸，图纸上没有的是本项目的假设，页面上逐条标了出处。下一代没有公开图纸，结构和取值都是假设。
          可靠性设计、可靠性评测、现网反馈三环的完整能力在内网，本平台留了接口（iframe + 消息协议 + 数据源覆盖层），内网数据接进来后这里的数会跟着换。
        </p>
      </div>
    </>
  );
}

/** 挂到 host 上。open / close 由外壳的路由调。 */
export function mountPortal(host: HTMLElement, hooks: { onTwin: () => void; onStage: (s: StageId, rest?: string[]) => void }) {
  const root = createRoot(host);
  let open = false;
  return {
    open() { if (open) return; open = true; host.classList.remove('hidden'); document.body.classList.add('on-portal'); root.render(<Portal {...hooks} />); },
    close() { if (!open) return; open = false; host.classList.add('hidden'); document.body.classList.remove('on-portal'); root.render(null); },
    get isOpen() { return open; },
  };
}
