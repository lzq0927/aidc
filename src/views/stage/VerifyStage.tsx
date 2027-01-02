// 03 可靠性评测：把设计里选的机制放到故障下跑一遍，开一遍关一遍，看它到底兜住了什么。
import { useEffect, useMemo, useState } from 'react';
import type { GenId } from '../../remap/aidc-scenario.ts';
import { risks, type Risk } from '../../platform/risks.ts';
import { HEAT_SLA, STATE_NAME, type CaseVerdict } from '../../platform/verify.ts';
import { run } from '../../platform/verifyClient.ts';
import { CLS_NAME } from '../../sim/story.ts';
import { add } from '../../platform/feedback.ts';
import { useDesign } from '../../platform/design.ts';
import { go as goRoute } from '../../platform/route.ts';
import { toast } from '../shared/toast.ts';

const clock = (s: number) => (s < 60 ? `${s.toFixed(1)} 秒` : s < 3600 ? `${(s / 60).toFixed(1)} 分钟` : `${(s / 3600).toFixed(2)} 小时`);

interface Case { key: string; risk: Risk; modeId: string; label: string; kind: '单条故障' | '组合场景'; mechIds: string[]; degrade: string[]; note: string | null }

/**
 * 关掉哪些机制来做对比：只关"多一层冗余"那类（protect / recover / detect）。
 * 降级保护那类（contain，例如过温降频）不默认关——关掉它不是"少了一层保护"，是"不降载硬扛"，
 * 跑出来会看着影响更小（没降频所以 SLA 不掉），比较的口径就错了。这类单列出来，要关得自己勾。
 */
const splitMechs = (r: Risk) => {
  const t = r.mechs.filter((m) => m.toggle);
  return { off: t.filter((m) => m.cls !== 'contain').map((m) => m.id), degrade: t.filter((m) => m.cls === 'contain').map((m) => m.id) };
};

