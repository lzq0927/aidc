// 按华为公开图纸的布局：一栋楼 4 个象限 × 13 个供电单元；冷却塔和水力模块在象限内共用。
import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { (globalThis as any).__AIDC_LAYOUT__ = 'wuhu'; });
import { Sim, LAYOUT, PODS, SN_PER_POD, N_CT, N_HM, STANDBY, zoneName } from '../../src/sim/sim.js';
import { buildSteps } from '../../src/sim/story.ts';

const run = (f: (s: any) => void, sec = 900) => { const s: any = new (Sim as any)(42); s.advance(60); f(s); s.advance(sec); return s; };

describe('图纸布局的结构', () => {
  const sim: any = new (Sim as any)(1);
  it('4 个象限，每个 13 个超节点，共 52 个；每个超节点一套变压器、UPS、电池', () => {
    expect(LAYOUT).toBe('wuhu'); expect(PODS).toEqual(['1', '2', '3', '4']); expect(SN_PER_POD).toBe(13);
    expect(sim.snList).toHaveLength(52); expect(sim.racks).toHaveLength(52 * 16); expect(sim.upss).toHaveLength(104);
    expect(sim.comps.tx_4_13_B.name).toContain('超节点 4-13'); expect(sim.comps.bat_1_1_A).toBeTruthy();
    expect(zoneName('2')).toBe('象限 2'); expect(sim.pods['2'].name).toBe('象限 2');
  });
  it('每个象限 13 台冷却塔（12 台运行）、3 组水力模块泵（2 组运行），没有冷机', () => {
    expect(N_CT).toBe(13); expect(N_HM).toBe(3);
    for (const p of PODS) { const z = sim.pods[p]; expect(z.towers).toHaveLength(13); expect(z.chillers).toHaveLength(3); expect(z.towers.filter((t: any) => t.want)).toHaveLength(12); expect(z.chillers.filter((c: any) => c.want)).toHaveLength(2); }
    expect(sim.comps.ch_1_4).toBeUndefined();
  });
  it('每个象限留 2 个热备超节点；其余都有业务', () => {
    expect(STANDBY.size).toBe(8); expect(sim.jobs).toHaveLength(44);
  });
});

describe('图纸布局下的稳态和故障', () => {
  it('稳态：没有告警，供水温度在设定值，冷却有冗余', () => {
    const s = run(() => {}, 600);
    expect(s.kpi.alarms).toBe(0); for (const p of PODS) { expect(s.pods[p].tfws).toBeLessThan(25.8); expect(s.pods[p].coolRed).toBe('N+1'); expect(s.pods[p].capacity).toBeGreaterThan(s.pods[p].heat); }
  });
  it('一台冷却塔故障：散热仍然够，只影响这个象限', () => {
    const s = run((x) => x.inject('ct_1_1'));
    // 按当时的热负荷决定要开几台：坏一台以后剩下的够用就不再加开，不够才投备塔
    expect(s.comps.ct_1_1.mode).toBe('fault'); expect(s.pods['1'].capacity).toBeGreaterThan(s.pods['1'].heat);
    expect(s.pods['1'].tfws).toBeLessThan(25.8); expect(s.pods['2'].towers.filter((t: any) => t.mode === 'running')).toHaveLength(12);
  });
  it('一组水力模块泵故障：备用泵组投入', () => {
    const s = run((x) => x.inject('ch_2_1'));
    expect(s.comps.ch_2_3.mode).toBe('running'); expect(s.pods['2'].tfws).toBeLessThan(25.8);
  });
  it('两组泵同时故障：这个象限的 13 个超节点供水温度上升，别的象限不受影响', () => {
    const s = run((x) => { x.inject('ch_3_1'); x.inject('ch_3_2'); }, 300);
    expect(s.pods['3'].capacity).toBeLessThan(s.pods['3'].heat); expect(s.pods['3'].tfws).toBeGreaterThan(26); expect(s.pods['1'].tfws).toBeLessThan(25.8);
  });
  it('一路 UPS 故障：另一路接管，业务无感', () => {
    const s = run((x) => x.inject('ups_1_7_A'));
    expect(buildSteps(s).map((x: any) => x.title.replace(/^.*：/, ''))).toEqual(['UPS 并机系统故障', '另一路 UPS 接管', '业务无感']);
    expect(s.sns['1-7'].feeds).toBe(1); expect(s.sns['1-8'].feeds).toBe(2);
  });
  it('市电中断 + 一个超节点两路 UPS 放电中故障：只有这一个超节点掉电，任务倒换到本象限的热备超节点', () => {
    const s = run((x) => { x.inject('utility'); x.schedule(15, () => { x.inject('ups_1_1_A', 'UPSINV-hard'); x.inject('ups_1_1_B', 'UPSINV-hard'); }); }, 1500);
    expect(s.sns['1-1'].feeds).toBe(0); expect(s.sns['1-2'].feeds).toBe(2);
    const j = s.jobs.find((q: any) => q.home === '1-1'); expect(STANDBY.has(j.sn)).toBe(true); expect(s.ep.state).toBe('contained');
  });
});
