// 04 现网运行：现网真发生了什么、实测的数和模型里差多少，每一条都能往前面三环送。
import type { GenId } from '../../remap/aidc-scenario.ts';
import { INCIDENTS, RATES, incidentsOf, ratesOf, type FieldRate, type Incident } from '../../platform/field.ts';
import { risks } from '../../platform/risks.ts';
import { add } from '../../platform/feedback.ts';
import { MODE } from '../../data/catalog.ts';
import { go } from '../../platform/route.ts';
import { toast } from '../shared/toast.ts';

const NAME = { analyze: '可靠性分析', design: '可靠性设计', verify: '可靠性评测' } as const;
const say = (to: keyof typeof NAME) => toast(`已回馈给${NAME[to]}`, { label: '去看', run: () => go({ view: 'stage', stage: to, rest: to === 'analyze' ? ['all', 'inbox'] : ['inbox'] }) });

function IncidentRow({ i, gen }: { i: Incident; gen: GenId }) {
  const r = risks(gen).find((x) => x.id === i.facility);
  const push = (to: 'analyze' | 'design' | 'verify') => {
    const common = { gen, modeId: i.mode ?? undefined, from: 'field' as const, source: 'demo' as const, target: i.facility ? { kind: 'risk' as const, id: i.facility, name: r?.name ?? i.facility } : undefined };
    if (to === 'analyze') add({ ...common, to, kind: i.mode ? 'rate' : 'mode', title: i.mode ? `现网发生过：${i.title}` : `现网这条故障库里没有：${i.title}`, detail: `${i.at} ${i.site}。${i.what} ${i.impact} ${i.handled} 从发现到恢复 ${i.hours} 小时。${i.mode ? `对应故障模式 ${i.mode}，请核对故障率和修复时长。` : '故障模式库里没有对得上的条目，建议补一条，并看看可用度模型里要不要加这一项。'}` });
    if (to === 'design') add({ ...common, to, kind: 'review', title: `请复核保护措施覆盖情况 · ${i.title}`, detail: `${i.at} ${i.site}。${i.what} ${i.impact} 请核对当前措施能否覆盖此事件及其影响。` });
    if (to === 'verify') add({ ...common, to, kind: 'scenario', title: `要求还原现网场景：${i.title}`, detail: `${i.at} ${i.site}。${i.what} ${i.impact} 请在评测里按这个过程跑一遍，看机制的动作顺序和时间对不对得上。` });
    say(to);
  };
  return (
    <tr>
      <td className="num">{i.at}</td>
      <td>{i.site}</td>
      <td><b>{i.title}</b><div className="st-hint">{i.what}</div></td>
      <td>{i.impact}<div className="st-hint">{i.handled}</div></td>
      <td className="num">{i.hours ? `${i.hours} 小时` : '没有中断'}</td>
      <td>{i.facility ? (r?.name ?? i.facility) : <span className="st-tag w">模型里没有对应项</span>}<div className="st-hint">{i.mode ? `${MODE[i.mode]?.name ?? i.mode}` : '故障库里没有这条'}</div></td>
      <td>
        <div className="st-tags">
          <button className="go" onClick={() => push('analyze')} title={i.mode ? '请分析核对这条故障的故障率和修复时长' : '请分析把这条故障模式补进库里'}>分析</button>
          <button className="go" onClick={() => push('design')} title="告诉设计：现在的措施没覆盖到这起事件">设计</button>
          <button className="go" onClick={() => push('verify')} title="请评测按这个过程还原一遍">评测</button>
        </div>
      </td>
    </tr>
  );
}

