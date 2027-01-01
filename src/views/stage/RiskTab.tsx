// 可靠性分析交给可靠性设计的那份清单：top 风险、各自有什么机制兜着、有哪些措施可选、评测跑不跑得了。
// 这一页不产生新的数，只是把分析的结论按"下一环要用的样子"摆出来。
import { useMemo, useState } from 'react';
import { gaps, risks } from '../../platform/risks.ts';
import { go } from '../../platform/route.ts';
import { set as setDesign } from '../../platform/design.ts';
import { facilityLoss, type GenId } from '../../remap/aidc-scenario.ts';

const h3 = (v: number) => v.toFixed(3);
const genOf = (): GenId => { try { return localStorage.getItem('aidc.gen') === 'gen2' ? 'gen2' : 'gen1'; } catch { return 'gen1'; } };

export function RiskTab() {
  const gen = useMemo(genOf, []);
  const [n, setN] = useState(12);
  const rs = useMemo(() => risks(gen), [gen]);
  const loss = useMemo(() => facilityLoss(gen), [gen]);
  const gp = useMemo(() => gaps(gen), [gen]);
  const shown = rs.slice(0, n);
  const cum = shown.reduce((a, r) => a + r.share, 0);

  return (
    <div className="wb-page wide">
      <p className="wb-note">
        设施侧（供电和制冷）一年折合整个任务停 <b>{h3(loss.hoursPerYear)}</b> 小时，可用度 {(loss.availability * 100).toFixed(3)}%。
        下面按年损失从大到小排，前 {n} 项占 {Math.round(cum * 100)}%。每一项后面跟着：出故障时靠什么兜、可用度模型里有哪些措施能削它、事件仿真里能不能注入验证。
        计算侧的风险不在这张表里（那一层由 ReMAP 的组网模型算，看"计算侧可靠性"页）。
      </p>

      {gp.length > 0 && (
        <p className="wb-note" style={{ background: 'rgba(217,134,19,0.1)', padding: '8px 12px', borderRadius: 8 }}>
          <b>这张表自己暴露的缺口：</b>{gp.map((r) => `${r.name}（一年 ${h3(r.hours)} 小时）`).join('、')}在可用度模型里算了损失，
          但故障模式库和事件仿真里没有对应的故障，注入不了，<b>可靠性评测也就验不了</b>。机制兜不兜得住，现在只有模型里的假设。
        </p>
      )}

      <table className="wb-t">
        <thead><tr>
          <th>风险项</th><th>层</th><th>一年损失</th><th>占比</th><th>一年接不住</th><th>接不住时影响</th>
          <th>兜它的机制</th><th>可选的措施</th><th>评测</th><th>取值</th><th />
        </tr></thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.id}>
              <td><b>{r.name}</b></td>
              <td>{r.groupName}</td>
              <td className="rl-n">{h3(r.hours)} 小时</td>
              <td className="rl-n">{(r.share * 100).toFixed(1)}%</td>
              <td className="rl-n">{r.perYear.toFixed(2)} 次</td>
              <td>{r.blast}</td>
              <td>{r.mechs.length ? r.mechs.map((m) => m.id).join('、') : <span className="wb-note">没有</span>}</td>
              <td>{r.measures.length ? r.measures.map((m) => `${m.name}（${m.enabled ? '默认算进去了' : '未启用'}）`).join('；') : <span className="wb-note">没有</span>}</td>
              <td>
                {r.modes.length ? `${r.modes.map((m) => m.id).join('、')}${r.presets.length ? ` + ${r.presets.length} 个组合场景` : ''}` : <span className="wb-note">跑不了</span>}
                {r.driveNote && <span className="wb-note"><br />压机制用的是 {r.drive!.startsWith('preset:') ? `组合场景 ${r.drive!.slice(7)}` : r.drive}</span>}
              </td>
              <td>{r.basis === 'drawing' ? '台数按图纸' : '台数是假设'}{r.novel ? ' · 新形态' : ''}</td>
              <td><button onClick={() => { setDesign({ risk: r.id }); go({ view: 'stage', stage: 'design', rest: [] }); }}>拿去设计</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      {n < rs.length && <p><button onClick={() => setN(rs.length)}>把剩下的 {rs.length - n} 项也列出来</button></p>}
      <p className="wb-note">
        "拿去设计"会把这一条带到可靠性设计环，在那里勾措施、实时看收益够不够目标。
        这张表的数和"薄弱点排序"页同源，都是 facilityLoss 现算的；区别是那一页讲怎么拆出来的，这一页讲交给下一环要用的东西。
      </p>
    </div>
  );
}
