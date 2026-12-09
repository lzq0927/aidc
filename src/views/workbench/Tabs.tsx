// 工作台的其余页签：训练通信（F3 / F4）、方案对比、以及把原有的非 React 页面嵌进来的包装。
import { useEffect, useMemo, useRef } from 'react';
import { commStep, speedCurve, type CommParams } from '../../sim/flow/comm.ts';
import { simulate, simulateLoad, avgRework, type Params } from '../../sim/flow/ckptflow.ts';
import { SPARE_DEFAULTS, sizeSpare, spareParams, type SpareUi } from '../../sim/flow/spare.ts';
import { topology, type FailedSet } from '../../model/profile.ts';
import { ATLAS950, variant } from '../../data/profiles.ts';
import { mountLegacyTab } from './sn950.js';
import { mountCkpt } from './ckptview.js';
import { applyRemapFit, failedCount, getState, libraryFit, loadScheme, profileOf, removeScheme, setState, useStore, type Scheme } from './store.ts';

const fmtT = (s: number) => (!Number.isFinite(s) ? '无法完成' : s < 1 ? `${(s * 1000).toFixed(0)} 毫秒` : s < 100 ? `${s.toFixed(1)} 秒` : `${(s / 60).toFixed(1)} 分钟`);
const pc = (v: number, n = 2) => `${(v * 100).toFixed(n)}%`;

// ---------- 原有页面的包装 ----------
export function LegacyTab({ tab }: { tab: 'cab' | 'path' | 'fault' | 'spec' }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => mountLegacyTab(ref.current!, tab), [tab]);
  return <div ref={ref} className="legacy" />;
}
/** 检查点保存 / 加载的流量仿真。失效集合和规模来自工作台；参数改动写回工作台，方案保存时一起存下。 */
export function FlowTab() {
  const ref = useRef<HTMLDivElement>(null), failed = useStore((s) => s.failed), cabinets = useStore((s) => s.cabinets);
  useEffect(() => {
    const h = mountCkpt(ref.current!, { params: { ...getState().flow, cabs: cabinets }, failed: failedCount(failed) ? failed : undefined, onChange: (p: Params) => { const { failed: _f, ...rest } = p; setState({ flow: rest as Params, ...(rest.cabs !== cabinets ? { cabinets: rest.cabs } : {}) }); } });
    return () => h.dispose();
  }, [failed, cabinets]);
  return <div ref={ref} className="legacy sim" />;
}

