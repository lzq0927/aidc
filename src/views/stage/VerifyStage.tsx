// 03 可靠性评测：把设计里选的机制放到故障下跑一遍，开一遍关一遍，看它到底兜住了什么。
import { useMemo, useState } from 'react';
import type { GenId } from '../../remap/aidc-scenario.ts';
import { risks, type Risk } from '../../platform/risks.ts';
import { HEAT_SLA, STATE_NAME, type CaseVerdict } from '../../platform/verify.ts';
import { run } from '../../platform/verifyClient.ts';
import { CLS_NAME } from '../../sim/story.ts';
import { add } from '../../platform/feedback.ts';
import { useDesign } from '../../platform/design.ts';
import { Inbox } from './Inbox.tsx';
import { EmbedSlot } from './Embed.tsx';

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

function Result({ c, v }: { c: Case; v: CaseVerdict }) {
  const [log, setLog] = useState<'on' | 'off' | null>('on');
  const cur = log === 'on' ? v.on : log === 'off' ? v.off : null;
  return (
    <>
      <div className={'st-verdict ' + (v.pass ? 'ok' : 'no')}>
        <b>{v.pass ? '通过' : '不通过'}</b><span style={{ flex: 1 }}>{v.why}</span>
        {!v.pass && <button onClick={() => { add({ from: 'verify', to: 'design', kind: 'fail', source: 'local', title: `评测不通过：${c.label}`, detail: v.why, target: { kind: 'risk', id: c.risk.id, name: c.risk.name } }); alert('已回馈给可靠性设计。'); }}>回馈给设计</button>}
        {v.pass && v.effect === 'none' && v.off && v.mechIds.length > 0 && <button onClick={() => { add({ from: 'verify', to: 'analyze', kind: 'defect', source: 'local', title: `${v.mechIds.join('、')} 在"${c.label}"里开关没有区别`, detail: `${v.why}如果现实中这条机制确实在兜这条故障，那是仿真里缺了这条路径；如果不是它兜的，可用度模型里把它算成这一项的冗余就不对。`, target: { kind: 'mech', id: v.mechIds[0], name: v.mechIds.join('、') } }); alert('已回馈给可靠性分析。'); }}>回馈给分析</button>}
      </div>
      <table>
        <thead><tr><th>比较项</th><th>机制都开着</th><th>关掉 {v.mechIds.join('、') || '—'}</th></tr></thead>
        <tbody>
          <tr><td>结论</td><td>{STATE_NAME[v.on.state] ?? v.on.state}</td><td>{v.off ? STATE_NAME[v.off.state] ?? v.off.state : '—'}</td></tr>
          <tr><td>受影响的超节点</td><td className="num">{v.on.sns} 个</td><td className="num">{v.off ? `${v.off.sns} 个` : '—'}</td></tr>
          <tr><td>最低 SLA</td><td className="num">{(v.on.minSla * 100).toFixed(1)}%</td><td className="num">{v.off ? `${(v.off.minSla * 100).toFixed(1)}%` : '—'}</td></tr>
          <tr><td>业务受影响时长</td><td className="num">{v.on.degr ? clock(v.on.degr) : '没有影响'}</td><td className="num">{v.off ? (v.off.degr ? clock(v.off.degr) : '没有影响') : '—'}</td></tr>
          <tr><td>冗余接管出现在</td><td className="num">{v.on.protectAt == null ? '没有这一步' : clock(v.on.protectAt)}</td><td className="num">{v.off ? (v.off.protectAt == null ? '没有这一步' : clock(v.off.protectAt)) : '—'}</td></tr>
          <tr><td>走到已处置用了</td><td className="num">{v.on.settleSec == null ? '没走到' : clock(v.on.settleSec)}</td><td className="num">{v.off ? (v.off.settleSec == null ? '没走到' : clock(v.off.settleSec)) : '—'}</td></tr>
          {v.mechIds.map((id) => (
            <tr key={id}><td>{id} 动作</td>
              <td className="num">{v.on.mech[id]?.n ? `${v.on.mech[id].n} 次，成功 ${v.on.mech[id].ok} 次` : '没有动作'}</td>
              <td className="num">{v.off ? '关掉了' : '—'}</td></tr>
          ))}
          <tr><td>注入到</td><td colSpan={2}>{v.on.target}</td></tr>
        </tbody>
      </table>
      <h4>过程
        <button className={log === 'on' ? 'on' : ''} style={{ marginLeft: 10 }} onClick={() => setLog('on')}>机制都开着</button>
        {v.off && <button className={log === 'off' ? 'on' : ''} onClick={() => setLog('off')}>关掉机制</button>}
      </h4>
      {cur && (cur.steps.length ? (
        <table>
          <thead><tr><th style={{ width: 90 }}>时刻</th><th style={{ width: 90 }}>阶段</th><th>发生了什么</th></tr></thead>
          <tbody>{cur.steps.map((s) => (
            <tr key={s.id}><td className="num">{clock(Math.max(0, s.t - cur.start))}</td><td>{CLS_NAME[s.cls]}</td>
              <td><b>{s.title}</b><div className="hint">{s.desc}</div></td></tr>
          ))}</tbody>
        </table>
      ) : <p className="hint">这一遍没有产生可见的过程。</p>)}
    </>
  );
}

