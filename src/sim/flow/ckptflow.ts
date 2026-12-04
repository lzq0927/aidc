// 检查点分层保存 / 回滚加载的流量仿真：
//   保存：NPU 片上内存 → 缓冲（Host 内存 / 内存池，可选副本）→ 落盘（本地 SSD / 远端存储）
//   加载：来源（远端存储 / 本地 SSD / 内存池里留的一份）→ Host 内存 → NPU 片上内存
// 纯函数，不依赖渲染。给定组网形态、任务和各级带宽，逐步推进，输出全过程的曲线和每个节点的状态快照。
// 组网和官方带宽取自 atlas950.js；官方没有给的数（Host 内存写入带宽、SSD 带宽、存储后端带宽、固定耗时）是可调参数，默认值的依据写在 PARAMS 里。
import { T } from '../../model/atlas950.ts';
import { topology, type FailedSet } from '../../model/profile.ts';
import { ATLAS950, variant } from '../../data/profiles.ts';

const GBS = (gbps: number) => gbps / 8;   // Gbps → GB/s

/** 一组参数取值。带宽 GB/s，容量 GB（检查点总大小是 TB），时间秒。 */
export interface Params {
  cabs: number; nic: number; icabUp: number;
  size: number; skew: number; interval: number;
  buffer: 'none' | 'node' | 'cab' | 'sn'; bufCap: number; target: 'ssd' | 'biz' | 'param';
  replica: 'none' | 'cab' | 'sn'; faultAt: number; faultScope: 'node' | 'cab';
  source: 'biz' | 'param' | 'ssd' | 'mem'; fixed: number;
  where?: 'same' | 'other';    // 在哪里恢复：原超节点，或倒换到热备超节点（F5）。不写按原超节点
  hostBw: number; ssdBw: number; backend: number;
  bgRate: number;              // 别的流量占用的存储后端带宽（例如存储重构），GB/s
  failed?: FailedSet;          // 网络失效集合；给了就按它算出柜带宽和参数面出口，不再用 icabUp
}
/** 界面上一个参数的定义。m = 只在哪个场景出现；tag = 来源；why = 取值依据。 */
export interface ParamDef {
  g: string; id: keyof Params; name: string; v: number | string; m?: 'save' | 'load';
  opts?: [number | string, string][]; min?: number; max?: number; step?: number; unit?: string;
  tag: '官方' | '推算' | '假设' | 'ReMAP'; why: string;
}
/** 全过程的时间序列和每个采样点上各节点的快照。 */
export interface Series {
  t: number[]; write: number[]; drain: number[]; occ: number[]; done: number[]; writing: number[]; waiting: number[]; persisted: number[]; cross: number[];
  snaps: { occ: Float32Array; rem: Float32Array; done: Uint8Array }[];
}
const newSeries = (): Series => ({ t: [], write: [], drain: [], occ: [], done: [], writing: [], waiting: [], persisted: [], cross: [], snaps: [] });
const top = (o: Record<string, number>) => Object.entries(o).sort((a, b) => b[1] - a[1])[0][0];

