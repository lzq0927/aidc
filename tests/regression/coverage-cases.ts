// 覆盖检查：故障模式库和可靠性机制库里的每一条，仿真里都要真的有对应的逻辑。
//  1. 当前一代适用的每条故障：能注入、有日志、部件状态有变化、讲解里有步骤；设施类故障另有一条“后果对不对”的断言。
//  2. 每条可开关的机制：列一个场景，开和关各跑一次，可观察的结果必须不同（表 TOGGLES）。
//  3. 每条结构性（不可开关）的机制：一条断言证明它在起作用（表 STRUCT）。
//  4. 几条两个故障叠加才看得出来的因果链（柴发分组、电池柜、补水放空、冷源 UPS、TMU、风墙、母联拒动）。
// 这一份是当前一代的；下一代的在 coverage-gen2-cases.ts，写法相同。
// 两种布局共用这一份：coverage.test.ts 跑 POD 布局，wuhu-coverage.test.ts 跑图纸布局。场景只用两种布局里都有的编号（分区 1、2，超节点 1-1）。
// 耗时和容量都是模型里的假设值（见 sim.js 顶部的常量），这里断言的是因果关系，不是这些数本身。
import { describe, expect, it } from 'vitest';
import { Sim, PRESETS, PODS, STANDBY, LAYOUT, MV_GROUPS, N_TMU, N_FW, GEN_SETS, BAT_CABS, genOf } from '../../src/sim/sim.js';
import { FAULT_MODES, MECHANISMS, forGen } from '../../src/data/library.ts';
import { buildSteps } from '../../src/sim/story.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type S = any;
const SEED = 42, WARMUP = 60;
const preset = (id: string) => (PRESETS as any[]).find((p) => p.id === id);
/** 新建一个仿真：先设机制开关，预跑 1 分钟，再执行 f（注入 + 往前走）。 */
const run = (f: (s: S) => void, mech: Record<string, boolean> = {}, opts: { seed?: number; gen?: string } = {}): S => {
  const s: S = new (Sim as any)(opts.seed ?? SEED, opts.gen ? { gen: opts.gen } : {});
  Object.assign(s.mech, mech); s.advance(WARMUP); f(s); return s;
};
const inj = (s: S, mode: string, ctx: Record<string, unknown> = { pod: '1' }) => { const t = s.pickTarget(mode, ctx); expect(s.inject(t, mode), `${mode} 注入到 ${t}`).toBeTruthy(); return t; };
const jobOn = (s: S, sn: string) => s.jobs.find((j: S) => j.home === sn);
const stages = (s: S) => s.incidents.flatMap((i: S) => i.steps.map((x: S) => x.mech));
const hit = (s: S, id: string) => s.mstat[id]?.n ?? 0;
const G1 = (s: S, k = 1) => s.pods['1'].mvGroups[k - 1];   // 分区 1 的第 k 个中压组
const others = PODS.filter((p: string) => p !== '1');

// ---------------------------------------------------------------- 1. 故障
/** 设施类故障注入 2 分钟后应该是什么样（s = 仿真，t = 注入位置）。没有列出来的只做通用检查。 */
const FAULT_EXPECT: Record<string, (s: S, t: string) => void> = {
  'UPS-hard': (s) => { expect(s.sns['1-1'].feeds).toBe(1); expect(s.comps.ups_1_1_A.mode).toBe('fault'); },
  'UPSINV-hard': (s) => { expect(s.comps.ups_1_1_A.mode).toBe('bypass'); expect(s.sns['1-1'].feeds).toBe(2); },
  'UPSMOD-hard': (s) => { const u = s.comps.ups_1_1_A; expect(u.modsOut).toBe(1); expect(u.mode).toBe('online'); expect(u.status).toBe('warn'); expect(s.sns['1-1'].feeds).toBe(2); expect(jobOn(s, '1-1').status).toBe('ok'); },
  'BAT-hard': (s) => { expect(s.comps.bat_1_1_A.cabsOut).toBe(1); expect(s.comps.bat_1_1_A.status).toBe('warn'); expect(s.comps.ups_1_1_A.mode).toBe('online'); },
  'BUSWAY-hard': (s) => { expect(s.sns['1-1'].feeds).toBe(1); expect(s.comps.ups_1_1_A.mode).toBe('online'); expect(s.comps.ups_1_1_A.feedOK).toBe(false); expect(s.comps.ups_1_1_B.takeover).toBe(true); expect(jobOn(s, '1-1').status).toBe('ok'); },
  'TX-hard': (s) => { expect(s.comps.tx_1_1_A.live).toBe(false); expect(s.sns['1-1'].lvt.closed).toBe(true); expect(s.comps.ups_1_1_A.mode).toBe('online'); expect(s.sns['1-1'].feeds).toBe(2); expect(hit(s, 'P-LVTIE')).toBe(1); },
  'LVT-hard': (s) => { expect(s.comps.lvt_1_1.status).toBe('fault'); expect(s.comps.lvt_1_1.closed).toBe(false); expect(s.sns['1-1'].feeds).toBe(2); },
  'MVF-hard': (s) => {
    const g = G1(s); expect(g.feeder.A.live).toBe(false); expect(g.tie.closed).toBe(true); expect(g.bus.A.live).toBe(true);
    for (const x of g.sns) { expect(x.txs.A.live).toBe(true); expect(x.lvt.closed).toBe(false); expect(x.upss[0].mode).toBe('online'); }
    expect(hit(s, 'P-MVTIE')).toBe(1); expect(hit(s, 'P-LVTIE')).toBe(0);   // 低压母联等上级，没有动
    const [lost, tied] = ['P-2N', 'P-MVTIE'].map((m) => s.events.find((e: S) => e.mech === m));   // 母线段失电（UPS 转电池）到母联合上隔 5 秒（假设）
    expect(lost.comp).toBe('mvb_1_1_A'); expect(tied.t - lost.t).toBeGreaterThan(4.9); expect(tied.t - lost.t).toBeLessThan(5.3);
  },
  'MVB-hard': (s) => {
    const g = G1(s); expect(g.bus.A.live).toBe(false); expect(g.tie.closed).toBe(false); expect(g.bus.B.live).toBe(true);
    for (const x of g.sns) { expect(x.txs.A.live).toBe(false); expect(x.lvt.closed).toBe(true); expect(x.upss[0].mode).toBe('online'); expect(x.feeds).toBe(2); }
    expect(hit(s, 'P-MVTIE')).toBe(0);
  },
  'MVT-hard': (s) => { expect(G1(s).tie.status).toBe('fault'); expect(G1(s).tie.closed).toBe(false); expect(G1(s).bus.A.live).toBe(true); },
  'UTIL-hard': (s) => { expect(s.comps.mv.source).toBe('gen'); for (const p of PODS) { expect(s.pods[p].mvSrc).toBe('gen'); expect(s.pods[p].feeds).toBe(2); expect(s.pods[p].cups.mode).toBe('online'); expect(s.pods[p].tfws).toBeLessThan(25.8); } },
  'GEN-hard': (s) => { expect(s.comps.gen2.setsOut).toBe(1); expect(s.comps.gen2.status).toBe('warn'); expect(s.comps.gen2.fault).toBe(false); },
  'GENBUS-hard': (s) => { expect(s.comps.genbus1.status).toBe('fault'); expect(s.comps.mv.source).toBe('utility'); },
  'CDU-hard': (s) => { expect(s.comps.cdu_1_1.flow).toBeLessThan(0.1); expect(s.sns['1-1'].racks.every((r: S) => r.off)).toBe(true); expect(s.sns['1-2'].temp).toBeLessThan(85); },
  'PUMP-hard': (s) => { const sn = s.sns['1-1']; expect(sn.pumps).toHaveLength(N_TMU); expect(sn.cdu.flow).toBeGreaterThan(0.97); expect(sn.pumps.filter((p: S) => p.boosted)).toHaveLength(N_TMU - 1); expect(sn.temp).toBeLessThan(85); },
  'CHILLER-hard': (s) => { expect(s.comps.ch_1_3.mode).toBe('running'); expect(s.pods['1'].tfws).toBeLessThan(26.5); },
  'TOWER-hard': (s) => { expect(s.comps.ct_1_1.mode).toBe('fault'); expect(s.pods['1'].capacity).toBeGreaterThan(s.pods['1'].heat); },
  'CUPS-hard': (s) => { expect(s.comps.cups_1.mode).toBe('bypass'); expect(s.pods['1'].coolOn).toBe(true); expect(s.pods['1'].tfws).toBeLessThan(25.8); },
  'FANWALL-hard': (s) => { expect(s.comps.fw_1_1.mode).toBe('fault'); expect(s.comps[`fw_1_${N_FW}`].mode).toBe('running'); expect(s.pods['1'].tair).toBeLessThan(26); },
  'CABLEAK-hard': (s, t) => { const c = s.comps[t], sn = s.sns['1-1']; expect(c.cut).toBe(true); expect(c.leak.cut).toBe(true); expect(sn.racks.filter((r: S) => !r.powered)).toHaveLength(1); expect(sn.cdu.flow).toBeGreaterThan(0.9); expect(c.level).toBeGreaterThan(0.8); expect(s.mstat['C-LEAK']).toMatchObject({ n: 1, ok: 1 }); },
  'RISER-hard': (s, t) => { expect(s.comps[t].absorbed).toBe(true); expect(s.pods['1'].riserLost).toBe(0); expect(s.pods['1'].capacity).toBeGreaterThan(s.pods['1'].heat); expect(s.pods['1'].tfws).toBeLessThan(25.8); expect(s.mstat['C-RISER']).toMatchObject({ n: 1, ok: 1 }); },
  'WATER-hard': (s) => { expect(s.comps.water.level).toBeLessThan(1); expect(s.comps.water.level).toBeGreaterThan(0.99); expect(s.pods['1'].capacity).toBeGreaterThan(s.pods['1'].heat); },
};