export function VerifyStage({ gen }: { gen: GenId }) {
  const d = useDesign();
  const cases = useMemo(() => casesOf(gen), [gen]);
  const [sel, setSel] = useState<string>(cases[0]?.key ?? '');
  const [got, setGot] = useState<Record<string, CaseVerdict>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [sec, setSec] = useState(7200);
  const [withDegrade, setWithDegrade] = useState(false);
  const c = cases.find((x) => x.key === sel);

  const go = async (x: Case) => {
    setBusy(x.key); setErr('');
    const offIds = withDegrade ? [...x.mechIds, ...x.degrade] : x.mechIds;
    try { const v = await run(x.modeId, offIds, gen, sec); setGot((g) => ({ ...g, [`${x.key}|${sec}|${withDegrade ? 'd' : ''}`]: v })); }
    catch (e) { setErr(String((e as Error).message || e)); }
    finally { setBusy(null); }
  };

  const keyOf = (x: Case) => `${x.key}|${sec}|${withDegrade ? 'd' : ''}`;
  const done = Object.entries(got);
  const passed = done.filter(([, v]) => v.pass).length;

  return (
    <div className="page">
      <p className="lead">
        设计说"靠这条机制兜住"，这一环就把它放到故障里跑一遍证明。每条用例跑两遍——机制都开着一遍、把可开关的机制关掉一遍——比较两次的结论、影响范围和时序。
        用的是和 3D 里同一套事件仿真，同一个种子，结果可复现。<b>这是仿真推演，不是真机实测</b>；动作时间和成功率取公开资料和本项目的假设。
      </p>

      <div className="st-cards">
        <div className="st-card"><b>{cases.length}</b><span>可跑的用例（top 10 风险的单条故障和组合场景）</span></div>
        <div className="st-card"><b>{done.length}</b><span>这次打开以后跑过的</span></div>
        <div className={'st-card ' + (done.length && passed === done.length ? 'good' : done.length ? 'bad' : '')}><b>{passed} / {done.length || '—'}</b><span>通过的</span></div>
        <div className="st-card"><b>{d.measures.length}</b><span>设计环选中的措施（评测只验机制，措施的收益在设计环算）</span></div>
      </div>

      <p className="hint">
        判据：一般的故障看"有没有在 2 小时内走到已处置或完全恢复"；高温类场景气温不落就一直算在过程中，判的是降载幅度（最低 SLA 不低于 {(HEAT_SLA * 100).toFixed(0)}%）。
        两条判据都是本项目定的标准，不是厂商指标。
      </p>

      <div className="st-split">
        <div className="st-pane">
          <h4>用例</h4>
          {cases.map((x) => {
            const v = got[keyOf(x)];
            return (
              <button key={x.key} className={'st-pick' + (sel === x.key ? ' on' : '')} onClick={() => setSel(x.key)}>
                <span className="r1"><b>{x.label}</b><span className="num">{busy === x.key ? '跑着…' : v ? (v.pass ? (v.effect === 'worse' ? '通过 · 机制有用' : v.effect === 'fired' ? '通过 · 机制动过' : '通过 · 机制没动') : '不通过') : ''}</span></span>
                <span className="r2">{x.kind} · 关掉 {x.mechIds.join('、') || '（没有可开关的机制）'}{x.degrade.length ? ` · 降级保护 ${x.degrade.join('、')}` : ''}</span>
              </button>
            );
          })}
        </div>
        <div className="st-pane">
          {!c ? <p className="hint">左边选一条用例。</p> : <>
            <h4>{c.label}</h4>
            <p className="hint">{c.kind} · 故障码 {c.modeId.startsWith('preset:') ? `组合场景 ${c.modeId.slice(7)}` : c.modeId} · 关掉的机制：{c.mechIds.join('、') || '没有可开关的'}</p>
            {c.note && <p className="hint">为什么用这条故障来验：{c.note}</p>}
            <p>
              <button onClick={() => go(c)} disabled={busy != null}>
                {busy === c.key ? '正在跑（整座园区的仿真要推进一遍，几十秒）…' : busy ? '等上一条跑完' : got[keyOf(c)] ? '重跑' : '跑这条用例'}
              </button>
              <label style={{ marginLeft: 12 }}>观察窗口
                <select value={sec} onChange={(e) => setSec(+e.target.value)} style={{ marginLeft: 6, font: 'inherit' }}>
                  {WINDOWS.map(([n, v]) => <option key={v} value={v}>{n}</option>)}
                </select>
              </label>
              {c.degrade.length > 0 && <label style={{ marginLeft: 12 }}>
                <input type="checkbox" checked={withDegrade} onChange={(e) => setWithDegrade(e.target.checked)} /> 连降级保护（{c.degrade.join('、')}）一起关
              </label>}
            </p>
            {err && <p className="st-verdict no">{err}</p>}
            {got[keyOf(c)] && <Result c={c} v={got[keyOf(c)]} />}
          </>}
        </div>
      </div>

      <h3>收到的回馈</h3>
      <Inbox stage="verify" />

      <h3>内网平台</h3>
      <EmbedSlot stage="verify" gen={gen} />
    </div>
  );
}