// 参数定义：m = 只在哪个场景出现（save 保存 / load 回滚加载），不写就是两边都用
export const PARAMS: ParamDef[] = [
  { g: '组网形态', id: 'cabs', name: '计算柜数', v: 16, opts: [[1, '1 柜 · 64 卡'], [4, '4 柜 · 256 卡'], [8, '8 柜 · 512 卡'], [16, '16 柜 · 1024 卡']], tag: '官方', why: '官方支持 64 / 256 / 512 / 1024 卡，按柜扩展' },
  { g: '组网形态', id: 'nic', name: '每块 IO 转换刀片的 UB 网卡', v: 8, opts: [[8, '8 张'], [16, '16 张']], tag: '官方', why: '官方可选 8 或 16 张；决定参数面出口带宽' },
  { g: '组网形态', id: 'icabUp', name: '在线互联柜', v: 4, opts: [[4, '4 / 4'], [3, '3 / 4'], [2, '2 / 4'], [1, '1 / 4']], tag: '官方', why: '每个互联柜承载 2 个平面；只影响跨柜的内存池借用和跨柜副本' },
  { g: '任务', id: 'size', name: '检查点总大小', v: 10, min: 1, max: 200, step: 1, unit: 'TB', tag: '假设', why: '模型参数加优化器状态，按任务设定' },
  { g: '任务', id: 'skew', name: '各节点大小不均', v: 25, min: 0, max: 60, step: 5, unit: '%', tag: '假设', why: '各节点要保存的数据量上下浮动的幅度' },
  { g: '任务', id: 'interval', name: '保存间隔', v: 600, min: 60, max: 1800, step: 60, unit: '秒', tag: 'ReMAP', why: 'ReMAP 基线 10 分钟，优化后 2 分钟' },
  { g: '保存位置', m: 'save', id: 'buffer', name: '缓冲位置', v: 'node', opts: [['none', '不缓冲，直接落盘'], ['node', '本节点 Host 内存'], ['cab', '本柜内存池'], ['sn', '超节点内存池']], tag: '假设', why: '内存池依靠灵衢的全局内存统一编址；池的范围决定谁能借用谁的内存' },
  { g: '保存位置', m: 'save', id: 'bufCap', name: '每节点可用作缓冲的内存', v: 128, min: 16, max: 2304, step: 16, unit: 'GB', tag: '官方', why: '上限按每节点 24 条 × 96 GB = 2304 GB' },
  { g: '保存位置', m: 'save', id: 'target', name: '落盘位置', v: 'biz', opts: [['ssd', '本地 SSD'], ['biz', '远端存储 · 走业务面'], ['param', '远端存储 · 走参数面']], tag: '官方', why: '业务面每节点 2 × 25GE；参数面每柜出口 = IO 转换刀片 × 网卡数 × 800G' },
  { g: '可靠性', m: 'save', id: 'replica', name: '内存副本', v: 'none', opts: [['none', '不做'], ['cab', '同柜另一个节点再放一份'], ['sn', '另一个计算柜再放一份']], tag: '假设', why: '写缓冲的同时在别处再放一份，落盘之前掉电也不丢；代价是缓冲容量和内存写入带宽各分一半，跨柜副本还要占出柜带宽' },
  { g: '可靠性', m: 'save', id: 'faultAt', name: '保存过程中掉电', v: 0, min: 0, max: 100, step: 5, unit: '%', tag: '假设', why: '掉电发生在"开始保存到全部落盘"这段时间的百分之几处；0 表示不注入。掉电的位置是网格里选中的节点' },
  { g: '可靠性', m: 'save', id: 'faultScope', name: '掉电范围', v: 'node', opts: [['node', '选中的节点'], ['cab', '选中节点所在的整柜']], tag: '假设', why: '掉电范围内，Host 内存里还没落盘的数据全部丢失' },
  { g: '回滚加载', m: 'load', id: 'where', name: '在哪里恢复', v: 'same', opts: [['same', '原超节点'], ['other', '倒换到热备超节点']], tag: '假设', why: '倒换到热备超节点时，那边没有本地 SSD 和内存池里的那份，只能从远端存储加载；组网图上标的失效是原超节点的，不影响热备超节点' },
  { g: '回滚加载', m: 'load', id: 'source', name: '从哪里加载', v: 'biz', opts: [['biz', '远端存储 · 走业务面'], ['param', '远端存储 · 走参数面'], ['ssd', '本地 SSD'], ['mem', '内存池里留的一份']], tag: '假设', why: '本地 SSD 和内存池里的那份只有原节点还在时才可用；倒换到别的超节点只能从远端存储加载' },
  { g: '回滚加载', m: 'load', id: 'fixed', name: '加载以外的固定耗时', v: 240, min: 0, max: 600, step: 10, unit: '秒', tag: '假设', why: '进程拉起、通信建链、图编译等，官方未给。默认 240 秒，是为了让默认场景合计接近 ReMAP 取的 5 分钟' },
  { g: '带宽', id: 'hostBw', name: 'Host 内存读写带宽 / 节点', v: 600, min: 50, max: 1200, step: 50, unit: 'GB/s', tag: '推算', why: '2 个 CPU × 12 通道 × DDR5-6400 理论约 1200 GB/s，取一半' },
  { g: '带宽', id: 'ssdBw', name: 'SSD 读写带宽 / 节点', v: 12, min: 2, max: 40, step: 1, unit: 'GB/s', tag: '假设', why: '每节点 4 块盘（由整机 512 块推算）× 每块约 3 GB/s' },
  { g: '带宽', id: 'backend', name: '存储后端总带宽', v: 400, min: 50, max: 2000, step: 50, unit: 'GB/s', tag: '假设', why: '远端存储集群能承受的总读写速率，官方未给' },
  { g: '带宽', id: 'bgRate', name: '存储重构占用的后端带宽', v: 0, min: 0, max: 400, step: 25, unit: 'GB/s', tag: '假设', why: '一个存储柜离线后纠删码重构，会和检查点落盘、加载争存储后端的带宽；0 表示没有重构' },
];
export const defaults = (): Params => Object.fromEntries(PARAMS.map((p) => [p.id, p.v])) as unknown as Params;
/** 当前参数对应的超节点形态。 */
export const profileOf = (p: Params) => variant(ATLAS950, { cabinets: p.cabs, nics: p.nic === 16 ? 16 : 8 });

