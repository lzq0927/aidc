// 覆盖检查 · 下一代设施（800V 直流 + 侧柜 + 园区储能，空冷岛 + 喷淋 + 补冷冷机 + 蓄冷罐，TMU）。写法和 coverage-cases.ts（当前一代）相同：
//  1. 下一代适用的每条设施故障：能注入、有日志、部件状态有变化、讲解里有步骤，另有一条“后果对不对”的断言。
//  2. 供电、制冷两层每条可开关的机制：列一个场景，开和关各跑一次，可观察的结果必须不同（表 TOGGLES）。
//  3. 供电、制冷两层每条结构性的机制：一条断言证明它在起作用（表 STRUCT）。
//  4. 几条两个故障叠加、或者按需动作这一次失败才看得出来的因果链。
// 计算、网络、存储、管理这几层的机制两代共用同一份逻辑，已经在当前一代的覆盖检查里断言，这里不重复。
// 下一代没有图纸：结构、容量、时间都是假设（见 sim.js 顶部的常量和 docs/design/12），这里断言的是因果关系，不是这些数本身。
// 两种布局共用这一份：coverage-gen2.test.ts 跑 POD 布局，wuhu-coverage-gen2.test.ts 跑图纸布局。
import { describe, expect, it } from 'vitest';
import { Sim, PRESETS_GEN2, PODS, STANDBY, LAYOUT, N_CT, N_CH, N_HM, BBU_PACKS, PSU_MODS, RACKS_PER_SN, repairSecondsOf } from '../../src/sim/sim.js';
import { FAULT_MODES, MECHANISMS, forGen, modeOfType, modeFor, mechFor, MODE, MECH } from '../../src/data/library.ts';
import { buildSteps } from '../../src/sim/story.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type S = any;
const SEED = 42, WARMUP = 60;
const preset = (id: string) => (PRESETS_GEN2 as any[]).find((p) => p.id === id);
/** 新建一个下一代的仿真：先设机制开关和“这一次失败”，预跑 1 分钟，再执行 f。 */
const run = (f: (s: S) => void, mech: Record<string, boolean> = {}, fail: string[] = []): S => {
  const s: S = new (Sim as any)(SEED, { gen: 'gen2' });
  Object.assign(s.mech, mech); for (const id of fail) s.forceFail(id, 1);
  s.advance(WARMUP); f(s); return s;
};
const inj = (s: S, mode: string, ctx: Record<string, unknown> = { pod: '1' }) => { const t = s.pickTarget(mode, ctx); expect(s.inject(t, mode), `${mode} 注入到 ${t}`).toBeTruthy(); return t; };
const jobOn = (s: S, sn: string) => s.jobs.find((j: S) => j.home === sn);
const hit = (s: S, id: string) => s.mstat[id]?.n ?? 0;
const said = (s: S, re: RegExp) => s.events.some((e: S) => re.test(e.msg));
const others = PODS.filter((p: string) => p !== '1');
const FACILITY = (m: { layer: string }) => m.layer === 'power' || m.layer === 'cooling';

