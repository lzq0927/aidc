// 2D 设计仿真工作台的外壳：顶栏（形态、失效、方案、导入导出）+ 页签。
// 地址是 #/workbench/<页签>，可以直接打开和收藏。
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { derive } from '../../model/profile.ts';
import { FAULT_MODES } from '../../data/library.ts';
import { buildEvidence, validateEvidence } from '../../io/evidence.ts';
import { importReport, parseRemapModel, topologyForRemap } from '../../io/remap.ts';
import { TopologyTab } from './TopologyTab.tsx';
import { CommTab, CompareTab, FlowTab, LegacyTab } from './Tabs.tsx';
import { SpareTab } from './SpareTab.tsx';
import { ServeTab } from './ServeTab.tsx';
import { TrainTab } from './TrainTab.tsx';
import { PlantTab } from './PlantTab.tsx';
import { ArchTab } from './ArchTab.tsx';
import { GenTab } from './GenTab.tsx';
import { RelTab } from './RelTab.tsx';
import { FaultMechTab } from './FaultMechTab.tsx';
import { SourcesTab } from './Cite.tsx';
import { GROUPS, TABS, groupOf, failedCount, getState, hooks, profileOf, saveScheme, setState, useStore, type PlantHooks, type Tab } from './store.ts';

const pathOf = (tab: string) => `#/workbench/${groupOf(tab)[0]}/${tab}`;
const download = (name: string, text: string) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };

function Workbench({ onClose }: { onClose: () => void }) {
  const tab = useStore((s) => s.tab), group = groupOf(tab), cabinets = useStore((s) => s.cabinets), l2PerIcab = useStore((s) => s.l2PerIcab), failed = useStore((s) => s.failed), schemes = useStore((s) => s.schemes), remap = useStore((s) => s.remap);
  const [name, setName] = useState(''), [msg, setMsg] = useState(''), file = useRef<HTMLInputElement>(null);
  const d = derive(profileOf(getState()));
  const say = (t: string) => { setMsg(t); setTimeout(() => setMsg((m) => (m === t ? '' : m)), 6000); };
  const exportEvidence = async () => {
    const s = getState(), pkg = await buildEvidence({ schemeName: name.trim() || '当前方案', flow: { ...s.flow, cabs: s.cabinets }, comm: s.comm, failed: failedCount(s.failed) ? s.failed : undefined });
    const bad = validateEvidence(pkg);
    if (bad.length) { say(`证据包没有通过 ReMAP 的定义检查：${bad[0]}`); return; }
    (pkg as unknown as Record<string, unknown>).topology = topologyForRemap(profileOf(s));
    download(`aidc-evidence-${pkg.createdAt.slice(0, 10)}.json`, JSON.stringify(pkg, null, 2));
    say('已导出证据包：1 条待启用的检查点措施，附超节点拓扑数量和训练通信的结论。全部记为"设计假设"。');
  };
  const importRemap = async (f: File | undefined) => {
    if (!f) return;
    try { const rep = importReport(parseRemapModel(await f.text()), FAULT_MODES); setState({ remap: rep, tab: 'compare' }); say(`已读入 ReMAP 模型"${rep.model}"：对上 ${rep.matched.length} 条故障模式，AIDC 独有 ${rep.aidcOnly.length} 条，ReMAP 独有 ${rep.remapOnly.length} 条。检查点的对照值已换成文件里的。`); }
    catch (e) { say(String((e as Error).message || e)); }
    if (file.current) file.current.value = '';
  };
  return <>
    <header>
      <div><b>设计仿真工作台</b><span>Atlas 950 SuperPoD · {d.npus} 卡 · {cabinets} 计算柜{d.interconnectCabinets ? ` + ${d.interconnectCabinets} 互联柜 · ${d.planes} 个超平面` : ''}</span></div>
      <label className="wb-sel" title="超节点规模。官方支持 64 / 256 / 512 / 1024 卡，按柜扩展">规模
        <select value={cabinets} onChange={(e) => setState({ cabinets: +e.target.value })}>{[16, 8, 4, 1].map((c) => <option key={c} value={c}>{c * 64} 卡</option>)}</select></label>
      <label className="wb-sel" title="互联柜数量官方有两种说法：官网规格和两张图是每柜 4 台互联设备（1024 卡时 4 个互联柜）；华为云正文按每柜 8 台算（2 个互联柜）">互联柜
        <select value={l2PerIcab} onChange={(e) => setState({ l2PerIcab: +e.target.value as 4 | 8, failed: {} })}><option value={4}>每柜 4 台设备</option><option value={8}>每柜 8 台设备</option></select></label>
      {failedCount(failed) > 0 && <span className="wb-chip">已标失效 {failedCount(failed)} 项 <button className="link" onClick={() => setState({ failed: {} })}>清除</button></span>}
      <span className="grow" />
      <input className="wb-name" placeholder="方案名称" value={name} onChange={(e) => setName(e.target.value)} />
      <button onClick={() => { const sc = saveScheme(name); setName(''); say(`已保存方案"${sc.name}"，在"方案对比"页里可以看到。`); }}>保存为方案{schemes.length ? `（已有 ${schemes.length} 套）` : ''}</button>
      <button onClick={exportEvidence} title="把当前参数的仿真结果导出成 ReMAP 能读的文件">导出证据包</button>
      <button onClick={() => file.current?.click()} title="读入 ReMAP 的统一模型文件（remap-core.v1），用它的取值做对照">{remap ? '重新导入 ReMAP 模型' : '导入 ReMAP 模型'}</button>
      <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => importRemap(e.target.files?.[0])} />
      <button className="x" title="关闭（Esc）" onClick={onClose}>×</button>
    </header>
    <nav className="wb-tabs">{GROUPS.map(([id, n, subs]) => <button key={id} className={(group[0] === id ? 'on' : '') + (id === 'next' ? ' next' : '')} onClick={() => setState({ tab: subs[0] })}>{n}</button>)}{msg && <span className="wb-msg">{msg}</span>}</nav>
    <nav className="wb-subtabs">{group[2].map((id) => <button key={id} className={tab === id ? 'on' : ''} onClick={() => setState({ tab: id })}>{TABS.find((t) => t[0] === id)![1]}</button>)}{group[0] !== 'next' && <span className="wb-note">这一页只讲当前一代；下一代在最后一个页签</span>}</nav>
    <div className="wb-body" data-tab={tab}>
      {tab === 'arch' ? <ArchTab gen="gen1" key="a1" /> : tab === 'g2arch' ? <ArchTab gen="gen2" key="a2" /> : tab === 'gen' ? <GenTab />
        : tab === 'sum' ? <RelTab scope="aidc" view="summary" key="s" /> : tab === 'rela' ? <RelTab scope="aidc" view="steps" key="a" /> : tab === 'relc' ? <RelTab scope="compute" key="c" />
        : tab === 'prel' ? <RelTab scope="aidc" view="facility" groups={['fac-grid', 'fac-backup', 'fac-power']} key="p" /> : tab === 'crel' ? <RelTab scope="aidc" view="facility" groups={['fac-cooling']} key="cr" />
        : tab === 'g2risk' ? <RelTab scope="aidc" view="gens" gen="gen2" key="gr" /> : tab === 'g2rel' ? <RelTab scope="aidc" view="steps" gen="gen2" key="g2" />
        : tab === 'src' ? <SourcesTab />
        : tab === 'pfm' ? <FaultMechTab layer="power" key="pf" /> : tab === 'cfm' ? <FaultMechTab layer="cooling" key="cf" /> : tab === 'net' ? <TopologyTab /> : tab === 'flow' ? <FlowTab /> : tab === 'comm' ? <CommTab /> : tab === 'spare' ? <SpareTab /> : tab === 'serve' ? <ServeTab /> : tab === 'train' ? <TrainTab /> : tab === 'cool' ? <PlantTab sys="cooling" /> : tab === 'power' ? <PlantTab sys="power" /> : tab === 'compare' ? <CompareTab /> : <LegacyTab tab={tab} />}
    </div>
  </>;
}

