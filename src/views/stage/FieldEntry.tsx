import { useMemo, useState } from 'react';
import { add } from '../../platform/feedback.ts';
import { casesOf } from '../../platform/cases.ts';
import { risks } from '../../platform/risks.ts';
import type { GenId } from '../../data/library.ts';
import { STAGE } from '../../platform/stages.ts';
import { toast } from '../shared/toast.ts';
import { setSub } from './Stage.tsx';

export function FieldEntry({gen}: {gen: GenId}) {
  const list = useMemo(()=>risks(gen),[gen]);
  const cases = useMemo(()=>casesOf(gen),[gen]);
  const [id,select] = useState('');
  const [rate,asRate] = useState(false);
  const [error,warn] = useState('');
  const risk = list.find(x=>x.id === id);
  const options = cases.filter(c=>c.risk.id===id);
  return <div className="st-page narrow">
    <form className="st-panel field-entry" onSubmit={e=>{
      e.preventDefault();
      const data = new FormData(e.currentTarget);
      const get = (key:string) => String(data.get(key) ?? '').trim();
      const title = get('title'), detail = get('detail');
      const selected = options.find(c=>c.key===get('case'));
      const targets = STAGE.field.feedback.filter(s=>data.has(s));
      if (!targets.length || !title || !detail || (rate && (!get('field') || !get('now')))) {
        warn('请填写有效内容并至少选择一个接收环节。'); return;
      }
      for (const to of targets) add({
        gen, from:'field', source:'local', to, title, detail,
        kind: to==='verify' ? 'scenario' : to==='design' ? 'review' : rate ? 'rate' : selected ? 'review' : 'mode',
        target: risk && {kind:'risk',id:risk.id,name:risk.name},
        modeId: selected?.modeId,
        change: rate ? {field:get('field'),was:get('was') || '待核对',now:get('now')} : undefined,
      });
      toast('已生成 ' + targets.length + ' 条回馈，可在发件箱查看');
      setSub('inbox');
    }}>
      <h3>录入现网反馈 · {gen==='gen1'?'当前一代':'下一代'}</h3>
      <p>记录保存在本机浏览器。外网环境请仅使用脱敏或模拟数据。</p>
      <label>类型<select value={rate?'rate':'incident'} onChange={e=>asRate(e.target.value==='rate')}>
        <option value="incident">故障事件</option><option value="rate">参数校正</option></select></label>
      <label>标题<input name="title" required maxLength={150} placeholder="例如，侧柜超级电容容量衰减超出预期"/></label>
      <label>关联风险<select value={id} onChange={e=>select(e.target.value)}>
        <option value="">未建模 / 新故障</option>{list.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
      <label>评测映射<select key={id} name="case">
        <option value="">待补充场景</option>{options.map(c=><option key={c.key} value={c.key}>{c.label}</option>)}</select></label>
      {rate && <>
        <label>字段及单位<input name="field" maxLength={100} required placeholder="平均故障间隔（年）"/></label>
        <label>模型取值<input name="was" maxLength={100}/></label>
        <label>建议取值<input name="now" maxLength={100} required/></label>
      </>}
      <label>现场证据<textarea name="detail" required maxLength={4000} rows={4} placeholder="发生时间、位置、影响与处置，或取样范围、时间和数据来源"/></label>
      <div className="st-row">回馈给
        {STAGE.field.feedback.map(s=><label key={s}><input name={s} type="checkbox" defaultChecked={s==='analyze'}/>{STAGE[s].name}</label>)}
      </div>
      <p className="st-hint">评测按所选故障码或预设场景仿真。现场描述中的时序和环境参数需人工核对。</p>
      {error && <p role="alert">{error}</p>}
      <button className="primary" type="submit">提交回馈</button>
    </form>
  </div>;
}