// ---------- 训练通信 ----------
const COMM_FIELDS: { id: 'volumeGB' | 'computeSec'; name: string; min: number; max: number; step: number; unit: string; tag: string; why: string }[] = [
  { id: 'volumeGB', name: '每个 step 的通信量', min: 50, max: 50000, step: 50, unit: 'GB', tag: '官方', why: '全部 NPU 一个 step 交换的数据总量。官方描述：LLM 训练一次迭代的总通信数据量达到数百 GB' },
  { id: 'computeSec', name: '每个 step 的计算时间', min: 0.01, max: 5, step: 0.01, unit: '秒', tag: '假设', why: '不含通信的计算时间，官方未给，按任务实测填' },
];
export function CommTab() {
  const cabinets = useStore((s) => s.cabinets), l2PerIcab = useStore((s) => s.l2PerIcab), flow = useStore((s) => s.flow), failed = useStore((s) => s.failed), comm = useStore((s) => s.comm);
  const p = useMemo(() => profileOf({ cabinets, l2PerIcab, flow }), [cabinets, l2PerIcab, flow.nic]);
  const healthy = useMemo(() => commStep(p, comm), [p, comm]), now = useMemo(() => commStep(p, comm, failed), [p, comm, failed]);
  const curve = useMemo(() => speedCurve(p, comm, 16), [p, comm]);
  const set = (patch: Partial<CommParams>) => setState((s) => ({ comm: { ...s.comm, ...patch } }));
  const nIc = topology(p).d.interconnectCabinets;
  const byIc = Array.from({ length: Math.max(0, nIc - 0) }, (_, n) => ({ n: n + 1, r: commStep(p, comm, { icab: Array.from({ length: n + 1 }, (_, i) => i + 1) }) }));
  const W = 560, H = 210, L = 46, B = 26, X = (f: number) => L + (1 - f) / (1 - 1 / 16) * (W - L - 10), Y = (v: number) => 12 + (1 - v) * (H - B - 12);
  return <div className="wb-two">
    <aside className="ck-par"><h4>任务</h4>
      {COMM_FIELDS.map((f) => <label key={f.id} title={f.why}><span>{f.name}<i className="src" data-tag={f.tag}>{f.tag}</i></span>
        <div className="rng"><input type="range" min={Math.log10(f.min)} max={Math.log10(f.max)} step={0.01} value={Math.log10(comm[f.id])} onChange={(e) => set({ [f.id]: +(10 ** +e.target.value).toPrecision(2) })} /><em>{comm[f.id]} {f.unit}</em></div></label>)}
      <label title="两两交换：每张卡和其余所有卡交换数据（All-to-All），绝大部分流量要出柜。只和同柜交换：按柜划分的模型并行，没有出柜流量"><span>通信模式<i className="src" data-tag="假设">假设</i></span>
        <select value={comm.pattern} onChange={(e) => set({ pattern: e.target.value as CommParams['pattern'] })}><option value="all">所有卡两两交换</option><option value="local">只和同柜的卡交换</option></select></label>
      <p className="hint">失效在"组网详图"页里标。这里的结果随失效集合变化。滑块是对数刻度。</p>
    </aside>
    <main className="wb-main">
      <div className="wb-cards">
        <div><b>一个 step</b><em>{fmtT(now.stepSec)}</em><span>计算 {fmtT(comm.computeSec)} + 通信 {fmtT(now.commSec)}</span></div>
        <div><b>通信占 step</b><em>{pc(now.commFraction)}</em><span>其中出柜的部分 {pc(now.crossFraction)}</span></div>
        <div><b>训练速度</b><em style={{ color: now.speed < 0.97 ? '#d98613' : undefined }}>{now.bottleneck === 'broken' ? '中断' : pc(now.speed)}</em><span>相对没有失效时{failedCount(failed) ? `；已标 ${failedCount(failed)} 项失效` : '；现在没有失效'}</span></div>
        <div><b>卡在</b><em className="sm">{{ compute: '计算时间', npu: 'NPU 自身带宽', uplink: '出柜带宽', broken: '跨柜通信中断' }[now.bottleneck]}</em><span>最紧的是计算柜 {now.worstCabinet}，出柜 {(now.uplinkGBs / 1000).toFixed(1)} TB/s</span></div>
      </div>
      <h4>一个 step 的时间构成</h4>
      <table className="wb-t"><tbody>
        <tr><td>要出柜的通信量比例</td><td>{pc(now.crossShare, 1)}</td><td className="sub">两两交换时，一张卡的对端有多少不在本柜</td></tr>
        <tr><td>每张 NPU 发出</td><td>{now.perNpuGB.toFixed(3)} GB</td><td className="sub">通信量 ÷ {now.ranks} 张</td></tr>
        <tr><td>受 NPU 自身带宽限制的时间</td><td>{fmtT(now.npuSec)}</td><td className="sub">每张 840 GB/s（官方 1.68 TB/s 双向的一半）</td></tr>
        <tr><td>受出柜带宽限制的时间</td><td>{fmtT(now.upSec)}</td><td className="sub">每柜 {p.nodesPerCabinet * p.npusPerNode} 张卡共用出柜链路；没有失效时是 {fmtT(healthy.upSec)}</td></tr>
      </tbody></table>
      <h4>少几个互联柜，训练还剩多快</h4>
      <table className="wb-t"><thead><tr><th>离线的互联柜</th><th>出柜带宽</th><th>训练速度</th><th>一个 step</th></tr></thead><tbody>
        <tr><td>0</td><td>100%</td><td>100%</td><td>{fmtT(healthy.stepSec)}</td></tr>
        {byIc.map(({ n, r }) => <tr key={n}><td>{n} / {nIc}</td><td>{pc(1 - n / nIc, 0)}</td><td>{r.bottleneck === 'broken' ? '中断' : pc(r.speed)}</td><td>{r.bottleneck === 'broken' ? '—' : fmtT(r.stepSec)}</td></tr>)}
      </tbody></table>
      <h4>训练速度随出柜带宽的变化</h4>
      <svg viewBox={`0 0 ${W} ${H}`} className="wb-chart">
        {[0, 0.5, 1].map((v) => <g key={v}><line x1={L} x2={W - 10} y1={Y(v)} y2={Y(v)} stroke="#dfe3e7" /><text x={L - 6} y={Y(v) + 4} textAnchor="end">{pc(v, 0)}</text></g>)}
        {[1, 0.75, 0.5, 0.25].map((f) => <text key={f} x={X(f)} y={H - 8} textAnchor="middle">{pc(f, 0)}</text>)}
        <path d={curve.map((c, i) => `${i ? 'L' : 'M'}${X(c.f).toFixed(1)} ${Y(c.speed).toFixed(1)}`).join(' ')} fill="none" stroke="#2b7fd9" strokeWidth={2} />
        <text x={W - 10} y={H - 8} textAnchor="end" className="xs">出柜带宽剩余</text>
      </svg>
      <p className="hint">这是解析模型：一个 step = 计算时间 + 通信时间，通信时间取"每张卡自身带宽"和"出柜带宽"两个限制里更慢的那个。同步训练被最紧的那个柜拖住。事件仿真里目前用的是"跨柜通信占 step 的 20%"这个假设；这一页算出来的占比是 {pc(healthy.crossFraction)}。</p>
    </main>
  </div>;
}

