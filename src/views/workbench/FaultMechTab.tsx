// 供电 / 制冷的“故障与机制”：这一层有哪些故障模式、哪些保护机制，各自的取值和出处；
// 每条故障可以在一份独立的仿真里注入一次，把过程一步步列出来（不影响 3D 里正在跑的那份）。
// 过程和耗时都是仿真估算，没有真机实测。设施的故障率、按需失败概率、修复时间取设施可靠性数据表（src/data/field-data.ts），每个数旁边挂出处角标。
import { useEffect, useState } from 'react';
import { FAULT_MODES, MECHANISMS, MCLASS, FTYPE, fmtReal, forGen, modeFor, mechFor, type FaultMode, type GenId, type Layer, type Mechanism } from '../../data/catalog.ts';
import { originOf, BUILTIN } from '../../platform/source.ts';
import { FIELD, LOGISTICS_HOURS, repairNoteOf } from '../../data/field-data.ts';
import { CAMPUS } from '../../model/campus.ts';
import { runCase, safetyNote, STATE_NAME, type Run } from '../../platform/verify.ts';
import type { TrialRequest, TrialResponse } from '../../platform/trial.worker.ts';
import { CLS_NAME } from '../../sim/story.ts';
import { Cite, FieldCite } from './Cite.tsx';

const LNAME: Record<string, string> = { power: '供电', cooling: '制冷' };
const clock = (s: number) => (s < 60 ? `${s.toFixed(1)} 秒` : s < 3600 ? `${(s / 60).toFixed(1)} 分钟` : `${(s / 3600).toFixed(1)} 小时`);
const perYear = (v: number) => (v === 0 ? '0 次/年' : v >= 0.1 ? `${v.toFixed(2)} 次/年` : `${v >= 0.01 ? (1 / v).toFixed(1) : Math.round(1 / v).toLocaleString('en-US')} 年一遇`);
const pctOf = (v: number) => `${(v * 100).toFixed(v < 0.01 ? 2 : 1)}%`;
/** 成功率接近 1 时多给两位，否则都显示成 100%。 */
const okRate = (p: number) => (p > 0.99 && p < 1 ? `${(p * 100).toFixed(2)}%` : `${Math.round(p * 100)}%`);
/** 这一页只讲当前一代：故障库里两代共用的条目，把写给下一代的那半句去掉。 */
const g1raw = (t?: string) => (t ?? '').replace(/（下一代[^（）]*）/g, '').replace('（或这台补冷冷机）', '').replace(/下一代[^。；]*[。；]/g, '').trim();
const MODEL_SRC = '本项目的因果模型：现象和影响是按设施结构推出来的，过程由仿真算';

/** 在一份新的仿真里注入一条故障（可以先关掉若干机制、指定某些按需动作这一次失败），跑 sec 秒，返回步骤。 */
export function trial(modeId: string, off: string[] = [], sec = 3600, fail: string[] = [], gen: GenId = 'gen1'): Run {
  return runCase(modeId,{off,fail,sec,gen});
}

/** 故障模式的出处角标：官方清单 / ReMAP / 本项目的因果模型。 */
const rateCite = (m: FaultMode, repair = false) => {
  const source = originOf(m.id);
  if (source !== BUILTIN) return <Cite level="user" text={source.label + ' · ' + source.note} />;
  if (!m.field || !FIELD[m.field]) return null;
  const level = FIELD[m.field].level;
  return repair ? <Cite level={level === 'original' || level === 'secondary' ? 'derived' : level} text={repairNoteOf(m.field)} /> : <FieldCite id={m.field} />;
};
const modeCite = (m: FaultMode) => (m.src?.startsWith('官方') ? <Cite level="official" text={`华为云文档的故障快恢清单：${m.src}`} /> : m.fit != null ? <Cite level="remap" text="对象、现象和每卡等效 FIT 取自 ReMAP 故障事件库" /> : <Cite level="assumed" text={m.src ?? MODEL_SRC} />);
/** 机制耗时的出处：ReMAP 给的标 R，其余是本仿真的假设。 */
const timeCite = (m: Mechanism) => (m.src.startsWith('ReMAP') ? <Cite level="remap" text={m.src} /> : <Cite level="assumed" text="动作时间是本仿真模型的假设；图纸和公开数据里都没有" />);

