// T4、T5：流量仿真的手算核对、流量守恒、掉电后果、可复现
import { describe, expect, it } from 'vitest';
import { avgRework, caps, defaults, faultOutcome, simulate, simulateLoad, type Params } from '../../src/sim/flow/ckptflow.ts';

const P = (o: Partial<Params> = {}): Params => ({ ...defaults(), ...o });
const near = (got: number, want: number, tol = 0.02) => expect(Math.abs(got - want) / want).toBeLessThan(tol);

describe('各段能力', () => {
  it('业务面每节点 2 × 25GE = 6.25 GB/s', () => expect(caps(P()).drainNode).toBe(6.25));
  it('参数面每节点 = 2 块 × 8 张 × 800G ÷ 8 节点 = 200 GB/s；16 张网卡翻倍', () => {
    expect(caps(P({ target: 'param' })).drainNode).toBe(200); expect(caps(P({ target: 'param', nic: 16 })).drainNode).toBe(400);
  });
  it('每柜出柜带宽 128 × 800G = 12800 GB/s；少一个互联柜剩 75%', () => {
    expect(caps(P()).cabUp).toBe(12800); expect(caps(P({ icabUp: 3 })).cabUp).toBe(9600);
  });
  it('做副本时缓冲和内存写入带宽各剩一半', () => { const c = caps(P({ replica: 'cab' })); expect(c.bufNode).toBe(64); expect(c.hostNode).toBe(300); });
});

// 各节点数据量相等（不均 = 0）时可以手算：时间 = 总量 ÷ 瓶颈带宽
describe('保存：手算核对', () => {
  it('直接落盘走业务面，卡在存储后端：10000 GB ÷ 400 GB/s = 25 秒', () => {
    const r = simulate(P({ buffer: 'none', skew: 0 })); near(r.tBlock, 25); near(r.tDurable, 25); expect(r.drainLimit).toBe('backend');
  });
  it('直接落盘到本地 SSD，卡在节点链路：78.125 GB ÷ 12 GB/s ≈ 6.51 秒', () => {
    const r = simulate(P({ buffer: 'none', target: 'ssd', skew: 0 })); near(r.tBlock, 78.125 / 12); expect(r.drainLimit).toBe('link');
  });
  it('存储后端足够大时，卡在每节点 6.25 GB/s：12.5 秒', () => {
    const r = simulate(P({ buffer: 'none', backend: 2000, skew: 0 })); near(r.tBlock, 78.125 / 6.25); expect(r.drainLimit).toBe('link');
  });
  it('Host 内存缓冲：训练只停写内存的时间，落盘仍是 25 秒', () => {
    const r = simulate(P({ skew: 0 }));
    expect(r.tBlock).toBeGreaterThan(78.125 / 600); expect(r.tBlock).toBeLessThan((78.125 / 600) * 1.6);   // 8 张卡各有 ±15% 的速率差
    near(r.tDurable, 25); expect(r.backP).toBe(false); expect(r.writeLimit).toBe('host');
  });
  it('1 柜 64 卡、1 TB、不缓冲：125 GB ÷ 6.25 GB/s = 20 秒', () => near(simulate(P({ cabs: 1, size: 1, buffer: 'none', skew: 0 })).tBlock, 20));
});

describe('保存：守恒和边界', () => {
  const cases: [string, Partial<Params>][] = [['默认', {}], ['直接落盘', { buffer: 'none' }], ['缓冲写满', { size: 40 }], ['本柜内存池', { size: 40, buffer: 'cab' }], ['超节点内存池', { size: 40, buffer: 'sn', skew: 60 }], ['跨柜副本', { replica: 'sn', bufCap: 256 }]];
  it.each(cases)('%s：写入总量 = 落盘总量 = 检查点大小，水位不超过容量', (_n, o) => {
    const r = simulate(P(o)), S = r.S, last = S.t.length - 1;
    near(S.persisted[last], r.total, 1e-5);
    let written = 0; for (let i = 1; i <= last; i++) written += S.write[i] * (S.t[i] - S.t[i - 1]);
    near(written, r.total, 1e-6);
    expect(r.peak).toBeLessThanOrEqual(r.cap * (1 + 1e-9) + 1e-6);
    expect(S.done[last]).toBe(r.C.npus);
    for (let i = 1; i <= last; i++) expect(S.t[i]).toBeGreaterThan(S.t[i - 1]);
  });
  it('缓冲装不下时出现反压，训练停顿明显变长', () => {
    const small = simulate(P({ size: 40 })), big = simulate(P({ size: 40, bufCap: 512 }));
    expect(small.backP).toBe(true); expect(small.writeLimit).toBe('buf'); expect(big.backP).toBe(false); expect(small.tBlock).toBeGreaterThan(big.tBlock * 20);
  });
  it('内存池范围越大，同样的缓冲下训练停顿越短', () => {
    const node = simulate(P({ size: 40 })), cab = simulate(P({ size: 40, buffer: 'cab' })), sn = simulate(P({ size: 40, buffer: 'sn' }));
    expect(cab.tBlock).toBeLessThan(node.tBlock); expect(sn.tBlock).toBeLessThanOrEqual(cab.tBlock * 1.001);
  });
});