// ---------------------------------------------------------------- 2. 可开关的机制
/** 场景 + 开 / 关时的可观察结果。run = 注入并往前走；see = 读出要比较的结果；on / off = 预期。 */
interface Toggle { scene: string; run: (s: S) => void; see: (s: S) => unknown; on: unknown; off: unknown; mech?: Record<string, boolean>; seed?: number }
const moved = (sn: string) => (s: S) => { const j = jobOn(s, sn); return { 任务换了超节点: j.sn !== sn, 落在热备上: STANDBY.has(j.sn) }; };
const SN5 = preset('pod').faults[0][0].slice(4, -2).replace('_', '-');   // “两路 UPS 同时故障”用的超节点（两种布局不一样）
const TOGGLES: Record<string, Toggle> = {
  // ---- 供电 ----
  'P-GEN': { scene: '市电中断，60 秒后', run: (s) => { inj(s, 'UTIL-hard'); s.advance(60); }, see: (s) => s.comps.mv.source, on: 'gen', off: 'none' },
  'P-MVTIE': { scene: '一路 10kV 进线故障，30 秒后', run: (s) => { inj(s, 'MVF-hard'); s.advance(30); },
    see: (s) => ({ A段母线带电: G1(s).bus.A.live, 母联合上: G1(s).tie.closed, 低压母联合上: s.sns['1-1'].lvt.closed }), on: { A段母线带电: true, 母联合上: true, 低压母联合上: false }, off: { A段母线带电: false, 母联合上: false, 低压母联合上: true } },
  'P-LVTIE': { scene: '一台变压器故障，30 秒后', run: (s) => { inj(s, 'TX-hard'); s.advance(30); },
    see: (s) => ({ 母联合上: s.sns['1-1'].lvt.closed, UPS: s.comps.ups_1_1_A.mode }), on: { 母联合上: true, UPS: 'online' }, off: { 母联合上: false, UPS: 'battery' } },
  'I-PCAP': { scene: '另一侧两台模块检修时 UPS 故障，12 分钟后', run: (s) => { s.injectPreset(preset('ups_maint')); s.advance(720); },
    see: (s) => ({ 还有几路供电: s.sns['1-1'].feeds, 封顶过: hit(s, 'I-PCAP') > 0 }), on: { 还有几路供电: 1, 封顶过: true }, off: { 还有几路供电: 0, 封顶过: false } },
  // ---- 冷却 ----
  'C-STANDBY': { scene: '一组水力模块泵故障，2 分钟后', run: (s) => { inj(s, 'CHILLER-hard'); s.advance(120); }, see: (s) => s.comps.ch_1_3.mode, on: 'running', off: 'standby' },
  'C-PUMP': { scene: '一台 TMU 故障，30 秒后', run: (s) => { inj(s, 'PUMP-hard'); s.advance(30); }, see: (s) => Math.round(s.comps.cdu_1_1.flow * 100), on: 100, off: 75 },
  'C-CUPS': { scene: '市电中断，柴发并上之前（25 秒后）', run: (s) => { inj(s, 'UTIL-hard'); s.advance(25); },
    see: (s) => ({ 冷源在转: s.pods['1'].coolOn, 二次侧有流量: s.comps.cdu_1_1.flow > 0.9, 机柜过温: s.sns['1-1'].temp > 85 }), on: { 冷源在转: true, 二次侧有流量: true, 机柜过温: false }, off: { 冷源在转: false, 二次侧有流量: false, 机柜过温: true } },
  'C-FW': { scene: '一台风墙故障，15 分钟后', run: (s) => { inj(s, 'FANWALL-hard'); s.advance(900); },
    see: (s) => ({ 备机在转: s.comps[`fw_1_${N_FW}`].mode === 'running', 送风超过35度: s.pods['1'].tair > 35 }), on: { 备机在转: true, 送风超过35度: false }, off: { 备机在转: false, 送风超过35度: true } },
  'C-LEAK': { scene: '一台计算柜二次侧漏液，5 分钟后', mech: { 'R-MIGRATE': false }, run: (s) => { inj(s, 'CABLEAK-hard'); s.advance(300); },
    see: (s) => ({ 关断下电的柜数: s.sns['1-1'].racks.filter((r: S) => r.cut).length, 二次侧有流量: s.comps.cdu_1_1.flow > 0.9, 机柜全部下电: s.sns['1-1'].racks.every((r: S) => r.off) }),
    on: { 关断下电的柜数: 1, 二次侧有流量: true, 机柜全部下电: false }, off: { 关断下电的柜数: 0, 二次侧有流量: false, 机柜全部下电: true } },
  'C-RISER': { scene: '一对立管退出，2 分钟后（互带这一次带不带得动是抽样的，固定种子下是带得动）', run: (s) => { inj(s, 'RISER-hard'); s.advance(120); },
    see: (s) => ({ 其余立管带住: s.comps.riser_1_1.absorbed, 分区能力少了几对: s.pods['1'].riserLost }), on: { 其余立管带住: true, 分区能力少了几对: 0 }, off: { 其余立管带住: false, 分区能力少了几对: 1 } },
  'I-THERM': { scene: '一个超节点的 TMU 坏 3 台（流量剩三分之一），5 分钟后', run: (s) => { for (const n of [1, 2, 3]) s.inject(`cdu_1_1_p${n}`); s.advance(300); },
    see: (s) => ({ 降频过: hit(s, 'I-THERM') > 0, 机柜全部下电: s.sns['1-1'].racks.every((r: S) => r.off) }), on: { 降频过: true, 机柜全部下电: false }, off: { 降频过: false, 机柜全部下电: true } },
  // ---- 网络 ----
  'N-OPT': { scene: '一只出柜光模块失效，30 秒后', run: (s) => { inj(s, 'OPT-hard'); s.advance(30); }, see: (s) => s.incidents.length, on: 0, off: 1 },
  // ---- 检测 ----
  'D-SLOW': { scene: '一个节点亚健康，7 分钟后', run: (s) => { inj(s, 'NODE-slow'); s.advance(420); }, see: (s) => s.unitFaults[0].detected, on: true, off: false },
  'D-SDC': { scene: '一个计算核静默出错，30 秒后', run: (s) => { inj(s, 'CORE-sdc'); s.advance(30); }, see: (s) => s.unitFaults[0].detected, on: true, off: false },
  // ---- 恢复阶梯 ----
  'R-REPLAY': { scene: '一个计算核挂死，30 秒后（看恢复阶梯里有没有这一级）', run: (s) => { inj(s, 'CORE-hard'); s.advance(30); }, see: (s) => stages(s).includes('R-REPLAY'), on: true, off: false },
  'R-PROCESS': { scene: '训练进程异常退出，30 秒后', run: (s) => { inj(s, 'SW-hard'); s.advance(30); }, see: (s) => stages(s).includes('R-PROCESS'), on: true, off: false },
  'D-CLASSIFY': { scene: 'HBM 器件失效（硬件已坏），30 秒后：还去不去试进程重调度', run: (s) => { inj(s, 'MEMP-hard'); s.advance(30); }, see: (s) => stages(s).includes('R-PROCESS'), on: false, off: true },
  'R-ELASTIC': { scene: '一个计算节点宕机，3 分钟后', mech: { 'D-CLASSIFY': true }, run: (s) => { inj(s, 'CPU-hard'); s.advance(180); },
    see: (s) => ({ 隔离的节点数: s.sns['1-1'].iso.size, 任务还在原处: jobOn(s, '1-1').sn === '1-1' }), on: { 隔离的节点数: 1, 任务还在原处: true }, off: { 隔离的节点数: 0, 任务还在原处: false } },
  'R-MIGRATE': { scene: `超节点 ${SN5} 两路 UPS 同时故障，2 分钟后`, run: (s) => { s.injectPreset(preset('pod')); s.advance(120); }, see: moved(SN5), on: { 任务换了超节点: true, 落在热备上: true }, off: { 任务换了超节点: false, 落在热备上: false } },
  'R-SPARE': { scene: `超节点 ${SN5} 两路 UPS 同时故障，2 分钟后`, run: (s) => { s.injectPreset(preset('pod')); s.advance(120); },
    see: (s) => ({ ...moved(SN5)(s), 可用热备数: s.kpi.spare > 0 }), on: { 任务换了超节点: true, 落在热备上: true, 可用热备数: true }, off: { 任务换了超节点: false, 落在热备上: false, 可用热备数: false } },
  'R-SDC': { scene: '一个计算核静默出错并被在线检出，30 秒后', mech: { 'D-SDC': true }, run: (s) => { inj(s, 'CORE-sdc'); s.advance(30); }, see: (s) => stages(s).includes('R-SDC'), on: true, off: false },
  // ---- 隔离与降级 ----
  'I-PRIO': { scene: 'P2 批处理任务所在的超节点两路 UPS 故障，判定中断后 30 秒',
    run: (s) => { const j = s.jobs.find((x: S) => x.prio >= 2 && x.kind === 'train'), id = j.sn.replace('-', '_'); s._p2 = j; s.inject(`ups_${id}_A`); s.inject(`ups_${id}_B`); s.advance(45); },
    see: (s) => s._p2.sn === s._p2.home, on: true, off: false },
  // ---- 检查点 ----
  'C-TIER': { scene: '没有故障，跑满一个检查点周期（12 分钟）', run: (s) => s.advance(720), see: (s) => hit(s, 'C-TIER') > 0, on: true, off: false },
  'C-FAST': { scene: '没有故障，跑 6 分钟：离上一次保存最久的任务隔了多久', run: (s) => s.advance(360), see: (s) => Math.max(...s.jobs.filter((j: S) => j.kind === 'train').map((j: S) => j.ckptT)) <= 125, on: true, off: false },
  // ---- 维护 ----
  'M-REPAIR': { scene: '一路 UPS 故障，6 小时零 2 分钟后（UPS 的更换时间：公开数据的修理 2 小时 + 到场和备件等待 4 小时）', run: (s) => { inj(s, 'UPS-hard'); s.advance(6 * 3600 + 120); }, see: (s) => ({ 故障还在: s.hasFault('ups_1_1_A'), 几路供电: s.sns['1-1'].feeds }), on: { 故障还在: false, 几路供电: 2 }, off: { 故障还在: true, 几路供电: 1 } },
};

