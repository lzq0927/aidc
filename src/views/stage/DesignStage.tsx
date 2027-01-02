// 02 可靠性设计：针对分析排出来的 top 风险选措施和机制，实时算收益，自检有没有问题。
import { useEffect, useMemo } from 'react';
import { facilityMeasures, type GenId } from '../../remap/aidc-scenario.ts';
import { ImpactBrief } from './ImpactTab.tsx';
import { useRecovery } from './recovery.ts';
import { impacts } from '../../platform/impact.ts';
import { risks, type Risk } from '../../platform/risks.ts';
import { DEFAULT_TARGET_AVAIL, benefit, hoursOfAvail, resetMeasures, set, toggleMechanism, toggleMeasure, useDesign } from '../../platform/design.ts';
import { add } from '../../platform/feedback.ts';
import { go } from '../../platform/route.ts';
import { MCLASS, MECH, MECHANISMS, fmtReal, forGen, mechFor } from '../../data/catalog.ts';
import { toast } from '../shared/toast.ts';
import { setSub } from './Stage.tsx';

const h2 = (v: number) => v.toFixed(2);
const h3 = (v: number) => v.toFixed(3);
const toAnalyzeInbox = { label: '去看', run: () => go({ view: 'stage', stage: 'analyze', rest: ['all', 'inbox'] }) };

/** 自检：按现在选的措施，设计本身有没有说不通的地方。每条都能回馈出去。 */
function checks(gen: GenId, rs: Risk[], b: ReturnType<typeof benefit>, target: number) {
  const out: { id: string; bad: boolean; text: string; fb?: { kind: 'gap' | 'defect'; to: 'analyze'; title: string; detail: string } }[] = [];
  if (b.hours > target) out.push({
    id: 'gap', bad: true,
    text: `按现在选的措施算，设施侧一年 ${h3(b.hours)} 小时，比目标 ${h3(target)} 小时多 ${h3(b.hours - target)} 小时。措施全上也只到 ${h3(b.allHours)} 小时。`,
    fb: { kind: 'gap', to: 'analyze', title: `设计算完仍差 ${h3(b.hours - target)} 小时，请重排优先级`, detail: `按现在的措施组合，设施侧年损失 ${h3(b.hours)} 小时，目标 ${h3(target)} 小时。措施库全上的极限是 ${h3(b.allHours)} 小时${b.allHours > target ? '，也达不到目标，说明光靠这些措施不够，要从结构上改' : ''}。` },
  });
  else out.push({ id: 'gap', bad: false, text: `按现在选的措施算，设施侧一年 ${h3(b.hours)} 小时，在目标 ${h3(target)} 小时以内。` });

  const naked = rs.filter((r) => r.measures.length === 0 && r.share >= 0.03);
  if (naked.length) out.push({
    id: 'naked', bad: true,
    text: `占比 3% 以上、但措施库里一条措施都没有的：${naked.map((r) => `${r.name}（${Math.round(r.share * 100)}%）`).join('、')}。这些项现在只能靠本来的冗余。`,
    fb: { kind: 'defect', to: 'analyze', title: `${naked.length} 项风险没有任何措施可选`, detail: `${naked.map((r) => `${r.name} 占 ${Math.round(r.share * 100)}%、一年 ${h3(r.hours)} 小时`).join('；')}。措施库里没有针对它们的条目，要么补措施，要么说明为什么不用管。` },
  });

  const blind = rs.filter((r) => r.modes.length === 0 && r.share >= 0.03);
  if (blind.length) out.push({
    id: 'blind', bad: true,
    text: `分析里算了损失、但事件仿真里没有对应故障的：${blind.map((r) => r.name).join('、')}。这几条评测环跑不了，机制到底兜不兜得住只有模型的假设、没有走过过程。`,
    fb: { kind: 'defect', to: 'analyze', title: `${blind.map((r) => r.name).join('、')}在仿真里没有对应故障，评测无从跑起`, detail: '可用度模型里算了这一项的损失，但故障模式库和事件仿真里没有这条故障，没法注入、也就没法验证机制。建议补一条故障模式和对应的仿真过程。' },
  });

  const dup = new Map<string, string[]>();
  for (const m of facilityMeasures(gen)) for (const id of m.ids) dup.set(id, [...(dup.get(id) ?? []), m.id]);
  const over = [...dup.entries()].filter(([, ms]) => ms.length > 1);
  if (over.length) out.push({
    id: 'overlap', bad: false,
    text: `有 ${over.length} 个设施项被不止一条措施指到（${over.slice(0, 3).map(([id, ms]) => `${id}←${ms.join('+')}`).join('、')}${over.length > 3 ? '…' : ''}）。模型里这几条是连乘、不是相加，收益不要重复计。`,
  });
  return out;
}

