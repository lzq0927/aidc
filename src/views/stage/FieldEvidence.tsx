import { safetyNote } from '../../platform/verify.ts';
import { useEvidence } from '../../platform/results.ts';
import { useDesign } from '../../platform/design.ts';
import { go } from '../../platform/route.ts';

export function FieldEvidence() {
  const rows = useEvidence(), current = useDesign();
  return <div className="st-page">
    <div className="st-head"><h3>评测交接 · {rows.length} 条</h3>
      <div className="acts"><button className="primary" onClick={()=>go({view:'stage',stage:'verify',rest:['cases']})}>打开评测</button></div>
    </div>
    <p>保留本次会话最近 200 组不同输入的仿真结果。措施收益在设计页单独核算，仿真通过不能替代现场测试或 Safety 审核。</p>
    {rows.length ? <div className="st-panel pad0"><table>
      <thead><tr><th>风险与场景</th><th>方案停用</th><th>对照额外关闭</th><th>窗口</th><th>最低 SLA</th><th>业务判定</th><th>Safety 观察</th></tr></thead>
      <tbody>{rows.map(({key,verdict:v,scenario:c,sec,design:d})=>
        <tr key={key}><td><b>{c.label}</b><p className="st-hint">{c.modeId}</p></td>
          <td>{d.mechOff.join('、') || '无'}{d.mechOff.join()!==current.mechOff.join() && <p className="st-tag">开关已变更</p>}</td>
          <td>{v.mechIds.join('、') || '无对照'}</td><td>{sec/60} 分钟</td>
          <td>{(v.on.minSla*100).toFixed(2)}%</td><td><b>{v.pass?'通过':'未通过'}</b> · {v.why}</td><td>{safetyNote(v.on.exposure)}</td></tr>)}</tbody>
    </table></div> : <div className="st-empty">本次会话尚未运行用例。</div>}
  </div>;
}
