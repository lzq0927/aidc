// 设施可靠性数据表接进事件仿真：按需动作按概率抽样（可复现、可强制失败），现场更换时间按部件类型取数据表。
import { describe, expect, it } from 'vitest';
import { Sim, DEMAND_MECHS, demandFailed, demandFieldOf, repairSecondsOf, repairFieldOf } from '../../src/sim/sim.js';
import { FIELD, LOGISTICS_HOURS, failOnDemandOf, repairHoursOf } from '../../src/data/field-data.ts';
import { MECH } from '../../src/data/library.ts';
import { makeRng } from '../../src/sim/kernel/kernel.ts';

const mk = (seed = 42, opts: object = {}): any => { const s: any = new (Sim as any)(seed, opts); s.advance(60); return s; };
const msgs = (s: any) => s.events.map((e: any) => e.msg).join('\n');

describe('按需动作的抽样', () => {
  it('每个机制都对得上数据表里有失败概率的一行；机制库的成功率 = 1 − 失败概率', () => {
    for (const id of DEMAND_MECHS) {
      const f = demandFieldOf(id); expect(FIELD[f], id).toBeTruthy(); expect(failOnDemandOf(f)).toBeGreaterThan(0);
      expect(MECH[id].field).toBe(f); expect(MECH[id].p).toBeCloseTo(1 - failOnDemandOf(f), 6); expect(MECH[id].src).toContain('失败概率');
    }
    expect(demandFieldOf('C-STANDBY', 'gen1', 'tower')).toBe('tower'); expect(demandFieldOf('C-STANDBY', 'gen2', 'tower')).toBe('dry'); expect(demandFieldOf('C-STANDBY', 'gen2', 'chiller')).toBe('chiller');
  });
  it('抽样函数：失败比例和给定的概率在 3 倍标准差以内', () => {
    const rng = makeRng(20270101);
    for (const f of ['mvt', 'lvt', 'gen-start', 'ups-bypass', 'hm', 'tower', 'fw', 'chiller']) {
      const p = failOnDemandOf(f), n = 400_000; let k = 0;
      for (let i = 0; i < n; i++) if (demandFailed(rng.next(), p)) k++;
      expect(Math.abs(k - n * p), `${f}: ${k} / ${n}，期望 ${n * p}`).toBeLessThan(3 * Math.sqrt(n * p * (1 - p)));
    }
  });
  it('仿真里的抽样：同一个动作问 20 万次，失败比例对得上数据表；同种子结果相同，换种子不同', () => {
    const run = (seed: number, mech: string) => { const s = mk(seed); let k = 0; const at: number[] = []; for (let i = 0; i < 200_000; i++) if (s.demandFail(mech)) { k++; if (at.length < 20) at.push(i); } return { k, at }; };
    for (const mech of ['P-MVTIE', 'P-GEN']) {
      const p = failOnDemandOf(demandFieldOf(mech)), a = run(7, mech), b = run(7, mech), c = run(8, mech);
      expect(Math.abs(a.k - 200_000 * p)).toBeLessThan(3 * Math.sqrt(200_000 * p));
      expect(a).toEqual(b); expect(a.at).not.toEqual(c.at);
    }
  });
  it('失败的说明里写了概率和来历；抽样用独立的子序列，不动恢复阶梯用的随机数', () => {
    const s = mk(); s.forceFail('P-MVTIE');
    expect(s.demandFail('P-MVTIE')).toMatch(/这次动作失败（演示：用 forceFail 指定的失败；公开统计每次失败概率约 0\.40%）/);
    const a = mk(5), b = mk(5); for (let i = 0; i < 1000; i++) a.demandFail('P-LVTIE');
    expect(a.rand()).toBe(b.rand());
    const off = mk(5, { sampleDemand: false }); let k = 0; for (let i = 0; i < 100_000; i++) if (off.demandFail('P-GEN')) k++; expect(k).toBe(0);
    expect(s.forceFail('R-CKPT')).toBe(false);
  });
});

