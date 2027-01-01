// 04 现网反馈：现网真发生了什么、实测的数和模型里差多少，每一条都能往前面三环送。
import type { GenId } from '../../remap/aidc-scenario.ts';
import { INCIDENTS, RATES, incidentsOf, ratesOf, type FieldRate, type Incident } from '../../platform/field.ts';
import { risks } from '../../platform/risks.ts';
import { add } from '../../platform/feedback.ts';
import { MODE } from '../../data/library.ts';
import { Inbox } from './Inbox.tsx';
import { EmbedSlot } from './Embed.tsx';

const say = (t: string) => alert(t);

function IncidentRow({ i, gen }: { i: Incident; gen: GenId }) {
  const r = risks(gen).find((x) => x.id === i.facility);
  const push = (to: 'analyze' | 'design' | 'verify') => {
    const common = { from: 'field' as const, source: 'demo' as const, target: i.facility ? { kind: 'risk' as const, id: i.facility, name: r?.name ?? i.facility } : undefined };
    if (to === 'analyze') add({ ...common, to, kind: i.mode ? 'rate' : 'mode', title: i.mode ? `现网发生过：${i.title}` : `现网这条故障库里没有：${i.title}`, detail: `${i.at} ${i.site}。${i.what} ${i.impact} ${i.handled} 从发现到恢复 ${i.hours} 小时。${i.mode ? `对应故障模式 ${i.mode}，请核对故障率和修复时长。` : '故障模式库里没有对得上的条目，建议补一条，并看看可用度模型里要不要加这一项。'}` });
    if (to === 'design') add({ ...common, to, kind: 'defect', title: `现网这起事件说明措施没覆盖到：${i.title}`, detail: `${i.at} ${i.site}。${i.what} ${i.impact} 现在选的措施里没有挡住它的，请看要不要加。` });
    if (to === 'verify') add({ ...common, to, kind: 'scenario', title: `要求还原现网场景：${i.title}`, detail: `${i.at} ${i.site}。${i.what} ${i.impact} 请在评测里按这个过程跑一遍，看机制的动作顺序和时间对不对得上。` });
    say(`已回馈给${to === 'analyze' ? '可靠性分析' : to === 'design' ? '可靠性设计' : '可靠性评测'}。`);
  };
  return (
    <tr>
      <td className="num">{i.at}</td>
      <td>{i.site}</td>
      <td><b>{i.title}</b><div className="hint">{i.what}</div></td>
      <td>{i.impact}<div className="hint">{i.handled}</div></td>
      <td className="num">{i.hours ? `${i.hours} 小时` : '没有中断'}</td>
      <td>{i.facility ? (r?.name ?? i.facility) : <span className="hint">模型里没有对应项</span>}<div className="hint">{i.mode ? `故障码 ${i.mode}（${MODE[i.mode]?.name ?? ''}）` : '故障库里没有这条'}</div></td>
      <td>
        <button onClick={() => push('analyze')}>→ 分析</button>{' '}
        <button onClick={() => push('design')}>→ 设计</button>{' '}
        <button onClick={() => push('verify')}>→ 评测</button>
      </td>
    </tr>
  );
}

function RateRow({ r, gen }: { r: FieldRate; gen: GenId }) {
  const risk = risks(gen).find((x) => x.id === r.facility);
  const push = () => {
    add({ from: 'field', to: 'analyze', kind: 'rate', source: 'demo',
      title: `现网实测和模型取值不一致：${r.label}`,
      detail: `${r.note} 样本：${r.samples}。`,
      target: { kind: 'risk', id: r.facility, name: risk?.name ?? r.facility },
      change: { field: r.label, was: r.model, now: r.field } });
    say('已回馈给可靠性分析。');
  };
  return (
    <tr>
      <td>{risk?.name ?? r.facility}</td>
      <td><b>{r.label}</b><div className="hint">{r.note}</div></td>
      <td className="num">{r.model}</td>
      <td className="num">{r.field}</td>
      <td className="hint">{r.samples}</td>
      <td><button onClick={push}>→ 分析</button></td>
    </tr>
  );
}

export function FieldStage({ gen }: { gen: GenId }) {
  const inc = incidentsOf(gen), rates = ratesOf(gen);
  const genName = gen === 'gen2' ? '下一代' : '当前一代';
  return (
    <div className="page">
      <p className="lead">
        前面三环算的、设计的、评测的，都要拿现网校一次：真发生过什么、实测的故障率和修复时长是多少、有没有库里没有的故障模式。
        每一条都能往前面三环送——给分析换取值或补故障模式，给设计说措施没覆盖到，给评测要求还原这个场景。
      </p>
      <div className="st-verdict wait">
        <b>示例数据</b>
        <span style={{ flex: 1 }}>
          下面两张表是<b>示例</b>，照着模型里真有的设施项编的，用来把闭环走通时看得明白，<b>不是现网数据</b>。
          真数据在内网，接进来有两条路：页面底下的 iframe 接入，或者把内网的故障率作为覆盖层注册进数据源（src/platform/source.ts），
          接进来之后分析环的取值和这里的对照都会跟着换。
        </span>
      </div>

      <h3>现网故障事件（{genName} · {inc.length} 起）</h3>
      {inc.length === 0 ? <p className="hint">这一代还没有现网事件。{gen === 'gen2' ? '下一代设施还没有投运，示例只放了试点侧柜的实测数。' : ''}</p> : (
        <table>
          <thead><tr><th style={{ width: 86 }}>时间</th><th style={{ width: 130 }}>位置</th><th>发生了什么</th><th>影响和处置</th><th style={{ width: 82 }}>恢复用时</th><th style={{ width: 160 }}>对应模型里的</th><th style={{ width: 172 }}>回馈给</th></tr></thead>
          <tbody>{inc.map((i) => <IncidentRow key={i.id} i={i} gen={gen} />)}</tbody>
        </table>
      )}

      <h3>实测取值和模型取值的对照（{genName} · {rates.length} 条）</h3>
      {rates.length === 0 ? <p className="hint">这一代还没有实测对照。</p> : (
        <table>
          <thead><tr><th style={{ width: 150 }}>设施项</th><th>看的是什么</th><th style={{ width: 190 }}>模型里现在用的</th><th style={{ width: 160 }}>现网实测</th><th style={{ width: 200 }}>样本</th><th style={{ width: 80 }}>回馈给</th></tr></thead>
          <tbody>{rates.map((r) => <RateRow key={r.id} r={r} gen={gen} />)}</tbody>
        </table>
      )}

      <p className="hint">
        另一代的示例在切换设施架构以后看（现在是{genName}；一共 {INCIDENTS.length} 起事件、{RATES.length} 条对照）。
        对照的时候最要紧的是先对齐口径：现网记的"渗漏次数"里包含滴漏阶段就处理掉的，模型里算的是"发展成停柜"的，两个数不能直接比。
      </p>

      <h3>收到的回馈</h3>
      <Inbox stage="field" />

      <h3>内网平台</h3>
      <EmbedSlot stage="field" gen={gen} />
    </div>
  );
}
