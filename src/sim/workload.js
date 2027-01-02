// 业务层：训练任务 / 推理服务的过程模型，以及"硬件故障 → 业务影响 → 恢复阶梯"的传播。
// 语义与 ReMAP 的离散事件引擎一致（references/expert-review-2026-10-09/engine.cjs）：
//   训练进度 step、最近检查点 ckptStep、最近的干净检查点 cleanStep、静默污染 dirty、亚健康掉队（全任务等最慢的 rank）、
//   弹性恢复后的局部容量损失、恢复阶梯 重执行 → 进程重调度 → 弹性恢复 → CKPT 回滚 → 人工。
// 不同点：这里是过程仿真——故障打在具体的 AICore / NPU / 节点 / 机柜上，每一级恢复是否成功由机制库的成功率现场抽样，
// 没有预设结局；关掉某个机制再注入同一故障，会走出不同的路径。
// 这些方法混入 Sim（见 sim.js 末尾）。
import { MODE, MECH, tDemo, fmtReal } from '../data/catalog.ts';
import { zoneName } from './layout.js';
import { simulate as flowSave, simulateLoad as flowLoad, defaults as flowDefaults } from './flow/ckptflow.ts';
import { derive } from '../model/profile.ts';
import { clusterFreq, npuSeries, dropStats } from './cluster.ts';
import { ATLAS950 } from '../data/profiles.ts';

export const NODES_PER_SN = derive(ATLAS950).nodes;   // 16 柜 × 8 节点 = 128；一个节点（8 NPU）是训练的一个 DP 域 / 推理的一组副本
export const CORES_PER_NPU = 36;          // 每个 NPU（昇腾 950DT）的 AI 子系统数：2 个 AI Die × 18，每个含 1 个 Cube Core + 2 个 Vector Core
const STEP_RATE = 1;                      // 满速时每秒完成的 step 数：千卡规模的大模型训练一个 step 在 1 秒量级（假设）
export const STEP_SEC = 1 / STEP_RATE;    // 正常时一个 step 的耗时，秒
// 检查点参数全部取自机制库（ReMAP）：保存间隔 10 分钟、每次保存阻塞 4 秒、恢复（加载）5 分钟；CKPT 回滚优化后是 2 分钟 / 0.1 秒 / 5 分钟。
// 保存间隔 every、每次保存的阻塞 block、加载时间 restore，都是真实秒数
const ckOf = (every, block, restore) => ({ every: tDemo(every), block: (tDemo(every) * block) / every, restore: tDemo(restore), real: { every, block, restore } });
const CKPT = () => ckOf(MECH['C-CKPT'].real, MECH['C-CKPT'].block, MECH['R-CKPT'].real);
const CKPT_FAST = () => ckOf(MECH['C-FAST'].real, MECH['C-FAST'].block, MECH['C-FAST'].restore);
// 检查点分层保存：阻塞、落盘、加载的时间由流量仿真算（默认参数：10 TB、Host 内存缓冲、落盘走业务面）。固定耗时取 270 秒，使默认场景合计约 5 分钟
export const TIER_FIXED = 270;
let FLOW = null;
export const flowTimes = () => (FLOW ||= (() => { const p = { ...flowDefaults(), fixed: TIER_FIXED }, s = flowSave(p), l = flowLoad(p); return { block: s.tBlock, durable: s.tDurable, load: l.tBlock, restore: l.restore }; })());
// 回滚：回到最近一次周期保存的进度。故障落在保存周期的哪个位置是随机的（平均在半个间隔处），仿真按这个任务实际的保存时刻算；
// 加载检查点之后要把上次保存以来的进度重算一遍，重算完才算恢复。r = ckptRollback() 的返回值
const mins = (sec) => fmtReal(Math.max(10, Math.round(sec / 10) * 10));
const ckptWords = (ck, r) => `检查点每 ${fmtReal(ck.real.every)}保存一次，上一次是约 ${mins(r.ago)}前保存的。`
  + (r.lost > 0 ? `重新拉起全部 rank、建立通信、读回检查点共 ${fmtReal(ck.real.restore)}，再把这段进度重算一遍约 ${mins(r.redo)}，训练一共受影响约 ${mins(ck.real.restore + r.redo)}` : `重新拉起全部 rank、建立通信、读回检查点共 ${fmtReal(ck.real.restore)}，没有要重算的进度`);
// 回滚丢掉的 step 数折成真实时间（一个保存间隔内按线性折算）
const lostText = (lost, ck) => (lost > 0 ? `丢失 ${lost} step（约 ${fmtReal(Math.max(10, Math.round(((lost / STEP_RATE / ck.every) * ck.real.every) / 10) * 10))}的训练进度）` : '不丢进度');
// 整个超节点为什么不可用
const lossWhy = (_pod, sn) => (sn.feeds === 0 ? `超节点 ${sn.id} 整个掉电` : sn.icUp === 0 ? `超节点 ${sn.id} 内部互联全部中断` : `超节点 ${sn.id} 的机柜全部下电`);
// 一个 POD 此刻的供电情况（倒换时说明目标所在的供电域是好的）
const feedWords = (pod) => (pod.feeds < 2 ? '目前一路 UPS 供电' : pod.upss.some((u) => u.mode === 'battery') ? 'A、B 两路 UPS 都正常，此刻同样在电池放电，等柴发并上后转回在线' : pod.upss.some((u) => u.mode === 'bypass') ? '目前有一路 UPS 在旁路供电' : 'A、B 两路 UPS 都正常');
const pct = (v) => `${Math.round(v * 100)}%`;
const pad2 = (n) => String(n).padStart(2, '0');

export const JOB_STATE = {
  running: '运行中', incident: '故障处理中', migrating: '倒换中', scaling: '拉起新副本', down: '中断',
};

// 单元路径：rack_1_1_3 / n2（节点）/ u5（NPU）/ c7（AICore）；/ o1（出柜 800G 光模块，一个 2+2 保护组里的第几只）；/ l1（灵衢 IO 转换刀片）
export function parseUnit(path) {
  const [rack, ...rest] = path.split('/');
  const o = { rack, n: null, u: null, c: null, o: null, l: null, s: null, kind: 'rack' };
  for (const s of rest) {
    const v = +s.slice(1);
    if (s[0] === 'n') { o.n = v; o.kind = 'node'; } else if (s[0] === 'u') { o.u = v; o.kind = 'npu'; } else if (s[0] === 'c') { o.c = v; o.kind = 'core'; }
    else if (s[0] === 'o') { o.o = v; o.kind = 'opt'; } else if (s[0] === 'l') { o.l = v; o.kind = 'l1'; } else if (s[0] === 's') { o.s = v; o.kind = 'sfu'; }
  }
  return o;
}

