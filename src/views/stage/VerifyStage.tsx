// 03 可靠性评测：把设计里选的机制放到故障下跑一遍，开一遍关一遍，看它到底兜住了什么。
import { useEffect, useMemo, useState, useRef } from 'react';
import type { GenId } from '../../remap/aidc-scenario.ts';
import { ImpactBrief } from './ImpactTab.tsx';
import { casesOf, matchCase, type Case } from '../../platform/cases.ts';
import { setSub } from './Stage.tsx';
import { safetyNote, HEAT_SLA, STATE_NAME, type CaseVerdict, type VerifyProgress } from '../../platform/verify.ts';
import { run } from '../../platform/verifyClient.ts';
import { CLS_NAME } from '../../sim/story.ts';
import { add } from '../../platform/feedback.ts';
import { useDesign } from '../../platform/design.ts';
import { go as goRoute } from '../../platform/route.ts';
import { toast } from '../shared/toast.ts';

import { record, useResults } from '../../platform/results.ts';
const clock = (s: number) => (s < 60 ? `${s.toFixed(1)} 秒` : s < 3600 ? `${(s / 60).toFixed(1)} 分钟` : `${(s / 3600).toFixed(2)} 小时`);

/** 观察窗口：短窗看动作发生的那几分钟，长窗看最终结论。 */
const WINDOWS: [string, number][] = [['5 分钟', 300], ['30 分钟', 1800], ['2 小时', 7200]];

const temp = (v:number|null) => v==null?'无观测':v.toFixed(1)+' ℃';
const same = (a: unknown, b: unknown) => a === b;