// ---------- 方案对比 ----------
type SchemeLike = Pick<Scheme, 'cabinets' | 'l2PerIcab' | 'failed' | 'flow' | 'comm'> & { spare?: SpareUi };
function evalScheme(sc: SchemeLike) {
  const flow = { ...sc.flow, cabs: sc.cabinets, failed: failedCount(sc.failed) ? sc.failed : undefined } as Params, save = simulate(flow), load = simulateLoad(flow), re = avgRework(save);
  const net = commStep(variant(ATLAS950, { cabinets: sc.cabinets, nics: sc.flow.nic === 16 ? 16 : 8, l2PerInterconnectCabinet: sc.l2PerIcab }), sc.comm, sc.failed as FailedSet);
  const sp = { ...SPARE_DEFAULTS, ...sc.spare }, spare = sizeSpare(spareParams(sp, libraryFit()));
  return { save, load, re, net, sp, spare };
}
const BUF = { none: '不缓冲', node: '本节点内存', cab: '本柜内存池', sn: '超节点内存池' } as Record<string, string>, TGT = { ssd: '本地 SSD', biz: '远端 · 业务面', param: '远端 · 参数面', mem: '内存池' } as Record<string, string>;
const WL = { host: 'Host 内存带宽', buf: '缓冲容量', link: '落盘链路', up: '出柜带宽' } as Record<string, string>, DL = { link: '节点落盘链路', backend: '存储后端' } as Record<string, string>;

