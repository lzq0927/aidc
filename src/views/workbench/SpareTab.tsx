// 备份容量：卡级备份要配多少。左边改参数，中间看"配几组才够""备份域划多大""改一个因素能省多少"，
// 再把备卡放回训练有效产出里看：闲置、阻塞、重启重算各占多少，换一种倒换方式会怎样。
// 库存概率在 src/sim/flow/spare.ts，有效产出在 src/sim/flow/sparing.ts；故障率默认取故障模式库里每卡 FIT 的合计，检查点参数取自"检查点流量"页。
import { useMemo } from 'react';
import { CARDS_PER_SUPERNODE, evalSpare, sizeSpare, spareParams, type SpareEval, type SpareParams, type SpareUi } from '../../sim/flow/spare.ts';
import { META_TABLE, bestCkptPeriod, bestGroups, evalDomain, evalSparing, metaCase, type Ckpt, type DomainSparing, type SparingResult } from '../../sim/flow/sparing.ts';
import { simulate, simulateLoad, type Params } from '../../sim/flow/ckptflow.ts';
import { failedCount, libraryFit, setState, useStore } from './store.ts';
import { CAMPUS } from '../../model/campus.ts';

const fmtN = (n: number) => Math.round(n).toLocaleString('en-US');
/** 满足率：小数位随"离 100% 多远"变化；dir < 0 向下取（下界），> 0 向上取（上界），保证写出来的不等式成立。 */
function prob(x: number, dir = 0): string {
  const r = 1 - x; if (r <= 0) return '100%'; if (x <= 0) return '0%';
  const d = Math.min(8, Math.max(2, Math.ceil(-Math.log10(r)))), m = 10 ** d, v = dir < 0 ? Math.floor(x * 100 * m + 1e-7) / m : dir > 0 ? Math.ceil(x * 100 * m - 1e-7) / m : Math.round(x * 100 * m) / m;
  return `${v.toFixed(d)}%`;
}
/** 短缺风险：保留 sig 位有效数字。 */
function risk(x: number, sig = 2, dir = 0): string {
  const p = x * 100; if (p >= 99.95) return '100%'; if (p <= 0) return '0%';
  const d = Math.max(0, sig - 1 - Math.floor(Math.log10(p))), m = 10 ** d, v = dir > 0 ? Math.ceil(p * m - 1e-9) / m : dir < 0 ? Math.floor(p * m + 1e-9) / m : Math.round(p * m) / m;
  return `${v.toFixed(d)}%`;
}
const goal = (x: number) => `${+(100 * x).toFixed(4)}%`;
const hold = (h: number) => (h < 48 ? `${h} 小时` : `${+(h / 24).toFixed(1)} 天`);
const range = (e: SpareEval) => (e.exact ? prob(e.lower) : `${prob(e.lower, -1)} ～ ${prob(e.upper, 1)}`);
const verdict = (e: SpareEval, target: number) => (e.lower >= target ? '达标' : e.upper < target ? '不达标' : '无法判定');

const pct = (x: number, d = 2) => `${(100 * x).toFixed(d)}%`;
/** 一年里累计多长时间。 */
function perYear(frac: number): string {
  const h = frac * 8760; if (h <= 0) return '0';
  return h >= 48 ? `${(h / 24).toFixed(1)} 天` : h >= 1 ? `${h.toFixed(1)} 小时` : h * 60 >= 1 ? `${(h * 60).toFixed(1)} 分钟` : h * 3600 >= 1 ? `${(h * 3600).toFixed(0)} 秒` : '不到 1 秒';
}
const secs = (s: number) => (s >= 90 ? `${+(s / 60).toFixed(1)} 分钟` : `${+s.toFixed(1)} 秒`);
const delta = (x: number, base: number) => (Math.abs(x / base - 1) < 5e-5 ? '持平' : `${x > base ? '+' : '−'}${(100 * Math.abs(x / base - 1)).toFixed(2)}%`);