export const workloadMethods = {
  on(id) { return !!this.mech[id]; },
  hit(id, ok = true) { const s = (this.mstat[id] ||= { n: 0, ok: 0 }); s.n++; if (ok) s.ok++; },

  initWorkload() {
    this.unitFaults = []; this.incidents = []; this.ufSeq = 0; this.incSeq = 0;
    for (const r of this.racks) { r.uf = []; r.linkUp = 4; }
    for (const sn of this.snList) { sn.iso = new Set(); sn.tk = -99; }
  },

  newJob(j, i) {
    const step = 600 + ((i * 977) % 5200);
    return { ...j, home: j.sn, state: 'running', target: null, from: null, timer: 0, degr: 0, degT: 0, degLogged: false, thr: 1, value: j.base, latency: 120, status: 'ok',
      step, ideal: step, hw: step, stime: 100, total: 0, redo: 0, redo0: 0, ckptStep: step, cleanStep: step, ckptClean: true, ckptT: this.rand() * tDemo(MECH['C-CKPT'].real), saving: 0, dirty: null, inc: null, speed: 1, width: 1, errRate: 0, lostTotal: 0, ckptFail: false };
  },

  unitName(path) {
    const u = parseUnit(path), r = this.comps[u.rack];
    let s = r ? r.name : u.rack;
    if (u.n != null) s += ` / 节点 ${u.n + 1}`;
    if (u.u != null) s += ` / NPU ${u.u + 1}`;
    if (u.c != null) s += ` / AICore ${u.c + 1}`;
    if (u.o != null) s += ` / 800G 光模块 ${u.o + 1}`;
    if (u.l != null) s += ` / IO 转换刀片 ${u.l + 1}`;
    if (u.s != null) s += ` / 互联刀片 ${u.s + 1}`;
    return s;
  },

  // ---------------- 注入 / 修复 ----------------
  // 在计算柜内的某个单元上注入一条故障模式；返回故障记录
  injectUnit(modeId, path) {
    const m = MODE[modeId], u = parseUnit(path), r = this.comps[u.rack];
    if (!m || !r || r.type !== 'rack') return null;
    const base = r.idx * 8;
    const uf = { id: ++this.ufSeq, mode: m, path, ...u, rack: r, kind: m.at === 'rack' ? 'rack' : u.kind, t0: this.t, nodes: [], cleared: false, detected: m.type === 'hard', early: false, handled: false, detectAt: null, repairAt: null };
    if (uf.kind === 'rack') { uf.nodes = Array.from({ length: 8 }, (_, k) => base + k); r.fault = true; }
    else if (uf.kind === 'l1') uf.nodes = [0, 1, 2, 3].map((k) => base + u.l * 4 + k);   // 一块 IO 转换刀片对应 4 个节点（半柜）
    else if (uf.kind === 'opt') uf.nodes = [];
    else if (uf.kind === 'sfu') uf.nodes = m.bandwidth ? [] : Array.from({ length: 8 }, (_, k) => base + k);   // 互联刀片整板失效：整柜上报不健康（官方）
    else if (m.bandwidth) uf.nodes = [];   // 只降带宽的故障：没有节点失联
    else uf.nodes = [base + u.n];
    r.uf.push(uf); this.unitFaults.push(uf);
    if (this.unitFaults.length > 80) this.unitFaults = this.unitFaults.filter((x) => !x.cleared).concat(this.unitFaults.filter((x) => x.cleared).slice(-30));
    const name = this.unitName(path);
    this.beginEpisode(`${name}：${m.name}`, r.pod, m.layer);
    this.log('fault', path, `${name}：${m.name}`, { mode: m.id });
    if (m.type === 'slow') {
      const d = MECH['D-SLOW']; uf.early = this.on('D-SLOW') && this.rand() < d.p;
      uf.detectAt = this.t + (uf.early ? tDemo(d.real) : tDemo(d.late));
    } else if (m.type === 'sdc') {
      const d = MECH['D-SDC']; uf.early = this.on('D-SDC') && this.rand() < d.p;
      uf.detectAt = this.t + (uf.early ? tDemo(d.real) : tDemo(d.late));
    }
    if (uf.kind === 'opt') this.linkChange(r, uf);
    if (m.bandwidth && uf.kind !== 'opt') {
      r.tk = this.t;
      if (uf.kind === 'sfu') this.log('action', path, `${r.name} 互联刀片 ${u.s + 1} 的互联芯片失效：这块刀片的出柜链路不可用，本柜出柜带宽剩 75%。平台不处理，作业没有失败，继续运行`, { mech: 'N-IC' });
      else this.log('action', path, `${this.unitName(path)} 参数面链路失效：端口 bond 保护，业务不感知，这个节点的参数面带宽减半；超节点内的训练不受影响`);
    }
    if (m.persist === 'persistent' && this.on('M-REPAIR')) uf.repairAt = this.t + MECH['M-REPAIR'].real;
    return uf;
  },

  // 光模块 2+2 保护组：4 只同时工作、互为备份，坏 1～2 只业务不中断；剩下不到 2 只时这一组的出柜链路中断，经过它的通信失败
  linkChange(r, uf) {
    const down = r.uf.filter((x) => x.kind === 'opt' && !x.cleared).length;
    const before = r.linkUp;
    r.linkUp = Math.max(0, 4 - down);
    if (uf && !uf.cleared) {
      if (this.on('N-OPT') && r.linkUp >= 2) {
        r.tk = this.t; this.hit('N-OPT', true);
        this.log('action', uf.path, `${r.name} 光模块 2+2 保护：流量切到同组其余光模块，降 lane 运行，业务不中断（这一组可用 ${r.linkUp}/4）`, { mech: 'N-OPT' });
        if (this.on('M-REPAIR')) uf.repairAt = this.t + MECH['M-REPAIR'].real;
      } else {
        if (this.on('N-OPT')) this.hit('N-OPT', false);
        uf.nodes = Array.from({ length: 8 }, (_, k) => r.idx * 8 + k);
        this.log('impact', uf.path, this.on('N-OPT') ? `${r.name} 这个保护组用尽（可用 ${r.linkUp}/4），出柜链路中断，本柜 8 个节点的集合通信失败` : `${r.name} 未启用 2+2 保护：光模块失效后出柜链路中断，本柜 8 个节点的集合通信失败`);
      }
    } else if (r.linkUp >= 2 && before < 2) this.log('recover', r.id, `${r.name} 出柜链路恢复（这一组可用 ${r.linkUp}/4）`);
  },

  repairUnit(uf, how = '') {
    if (uf.cleared) return;
    uf.cleared = true; uf.clearT = this.t;
    const r = uf.rack;
    r.uf = r.uf.filter((x) => x !== uf);
    if (uf.kind === 'rack' && !r.uf.some((x) => x.kind === 'rack')) r.fault = false;
    if (uf.kind === 'opt') this.linkChange(r, null);
    if (how) this.log('recover', uf.path, `${this.unitName(uf.path)} ${how}`, { mech: how.includes('更换') ? 'M-REPAIR' : undefined });
  },

  // 一台设备（整柜或设施部件）上所有未清除的单元故障
  unitFaultsAt(rackId) { const r = this.comps[rackId]; return r && r.uf ? r.uf.filter((x) => !x.cleared) : []; },

  stepUnitFaults() {
    const t = this.t;
    for (const uf of this.unitFaults) {
      if (uf.cleared) continue;
      if (uf.repairAt != null && t >= uf.repairAt) { this.hit('M-REPAIR', true); this.repairUnit(uf, '已现场更换'); continue; }
      if (!uf.detected && uf.detectAt != null && t >= uf.detectAt) {
        uf.detected = true;
        const id = uf.mode.type === 'slow' ? 'D-SLOW' : 'D-SDC', name = this.unitName(uf.path);
        this.hit(id, uf.early);
        if (uf.mode.type === 'slow') this.log('action', uf.path, uf.early ? `亚健康检测：各 rank 的 step 耗时对比发现掉队者，定位到 ${name}` : `漏检的亚健康故障被发现（长时间降速后人工排查），定位到 ${name}`, { mech: id });
        else this.log('action', uf.path, uf.early ? `静默故障在线检测：校验发现计算结果错误，定位到 ${name}` : `漏检的静默故障被发现（训练精度异常），追溯到 ${name}`, { mech: id });
      }
    }
  },

  // 当前的检查点参数：间隔、每次保存的阻塞、加载时间、多久落盘（durable）。
  // 开了"检查点分层保存"时，阻塞、落盘和加载由流量仿真给出；否则用机制库里的取值，保存完就算落盘。
  ckpt() {
    const c = this.on('C-FAST') ? CKPT_FAST() : CKPT();
    if (!this.on('C-TIER')) return { ...c, durable: 0 };
    const f = flowTimes();
    return { ...c, block: f.block, restore: f.restore, durable: f.durable, real: { ...c.real, block: f.block, restore: f.restore } };
  },
  // 回滚之前处理"还没落盘完的那一份"：故障让持有数据的节点掉电（整柜掉电、节点级硬件故障）时这一份作废；否则数据还在内存里，照常落盘，算数
  settlePending(j, memoryLost) {
    const p = j.pend; if (!p) return;
    j.pend = null;
    if (memoryLost) { this.log('impact', j.id, `${j.name} 最近一份检查点还没有落盘完，持有数据的节点掉电，这一份作废，只能回到上一份`, { mech: 'C-TIER' }); this.hit('C-TIER', false); return; }
    j.ckptStep = p.step; j.ckptClean = p.clean; if (p.clean) j.cleanStep = p.step;
  },

  // ---------------- 恢复阶梯 ----------------
  stage(j, mech, dur, ok, note = '') {
    const inc = j.inc, st = { mech, name: mech === 'SNAPSHOT' ? '保存快照并隔离慢节点' : MECH[mech].name, t0: this.t, t1: null, dur, ok: null, note };
    inc.steps.push(st); inc.cur = st; inc.timer = dur; inc.result = ok;
    return st;
  },

  startIncident(j, uf) {
    const m = uf.mode, name = this.unitName(uf.path);
    const inc = { id: ++this.incSeq, job: j.id, jobName: j.name, kind: j.kind, uf, mode: m, path: uf.path, where: name, title: `${name}：${m.name}`, t0: this.t, steps: [], lost: 0, end: null, outcome: '', stepAt: Math.floor(j.step) };
    this.incidents.push(inc); if (this.incidents.length > 40) this.incidents.shift();
    j.inc = inc; j.state = 'incident'; uf.handled = true;
    const n = uf.nodes.length * 8;
    if (j.kind === 'infer') {
      this.log('impact', j.id, `${j.name}：${name} 上的 ${uf.nodes.length} 组副本失效，发往这些副本的请求出错`);
      this.stage(j, 'I-LB', tDemo(MECH['I-LB'].real), true);
    } else if (m.type === 'hard') {
      const d = MECH['D-HARD'], fast = this.rand() < d.p;
      this.log('impact', j.id, `${j.name} 暂停：${n > 8 ? `${n} 个 rank ` : uf.kind === 'node' ? '8 个 rank ' : '1 个 rank '}失联，同步训练无法完成当前 step（step ${Math.floor(j.step)}）`);
      // 官方对若干链路类故障的做法：超过 5 秒设备上报不健康
      if (m.detect) this.stage(j, 'D-HARD', m.detect, true, `超过 ${m.detect} 秒上报不健康`);
      else this.stage(j, 'D-HARD', fast ? tDemo(d.real) : tDemo(d.late), true, fast ? '' : '超时兜底');
    } else if (m.type === 'slow') {
      this.stage(j, 'SNAPSHOT', tDemo(300), true);
      this.log('action', j.id, `${j.name}：暂停并保存快照，准备隔离慢节点`);
    } else {
      // 静默：早检出且有干净 step 恢复 → 只重算被污染的几步；否则回滚到最近的干净检查点
      if (uf.early && this.on('R-SDC')) this.stage(j, 'R-SDC', tDemo(MECH['R-SDC'].real), this.rand() < MECH['R-SDC'].p);
      else this.rollbackStage(j, true);
    }
  },

  rollbackStage(j, toClean = false) {
    const uf = j.inc.uf; this.settlePending(j, !!uf && uf.mode.type === 'hard' && uf.mode.persist === 'persistent' && (uf.kind === 'rack' || uf.kind === 'node'));
    const pod = this.pods[this.sns[j.sn].pod], c = this.ckpt();
    j.inc.toClean = toClean;
    if (pod.stoState === 'down') { this.stage(j, 'R-CKPT', 1, false, '存储不可用，无法加载检查点'); return; }
    this.stage(j, 'R-CKPT', c.restore * (pod.stoState === 'degraded' ? 1.5 : 1), this.rand() < MECH['R-CKPT'].p);
  },

  // 从第 from 级开始，找下一个适用且启用的恢复动作
  nextRecovery(j, from) {
    const inc = j.inc, uf = inc.uf, m = inc.mode, cur = this.sns[j.sn], persistent = m.persist === 'persistent';
    const skip = this.on('D-CLASSIFY') && persistent;   // 已判定硬件损坏：重试类动作无效，直接跳过
    if (from <= 0 && this.on('R-REPLAY') && m.replay && !skip) {
      const ok = !persistent && this.rand() < MECH['R-REPLAY'].p;
      this.stage(j, 'R-REPLAY', ok ? tDemo(MECH['R-REPLAY'].real) : tDemo(MECH['R-REPLAY'].fail), ok); return;
    }
    if (from <= 1 && this.on('R-PROCESS') && m.process && !skip) {
      this.stage(j, 'R-PROCESS', tDemo(MECH['R-PROCESS'].real), !persistent && this.rand() < MECH['R-PROCESS'].p, persistent ? '硬件已坏，原处重试无效' : ''); return;
    }
    if (from <= 2 && this.on('R-ELASTIC') && m.elastic && !uf.cleared) {
      this.stage(j, 'R-ELASTIC', tDemo(MECH['R-ELASTIC'].real), this.rand() < MECH['R-ELASTIC'].p); return;
    }
    const isolated = uf.nodes.every((nd) => cur.iso.has(nd));
    if (!uf.cleared && !isolated && persistent) {
      // 硬件坏了又没法就地隔离：只能换到健康的超节点上从检查点重启
      const tgt = this.on('R-MIGRATE') ? this.findTarget(j, 0) : null;
      if (tgt) { this.incidentMigrate(j, tgt); return; }
      this.stage(j, 'R-MANUAL', tDemo(MECH['R-MANUAL'].real), true, this.on('R-MIGRATE') ? '没有可用的热备超节点' : '任务倒换已关闭'); return;
    }
    this.rollbackStage(j);
  },

  // 调度器发起的回滚：回到这个任务最近一次周期保存的进度，记下要重算的 step 数。返回 { lost: 丢的 step, ago: 上次保存距今（真实秒）, redo: 重算要花的时间（真实秒） }
  ckptRollback(j, ck) {
    this.settlePending(j, false);
    const lost = Math.max(0, Math.floor(j.step - j.ckptStep)), k = ck.real.every / ck.every;
    j.lostTotal += lost; j.step = j.ckptStep; j.redo = j.redo0 = lost;
    return { lost, ago: j.ckptT * k, redo: (lost / STEP_RATE) * k };
  },

  // 任务换到另一个超节点：原超节点腾空（3D 里变灰），目标超节点接管（高亮）
  moveJob(j, tgt) {
    j.from = j.sn; this.busy.delete(j.sn); this.sns[j.sn].out = this.t;
    j.sn = tgt; j.target = null;
    const s = this.sns[tgt]; s.out = null; s.tk = this.t;
  },

  incidentMigrate(j, tgt) {
    const inc = j.inc, c = this.ckpt();
    this.settlePending(j, !!inc.uf && inc.uf.mode.persist === 'persistent' && (inc.uf.kind === 'rack' || inc.uf.kind === 'node'));
    const st = this.stage(j, 'R-MIGRATE', tDemo(MECH['R-MIGRATE'].real) * 0.6 + c.restore * 0.4, true, `→ 超节点 ${tgt}`);
    const lost = Math.floor(j.step - j.ckptStep), from = j.sn;
    this.moveJob(j, tgt); j.state = 'migrating'; j.timer = j.total = st.dur;
    inc.lost += lost; j.lostTotal += lost;
    j.step = j.ckptStep;
    st.from = from; st.to = tgt;
    this.log('action', j.id, `任务倒换：${inc.where} 无法就地隔离，${j.name} 换到热备超节点 ${tgt}，从 step ${Math.floor(j.ckptStep)} 的检查点重启，${lostText(lost, c)}`, { mech: 'R-MIGRATE', from, to: tgt });
  },

  finishIncident(j, outcome) {
    const inc = j.inc; if (!inc) return;
    if (inc.cur && inc.cur.ok == null) { inc.cur.ok = true; inc.cur.t1 = this.t; }
    inc.end = this.t; inc.outcome = outcome;
    // 故障单元还留在机柜里（已隔离）：等现场更换
    if (!inc.uf.cleared && inc.uf.repairAt == null && this.on('M-REPAIR')) inc.uf.repairAt = this.t + MECH['M-REPAIR'].real;
    j.inc = null; if (j.state === 'incident') j.state = 'running';
    const stop = (inc.end - inc.t0).toFixed(1);
    this.log('recover', j.id, j.kind === 'infer' ? `${j.name}：${outcome}` : `${j.name} 恢复运行：${outcome}；停顿 ${stop}s${inc.lost ? `，回滚 ${inc.lost} step` : '，未回滚'}`);
  },

  advanceIncident(j) {
    const inc = j.inc, st = inc.cur, uf = inc.uf, m = inc.mode, cur = this.sns[j.sn];
    st.ok = inc.result; st.t1 = this.t;
    if (st.mech !== 'SNAPSHOT') this.hit(st.mech, st.ok);
    const isolate = () => { for (const nd of uf.nodes) cur.iso.add(nd); };
    const applyRollback = () => {
      const to = inc.toClean ? j.cleanStep : j.ckptStep, lost = Math.max(0, Math.floor(j.step - to));
      inc.lost += lost; j.lostTotal += lost; j.step = to;
      if (inc.toClean) { j.ckptStep = to; j.ckptClean = true; j.dirty = null; } else if (j.ckptClean) j.dirty = null;   // 污染的检查点还没写入时，回滚顺带清除污染
      j.ckptT = 0;
      return lost;
    };
    switch (st.mech) {
      case 'D-HARD':
        this.log('action', uf.path, `故障检测：${st.note || '心跳丢失'}，${st.dur.toFixed(1)}s 检出，定位到 ${inc.where}`, { mech: 'D-HARD' });
        this.nextRecovery(j, 0); break;
      case 'R-REPLAY':
        if (st.ok) { this.repairUnit(uf); this.log('action', j.id, `重执行成功：故障未再复现，${j.name} 从当前 step 继续`, { mech: 'R-REPLAY' }); this.finishIncident(j, '重执行成功'); }
        else { this.log('action', j.id, `重执行失败${m.persist === 'persistent' ? '（硬件已坏）' : ''}，升级到下一级恢复`, { mech: 'R-REPLAY' }); this.nextRecovery(j, 1); }
        break;
      case 'R-PROCESS':
        if (st.ok) { this.repairUnit(uf); this.log('action', j.id, `进程重调度成功：进程重新拉起并加载，${j.name} 继续`, { mech: 'R-PROCESS' }); this.finishIncident(j, '进程重调度成功'); }
        else { this.log('action', j.id, `进程重调度失败${st.note ? `（${st.note}）` : ''}，升级到下一级恢复`, { mech: 'R-PROCESS' }); this.nextRecovery(j, 2); }
        break;
      case 'R-ELASTIC':
        if (st.ok) {
          isolate();
          this.log('action', uf.path, `弹性恢复：隔离 ${uf.nodes.length} 个节点（${uf.nodes.length * 8} 个 rank），重建通信域，任务在 ${NODES_PER_SN - cur.iso.size}/${NODES_PER_SN} 个节点上继续`, { mech: 'R-ELASTIC' });
          this.rollbackStage(j);
        } else {
          this.log('action', j.id, '弹性恢复失败，转人工处理', { mech: 'R-ELASTIC' });
          this.stage(j, 'R-MANUAL', tDemo(MECH['R-MANUAL'].real), true);
        }
        break;
      case 'R-SDC':
        if (st.ok) {
          const lost = Math.max(0, Math.floor(j.step - j.dirty.step)); inc.lost += lost; j.lostTotal += lost; j.step = j.dirty.step; j.dirty = null;
          if (this.on('R-ELASTIC')) isolate(); else this.repairUnit(uf);
          this.log('action', j.id, `干净 step 恢复：从内存中的上一个干净 step 重算，只丢 ${lost} step`, { mech: 'R-SDC' });
          this.finishIncident(j, '干净 step 恢复');
        } else { this.log('action', j.id, '干净 step 恢复失败，回滚到最近的干净检查点', { mech: 'R-SDC' }); this.rollbackStage(j, true); }
        break;
      case 'R-CKPT':
        if (st.ok) {
          const lost = applyRollback();
          if (m.type === 'sdc') { if (this.on('R-ELASTIC')) isolate(); else this.repairUnit(uf); }
          else if (!uf.cleared && m.persist !== 'persistent') this.repairUnit(uf);
          this.log('action', j.id, `CKPT 回滚：加载 step ${Math.floor(j.step)} 的检查点，${lostText(lost, this.ckpt())}${inc.toClean ? '（之后的检查点已被污染，一并作废）' : ''}`, { mech: 'R-CKPT' });
          this.finishIncident(j, m.type === 'sdc' ? '回滚到干净检查点' : 'CKPT 回滚');
        } else {
          this.log('action', j.id, `CKPT 回滚失败${st.note ? `（${st.note}）` : ''}，转人工处理`, { mech: 'R-CKPT' });
          this.stage(j, 'R-MANUAL', tDemo(MECH['R-MANUAL'].real), true);
        }
        break;
      case 'R-MANUAL':
        if (this.pods[cur.pod].stoState === 'down') { inc.timer = 30; st.t1 = null; st.ok = null; break; }   // 存储没恢复，人工也加载不了检查点
        this.repairUnit(uf, '经人工处理恢复'); for (const nd of uf.nodes) cur.iso.delete(nd);
        applyRollback();
        this.finishIncident(j, '人工恢复'); break;
      case 'SNAPSHOT':
        j.ckptStep = j.step; j.ckptClean = !j.dirty; if (!j.dirty) j.cleanStep = j.step; j.ckptT = 0;
        if (this.on('R-ELASTIC') && m.elastic) { isolate(); this.hit('R-ELASTIC', true); this.log('action', uf.path, `弹性恢复：隔离慢节点，任务在 ${NODES_PER_SN - cur.iso.size}/${NODES_PER_SN} 个节点上恢复满速`, { mech: 'R-ELASTIC' }); }
        else { this.repairUnit(uf); this.log('action', j.id, '重启慢节点上的进程，降速消除'); }
        this.finishIncident(j, '隔离慢节点'); break;
      case 'I-LB':
        isolate();
        this.log('action', j.id, `健康检查摘除失效副本，流量分到其余 ${NODES_PER_SN - cur.iso.size} 组副本`, { mech: 'I-LB' });
        if (m.persist !== 'persistent') uf.repairAt = this.t + tDemo(60);   // 瞬态：副本原地重启后自动并回
        this.finishIncident(j, '失效副本已摘除，服务不中断'); break;
    }
  },

  // ---------------- 调度：目标超节点 ----------------
  snCap(sn, kind, actual = false) {
    if (sn.icUp === 0) return 0;
    const ok = sn.racks.filter((r) => r.powered && !r.fault && !r.off);
    if (!ok.length) return 0;
    const v = (r) => (actual ? r.freq : r.limit);
    if (kind === 'train') return (ok.length / sn.racks.length) * Math.min(...ok.map(v)); // 同步训练受最慢 Worker 约束
    return ok.reduce((s, r) => s + v(r), 0) / sn.racks.length;
  },

  // 空闲、算力明显更好的超节点；同等条件下就近（优先相邻 POD，其次同楼）
  findTarget(j, cap) {
    const pods = this.podIds, cur = this.sns[j.sn], ci = pods.indexOf(cur.pod), bld = (p) => (+p <= pods.length / 2 ? 1 : 2);
    let best = null, bs = -Infinity;
    for (const s of this.snList) {
      if (this.busy.has(s.id) || s.id === j.sn || !this.canTakeLoad(s)) continue;
      if (!this.on('R-SPARE') && this.standby.has(s.id)) continue;   // 热备超节点关掉：预留的那几个不能用，只剩别的任务腾出来的
      const cc = this.snCap(s, j.kind);
      if (cc <= cap + 0.1) continue;
      const dist = Math.abs(pods.indexOf(s.pod) - ci) + (bld(s.pod) === bld(cur.pod) ? 0 : 8);
      const score = Math.round(cc * 20) * 100 - dist * 10 - s.k;
      if (score > bs) { bs = score; best = s.id; }
    }
    if (best) this.busy.add(best);
    return best;
  },

  // 业务侧最近的一个已知时刻还有多久：变步长不越过它，这样检查点、恢复动作、检出和更换的时刻都是准的
  horizon() {
    let h = Infinity; const t = this.t, ck = this.ckpt(), put = (v) => { if (v > 1e-6 && v < h) h = v; };
    for (const j of this.jobs) {
      if (j.state === 'running') { if (j.saving > 0) put(j.saving); else if (j.kind === 'train') put(ck.every - j.ckptT); if (j.pend) put(j.pend.at - t); }
      else if (j.inc) put(j.inc.timer);
      else if (j.timer > 0) put(j.timer);
    }
    for (const uf of this.unitFaults) { if (uf.cleared) continue; if (uf.detectAt != null && !uf.detected) put(uf.detectAt - t); if (uf.repairAt != null) put(uf.repairAt - t); }
    return h;
  },

  // ---------------- 每步 ----------------
  stepJobs(dt) {
    for (const r of this.racks) r.util = 0;
    for (const sn of this.snList) sn.job = null;
    this.stepUnitFaults();
    this.busy = new Set(this.jobs.flatMap((j) => [j.sn, j.target]).filter(Boolean));
    // 正在迁出任务的 POD：功率封顶时逐个迁出，迁一个就重新评估功率余量（最小迁移）
    const leaving = new Set();
    for (const j of this.jobs) {
      if (j.state === 'scaling') leaving.add(this.sns[j.sn].pod);
      else if (j.state === 'migrating' && j.from && j.from !== j.sn) leaving.add(this.sns[j.from].pod);
    }
    for (const j of [...this.jobs].sort((a, b) => a.prio - b.prio)) this.stepJob(j, dt, leaving);
  },

  stepJob(j, dt, leaving) {
    const train = j.kind === 'train';
    let cur = this.sns[j.sn], pod = this.pods[cur.pod];
    const cap = this.snCap(cur, j.kind), thr = train ? 0.9 : 0.8;
    const ck = this.ckpt();

    // 本超节点上的单元故障：谁让 rank 失联、谁在拖慢、谁在等处理
    let trigger = null, slowF = 1, deadNodes = 0;
    for (const r of cur.racks) for (const uf of r.uf) {
      if (uf.cleared) continue;
      const active = uf.nodes.some((nd) => !cur.iso.has(nd));
      if (!active) continue;
      if (uf.mode.type === 'hard') { deadNodes += uf.nodes.length; if (!trigger) trigger = uf; }
      else if (uf.mode.type === 'slow') { slowF = Math.min(slowF, uf.mode.slow); if (uf.detected && !uf.handled && !trigger) trigger = uf; }
      else if (uf.mode.type === 'sdc') {
        if (train && !j.dirty) j.dirty = { step: j.step, uf };
        if (uf.detected && !uf.handled && !trigger) trigger = uf;
      }
    }

    if (j.state === 'running') {
      if (cap <= 0.01) {
        // 整个超节点不可用。训练任务：监控上最先看到的是 step 数不再增长；心跳连续超时之后才判定中断，这之前不会发起倒换
        j.state = 'down'; j.degr = 0; j.downT = 0; j.seen = false; j.lostAt = this.t;
        if (train) this.log('impact', j.id, `训练中断：${j.name} 的 step 数停在 ${Math.floor(j.step).toLocaleString('en-US')}，不再增长。${lossWhy(pod, cur)}，${NODES_PER_SN} 个节点、${(NODES_PER_SN * 8).toLocaleString('en-US')} 个 rank 同时失联`, { mech: 'D-HARD', flow: 'run', title: '训练中断：step 数停止增长' });
      } else if (trigger && (trigger.mode.type === 'hard' || trigger.detected)) {
        if (pod.ctl === 'down') this.edge(`ctl_${j.id}`, true, () => this.log('impact', j.id, `${j.name}：管理面不可用，无法编排恢复动作，等待管理面恢复`));
        else { this.edges[`ctl_${j.id}`] = false; this.startIncident(j, trigger); }
      } else {
        j.degr = cap < thr ? j.degr + dt : 0;
        if (j.degr > tDemo(MECH['D-DEGR'].real)) {
          const capped = cur.capFreq < 0.98 && cur.feeds > 0;
          if (j.prio >= 2 && this.on('I-PRIO')) {
            this.edge(`tol_${j.id}`, true, () => { this.hit('I-PRIO'); this.log('action', j.id, `调度策略：${j.name}（P${j.prio} 批处理）容忍降级，原地降频运行，不占用热备超节点`, { mech: 'I-PRIO', hide: true }); });
          } else if (!this.on('R-MIGRATE')) {
            this.edge(`nomig_${j.id}`, true, () => this.log('impact', j.id, `${j.name} 可用算力 ${pct(cap)} 低于 SLA；任务倒换已关闭，只能原地降级运行`));
          } else if (pod.ctl === 'down') {
            this.edge(`ctl_${j.id}`, true, () => this.log('impact', j.id, `${j.name}：管理面不可用，无法发起倒换`));
          } else if (capped && leaving.has(pod.id)) {
            this.edge(`wait_${j.id}`, true, () => this.log('action', j.id, `调度器：${zoneName(pod.id)} 已有任务迁出，${j.name} 暂缓倒换，等待功率余量恢复`));
          } else {
            // 集群劣化检测：整个超节点一起变慢（普遍降频 / 机柜不可用），不是个别 rank 掉队，隔离节点解决不了，只能把任务整体迁走
            this.edge(`degr_${j.id}`, true, () => {
              const ok = cur.racks.filter((r) => r.powered && !r.fault && !r.off);
              // 对超节点里每张 NPU 的频率聚类：只有一类而且整体偏低 = 所有卡同步降频，原因在公共的供电或冷却上
              const cl = this.clusterOf(cur), g = cl.groups[0], num = (n) => n.toLocaleString('en-US');
              this.hit('D-DEGR', true);
              this.log('action', j.id, cl.verdict === 'uniform'
                ? `整体降频判定：${j.name} 每个 step 的耗时连续 ${fmtReal(MECH['D-DEGR'].real)}高于正常值。对超节点 ${j.sn} 的 ${num(cl.n)} 张 NPU 按频率聚类：只分出 1 类，中心 ${pct(g.center)}，最高和最低只差 ${Math.max(1, Math.round(cl.spread * 100))} 个点，没有掉队的卡${cl.drop ? `；回看这段时间的采样，它们是在 ${Math.max(1, Math.ceil(cl.drop.within))} 秒之内从 ${pct(cl.drop.from)} 一起降下来的` : ''}。这是整体同步降频（所有卡同时降、降幅一样），${capped ? `和 ${zoneName(pod.id)} 正在执行的功率封顶对得上` : '原因在公共的供电或冷却上'}。不是个别节点的问题，隔离节点解决不了，需要把任务整体迁走`
                : `集群劣化检测：超节点 ${j.sn} 可用算力只剩 ${pct(cap)}（${ok.length}/${cur.racks.length} 柜可用），不是个别节点的问题。判定为集群劣化：需要把 ${j.name} 迁走`,
              { mech: 'D-DEGR', sn: j.sn, cluster: cl, ...(cl.verdict === 'uniform' ? { title: '聚类判定：整体同步降频' } : null) });
            });
            const tgt = this.findTarget(j, cap);
            if (!tgt && !this.on('R-SPARE')) this.edge(`nospare_${j.id}`, true, () => this.log('impact', j.id, `热备超节点已关闭：${j.name} 没有可以倒换的目标，只能在超节点 ${j.sn} 原地降级运行，等故障修复`, { mech: 'R-SPARE', ok: false }));
            if (tgt) {
              j.target = tgt; j.degr = 0; leaving.add(pod.id); this.sns[tgt].tk = this.t;
              const link = { from: j.sn, to: tgt };
              if (train) {
                // 检查点是按固定间隔周期保存的（ReMAP：每 10 分钟一次）。倒换不会临时加存，只能回到最近一次保存的进度，那之后的 step 要重算
                this.moveJob(j, tgt); j.state = 'migrating'; j.timer = j.total = ck.restore; this.hit('R-MIGRATE', true);
                const rb = this.ckptRollback(j, ck); link.from = j.from;
                if (capped) cur.migKey = `R-MIGRATE|${j.id}`;
                this.log('action', j.id, `任务倒换：停掉超节点 ${j.from} 上的 ${j.name}，在 ${zoneName(this.sns[tgt].pod)} 的热备超节点 ${tgt} 重新拉起${capped ? `。故障的 UPS 要等现场更换，限频短时间内解除不了，原地等不划算；${zoneName(this.sns[tgt].pod)} 是另一个供电域，不受这次限频影响` : ''}`, { mech: 'R-MIGRATE', flow: 'done', ...link });
                this.log('action', j.id, `CKPT 回滚：在超节点 ${tgt} 回到最近一次检查点。${ckptWords(ck, rb)}`, { mech: 'R-CKPT', flow: 'run', ...link });
              } else {
                j.state = 'scaling'; j.timer = j.total = 60;   // 推理副本在目标超节点拉起约 1 分钟（假设）
                this.log('action', j.id, `任务倒换：${j.name} 在超节点 ${j.sn} 容量不足，先在热备超节点 ${tgt} 拉起新副本，建好再切流量`, { mech: 'R-MIGRATE', flow: 'run', ...link });
              }
            }
          }
        } else if (j.degr === 0) { for (const k of ['tol_', 'wait_', 'nomig_', 'degr_', 'nospare_']) this.edges[k + j.id] = false; }
      }
    } else if (j.state === 'incident') {
      j.inc.timer -= dt;
      if (cap <= 0.01 && j.inc.cur.mech !== 'R-MANUAL') { j.inc.end = this.t; j.inc.outcome = '超节点整体不可用'; j.inc = null; j.state = 'down'; j.seen = true; this.log('impact', j.id, `${j.name} 中断：超节点 ${j.sn} 不可用`); }
      else if (j.inc.timer <= 0) this.advanceIncident(j);
    } else if (j.state === 'scaling') {
      j.timer -= dt;
      if (!this.canTakeLoad(this.sns[j.target])) {
        // 先建后切期间，目标的供电或冷却条件也可能恶化。原副本仍在服务。
        this.log('impact', j.id, `取消切流：热备超节点 ${j.target} 已不具备接管条件，${j.name} 保留原副本并重新选址`, { mech: 'R-MIGRATE', ok: false });
        this.busy.delete(j.target);
        j.state = 'running'; j.target = null; j.timer = 0;
      } else if (j.timer <= 0) {
        this.moveJob(j, j.target); j.state = 'running'; this.hit('R-MIGRATE', true);
        this.log('recover', j.id, `倒换完成：${j.name} 的流量切到超节点 ${j.sn}（先建后切，业务无中断），超节点 ${j.from} 退出业务`, { mech: 'R-MIGRATE', flow: 'done', from: j.from, to: j.sn });
      }
    } else if (j.state === 'migrating') {
      j.timer -= dt;
      if (j.timer <= 0) {
        j.state = 'running';
        if (j.inc) { this.hit('R-MIGRATE', true); this.finishIncident(j, `倒换到热备超节点 ${j.sn}`); }
        else {
          const moved = j.from && j.from !== j.sn, link = moved ? { from: j.from, to: j.sn } : null;
          if (train) {
            this.hit('R-CKPT', true); j.ckptT = 0;
            if (j.redo > 0) this.log('action', j.id, `检查点加载完成：${j.name} 在超节点 ${j.sn} 开始重算检查点之后的进度`, { mech: 'R-CKPT', hide: true });
            else this.log('recover', j.id, `回滚完成：${j.name} 在超节点 ${j.sn} 继续训练`, { mech: 'R-CKPT', flow: 'done', ...link });
          } else if (moved) this.log('recover', j.id, `倒换完成：${j.name} 由超节点 ${j.sn} 承载，恢复服务；超节点 ${j.from} 腾空`, { mech: 'R-MIGRATE', flow: 'done', ...link });
          else this.log('recover', j.id, `${j.name} 原地重启完成，恢复服务`);
        }
      }
    } else if (j.state === 'down' && j.seen === false && (j.downT = (j.downT || 0) + dt) < MECH['D-HARD'].real) {
      // 还没判定中断：等心跳超时
    } else if (j.state === 'down') {
      if (j.seen === false) {
        j.seen = true; this.hit('D-HARD', true);
        this.log('impact', j.id, train
          ? `中断判定：连续 ${fmtReal(MECH['D-HARD'].real)}没有新的 step，超节点 ${j.sn} 全部节点的心跳超时，判定 ${j.name} 中断。${cap > 0.3 ? '' : `${lossWhy(pod, cur)}，原地恢复不了，需要换到别的超节点重新拉起`}`
          : `中断检测：超节点 ${j.sn} 的全部副本失联，${j.name} 中断`, train ? { mech: 'D-HARD', flow: 'done' } : null);
      }
      // P2 批处理先排队，不和 P0 / P1 抢热备；排队一段时间后热备仍有富余，才以可抢占方式占用
      j.downT = (j.downT || 0) + dt;
      const spareLeft = j.prio >= 2 && this.on('I-PRIO') && j.downT > 60 && this.kpi.spare >= 3;
      const tgt = this.on('R-MIGRATE') && (j.prio < 2 || !this.on('I-PRIO') || spareLeft) ? this.findTarget(j, 0) : null;
      if (tgt && spareLeft) this.log('action', j.id, `调度策略：${j.name}（P${j.prio}）已排队 ${j.downT.toFixed(0)}s，热备仍有 ${this.kpi.spare} 个空闲，允许占用一个`, { mech: 'I-PRIO', hide: true });
      if (tgt) {
        this.moveJob(j, tgt);
        j.state = 'migrating'; j.timer = j.total = train ? ck.restore : 60;
        const link = { from: j.from, to: tgt }, rb = train ? this.ckptRollback(j, ck) : null;
        // 训练：任务直接在热备超节点上重新拉起（这一步是瞬时的），随后的 CKPT 回滚才花时间；推理：重建副本需要时间，切完流量才算完成
        this.log('action', j.id, train
          ? `任务倒换：${this.sns[j.from].feeds === 0 ? `超节点 ${j.from} 已经掉电，停掉上面中断的 ${j.name}（P${j.prio}）` : `超节点 ${j.from} 不可用，停掉上面中断的 ${j.name}（P${j.prio}）`}，在 ${zoneName(this.sns[tgt].pod)} 的热备超节点 ${tgt} 重新拉起${this.sns[j.from].feeds === 0 ? `。超节点 ${tgt} 有自己的变压器和 UPS，${feedWords(this.sns[tgt])}` : ''}`
          : `任务倒换：超节点 ${j.from} 不可用，${j.name}（P${j.prio}）在热备超节点 ${tgt} 重建副本并切换流量`, { mech: 'R-MIGRATE', flow: train ? 'done' : 'run', ...link });
        if (train) this.log('action', j.id, `CKPT 回滚：在超节点 ${tgt} 回到最近一次检查点。${ckptWords(ck, rb)}`, { mech: 'R-CKPT', flow: 'run', ...link });
      } else if (cap > 0.3 && this.coolingReady(cur)) {
        j.from = j.sn; j.state = 'migrating'; j.timer = j.total = train ? ck.restore : 60; this.edges[`queue_${j.id}`] = false; this.edges[`nospare_${j.id}`] = false;
        const rb = train ? this.ckptRollback(j, ck) : null;
        this.log('action', j.id, train ? `CKPT 回滚：超节点 ${j.sn} 恢复可用，${j.name} 原地回到最近一次检查点。${ckptWords(ck, rb)}` : `调度器：超节点 ${j.sn} 恢复可用，${j.name} 原地重启`, train ? { mech: 'R-CKPT', flow: 'run' } : null);
      } else if (!this.on('R-SPARE') && this.on('R-MIGRATE') && (j.prio < 2 || !this.on('I-PRIO'))) {
        this.edge(`nospare_${j.id}`, true, () => this.log('impact', j.id, `热备超节点已关闭：${j.name} 没有可以倒换的目标，排队等超节点 ${j.sn} 修复`, { mech: 'R-SPARE', ok: false }));
      } else if (j.prio >= 2 && this.on('I-PRIO')) {
        this.edge(`queue_${j.id}`, true, () => { this.hit('I-PRIO'); this.log('action', j.id, `调度策略：${j.name}（P${j.prio} 批处理）不抢占热备，排队等待超节点 ${j.sn} 恢复`, { mech: 'I-PRIO', hide: true }); });
      }
    }

    // 负载、进度与吞吐
    cur = this.sns[j.sn]; pod = this.pods[cur.pod];
    const rs = cur.racks, act = this.snCap(cur, j.kind, true);
    cur.job = j.id;
    j.width = (NODES_PER_SN - cur.iso.size) / NODES_PER_SN;
    if (train) {
      const active = j.state === 'running';
      const u = active ? j.util : j.state === 'down' ? 0 : 0.15;
      for (const r of rs) r.util = u;
      const ok = rs.filter((r) => r.powered && !r.fault && !r.off);
      const minF = ok.length ? Math.min(...ok.map((r) => r.freq)) : 0;
      // 同步训练：每个 step 等最慢的 rank（降频的机柜、亚健康的核、互联带宽）
      j.speed = minF * slowF * cur.net;
      j.thr = active ? j.speed * Math.min(j.width, ok.length / rs.length) : 0;
      let saving = false;   // 这一步是不是花在周期保存上
      if (j.state === 'running') {
        if (j.saving > 0) {
          saving = true;
          j.saving -= dt;
          if (j.saving <= 0) {
            if (ck.durable > 0) { if (j.pend) this.settlePending(j, false); j.pend = { step: j.step, clean: !j.dirty, at: this.t + ck.durable }; }
            else { j.ckptStep = j.step; j.ckptClean = !j.dirty; if (!j.dirty) j.cleanStep = j.step; }
            this.rejoin(j, cur);
          }
        } else {
          if (j.pend && this.t >= j.pend.at) { this.settlePending(j, false); this.hit('C-TIER', true); }   // 后台落盘完成
          j.step += STEP_RATE * j.speed * dt; j.ckptT += dt;
          if (j.redo > 0) {
            j.redo -= STEP_RATE * j.speed * dt;
            if (j.redo <= 0) { j.redo = 0; this.log('recover', j.id, `回滚完成：检查点之后的进度已经重算完，${j.name} 回到故障前的进度，继续往前训练`, { mech: 'R-CKPT', flow: 'done', ...(j.from && j.from !== j.sn ? { from: j.from, to: j.sn } : null) }); }
          }
          if (this.ep.state === 'none') j.ideal = j.step;   // 没有故障时两条线重合；故障期间"不出故障时的进度"按满速继续往前走，作为参照
          if (j.ckptT >= ck.every) {
            if (pod.stoState === 'down') { if (!j.ckptFail) { j.ckptFail = true; this.log('impact', j.id, `${j.name} 检查点保存失败：${zoneName(pod.id)} 存储不可用，故障时将回滚更多进度`); } }
            else { j.ckptFail = false; j.saving = ck.block * (pod.stoState === 'degraded' ? 3 : 1); j.ckptT = 0; }
          }
        }
      }
      if (this.ep.state !== 'none' && !saving) j.ideal += STEP_RATE * dt;   // 周期保存的那几秒，不出故障时同样要停，不算落后
      if (j.state === 'running' && j.speed > 0.05) j.stime = STEP_SEC / j.speed;   // 每个 step 的耗时（秒）；停顿期间保持上一个值
      // 任务所处的阶段，画曲线时用来分段：0 正常，1 降速，2 故障处理中，3 加载检查点，4 重算，5 中断（还没有重新拉起）
      j.phase = j.state === 'running' ? (j.redo > 0 ? 4 : j.thr < 0.9 ? 1 : 0) : j.state === 'incident' ? 2 : j.state === 'down' ? 5 : 3;
      if (j.step > j.hw || this.ep.state === 'none') j.hw = j.step;   // 曲线上画的进度：已经达到过的最远位置。回滚时不往回掉，加载和重算期间走平，重算完接着上升
      j.value = j.thr * j.base;
      j.loss = 1.6 + 6 * Math.exp(-j.step / 1000) + (j.dirty ? Math.min(3, 0.012 * (j.step - j.dirty.step)) : 0);
    } else {
      const active = j.state === 'running' || j.state === 'scaling' || j.state === 'incident';
      const alive = Math.max(0, j.width - (j.state === 'incident' ? 0 : deadNodes / NODES_PER_SN));
      const capNow = act * alive * (slowF < 1 ? 0.995 : 1);
      const served = active ? Math.min(j.demand, capNow * 0.97) * (cur.net > 0.9 ? 1 : cur.net) : 0;
      const u = capNow > 0 ? Math.min(1, served / capNow) : 0;
      for (const r of rs) r.util = u;
      if (j.state === 'scaling' && j.target) for (const r of this.sns[j.target].racks) r.util = 0.2;
      // 失效副本被摘除之前，分到它们的请求会出错
      j.errRate = j.state === 'incident' && j.inc && j.inc.cur.mech === 'I-LB' ? j.inc.uf.nodes.length / NODES_PER_SN : 0;
      j.thr = (served / j.demand) * (1 - j.errRate);
      j.latency = active && capNow > 0 ? 36 / (1 - Math.min(0.96, u)) : 0;
      j.value = j.thr * j.base;
      if (j.state === 'running') this.rejoin(j, cur);
    }
    j.status = j.state === 'down' ? 'fault' : j.state !== 'running' || j.redo > 0 ? 'active' : j.thr < 0.9 || j.dirty ? 'warn' : 'ok';   // 重算期间还没回到故障前的进度：仍算受影响
    if (j.state !== 'down') j.downT = 0;

    // 吞吐降级 / 恢复事件
    if (j.state === 'running' && j.thr < 0.9) {
      j.degT += dt;
      // 功率封顶还在往下压频率时先不报，等它稳住（最多等 6 秒），这样报出来的数和后面看到的一致
      const settling = cur.capFreq < 0.98 && cur.feeds > 0 && !cur.capOK && j.degT < 6;
      if (j.degT > 1 && !settling && !j.degLogged) {
        j.degLogged = true;
        // 业务监控发现业务变慢（每个 POD 只把第一条记为"监控发现"，避免同一原因刷出一排）
        const seen = (this.ep.sla ||= new Set()), first = !seen.has(pod.id); seen.add(pod.id);
        if (first) this.hit('D-SLA', true);
        const capped = cur.capFreq < 0.98 && cur.feeds > 0, k = j.speed > 0.05 ? (STEP_SEC / j.speed).toFixed(1) : '';
        // 训练：NPU 降频 → 每个 step 的耗时变长 → 训练进度曲线的斜率变平
        this.log('impact', j.id, train && slowF < 1 ? `训练变慢：${j.name} 每个 step 的耗时变长：有 rank 掉队，同步训练全任务都在等它`
          : train ? `训练变慢：${capped ? `NPU 被限频到 ${pct(cur.capFreq)}，` : ''}${j.name} 是同步训练，所有 rank 一起变慢：每个 step 的耗时从 ${STEP_SEC.toFixed(1)} 秒变成 ${k} 秒`
            : `服务变慢：${j.name} 处理能力降到 ${pct(j.thr)}，时延上升${capped ? `。NPU 被限频到 ${pct(cur.capFreq)}` : ''}`, first ? { mech: 'D-SLA', title: train ? '训练变慢' : '服务变慢', cls: 'impact', sn: j.sn } : null);
      }
    } else if (j.state === 'running' && j.thr >= 0.92) {
      if (j.degLogged) this.log('recover', j.id, train ? `${j.name} 训练速度恢复正常` : `${j.name} 服务恢复正常`);
      j.degT = 0; j.degLogged = false;
    }
    if (!train) {
      this.edge(`lat_${j.id}`, j.latency > 160,
        () => this.log('impact', j.id, `${j.name} 负载重分配到剩余节点，P99 时延升至 ${Math.round(j.latency)}ms`),
        () => this.log('recover', j.id, `${j.name} P99 时延恢复至 ${Math.round(j.latency)}ms`));
    }
  },

  // 被隔离的节点：硬件修好后重新并入（训练在保存检查点之后并入，推理立即并入）
  rejoin(j, cur) {
    if (!cur.iso.size) return;
    const bad = new Set();
    for (const r of cur.racks) for (const uf of r.uf) if (!uf.cleared) for (const nd of uf.nodes) bad.add(nd);
    let n = 0;
    for (const nd of [...cur.iso]) if (!bad.has(nd)) { cur.iso.delete(nd); n++; }
    if (n) this.log('recover', j.id, `超节点 ${cur.id}：${n} 个节点硬件已恢复，重新并入 ${j.name}（${NODES_PER_SN - cur.iso.size}/${NODES_PER_SN}）`);
  },

  // ---------------- 机柜内各单元的状态（3D 内部视图与详情面板用）----------------
  // 返回 8 个节点，每个节点 8 个 NPU：st = ok / standby / off / fault / slow / sdc / iso
  /**
   * 对一个超节点的 NPU 频率聚类。先取每张卡最近一段时间的频率采样（判定窗口再往前 8 秒，每 0.5 秒一次），
   * 用最新一次采样聚类；采样留给画图用（series），并统计"是不是一起降下来的"（drop）。
   */
  clusterOf(sn) {
    const seq = (+sn.pod - 1) * 4 + (+sn.k - 1), T1 = this.t, T0 = T1 - (MECH['D-DEGR'].real + 8), level = sn.freq > 0 ? sn.freq : 1;
    // 超节点的频率上限怎么变的：取曲线记录里这一段，末尾补上此刻的值
    const ht = this.hist.t, hf = this.hist.data['freq_' + sn.id] || [], trace = { t: [], f: [] };
    for (let k = 0; k < Math.min(ht.length, hf.length); k++) if (ht[k] >= T0 - 2 && ht[k] < T1) { trace.t.push(ht[k]); trace.f.push(hf[k] / 100); }
    trace.t.push(T1); trace.f.push(level);
    const ratio = new Float32Array(sn.racks.length * 64).fill(NaN);
    sn.racks.forEach((r, ri) => this.rackUnits(r).forEach((nd, n) => { if (nd.iso) return; nd.npu.forEach((x, k) => { if (x.freq > 0) ratio[ri * 64 + n * 8 + k] = x.freq / level; }); }));
    const series = npuSeries(trace, ratio, seq, T0, T1), now = Float32Array.from({ length: series.n }, (_, i) => series.f[i * series.k + series.k - 1]);
    return { ...clusterFreq(now), now, series, drop: dropStats(series), sn: sn.id, zero: this.ep.state === 'none' ? T0 : this.ep.start };
  },

  rackUnits(r) {
    const sn = this.sns[r.sn], alive = r.powered && !r.fault && !r.off, base = r.idx * 8;
    const def = !alive ? 'off' : r.limit < 0.97 ? 'warn' : r.util < 0.05 ? 'standby' : 'ok';
    const nodes = Array.from({ length: 8 }, (_, n) => ({ n, st: def, iso: sn.iso.has(base + n), temp: r.temp + (n - 3.5) * 0.6, freq: alive ? r.freq : 0, util: r.util, npu: Array.from({ length: 8 }, () => ({ st: def, freq: alive ? r.freq : 0, core: null, part: null })) }));
    for (const uf of r.uf) {
      if (uf.cleared) continue;
      const t = uf.mode.type, st = t === 'hard' ? 'fault' : t === 'slow' ? 'slow' : uf.detected ? 'sdc' : def;   // 没检出的静默故障看不出来
      const mark = (nd, u) => { const x = nd.npu[u]; x.st = st; x.uf = uf; if (t === 'slow') x.freq *= uf.mode.slow; if (t === 'hard') x.freq = 0; x.core = uf.c; x.part = uf.mode.part; };
      if (uf.kind === 'rack') continue;
      const ns = uf.kind === 'l1' ? [0, 1, 2, 3].map((k) => uf.l * 4 + k) : uf.kind === 'opt' || uf.kind === 'sfu' ? (uf.nodes.length ? [0, 1, 2, 3, 4, 5, 6, 7] : []) : uf.mode.bandwidth ? [] : [uf.n];
      for (const n of ns) {
        const nd = nodes[n];
        if (uf.kind === 'core' || uf.kind === 'npu') mark(nd, uf.u);
        else { if (st !== def) nd.st = st; nd.uf = uf; for (let u = 0; u < 8; u++) if (t !== 'sdc') mark(nd, u); }
        if (st !== def && nd.st === def) nd.st = st === 'fault' ? 'warn' : st;
      }
    }
    for (const nd of nodes) if (nd.iso && nd.st !== 'fault') nd.st = nd.st === 'off' ? 'off' : 'iso';
    // 推理容错演示（工作台"推理容错"页在 3D 里看）：这个柜的卡按推理服务的引擎状态显示。只影响显示，不进仿真状态
    const ov = this.serveOverlay;
    if (ov && ov.rack === r.id && alive) for (const nd of nodes) {
      let util = 0, bad = false, any = false;
      nd.npu.forEach((x, u) => { const o = ov.at(nd.n, u); if (!o) { x.st = 'standby'; return; } any = true; x.st = o.st; x.ft = o.text; x.part = o.part; if (o.st === 'fault' || o.st === 'iso' || o.st === 'off') x.freq = 0; util = Math.max(util, o.util); if (o.st !== 'ok' && o.st !== 'standby') bad = true; });
      nd.st = !any ? 'standby' : bad ? 'warn' : 'ok'; nd.util = util; nd.ft = any;
    }
    return nodes;
  },

  // 一个 NPU 的 36 个 AICore：频率、状态
  npuCores(r, n, u) {
    const nd = this.rackUnits(r)[n], x = nd.npu[u];
    const base = x.ft && (x.st === 'fault' || x.st === 'iso' || x.st === 'off') ? 0 : r.powered && !r.fault && !r.off ? r.freq : 0;
    return Array.from({ length: CORES_PER_NPU }, (_, c) => {
      const hit = x.uf && x.uf.kind === 'core' && x.uf.c === c, t = hit ? x.uf.mode.type : null;
      const whole = x.uf && x.uf.kind !== 'core' && x.uf.mode.type === 'hard';
      return { c, freq: whole || t === 'hard' ? 0 : hit && t === 'slow' ? base * x.uf.mode.slow : base, st: whole ? 'off' : t === 'hard' ? 'fault' : t === 'slow' ? 'slow' : t === 'sdc' && x.uf.detected ? 'sdc' : base <= 0 ? 'off' : base < 0.97 ? 'warn' : nd.iso ? 'iso' : 'ok', temp: r.temp + ((c * 7) % 5) * 0.7 - 1.4 + (hit && t === 'slow' ? -6 : 0) };
    });
  },

  // 单元（节点 / NPU / AICore / 光模块 / IO 转换刀片）的详情
  describeUnit(path) {
    const u = parseUnit(path), r = this.comps[u.rack];
    if (!r || r.type !== 'rack') return null;
    const sn = this.sns[r.sn], j = this.jobs.find((x) => x.sn === r.sn), rows = [], ufs = r.uf.filter((x) => !x.cleared && x.path.startsWith(path));
    const nd = u.n != null ? this.rackUnits(r)[u.n] : null;
    let status = 'ok', at = u.kind;
    if (u.kind === 'core') {
      const c = this.npuCores(r, u.n, u.u)[u.c];
      status = c.st === 'slow' ? 'warn' : c.st === 'sdc' ? 'fault' : c.st === 'iso' ? 'standby' : c.st;
      rows.push(['所属', `NPU ${u.u + 1} · 节点 ${u.n + 1} · ${r.short}`], ['频率', pct(c.freq)], ['结温', `${c.temp.toFixed(0)} °C`], ['状态', { ok: '正常', warn: '随整柜降频', slow: 'DVFS 异常降频', fault: '挂死', sdc: '已检出计算错误', off: '停止', iso: '所在节点已被隔离' }[c.st]]);
    } else if (u.kind === 'npu') {
      const x = nd.npu[u.u], cores = this.npuCores(r, u.n, u.u);
      status = x.st === 'slow' || x.st === 'recover' ? 'warn' : x.st === 'sdc' ? 'fault' : nd.iso || x.st === 'iso' ? 'standby' : x.st;
      if (x.ft) rows.push(['推理容错演示', x.ft]);
      rows.push(['所属', `节点 ${u.n + 1} · ${r.short}`], ['AICore', `${cores.filter((c) => c.st === 'ok' || c.st === 'warn').length} / ${CORES_PER_NPU} 正常`], ['最低核频率', pct(Math.min(...cores.map((c) => c.freq)))], ['训练 rank', `#${(r.idx * 8 + u.n) * 8 + u.u}（共 1024）`], ['HBM', x.part === 'hbm' && x.st === 'fault' ? '不可纠正错误' : '正常']);
    } else if (u.kind === 'node') {
      status = nd.st === 'slow' || nd.st === 'sdc' ? 'warn' : nd.st === 'iso' ? 'standby' : nd.st;
      rows.push(['所属', `${r.name}`], ['NPU', `${nd.npu.filter((x) => x.st === 'ok' || x.st === 'warn' || x.st === 'standby').length} / 8 正常`], ['角色', j ? (j.kind === 'train' ? `${j.name} 的 1 个 DP 域（8 rank）` : `${j.name} 的 1 组副本`) : '热备'], ['是否在任务中', nd.iso ? '已被隔离，等待硬件恢复后并入' : '是'], ['频率 / 结温', `${pct(nd.freq)} · ${nd.temp.toFixed(0)} °C`]);
    } else if (u.kind === 'opt') {
      const bad = r.uf.some((x) => !x.cleared && x.kind === 'opt' && x.o === u.o);
      status = bad ? 'fault' : 'ok';
      rows.push(['所属', r.name], ['位置', '互联刀片 1 · 平面 1 · 保护组 1'], ['状态', bad ? '链路 down' : '在线'], ['这个 2+2 保护组可用', `${r.linkUp} / 4`], ['本柜出柜光模块', '128 只 800G，32 个保护组']);
    } else if (u.kind === 'l1') {
      const bad = r.uf.some((x) => !x.cleared && x.kind === 'l1' && x.l === u.l);
      status = bad ? 'fault' : 'ok';
      rows.push(['所属', r.name], ['状态', bad ? '失效' : '在线'], ['对应节点', `节点 ${u.l * 4 + 1}–${u.l * 4 + 4}（半柜）`], ['作用', 'UB ↔ RoCE，8 张 UB 网卡接参数面'], ['互联带宽系数', pct(sn.net)]);
    } else if (u.kind === 'sfu') {
      const bad = r.uf.find((x) => !x.cleared && x.kind === 'sfu' && x.s === u.s);
      status = bad ? (bad.mode.bandwidth ? 'warn' : 'fault') : 'ok';
      rows.push(['所属', r.name], ['作用', `L1 交换 · 平面 ${u.s * 2 + 1}、${u.s * 2 + 2} · 32 个 800G 光口接互联柜 ${u.s + 1}`], ['状态', bad ? (bad.mode.bandwidth ? '互联芯片失效，这块刀片的出柜链路不可用' : '整板失效，整柜节点被隔离') : '在线'], ['本超节点出柜带宽', pct(sn.upFrac ?? 1)]);
    }
    if (ufs.length) rows.push(['当前故障', ufs.map((x) => x.mode.name).join('、')]);
    return { name: this.unitName(path), status, rows, injectable: true, fault: ufs.length > 0, layer: 'compute', type: 'unit', at, sn: r.sn, path };
  },
};
