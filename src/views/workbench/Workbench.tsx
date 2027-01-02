// 可靠性分析（原 2D 设计仿真工作台）的外壳。全站的导航栏在它上面（index.html 的 #appbar），这里只有两行：
//   一行页内导航——左边六个分组，中间是这一组的子页，右边是"超节点方案"（规模、互联柜口径、保存、导入导出）；
//   一行说明——这一页回答什么问题，以及分析这一环把什么交给下一环。
// 地址是 #/analyze/<分组>/<子页>，可以直接打开和收藏；旧地址 #/workbench/… 仍然能打开。
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { derive } from '../../model/profile.ts';
import { FAULT_MODES } from '../../data/catalog.ts';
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
import { WeakTab } from './WeakTab.tsx';
import { FaultDomainTab } from './FaultDomainTab.tsx';
import { CAMPUS } from '../../model/campus.ts';
import { StageFlow } from '../stage/StageFlow.tsx';
import { toast } from '../shared/toast.ts';
import { Inbox } from '../stage/Inbox.tsx';
import { useFeedback } from '../../platform/feedback.ts';
import { ImpactTab } from '../stage/ImpactTab.tsx';
import { genNow } from '../shell/scene-switch.ts';
import { RiskTab } from '../stage/RiskTab.tsx';
import { GROUPS, TABS, groupOf, failedCount, getState, hooks, profileOf, saveScheme, setState, useStore, type PlantHooks, type Tab } from './store.ts';

const pathOf = (tab: string) => `#/analyze/${groupOf(tab)[0]}/${tab}`;
const download = (name: string, text: string) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); };

/** 每个子页一句话：这一页回答什么问题。放在子页签下面，所有页面同一个位置、同一种写法。 */
const Z = CAMPUS.zoneWord;
const LEAD: Record<Tab, string> = {
  arch: `从园区到一张卡，分五张图画出所选代际的整体结构：每层有什么、各几个、谁给谁供电供冷。`,
  sum: '把计算、供电、制冷放在一起算：一个训练任务在整座 AIDC 上的可用度是多少，达不达标。',
  weak: '把整座的故障损失拆到模块，从大到小排出来，回答“先改哪里”。',
  risk: '按预期年损失识别设施风险，选择保护措施和评测场景。',
  impact: '评估供电与制冷自动恢复失效时的影响范围、恢复目标及安全依据。',
  inbox: '设计、评测、现网反馈送回来的条目：要改什么、改成多少，由这一环决定采纳还是退回。',
  spec: 'Atlas 950 超节点的官方规格，以及每个数出自哪份公开资料、哪些是推算。',
  src: '页面上每个数的出处：华为公开图纸、官方资料、ReMAP、二手报道、推算还是假设。',
  rela: '把整座的可用度目标分四步（现状、分配、设计、验证）落到每一层、每个模块。',
  fault: `一个部件坏了会带倒多大范围：计算侧看一个超节点里面，设施侧看供电和冷源的分区（${Z}、中压组、供电单元）。`,
  compare: '把保存的方案并排比较；导入的 ReMAP 模型也在这里和本项目的取值对照。',
  relc: '只看计算侧（卡、节点、互联、存储、软件）：各模块的故障率、恢复方式和损失。',
  net: '一个超节点内部怎么组网：计算柜、互联柜、各级交换设备和链路；可以点选设备标成失效。',
  cab: '一个计算柜里面有什么：节点、NPU、电源框、冷板液冷和柜内连线。',
  path: '两张卡之间通信走哪几级、经过哪些器件，每一级坏了影响谁。',
  comm: '训练时各并行组之间要多少带宽，标了失效以后还够不够。',
  flow: '保存和加载检查点时数据怎么流、要多久、瓶颈在哪一段。',
  train: '训练中出一次故障，从发现到恢复每个阶段花多久。时间是仿真估算，没有现场实测。',
  serve: '推理服务出一次故障，请求怎么重新分配、容量掉多少。时间是仿真估算，没有现场实测。',
  spare: '卡级备份配多少才够：配多了闲置，配少了任务阻塞，各占多少产出。',
  power: `从 110kV 进线到机柜电源框的供电单线图；按${Z}看，可以选设备追上下游、注入故障。`,
  pfm: '供电的每一种故障：谁先发现、冗余怎么接、接不住时影响多大；每条都在独立仿真里走一遍。',
  prel: '供电各级设备的故障率、冗余接住的比例和一年的损失。台数按图纸，取值是假设。',
  cool: `从冷却塔到冷板的冷却系统图；按${Z}（一个冷源分区）看，可以选设备追上下游、注入故障。`,
  cfm: '制冷的每一种故障：谁先发现、冗余怎么接、接不住时影响多大；每条都在独立仿真里走一遍。',
  crel: '制冷各级设备的故障率、冗余接住的比例和一年的损失。台数按图纸，取值是假设。',
  gen: '当前一代和调研出来的下一代并排比：供电链、备电接力、制冷链各换了什么。下一代没有公开图纸。',
  g2arch: '下一代的分层架构图：800V 直流、侧柜备电、空冷岛。按公开报道和本项目的假设画，不是设计图。',
  g2pfm: '下一代供电（800V 直流、侧柜 CBU / BBU、固态断路器、园区储能）会出哪些故障、靠哪些机制兜住；选一条故障看它在仿真里走出来的过程。结构和取值都是假设，没有图纸。',
  g2cfm: '下一代制冷（空冷岛、绝热喷淋、补冷冷机、蓄冷罐、TMU）会出哪些故障、靠哪些机制兜住；选一条故障看它在仿真里走出来的过程。结构和取值都是假设，没有图纸。',
  g2risk: '下一代带来的新风险：哪些已经算进模型，哪些还是缺口，各自怎么缓解。',
  g2rel: '下一代整座的可靠性四步，算法和当前一代相同；新形态设备的取值更不可靠。',
};