// ---------------------------------------------------------------- 3. 结构性的机制
/** 不可开关的机制：场景 + 一组断言，证明仿真里有这条逻辑。 */
const STRUCT: Record<string, { scene: string; check: () => void }> = {
  'P-2N': { scene: '变压器故障、低压母联关掉：这一侧 UPS 无缝转电池，电压不掉，业务正常', check: () => {
    const s = run((x) => { inj(x, 'TX-hard'); x.advance(30); }, { 'P-LVTIE': false }), u = s.comps.ups_1_1_A;
    expect(u.mode).toBe('battery'); expect(u.volt).toBeGreaterThan(390); expect(u.soc).toBeLessThan(1); expect(s.sns['1-1'].feeds).toBe(2); expect(jobOn(s, '1-1').status).toBe('ok'); expect(hit(s, 'P-2N')).toBeGreaterThan(0);
  } },
  'P-BYP': { scene: 'UPS 逆变器故障：转静态旁路，这一路不断电', check: () => {
    const s = run((x) => { inj(x, 'UPSINV-hard'); x.advance(30); });
    expect(s.comps.ups_1_1_A.mode).toBe('bypass'); expect(s.sns['1-1'].feeds).toBe(2); expect(s.mstat['P-BYP']).toMatchObject({ n: 1, ok: 1 });
  } },
  'P-OVL': { scene: '剩下的一路 UPS 超过额定容量：先靠短时过载能力顶住，不马上跳闸', check: () => {
    const s = run((x) => { x.injectPreset(preset('ups_maint')); x.advance(3); }, { 'I-PCAP': false });
    expect(s.sns['1-1'].ovl).toBeGreaterThan(0); expect(s.sns['1-1'].feeds).toBe(1); expect(s.events.some((e: S) => e.mech === 'P-OVL')).toBe(true);
    s.advance(700); expect(s.sns['1-1'].feeds).toBe(0); expect(s.mstat['P-OVL']).toMatchObject({ ok: 0 });   // 没有功率封顶把负载降下来：10 分钟后超时跳闸
  } },
  'P-PSU': { scene: '一路 UPS 故障：机柜电源框切到另一路，机柜不断电', check: () => {
    const s = run((x) => { inj(x, 'UPS-hard'); x.advance(30); });
    expect(hit(s, 'P-PSU')).toBe(1); expect(s.sns['1-1'].racks.every((r: S) => r.powered)).toBe(true); expect(s.comps.ups_1_1_B.load).toBeGreaterThan(s.sns['1-2'].upss[1].load * 1.5);
  } },
  'N-IC': { scene: '一个互联柜故障：其余平面分担，任务不中断', check: () => {
    const s = run((x) => { inj(x, 'FABRIC-hard'); x.advance(30); });
    expect(hit(s, 'N-IC')).toBe(1); expect(s.sns['1-1'].icUp).toBe(3); expect(s.sns['1-1'].net).toBeGreaterThan(0.5); expect(jobOn(s, '1-1').state).toBe('running');
  } },
  'S-EC': { scene: '一个存储柜故障：纠删码降级运行', check: () => { const s = run((x) => { inj(x, 'STORAGE-hard'); x.advance(30); }); expect(s.pods['1'].stoState).toBe('degraded'); expect(hit(s, 'S-EC')).toBe(1); } },
  'M-HA': { scene: '主用管理柜故障：约 30 秒后备用接管', check: () => { const s = run((x) => { inj(x, 'MGMT-hard'); x.advance(60); }); expect(s.pods['1'].mgmtAct).toBe(1); expect(s.pods['1'].ctl).toBe('ok'); expect(hit(s, 'M-HA')).toBe(1); } },
  'D-FAC': { scene: '设施故障约 2 秒后监控告警并定位', check: () => {
    const s = run((x) => { inj(x, 'BUSWAY-hard'); x.advance(10); }), e = s.events.find((x: S) => x.mech === 'D-FAC');
    expect(e.comp).toBe('bw_1_1_A'); expect(e.t - s.events[0].t).toBeCloseTo(2, 1);
  } },
  'D-SLA': { scene: '功率封顶后训练变慢：业务监控告警', check: () => { const s = run((x) => { x.injectPreset(preset('ups_maint')); x.advance(20); }); expect(hit(s, 'D-SLA')).toBeGreaterThan(0); expect(jobOn(s, '1-1').thr).toBeLessThan(0.9); } },
  'D-DEGR': { scene: '整体降频持续 30 秒：判定集群劣化', check: () => { const s = run((x) => { x.injectPreset(preset('ups_maint')); x.advance(60); }); expect(hit(s, 'D-DEGR')).toBe(1); expect(s.events.find((e: S) => e.mech === 'D-DEGR').cluster.verdict).toBe('uniform'); } },
  'D-HARD': { scene: '一个计算节点宕机：10 秒检出', check: () => { const s = run((x) => { inj(x, 'CPU-hard'); x.advance(15); }); expect(hit(s, 'D-HARD')).toBe(1); expect(s.incidents[0].steps[0]).toMatchObject({ mech: 'D-HARD', ok: true }); } },
  'R-CKPT': { scene: '节点宕机、弹性恢复之后：回滚到最近一次检查点', check: () => {
    const s = run((x) => { inj(x, 'CPU-hard'); x.advance(400); }, { 'D-CLASSIFY': true }), j = jobOn(s, '1-1');
    expect(stages(s)).toContain('R-CKPT'); expect(hit(s, 'R-CKPT')).toBeGreaterThan(0); expect(j.lostTotal).toBeGreaterThan(0); expect(j.state).toBe('running');
  } },
  'R-MANUAL': { scene: '弹性恢复和任务倒换都关掉：节点宕机后只能转人工，4 小时后恢复', check: () => {
    const s = run((x) => { inj(x, 'CPU-hard'); x.advance(60); }, { 'D-CLASSIFY': true, 'R-ELASTIC': false, 'R-MIGRATE': false }), j = jobOn(s, '1-1');
    expect(stages(s)).toContain('R-MANUAL'); expect(j.state).toBe('incident');
    s.advance(14400); expect(j.state).toBe('running'); expect(hit(s, 'R-MANUAL')).toBe(1);
  } },
  'I-POD': { scene: '分区 1 的两组水力模块泵故障、冷源 UPS 也故障：只有分区 1 的供水温度上升，别的分区不受影响', check: () => {
    const s = run((x) => { x.inject('ch_1_1'); x.inject('ch_1_2'); x.inject('cups_1'); x.advance(300); });
    expect(s.pods['1'].tfws).toBeGreaterThan(26); expect(s.pods['1'].coolRed).toBe('不足');
    for (const p of others) { expect(s.pods[p].tfws).toBeLessThan(25.8); expect(s.pods[p].coolRed).toBe('N+1'); expect(s.pods[p].cups.mode).toBe('online'); expect(s.pods[p].health).toBe('ok'); }
  } },
  'I-LB': { scene: '推理服务所在的节点宕机：摘除失效副本，服务不中断', check: () => {
    const s0: S = new (Sim as any)(SEED), j0 = s0.jobs.find((j: S) => j.kind === 'infer');
    const s = run((x) => { inj(x, 'CPU-hard', { sn: j0.sn }); x.advance(30); }), j = s.jobs.find((x: S) => x.id === j0.id);
    expect(hit(s, 'I-LB')).toBe(1); expect(s.sns[j.sn].iso.size).toBe(1); expect(j.state).toBe('running'); expect(j.thr).toBeGreaterThan(0.9);
  } },
  'C-CKPT': { scene: '没有故障：每 10 分钟保存一次检查点', check: () => {
    const s: S = new (Sim as any)(SEED), before = new Map(s.jobs.map((j: S) => [j.id, j.ckptStep]));
    s.advance(720);
    for (const j of s.jobs.filter((x: S) => x.kind === 'train')) { expect(j.ckptStep).toBeGreaterThan(before.get(j.id) as number); expect(j.ckptT).toBeLessThanOrEqual(605); }
  } },
};