export function CompareTab() {
  const s = useStore((x) => x), cur = useMemo(() => evalScheme(s), [s.cabinets, s.l2PerIcab, s.failed, s.flow, s.comm, s.spare, s.remap]);
  const cols = useMemo(() => s.schemes.map((sc) => ({ sc, r: evalScheme(sc) })), [s.schemes, s.remap]);
  const rm = s.remap?.checkpoint, base = { overhead: rm?.overhead ?? 4 / 604, restart: rm?.restartSec ?? 600, rework: rm?.reworkSec ?? 300 }, meas = { overhead: rm?.measure?.overhead ?? 0.1 / 120, restart: rm?.measure?.restartSec ?? 300, rework: rm?.measure?.reworkSec ?? 60 };
  const all = [{ name: '当前（未保存）', sc: s as SchemeLike, r: cur, id: '' }, ...cols.map(({ sc, r }) => ({ name: sc.name, sc, r, id: sc.id }))];
  const row = (label: string, a: string, b: string, f: (x: (typeof all)[number]) => React.ReactNode, note?: string) => <tr><td>{label}{note && <span className="sub">{note}</span>}</td><td className="ref">{a}</td><td className="ref">{b}</td>{all.map((x) => <td key={x.id || 'cur'}>{f(x)}</td>)}</tr>;
  // 缓冲容量扫描：当前方案下，每节点缓冲从 16 GB 到 1024 GB，训练停顿怎么变
  const sweep = useMemo(() => [16, 32, 64, 96, 128, 192, 256, 384, 512, 768, 1024].map((v) => ({ v, t: simulate({ ...s.flow, cabs: s.cabinets, bufCap: v, buffer: s.flow.buffer === 'none' ? 'node' : s.flow.buffer }).tBlock })), [s.flow, s.cabinets]);
  const W = 560, H = 190, L = 56, tmax = Math.max(...sweep.map((x) => x.t)), X = (i: number) => L + (i / (sweep.length - 1)) * (W - L - 12), Y = (t: number) => 12 + (1 - Math.log10(Math.max(t, 0.01) / 0.01) / Math.log10(Math.max(tmax, 0.02) / 0.01)) * (H - 40);
  return <div className="wb-page">
    <p className="lead">每一列是一套方案在同一个模型下的结果。前两列是 ReMAP 的取值（{s.remap ? `取自导入的模型"${s.remap.model}"` : '内置的默认值，导入 ReMAP 模型后会换成文件里的值'}），用来对照。在顶栏"保存为方案"可以把当前参数加进来。</p>
    <div className="wb-scroll"><table className="wb-t cmp"><thead><tr><th></th><th className="ref">ReMAP 基线</th><th className="ref">ReMAP 检查点措施</th>
      {all.map((x) => <th key={x.id || 'cur'}>{x.name}{x.id && <span className="ops"><button className="link" onClick={() => loadScheme(x.sc as Scheme)}>载入</button><button className="link" onClick={() => removeScheme(x.id)}>删除</button></span>}</th>)}</tr></thead><tbody>
      {row('规模', '—', '—', (x) => `${x.sc.cabinets * 64} 卡`)}
      {row('检查点', '—', '—', (x) => `${x.sc.flow.size} TB，每 ${fmtT(x.sc.flow.interval)}`)}
      {row('缓冲 / 落盘', '—', '—', (x) => `${BUF[x.sc.flow.buffer]}${x.sc.flow.buffer !== 'none' ? ` ${x.sc.flow.bufCap} GB` : ''} → ${TGT[x.sc.flow.target]}`)}
      {row('内存副本', '—', '—', (x) => ({ none: '不做', cab: '同柜', sn: '跨柜' }[x.sc.flow.replica]))}
      {row('标了失效', '—', '—', (x) => (failedCount(x.sc.failed) ? `${failedCount(x.sc.failed)} 项` : '没有'))}
      {row('每次保存阻塞', '4 秒', '0.1 秒', (x) => <b>{fmtT(x.r.save.tBlock)}</b>)}
      {row('保存开销', pc(base.overhead), pc(meas.overhead), (x) => <b>{pc(x.r.save.overhead, x.r.save.overhead < 0.001 ? 3 : 2)}</b>, 'ReMAP 参数 overhead')}
      {row('恢复时间', fmtT(base.restart), fmtT(meas.restart), (x) => <b>{fmtT(x.r.load.restore)}</b>, 'ReMAP 参数 restart.hours')}
      {row('平均重算', fmtT(base.rework), fmtT(meas.rework), (x) => <b>{fmtT(x.r.re.avg)}</b>, 'ReMAP 参数 reworkHours')}
      {row('一次回滚平均影响', fmtT(base.restart + base.rework), fmtT(meas.restart + meas.rework), (x) => <b>{fmtT(x.r.load.restore + x.r.re.avg)}</b>)}
      {row('全部落盘', '—', '—', (x) => fmtT(x.r.save.tDurable))}
      {row('缓冲写满', '—', '—', (x) => (x.sc.flow.buffer === 'none' ? '—' : x.r.save.backP ? '是，出现反压' : '否'))}
      {row('写入卡在', '—', '—', (x) => WL[x.r.save.writeLimit])}
      {row('排空卡在', '—', '—', (x) => DL[x.r.save.drainLimit])}
      {row('训练速度', '—', '—', (x) => (x.r.net.bottleneck === 'broken' ? '中断' : pc(x.r.net.speed)), '网络失效以后')}
      {row('卡级备份', '—', '—', (x) => <>{x.r.spare.groups} 组 × {x.r.sp.group} 张 / 域<span className="sub">全群 {Math.round(x.r.spare.totalSpares).toLocaleString('en-US')} 张（{pc(x.r.spare.ratio)}）· {x.r.sp.domain.toLocaleString('en-US')} 卡一个域</span></>, '备份容量页的参数')}
    </tbody></table></div>
    {s.remap && <><h4>导入的 ReMAP 模型：{s.remap.model}</h4>
      <table className="wb-t"><tbody>
        <tr><td>对上的故障模式</td><td>{s.remap.matched.length} 条{(s.remap as { applied?: boolean }).applied ? '，FIT 已写进故障模式库' : <> <button className="link" onClick={() => applyRemapFit()}>把 FIT 写进故障模式库</button></>}</td><td className="sub">一条 ReMAP 模式对应多条 AIDC 模式时，FIT 按 AIDC 原来的比例分；只改 FIT，不改故障的处理过程</td></tr>
        <tr><td>AIDC 有、ReMAP 没有</td><td>{s.remap.aidcOnly.length} 条</td><td className="sub">{s.remap.aidcOnly.join('、')}。设施级条目和官方清单新补的对象，保持原值</td></tr>
        <tr><td>ReMAP 有、AIDC 没有对应</td><td>{s.remap.remapOnly.length} 条</td><td className="sub">{s.remap.remapOnly.join('、') || '—'}</td></tr>
      </tbody></table></>}
    <h4>当前方案：每节点缓冲容量从 16 GB 到 1024 GB，训练停顿怎么变</h4>
    <svg viewBox={`0 0 ${W} ${H}`} className="wb-chart">
      {[0.01, 0.1, 1, 10, 100].filter((t) => t <= Math.max(tmax, 0.02) * 1.01).map((t) => <g key={t}><line x1={L} x2={W - 12} y1={Y(t)} y2={Y(t)} stroke="#dfe3e7" /><text x={L - 6} y={Y(t) + 4} textAnchor="end">{fmtT(t)}</text></g>)}
      {sweep.map((x, i) => <text key={x.v} x={X(i)} y={H - 8} textAnchor="middle">{x.v}</text>)}
      <path d={sweep.map((x, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(x.t).toFixed(1)}`).join(' ')} fill="none" stroke="#2b7fd9" strokeWidth={2} />
      {sweep.map((x, i) => <circle key={x.v} cx={X(i)} cy={Y(x.t)} r={x.v === s.flow.bufCap ? 4.5 : 2.5} fill={x.v === s.flow.bufCap ? '#171b20' : '#2b7fd9'} />)}
      <text x={W - 12} y={H - 22} textAnchor="end" className="xs">每节点缓冲（GB），纵轴是对数刻度</text>
    </svg>
    <p className="hint">曲线上陡降的那一段就是"缓冲刚好装得下整份检查点"的位置：容量再小就出现反压，再大也没有收益。</p>
  </div>;
}