function casesOf(gen: GenId): Case[] {
  const out: Case[] = [];
  const seen = new Set<string>();
  for (const r of risks(gen, 10)) {
    const { off, degrade } = splitMechs(r);
    const add = (modeId: string, label: string, kind: Case['kind'], note: string | null) => {
      const key = `${r.id}|${modeId}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ key, risk: r, modeId, label, kind, mechIds: off, degrade, note });
    };
    // 先放"拿来压机制的那条"，它才是这一环真正要跑的
    if (r.drive) {
      const p = r.drive.startsWith('preset:') ? r.presets.find((x) => `preset:${x.id}` === r.drive) : null;
      const m = r.modes.find((x) => x.id === r.drive);
      add(r.drive, `${r.name}：${p?.title ?? m?.name ?? r.drive}`, r.drive.startsWith('preset:') ? '组合场景' : '单条故障', r.driveNote);
    }
    for (const m of r.modes.slice(0, 1)) add(m.id, `${r.name}：${m.name}`, '单条故障', null);
    for (const p of r.presets) add(`preset:${p.id}`, `${r.name}：${p.title}`, '组合场景', null);
  }
  return out;
}

/** 观察窗口：短窗看动作发生的那几分钟，长窗看最终结论。 */
const WINDOWS: [string, number][] = [['5 分钟', 300], ['30 分钟', 1800], ['2 小时', 7200]];

const same = (a: unknown, b: unknown) => a === b;

function Result({ c, v }: { c: Case; v: CaseVerdict }) {
  const [log, setLog] = useState<'on' | 'off'>('on');
  const cur = log === 'off' && v.off ? v.off : v.on;
  const off = v.off;
  const row = (label: string, a: string, b: string | null) => <tr><td>{label}</td><td className="num">{a}</td><td className={'num' + (b != null && !same(a, b) ? ' diff' : '')}>{b ?? '—'}</td></tr>;
  const fmtDegr = (s: number) => (s ? clock(s) : '没有影响'), fmtAt = (s: number | null, none: string) => (s == null ? none : clock(s));
  return (
    <>
      <div className={'st-verdict ' + (v.pass ? 'ok' : 'no')}>
        <b>{v.pass ? '通过' : '不通过'}</b><span>{v.why}</span>
        {!v.pass && <button onClick={() => { add({ from: 'verify', to: 'design', kind: 'fail', source: 'local', title: `评测不通过：${c.label}`, detail: v.why, target: { kind: 'risk', id: c.risk.id, name: c.risk.name } }); toast('已回馈给可靠性设计', { label: '去看', run: () => goRoute({ view: 'stage', stage: 'design', rest: ['inbox'] }) }); }}>回馈给设计</button>}
        {v.pass && v.effect === 'none' && off && v.mechIds.length > 0 && <button onClick={() => { add({ from: 'verify', to: 'analyze', kind: 'defect', source: 'local', title: `${v.mechIds.join('、')} 在"${c.label}"里开关没有区别`, detail: `${v.why}如果现实中这条机制确实在兜这条故障，那是仿真里缺了这条路径；如果不是它兜的，可用度模型里把它算成这一项的冗余就不对。`, target: { kind: 'mech', id: v.mechIds[0], name: v.mechIds.join('、') } }); toast('已回馈给可靠性分析', { label: '去看', run: () => goRoute({ view: 'stage', stage: 'analyze', rest: ['all', 'inbox'] }) }); }}>回馈给分析</button>}
      </div>
      <table className="st-cmp">
        <thead><tr><th>比较项</th><th>机制都开着</th><th>关掉 {v.mechIds.join('、') || '—'}</th></tr></thead>
        <tbody>
          {row('结论', STATE_NAME[v.on.state] ?? v.on.state, off ? STATE_NAME[off.state] ?? off.state : null)}
          {row('受影响的超节点', `${v.on.sns} 个`, off ? `${off.sns} 个` : null)}
          {row('最低 SLA', `${(v.on.minSla * 100).toFixed(1)}%`, off ? `${(off.minSla * 100).toFixed(1)}%` : null)}
          {row('业务受影响时长', fmtDegr(v.on.degr), off ? fmtDegr(off.degr) : null)}
          {row('冗余接管出现在', fmtAt(v.on.protectAt, '没有这一步'), off ? fmtAt(off.protectAt, '没有这一步') : null)}
          {row('走到已处置用了', fmtAt(v.on.settleSec, '没走到'), off ? fmtAt(off.settleSec, '没走到') : null)}
          {v.mechIds.map((id) => (
            <tr key={id}><td>{id} 动作</td>
              <td className="num">{v.on.mech[id]?.n ? `${v.on.mech[id].n} 次，成功 ${v.on.mech[id].ok} 次` : '没有动作'}</td>
              <td className="num">{off ? '关掉了' : '—'}</td></tr>
          ))}
          <tr><td>注入到</td><td colSpan={2}>{v.on.target}</td></tr>
        </tbody>
      </table>
      <div className="st-row">
        <h4 style={{ margin: 0 }}>过程</h4>
        <div className="seg"><button className={log === 'on' ? 'on' : ''} onClick={() => setLog('on')}>机制都开着</button>{off && <button className={log === 'off' ? 'on' : ''} onClick={() => setLog('off')}>关掉机制</button>}</div>
      </div>
      {cur.steps.length ? (
        <table className="st-steps">
          <tbody>{cur.steps.map((s) => (
            <tr key={s.id}><td className="num">{clock(Math.max(0, s.t - cur.start))}</td><td>{CLS_NAME[s.cls]}</td>
              <td><b>{s.title}</b><div className="d">{s.desc}</div></td></tr>
          ))}</tbody>
        </table>
      ) : <p className="st-hint">这一遍没有产生可见的过程。</p>}
    </>
  );
}

const stateOf = (v: CaseVerdict | undefined, busy: boolean): [string, string] =>
  busy ? ['run', '运行中…'] : !v ? ['', ''] : !v.pass ? ['no', '不通过'] : ['ok', v.effect === 'worse' ? '通过 · 机制有用' : v.effect === 'fired' ? '通过 · 机制动过' : '通过 · 机制没动'];

export function VerifyStage({ gen, param }: { gen: GenId; /** 从设计环带过来的：风险项或机制的编号，进来就选中它对应的用例 */ param?: string }) {
  const d = useDesign();
  const cases = useMemo(() => casesOf(gen), [gen]);
  const [sel, setSel] = useState<string>(cases[0]?.key ?? '');
  const [got, setGot] = useState<Record<string, CaseVerdict>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [sec, setSec] = useState(7200);
  const [withDegrade, setWithDegrade] = useState(false);
  useEffect(() => {
    if (!param) return;
    const hit = cases.find((x) => x.risk.id === param) ?? cases.find((x) => x.mechIds.includes(param) || x.degrade.includes(param));
    if (hit) setSel(hit.key);
  }, [param, cases]);
  const c = cases.find((x) => x.key === sel);

  const keyOf = (x: Case) => `${x.key}|${sec}|${withDegrade ? 'd' : ''}`;
  const run1 = async (x: Case) => {
    setBusy(x.key); setErr('');
    const offIds = withDegrade ? [...x.mechIds, ...x.degrade] : x.mechIds;
    try { const v = await run(x.modeId, offIds, gen, sec); setGot((g) => ({ ...g, [keyOf(x)]: v })); return v; }
    catch (e) { setErr(String((e as Error).message || e)); return null; }
    finally { setBusy(null); }
  };
  const [all, setAll] = useState(false);
  const runAll = async () => {
    setAll(true);
    for (const x of cases) { if (!got[keyOf(x)]) { setSel(x.key); if (!(await run1(x))) break; } }
    setAll(false);
  };

  const done = cases.filter((x) => got[keyOf(x)]);
  const passed = done.filter((x) => got[keyOf(x)].pass).length;
  const useful = done.filter((x) => got[keyOf(x)].effect === 'worse').length;

  return (
    <div className="st-page">
      <div className="st-kpis">
        <div className="st-kpi"><span>用例</span><b>{cases.length}<small>条</small></b><em>top 10 风险的单条故障和组合场景</em></div>
        <div className="st-kpi"><span>跑过</span><b>{done.length}<small>/ {cases.length}</small></b><em>{WINDOWS.find((w) => w[1] === sec)?.[0]}窗口</em></div>
        <div className={'st-kpi ' + (done.length ? (passed === done.length ? 'good' : 'bad') : '')}><span>通过</span><b>{done.length ? passed : '—'}<small>{done.length ? `/ ${done.length}` : ''}</small></b><em>{done.length - passed > 0 ? `${done.length - passed} 条不通过，可回馈给设计` : '机制开着时走到已处置'}</em></div>
        <div className="st-kpi"><span>机制确实有用</span><b>{done.length ? useful : '—'}<small>{done.length ? '条' : ''}</small></b><em>关掉以后结果更差</em></div>
        <div className="st-kpi"><span>设计方案</span><b>{d.measures.length}<small>条措施</small></b><em>评测只验机制，措施的收益在设计环算</em></div>
      </div>

      <div className="st-split">
        <div className="st-panel">
          <div className="st-list-h">用例<span><button className="st-tag" disabled={busy != null} onClick={runAll} title="把还没跑过的用例依次跑一遍。一条几十秒">{all ? '正在全部运行…' : '全部运行'}</button></span></div>
          {cases.map((x) => {
            const [cls, text] = stateOf(got[keyOf(x)], busy === x.key);
            return (
              <button key={x.key} className={'st-pick' + (sel === x.key ? ' on' : '')} onClick={() => setSel(x.key)}>
                <span className="r1"><b>{x.label}</b><span className={'num ' + cls}>{text}</span></span>
                <span className="r2">{x.kind} · 关掉 {x.mechIds.join('、') || '（没有可开关的机制）'}</span>
              </button>
            );
          })}
        </div>
        {c && (
          <div className="st-panel">
            <div className="st-head">
              <div>
                <h3>{c.label}</h3>
                <div className="sub">{c.kind} · {c.modeId.startsWith('preset:') ? `组合场景 ${c.modeId.slice(7)}` : `故障码 ${c.modeId}`} · 对比时关掉：{c.mechIds.join('、') || '没有可开关的机制'}{c.note ? <><br />为什么用这条故障来验：{c.note}</> : null}</div>
              </div>
              <div className="acts">
                <button onClick={() => goRoute({ view: 'stage', stage: 'design', rest: ['plan', c.risk.id] })} title="回到可靠性设计里的这条风险">看设计</button>
                <button className="primary" onClick={() => run1(c)} disabled={busy != null}>
                  {busy === c.key ? <><i className="st-spin" />运行中</> : busy ? '等上一条跑完' : got[keyOf(c)] ? '重新运行' : '运行'}
                </button>
              </div>
            </div>
            <div className="st-row">
              <label>观察窗口
                <select value={sec} onChange={(e) => setSec(+e.target.value)} title="短窗看动作发生的那几分钟，长窗看最终结论">
                  {WINDOWS.map(([n, v]) => <option key={v} value={v}>{n}</option>)}
                </select>
              </label>
              {c.degrade.length > 0 && <label title="降级保护（例如过温降频）默认不关：关掉它不是少一层保护，而是不降载硬扛，跑出来反而看着影响更小">
                <input type="checkbox" checked={withDegrade} onChange={(e) => setWithDegrade(e.target.checked)} /> 连降级保护（{c.degrade.join('、')}）一起关
              </label>}
              <span className="grow" />
              <span className="st-hint" style={{ margin: 0 }} title={`一般的故障看有没有在窗口内走到已处置或完全恢复；高温类场景气温不落就一直算在过程中，判的是降载幅度（最低 SLA 不低于 ${(HEAT_SLA * 100).toFixed(0)}%）。两条判据都是本项目定的标准，不是厂商指标。`}>判据 ⓘ</span>
            </div>
            {err && <div className="st-verdict no"><b>出错</b><span>{err}</span></div>}
            {busy === c.key && !got[keyOf(c)] && <div className="st-verdict wait"><b>运行中</b><span>整座园区的仿真要推进一遍（机制开、关各一次），大约几十秒，界面不会卡住。</span></div>}
            {got[keyOf(c)] ? <Result c={c} v={got[keyOf(c)]} key={keyOf(c)} />
              : busy !== c.key && <div className="st-empty" style={{ marginTop: 14 }}>还没有运行。点右上角"运行"，用和 3D 里同一套事件仿真、同一个种子跑这条用例。</div>}
          </div>
        )}
      </div>
    </div>
  );
}