function Result({ c, v, sec }: { c: Case; v: CaseVerdict; sec: number }) {
  const [log, setLog] = useState<'on' | 'off'>('on');
  const cur = log === 'off' && v.off ? v.off : v.on;
  const off = v.off;
  const row = (label: string, a: string, b: string | null) => <tr><td>{label}</td><td className="num">{a}</td><td className={'num' + (b != null && !same(a, b) ? ' diff' : '')}>{b ?? '—'}</td></tr>;
  const fmtDegr = (s: number) => (s ? clock(s) : '没有影响'), fmtAt = (s: number | null, none: string) => (s == null ? none : clock(s));
  const d = useDesign();
  function send(to: 'analyze' | 'design') {
    const detail = [v.why, safetyNote(v.on.exposure), '累计吞吐损失 '+v.on.lost.toFixed(2)+' 任务秒', '观测窗口 ' + clock(sec), '方案停用 ' + (d.mechOff.join('、') || '无'), '对照停用 ' + (v.mechIds.join('、') || '无'), '最低 SLA ' + (v.on.minSla * 100).toFixed(2) + '%'].join(' · ');
    add({ from: 'verify', to, gen: d.gen, kind: !v.pass ? 'fail' : 'review', source: 'local', modeId: c.modeId,
      title: `业务评测${v.pass ? '通过，建议复核' : '未通过'} · ${c.label}`, detail, target: { kind: 'risk', id: c.risk.id, name: c.risk.name } });
    toast('已发送评测结果', { label: '查看', run: () => goRoute({ view: 'stage', stage: to, rest: to === 'analyze' ? ['all','inbox'] : ['inbox'] }) });
  }
  return (
    <>
      <div className={'st-verdict ' + (v.pass ? 'ok' : 'no')}>
        <b>{v.pass ? '业务通过' : '业务未通过'}</b><span>{v.why}</span>
        <button onClick={() => send('analyze')}>回馈给分析</button>
        <button onClick={() => send('design')}>回馈给设计</button>
      </div>
      <p className="st-hint"><strong>Safety 观察</strong> · {safetyNote(v.on.exposure)}</p>
      <table className="st-cmp">
        <thead><tr><th>比较项</th><th>当前方案</th><th>{off ? '额外关闭 ' + v.mechIds.join('、') : '无对照'}</th></tr></thead>
        <tbody>
          {row('结论', STATE_NAME[v.on.state] ?? v.on.state, off ? STATE_NAME[off.state] ?? off.state : null)}
          {row('受影响的超节点', `${v.on.sns} 个`, off ? `${off.sns} 个` : null)}
          {row('最低 SLA', `${(v.on.minSla * 100).toFixed(1)}%`, off ? `${(off.minSla * 100).toFixed(1)}%` : null)}
          {row('累计吞吐损失', v.on.lost.toFixed(2)+' 任务秒', off ? off.lost.toFixed(2)+' 任务秒' : null)}
          {row('计算柜同时失电峰值', String(v.on.exposure.maxUnpowered), off ? String(off.exposure.maxUnpowered) : null)}
          {row('任一计算柜失电时长', clock(v.on.exposure.unpoweredSeconds), off ? clock(off.exposure.unpoweredSeconds) : null)}
          {row('结温峰值', temp(v.on.exposure.peakC), off ? temp(off.exposure.peakC) : null)}
          {row('结温超过 85 ℃ 时长', clock(v.on.exposure.hotSeconds),off ? clock(off.exposure.hotSeconds) : null)}
          {row('过温下电柜数峰值', String(v.on.exposure.maxThermalOff),off ? String(off.exposure.maxThermalOff) : null)}
          {row('首次过温下电',fmtAt(v.on.exposure.firstTrip,'未触发'),off ? fmtAt(off.exposure.firstTrip,'未触发') : null)}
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
      <p className="st-hint">累计吞吐损失为各任务吞吐缺口的时间积分。温度是简化热模型的结温，85 ℃ 降频、105 ℃ 保护下电均为仿真假设。业务通过不能证明供电、消防或液冷系统安全。</p>
      <div className="st-row">
        <h4 style={{ margin: 0 }}>过程</h4>
        <div className="seg"><button className={log === 'on' ? 'on' : ''} onClick={() => setLog('on')}>当前方案</button>{off && <button className={log === 'off' ? 'on' : ''} onClick={() => setLog('off')}>关掉机制</button>}</div>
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
  busy ? ['run', '运行中…'] : !v ? ['', ''] : !v.pass ? ['no', '不通过'] : ['ok', !v.off ? '通过 · 无对照' : v.effect === 'better' ? '通过 · 待复核' : v.effect === 'worse' ? '通过 · 有改善' : v.effect === 'fired' ? '通过 · 机制动过' : '通过 · 机制没动'];

// 跨环节查看回馈再返回时沿用同一组评测选项，与会话中的结果保持一致。
const options = { sec: 300, withDegrade: false };

export function VerifyStage({ gen, param }: { gen: GenId; /** 从设计环带过来的：风险项或机制的编号，进来就选中它对应的用例 */ param?: string }) {
  const d = useDesign();
  const cases = useMemo(() => casesOf(gen, d.mechOff), [gen, d.mechOff]);
  const c = param ? matchCase(cases, param) : cases[0];
  const sel = c?.key;
  const got = useResults();
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [sec, setSec] = useState(options.sec);
  const [withDegrade, setWithDegrade] = useState(options.withDegrade);
  useEffect(() => { Object.assign(options, { sec, withDegrade }); }, [sec, withDegrade]);
  const stop = useRef(false);
  const controller=useRef<AbortController|null>(null);
  const [progress,updateProgress]=useState<VerifyProgress>({phase:'on',percent:0});
  useEffect(() => () => { stop.current = true; controller.current?.abort(); }, []);
  useEffect(() => { document.querySelector('#stages .st-pick.on')?.scrollIntoView({ block: 'nearest' }); }, [sel]);
  const keyOf = (x: Case) => [x.key,sec,withDegrade && x.degrade.length ? 'd' : '',...d.mechOff].join('|');
  const compare = (x: Case) => withDegrade ? [...x.mechIds, ...x.degrade] : x.mechIds;
  const run1 = async (x: Case) => {
    setBusy(x.key); setErr('');
    const offIds = compare(x);
    const current = controller.current = new AbortController();
    updateProgress({phase:'on',percent:0});
    try { const v = await run(x.modeId, offIds, gen, sec, d.mechOff,{signal:current.signal,progress:updateProgress}); record(keyOf(x), v, x, sec, d); return v; }
    catch (e) { if (current.signal.aborted) return null; setErr(String((e as Error).message || e)); return null; }
    finally { controller.current=null; setBusy(null); }
  };
  const [all, setAll] = useState(false);
  const runAll = async () => {
    stop.current = false; setAll(true);
    for (const x of cases) { if (stop.current) break; if (!got[keyOf(x)]) { setSub('cases', x.key); if (!(await run1(x))) break; } }
    setAll(false);
  };

  const done = cases.filter((x) => got[keyOf(x)]);
  const passed = done.filter((x) => got[keyOf(x)].pass).length;
  const useful = done.filter((x) => got[keyOf(x)].effect === 'worse').length;

  return (
    <div className="st-page">
      <div className="st-kpis">
        <div className="st-kpi"><span>用例</span><b>{cases.length}<small>条</small></b><em>已映射风险的故障与组合场景</em></div>
        <div className="st-kpi"><span>已运行</span><b>{done.length}<small>/ {cases.length}</small></b><em>{WINDOWS.find((w) => w[1] === sec)?.[0]}窗口</em></div>
        <div className={'st-kpi ' + (done.length ? (passed === done.length ? 'good' : 'bad') : '')}><span>业务判据通过</span><b>{done.length ? passed : '—'}<small>{done.length ? `/ ${done.length}` : ''}</small></b><em>{done.length - passed > 0 ? `${done.length - passed} 条不通过，可回馈给设计` : '按当前方案和用例判据评估'}</em></div>
        <div className="st-kpi"><span>对照组劣化</span><b>{done.length ? useful : '—'}<small>{done.length ? '条' : ''}</small></b><em>关掉以后结果更差</em></div>
        <div className="st-kpi"><span>设计方案</span><b>{d.measures.length}<small>条措施</small></b><em>停用机制 {d.mechOff.join('、') || '无'}</em></div>
      </div>

      <div className="st-split">
        <div className="st-panel">
          <div className="st-list-h">用例<span>{all && <button onClick={() => { stop.current = true; }}>本条后停止</button>}<button className="st-tag" disabled={busy != null} onClick={runAll} title="把还没跑过的用例依次跑一遍。一条几十秒">{all ? '正在全部运行…' : '全部运行'}</button></span></div>
          {cases.map((x) => {
            const [cls, text] = stateOf(got[keyOf(x)], busy === x.key);
            return (
              <button key={x.key} data-risk={x.risk.id} className={'st-pick' + (sel === x.key ? ' on' : '')} onClick={() => setSub('cases', x.key)}>
                <span className="r1"><b>{x.label}</b><span className={'num ' + cls}>{text}</span></span>
                <span className="r2">{x.kind} · 对照 {compare(x).join('、') || '未选择'}</span>
              </button>
            );
          })}
        </div>
        {!c && <div className="st-empty">当前设施没有与 {param} 匹配的用例，请选择其他故障或在内网补充场景。</div>}
        {c && (
          <div className="st-panel">
            <div className="st-head">
              <div>
                <h3>{c.label}</h3>
                <div className="sub">{c.kind} · {c.modeId.startsWith('preset:') ? `组合场景 ${c.modeId.slice(7)}` : `故障码 ${c.modeId}`} · 对照组额外关闭 {compare(c).join('、') || '无'}{c.note ? <><br />为什么用这条故障来验：{c.note}</> : null}</div>
              </div>
              <div className="acts">
                <button onClick={() => goRoute({ view: 'stage', stage: 'design', rest: ['plan', c.risk.id] })} title="回到可靠性设计里的这条风险">看设计</button>
                {busy && <button onClick={()=>{stop.current=true; controller.current?.abort();}}>取消评测</button>}
                <button className="primary" onClick={() => run1(c)} disabled={busy != null}>
                  {busy === c.key ? <><i className="st-spin" />运行中</> : busy ? '等上一条跑完' : got[keyOf(c)] ? '重新运行' : '运行'}
                </button>
              </div>
            </div>
            <div className="st-row">
              <label>观察窗口
                <select disabled={!!busy} value={sec} onChange={(e) => setSec(+e.target.value)} title="短窗看动作发生的那几分钟，长窗看最终结论">
                  {WINDOWS.map(([n, v]) => <option key={v} value={v}>{n}</option>)}
                </select>
              </label>
              {c.degrade.length > 0 && <label title="降级保护（例如过温降频）默认不关：关掉它不是少一层保护，而是不降载硬扛，跑出来反而看着影响更小">
                <input type="checkbox" disabled={!!busy} checked={withDegrade} onChange={(e) => setWithDegrade(e.target.checked)} /> 连降级保护（{c.degrade.join('、')}）一起关
              </label>}
              <span className="grow" />
              <span className="st-hint" style={{ margin: 0 }} title={`一般的故障看有没有在窗口内走到已处置或完全恢复；高温类场景气温不落就一直算在过程中，判的是降载幅度（最低 SLA 不低于 ${(HEAT_SLA * 100).toFixed(0)}%）。两条判据都是本项目定的标准，不是厂商指标。`}>判据 ⓘ</span>
            </div>
            <ImpactBrief id={c.risk.id} gen={d.gen} stage="verify"/>
            {err && <div className="st-verdict no"><b>出错</b><span>{err}</span></div>}
            {busy === c.key && <div className="st-verdict wait">
              <b>{progress.phase==='on'?'当前方案':'对照方案'}</b>
              <span>{progress.percent===0?'初始化仿真…':'观察窗口已推进 '+progress.percent+'%'}　<progress aria-label="本轮仿真进度" value={progress.percent} max={100}/></span>
              {got[keyOf(c)]&&<small>下方保留上次完整结果</small>}
            </div>}
            {got[keyOf(c)] ? <Result sec={sec} c={c} v={got[keyOf(c)]} key={keyOf(c)} />
              : busy !== c.key && <div className="st-empty" style={{ marginTop: 14 }}>还没有运行。点右上角"运行"，用和 3D 里同一套事件仿真、同一个种子跑这条用例。</div>}
          </div>
        )}
      </div>
    </div>
  );
}