function RateRow({ r, gen }: { r: FieldRate; gen: GenId }) {
  const risk = risks(gen).find((x) => x.id === r.facility);
  const push = () => {
    add({ gen, from: 'field', to: 'analyze', kind: 'rate', source: 'demo',
      title: `现网实测和模型取值不一致：${r.label}`,
      detail: `${r.note} 样本：${r.samples}。`,
      target: { kind: 'risk', id: r.facility, name: risk?.name ?? r.facility },
      change: { field: r.label, was: r.model, now: r.field } });
    say('analyze');
  };
  return (
    <tr>
      <td>{risk?.name ?? r.facility}</td>
      <td><b>{r.label}</b><div className="st-hint">{r.note}</div></td>
      <td>{r.model}</td>
      <td><b>{r.field}</b></td>
      <td className="st-hint">{r.samples}</td>
      <td><button className="go" onClick={push} title="请分析按实测值换取值重算">分析</button></td>
    </tr>
  );
}

export function FieldStage({ gen, sub }: { gen: GenId; sub: string }) {
  const inc = incidentsOf(gen), rates = ratesOf(gen);
  const genName = gen === 'gen2' ? '下一代' : '当前一代';
  const unmapped = inc.filter((i) => !i.mode).length, down = inc.reduce((a, i) => a + i.hours, 0);
  return (
    <div className="st-page">
      <div className="st-kpis">
        <div className="st-kpi"><span>故障事件</span><b>{inc.length}<small>起</small></b><em>{genName} · 共 {INCIDENTS.length} 起</em></div>
        <div className={'st-kpi ' + (unmapped ? 'bad' : '')}><span>库里没有的故障</span><b>{unmapped}<small>起</small></b><em>要回馈给分析补故障模式</em></div>
        <div className="st-kpi"><span>累计恢复用时</span><b>{down.toFixed(1)}<small>小时</small></b><em>从发现到恢复</em></div>
        <div className="st-kpi"><span>实测对照</span><b>{rates.length}<small>条</small></b><em>{genName} · 共 {RATES.length} 条</em></div>
      </div>

      {sub === 'rates' ? (
        <div className="st-panel pad0" style={{ marginTop: 14 }}>
          {rates.length === 0 ? <div className="st-empty" style={{ margin: '14px 0', border: 0 }}>这一代还没有实测对照。</div> : (
            <table>
              <thead><tr><th style={{ width: 150 }}>设施项</th><th>看的是什么</th><th style={{ width: 210 }}>模型里现在用的</th><th style={{ width: 170 }}>现网实测</th><th style={{ width: 190 }}>样本</th><th style={{ width: 70 }}>回馈给</th></tr></thead>
              <tbody>{rates.map((r) => <RateRow key={r.id} r={r} gen={gen} />)}</tbody>
            </table>
          )}
        </div>
      ) : (
        <div className="st-panel pad0" style={{ marginTop: 14 }}>
          {inc.length === 0 ? <div className="st-empty" style={{ margin: '14px 0', border: 0 }}>这一代还没有现网事件。{gen === 'gen2' ? '下一代设施还没有投运，示例只放了试点侧柜的实测数（见"实测对照"）。' : ''}</div> : (
            <table>
              <thead><tr><th style={{ width: 86 }}>时间</th><th style={{ width: 140 }}>位置</th><th>发生了什么</th><th>影响和处置</th><th style={{ width: 82 }}>恢复用时</th><th style={{ width: 170 }}>对应模型里的</th><th style={{ width: 170 }}>回馈给</th></tr></thead>
              <tbody>{inc.map((i) => <IncidentRow key={i.id} i={i} gen={gen} />)}</tbody>
            </table>
          )}
        </div>
      )}
      <p className="st-hint" style={{ marginTop: 14 }}>
        {sub === 'rates' ? '对照时先对齐口径：现网记的"渗漏次数"里包含滴漏阶段就处理掉的，模型里算的是"发展成停柜"的，两个数不能直接比。'
          : '每起事件都能往前三环送：给分析核对取值或补故障模式，给设计说措施没覆盖到，给评测要求还原这个场景。'}
        这两张表是<b>示例</b>，照着模型里真有的设施项编的；真数据在内网，通过"内网平台"页签或数据源覆盖层接入后替换。另一代的示例在右上角切换设施架构后看。
      </p>
    </div>
  );
}