describe('强制某次动作失败：走“拒动 / 没接住”的分支', () => {
  it('中压母联自投失败 → 按母联拒动处理，转由低压母联接住，业务不中断', () => {
    const ok = mk(); ok.inject('mvf_1_1_A'); ok.advance(120);
    expect(msgs(ok)).toMatch(/中压母联自投：/); expect(ok.comps.mvt_1_1.closed).toBe(true);
    const s = mk(); s.forceFail('P-MVTIE'); s.inject('mvf_1_1_A'); s.advance(120);
    expect(msgs(s)).toMatch(/中压母联自投失败：.*没有合上。这次动作失败（演示：用 forceFail 指定的失败；公开统计每次失败概率约 0\.40%）/);
    expect(s.comps.mvt_1_1.fault).toBe(true); expect(s.comps.mvt_1_1.closed).toBeFalsy();
    expect(s.mstat['P-MVTIE']).toEqual({ n: 1, ok: 0 });
    expect(msgs(s)).toMatch(/低压母联合闸：/); expect(s.comps.lvt_1_1.closed).toBe(true);
    expect(s.jobs.every((j: any) => j.status === 'ok')).toBe(true);
    expect(s.forced['P-MVTIE']).toBe(0);
  });
  it('低压母联合闸失败 → 这一侧 UPS 只能靠电池', () => {
    const s = mk(); s.forceFail('P-LVTIE'); s.inject('tx_1_1_A'); s.advance(60);
    expect(msgs(s)).toMatch(/低压母联合闸失败：.*这次动作失败/); expect(msgs(s)).toMatch(/低压母联拒动：超节点 1-1 的 TX-A 失电/);
    expect(s.comps.lvt_1_1.fault).toBe(true); expect(s.mstat['P-LVTIE']).toEqual({ n: 1, ok: 0 });
    expect(s.comps.ups_1_1_A.mode).toBe('battery');
  });
  it('UPS 转旁路失败 → 这一路输出中断，另一路独自带', () => {
    const ok = mk(); ok.inject('ups_1_1_A', 'UPSINV-hard'); ok.advance(30); expect(ok.comps.ups_1_1_A.mode).toBe('bypass');
    const s = mk(); s.forceFail('P-BYP'); s.inject('ups_1_1_A', 'UPSINV-hard'); s.advance(30);
    expect(s.comps.ups_1_1_A.mode).toBe('dead'); expect(msgs(s)).toMatch(/转静态旁路失败：输入有电，但静态开关没有切过去。这次动作失败/);
    expect(s.mstat['P-BYP']).toEqual({ n: 1, ok: 0 });
  });
  it('柴发起动失败：一台起不来由组内备用补位；同一组两台起不来，这一组带的分区没有柴发', () => {
    const one = mk(); one.forceFail('P-GEN', 1); one.inject('utility'); one.advance(120);
    expect(one.comps.gen1.setsOut).toBe(1); expect(msgs(one)).toMatch(/有一台机组起动失败。这次动作失败.*0\.22%/); expect(one.comps.gen1.mode).toBe('running');
    const two = mk(); two.forceFail('P-GEN', 2); two.inject('utility'); two.advance(120);
    expect(two.comps.gen1.setsOut).toBe(2); expect(two.comps.gen1.mode).toBe('fault'); expect(two.comps.gen2.mode).toBe('running');
    expect(msgs(two)).toMatch(/只有 7 台能起机，需 8 台，带不动/);
  });
  it('备用泵组 / 冷却塔 / 风墙投入失败 → 没有备机可投', () => {
    const hm = mk(); hm.forceFail('C-STANDBY'); hm.inject('ch_1_1'); hm.advance(300);
    expect(msgs(hm)).toMatch(/备用水力模块泵组 HM-3 自动投入失败，没有起来。这次动作失败.*0\.06%/); expect(hm.comps.ch_1_3.fault).toBe(true);
    expect(msgs(hm)).toMatch(/制冷量不足/);
    const fw = mk(); fw.forceFail('C-FW'); fw.inject('fw_1_1'); fw.advance(300);
    expect(msgs(fw)).toMatch(/备用风墙 FW-4 自动投入失败/); expect(msgs(fw)).toMatch(/没有备机可投/);
  });
});

describe('现场更换时间按部件类型取数据表', () => {
  it('设施部件 = 修理时间 + 到场和备件等待；计算侧仍是 ReMAP 的 2 小时', () => {
    expect(repairSecondsOf('ups')).toBe((FIELD.ups.mttrHours! + LOGISTICS_HOURS) * 3600);
    expect(repairSecondsOf('tower')).toBe(repairHoursOf('tower') * 3600);
    expect(repairSecondsOf('tx', 'gen2')).toBe(repairHoursOf('sst') * 3600);
    expect(repairSecondsOf('utility')).toBe(FIELD['hv-station'].mttrHours! * 3600);   // 假设值，已含等待
    expect(repairSecondsOf('water')).toBe(FIELD.water.mttrHours! * 3600);            // 供水方恢复，不加等待
    for (const t of ['rack', 'ic', 'sto', 'mgmt']) { expect(repairFieldOf(t)).toBeNull(); expect(repairSecondsOf(t)).toBe(MECH['M-REPAIR'].real); }
    expect(new Set(['ups', 'tx', 'tower', 'pump', 'mvb', 'gen'].map((t) => repairSecondsOf(t))).size).toBeGreaterThan(4);   // 不再是同一个时间
  });
  it('仿真里：UPS 6 小时换好，变压器要 25 小时', () => {
    const s: any = new (Sim as any)(42); s.mech['M-REPAIR'] = true; s.advance(60);
    s.inject('ups_1_1_A'); s.inject('tx_1_2_A');
    s.advance(6 * 3600 - 60); expect(s.hasFault('ups_1_1_A')).toBe(true);
    s.advance(120); expect(s.hasFault('ups_1_1_A')).toBe(false); expect(s.hasFault('tx_1_2_A')).toBe(true);
    expect(msgs(s)).toMatch(/已现场更换（用时 6 小时：公开数据的修理时间 2 小时 \+ 到场和备件等待 4 小时，后者是假设）/);
    s.advance(repairHoursOf('tx') * 3600 - 6 * 3600); expect(s.hasFault('tx_1_2_A')).toBe(false);
  });
});