/** 一条横轴：0 在左（最好），越往右一年停得越久。目标是一道竖线，线左边算达标。 */
function Gauge({ base, now, all, target, meets }: { base: number; now: number; all: number; target: number; meets: boolean }) {
  const max = Math.max(base, target) * 1.08, x = (v: number) => `${Math.min(100, (v / max) * 100).toFixed(2)}%`;
  return (
    <div className="st-gauge" aria-hidden="true">
      <div className="track" /><div className="ok" style={{ width: x(target) }} />
      <span className="gp" style={{ left: x(all) }} title={`措施全上的极限 ${h2(all)} 小时`} /><span className="lb" style={{ left: x(all) }}>全上 {h2(all)}</span>
      <span className="gp" style={{ left: x(base) }} title={`一条措施都不上 ${h2(base)} 小时`} /><span className="lb" style={{ left: x(base) }}>不上 {h2(base)}</span>
      <span className="tg" style={{ left: x(target) }} /><span className="lb t" style={{ left: x(target) }}>目标 {h2(target)}</span>
      <span className={'gp now ' + (meets ? 'good' : 'bad')} style={{ left: x(now) }} title={`现在的方案 ${h2(now)} 小时`} />
    </div>
  );
}

function Plan({ gen, param }: { gen: GenId; param?: string }) {
  const d = useDesign();
  const rs = useMemo(() => risks(gen), [gen]);
  const b = useMemo(() => benefit(d), [d]);
  const ms = useMemo(() => facilityMeasures(gen), [gen]);
  useEffect(() => { if (param && rs.some((r) => r.id === param)) set({ risk: param }); }, [param, rs]);
  useEffect(() => { document.querySelector('#stages .st-pick.on')?.scrollIntoView({block:'nearest'}); }, [d.risk]);
  const sel = rs.find((r) => r.id === d.risk) ?? rs[0];
  const rowOf = (id: string) => b.rows.find((r) => r.id === id);
  const top = rs, maxH = Math.max(...b.rows.map(r => r.hoursPerYear), 1e-9);
  const nowOf = (r: Risk) => rowOf(r.id)?.hoursPerYear ?? r.hours;

  return (
    <div className="st-page">
      <div className="st-kpis">
        <div className={'st-kpi ' + (b.meets ? 'good' : 'bad')}><span>现在的方案</span><b>{h2(b.hours)}<small>小时 / 年</small></b><em>设施侧可用度 {(b.availability * 100).toFixed(3)}% · {d.measures.length} 条措施</em></div>
        <div className="st-kpi"><span>目标</span><b>{h2(d.targetHours)}<small>小时 / 年</small></b>
          <select value={d.targetHours.toFixed(3)} onChange={(e) => set({ targetHours: +e.target.value })} title="设施侧可用度目标。公开资料里没有给，是本项目定的标准，可以改">
            {[0.9990, 0.9995, DEFAULT_TARGET_AVAIL, 0.9998, 0.9999].map((a) => <option key={a} value={hoursOfAvail(a).toFixed(3)}>可用度 {(a * 100).toFixed(2)}%</option>)}
          </select></div>
        <div className={'st-kpi ' + (b.meets ? 'good' : 'bad')}><span>离目标</span><b>{b.meets ? '达标' : `+${h2(b.hours - d.targetHours)}`}{!b.meets && <small>小时</small>}</b><em>{b.meets ? `余量 ${h3(d.targetHours - b.hours)} 小时` : b.allHours > d.targetHours ? '措施全上也不够，要从结构上改' : '再加措施可以达标'}</em></div>
        <div className="st-kpi"><span>措施的收益</span><b>−{h2(b.cut)}<small>小时 / 年</small></b><em>一条不上 {h2(b.baseHours)} · 全上 {h2(b.allHours)}</em></div>
      </div>
      <div className="st-panel" style={{ marginTop: 14, paddingBottom: 12 }}>
        <Gauge base={b.baseHours} now={b.hours} all={b.allHours} target={d.targetHours} meets={b.meets} />
      </div>

      <div className="st-split">
        <div className="st-panel">
          <div className="st-list-h">分析交来的 TOP 风险<span>按现在的方案 · 小时 / 年</span></div>
          {top.map((r) => (
            <button key={r.id} data-risk={r.id} className={'st-pick' + (sel?.id === r.id ? ' on' : '')} onClick={() => setSub('plan', r.id)}>
              <span className="r1"><b>{r.name}</b><span className="num">{h3(nowOf(r))}</span></span>
              <span className="r2">{r.groupName} · 措施 {r.measures.filter((m) => d.measures.includes(m.id)).length}/{r.measures.length} · 机制 {r.mechs.length}{r.modes.length === 0 ? ' · 仿真里没有这条故障' : ''}</span>
              <span className="bar"><i style={{ width: `${(nowOf(r) / maxH) * 100}%` }} /></span>
            </button>
          ))}
        </div>

        {sel && (
          <div className="st-panel">
            <div className="st-head">
              <div>
                <h3>{sel.name}</h3>
                <div className="sub">{sel.groupName} · 一年接不住 {(rowOf(sel.id)?.perYear ?? sel.perYear).toFixed(2)} 次 · 每次影响{sel.blast} · 台数{sel.basis === 'drawing' ? '按公开图纸' : '是假设'}{sel.novel ? ' · 新形态设备，取值更不可靠' : ''}</div>
              </div>
              <div className="acts">
                <button onClick={resetMeasures} title="回到可用度模型里默认启用的那几条">恢复默认措施</button>
                <button className="primary" disabled={!sel.drive} title={sel.drive ? '到可靠性评测，把这条风险对应的故障跑一遍' : '事件仿真里没有这条故障，评测跑不了'} onClick={() => go({ view: 'stage', stage: 'verify', rest: ['cases', sel.id] })}>去评测验证</button>
              </div>
            </div>

            <ImpactBrief id={sel.id} gen={gen} stage="design"/>
            <h4>可选的措施</h4>
            {sel.measures.length === 0 ? <p className="st-hint">措施库里没有针对这一项的条目，它现在只靠本来的冗余接住。自检页会把这一点列出来。</p>
              : sel.measures.map((m) => {
                const full = ms.find((x) => x.id === m.id)!;
                return (
                  <label key={m.id} className="st-opt">
                    <input type="checkbox" checked={d.measures.includes(m.id)} onChange={() => toggleMeasure(m.id)} />
                    <span><b>{m.name}</b><span className="e"> · {m.effect}</span><span className="d">{full.rationale}。{m.enabled ? '可用度模型里默认算进去了。' : '默认没算进去。'}</span></span>
                  </label>
                );
              })}

            <h4>保护机制 · 事件评测方案</h4>
            <p className="st-hint">开关作用于所有关联用例。上方年损失由措施模型估算，机制效果需通过事件仿真验证。</p>
            {sel.mechs.length === 0 ? <p className="st-hint">事件仿真里没有对应的机制条目。</p>
              : sel.mechs.map(m => <div className="st-row" key={m.id}>
                  <label><input type="checkbox" disabled={!m.toggle || !MECH[m.id].on} checked={MECH[m.id].on && !d.mechOff.includes(m.id)}
                    onChange={() => toggleMechanism(m.id)} />{m.name}</label>
                  <button className="go" onClick={() => setSub('mech', m.id)}>{m.id} · 详情</button>
                </div>)}

            <h4>评测</h4>
            <p className="st-hint" style={{ margin: 0 }}>
              {sel.modes.length ? <>事件仿真里对应 {sel.modes.map((m) => m.name).join('、')}{sel.presets.length ? `，另有 ${sel.presets.length} 个组合场景` : ''}。{sel.driveNote ?? ''}</>
                : <>跑不了：可用度模型里算了这一项，但故障模式库和事件仿真里没有这条故障。机制兜不兜得住，现在只有模型里的假设。</>}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

function Mechs({ gen, param }: { gen: GenId; param?: string }) {
  const rs = useMemo(() => risks(gen), [gen]);
  const list = useMemo(() => forGen(MECHANISMS, gen).map((m) => mechFor(m, gen)), [gen]);
  const covers = (id: string) => rs.filter((r) => r.mechs.some((m) => m.id === id));
  useEffect(() => { if (param) document.getElementById(`mech-${param}`)?.scrollIntoView({ block: 'center' }); }, [param]);
  return (
    <div className="st-page">
      {MCLASS.map((C) => {
        const ms = list.filter((m) => m.cls === C.id);
        if (!ms.length) return null;
        return (
          <div key={C.id}>
            <h3>{C.name} <span className="st-hint" style={{ fontWeight: 400, marginLeft: 8 }}>{C.note}</span></h3>
            <div className="st-panel pad0">
              <table>
                <thead><tr><th style={{ width: 230 }}>机制</th><th>做什么</th><th style={{ width: 150 }}>成功率 / 耗时</th><th style={{ width: 230 }}>兜着的风险</th><th style={{ width: 70 }} /></tr></thead>
                <tbody>{ms.map((m) => {
                  const cv = covers(m.id), first = cv.find((r) => r.drive);
                  return (
                    <tr key={m.id} id={`mech-${m.id}`} style={param === m.id ? { background: 'var(--accent-soft)' } : undefined}>
                      <td><b>{m.name}</b><div className="st-hint" style={{ margin: '2px 0 0' }}>{m.id} · {m.toggle ? '可开关' : '固有'}</div></td>
                      <td style={{ color: 'var(--ink-2)' }}>{m.desc.length > 96 ? <span title={m.desc}>{m.desc.slice(0, 96)}…</span> : m.desc}</td>
                      <td className="num">{m.p != null ? `${m.cls === 'detect' ? '检出' : '成功'} ${(m.p * 100).toFixed(m.p > 0.995 ? 2 : 0)}%` : '—'}{m.real != null && <div className="st-hint" style={{ margin: 0 }}>{fmtReal(m.real)}</div>}{m.src && <div className="st-hint st-src" title={m.src}>出处 ⓘ</div>}</td>
                      <td>{cv.length ? <div className="st-tags">{cv.map((r) => <button key={r.id} data-risk={r.id} className="st-tag" onClick={() => setSub('plan', r.id)} title="在方案页里看这条风险">{r.name}</button>)}</div> : <span className="st-hint">不在 top 风险的对应表里</span>}</td>
                      <td>{first && m.toggle && <button className="go" title="到可靠性评测：开着跑一遍、关掉跑一遍" onClick={() => go({ view: 'stage', stage: 'verify', rest: ['cases', m.id] })}>评测</button>}</td>
                    </tr>
                  );
                })}</tbody>
              </table>
            </div>
          </div>
        );
      })}
      <p className="st-hint" style={{ marginTop: 16 }}>成功率和耗时取公开资料与 ReMAP 机制库，标"假设"的是本项目按公开描述估的。内网数据接进来后由数据源覆盖层替换（src/platform/source.ts）。</p>
    </div>
  );
}

function Checks({ gen }: { gen: GenId }) {
  const d = useDesign();
  const rs = useMemo(() => risks(gen), [gen]);
  const b = useMemo(() => benefit(d), [d]);
  const cs = checks(gen, rs, b, d.targetHours);
  if (d.mechOff.length) {
    const detail = '方案已关闭 ' + d.mechOff.join('、') + '，请核对设施模型中的冗余假设，并对关联故障重新评测。';
    cs.push({ id: 'disabled', text: detail, bad: true, fb: { kind: 'defect', to: 'analyze', title: '保护机制关闭，需复核冗余假设', detail } });
  }
  const items = impacts(gen,useRecovery(gen),d.measures);
  for (const [key, problems] of [
    ['单次恢复超出目标',items.filter(x=>x.late>0)],
    ['缺少 Safety 复核依据',items.filter(x=>!x.input.evidence)],
  ] as const) {
    if (!problems.length) continue;
    const text = key+' · '+problems.length+' 项。按损失卡时排序，优先核查 '+problems.slice(0,3).map(x=>x.spec.name).join('、')+'。单次目标含示例值，需现场确认。';
    cs.push({ id:key, bad:true, text, fb:{kind:'defect',to:'analyze',title:key,detail:text+' 涉及 '+problems.map(x=>x.spec.id).join('、')} });
  }
  const bad = cs.filter((c) => c.bad).length;
  return (
    <div className="st-page narrow">
      <div className="st-kpis">
        <div className={'st-kpi ' + (bad ? 'bad' : 'good')}><span>要处理</span><b>{bad}<small>项</small></b></div>
        <div className="st-kpi"><span>检查了</span><b>{cs.length}<small>项</small></b></div>
        <div className="st-kpi"><span>现在的方案</span><b>{h2(b.hours)}<small>小时 / 年</small></b></div>
        <div className="st-kpi"><span>目标</span><b>{h2(d.targetHours)}<small>小时 / 年</small></b></div>
      </div>
      <div style={{ marginTop: 14 }}>
        {cs.map((c) => (
          <div key={c.id} className={'st-verdict ' + (c.bad ? 'no' : 'ok')}>
            <b>{c.bad ? '要处理' : '没问题'}</b><span>{c.text}</span>
            {c.fb && <button onClick={() => { add({ gen, from: 'design', to: c.fb!.to, kind: c.fb!.kind, title: c.fb!.title, detail: c.fb!.detail, source: 'local' }); toast('已回馈给可靠性分析', toAnalyzeInbox); }}>回馈给分析</button>}
          </div>
        ))}
      </div>
      <p className="st-hint">自检只看设计本身说不说得通；机制在故障下到底兜不兜得住，要到可靠性评测里跑。</p>
    </div>
  );
}

export function DesignStage({ gen, sub, param }: { gen: GenId; sub: string; param?: string }) {
  return sub === 'mech' ? <Mechs gen={gen} param={param} /> : sub === 'check' ? <Checks gen={gen} /> : <Plan gen={gen} param={param} />;
}