// ---------------------------------------------------------------- 1. 故障
/** 设施类故障注入 2 分钟后应该是什么样。 */
const FAULT_EXPECT: Record<string, (s: S, t: string) => void> = {
  'UTIL-hard': (s) => { expect(s.comps.mv.source).toBe('gen'); expect(s.mstat['P-BESS']).toMatchObject({ n: 1, ok: 1 }); for (const p of PODS) { expect(s.pods[p].feeds).toBe(2); expect(s.pods[p].tfws).toBeLessThan(25.8); } },
  'GEN-hard': (s, t) => { expect(s.comps[t].status).toBe('fault'); expect(s.comps.mv.source).toBe('utility'); },
  'SST-hard': (s) => { expect(s.comps.tx_1_1_A.live).toBe(false); expect(s.comps.ups_1_1_A.mode).toBe('battery'); expect(s.comps.ups_1_1_A.soc).toBeLessThan(1); expect(s.sns['1-1'].feeds).toBe(2); expect(jobOn(s, '1-1').status).toBe('ok'); },
  'DCBUS-hard': (s) => { expect(s.comps.ups_1_1_A.mode).toBe('fault'); expect(s.sns['1-1'].feeds).toBe(1); expect(s.comps.ups_1_1_B.takeover).toBe(true); expect(jobOn(s, '1-1').status).toBe('ok'); },
  'DCSHORT-hard': (s) => { const sn = s.sns['1-1']; expect(s.comps.scb_1_1_A_1.open).toBe(true); expect(sn.feeds).toBe(2); expect(sn.rowFeeds).toEqual([1, 2]); expect(sn.racks.every((r: S) => r.powered)).toBe(true); expect(s.mstat['P-SSCB']).toMatchObject({ n: 1, ok: 1 }); },
  'SSCB-hard': (s) => { const sn = s.sns['1-1']; expect(s.comps.scb_1_1_A_1.open).toBe(true); expect(sn.rowFeeds).toEqual([1, 2]); expect(sn.racks.every((r: S) => r.powered)).toBe(true); expect(hit(s, 'P-SSCB')).toBe(0); expect(hit(s, 'P-PSU')).toBe(1); },
  'CBU-hard': (s) => { const u = s.comps.ups_1_1_A; expect(s.comps.cbu_1_1_A.status).toBe('fault'); expect(u.mode).toBe('online'); expect(u.volt).toBeGreaterThan(720); expect(u.volt).toBeLessThan(785); expect(s.comps.ups_1_1_B.volt).toBeGreaterThan(790); expect(s.sns['1-1'].feeds).toBe(2); },
  'BBU-hard': (s) => { expect(s.comps.bat_1_1_A.cabsOut).toBe(1); expect(s.comps.bat_1_1_A.status).toBe('warn'); expect(s.comps.ups_1_1_A.mode).toBe('online'); },
  'DCDC-hard': (s, t) => { const r = s.comps[t]; expect(r.psuOut).toBe(1); expect(r.limit).toBe(1); expect(r.status).toBe('warn'); expect(jobOn(s, '1-1').status).toBe('ok'); },
  'BESS-hard': (s) => { expect(s.comps.bess.status).toBe('fault'); expect(s.comps.mv.source).toBe('utility'); },
  'BESSGFM-hard': (s) => { expect(s.comps.bess.status).toBe('fault'); expect(s.comps.bess.fmode).toBe('BESSGFM-hard'); expect(s.comps.mv.source).toBe('utility'); },
  'DRY-hard': (s) => { expect(s.comps.ct_1_1.mode).toBe('fault'); expect(s.pods['1'].towers.filter((u: S) => u.mode === 'running').length).toBe(s.pods['1'].nCT); expect(s.pods['1'].capacity).toBeGreaterThan(s.pods['1'].heat); expect(s.pods['1'].tfws).toBeLessThan(25.8); },
  'SPRAY-hard': (s) => { expect(s.comps.spray_1.status).toBe('fault'); expect(s.pods['1'].tfws).toBeLessThan(25.8); expect(s.pods['1'].coolRed).toBe('N+1'); },
  'TRIM-hard': (s) => { expect(s.comps.ch_1_1.mode).toBe('fault'); expect(s.pods['1'].tfws).toBeLessThan(25.8); },
  'TES-hard': (s) => { expect(s.comps.tes_1.status).toBe('fault'); expect(s.pods['1'].tfws).toBeLessThan(25.8); },
  'HMP-hard': (s) => { expect(s.comps.hm_1_1.mode).toBe('fault'); expect(s.comps[`hm_1_${N_HM}`].mode).toBe('running'); expect(s.pods['1'].tfws).toBeLessThan(26.5); },
  'TMU-hard': (s) => { expect(s.comps.cdu_1_1.absorbed).toBe(true); expect(s.comps.cdu_1_1.flow).toBeGreaterThan(0.9); expect(s.mstat['C-TMU2N']).toMatchObject({ n: 1, ok: 1 }); expect(s.sns['1-1'].temp).toBeLessThan(85); },
  'TMUPUMP-hard': (s) => { const sn = s.sns['1-1']; expect(sn.pumps).toHaveLength(2); expect(sn.cdu.flow).toBeGreaterThan(0.97); expect(sn.pumps[1].boosted).toBe(true); expect(sn.temp).toBeLessThan(85); },
  'RISER-hard': (s, t) => { expect(s.comps[t].absorbed).toBe(true); expect(s.pods['1'].riserLost).toBe(0); expect(s.pods['1'].tfws).toBeLessThan(25.8); expect(s.comps.tes_1.out).toBe(0); expect(s.mstat['C-RISER']).toMatchObject({ n: 1, ok: 1 }); },
  'SECLEAK-hard': (s) => { const c = s.comps.sec_1_1; expect(c.level).toBe(1); expect(c.reserve).toBeLessThan(1); expect(c.reserve).toBeGreaterThan(0.98); expect(s.comps.cdu_1_1.flow).toBeGreaterThan(0.9); expect(hit(s, 'C-REFILL')).toBe(1); },
};

