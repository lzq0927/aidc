// 供电 / 制冷的“故障与机制”：这一层有哪些故障模式、哪些保护机制，各自的取值和出处；
// 每条故障可以在一份独立的仿真里注入一次，把过程一步步列出来（不影响 3D 里正在跑的那份）。
// 过程和耗时都是仿真估算，没有真机实测。
import { useMemo, useState } from 'react';
import { FAULT_MODES, MECHANISMS, MCLASS, FTYPE, fmtReal, type Layer } from '../../data/library.ts';
import { Sim } from '../../sim/sim.js';
import { buildSteps, CLS_NAME, type Step } from '../../sim/story.ts';

const LNAME: Record<string, string> = { power: '供电', cooling: '制冷' };
const clock = (s: number) => (s < 60 ? `${s.toFixed(1)} 秒` : s < 3600 ? `${(s / 60).toFixed(1)} 分钟` : `${(s / 3600).toFixed(1)} 小时`);

/** 在一份新的仿真里注入一条故障（可以先关掉若干机制），跑 sec 秒，返回步骤。 */
export function trial(modeId: string, off: string[] = [], sec = 3600): { steps: Step[]; start: number; target: string; state: string } {
  const sim: any = new (Sim as any)(42);
  for (const id of off) sim.mech[id] = false;
  sim.advance(60);
  const target = sim.pickTarget(modeId, { pod: '1' });
  sim.inject(target, modeId); sim.advance(sec);
  return { steps: buildSteps(sim), start: sim.ep.start, target: sim.comps[String(target).split('/')[0]]?.name ?? String(target), state: sim.ep.state };
}

export function FaultMechTab({ layer }: { layer: Layer }) {
  const modes = FAULT_MODES.filter((m) => m.layer === layer), mechs = MECHANISMS.filter((m) => m.layer === layer);
  const [sel, setSel] = useState<string>(modes[0]?.id ?? ''), [off, setOff] = useState<Record<string, boolean>>({});
  const offIds = Object.keys(off).filter((k) => off[k]);
  const run = useMemo(() => (sel ? trial(sel, offIds) : null), [sel, offIds.join(',')]);
  return <div className="wb-page ar rl">
    <h2>{LNAME[layer]}：故障模式和保护机制</h2>
    <p className="wb-note">左边选一条故障，右边是它在仿真里走出来的过程；下面的机制可以关掉再看结果差在哪。过程和耗时是仿真估算，没有真机实测；设施的结构按华为公开图纸，图纸上没有的取值是假设。</p>
    <div className="rl-two">
      <div><h3>故障模式（{modes.length} 条）</h3>
        <table className="wb-t"><thead><tr><th>对象</th><th>故障</th><th>类型</th><th>现象</th><th>影响</th><th>出处</th><th /></tr></thead>
          <tbody>{modes.map((m) => <tr key={m.id} className={sel === m.id ? 'on' : ''}><td>{m.obj}</td><td>{m.name}</td><td>{FTYPE[m.type]}</td><td className="rl-n">{m.symptom}</td><td className="rl-n">{m.effect}</td><td className="rl-n">{m.src ?? (m.fit == null ? '本项目的因果模型' : 'ReMAP 故障事件库')}</td>
            <td><button className={sel === m.id ? 'on' : ''} onClick={() => setSel(m.id)}>注入看过程</button></td></tr>)}</tbody></table></div>
      <div><h3>过程{run ? `：注入到 ${run.target}` : ''}</h3>
        {run && <table className="wb-t"><thead><tr><th>时刻</th><th>阶段</th><th>发生了什么</th><th>结果</th></tr></thead>
          <tbody>{run.steps.map((s) => <tr key={s.id}><td>{clock(Math.max(0, s.t - run.start))}</td><td>{CLS_NAME[s.cls]}</td><td><b>{s.title}</b><div className="rl-n">{s.desc}</div></td><td className="rl-n">{s.res}</td></tr>)}</tbody></table>}
        {run && !run.steps.length && <p className="wb-note">这条故障在仿真里没有产生可见的过程。</p>}
        {offIds.length > 0 && <p className="wb-note">已关掉：{offIds.map((id) => MECHANISMS.find((m) => m.id === id)!.name).join('、')}。<button className="link" onClick={() => setOff({})}>全部恢复</button></p>}</div>
    </div>
    <h3>保护机制（{mechs.length} 条）</h3>
    <table className="wb-t"><thead><tr><th>机制</th><th>类别</th><th>说明</th><th>耗时</th><th>成功率</th><th>出处</th><th>在右边的过程里</th></tr></thead>
      <tbody>{mechs.map((m) => <tr key={m.id}><td>{m.name}</td><td>{MCLASS.find((c) => c.id === m.cls)!.name}</td><td className="rl-n">{m.desc}</td><td>{m.real != null ? fmtReal(m.real) : '—'}</td><td>{m.p != null ? `${Math.round(m.p * 100)}%` : '—'}</td><td className="rl-n">{m.src}</td>
        <td><label><input type="checkbox" checked={!off[m.id]} onChange={(e) => setOff({ ...off, [m.id]: !e.target.checked })} /> 启用</label></td></tr>)}</tbody></table>
  </div>;
}
