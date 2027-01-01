// 02 可靠性设计：针对分析排出来的 top 风险选措施和机制，实时算收益，自检有没有问题。
import { useMemo } from 'react';
import { facilityMeasures, type GenId } from '../../remap/aidc-scenario.ts';
import { risks, type Risk } from '../../platform/risks.ts';
import { DEFAULT_TARGET_AVAIL, benefit, hoursOfAvail, resetMeasures, set, toggleMeasure, useDesign } from '../../platform/design.ts';
import { add } from '../../platform/feedback.ts';
import { Inbox } from './Inbox.tsx';
import { EmbedSlot } from './Embed.tsx';

const h2 = (v: number) => v.toFixed(2);
const h3 = (v: number) => v.toFixed(3);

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

export function DesignStage({ gen }: { gen: GenId }) {
  const d = useDesign();
  const rs = useMemo(() => risks(gen), [gen]);
  const b = useMemo(() => benefit(d), [d]);
  const ms = useMemo(() => facilityMeasures(gen), [gen]);
  const sel = rs.find((r) => r.id === d.risk) ?? rs[0];
  const rowOf = (id: string) => b.rows.find((r) => r.id === id);
  const cs = checks(gen, rs, b, d.targetHours);

  return (
    <div className="page">
      <p className="lead">
        分析把 top 风险和目标交过来，这一环回答"上哪些措施、够不够"。左边点一条风险，右边勾措施，上面的数实时重算。
        措施的效果（能把故障率降多少、冗余能接住多少）都是本项目按公开资料估的假设，不是厂商承诺，<b>勾选只改算出来的数，不改现场任何东西</b>。
      </p>

      <div className="st-cards">
        <div className="st-card"><b>{h2(b.baseHours)}<small> 小时 / 年</small></b><span>一条措施都不上</span></div>
        <div className={'st-card ' + (b.meets ? 'good' : 'bad')}><b>{h2(b.hours)}<small> 小时 / 年</small></b><span>现在选的 {d.measures.length} 条措施（可用度 {(b.availability * 100).toFixed(3)}%）</span></div>
        <div className="st-card"><b>{h2(b.allHours)}<small> 小时 / 年</small></b><span>措施库全上的极限</span></div>
        <div className="st-card"><b>{h2(d.targetHours)}<small> 小时 / 年</small></b><span>目标（设施侧可用度 {((1 - d.targetHours / 8760) * 100).toFixed(3)}%，本项目定的）</span></div>
      </div>

      <div className={'st-verdict ' + (b.meets ? 'ok' : 'no')}>
        <b>{b.meets ? '达标' : '不达标'}</b>
        {b.meets ? `比目标好 ${h3(d.targetHours - b.hours)} 小时。` : `比目标差 ${h3(b.hours - d.targetHours)} 小时。`}
        <span className="grow" style={{ flex: 1 }} />
        <label>目标可用度
          <select value={d.targetHours.toFixed(3)} onChange={(e) => set({ targetHours: +e.target.value })} style={{ marginLeft: 6, font: 'inherit' }}>
            {[0.9990, 0.9995, DEFAULT_TARGET_AVAIL, 0.9998, 0.9999].map((a) => <option key={a} value={hoursOfAvail(a).toFixed(3)}>{(a * 100).toFixed(2)}% · {hoursOfAvail(a).toFixed(2)} 小时/年</option>)}
          </select>
        </label>
        <button onClick={resetMeasures} title="回到可用度模型里默认启用的那几条">恢复默认措施</button>
      </div>

      <div className="st-split">
        <div className="st-pane">
          <h4>分析交过来的 top 风险</h4>
          <p className="hint">按现在选的措施算出来的年损失排序。括号里是原始值（一条措施都不上）。</p>
          {rs.slice(0, 10).map((r) => {
            const now = rowOf(r.id);
            return (
              <button key={r.id} className={'st-pick' + (sel?.id === r.id ? ' on' : '')} onClick={() => set({ risk: r.id })}>
                <span className="r1"><b>{r.name}</b><span className="num">{h3(now?.hoursPerYear ?? r.hours)} h{now && Math.abs(now.hoursPerYear - r.hours) > 1e-6 ? ` （${h3(r.hours)}）` : ''}</span></span>
                <span className="r2">{r.groupName} · 接不住时影响{r.blast} · 措施 {r.measures.length} 条 · 机制 {r.mechs.length} 条{r.modes.length === 0 ? ' · 仿真里没有这条故障' : ''}{r.novel ? ' · 新形态设备' : ''}</span>
              </button>
            );
          })}
        </div>

        <div className="st-pane">
          {!sel ? <p className="hint">左边选一条风险。</p> : <>
            <h4>{sel.name}</h4>
            <p className="hint">
              {sel.groupName} · 一年接不住 {(rowOf(sel.id)?.perYear ?? sel.perYear).toFixed(2)} 次 · 每次影响{sel.blast} ·
              台数{sel.basis === 'drawing' ? '按公开图纸' : '是假设'}{sel.novel ? ' · 新形态设备，取值更不可靠' : ''}
            </p>

            <h4>可选的措施</h4>
            {sel.measures.length === 0 ? <p className="hint">措施库里没有针对这一项的条目。它现在只靠本来的冗余接住。</p>
              : sel.measures.map((m) => {
                const full = ms.find((x) => x.id === m.id)!;
                return (
                  <label key={m.id} className="st-opt">
                    <input type="checkbox" checked={d.measures.includes(m.id)} onChange={() => toggleMeasure(m.id)} />
                    <span><b>{m.name}</b><span className="e"> · {m.effect}</span><span className="d">{full.rationale}。{m.enabled ? '可用度模型里默认算进去了。' : '默认没算进去。'}</span></span>
                  </label>
                );
              })}

            <h4>兜这条风险的机制</h4>
            {sel.mechs.length === 0 ? <p className="hint">事件仿真里没有对应的机制条目。</p>
              : sel.mechs.map((m) => (
                <div key={m.id} className="st-opt">
                  <span><b>{m.id}</b> {m.name}<span className="d">{m.toggle ? '可以在评测里关掉做对比，看它到底兜住了什么。' : '不可开关：它是这套结构本来就有的，关掉没有对应的现实情形。'}</span></span>
                </div>
              ))}

            <h4>评测能不能跑</h4>
            <p className="hint">
              {sel.modes.length ? <>能。事件仿真里对应 {sel.modes.map((m) => m.id).join('、')}，到评测环可以注入走一遍。</>
                : <>不能。可用度模型里算了这一项，但故障模式库和事件仿真里没有这条故障。机制兜不兜得住，现在只有模型里的假设。</>}
            </p>
          </>}
        </div>
      </div>

      <h3>设计自检</h3>
      <p className="hint">按现在选的措施逐条检查。有问题的可以直接回馈给分析环，由它决定要不要改模型或重排优先级。</p>
      {cs.map((c) => (
        <div key={c.id} className={'st-verdict ' + (c.bad ? 'no' : 'ok')}>
          <b>{c.bad ? '要处理' : '没问题'}</b><span style={{ flex: 1 }}>{c.text}</span>
          {c.fb && <button onClick={() => { add({ from: 'design', to: c.fb!.to, kind: c.fb!.kind, title: c.fb!.title, detail: c.fb!.detail, source: 'local' }); alert('已回馈给可靠性分析。'); }}>回馈给分析</button>}
        </div>
      ))}

      <h3>收到的回馈</h3>
      <Inbox stage="design" />

      <h3>内网平台</h3>
      <EmbedSlot stage="design" gen={gen} />
    </div>
  );
}