const DOMAINS: [number, string][] = [[64, '一个计算柜'], [256, '4 个计算柜'], [512, '8 个计算柜'], [1024, '一个超节点'], [2048, '两个超节点共用'], [4096, CAMPUS.layout === 'pod' ? '一个 POD（4 个超节点）共用' : '4 个超节点共用']];
// 规模选项跟着园区模型走：一个分区、逐柜仿真的范围、一栋楼、一个组团、整个园区；另留几个整数档做对比。
const SN_ZONE = CAMPUS.snPerPod, SN_BLD = SN_ZONE * CAMPUS.podsPerBuilding, SN_GRP = SN_BLD * CAMPUS.buildingsPerGroup, SN_SIM = SN_ZONE * CAMPUS.simulatedPods, SN_ALL = SN_GRP * CAMPUS.groups;
const SITE_NAMES: [number, string][] = [[SN_ZONE, `一个${CAMPUS.zoneWord}`], [SN_BLD, '一栋机房楼'], [SN_GRP, '一个组团'], [SN_SIM, '逐柜仿真的范围'], [488, '约 50 万卡'], [SN_ALL, '整个园区']];
const SITES: [number, string][] = [...new Set([SN_ZONE, 16, SN_BLD, 64, SN_GRP, SN_SIM, 128, 256, 488, SN_ALL])].sort((a, b) => a - b)
  .map((n) => { const names = SITE_NAMES.filter(([m]) => m === n).map(([, t]) => t); return [n, `${n} 个${names.length ? `（${names.join('，')}）` : ''}`]; });
const GROUPS: [number, string][] = [[1, '1 张（只换坏卡）'], [2, '2 张'], [4, '4 张'], [8, '8 张（整节点）'], [16, '16 张'], [64, '64 张（整柜）']];