// ---------------------------------------------------------------- 2. 可开关的机制
interface Toggle { scene: string; run: (s: S) => void; see: (s: S) => unknown; on: unknown; off: unknown; mech?: Record<string, boolean> }
const TOGGLES: Record<string, Toggle> = {
  // ---- 供电 ----
  'P-GEN': { scene: '市电中断，60 秒后：谁在带中压母线', run: (s) => { inj(s, 'UTIL-hard'); s.advance(60); }, see: (s) => s.comps.mv.source, on: 'gen', off: 'bess' },
  'P-BESS': { scene: '市电中断，10 秒后（柴发还没并上）', run: (s) => { inj(s, 'UTIL-hard'); s.advance(10); },
    see: (s) => ({ 中压: s.comps.mv.source, 直流电源: s.comps.ups_1_1_A.mode }), on: { 中压: 'bess', 直流电源: 'online' }, off: { 中压: 'none', 直流电源: 'battery' } },
  'P-CBU': { scene: '一台固态变压器故障，1 秒后：这一路母线有没有瞬时跌落', run: (s) => { inj(s, 'SST-hard'); s.advance(1); },
    see: (s) => ({ A路还在供电: s.comps.ups_1_1_A.feedOK, 几路供电: s.sns['1-1'].feeds }), on: { A路还在供电: true, 几路供电: 2 }, off: { A路还在供电: false, 几路供电: 1 } },
  'P-SSCB': { scene: '直流支路短路，30 秒后', run: (s) => { inj(s, 'DCSHORT-hard'); s.advance(30); },
    see: (s) => ({ 母线段A: s.comps.ups_1_1_A.mode, 第2排的A路: s.sns['1-1'].rowFeeds[1] }), on: { 母线段A: 'online', 第2排的A路: 2 }, off: { 母线段A: 'fault', 第2排的A路: 1 } },
  'I-PCAP': { scene: 'CBU-B 失效 + 直流母线 A 故障，2 分钟后', run: (s) => { s.injectPreset(preset('g2_cbu')); s.advance(120); },
    see: (s) => ({ 还有几路供电: s.sns['1-1'].feeds, 限频过: hit(s, 'I-PCAP') > 0 && s.mstat['I-PCAP'].ok > 0 }), on: { 还有几路供电: 1, 限频过: true }, off: { 还有几路供电: 0, 限频过: false } },
  // ---- 冷却 ----
  'C-STANDBY': { scene: '一组一次泵故障，2 分钟后', run: (s) => { inj(s, 'HMP-hard'); s.advance(120); }, see: (s) => s.comps[`hm_1_${N_HM}`].mode, on: 'running', off: 'standby' },   // 图纸布局每象限 13 台干冷器，坏一台余下的仍够用，备机不用起，所以用泵组来看
  'C-PUMP': { scene: 'TMU 一台循环泵故障，30 秒后', run: (s) => { inj(s, 'TMUPUMP-hard'); s.advance(30); }, see: (s) => Math.round(s.comps.cdu_1_1.flow * 100), on: 100, off: 50 },
  'C-TES': { scene: '储能已经故障时市电中断，柴发并上之前（20 秒后）', run: (s) => { s.inject('bess'); inj(s, 'UTIL-hard'); s.advance(20); },
    see: (s) => ({ 蓄冷罐在放冷: s.comps.tes_1.out > 0, 供水温度上升: s.pods['1'].tfws > 25.8 }), on: { 蓄冷罐在放冷: true, 供水温度上升: false }, off: { 蓄冷罐在放冷: false, 供水温度上升: true } },
  'C-SPRAY': { scene: '室外 36°C，10 分钟后', run: (s) => { s.heatWave(36); s.advance(600); },
    see: (s) => ({ 喷淋: s.comps.spray_1.mode, 开了补冷冷机: s.pods['1'].chillers.some((c: S) => c.want) }), on: { 喷淋: 'running', 开了补冷冷机: false }, off: { 喷淋: 'standby', 开了补冷冷机: true } },
  'C-TRIM': { scene: '室外 40°C，1 小时后', run: (s) => { s.heatWave(40); s.advance(3600); },
    see: (s) => ({ 补冷冷机在转: s.pods['1'].chillers.some((c: S) => c.mode === 'running'), 蓄冷罐放空: s.comps.tes_1.level <= 0, 供水超过27度: s.pods['1'].tfws > 27 }),
    on: { 补冷冷机在转: true, 蓄冷罐放空: false, 供水超过27度: false }, off: { 补冷冷机在转: false, 蓄冷罐放空: true, 供水超过27度: true } },
  'C-RISER': { scene: '一对一次侧立管退出，2 分钟后（互带这一次带不带得动是抽样的，固定种子下是带得动）', run: (s) => { inj(s, 'RISER-hard'); s.advance(120); },
    see: (s) => ({ 其余立管带住: s.comps.riser_1_1.absorbed, 分区能力少了几对: s.pods['1'].riserLost }), on: { 其余立管带住: true, 分区能力少了几对: 0 }, off: { 其余立管带住: false, 分区能力少了几对: 1 } },
  'C-TMU2N': { scene: 'TMU 主控制器故障，30 秒后', run: (s) => { inj(s, 'TMU-hard'); s.advance(30); }, see: (s) => s.comps.cdu_1_1.flow > 0.9, on: true, off: false },
  'C-REFILL': { scene: '二次侧漏液，10 分钟后', run: (s) => { inj(s, 'SECLEAK-hard'); s.advance(600); },
    see: (s) => ({ 液位正常: s.comps.sec_1_1.level > 0.99, 二次侧有流量: s.comps.cdu_1_1.flow > 0.9 }), on: { 液位正常: true, 二次侧有流量: true }, off: { 液位正常: false, 二次侧有流量: false } },
  'I-THERM': { scene: 'TMU 泵升速接管关掉、一台循环泵故障（流量剩一半），10 分钟后', mech: { 'C-PUMP': false }, run: (s) => { inj(s, 'TMUPUMP-hard'); s.advance(600); },
    see: (s) => ({ 降频过: hit(s, 'I-THERM') > 0, 结温超过90度: s.sns['1-1'].temp > 90 }), on: { 降频过: true, 结温超过90度: false }, off: { 降频过: false, 结温超过90度: true } },
};

