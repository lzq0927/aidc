// 把一次故障讲成几步：故障 → 发现 → 保护 / 降级 → 恢复 → 结果。
// 只读仿真对象（事件、恢复阶梯记录、本次故障的汇总），不依赖界面；界面和命令行测试用同一份。
// 只讲主线：同一件事的几条记录并成一步（故障 + 保护隔离 + 监控告警；接管 + 过载），带 hide 的记录只进"全部事件"。
// 同一个 POD 里同时出的同一种故障（A、B 两路 UPS）并成一步；一次掉电中断了好几个业务时，只跟着最重要的那个训练任务讲，其余的带一句。
//
// 仿真写事件时用这几个字段告诉这里怎么讲（没有这些字段的事件只进"全部事件"）：
//   mech   这一步用的机制编号，标题取机制的短名
//   flow   'run' = 这一步开始、还没有结果；'done' = 它的结果。不写 = 一条记录就是完整的一步
//   ok     false = 这一步失败
//   join   'fault' = 并到同一个对象的故障那一步里；'<机制>|<对象>' = 并到那一步的结果里
//   story  不属于任何机制的一步，值是标题；cls 指定它的分类
//   title  覆盖机制短名的标题
//   hide   不讲
import { MECH, MODE, fmtReal, modeFor, mechFor } from '../data/library.ts';
import { STEP_SEC } from './workload.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type StepClass = 'fault' | 'detect' | 'protect' | 'degrade' | 'impact' | 'recover' | 'result';
export interface Step {
  id: string; t: number; t1?: number; cls: StepClass; stage: string; title: string; desc: string; res?: string;
  comp: string | null; mech?: string | null; cluster?: unknown; st: 'fault' | 'ok-fault' | 'run' | 'ok' | 'fail';
  job?: string | null; from?: string; to?: string; sn?: string; parts?: string[]; chart?: string | null; mode?: string; pod?: string | null; bad?: boolean;
}
const INC_MECH = new Set(['D-HARD', 'R-REPLAY', 'R-PROCESS', 'R-ELASTIC', 'R-CKPT', 'R-MANUAL', 'R-SDC', 'I-LB', 'R-MIGRATE']);   // 恢复阶梯里的这些步骤由 incident 记录给出，事件里不带 flow 的不重复算
export const CLS_NAME: Record<StepClass, string> = { fault: '故障', detect: '监控发现', protect: '冗余接管', degrade: '降级运行', impact: '业务影响', recover: '恢复', result: '结果' };
export const clsOf = (mech: string): StepClass => { const c = MECH[mech] ? MECH[mech].cls : 'recover'; return c === 'detect' ? 'detect' : c === 'protect' ? 'protect' : c === 'contain' && mech !== 'I-LB' ? 'degrade' : 'recover'; };
/** 下一代里设备换了：同一个机制的步骤标题跟着换；下一代才有的机制也在这里。 */
export const SHORT_G2: Record<string, string> = {
  'P-2N': '侧柜 CBU / BBU 接上', 'P-PSU': '另一路直流电源接管', 'C-STANDBY': '备机投入', 'C-PUMP': '另一台泵升速', 'P-BESS': '园区储能黑启动', 'P-CBU': 'CBU 支撑', 'P-SSCB': '固态断路器切除',
  'C-SPRAY': '绝热喷淋投入', 'C-TRIM': '补冷冷机起动', 'C-TMU2N': 'TMU 冗余接管', 'C-REFILL': 'TMU 不停机补液', 'I-PCAP': '削峰限频',
};
// 步骤标题用的短名
export const SHORT: Record<string, string> = {
  'C-LEAK': '漏液关断这台柜', 'C-RISER': '其余立管带走',
  'P-2N': 'UPS 转电池', 'P-OVL': 'UPS 短时过载', 'P-PSU': '另一路 UPS 接管', 'P-GEN': '柴发启动', 'C-STANDBY': '备机投入', 'C-PUMP': '其余 TMU 升速', 'C-TES': '蓄冷罐放冷',
  'P-MVTIE': '中压母联自投', 'P-LVTIE': '低压母联合闸', 'C-CUPS': '冷源 UPS 供电', 'C-FW': '备用风墙投入', 'R-SPARE': '热备超节点',
  'N-OPT': '光链路保护倒换', 'N-IC': '其余互联柜分担', 'S-EC': '纠删码降级读写', 'M-HA': '管理面主备倒换',
  'D-FAC': '设施监控告警', 'D-SLA': '业务监控告警', 'D-DEGR': '集群劣化检测', 'D-HARD': '中断检测', 'D-SLOW': '亚健康检测', 'D-SDC': '静默故障检测',
  'R-REPLAY': '重执行', 'R-PROCESS': '进程重调度', 'R-ELASTIC': '弹性恢复', 'R-MIGRATE': '任务倒换到热备超节点', 'R-SDC': '干净 step 恢复', 'R-CKPT': 'CKPT 回滚', 'R-MANUAL': '人工恢复',
  'I-PCAP': '功率封顶，NPU 降频', 'I-THERM': '过温降频', 'I-PRIO': '按优先级调度', 'I-LB': '摘除失效副本', 'M-REPAIR': '现场更换', 'C-CKPT': '保存检查点', 'SNAPSHOT': '保存快照并隔离慢节点',
};
// 恢复阶梯每一级在做什么（只说这一级本身，不说结果）
const INC_TEXT: Record<string, (inc: any, x: any) => string> = {
  'D-HARD': (inc) => `${inc.jobName} 暂停：${inc.where} 上的 rank 失联，同步训练无法完成当前 step。靠心跳丢失和错误日志检出并定位`,
  'R-REPLAY': () => '原地重执行出错的算子 / 通信：成功就从当前 step 继续，不回滚',
  'R-PROCESS': () => '重新拉起故障 rank 的进程并重新加载：成功就继续训练，不回滚',
  'R-ELASTIC': (inc) => `隔离故障资源所在的节点，重建通信域，让 ${inc.jobName} 在剩余节点上继续`,
  'R-CKPT': () => '从最近的检查点重新加载，再重算检查点之后的进度',
  'R-MIGRATE': (inc, x) => `${inc.where} 无法就地隔离，${inc.jobName} 换到热备超节点 ${x.to || ''} 从检查点重启`,
  'R-MANUAL': (inc, x) => `自动恢复没有成功${x.note ? `（${x.note}）` : ''}，转人工诊断处理`,
  'R-SDC': () => '从内存里的上一个干净 step 恢复，只重算被污染的几步，不回滚到检查点',
  'I-LB': (inc) => `${inc.jobName}：${inc.where} 上的副本失效，健康检查把它们从负载均衡摘除，流量分到其余副本`,
  'SNAPSHOT': (inc) => `${inc.jobName} 暂停并保存快照，准备隔离掉队的慢节点`,
};
// 步骤说明里去掉事件开头和标题重复的短标签（"功率封顶启动：…"）
const body = (msg: string) => msg.replace(/^[^：。，；（]{2,10}：/, '');