/** 子页签上显示的名字：下一代那一组里不再重复"下一代"三个字。 */
const shortName = (id: Tab, name: string, inNext: boolean) => (inNext && id !== 'gen' ? name.replace(/^下一代/, '') : name);

/** 超节点方案：规模、互联柜口径、保存成方案、导入导出。平时收在一个按钮里，不占导航的位置。 */
function SchemeMenu() {
  const cabinets = useStore((s) => s.cabinets), l2PerIcab = useStore((s) => s.l2PerIcab), schemes = useStore((s) => s.schemes), remap = useStore((s) => s.remap);
  const [open, setOpen] = useState(false), [name, setName] = useState(''), file = useRef<HTMLInputElement>(null), box = useRef<HTMLDivElement>(null);
  const d = derive(profileOf(getState()));
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    addEventListener('pointerdown', away); addEventListener('keydown', esc, true);
    return () => { removeEventListener('pointerdown', away); removeEventListener('keydown', esc, true); };
  }, [open]);
  const exportEvidence = async () => {
    const s = getState(), pkg = await buildEvidence({ schemeName: name.trim() || '当前方案', flow: { ...s.flow, cabs: s.cabinets }, comm: s.comm, failed: failedCount(s.failed) ? s.failed : undefined });
    const bad = validateEvidence(pkg);
    if (bad.length) { toast(`证据包没有通过 ReMAP 的定义检查：${bad[0]}`); return; }
    (pkg as unknown as Record<string, unknown>).topology = topologyForRemap(profileOf(s));
    download(`aidc-evidence-${pkg.createdAt.slice(0, 10)}.json`, JSON.stringify(pkg, null, 2));
    toast('已导出证据包：1 条待启用的检查点措施，附超节点拓扑数量和训练通信的结论，全部记为"设计假设"。');
  };
  const importRemap = async (f: File | undefined) => {
    if (!f) return;
    try { const rep = importReport(parseRemapModel(await f.text()), FAULT_MODES); setState({ remap: rep, tab: 'compare' }); setOpen(false); toast(`已读入 ReMAP 模型"${rep.model}"：对上 ${rep.matched.length} 条故障模式，AIDC 独有 ${rep.aidcOnly.length} 条，ReMAP 独有 ${rep.remapOnly.length} 条。`); }
    catch (e) { toast(String((e as Error).message || e)); }
    if (file.current) file.current.value = '';
  };
  return (
    <div className="pg-pop-wrap" ref={box}>
      <button className={'pg-tool' + (open ? ' on' : '')} onClick={() => setOpen(!open)} title="Atlas 950 超节点的规模和互联柜口径；保存方案、导入导出 ReMAP">
        超节点方案 · {d.npus} 卡
        <svg viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open && (
        <div className="pg-pop">
          <h5>ATLAS 950 SUPERPOD</h5>
          <label title="超节点规模。官方支持 64 / 256 / 512 / 1024 卡，按柜扩展">规模
            <select value={cabinets} onChange={(e) => setState({ cabinets: +e.target.value })}>{[16, 8, 4, 1].map((c) => <option key={c} value={c}>{c * 64} 卡 · {c} 个计算柜</option>)}</select></label>
          <label title="互联柜数量官方有两种说法：官网规格和两张图是每柜 4 台互联设备（1024 卡时 4 个互联柜）；华为云正文按每柜 8 台算（2 个互联柜）">互联柜
            <select value={l2PerIcab} onChange={(e) => setState({ l2PerIcab: +e.target.value as 4 | 8, failed: {} })}><option value={4}>每柜 4 台设备</option><option value={8}>每柜 8 台设备</option></select></label>
          <p>{d.npus} 卡 · {cabinets} 个计算柜{d.interconnectCabinets ? ` + ${d.interconnectCabinets} 个互联柜 · ${d.planes} 个超平面` : ''}。只影响"计算"一组的页面。</p>
          <h5>方案</h5>
          <div className="row">
            <input type="text" placeholder="方案名称" value={name} onChange={(e) => setName(e.target.value)} />
            <button onClick={() => { const sc = saveScheme(name); setName(''); toast(`已保存方案"${sc.name}"`, { label: '去对比', run: () => setState({ tab: 'compare' }) }); }}>保存</button>
          </div>
          {schemes.length > 0 && <p>已保存 {schemes.length} 套，在"分解 › 方案对比"里并排比较。</p>}
          <h5>REMAP</h5>
          <div className="col">
            <button onClick={exportEvidence} title="把当前参数的仿真结果导出成 ReMAP 能读的文件">导出证据包</button>
            <button onClick={() => file.current?.click()} title="读入 ReMAP 的统一模型文件（remap-core.v1），用它的取值做对照">{remap ? '重新导入 ReMAP 模型' : '导入 ReMAP 模型'}</button>
          </div>
          <input ref={file} type="file" accept=".json,application/json" hidden onChange={(e) => importRemap(e.target.files?.[0])} />
        </div>
      )}
    </div>
  );
}