describe('保存过程中掉电', () => {
  it('没有副本，落盘一半时节点掉电：这份作废，多退一个保存间隔', () => {
    const r = simulate(P({ faultAt: 50 })), f = faultOutcome(r, 5)!;
    expect(f.usable).toBe(false); expect(f.lost).toBeGreaterThan(0); near(f.rework, 600 + f.at, 1e-9);
  });
  it('同柜副本挡得住节点掉电，挡不住整柜掉电', () => {
    expect(faultOutcome(simulate(P({ faultAt: 50, replica: 'cab', bufCap: 256 })), 5)!.usable).toBe(true);
    expect(faultOutcome(simulate(P({ faultAt: 50, replica: 'cab', bufCap: 256, faultScope: 'cab' })), 5)!.usable).toBe(false);
  });
  it('跨柜副本挡得住整柜掉电', () => expect(faultOutcome(simulate(P({ faultAt: 50, replica: 'sn', bufCap: 256, faultScope: 'cab' })), 5)!.usable).toBe(true));
  it('全部落盘之后掉电：这份能用', () => expect(faultOutcome(simulate(P({ faultAt: 100 })), 5)!.usable).toBe(true));
  it('还在写的时候掉电：这份作废', () => { const r = simulate(P({ buffer: 'none', faultAt: 50 })); expect(faultOutcome(r, 0)!).toMatchObject({ writing: true, usable: false }); });
  it('不注入时返回 null', () => expect(faultOutcome(simulate(P()), 0)).toBeNull());
  it('平均重算 = 间隔的一半 + 这份还不能用的时间', () => {
    const r = simulate(P()), a = avgRework(r); near(a.avg, 300 + r.tDurable, 1e-9);
    const rep = simulate(P({ replica: 'sn', bufCap: 256 })); near(avgRework(rep).avg, 300 + rep.tBlock, 1e-9);
  });
});

describe('回滚加载', () => {
  it('从远端存储走业务面，卡在存储后端：约 25 秒（各节点速率 ±10%）', () => { const r = simulateLoad(P({ skew: 0 })); expect(r.tBlock).toBeGreaterThan(25); expect(r.tBlock).toBeLessThan(25 * 1.15); expect(r.loadLimit).toBe('backend'); });
  it('从本地 SSD：78.125 GB ÷ 12 GB/s，最慢的节点慢 10%', () => { const r = simulateLoad(P({ source: 'ssd', skew: 0 })); expect(r.tBlock).toBeGreaterThan(6.51); expect(r.tBlock).toBeLessThan(6.51 / 0.9 * 1.02); });
  it('从内存池里留的一份：卡在 Host 内存带宽，不到 1 秒；副本设置不影响加载带宽', () => {
    const r = simulateLoad(P({ source: 'mem', replica: 'sn' })); expect(r.tBlock).toBeLessThan(1); expect(r.loadLimit).toBe('host'); expect(r.C.hostFull).toBe(600);
  });
  it('F5 倒换到热备超节点：本地 SSD 和内存池里的那份用不上，改从远端存储走业务面', () => {
    const base = simulateLoad(P({ skew: 0 }));
    for (const source of ['ssd', 'mem'] as const) { const r = simulateLoad(P({ source, where: 'other', skew: 0 })); expect(r.C.loadSource).toBe('biz'); near(r.tBlock, base.tBlock, 1e-12); }
    expect(simulateLoad(P({ source: 'ssd', where: 'same', skew: 0 })).C.loadSource).toBe('ssd');
  });
  it('F5 原超节点的网络失效不影响在热备超节点上的加载', () => {
    const failed = { io: ['1-1', '1-2'] };   // 计算柜 1 的两块 IO 转换刀片都坏：原地从参数面加载走不通
    const ok = simulateLoad(P({ source: 'param', where: 'other', skew: 0 })), bad = simulateLoad(P({ source: 'param', where: 'other', skew: 0, failed }));
    near(bad.tBlock, ok.tBlock, 1e-12);
    expect(caps(P({ source: 'param', failed })).loadNode).toBe(0);
  });
  it('链路走不通：一个柜的参数面出口全部失效，落盘和原地加载都记为无穷大，仿真很快停下', () => {
    const failed = { io: ['1-1', '1-2'] };
    const s = simulate(P({ target: 'param', failed })), l = simulateLoad(P({ source: 'param', failed }));
    expect(s.tDurable).toBe(Infinity); expect(s.fits).toBe(false); expect(s.S.t.length).toBeLessThan(2000);
    expect(Number.isFinite(s.tBlock)).toBe(true);   // 写进 Host 内存不受影响，训练照常继续
    expect(l.restore).toBe(Infinity);
    expect(avgRework(s).avg).toBe(Infinity);        // 得不到可用的检查点
  });
  it('恢复时间 = 固定耗时 + 加载时间',() => { const r = simulateLoad(P()); near(r.restore, 240 + r.tBlock, 1e-12); });
  it('加载的总量等于检查点大小', () => { const r = simulateLoad(P({ size: 40 })); near(r.S.persisted[r.S.t.length - 1], r.total, 1e-5); });
});

describe('可复现', () => {
  it('同样的参数和种子，结果完全相同', () => {
    const a = simulate(P({ size: 24 })), b = simulate(P({ size: 24 }));
    expect(a.S.t).toEqual(b.S.t); expect(a.S.occ).toEqual(b.S.occ); expect(a.tBlock).toBe(b.tBlock);
  });
  it('换种子，各节点的数据量不同', () => expect(simulate(P(), 7).need).not.toEqual(simulate(P(), 8).need));
});