export function FaultMechTab({ layer, gen = 'gen1' }: { layer: Layer; gen?: GenId }) {
  const G2 = gen === 'gen2', g1 = (t?: string) => (G2 ? t ?? '' : g1raw(t));
  const modes = forGen(FAULT_MODES, gen).filter((m) => m.layer === layer).map((m) => modeFor(m, gen)), mechs = forGen(MECHANISMS, gen).filter((m) => m.layer === layer).map((m) => mechFor(m, gen));
  const [sel, setSel] = useState(''), [off, setOff] = useState<Record<string, boolean>>({}), [fail, setFail] = useState<Record<string, boolean>>({});
  const offIds = Object.keys(off).filter((k) => off[k]), failIds = Object.keys(fail).filter((k) => fail[k]);
  const [sec,windowSec]=useState(300);
  const [run,result]=useState<Run|null>(null), [error,report]=useState('');
  const [pending,busy]=useState(false), [attempt,retry]=useState(0);
  useEffect(()=>{
    result(null);report('');busy(false);
    if(!sel)return;
    let worker:Worker|undefined;
    try{
      worker=new Worker(new URL('../../platform/trial.worker.ts',import.meta.url),{type:'module'});
      busy(true);
      worker.onmessage=({data}:MessageEvent<TrialResponse>)=>{
        busy(false);worker?.terminate();
        if('error' in data)report(data.error);else result(data.result);
      };
      worker.onerror=()=>{busy(false);worker?.terminate();report('独立仿真进程无法运行，请检查浏览器 Worker 支持后重试。');};
      const request:TrialRequest={mode:sel,layout:CAMPUS.layout,off:offIds,fail:failIds,sec,gen};
      worker.postMessage(request);
    }catch(e){busy(false);report(String(e));}
    return ()=>worker?.terminate();
  },[sel,off,fail,sec,gen,attempt]);
  const hasFit = modes.some((m) => m.fit != null), nField = modes.filter((m) => m.field).length;
  return <div className="wb-page ar rl">
    <h2>{G2 ? '下一代' : ''}{LNAME[layer]}：故障模式和保护机制</h2>
    <p className="wb-note">左边选一条故障，右边是它在仿真里走出来的过程；下面的机制可以关掉、或者指定“这一次动作失败”，再看结果差在哪。过程和耗时是仿真估算，没有真机实测。{G2 ? '下一代没有图纸：结构、容量、动作时间都是本项目的假设（依据见“两代对比”页和 docs/design/12），新形态设备（固态变压器、侧柜 CBU / BBU、固态断路器、园区储能、空冷岛喷淋）没有长期运行数据，故障率也是假设；' : '设施的结构按华为公开图纸；'}
      故障率、按需动作的失败概率、修复时间取设施可靠性数据表（{modes.length} 条故障里 {nField} 条对得上表里的一行），数旁边的小角标写了来历，点开或悬停能看到出处；动作时间、备电时间这些图纸和公开数据里都没有的取值是假设。公开数据不是数据中心专有的，也不是芜湖现场的数。{G2 && '高温天的几条（喷淋、补冷冷机、蓄冷罐）要在室外气温超过设计点时才看得出来：3D 里切到下一代后，用“组合注入”里的高温天场景。'}</p>
    <div className="rl-two">
      <div><h3>故障模式（{modes.length} 条）</h3>
        <table className="wb-t"><thead><tr><th>对象</th><th>故障</th><th>类型</th><th>现象</th><th>影响</th><th>多久一次</th><th>现场修复</th>{hasFit && <th>每卡等效 FIT</th>}<th /></tr></thead>
          <tbody>{modes.map((m) => <tr key={m.id} className={sel === m.id ? 'on' : ''}><td>{g1(m.obj)}</td><td>{g1(m.name)}{modeCite(m)}</td><td>{FTYPE[m.type]}</td><td className="rl-n">{g1(m.symptom)}</td><td className="rl-n">{g1(m.effect)}</td>
            <td>{m.perYear != null ? <>每台 {perYear(m.perYear)}{rateCite(m)}</> : m.onDemand != null ? <>每次动作 {pctOf(m.onDemand)}{rateCite(m)}</> : '—'}</td>
            <td>{m.repairHours != null ? <>{+m.repairHours.toFixed(1)} 小时{rateCite(m,true)}</> : '—'}</td>
            {hasFit && <td>{m.fit != null ? <>{m.fit}<Cite level="remap" text="ReMAP 故障事件库的每卡等效 FIT（每 10 亿卡小时几次）。和左边“多久一次”不是一个口径，不能直接比" /></> : '—'}</td>}
            <td><button className={sel === m.id ? 'on' : ''} onClick={() => {setSel(m.id);retry(n=>n+1)}}>注入看过程</button></td></tr>)}</tbody></table>
        <p className="wb-note">“多久一次”：写“每台”的是这种设备运行期的故障率；拒动、起动失败这类故障只在被用到的那一次才暴露，写的是“每次动作”失败的概率。“现场修复”= 公开数据的修理时间 + 到场和备件等待 {LOGISTICS_HOURS} 小时（假设），启用“现场维修更换”后仿真按它自动更换。“—”= 数据表里没有对应的数。</p></div>
      <div><h3>过程{run ? `：注入到 ${run.target}` : ''}</h3>
        <div className="wb-acts"><label>观察窗口 <select value={sec} onChange={e=>windowSec(Number(e.target.value))}>
          <option value={60}>1 分钟</option><option value={300}>5 分钟</option><option value={3600}>1 小时</option></select></label>
          {pending&&<button onClick={()=>setSel('')}>取消仿真</button>}</div>
        {!sel&&<p className="wb-note">选择故障后在独立仿真中观察动作链。长窗口用于跟踪慢恢复过程，改变机制或时间会重新计算。</p>}
        {pending&&<p role="status">正在仿真 · {sel} · {clock(sec)}…</p>}
        {error&&<p role="alert">{error}</p>}
        {run&&<p className="wb-note">{STATE_NAME[run.state]} · {safetyNote(run.exposure)}</p>}
        {run && <table className="wb-t"><thead><tr><th>时刻</th><th>阶段</th><th>发生了什么</th><th>结果</th></tr></thead>
          <tbody>{run.steps.map((s) => <tr key={s.id}><td>{clock(Math.max(0, s.t - run.start))}</td><td>{CLS_NAME[s.cls]}</td><td><b>{s.title}</b><div className="rl-n">{s.desc}</div></td><td className="rl-n">{s.res}</td></tr>)}</tbody></table>}
        {run && !run.steps.length && <p className="wb-note">这条故障在仿真里没有产生可见的过程。</p>}
        {offIds.length > 0 && <p className="wb-note">已关掉：{offIds.map((id) => MECHANISMS.find((m) => m.id === id)!.name).join('、')}。<button className="link" onClick={() => setOff({})}>全部恢复</button></p>}
        {failIds.length > 0 && <p className="wb-note">指定这一次失败：{failIds.map((id) => MECHANISMS.find((m) => m.id === id)!.name).join('、')}（只有这条故障用到这个动作时才看得出差别）。<button className="link" onClick={() => setFail({})}>取消</button></p>}</div>
    </div>
    <h3>保护机制（{mechs.length} 条）</h3>
    <table className="wb-t"><thead><tr><th>机制</th><th>类别</th><th>说明</th><th>耗时</th><th>成功率</th><th>在右边的过程里</th></tr></thead>
      <tbody>{mechs.map((m) => <tr key={m.id}><td>{m.name}</td><td>{MCLASS.find((c) => c.id === m.cls)!.name}</td><td className="rl-n">{g1(m.desc)}</td>
        <td>{m.real != null ? <>{fmtReal(m.real)}{timeCite(m)}</> : '—'}</td>
        <td>{m.p != null ? <>{okRate(m.p)}{m.field ? <Cite level={FIELD[m.field].level === 'user' || FIELD[m.field].level === 'assumed' ? FIELD[m.field].level : 'derived'} text={m.src} /> : m.src.startsWith('ReMAP') ? <Cite level="remap" text={m.src} /> : <Cite level="assumed" text="本仿真模型的假设" />}</> : '—'}</td>
        <td><label><input type="checkbox" checked={!off[m.id]} onChange={(e) => setOff({ ...off, [m.id]: !e.target.checked })} /> 启用</label>
          {m.field && <div><label title="仿真里这个动作平时按数据表的失败概率抽样，绝大多数时候成功；勾上后这一次一定失败，用来看没接住时的过程"><input type="checkbox" checked={!!fail[m.id]} onChange={(e) => setFail({ ...fail, [m.id]: e.target.checked })} /> 这一次失败</label></div>}</td></tr>)}</tbody></table>
    <p className="wb-note">成功率带角标的几项是按需动作（{G2 ? '储能黑启动、固态断路器切除、备机和补冷冷机起动、喷淋泵起动、TMU 冗余接管、柴发起动' : '母联合闸、备机起动、柴发起动、转旁路'}）：成功率 = 1 − 数据表里这个动作一次失败的概率，仿真里每次动作按它抽样（同一个种子结果相同），失败时走“拒动 / 没接住”的过程，日志里写明这次失败和它的概率。这些概率多数来自美国核电站安全级设备的统计，是维护水平很高时的数；商用设备没有查到公开数据。{G2 && '储能黑启动、固态断路器切除、TMU 冗余接管这三项没有任何公开数据，成功率是假设。'}</p>
  </div>;
}