function Workbench() {
  const gen = genNow();
  const tab = useStore((s) => s.tab), group = groupOf(tab), failed = useStore((s) => s.failed);
  const openFb = useFeedback().filter((f) => f.to === 'analyze' && f.status === 'open').length;
  const tabs = useRef<HTMLDivElement>(null);
  // 当前子页签滚进可见范围（窄屏上"计算"一组有 9 个子页）
  useEffect(() => { tabs.current?.querySelector('button.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [tab]);
  const tabName = (id:string) => gen==='gen2' && id==='power' ? '供电依赖图' : gen==='gen2' && id==='cool' ? '制冷依赖图' : TABS.find((t) => t[0] === id)![1];
  const name = tabName(tab);
  return <>
    <nav className="pg-nav">
      <div className="pg-seg">{GROUPS.map(([id, n, subs]) => <button key={id} className={group[0] === id ? 'on' : ''} onClick={() => setState({ tab: subs[0] })}>{n}</button>)}</div>
      <div className="pg-tabs" ref={tabs}>
        {group[2].map((id) => (
          <button key={id} className={tab === id ? 'on' : ''} onClick={() => setState({ tab: id })}>
            {shortName(id, tabName(id), group[0] === 'next')}{id === 'inbox' && openFb > 0 && <i>{openFb}</i>}
          </button>
        ))}
      </div>
      <span className="grow" />
      <div className="pg-tools">
        {failedCount(failed) > 0 && <span className="pg-chip">已标失效 {failedCount(failed)} 项 <button onClick={() => setState({ failed: {} })}>清除</button></span>}
        <SchemeMenu />
      </div>
    </nav>
    <p className="pg-lead" data-tab={tab}><b>{name}</b><span title={LEAD[tab]}>{gen==='gen2' && tab==='power' ? '追踪构网储能、双路固态变压器、800 V 直流母线与侧柜保护。' : gen==='gen2' && tab==='cool' ? '查看空冷岛、补冷、蓄冷与二次侧环路的运行状态。' : LEAD[tab]}</span><StageFlow stage="analyze" /></p>
    <div className="wb-body" data-tab={tab}>
      {tab === 'arch' ? <ArchTab gen={gen} key="a1" /> : tab === 'g2arch' ? <ArchTab gen="gen2" key="a2" /> : tab === 'gen' ? <GenTab />
        : tab === 'sum' ? <RelTab scope="aidc" gen={gen} view="summary" key="s" /> : tab === 'rela' ? <RelTab scope="aidc" gen={gen} view="steps" key="a" /> : tab === 'relc' ? <RelTab scope="compute" key="c" />
        : tab === 'prel' ? <RelTab scope="aidc" gen={gen} view="facility" groups={['fac-grid', 'fac-backup', 'fac-power']} key="p" /> : tab === 'crel' ? <RelTab scope="aidc" gen={gen} view="facility" groups={['fac-cooling']} key="cr" />
        : tab === 'g2risk' ? <RelTab scope="aidc" view="gens" gen="gen2" key="gr" /> : tab === 'g2rel' ? <RelTab scope="aidc" view="steps" gen="gen2" key="g2" />
        : tab === 'impact' ? <ImpactTab /> : tab === 'risk' ? <RiskTab /> : tab === 'inbox' ? <div className="wb-page"><Inbox stage="analyze" /></div>
        : tab === 'src' ? <SourcesTab /> : tab === 'weak' ? <WeakTab /> : tab === 'fault' ? <FaultDomainTab />
        : tab === 'pfm' ? <FaultMechTab gen={gen} layer="power" key="pf" /> : tab === 'cfm' ? <FaultMechTab gen={gen} layer="cooling" key="cf" /> : tab === 'g2pfm' ? <FaultMechTab layer="power" gen="gen2" key="gpf" /> : tab === 'g2cfm' ? <FaultMechTab layer="cooling" gen="gen2" key="gcf" /> : tab === 'net' ? <TopologyTab /> : tab === 'flow' ? <FlowTab /> : tab === 'comm' ? <CommTab /> : tab === 'spare' ? <SpareTab /> : tab === 'serve' ? <ServeTab /> : tab === 'train' ? <TrainTab /> : tab === 'cool' ? <PlantTab sys="cooling" /> : tab === 'power' ? <PlantTab sys="power" /> : tab === 'compare' ? <CompareTab /> : <LegacyTab tab={tab} />}
    </div>
  </>;
}

const IDS = TABS.map((t) => t[0]) as readonly string[];
/** 地址里 #/analyze 后面的部分 → 子页。可以是 <子页>、<分组>/<子页>，只写分组时进它的第一个子页。 */
export const leafOf = (rest: string[]): Tab | undefined => {
  const [a, b] = rest;
  return (IDS.includes(b) ? b : IDS.includes(a) ? a : GROUPS.find((g) => g[0] === a)?.[2][0]) as Tab | undefined;
};

/**
 * 把工作台挂到 host 上。
 * show / hide 只管显示，由外壳的路由调；open / close 是给"从别处跳进来 / 跳回 3D"用的，会同时改地址。
 */
export function mountWorkbench(host: HTMLElement) {
  const root = createRoot(host);
  let open = false, onToggle: ((on: boolean) => void) | null = null;
  const api = {
    show(tab?: Tab) {
      if (tab) setState({ tab });
      if (!open) { open = true; host.classList.remove('hidden'); root.render(<Sync />); onToggle?.(true); }
    },
    hide() { if (!open) return; open = false; host.classList.add('hidden'); root.render(null); onToggle?.(false); },
    open(tab?: Tab) { api.show(tab); const h = pathOf(getState().tab); if (location.hash !== h) location.hash = h; },
    close() { api.hide(); if (location.hash.startsWith('#/analyze') || location.hash.startsWith('#/workbench')) location.hash = '#/twin'; },
    get isOpen() { return open; },
    set onToggle(f: ((on: boolean) => void) | null) { onToggle = f; },
    set onLocate(f: null | ((kind: 'rack' | 'ic', index: number) => void)) { hooks.locate = f; },
    set onServe3d(f: null | ((ep: number | null) => void)) { hooks.serve3d = f; },
    set onTrain3d(f: null | ((rank: number | null) => void)) { hooks.train3d = f; },
    set plant(p: PlantHooks | null) { hooks.plant = p; },
    set arch(f: typeof hooks.arch) { hooks.arch = f; },
    get state() { return getState(); }, setState,
  };
  return api;
}
// 页签变化时把地址栏跟上（不往历史里压：页签之间来回切不该把"后退"塞满）
function Sync() {
  const tab = useStore((s) => s.tab);
  useLayoutEffect(() => {
    // 刷新后首次渲染的副作用不能把已经切往设计、评测或孪生的地址写回分析页。
    if (!/^#\/(?:analyze|workbench)(?:\/|$)/.test(location.hash) || getState().tab !== tab) return;
    if (location.hash !== pathOf(tab)) history.replaceState(null, '', pathOf(tab));
  }, [tab]);
  return <Workbench />;
}