export function SpareTab() {
  const u = useStore((s) => s.spare), remap = useStore((s) => s.remap);
  const lib = useMemo(() => libraryFit(), [remap]), fit = u.fit ?? lib;
  const p = useMemo(() => spareParams(u, lib), [u, lib]);
  const set = (patch: Partial<SpareUi>) => setState((s) => ({ spare: { ...s.spare, ...patch } }));
  const cards = u.supernodes * CARDS_PER_SUPERNODE, domains = DOMAINS.filter(([k]) => cards % k === 0);
  const cur = useMemo(() => sizeSpare(p), [p]);
  const ladder = useMemo(() => { const a = Math.max(0, cur.groups - 3); return Array.from({ length: cur.groups + 2 - a + 1 }, (_, i) => evalSpare(p, a + i)); }, [p, cur.groups]);
  const byDomain = useMemo(() => domains.map(([k, name]) => ({ k, name, r: sizeSpare({ ...p, domain: k }) })), [p, cards]);
  const what = useMemo(() => {
    const rows: { name: string; note: string; q: SpareParams }[] = [
      { name: `占用时间减半（${hold(u.holdHours / 2)}）`, note: '加快检测、换件、验收和重新准入', q: { ...p, holdDays: p.holdDays / 2 } },
      { name: `占用时间减到四分之一（${hold(u.holdHours / 4)}）`, note: '', q: { ...p, holdDays: p.holdDays / 4 } },
      { name: '故障率减半', note: '器件质量、预测性维护', q: { ...p, ratePerCardDay: p.ratePerCardDay / 2 } },
    ];
    if (u.group > 1) rows.push({ name: `替换粒度 ${u.group} 张 → 1 张`, note: '只换坏卡，健康卡不被连带占用；需要逻辑编号和物理卡解耦', q: { ...p, group: 1 } });
    if (cards % (2 * u.domain) === 0) rows.push({ name: `相邻两个域共用备卡（${fmtN(2 * u.domain)} 卡一个池）`, note: '需要能跨域借卡，并且借来的卡通信能力等价', q: { ...p, domain: 2 * u.domain } });
    return rows.map((x) => ({ ...x, r: sizeSpare(x.q) }));
  }, [p, u.group, u.domain, u.holdHours, cards]);

  // 图：组数 → 全程出现过短缺的概率（对数）
  const W = 620, H = 264, L = 64, R = 14, T = 30, B = 34, lo = (e: SpareEval) => Math.max(1 - e.upper, 1e-300), hi = (e: SpareEval) => Math.min(1, 1 - e.lower);
  const floor = Math.min(-4, Math.floor(Math.log10(Math.min(...ladder.map(lo))) - 0.3)), Y = (v: number) => T + (Math.log10(Math.max(v, 10 ** floor)) / floor) * (H - T - B), step = (W - L - R) / ladder.length, X = (i: number) => L + (i + 0.5) * step;
  const ticks = Array.from({ length: -floor + 1 }, (_, i) => -i).filter((d) => -floor <= 6 || d % 2 === 0);
  const maxTotal = Math.max(...byDomain.map((x) => x.r.totalSpares), 1);

  // ---- 放回训练产出里看 ----
  const flow = useStore((s) => s.flow), cabinets = useStore((s) => s.cabinets), failed = useStore((s) => s.failed);
  const ck: Ckpt = useMemo(() => {
    const f = { ...flow, cabs: cabinets, failed: failedCount(failed) ? failed : undefined } as Params, sv = simulate(f), ld = simulateLoad(f);
    return { periodS: f.interval, saveS: Number.isFinite(sv.tBlock) ? sv.tBlock : f.interval, detectS: u.detectS, restartS: Number.isFinite(ld.restore) ? ld.restore : 3600 };
  }, [flow, cabinets, failed, u.detectS]);
  const shrinkCards = Math.max(u.shrinkCards, u.group);
  const dom = (o: Partial<DomainSparing> = {}): DomainSparing => ({ cards: p.cards, domain: p.domain, ratePerCardDay: p.ratePerCardDay, group: p.group, holdDays: p.holdDays, groups: cur.groups, ckpt: ck,
    onShort: u.onShort, shrinkCards, standbyDomains: u.standby, domainMtbfH: u.domainMtbfH ?? undefined, domainHoldH: u.domainHoldH, activateS: u.activateS, ...o });
  const gp = useMemo(() => {
    const now = evalDomain(dom()), opt = bestGroups(dom()), rungs = ladder.map((e) => ({ e, r: evalDomain(dom({ groups: e.groups })) }));
    const modes: { name: string; note: string; r: SparingResult }[] = [
      { name: `整组替换 · ${cur.groups} 组（按无短缺目标）`, note: '当前配置', r: now },
      { name: `整组替换 · ${opt.groups} 组（每张物理卡产出最高）`, note: '多配一组的闲置，正好抵不上它减少的阻塞', r: opt.result },
      { name: `整组替换 · ${opt.groups} 组，用完以后降配`, note: `备卡不够时不停下等，每个没顶上的故障少用 ${fmtN(shrinkCards)} 张卡`, r: evalDomain(dom({ groups: opt.groups, onShort: 'shrink' })) },
      ...[u.group, 64, 256, 1024].filter((c, i, a) => c >= u.group && a.indexOf(c) === i).map((c) => ({ name: `不配备卡，降配运行 · 每次少用 ${fmtN(c)} 张`, note: c === u.group ? '只退出坏卡所在的组；要求任务能在缺组的情况下继续跑' : c === 64 ? '整柜退出' : c === 1024 ? '整个超节点退出' : '', r: evalDomain(dom({ groups: 0, onShort: 'shrink', shrinkCards: c })) })),
    ];
    const rate = 1 / (now.jobMtbfH * 3600), bestT = bestCkptPeriod(rate, ck, u.activateS, 30);
    const chain: { name: string; r: SparingResult }[] = [
      { name: `保存间隔减半（${secs(ck.periodS / 2)}）`, r: evalDomain(dom({ ckpt: { ...ck, periodS: ck.periodS / 2 } })) },
      { name: `保存间隔取最优（${secs(bestT)}）`, r: evalDomain(dom({ ckpt: { ...ck, periodS: bestT } })) },
      { name: `重启时间减半（${secs(ck.restartS / 2)}）`, r: evalDomain(dom({ ckpt: { ...ck, restartS: ck.restartS / 2 } })) },
      { name: `检测时间减到 10 秒`, r: evalDomain(dom({ ckpt: { ...ck, detectS: Math.min(10, ck.detectS) } })) },
      { name: '故障率减半', r: evalDomain(dom({ ratePerCardDay: p.ratePerCardDay / 2 })) },
    ];
    return { now, opt, rungs, modes, chain };
  }, [p, cur.groups, ladder, ck, u.onShort, shrinkCards, u.standby, u.domainMtbfH, u.domainHoldH, u.activateS, u.group]);
  const paper = useMemo(() => META_TABLE.map((row) => ({ row, r: evalSparing(metaCase(row.block, row.intra, { tpsHw: row.tpsHw, tpsModel: row.tpsModel })) })), []);

  return <div className="wb-two">
    <aside className="ck-par"><h4>集群和备份域</h4>
      <label title={`主训练卡总数 = 超节点数 × 1,024。园区按图纸共 ${SN_ALL} 个超节点，其中 ${SN_SIM} 个逐柜仿真`}><span>超节点数<i className="src" data-tag="假设">假设</i></span>
        <select value={u.supernodes} onChange={(e) => { const n = +e.target.value; set({ supernodes: n, ...((n * CARDS_PER_SUPERNODE) % u.domain ? { domain: 1024 } : {}) }); }}>{SITES.map(([n, t]) => <option key={n} value={n}>{t} · {fmtN(n * CARDS_PER_SUPERNODE)} 卡</option>)}</select></label>
      <label title="备卡只在本域内使用，不跨域借。域越大，每域多配不了几组，域数却成倍减少；超过一个超节点就需要跨超节点借卡的能力"><span>备份域<i className="src" data-tag="假设">假设</i></span>
        <select value={u.domain} onChange={(e) => set({ domain: +e.target.value })}>{domains.map(([k, t]) => <option key={k} value={k}>{fmtN(k)} 卡 · {t}</option>)}</select></label>
      <h4>故障和维修</h4>
      <label title={`每张卡的故障率。默认取故障模式库里有 FIT 的条目合计（现在是 ${lib.toFixed(0)} FIT），导入 ReMAP 模型并写进故障库后跟着变。1 FIT = 每 10 亿小时 1 次`}><span>每卡故障率<i className="src" data-tag={u.fit == null ? 'ReMAP' : '假设'}>{u.fit == null ? 'ReMAP' : '假设'}</i>{u.fit != null && <button className="link" onClick={() => set({ fit: null })}>取故障库</button>}</span>
        <div className="rng"><input type="range" min={Math.log10(300)} max={Math.log10(30000)} step={0.005} value={Math.log10(fit)} onChange={(e) => set({ fit: +(10 ** +e.target.value).toPrecision(3) })} /><em>{fmtN(fit)} FIT</em></div></label>
      <label title="一次单卡故障占用几张备卡。整节点替换时，坏一张卡，同节点的 8 张都换到备份节点上"><span>替换粒度<i className="src" data-tag="假设">假设</i></span>
        <select value={u.group} onChange={(e) => set({ group: +e.target.value })}>{GROUPS.map(([g, t]) => <option key={g} value={g}>{t}</option>)}</select></label>
      <label title="从备卡被占用到可以重新分配的完整时间：检测、隔离、换件、验收、重新准入。按固定值算，维修可以并行"><span>占用到归还<i className="src" data-tag="假设">假设</i></span>
        <div className="rng"><input type="range" min={0} max={Math.log10(168)} step={0.01} value={Math.log10(u.holdHours)} onChange={(e) => set({ holdHours: +(10 ** +e.target.value).toPrecision(2) })} /><em>{hold(u.holdHours)}</em></div></label>
      <h4>目标</h4>
      <label title="要保证多长时间里一次短缺都不出现。同样的 99.9%，保障一年比保障一天要多配"><span>保障时间</span>
        <select value={u.horizonDays} onChange={(e) => set({ horizonDays: +e.target.value })}><option value={1}>24 小时</option><option value={30}>30 天</option><option value={365}>全年</option></select></label>
      <label title="保障时间内所有域始终有备卡可用的概率"><span>全程无短缺的概率</span>
        <select value={u.target} onChange={(e) => set({ target: +e.target.value })}><option value={0.99}>≥ 99%</option><option value={0.999}>≥ 99.9%</option><option value={0.9999}>≥ 99.99%</option></select></label>
      <h4>倒换方式和恢复</h4>
      <label title="域内备卡用完以后怎么办。停下等：任务阻塞到有一组归还；降配：任务少用一部分卡继续跑，需要训练框架支持弹性缩容"><span>备卡不够时<i className="src" data-tag="假设">假设</i></span>
        <select value={u.onShort} onChange={(e) => set({ onShort: e.target.value as SpareUi['onShort'] })}><option value="block">任务停下来等</option><option value="shrink">降配继续跑</option></select></label>
      <label title="降配时，每个没有备卡顶上的故障让任务少用几张卡。并行组要整组退出时，填组的大小"><span>降配粒度<i className="src" data-tag="假设">假设</i></span>
        <select value={shrinkCards} onChange={(e) => set({ shrinkCards: +e.target.value })}>{[u.group, 64, 256, 1024].filter((c, i, a) => c >= u.group && a.indexOf(c) === i).map((c) => <option key={c} value={c}>每次少用 {fmtN(c)} 张</option>)}</select></label>
      <label title="从故障发生到确认并叫停任务。官方对若干链路类故障是超过 5 秒上报；这里是整条链路的假设值"><span>故障检测<i className="src" data-tag="假设">假设</i></span>
        <select value={u.detectS} onChange={(e) => set({ detectS: +e.target.value })}>{[10, 30, 60, 180, 300].map((x) => <option key={x} value={x}>{secs(x)}</option>)}</select></label>
      <label title="备卡平时在跑可抢占作业时，每次故障要先把它们腾出来。专用备卡填 0"><span>备卡回收等待<i className="src" data-tag="假设">假设</i></span>
        <select value={u.activateS} onChange={(e) => set({ activateS: +e.target.value })}>{[0, 60, 120, 600, 1200].map((x) => <option key={x} value={x}>{x ? secs(x) : '0（专用备卡）'}</option>)}</select></label>
      <label title="互联柜、供电、冷却这类让整个备份域同时不可用的故障，按一个域算的平均间隔。故障库里这类条目没有 FIT，需要按项目填"><span>整域故障<i className="src" data-tag="假设">假设</i></span>
        <select value={u.domainMtbfH ?? 0} onChange={(e) => set({ domainMtbfH: +e.target.value || null })}><option value={0}>不考虑</option>{[1000000, 200000, 50000, 10000].map((x) => <option key={x} value={x}>每个域 {fmtN(x)} 小时一次</option>)}</select></label>
      {u.domainMtbfH != null && <><label title="整域故障从发生到恢复可用"><span>整域故障修复<i className="src" data-tag="假设">假设</i></span>
        <select value={u.domainHoldH} onChange={(e) => set({ domainHoldH: +e.target.value })}>{[1, 4, 24, 72].map((x) => <option key={x} value={x}>{x} 小时</option>)}</select></label>
      <label title="整域备份：平时空着，哪个域整体不可用就顶上。全群共用"><span>热备域<i className="src" data-tag="假设">假设</i></span>
        <select value={u.standby} onChange={(e) => set({ standby: +e.target.value })}>{[0, 1, 2, 4].map((x) => <option key={x} value={x}>{x} 个</option>)}</select></label></>}
      <p className="hint">全群平均每天 {(cards * p.ratePerCardDay).toFixed(1)} 次单卡故障。故障率滑块和占用时间滑块是对数刻度。检查点取自"检查点流量"页：{secs(ck.periodS)}保存一次，保存时训练停 {secs(ck.saveS)}，重启 {secs(ck.restartS)}。<button className="link" onClick={() => setState({ tab: 'flow' })}>去改</button></p>
    </aside>
    <main className="wb-main">
      <div className="wb-cards">
        <div><b>每域备卡</b><em>{fmtN(cur.domainSpares)} 张</em><span>{cur.groups} 组 × {u.group} 张；{cur.proven ? '少一组已证明不达标' : '少一组无法判定，按保守取'}</span></div>
        <div><b>全群备卡</b><em>{fmtN(cur.totalSpares)} 张</em><span>{fmtN(cur.domains)} 个域；备卡 / 主卡 {(100 * cur.ratio).toFixed(2)}%</span></div>
        <div><b>全程无短缺</b><em className={cur.sel.exact ? undefined : 'sm'}>{cur.sel.exact ? prob(cur.sel.lower) : `≥ ${prob(cur.sel.lower, -1)}`}</em><span>{cur.sel.exact ? '精确值' : `上界 ${prob(cur.sel.upper, 1)}`}；目标 ≥ {goal(u.target)}</span></div>
        <div><b>平均被占用</b><em>{fmtN(cur.meanOccupied)} 张</em><span>{cur.totalSpares ? `平均 ${(100 * Math.max(0, 1 - cur.meanOccupied / cur.totalSpares)).toFixed(1)}% 的备卡没在维修占用中` : '没有配备卡'}</span></div>
      </div>
      <h4>配几组才够</h4>
      <svg viewBox={`0 0 ${W} ${H}`} className="wb-chart" role="img" aria-label={`每域备份组数和全程出现过短缺的概率：${ladder.map((e) => `${e.groups} 组 ${risk(lo(e))} 到 ${risk(hi(e))}`).join('，')}`}>
        <rect x={L} y={Y(1 - u.target)} width={W - L - R} height={H - B - Y(1 - u.target)} fill="#eef6f1" />
        {ticks.map((d) => <g key={d}><line x1={L} x2={W - R} y1={Y(10 ** d)} y2={Y(10 ** d)} stroke="#dfe3e7" /><text x={L - 6} y={Y(10 ** d) + 4} textAnchor="end">{risk(10 ** d, 1)}</text></g>)}
        <line x1={L} x2={W - R} y1={Y(1 - u.target)} y2={Y(1 - u.target)} stroke="#171b20" strokeDasharray="6 4" />
        <text x={W - R - 4} y={Y(1 - u.target) - 5} textAnchor="end" className="xs">目标：短缺风险 ≤ {risk(1 - u.target, 1)}</text>
        <path d={ladder.map((e, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)} ${Y(Math.sqrt(lo(e) * hi(e))).toFixed(1)}`).join(' ')} fill="none" stroke="#2b7fd9" strokeWidth={2} strokeLinejoin="round" />
        {ladder.map((e, i) => { const on = e.groups === cur.groups, a = Y(hi(e)), b = Math.max(Y(lo(e)), a + 0.01); return <g key={e.groups}>
          <line x1={X(i)} x2={X(i)} y1={a} y2={b} stroke="#fff" strokeWidth={13} strokeLinecap="round" /><line x1={X(i)} x2={X(i)} y1={a} y2={b} stroke={on ? '#171b20' : '#2b7fd9'} strokeWidth={9} strokeLinecap="round"><title>{`${e.groups} 组：短缺风险 ${e.exact ? risk(hi(e), 3) : `${risk(lo(e), 3)} ～ ${risk(hi(e), 3)}`}，${verdict(e, u.target)}`}</title></line>
          <text x={X(i)} y={H - 12} textAnchor="middle" style={on ? { fill: '#171b20', fontWeight: 600 } : undefined}>{e.groups} 组</text>
          {on && <text x={X(i) + 10} y={b + 14} style={{ fill: '#171b20', fontWeight: 600 }}>{e.exact ? risk(hi(e)) : `≤ ${risk(hi(e), 2, 1)}`}</text>}
          {e.groups === cur.groups - 1 && <text x={X(i) + 10} y={a - 6} style={{ fill: '#171b20', fontWeight: 600 }}>{e.exact ? risk(lo(e)) : `≥ ${risk(lo(e), 2, -1)}`}</text>}
        </g>; })}
        <text x={6} y={11} className="xs">全程出现过短缺的概率（对数刻度）</text>
      </svg>
      <table className="wb-t"><thead><tr><th>每域配置</th><th>全群备卡</th><th>全程无短缺的概率</th><th>{goal(u.target)} 目标</th></tr></thead><tbody>
        {ladder.map((e) => <tr key={e.groups} className={e.groups === cur.groups ? 'on' : ''}><td>{e.groups} 组 / {e.groups * u.group} 张</td><td>{fmtN(e.domains * e.groups * u.group)}</td><td>{range(e)}</td><td>{verdict(e, u.target)}</td></tr>)}
      </tbody></table>
      <h4>备份域划多大</h4>
      <table className="wb-t"><thead><tr><th>备份域</th><th>域数</th><th>每域</th><th>全群备卡</th><th>备卡 / 主卡</th><th></th></tr></thead><tbody>
        {byDomain.map(({ k, name, r }) => <tr key={k} className={`pick${k === u.domain ? ' on' : ''}`} onClick={() => set({ domain: k })} title="点一下切到这一档">
          <td>{fmtN(k)} 卡<span className="sub">{name}</span></td><td>{fmtN(r.domains)}</td><td>{r.groups} 组 / {r.domainSpares} 张{!r.proven && <span className="sub">保守值，少一组无法判定</span>}</td><td>{fmtN(r.totalSpares)}</td><td>{(100 * r.ratio).toFixed(2)}%</td>
          <td className="barcell"><i className="wb-bar" style={{ width: `${(100 * r.totalSpares) / maxTotal}%` }} /></td></tr>)}
      </tbody></table>
      <h4>改一个因素能省多少</h4>
      <table className="wb-t"><thead><tr><th>只改这一项</th><th>每个备份池</th><th>全群备卡</th><th>较当前</th></tr></thead><tbody>
        <tr className="on"><td>当前</td><td>{cur.groups} 组 × {u.group} 张</td><td>{fmtN(cur.totalSpares)}</td><td>—</td></tr>
        {what.map((x) => <tr key={x.name}><td>{x.name}{x.note && <span className="sub">{x.note}</span>}</td><td>{x.r.groups} 组 × {x.q.group} 张</td><td>{fmtN(x.r.totalSpares)}</td><td>{cur.totalSpares ? `${x.r.totalSpares <= cur.totalSpares ? '−' : '+'}${(100 * Math.abs(1 - x.r.totalSpares / cur.totalSpares)).toFixed(1)}%` : '—'}</td></tr>)}
      </tbody></table>
      <h4>放回训练产出里看</h4>
      <div className="wb-cards">
        <div><b>任务中断间隔</b><em>{secs(gp.now.jobMtbfH * 3600)}</em><span>同步训练，任何一张在用的卡故障都回到最近的检查点</span></div>
        <div><b>检查点效率</b><em>{pct(gp.now.ckptEff, 1)}</em><span>其余 {pct(1 - gp.now.ckptEff, 1)} 花在保存、检测、重启和重算上</span></div>
        <div><b>有效训练时间占比</b><em>{pct(gp.now.cett, 1)}</em><span>在用 {pct(gp.now.workShare)} × 不阻塞 {prob(1 - gp.now.blocked)}{gp.now.shrinkLoss > 0 ? ` × 不降配 ${prob(1 - gp.now.shrinkLoss)}` : ''} × 检查点 {pct(gp.now.ckptEff, 1)}</span></div>
        <div><b>每卡产出最高</b><em>{gp.opt.groups} 组</em><span>{gp.opt.groups === cur.groups ? '和按无短缺目标配的一样' : `按无短缺目标是 ${cur.groups} 组；差的 ${Math.abs(cur.groups - gp.opt.groups)} 组换来的是"全程一次都不短缺"`}</span></div>
      </div>
      <table className="wb-t"><thead><tr><th>每域配置</th><th>全程无短缺的概率</th><th>一年里等备卡</th><th>备卡 / 物理卡</th><th>有效训练时间占比</th><th>有效产出（等效卡）</th><th>每张物理卡的产出</th></tr></thead><tbody>
        {gp.rungs.map(({ e, r }) => <tr key={e.groups} className={e.groups === cur.groups ? 'on' : ''}><td>{e.groups} 组 / {e.groups * u.group} 张{e.groups === gp.opt.groups && <span className="sub">每卡产出最高</span>}{e.groups === cur.groups && <span className="sub">按无短缺目标</span>}</td>
          <td>{range(e)}</td><td>{u.onShort === 'shrink' ? '不等，降配' : perYear(r.blocked)}</td><td>{pct(1 - r.workShare)}</td><td>{pct(r.cett, 3)}</td><td>{fmtN(r.goodput)}</td><td>{delta(r.perCard, gp.now.perCard)}</td></tr>)}
      </tbody></table>
      <h4>换一种倒换方式</h4>
      <table className="wb-t"><thead><tr><th>倒换方式</th><th>物理卡</th><th>一年里等备卡</th><th>降配平均少用</th><th>有效训练时间占比</th><th>有效产出（等效卡）</th><th>每张物理卡的产出</th></tr></thead><tbody>
        {gp.modes.map((x, i) => <tr key={x.name} className={i === 0 ? 'on' : ''}><td>{x.name}{x.note && <span className="sub">{x.note}</span>}</td><td>{fmtN(x.r.totalCards)}</td><td>{perYear(x.r.blocked)}</td><td>{x.r.shrinkLoss > 0 ? pct(x.r.shrinkLoss, x.r.shrinkLoss < 0.0001 ? 5 : 3) : '—'}</td><td>{pct(x.r.cett, 3)}</td><td>{fmtN(x.r.goodput)}</td><td>{i ? delta(x.r.perCard, gp.now.perCard) : '—'}</td></tr>)}
      </tbody></table>
      <h4>恢复链条各改一项</h4>
      <table className="wb-t"><thead><tr><th>只改这一项</th><th>任务中断间隔</th><th>检查点效率</th><th>有效训练时间占比</th><th>有效产出（等效卡）</th><th>较当前</th></tr></thead><tbody>
        <tr className="on"><td>当前</td><td>{secs(gp.now.jobMtbfH * 3600)}</td><td>{pct(gp.now.ckptEff)}</td><td>{pct(gp.now.cett, 3)}</td><td>{fmtN(gp.now.goodput)}</td><td>—</td></tr>
        {gp.chain.map((x) => <tr key={x.name}><td>{x.name}</td><td>{secs(x.r.jobMtbfH * 3600)}</td><td>{pct(x.r.ckptEff)}</td><td>{pct(x.r.cett, 3)}</td><td>{fmtN(x.r.goodput)}</td><td>{delta(x.r.goodput, gp.now.goodput)}</td></tr>)}
      </tbody></table>
      <p className="hint">有效产出 = 物理卡数 × 有效训练时间占比 × 速度系数（这里两个速度系数都取 1）。有效训练时间占比 = 在用卡占比 ×（1 − 阻塞时间占比）×（1 − 降配损失）× 检查点效率。任务按同步训练算：跨全群，任何一张在用的卡故障都让整个任务回到最近的检查点。降配损失按"每个没顶上的故障各少用一份"算，同一个并行组里同时坏两处只该算一次，所以略偏保守。备卡回收等待加在每次故障的重启时间上。</p>
      <details className="wb-fold"><summary>对照：同一套算法复算论文的 NVL72 配置</summary>
        <table className="wb-t"><thead><tr><th>块 / 块内备用</th><th>在用卡</th><th>块内备用</th><th>备用块（复算 / 论文）</th><th>CETT（复算 / 论文）</th><th>硬件</th><th>模型</th><th>有效产出（复算 / 论文）</th></tr></thead><tbody>
          {paper.map(({ row, r }) => <tr key={r.name}><td>{row.block} 卡一块{row.intra ? `，留 ${row.intra} 卡` : '，不留'}<span className="sub">每区 {r.workingBlocks} 块在用，{r.spareBlocks} 块备用{r.strandedBlocks ? `，${r.strandedBlocks} 块因放置约束闲置` : ''}</span></td><td>{row.block - row.intra}</td><td>{pct(r.intraShare, 1)}</td><td>{pct(r.interShare, 1)} / {row.paper.inter.toFixed(1)}%</td><td>{pct(r.cett, 2)} / {row.paper.cett.toFixed(1)}%</td><td>{row.tpsHw.toFixed(3)}</td><td>{row.tpsModel.toFixed(2)}×</td><td>{fmtN(r.goodput)} / {fmtN(row.paper.goodput)}</td></tr>)}
        </tbody></table>
        <p className="hint">Meta 的生产配置（MLSys 2026）：4 个区、每区 256 个机柜、每柜 72 卡；托盘 MTBF 20,000 小时，机柜级 10,000 小时，修复 24 小时；检查点 250 秒一次，检测 60 秒，重启 6 分钟。它的块是机柜或把机柜切成两块、四块，单元是 2 卡的托盘；我们的块是备份域，单元是 8 卡节点。同一套算法换一组组网参数就能算。论文全文没有读到，公式按幻灯片公开的参数和结果反推；放置约束（28 个机柜当量）是反推出来的。</p>
      </details>
      <p className="hint">这是解析模型：单卡故障独立、按泊松到达；一次故障占用一个备份组，固定时间后整组归还，维修可以并行；每个域配置相同、不跨域借卡。保障时间等于占用时间时结果是精确值，更长时给的是严格的上下界（不是仿真置信区间）。组数只能取整数，所以缩短维修、降低故障率的收益是一级一级的，不能按比例折算；各行收益也不能相加。</p>
      <p className="hint">没有算进来的：互联柜、供电、冷却这类让整个域同时失效的故障；备卡自身故障或没通过准入；亲和性碎片（空闲卡凑不成合格的组）；激活和状态恢复来不及。整域失效只算进"放回训练产出里看"的几张表（左边"整域故障"选了才算），不影响上面的库存概率；事件仿真里的热备超节点应对的也是整域失效，和单卡故障的卡级备份不能互相替代。推导和核对见《备份卡策略分析报告》。</p>
    </main>
  </div>;
}