// 和不出故障相比，训练进度落后了多少（折成时间）
// A、B 两路说的是同一件事时并成一句（"UPS-A …A 路…" + "UPS-B …B 路…" → "UPS-A、UPS-B …A、B 两路…"）
const pairUp = (parts: string[]) => {
  const norm = (s: string) => s.replace(/UPS-[AB]/g, 'UPS-?').replace(/[AB] 路/g, '? 路'), out: string[] = [];
  for (const p of parts) {
    const k = out.findIndex((q) => q !== p && norm(q) === norm(p) && !q.includes('、UPS-'));
    if (k < 0) out.push(p); else out[k] = out[k].replace(/UPS-([AB])/g, (_m, a) => `UPS-${a}、UPS-${a === 'A' ? 'B' : 'A'}`).replace(/([AB]) 路/g, 'A、B 两路');
  }
  return out;
};
const behind = (j: any) => { const sec = (j.ideal - j.step) * STEP_SEC; return sec >= 30 ? `；和不出故障相比，进度一共落后约 ${fmtReal(Math.round(sec / 10) * 10)}` : ''; };

export function buildSteps(sim: any): Step[] {
  const ep = sim.ep; let out: Step[] = [];
  if (ep.state === 'none') return out;
  const G2 = sim.gen === 'gen2';
  const T0 = ep.start - 0.01, byKey = new Map<string, Step>(), faults = new Map<string, Step>();
  for (const e of sim.events) {
    const t = e.t + sim.t0;
    if (t < T0 || e.hide) continue;
    if (e.phase === 'fault') {
      const m = MODE[e.mode] && modeFor(MODE[e.mode], sim.gen), c = sim.comps[String(e.comp).split('/')[0]], pod = c ? c.pod : null;
      // 同一个 POD 里同一时刻的同一种故障：并成一步，标题里把对象列出来
      const twin = m && pod ? out.find((s) => s.cls === 'fault' && s.mode === m.id && s.pod === pod && t - s.t < 1) : null;
      if (twin) { twin.title = twin.title.replace('：', `、${c.short || c.name}：`); faults.set(e.comp, twin); continue; }
      const s: Step = { id: 'f' + e.id, t, cls: 'fault', stage: '故障', title: e.msg, desc: m ? `${m.symptom}。${m.effect}。` : '', comp: e.comp, st: 'fault', parts: [], mode: m ? m.id : undefined, pod };
      faults.set(e.comp, s); out.push(s);
      continue;
    }
    // 保护隔离、监控告警并到它所属的故障那一步里
    if (e.join === 'fault' && faults.has(e.comp)) { const f = faults.get(e.comp)!, parts = (f.parts ||= []); parts.push(body(e.msg)); f.res = pairUp(parts).join('；'); f.st = 'ok-fault'; if (e.ok === false) f.bad = true; continue; }
    if (e.story) { out.push({ id: 's' + e.id, t, cls: e.cls || 'protect', stage: e.cls === 'recover' ? '恢复' : '保护动作', title: e.story, desc: body(e.msg), comp: e.comp, st: 'ok' }); continue; }
    // 同一个机制的后续动作（柴发并机之后 ATS 切换）并到那一步的结果里
    if (e.join && byKey.has(e.join)) { const o = byKey.get(e.join)!; o.res = o.res ? `${o.res}；${body(e.msg)}` : body(e.msg); o.t1 = t; if (o.st === 'run') o.st = 'ok'; continue; }
    if (!e.mech || !MECH[e.mech] || (INC_MECH.has(e.mech) && !e.flow)) continue;
    const k = e.mech + '|' + e.comp, old = byKey.get(k);
    // 同一个机制在同一个对象上：run 之后的那条记录是它的结果
    if (old && old.st === 'run') { if (e.flow !== 'run') { old.st = e.ok === false ? 'fail' : 'ok'; old.t1 = t; old.res = body(e.msg); } continue; }
    if (old && e.flow !== 'run') continue;
    const cls: StepClass = e.cls || clsOf(e.mech);
    const s: Step = { id: 'e' + e.id, t, cls, stage: CLS_NAME[cls], title: e.title || (G2 && SHORT_G2[e.mech]) || SHORT[e.mech] || mechFor(MECH[e.mech], sim.gen).name, desc: body(e.msg), comp: e.comp, mech: e.mech, st: e.flow === 'run' ? 'run' : e.ok === false ? 'fail' : 'ok', from: e.from, to: e.to, sn: e.sn, cluster: e.cluster };
    byKey.set(k, s); out.push(s);
  }
  // 恢复阶梯：每一级一步，带成功 / 失败
  for (const inc of sim.incidents) {
    if (inc.t0 < T0) continue;
    inc.steps.forEach((x: any, k: number) => {
      const cls = x.mech === 'SNAPSHOT' ? 'recover' : clsOf(x.mech), em = x.mech === 'SNAPSHOT' ? 'R-ELASTIC' : x.mech;
      const ev = x.t1 != null ? sim.events.find((e: any) => e.mech === em && Math.abs(e.t + sim.t0 - x.t1) < 0.08 && (e.comp === inc.job || e.comp === inc.path)) : null;
      out.push({
        id: `i${inc.id}.${k}`, t: x.t0, t1: x.t1, cls, stage: CLS_NAME[cls], title: SHORT[x.mech] || x.name, desc: (INC_TEXT[x.mech] || (() => x.name))(inc, x),
        res: x.ok == null ? '' : ev ? body(ev.msg) : x.ok ? '完成' : `失败${x.note ? `：${x.note}` : ''}`, comp: x.mech === 'D-HARD' || x.mech === 'R-ELASTIC' || x.mech === 'I-LB' ? inc.path : inc.job,
        mech: x.mech === 'SNAPSHOT' ? null : x.mech, st: x.ok == null ? 'run' : x.ok ? 'ok' : 'fail', job: inc.job, from: x.from, to: x.to,
      });
    });
  }
  out.sort((a, b) => a.t - b.t);
  // 一次故障中断了好几个业务（整个 POD 掉电）：只跟着最重要的那个训练任务讲，其余业务的去向在它倒换那一步里带一句
  const evJob = (s: Step) => (s.id[0] === 'e' ? sim.jobs.find((j: any) => j.id === s.comp) : null);
  const hit: any[] = [...new Set(out.map(evJob).filter(Boolean))];
  if (hit.length > 1) {
    const lead = [...hit].sort((a, b) => (a.kind === 'train' ? 0 : 1) - (b.kind === 'train' ? 0 : 1) || a.prio - b.prio)[0];
    const rest = hit.filter((j) => j !== lead), mig = out.find((s) => evJob(s) === lead && s.mech === 'R-MIGRATE');
    if (mig) {
      const where = rest.map((j) => { const m = out.find((s) => evJob(s) === j && s.mech === 'R-MIGRATE' && s.to); return `${j.name} → ${m ? `超节点 ${m.to}` : '排队等热备'}`; });
      mig.res = [mig.res, `同时中断的另外 ${rest.length} 个业务也各自倒换：${where.join('，')}`].filter(Boolean).join('；');
    }
    out = out.filter((s) => { const j = evJob(s); return !j || j === lead; });
  }
  if (ep.state === 'contained' || ep.state === 'recovered') {
    const t = ep.start + (ep.hit && ep.svcRec != null ? ep.svcRec : ep.conRec ?? ep.redRec ?? 0);
    // 这次故障里被处理的那个业务（倒换 / 回滚 / 恢复阶梯的对象）
    const kinds = out.filter((s) => s.cls === 'fault').map((s) => sim.comps[String(s.comp).split('/')[0]]?.type);
    const hero = [...out].reverse().map((s) => sim.jobs.find((j: any) => j.id === (s.job || s.comp))).find(Boolean);
    out.push({
      id: 'result', t, cls: 'result', stage: '结果', title: ep.hit ? '业务恢复' : '业务无感', st: 'ok', comp: null, job: hero ? hero.id : null,
      desc: (ep.hit ? (hero ? `${hero.name} 在超节点 ${hero.sn} 正常运行${hero.kind === 'train' ? `，训练速度恢复${behind(hero)}` : ''}。` : '全部业务回到 SLA 以内。') : '业务全程没有受影响。')
        + (ep.state === 'recovered' ? '故障已消除，冗余恢复。' : kinds.length && kinds.every((k) => k === 'utility') ? '市电没有恢复，园区由柴发持续供电。' : '故障件保持隔离，系统在降级冗余下运行，等待更换。'),
    });
  }
  return out;
}