const linkOf = (p: Params, where: string) => (where === 'ssd' ? p.ssdBw : where === 'biz' ? GBS(2 * 25) : where === 'param' ? GBS(T.ios * p.nic * T.portGbps) / T.nodes : Infinity);

// 各段链路的能力（GB/s）
export function caps(p: Params) {
  const nodes = p.cabs * T.nodes, rep = p.buffer !== 'none' && p.replica !== 'none';
  // 失效以后：出柜带宽取最紧的那个柜，参数面出口取最紧的那个柜的每节点值
  const net = p.failed ? topology(profileOf(p)).capacity(p.failed) : null;
  const paramNode = net ? Math.min(...net.paramPerNode) : null, backend = Math.max(p.backend * 0.05, p.backend - p.bgRate);
  const link = (where: string) => (where === 'param' && paramNode != null ? paramNode : linkOf(p, where));
  // 倒换到热备超节点：本地的两份用不上，改走业务面；那边的网络是完好的
  const cross = p.where === 'other', loadSource = cross && (p.source === 'ssd' || p.source === 'mem') ? 'biz' : p.source;
  return {
    nodes, npus: nodes * T.npuPerNode, rep,
    npuUb: 840,                                              // 每张 NPU 的灵衢带宽（单向），官方 1.68 TB/s 双向
    hostFull: p.hostBw,                                      // 每节点 Host 内存带宽（加载时全部可用）
    hostNode: p.hostBw / (rep ? 2 : 1),                      // 每节点 Host 内存能接住的写入（做副本时要分一半给别人的副本）
    drainNode: link(p.target),                               // 每节点落盘链路
    backend: p.target === 'ssd' ? Infinity : backend,        // 远端存储后端（扣掉重构占用）
    cabUp: net ? Math.min(...net.cabinetUp) : GBS(T.sfus * T.planesPerSfu * T.pics * T.picPorts * T.portGbps) * (p.icabUp / T.icabs),   // 每柜出柜带宽（单向）
    bufNode: p.buffer === 'none' ? 0 : p.bufCap / (rep ? 2 : 1),
    cross, loadSource,
    loadNode: cross ? linkOf(p, loadSource) : link(loadSource), loadBackend: loadSource === 'biz' || loadSource === 'param' ? backend : Infinity,
  };
}

// 可复现的伪随机
const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
// 每个节点要保存的数据量：总量按节点分摊，再按"不均"上下浮动，最后归一（保存和加载用同一组）
function shards(p: Params, N: number, rand: () => number) {
  const raw = Array.from({ length: N }, () => 1 + (p.skew / 100) * (rand() * 2 - 1)), sum = raw.reduce((a, b) => a + b, 0);
  return raw.map((r) => (p.size * 1000 * r) / sum);
}