// ---------------------------------------------------------------- 3. 结构性的机制
const STRUCT: Record<string, { scene: string; check: () => void }> = {
  'P-2N': { scene: '固态变压器故障：这一路侧柜无缝接上，母线电压不掉，业务正常；BBU 放空后另一路独自带', check: () => {
    const s = run((x) => { inj(x, 'SST-hard'); x.advance(30); }), u = s.comps.ups_1_1_A;
    expect(u.mode).toBe('battery'); expect(u.volt).toBeGreaterThan(770); expect(u.soc).toBeLessThan(1); expect(s.sns['1-1'].feeds).toBe(2); expect(jobOn(s, '1-1').status).toBe('ok'); expect(hit(s, 'P-2N')).toBeGreaterThan(0);
    s.advance(900); expect(u.mode).toBe('dead'); expect(s.sns['1-1'].feeds).toBe(1); expect(jobOn(s, '1-1').status).toBe('ok');
  } },
  'P-PSU': { scene: '一段直流母线故障：柜内 DC/DC 电源框切到另一路，机柜不断电', check: () => {
    const s = run((x) => { inj(x, 'DCBUS-hard'); x.advance(30); });
    expect(hit(s, 'P-PSU')).toBe(1); expect(s.sns['1-1'].racks.every((r: S) => r.powered)).toBe(true); expect(s.comps.ups_1_1_B.load).toBeGreaterThan(s.sns['1-2'].upss[1].load * 1.5);
  } },
  'D-FAC': { scene: '设施故障约 2 秒后监控告警并定位', check: () => {
    const s = run((x) => { inj(x, 'SSCB-hard'); x.advance(10); }), e = s.events.find((x: S) => x.mech === 'D-FAC');
    expect(e.comp).toBe('scb_1_1_A_1'); expect(e.t - s.events[0].t).toBeCloseTo(2, 1);
  } },
  'I-POD': { scene: '分区 1 的两组一次泵故障：只有分区 1 的供水温度上升，别的分区不受影响', check: () => {
    const s = run((x) => { x.inject('hm_1_1'); x.inject('hm_1_2'); x.advance(300); });
    expect(s.pods['1'].tfws).toBeGreaterThan(26); expect(s.pods['1'].coolRed).toBe('不足');
    for (const p of others) { expect(s.pods[p].tfws).toBeLessThan(25.8); expect(s.pods[p].coolRed).toBe('N+1'); expect(s.pods[p].health).toBe('ok'); }
  } },
};

