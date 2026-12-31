// 检查点分层保存：耗时由流量仿真给出；落盘之前掉电，这份检查点作废
import { describe, expect, it } from 'vitest';
import { Sim } from '../../src/sim/sim.js';
import { flowTimes, TIER_FIXED } from '../../src/sim/workload.js';

const make = (tier: boolean) => { const s: any = new (Sim as any)(42); s.mech['M-REPAIR'] = false; s.mech['C-TIER'] = tier; s.advance(60); return s; };

describe('检查点分层保存', () => {
  it('流量仿真给出的时间：阻塞不到 1 秒，落盘约 26 秒，恢复约 5 分钟', () => {
    const f = (flowTimes as any)();
    expect(f.block).toBeGreaterThan(0.1); expect(f.block).toBeLessThan(1);
    expect(f.durable).toBeGreaterThan(20); expect(f.durable).toBeLessThan(35);
    expect(f.restore).toBeCloseTo(TIER_FIXED + f.load, 9); expect(Math.round(f.restore / 60)).toBe(5);
  });
  it('开了分层保存：检查点参数取流量仿真的值；不开：取机制库的值，保存完就算数', () => {
    const on = make(true).ckpt(), off = make(false).ckpt();
    expect(off).toMatchObject({ every: 600, block: 4, restore: 300, durable: 0 });
    expect(on.every).toBe(600); expect(on.block).toBeLessThan(1); expect(on.durable).toBeGreaterThan(20);
  });
  it('保存完还没落盘时整柜掉电：这份作废，回到上一份，多丢一个保存间隔的进度', () => {
    const s = make(true), j = s.jobs[0];
    for (let n = 0; !j.pend && n < 2000; n++) s.advance(1);
    expect(j.pend).toBeTruthy(); const before = j.ckptStep;
    s.advance(5); s.inject('rack_1_1_3', 'POWER-hard'); s.advance(3600);
    const text = s.events.map((e: any) => e.msg).join('\n');
    expect(text).toMatch(/还没有落盘完.*这一份作废/); expect(text).toMatch(new RegExp(`从 step ${Math.floor(before)} 的检查点重启`));
    const st = s.mstat['C-TIER']; expect(st.n - st.ok).toBe(1);   // 全部任务的落盘里，只有这一次作废
  });
  it('同样的时刻，不开分层保存：刚保存的那一份能用，只丢几秒进度', () => {
    const s = make(false), j = s.jobs[0];
    s.advance(600 - j.ckptT + 5); s.inject('rack_1_1_3', 'POWER-hard'); s.advance(3600);
    const text = s.events.map((e: any) => e.msg).join('\n');
    expect(text).not.toMatch(/作废/); expect(text).toMatch(/丢失 \d{1,2} step/);
  });
  it('落盘完成以后掉电：这份能用', () => {
    const s = make(true), j = s.jobs[0];
    for (let n = 0; !j.pend && n < 2000; n++) s.advance(1);
    s.advance(40); expect(j.pend).toBeFalsy();
    s.inject('rack_1_1_3', 'POWER-hard'); s.advance(3600);
    expect(s.events.map((e: any) => e.msg).join('\n')).not.toMatch(/作废/);
  });
  it('集群劣化倒换（内存没丢）：没落盘完的那一份照常算数', () => {
    const s = make(true), j = s.jobs[0];
    for (let n = 0; !j.pend && n < 2000; n++) s.advance(1);
    const pend = j.pend.step; s.advance(2); s.inject('ups_1_1_A'); s.advance(3600);
    expect(s.events.map((e: any) => e.msg).join('\n')).not.toMatch(/作废/); expect(j.ckptStep).toBeGreaterThanOrEqual(pend);
  });
});