// ---------- 保存 ----------
export function simulate(p: Params, seed = 7) {
  const C = caps(p), N = C.nodes, U = T.npuPerNode, rand = rng(seed);
  const direct = p.buffer === 'none', repSn = C.rep && p.replica === 'sn';
  const need = shards(p, N, rand);
  const rem = new Float64Array(N * U), jit = new Float64Array(N * U);
  for (let n = 0; n < N; n++) {
    let s = 0; for (let u = 0; u < U; u++) { const i = n * U + u; rem[i] = 0.9 + 0.2 * rand(); jit[i] = 0.85 + 0.3 * rand(); s += rem[i]; }
    for (let u = 0; u < U; u++) rem[n * U + u] *= need[n] / s;
  }
  const total = p.size * 1000;
  let stuck = 0;
  // 池的分组：谁和谁共用缓冲容量
  const groupOf = (n: number) => (p.buffer === 'sn' ? 0 : p.buffer === 'cab' ? Math.floor(n / T.nodes) : n);
  const G = p.buffer === 'sn' ? 1 : p.buffer === 'cab' ? p.cabs : N;
  const occ = new Float64Array(N), gOcc = new Float64Array(G), gCap = new Float64Array(G), gWant = new Float64Array(G), gDrain = new Float64Array(G), gF = new Float64Array(G);
  for (let n = 0; n < N; n++) gCap[groupOf(n)] += C.bufNode;
  // 每张 NPU 的写入速率：受灵衢带宽、Host 内存写入带宽限制；跨柜副本还受出柜带宽限制
  const perNpu = Math.min(C.npuUb, C.hostNode / U, repSn ? C.cabUp / (T.nodes * U) : Infinity);
  // 时间步：写入阶段很短、排空阶段很长，步长随时间放大，保证两段都有足够的点
  const tWrite = Math.max(...need) / Math.min(perNpu * U, direct ? C.drainNode : Infinity), tDrain = total / Math.min(N * C.drainNode, C.backend);
  const dt0 = Math.max(1e-5, Math.min(tWrite, tDrain) / 250);
  const S = newSeries();
  let t = 0, persisted = 0, tBlock: number | null = null, tDurable: number | null = null, backP = false, peak = 0; const limWrite = { host: 0, buf: 0, link: 0 }, limDrain = { link: 0, backend: 0 };
  const inflow = new Float64Array(N), cabOcc = new Float64Array(p.cabs), cabWant = new Float64Array(p.cabs);
  const snap = (wr: number, dr: number, cross: number, nWriting: number, nWaiting: number, nDone: number) => {
    S.t.push(t); S.write.push(wr); S.drain.push(dr); S.occ.push(occ.reduce((a, b) => a + b, 0)); S.done.push(nDone); S.writing.push(nWriting); S.waiting.push(nWaiting); S.persisted.push(persisted); S.cross.push(cross);
    const o = new Float32Array(N), r = new Float32Array(N), m = new Uint8Array(N);
    for (let n = 0; n < N; n++) { o[n] = occ[n]; let rr = 0, mask = 0; for (let u = 0; u < U; u++) { const x = rem[n * U + u]; rr += x; if (x <= 1e-9) mask |= 1 << u; } r[n] = rr; m[n] = mask; }
    S.snaps.push({ occ: o, rem: r, done: m });
  };
  snap(0, 0, 0, 0, 0, 0);
  for (let step = 0; step < 60000; step++) {
    const dt = Math.max(dt0, t / 300);
    // 1) 每张 NPU 想写多少
    gWant.fill(0); gDrain.fill(0); cabWant.fill(0); cabOcc.fill(0); inflow.fill(0);
    for (let n = 0; n < N; n++) {
      let w = 0; for (let u = 0; u < U; u++) { const i = n * U + u; if (rem[i] > 1e-9) w += Math.min(rem[i], perNpu * jit[i] * dt); }
      inflow[n] = w; gWant[groupOf(n)] += w; cabWant[Math.floor(n / T.nodes)] += w; cabOcc[Math.floor(n / T.nodes)] += occ[n];
    }
    // 2) 这一步能排出多少：有数据要排的组才占用落盘链路；合计超过存储后端总带宽时按比例压低
    for (let g = 0; g < G; g++) gOcc[g] = 0;
    for (let n = 0; n < N; n++) gOcc[groupOf(n)] += occ[n];
    let raw = 0;
    for (let n = 0; n < N; n++) { const g = groupOf(n); if (gOcc[g] + gWant[g] > 1e-9) { gDrain[g] += C.drainNode * dt; raw += C.drainNode * dt; } }
    const scaleB = raw > 0 ? Math.min(1, (C.backend * dt) / raw) : 1;
    for (let g = 0; g < G; g++) gDrain[g] *= scaleB;
    // 3) 反压：缓冲满了，写入只能按排空的速度进；超节点内存池跨柜借用还受出柜带宽限制
    for (let g = 0; g < G; g++) gF[g] = gWant[g] > 0 ? Math.min(1, (Math.max(0, gCap[g] - gOcc[g]) + gDrain[g]) / gWant[g]) : 1;
    let cross = 0, wr = 0;
    for (let n = 0; n < N; n++) {
      let f = gF[groupOf(n)];
      if (p.buffer === 'sn') {
        const c = Math.floor(n / T.nodes), capC = C.bufNode * T.nodes, local = Math.max(0, capC - cabOcc[c]) + C.drainNode * T.nodes * dt * scaleB;
        if (cabWant[c] > local) { f = Math.min(f, (local + C.cabUp * dt) / cabWant[c]); cross += Math.min(cabWant[c] * f - local, C.cabUp * dt) / T.nodes; }
      }
      if (f < 0.999 && inflow[n] > 0) { if (!direct) backP = true; limWrite[direct ? 'link' : 'buf'] += inflow[n]; } else limWrite.host += inflow[n];
      let got = 0;
      for (let u = 0; u < U; u++) { const i = n * U + u; if (rem[i] > 1e-9) { const x = Math.min(rem[i], perNpu * jit[i] * dt) * f; rem[i] -= x; got += x; } }
      occ[n] += got; wr += got;
    }
    if (repSn) cross = wr;   // 跨柜副本：每写一份就有一份流量出柜
    // 4) 排空：按组分配落盘能力（池里的数据可以由组内任何节点的链路排出）
    let dr = 0;
    for (let g = 0; g < G; g++) gOcc[g] = 0;
    for (let n = 0; n < N; n++) gOcc[groupOf(n)] += occ[n];
    for (let n = 0; n < N; n++) { const g = groupOf(n); if (gOcc[g] <= 0) continue; const d = Math.min(occ[n], (gDrain[g] * occ[n]) / gOcc[g]); occ[n] -= d; dr += d; }
    persisted += dr;
    if (dr > 0) limDrain[scaleB < 1 ? 'backend' : 'link'] += dr;
    t += dt;
    let nDone = 0, nWriting = 0, nWaiting = 0;
    for (let n = 0; n < N; n++) { const f = gF[groupOf(n)]; for (let u = 0; u < U; u++) { const x = rem[n * U + u]; if (x <= 1e-9) nDone++; else if (f < 0.5) nWaiting++; else nWriting++; } }
    peak = Math.max(peak, occ.reduce((a, b) => a + b, 0));
    if (tBlock == null && nDone === N * U) tBlock = t;
    snap(wr / dt, dr / dt, cross / dt, nWriting, nWaiting, nDone);
    if (tBlock != null && total - persisted < total * 1e-6) { tDurable = t; break; }
    // 连续多步既写不进也排不出：链路走不通（例如这个柜的参数面出口全部失效），不再往下算
    if (wr <= 0 && dr <= 0) { if (++stuck > 40) break; } else stuck = 0;
  }
  // 没有走完的记为无穷大
  const block = tBlock ?? Infinity, durable = tDurable ?? Infinity;
  return { mode: 'save' as const, p, C, S, total, need, groupOf, cap: N * C.bufNode, peak, backP, tBlock: block, tDurable: durable,
    writeLimit: direct ? 'link' : repSn && perNpu < C.hostNode / U ? 'up' : top(limWrite), drainLimit: top(limDrain),
    overhead: Number.isFinite(block) ? block / (p.interval + block) : 1, fits: durable < p.interval };
}