export function coverage() {
  describe(`覆盖检查（${LAYOUT} 布局）· 故障模式`, () => {
    const modes = forGen(FAULT_MODES, 'gen1');
    it('当前一代适用 48 条；设施类（供电 / 冷却）的每一条都列了后果断言', () => {
      expect(modes).toHaveLength(48);
      const fac = modes.filter((m) => (m.layer === 'power' && m.at !== 'rack') || m.layer === 'cooling').map((m) => m.id).sort();
      expect(Object.keys(FAULT_EXPECT).sort()).toEqual(fac);
    });
    it.each(modes.map((m) => [m.id, m] as const))('%s：能注入，有日志、状态变化和讲解步骤', (_id, m) => {
      const sim: S = new (Sim as any)(SEED); sim.advance(WARMUP);
      const target = sim.pickTarget(m.id, { pod: '1' }), before = JSON.stringify(sim.describe(target)), n0 = sim.events.length;
      expect(target, '注入位置').toBeTruthy();
      expect(sim.inject(target, m.id), `注入到 ${target}`).toBeTruthy();
      expect(sim.hasFault(target)).toBe(true);
      sim.advance(120);
      // 日志：第一条是故障本身，之后至少还有一条（保护动作、监控告警或业务影响）
      const ev = sim.events.slice(n0);
      expect(ev[0]).toMatchObject({ phase: 'fault', mode: m.id }); expect(ev.length).toBeGreaterThan(1);
      // 状态变化：详情面板读到的内容变了
      expect(JSON.stringify(sim.describe(target))).not.toBe(before);
      // 讲解：第一步是这条故障
      const steps = buildSteps(sim);
      expect(steps.length).toBeGreaterThan(0); expect(steps[0]).toMatchObject({ cls: 'fault', mode: m.id });
      expect(sim.ep.state).not.toBe('none');
      FAULT_EXPECT[m.id]?.(sim, target);
    });
    it('只属于当前一代的故障，在下一代里注入不了（那些部件没有建）', () => {
      const g2: S = new (Sim as any)(SEED, { gen: 'gen2' });
      for (const m of FAULT_MODES.filter((x) => x.gen === 'gen1')) expect(g2.inject(g2.pickTarget(m.id, { pod: '1' }), m.id), m.id).toBeNull();
      for (const id of ['cups_1', 'lvt_1_1', 'mvf_1_1_A', 'mvb_1_1_A', 'mvt_1_1', 'bw_1_1_A', 'fw_1_1', 'water', 'genbus1', 'cdu_1_1_p3']) expect(g2.comps[id], id).toBeUndefined();
      expect(g2.sns['1-1'].pumps).toHaveLength(2);
      g2.setGen('gen1'); expect(g2.comps.cups_1).toBeTruthy(); expect(g2.comps.bess).toBeUndefined(); expect(g2.sns['1-1'].pumps).toHaveLength(N_TMU);
    });
  });

  describe(`覆盖检查（${LAYOUT} 布局）· 可开关的机制：开和关结果不同`, () => {
    it('机制库里标了可开关的，表里每条都有', () => expect(Object.keys(TOGGLES).sort()).toEqual(forGen(MECHANISMS, 'gen1').filter((m) => m.toggle).map((m) => m.id).sort()));
    it.each(Object.entries(TOGGLES))('%s', (id, c) => {
      const at = (flag: boolean) => c.see(run(c.run, { ...c.mech, [id]: flag }, { seed: c.seed }));
      const on = at(true), off = at(false);
      expect(on, `${c.scene} · 开`).toEqual(c.on); expect(off, `${c.scene} · 关`).toEqual(c.off);
      expect(on).not.toEqual(off);
    });
  });

  describe(`覆盖检查（${LAYOUT} 布局）· 结构性的机制`, () => {
    it('机制库里不可开关的，表里每条都有', () => expect(Object.keys(STRUCT).sort()).toEqual(forGen(MECHANISMS, 'gen1').filter((m) => !m.toggle).map((m) => m.id).sort()));
    it.each(Object.entries(STRUCT))('%s', (_id, c) => c.check());
  });

  describe(`覆盖检查（${LAYOUT} 布局）· 部件和因果链`, () => {
    it('规格里的部件都建了，编号和字段对得上', () => {
      const s: S = new (Sim as any)(SEED), z = s.pods['1'], sn = s.sns['1-1'];
      expect(z.mvGroups).toHaveLength(MV_GROUPS.length); expect(z.fws).toHaveLength(N_FW); expect(z.cups).toBe(s.comps.cups_1); expect(z.tair).toBeCloseTo(25, 1); expect(z.gen).toBe(s.comps[`gen${genOf('1')}`]);
      z.mvGroups.forEach((g: S, k: number) => {
        expect(g.g).toBe(k + 1); expect(g.tie).toBe(s.comps[`mvt_1_${k + 1}`]); expect(g.tie.closed).toBe(false);
        for (const side of ['A', 'B']) { expect(g.feeder[side]).toBe(s.comps[`mvf_1_${k + 1}_${side}`]); expect(g.bus[side]).toBe(s.comps[`mvb_1_${k + 1}_${side}`]); expect(g.bus[side].live).toBe(true); }
        for (const x of g.sns) expect(x.mvg).toBe(k + 1);
      });
      expect(z.mvGroups.flatMap((g: S) => g.sns)).toEqual(z.sns);   // 每个超节点恰好属于一个中压组
      expect(sn.lvt).toBe(s.comps.lvt_1_1); expect(sn.bws.A).toBe(s.comps.bw_1_1_A); expect(sn.bws.B).toBe(s.comps.bw_1_1_B); expect(sn.pumps.map((p: S) => p.id)).toEqual([1, 2, 3, 4].map((n) => `cdu_1_1_p${n}`));
      expect(s.comps.ups_1_1_A.modsOut).toBe(0); expect(s.comps.bat_1_1_A).toMatchObject({ cabsOut: 0, injectable: true }); expect(s.comps.water.level).toBe(1);
      // 每组柴发带固定的分区，合起来正好是全部分区
      for (let i = 1; i <= 4; i++) { expect(s.comps[`gen${i}`]).toMatchObject({ setsOut: 0 }); expect(s.comps[`genbus${i}`].type).toBe('genbus'); }
      expect(s.gens.flatMap((g: S) => g.zones).sort()).toEqual([...PODS].sort());
      expect(s.comps.gen1.zones).toEqual(LAYOUT === 'wuhu' ? ['1'] : ['1', '2', '3', '4']);
      // 新部件在详情面板里都读得出来
      for (const id of ['mvf_1_1_A', 'mvb_1_1_A', 'mvt_1_1', 'lvt_1_1', 'bw_1_1_A', 'bat_1_1_A', 'gen1', 'genbus1', 'cups_1', 'fw_1_1', 'water', 'cdu_1_1', 'cdu_1_1_p4', 'sec_1_1', 'riser_1_1', 'riser_1_8']) expect(s.describe(id).rows.length, id).toBeGreaterThan(1);
      expect(s.kpi.alarms).toBe(0); expect(s.kpi.podOk).toBe(PODS.length);
    });

    it('柴发一台起机失败由组内备用补位；同组再坏一台，这一组带不动，只有它带的分区没有柴发', () => {
      const one = run((x) => { x.inject('gen1'); x.inject('utility'); x.advance(60); });
      expect(one.comps.gen1.mode).toBe('running'); for (const p of PODS) expect(one.pods[p].mvLive).toBe(true);
      const two = run((x) => { x.inject('gen1'); x.inject('gen1'); x.inject('utility'); x.advance(60); });
      expect(two.comps.gen1).toMatchObject({ setsOut: 2, mode: 'fault' }); expect(two.comps.mv.source).toBe('gen');
      for (const p of PODS) expect(two.pods[p].mvLive, p).toBe(genOf(p) !== 1);
      expect(two.comps.ups_1_1_A.mode).toBe('battery'); expect(two.comps[`ups_${others.find((p: string) => genOf(p) !== 1)}_1_A`].mode).toBe('online');
    });

    it('并机母线故障 + 市电中断：这一组带的分区 UPS 电池放空后掉电，别的分区正常', () => {
      // 电池柜只留 1 个（备电时间按比例缩到五分之一），让“放空”在几分钟里发生
      const s = run((x) => {
        for (const u of x.pods['1'].upss) for (let k = 0; k < BAT_CABS - 1; k++) x.inject(u.bat);
        x.inject('genbus1'); x.inject('utility'); x.advance(480);
      }, { 'R-MIGRATE': false });
      expect(s.comps.gen1.mode).toBe('fault'); expect(s.comps.gen1.setsOut).toBe(0); expect(s.pods['1'].mvSrc).toBe('none');
      // 带着业务的超节点已经放空掉电；空载的热备超节点耗电少，电池还能再撑一会儿
      const loaded = s.pods['1'].sns.filter((x: S) => !STANDBY.has(x.id));
      expect(loaded.every((x: S) => x.feeds === 0 && x.upss.every((u: S) => u.mode === 'dead'))).toBe(true);
      const far = others.filter((p: string) => genOf(p) !== 1);
      for (const p of far) { expect(s.pods[p].mvSrc).toBe('gen'); expect(s.pods[p].feeds).toBe(2); expect(s.pods[p].upss.every((u: S) => u.mode === 'online')).toBe(true); expect(s.pods[p].tfws).toBeLessThan(25.8); }
      expect(s.events.some((e: S) => e.comp === 'gen1' && e.mech === 'P-GEN' && e.ok === false && e.msg.includes('并机母线故障'))).toBe(true);
      // 这个分区的冷源 UPS 在放电（10 分钟，假设），还没有放空
      expect(s.pods['1'].cups.mode).toBe('battery'); expect(s.pods['1'].cups.soc).toBeLessThan(0.5);
    });

    it('电池柜：坏得越多备电越短；全坏则输入一断这一路立即掉电', () => {
      const soc = (n: number) => { const s = run((x) => { for (let k = 0; k < n; k++) x.inject('bat_1_1_A'); x.inject('tx_1_1_A'); x.advance(60); }, { 'P-LVTIE': false }); return s.comps.ups_1_1_A; };
      const u0 = soc(0), u2 = soc(2), u5 = soc(BAT_CABS);
      expect(u0.mode).toBe('battery'); expect(u2.mode).toBe('battery');
      expect((1 - u2.soc) / (1 - u0.soc)).toBeCloseTo(BAT_CABS / (BAT_CABS - 2), 1);   // 5 柜剩 3 柜：放电快到 5/3 倍
      expect(u5.mode).toBe('dead'); expect(u5.soc).toBe(0);
      expect(run((x) => { for (let k = 0; k <= BAT_CABS; k++) x.inject('bat_1_1_A'); }).comps.bat_1_1_A.cabsOut).toBe(BAT_CABS);   // 坏完以后不能再注入
    });

    it('UPS 模块：每坏一台这一侧容量少五分之一；另一侧失电时靠功率封顶；修复后恢复', () => {
      const s = run((x) => { x.inject('ups_1_1_B', 'UPSMOD-hard'); x.inject('ups_1_1_B', 'UPSMOD-hard'); x.inject('ups_1_1_A'); x.advance(20); });
      expect(s.comps.ups_1_1_B.modsOut).toBe(2); expect(s.sns['1-1'].feeds).toBe(1); expect(s.sns['1-1'].capFreq).toBeLessThan(0.8); expect(hit(s, 'I-PCAP')).toBeGreaterThan(0);
      s.repair('ups_1_1_B'); expect(s.comps.ups_1_1_B.modsOut).toBe(0); expect(s.hasFault('ups_1_1_B')).toBe(false);
      // 组合场景“模块检修”用的是同一个字段；检修退出的不算故障，修复也不会把它们放回来
      const m = run((x) => { x.injectPreset(preset('ups_maint')); x.advance(5); });
      expect(m.comps.ups_1_1_B.modsOut).toBe(2); expect(m.hasFault('ups_1_1_B')).toBe(false); m.repair('ups_1_1_B'); expect(m.comps.ups_1_1_B.modsOut).toBe(2);
    });

    it('进线故障 + 中压母联拒动：母线段转供不了，各超节点的低压母联接住', () => {
      const s = run((x) => { x.inject('mvt_1_1'); x.inject('mvf_1_1_A'); x.advance(30); }), g = G1(s);
      expect(g.tie.closed).toBe(false); expect(g.bus.A.live).toBe(false); expect(s.mstat['P-MVTIE']).toMatchObject({ n: 1, ok: 0 });
      for (const x of g.sns) { expect(x.lvt.closed).toBe(true); expect(x.upss[0].mode).toBe('online'); }
      // 进线修好：母线段恢复，低压母联分开
      s.repair('mvf_1_1_A'); s.advance(10);
      expect(g.bus.A.live).toBe(true); for (const x of g.sns) { expect(x.lvt.closed).toBe(false); expect(x.txs.A.live).toBe(true); }
    });

    it('变压器故障 + 低压母联拒动：这一侧 UPS 靠电池，放空后另一路独自带', () => {
      const s = run((x) => { for (let k = 0; k < BAT_CABS - 1; k++) x.inject('bat_1_1_A'); x.inject('lvt_1_1'); x.inject('tx_1_1_A'); x.advance(30); });
      expect(s.sns['1-1'].lvt.closed).toBe(false); expect(s.comps.ups_1_1_A.mode).toBe('battery'); expect(s.mstat['P-LVTIE']).toMatchObject({ n: 1, ok: 0 });
      s.advance(600); expect(s.comps.ups_1_1_A.mode).toBe('dead'); expect(s.sns['1-1'].feeds).toBe(1); expect(jobOn(s, '1-1').status).toBe('ok');
    });

    it('冷源 UPS 故障 + 市电中断：这个分区的冷源在柴发并上之前停机，别的分区靠各自的冷源 UPS 不停', () => {
      const s = run((x) => { x.inject('cups_1'); x.inject('utility'); x.advance(20); });
      expect(s.pods['1'].coolOn).toBe(false); expect(s.comps.cups_1.mode).toBe('dead'); expect(s.comps.cdu_1_1.flow).toBeLessThan(0.2); expect(s.comps.ct_1_1.mode).toBe('nopower');
      for (const p of others) { expect(s.pods[p].coolOn).toBe(true); expect(s.pods[p].cups.mode).toBe('battery'); expect(s.comps[`cdu_${p}_1`].flow).toBeGreaterThan(0.9); }
      s.advance(120);   // 柴发并上：冷源恢复供电，重新启动
      expect(s.pods['1'].coolOn).toBe(true); expect(s.comps.cups_1.mode).toBe('bypass'); expect(s.comps.cdu_1_1.flow).toBeGreaterThan(0.9);
    });

    it('冷源 UPS 的电池放空（柴发关掉）：冷源停机 → 供水温度上升、二次侧断流 → 机柜过温降频 → 保护下电', () => {
      const s = run((x) => { x.inject('utility'); x.advance(590); }, { 'P-GEN': false, 'R-MIGRATE': false });
      expect(s.pods['1'].cups.mode).toBe('battery'); expect(s.pods['1'].coolOn).toBe(true); expect(s.pods['1'].tfws).toBeLessThan(25.8); expect(s.sns['1-1'].temp).toBeLessThan(85);
      s.advance(150);
      expect(s.pods['1'].cups).toMatchObject({ mode: 'dead', soc: 0 }); expect(s.pods['1'].coolOn).toBe(false); expect(s.pods['1'].tfws).toBeGreaterThan(27);
      expect(hit(s, 'I-THERM')).toBeGreaterThan(0); expect(s.sns['1-1'].racks.every((r: S) => r.off)).toBe(true);
      expect(s.sns['1-1'].feeds).toBe(2);   // IT 的 UPS 电池还有电，是冷却先撑不住
    });

    it('TMU：坏 1 台流量不变；坏 2 台流量不足（约三分之二），机柜温度上升；公共部分故障则断流', () => {
      const one = run((x) => { x.inject('cdu_1_1_p1'); x.advance(300); }), two = run((x) => { x.inject('cdu_1_1_p1'); x.inject('cdu_1_1_p2'); x.advance(300); });
      expect(one.comps.cdu_1_1.flow).toBeGreaterThan(0.97); expect(two.comps.cdu_1_1.flow).toBeCloseTo(2 / 3, 1);
      expect(two.sns['1-1'].temp).toBeGreaterThan(one.sns['1-1'].temp + 8); expect(two.comps.cdu_1_1.status).toBe('warn');
      expect(two.events.some((e: S) => e.comp === 'cdu_1_1' && e.msg.includes('流量不足'))).toBe(true);
    });

    it('风墙：坏 2 台送风温度超过 35°C 告警；坏 3 台超过 40°C，这个分区的机柜限频到 90%，别的分区不受影响', () => {
      const two = run((x) => { x.inject('fw_1_1'); x.inject('fw_1_2'); x.advance(900); });
      expect(two.pods['1'].tair).toBeGreaterThan(35); expect(two.pods['1'].tair).toBeLessThan(40); expect(two.pods['1'].airCap).toBe(1); expect(two.kpi.alarms).toBeGreaterThan(2);
      const three = run((x) => { x.inject('fw_1_1'); x.inject('fw_1_2'); x.inject('fw_1_3'); x.advance(900); });
      expect(three.pods['1'].tair).toBeGreaterThan(40); expect(three.pods['1'].airCap).toBe(0.9);
      for (const r of three.pods['1'].racks) expect(r.limit).toBeLessThanOrEqual(0.9);
      expect(three.events.some((e: S) => e.mech === 'I-THERM' && e.msg.includes('限频到 90%'))).toBe(true);
      expect(three.pods['2'].tair).toBeLessThan(26); expect(three.pods['2'].airCap).toBe(1);
    });

    it('补水中断：日志里有倒计时；蓄水 12 小时（假设）放空后全园区冷却塔散热量降到 0，供水温度上升；补水恢复后回落', () => {
      const s = run((x) => { x.inject('water'); x.advance(12 * 3600 - 60); });
      const log = s.events.filter((e: S) => e.comp === 'water').map((e: S) => e.msg).join('\n');
      expect(log).toContain('够用约 12 小时（假设）'); expect(log).toContain('还能撑约 6 小时'); expect(log).toContain('还能撑约 1 小时');
      expect(s.comps.water.level).toBeGreaterThan(0); for (const p of PODS) expect(s.pods[p].tfws).toBeLessThan(25.8);
      s.advance(180);
      expect(s.comps.water.level).toBe(0); for (const p of PODS) { expect(s.pods[p].capacity).toBe(0); expect(s.pods[p].tfws).toBeGreaterThan(27); expect(s.pods[p].coolRed).toBe('不足'); }
      s.repair('water'); s.advance(60);
      for (const p of PODS) expect(s.pods[p].capacity).toBeGreaterThan(0);
      expect(s.comps.water.level).toBeGreaterThan(0);
    });

    it('计算柜漏液：约 30 秒（假设）关断这一台，别的柜和别的超节点不受影响；修好以后这台柜重新上电', () => {
      const s = run((x) => { inj(x, 'CABLEAK-hard'); x.advance(20); }), c = s.comps.sec_1_1, sn = s.sns['1-1'];
      expect(c.cut).toBe(false); expect(c.level).toBeLessThan(1); expect(sn.racks.every((r: S) => r.powered)).toBe(true);   // 还没检出：在漏，液位在降
      s.advance(20);
      expect(c.cut).toBe(true); expect(sn.racks.filter((r: S) => !r.powered).map((r: S) => r.id)).toEqual([c.leak.id]);
      expect(s.events.some((e: S) => e.mech === 'C-LEAK' && e.comp === c.leak.id && e.msg.includes('约 30 秒，假设'))).toBe(true);
      s.advance(120); expect(c.level).toBe(1); expect(sn.cdu.flow).toBeGreaterThan(0.9); expect(s.sns['1-2'].racks.every((r: S) => r.powered)).toBe(true);
      const lk = c.leak; s.repair('sec_1_1'); s.advance(10);
      expect(lk.cut).toBe(false); expect(lk.powered).toBe(true); expect(c.leak).toBeNull();
    });

    it('计算柜漏液、检测关断关掉：约 3 分钟（假设）液位到保护线，TMU 停泵，整个超节点断流；别的超节点不受影响', () => {
      const s = run((x) => { inj(x, 'CABLEAK-hard'); x.advance(170); }, { 'C-LEAK': false, 'R-MIGRATE': false }), c = s.comps.sec_1_1;
      expect(c.dry).toBeFalsy(); expect(c.level).toBeLessThan(0.1); expect(s.comps.cdu_1_1.flow).toBeGreaterThan(0.9);
      s.advance(20);
      expect(c.dry).toBe(true); expect(s.comps.cdu_1_1.flow).toBeLessThan(0.1); expect(s.events.some((e: S) => e.comp === 'sec_1_1' && e.msg.includes('停泵保护'))).toBe(true);
      s.advance(300); expect(s.sns['1-1'].racks.every((r: S) => r.off)).toBe(true); expect(s.comps.cdu_1_2.flow).toBeGreaterThan(0.9); expect(s.sns['1-2'].temp).toBeLessThan(85);
      expect(hit(s, 'C-LEAK')).toBe(0);
    });

    it('立管：互带这一次没带得动，或者已经有一对靠互带顶着时再坏一对，分区能带走的热量少八分之一；修好后恢复，别的分区不受影响', () => {
      const cap0 = run(() => {}).pods['1'].capacity;
      const f = run((x) => { x.forceFail('C-RISER'); inj(x, 'RISER-hard'); x.advance(60); });
      expect(f.comps.riser_1_1.absorbed).toBe(false); expect(f.pods['1'].riserLost).toBe(1); expect(f.mstat['C-RISER']).toMatchObject({ n: 1, ok: 0 });
      expect(f.pods['1'].capacity).toBeLessThan(cap0); expect(f.pods['2'].riserLost).toBe(0); expect(f.pods['2'].capacity).toBe(cap0);
      expect(f.events.some((e: S) => e.mech === 'C-RISER' && e.ok === false && e.msg.includes('没有带得动'))).toBe(true);
      f.repair('riser_1_1'); f.advance(10); expect(f.pods['1'].riserLost).toBe(0); expect(f.pods['1'].capacity).toBe(cap0);
      const two = run((x) => { x.inject('riser_1_1'); x.advance(10); x.inject('riser_1_2'); x.advance(60); });
      expect(two.comps.riser_1_1.absorbed).toBe(true); expect(two.comps.riser_1_2.absorbed).toBe(false); expect(two.pods['1'].riserLost).toBe(1);
      expect(two.mstat['C-RISER']).toMatchObject({ n: 1, ok: 1 });   // 第二对没有再抽样：互带只够顶一对（假设）
      expect(two.events.some((e: S) => e.comp === 'riser_1_2' && e.msg.includes('互带只够顶一对'))).toBe(true);
    });

    it('柴发机组数：每组 9 台，坏完为止', () => {
      const s: S = new (Sim as any)(SEED); let n = 0; while (s.inject('gen3')) n++;
      expect(n).toBe(GEN_SETS); expect(s.comps.gen3.setsOut).toBe(GEN_SETS); s.repair('gen3'); expect(s.comps.gen3.setsOut).toBe(0);
    });
  });
}