/** 把工作台挂到 host 上。返回 open / close / isOpen；地址栏的 #/workbench/<页签> 和它双向同步。 */
export function mountWorkbench(host: HTMLElement) {
  const root = createRoot(host);
  let open = false, onToggle: ((on: boolean) => void) | null = null;
  const ids = TABS.map((t) => t[0]) as readonly string[];
  const api = {
    open(tab?: Tab) { if (tab) setState({ tab }); open = true; host.classList.remove('hidden'); root.render(<Sync onClose={api.close} />); if (!location.hash.startsWith('#/workbench')) history.replaceState(null, '', pathOf(getState().tab)); onToggle?.(true); },
    close() { open = false; host.classList.add('hidden'); root.render(null); if (location.hash.startsWith('#/workbench')) history.replaceState(null, '', location.pathname + location.search); onToggle?.(false); },
    get isOpen() { return open; },
    set onToggle(f: ((on: boolean) => void) | null) { onToggle = f; },
    set onLocate(f: null | ((kind: 'rack' | 'ic', index: number) => void)) { hooks.locate = f; },
    set onServe3d(f: null | ((ep: number | null) => void)) { hooks.serve3d = f; },
    set onTrain3d(f: null | ((rank: number | null) => void)) { hooks.train3d = f; },
    set plant(p: PlantHooks | null) { hooks.plant = p; },
    set arch(f: typeof hooks.arch) { hooks.arch = f; },
    get state() { return getState(); }, setState,
  };
  // 地址可以是 #/workbench/<子页> 或 #/workbench/<主页签>/<子页>；只写主页签时进它的第一个子页
  const fromHash = () => { const m = /^#\/workbench(?:\/(\w+))?(?:\/(\w+))?/.exec(location.hash); if (m) { const leaf = ids.includes(m[2]) ? m[2] : ids.includes(m[1]) ? m[1] : GROUPS.find((g) => g[0] === m[1])?.[2][0]; api.open(leaf as Tab | undefined); } else if (open) api.close(); };
  addEventListener('hashchange', fromHash); fromHash();
  return api;
}
// 页签变化时把地址栏跟上
function Sync({ onClose }: { onClose: () => void }) {
  const tab = useStore((s) => s.tab);
  useEffect(() => { if (location.hash !== pathOf(tab)) history.replaceState(null, '', pathOf(tab)); }, [tab]);
  return <Workbench onClose={onClose} />;
}