// ---------- 保存过程中掉电：这份检查点还能不能用 ----------
// node = 掉电位置（节点序号）。返回 null 表示没有注入。
export type SaveResult = ReturnType<typeof simulate>;
export type LoadResult = ReturnType<typeof simulateLoad>;
export function faultOutcome(R: SaveResult, node: number) {
  const p = R.p; if (!p.faultAt) return null;
  const at = (p.faultAt / 100) * R.tDurable, S = R.S, N = R.C.nodes;
  let k = 0; while (k < S.t.length - 1 && S.t[k + 1] <= at) k++;
  const cab = Math.floor(node / T.nodes), failed = p.faultScope === 'cab' ? Array.from({ length: T.nodes }, (_, i) => cab * T.nodes + i) : [node];
  const writing = at < R.tBlock, sn = S.snaps[k];
  // 掉电范围里还没落盘的数据：本节点缓冲就是这些节点自己的占用；内存池里的数据摊在池内所有节点上，按节点数比例丢
  let lost = 0;
  if (p.buffer === 'node') for (const n of failed) lost += sn.occ[n];
  else if (p.buffer !== 'none') {
    const size: Record<number, number> = {}, occ: Record<number, number> = {}, hit: Record<number, number> = {};
    for (let n = 0; n < N; n++) { const g = R.groupOf(n); size[g] = (size[g] || 0) + 1; occ[g] = (occ[g] || 0) + sn.occ[n]; }
    for (const n of failed) { const g = R.groupOf(n); hit[g] = (hit[g] || 0) + 1; }
    for (const g in hit) lost += (occ[g] * hit[g]) / size[g];
  }
  const prot = R.C.rep && (p.replica === 'sn' || p.faultScope === 'node');   // 副本在掉电范围之外
  const usable = !writing && (lost <= R.total * 1e-6 || prot);
  return { at, k, failed, writing, lost, prot, usable, rework: usable ? at : p.interval + at };
}
// 平均要重算多久：掉电均匀落在一个保存周期里。落在"这份还不能用"的窗口里要多退一个周期。
export function avgRework(R: SaveResult, scope: 'node' | 'cab' = 'node') {
  const p = R.p, prot = R.C.rep && (p.replica === 'sn' || scope === 'node');
  const until = p.buffer === 'none' || prot ? R.tBlock : R.tDurable;
  if (!Number.isFinite(until)) return { win: Infinity, avg: Infinity };   // 落盘走不通：得不到可用的检查点
  const win = Math.min(p.interval, until);
  return { win, avg: p.interval / 2 + win };
}