export function coverageGen2() {
  const modes = forGen(FAULT_MODES, 'gen2'), fac = modes.filter((m) => FACILITY(m) && m.at !== 'rack');
  describe(`覆盖检查 · 下一代（${LAYOUT} 布局）· 故障模式`, () => {
    it('下一代适用的设施故障（供电 / 冷却）每一条都列了后果断言；当前一代专有的不在里面', () => {
      expect(Object.keys(FAULT_EXPECT).sort()).toEqual(fac.map((m) => m.id).sort());
      expect(fac.filter((m) => m.gen === 'gen2')).toHaveLength(17);
      expect(modes.some((m) => m.gen === 'gen1')).toBe(false);
    });
    it.each(fac.map((m) => [m.id, m] as const))('%s：能注入，有日志、状态变化和讲解步骤', (_id, m) => {
      const sim: S = new (Sim as any)(SEED, { gen: 'gen2' }); sim.advance(WARMUP);
      const target = sim.pickTarget(m.id, { pod: '1' }), before = JSON.stringify(sim.describe(target)), n0 = sim.events.length;
      expect(target, '注入位置').toBeTruthy();
      expect(sim.inject(target, m.id), `注入到 ${target}`).toBeTruthy();
      expect(sim.hasFault(target)).toBe(true);
      sim.advance(120);
      const ev = sim.events.slice(n0);
      expect(ev[0]).toMatchObject({ phase: 'fault', mode: m.id }); expect(ev.length).toBeGreaterThan(1);
      expect(JSON.stringify(sim.describe(target))).not.toBe(before);
      const steps = buildSteps(sim);
      expect(steps.length).toBeGreaterThan(0); expect(steps[0]).toMatchObject({ cls: 'fault', mode: m.id });
      expect(sim.ep.state).not.toBe('none');
      FAULT_EXPECT[m.id](sim, target);
      // 修复以后回到正常（蓄电、蓄冷回充不算故障）
      sim.repair(String(target).split('/')[0]); sim.advance(1800);
      expect(sim.hasFault(target)).toBe(false); expect(sim.sns['1-1'].feeds).toBe(2); expect(sim.comps.cdu_1_1.flow).toBeGreaterThan(0.9); expect(sim.pods['1'].tfws).toBeLessThan(25.8);
    });
    it('下一代专有的故障，在当前一代里注入不了（那些部件没有建）；点设备注入时用的默认故障模式按代际取', () => {
      const g1: S = new (Sim as any)(SEED);
      for (const m of FAULT_MODES.filter((x) => x.gen === 'gen2')) { const t = g1.pickTarget(m.id, { pod: '1' }); expect(t && g1.inject(t, m.id), m.id).toBeFalsy(); }
      for (const id of ['bess', 'cbu_1_1_A', 'scb_1_1_A_1', 'spray_1', 'tes_1', 'hm_1_1']) expect(g1.comps[id], id).toBeUndefined();
      expect(g1.comps.sec_1_1.type).toBe('sec'); expect(modeOfType('sec', 'gen1')).toBe('CABLEAK-hard'); expect(modeOfType('sec', 'gen2')).toBe('SECLEAK-hard');   // 二次侧环路两代都建，漏液是各自的一条
      const g2: S = new (Sim as any)(SEED, { gen: 'gen2' });
      for (const c of Object.values(g2.comps) as S[]) {
        const id = modeOfType(c.type, 'gen2');
        if (!id) continue;
        expect(MODE[id].gen, `${c.type} → ${id}`).not.toBe('gen1');
        if (c.type !== 'rack' && c.type !== 'ic' && c.type !== 'sto' && c.type !== 'mgmt') expect(MODE[id].at, `${c.type} → ${id}`).toBe(c.type);
      }
      // 同一种部件上的另一条故障模式要指定了才注入；不是这种部件的故障模式不收
      expect(g2.inject('scb_1_1_A_1', 'DCBUS-hard')).toBeNull(); expect(g2.inject('bess', 'BESSGFM-hard')).toBeTruthy();
      // 两代共用的条目在下一代里换了说法
      expect(modeFor(MODE['GEN-hard'], 'gen2').effect).toContain('4 组需 3 组'); expect(modeFor(MODE['GEN-hard'], 'gen1').effect).toContain('每组 9 台');
      expect(mechFor(MECH['P-2N'], 'gen2').name).toContain('800V'); expect(mechFor(MECH['P-2N'], 'gen1').name).toContain('UPS');
    });
  });

  describe(`覆盖检查 · 下一代（${LAYOUT} 布局）· 可开关的机制：开和关结果不同`, () => {
    it('下一代适用的供电 / 冷却机制里标了可开关的，表里每条都有', () => expect(Object.keys(TOGGLES).sort()).toEqual(forGen(MECHANISMS, 'gen2').filter((m) => m.toggle && FACILITY(m)).map((m) => m.id).sort()));
    it.each(Object.entries(TOGGLES))('%s', (id, c) => {
      const at = (flag: boolean) => c.see(run(c.run, { ...c.mech, [id]: flag }));
      const on = at(true), off = at(false);
      expect(on, `${c.scene} · 开`).toEqual(c.on); expect(off, `${c.scene} · 关`).toEqual(c.off);
      expect(on).not.toEqual(off);
    }, 300_000);
    it('现场维修更换：一段直流母线故障，到了更换时间以后恢复双路', () => {
      const wait = (repairSecondsOf('ups', 'gen2') as number) + 120;
      const at = (flag: boolean) => { const s = run((x) => { inj(x, 'DCBUS-hard'); x.advance(wait); }, { 'M-REPAIR': flag }); return { 故障还在: s.hasFault('ups_1_1_A'), 几路供电: s.sns['1-1'].feeds }; };
      expect(at(true)).toEqual({ 故障还在: false, 几路供电: 2 }); expect(at(false)).toEqual({ 故障还在: true, 几路供电: 1 });
    }, 300_000);
  });

  describe(`覆盖检查 · 下一代（${LAYOUT} 布局）· 结构性的机制`, () => {
    it('下一代适用的供电 / 冷却 / 设施监控机制里不可开关的，表里每条都有', () => expect(Object.keys(STRUCT).sort()).toEqual(forGen(MECHANISMS, 'gen2').filter((m) => !m.toggle && (FACILITY(m) || m.id === 'D-FAC')).map((m) => m.id).sort()));
    it.each(Object.entries(STRUCT))('%s', (_id, c) => c.check());
  });

  describe(`覆盖检查 · 下一代（${LAYOUT} 布局）· 部件和因果链`, () => {
    it('下一代的部件都建了，编号和字段对得上，详情面板读得出来', () => {
      const s: S = new (Sim as any)(SEED, { gen: 'gen2' }), z = s.pods['1'], sn = s.sns['1-1'];
      expect(z.hms).toHaveLength(N_HM); expect(z.chillers).toHaveLength(N_CH); expect(z.towers).toHaveLength(N_CT); expect(z.tes).toBe(s.comps.tes_1); expect(z.spray).toBe(s.comps.spray_1);
      expect(z.chillers.every((c: S) => c.mode === 'standby')).toBe(true); expect(z.tes.level).toBe(1); expect(z.spray.mode).toBe('standby');
      expect(sn.scbs.A.map((b: S) => b.id)).toEqual(['scb_1_1_A_1', 'scb_1_1_A_2']); expect(sn.sec).toBe(s.comps.sec_1_1); expect(sn.rowFeeds).toEqual([2, 2]);
      expect(sn.racks.filter((r: S) => r.row === 0)).toHaveLength(RACKS_PER_SN / 2);
      expect(s.comps.bat_1_1_A).toMatchObject({ cabsOut: 0, injectable: true }); expect(s.comps.cbu_1_1_A.charge).toBe(1);
      for (const id of ['bess', 'tx_1_1_A', 'ups_1_1_A', 'bat_1_1_A', 'cbu_1_1_A', 'scb_1_1_A_1', 'gen1', 'ct_1_1', 'ch_1_1', 'spray_1', 'tes_1', 'hm_1_1', 'cdu_1_1', 'cdu_1_1_p1', 'sec_1_1', 'rack_1_1_1']) expect(s.describe(id).rows.length, id).toBeGreaterThan(1);
      expect(s.kpi.alarms).toBe(0); expect(s.kpi.podOk).toBe(PODS.length);
    });

    it('BBU 模组：坏得越多备电越短；全坏只剩 CBU 的十几秒；CBU 也不可用则输入一断立即掉电', () => {
      const u = (n: number, t: number, mech = {}) => run((x) => { for (let k = 0; k < n; k++) x.inject('bat_1_1_A'); x.inject('tx_1_1_A'); x.advance(t); }, mech).comps.ups_1_1_A;
      const u0 = u(0, 60), u2 = u(2, 60);
      expect(u0.mode).toBe('battery'); expect((1 - u2.soc) / (1 - u0.soc)).toBeCloseTo(BBU_PACKS / (BBU_PACKS - 2), 1);
      expect(u(BBU_PACKS, 5).mode).toBe('battery'); expect(u(BBU_PACKS, 120).mode).toBe('dead');   // 只剩 CBU：撑几秒到几十秒（看负载）
      expect(u(BBU_PACKS, 1, { 'P-CBU': false }).mode).toBe('dead');
      expect(run((x) => { for (let k = 0; k <= BBU_PACKS; k++) x.inject('bat_1_1_A'); }).comps.bat_1_1_A.cabsOut).toBe(BBU_PACKS);   // 坏完以后不能再注入
    });

    it('柜内 DC/DC 电源模块：坏 1 个备用补位；坏 2 个这一柜限频到 80%，整个任务被拖慢；全坏整柜掉电；修复后恢复', () => {
      const s = run((x) => { x.inject('rack_1_1_1', 'DCDC-hard'); x.inject('rack_1_1_1', 'DCDC-hard'); x.advance(15); }), r = s.comps.rack_1_1_1, j = jobOn(s, '1-1');
      expect(r.psuOut).toBe(2); expect(r.limit).toBeCloseTo(0.8, 2); expect(s.comps.rack_1_1_2.limit).toBe(1); expect(j.speed).toBeLessThan(0.85); expect(j.speed).toBeGreaterThan(0.75);
      expect(said(s, /限频到 80%/)).toBe(true);
      s.repair('rack_1_1_1'); s.advance(60); expect(r.psuOut).toBe(0); expect(r.limit).toBe(1); expect(s.hasFault('rack_1_1_1')).toBe(false);
      const dead = run((x) => { for (let k = 0; k < PSU_MODS + 1; k++) x.inject('rack_1_1_1', 'DCDC-hard'); x.advance(5); }).comps.rack_1_1_1;
      expect(dead.psuOut).toBe(PSU_MODS); expect(dead.powered).toBe(false);
    });

    it('支路短路、固态断路器这一次没有切除：上一级把整段母线切掉，这个超节点失去一路；另一路的同一排再跳开，这一排掉电', { timeout: 300_000 }, () => {
      const s = run((x) => { inj(x, 'DCSHORT-hard'); x.advance(30); }, {}, ['P-SSCB']), sn = s.sns['1-1'];
      expect(s.mstat['P-SSCB']).toMatchObject({ n: 1, ok: 0 }); expect(s.comps.ups_1_1_A.mode).toBe('fault'); expect(sn.feeds).toBe(1); expect(sn.racks.every((r: S) => r.powered)).toBe(true);
      expect(said(s, /没有切除短路（拒动）/)).toBe(true);
      s.inject('scb_1_1_B_1', 'SSCB-hard'); s.advance(10);
      expect(sn.rowFeeds).toEqual([0, 1]);
      expect(sn.racks.filter((r: S) => r.row === 0).every((r: S) => !r.powered)).toBe(true); expect(sn.racks.filter((r: S) => r.row === 1).every((r: S) => r.powered)).toBe(true);
      expect(sn.ics.filter((i: S) => !i.powered)).toHaveLength(2);
      // 修好短路的支路：母线段恢复，这一排重新上电
      s.repair('scb_1_1_A_1'); s.advance(30); expect(s.comps.ups_1_1_A.mode).toBe('online'); expect(sn.rowFeeds).toEqual([1, 2]);
    });

    it('CBU 失效的一路独自带超节点：尖峰欠压，靠削峰限频守住；CBU 修好后解除', () => {
      const s = run((x) => { x.injectPreset(preset('g2_cbu')); x.advance(120); }, { 'R-MIGRATE': false }), sn = s.sns['1-1'];
      expect(sn.feeds).toBe(1); expect(sn.capFreq).toBeLessThan(0.9); expect(s.comps.ups_1_1_B.volt).toBeGreaterThan(715); expect(said(s, /尖峰时母线电压跌落/)).toBe(true); expect(said(s, /削峰限频到位/)).toBe(true);
      s.repair('cbu_1_1_B'); s.advance(300); expect(sn.capFreq).toBeGreaterThan(0.99); expect(sn.feeds).toBe(1);
    });

    it('储能构网这一次失败：只靠 BBU 撑到柴发并上；柴发也不够（坏两组）则 BBU 放空后全部掉电', () => {
      const a = run((x) => { inj(x, 'UTIL-hard'); x.advance(60); }, {}, ['P-BESS']);
      expect(a.mstat['P-BESS']).toMatchObject({ n: 1, ok: 0 }); expect(a.comps.bess.fmode).toBe('BESSGFM-hard'); expect(a.comps.mv.source).toBe('gen');
      expect(said(a, /园区构网型储能带上负载/)).toBe(false); for (const p of PODS) expect(a.pods[p].feeds).toBe(2);
      const b = run((x) => { x.runPreset(preset('g2_no_bess_gen')); x.advance(900); }, { 'R-MIGRATE': false });
      expect(Object.values(b.pods).every((p: S) => p.feeds === 0)).toBe(true);
    });

    it('储能带载期间柴发起不来（关掉）：储能约 1 小时放空后中压失电', () => {
      const s = run((x) => { inj(x, 'UTIL-hard'); x.advance(1800); }, { 'P-GEN': false });
      expect(s.comps.mv.source).toBe('bess'); expect(s.comps.bess.soc).toBeLessThan(0.7); expect(s.pods['1'].feeds).toBe(2);
      s.advance(3600); expect(s.comps.bess.soc).toBe(0); expect(s.comps.mv.source).toBe('none'); expect(said(s, /园区储能放空/)).toBe(true);
    }, 300_000);

    const heat = (t: number, sec: number, f: (x: S) => void = () => {}, fail: string[] = []) => run((x) => { f(x); x.heatWave(t); x.advance(sec); }, { 'R-MIGRATE': false }, fail);
    it('高温天：36°C 喷淋就够；40°C 还要补冷冷机，冷机起动的 5 分钟靠蓄冷罐', () => {
      const a = heat(36, 900); expect(a.comps.spray_1.mode).toBe('running'); expect(a.pods['1'].chillers.every((c: S) => !c.want)).toBe(true); expect(a.pods['1'].tfws).toBeLessThan(25.8); expect(hit(a, 'C-SPRAY')).toBe(1);
      expect(a.ep.state).toBe('contained'); expect(buildSteps(a)[0].cls).toBe('fault');   // 高温是这一串过程的起因；气温不回落不算“完全恢复”
      const b = heat(40, 1800); expect(b.pods['1'].chillers.filter((c: S) => c.mode === 'running').length).toBeGreaterThanOrEqual(2); expect(b.pods['1'].tfws).toBeLessThan(25.8);
      expect(b.comps.tes_1.level).toBeGreaterThan(0.5); expect(said(b, /蓄冷罐停止放冷，开始回充/)).toBe(true); expect(hit(b, 'C-TRIM')).toBeGreaterThan(0); expect(hit(b, 'C-TES')).toBeGreaterThan(0);
    }, 300_000);
    it('极端高温 44°C：喷淋和补冷冷机全开也不够，蓄冷罐放空后供水温度上升、机柜过温降频', () => {
      const c = heat(44, 2 * 3600); expect(c.comps.tes_1.level).toBe(0); expect(c.pods['1'].tfws).toBeGreaterThan(30); expect(c.pods['1'].coolRed).toBe('不足'); expect(hit(c, 'I-THERM')).toBeGreaterThan(0); expect(said(c, /蓄冷罐放空/)).toBe(true);
    }, 900_000);
    it('高温天里按需动作失败：喷淋泵没起来的分区多开补冷冷机；补冷冷机起动失败由别的顶上；蓄冷罐故障时冷机起动的几分钟没有缓冲', () => {
      const d = heat(36, 900, () => {}, ['C-SPRAY']); expect(d.comps.spray_1.status).toBe('fault'); expect(d.comps.spray_2.mode).toBe('running');
      expect(d.pods['1'].chillers.some((x: S) => x.want)).toBe(true); expect(d.pods['2'].chillers.some((x: S) => x.want)).toBe(false);
      const e = heat(40, 1800, () => {}, ['C-TRIM']); expect(e.comps.ch_1_1.fault).toBe(true); expect(e.pods['1'].chillers.filter((x: S) => x.mode === 'running').length).toBeGreaterThanOrEqual(2); expect(e.pods['1'].tfws).toBeLessThan(25.8);
      const f = heat(40, 240, (x) => x.inject('tes_1')); expect(f.pods['1'].tfws).toBeGreaterThan(27); expect(f.pods['2'].tfws).toBeLessThan(25.8);
    }, 300_000);

    it('TMU 冗余这一次没接住：二次侧断流，这个超节点过温降频、保护下电，别的超节点不受影响', () => {
      const s = run((x) => { inj(x, 'TMU-hard'); x.advance(300); }, { 'R-MIGRATE': false }, ['C-TMU2N']);
      expect(s.mstat['C-TMU2N']).toMatchObject({ n: 1, ok: 0 }); expect(s.comps.cdu_1_1.flow).toBeLessThan(0.1); expect(s.sns['1-1'].racks.every((r: S) => r.off)).toBe(true); expect(s.sns['1-2'].temp).toBeLessThan(85);
    });

    it('二次侧漏液不修：补液箱约 4 小时（假设）放空，液位降到保护线后 TMU 停泵；修好以后补液、重新启动', () => {
      const s = run((x) => { inj(x, 'SECLEAK-hard'); x.advance(4 * 3600 - 120); }, { 'R-MIGRATE': false }), c = s.comps.sec_1_1;
      expect(c.reserve).toBeGreaterThan(0); expect(c.level).toBe(1); expect(s.comps.cdu_1_1.flow).toBeGreaterThan(0.9); expect(said(s, /补液箱还能撑约 1 小时/)).toBe(true);
      s.advance(600);
      expect(c.reserve).toBe(0); expect(c.level).toBe(0); expect(s.comps.cdu_1_1.flow).toBeLessThan(0.1); expect(s.mstat['C-REFILL']).toMatchObject({ ok: 1 }); expect(said(s, /补液箱放空/)).toBe(true); expect(said(s, /停泵保护/)).toBe(true);
      s.repair('sec_1_1'); s.advance(300); expect(c.level).toBe(1); expect(s.comps.cdu_1_1.flow).toBeGreaterThan(0.9);
    }, 300_000);

    it('一次泵：坏两组流量不足，蓄冷罐帮不上；市电中断时一次泵和 TMU 靠直流母线继续转', () => {
      const s = run((x) => { x.inject('hm_1_1'); x.inject('hm_1_2'); x.advance(300); });
      expect(s.pods['1'].nHM).toBe(1); expect(s.comps.tes_1.out).toBe(0); expect(s.pods['1'].tfws).toBeGreaterThan(26); expect(said(s, /一次侧流量不足/)).toBe(true);
      const u = run((x) => { x.inject('bess'); inj(x, 'UTIL-hard'); x.advance(20); });
      expect(u.comps.hm_1_1.mode).toBe('running'); expect(u.comps.ct_1_1.mode).toBe('nopower'); expect(u.comps.cdu_1_1.flow).toBeGreaterThan(0.9);
    });

    it('柴发：下一代按园区合并，坏一组由备用组补位', () => {
      const s = run((x) => { x.inject('gen1'); inj(x, 'UTIL-hard'); x.advance(60); });
      expect(s.comps.gen1.mode).toBe('fault'); expect(s.comps.mv.source).toBe('gen'); for (const p of PODS) expect(s.pods[p].feeds).toBe(2);
      expect(STANDBY.size).toBeGreaterThan(0);
    });
  });
}