// ---------- 回滚加载 ----------
export function simulateLoad(p: Params, seed = 7) {
  const C = caps(p), N = C.nodes, U = T.npuPerNode, rand = rng(seed), need = shards(p, N, rand), total = p.size * 1000;
  const rem = Float64Array.from(need), jit = Array.from({ length: N }, () => 0.9 + 0.2 * rand());
  const rate = Math.min(C.loadNode, C.hostFull, C.npuUb * U), tEst = Math.max(...need) / Math.min(rate, C.loadBackend / N);
  const dt0 = Math.max(1e-5, tEst / 400);
  const S = newSeries();
  let t = 0, loaded = 0; const lim = { link: 0, backend: 0, host: 0 };
  const snap = (r: number) => {
    let nDone = 0; const o = new Float32Array(N), rr = new Float32Array(N), m = new Uint8Array(N);
    for (let n = 0; n < N; n++) { rr[n] = rem[n]; const k = rem[n] <= 1e-9 ? U : Math.floor((1 - rem[n] / need[n]) * U); m[n] = (1 << k) - 1; nDone += k; }
    S.t.push(t); S.write.push(r); S.drain.push(r); S.occ.push(0); S.done.push(nDone); S.writing.push(N * U - nDone); S.waiting.push(0); S.persisted.push(loaded); S.cross.push(0); S.snaps.push({ occ: o, rem: rr, done: m });
  };
  snap(0);
  for (let step = 0; step < 60000 && total - loaded > total * 1e-6; step++) {
    const dt = Math.max(dt0, t / 300);
    let active = 0; for (let n = 0; n < N; n++) if (rem[n] > 1e-9) active++;
    const scaleB = Number.isFinite(C.loadBackend) ? Math.min(1, C.loadBackend / (active * C.loadNode)) : 1;
    let got = 0;
    for (let n = 0; n < N; n++) if (rem[n] > 1e-9) { const x = Math.min(rem[n], Math.min(C.loadNode * scaleB, C.hostFull) * jit[n] * dt); rem[n] -= x; got += x; }
    lim[C.hostFull < C.loadNode * scaleB ? 'host' : scaleB < 1 ? 'backend' : 'link'] += got;
    loaded += got; t += dt; snap(got / dt);
  }
  return { mode: 'load' as const, p, C, S, total, need, cap: 0, peak: 0, backP: false, tBlock: t, tDurable: t, loadLimit: top(lim), restore: p.fixed + t };
}
