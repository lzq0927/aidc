// F3 / F4：训练集合通信的带宽模型；流量仿真接受失效集合和重构占用
import { describe, expect, it } from 'vitest';
import { commStep, speedCurve, speedByShare, COMM_DEFAULTS } from '../../src/sim/flow/comm.ts';
import { caps, defaults, simulate, simulateLoad } from '../../src/sim/flow/ckptflow.ts';
import { ATLAS950, variant } from '../../src/data/profiles.ts';

describe('训练集合通信', () => {
  it('默认：500 GB / step、1024 卡两两交换，手算核对', () => {
    const r = commStep(ATLAS950, COMM_DEFAULTS);
    expect(r.ranks).toBe(1024); expect(r.crossShare).toBeCloseTo(960 / 1023, 9);
    expect(r.perNpuGB).toBeCloseTo(500 / 1024, 9);
    expect(r.npuSec).toBeCloseTo(500 / 1024 / 840, 9);                       // 每张卡自身带宽
    expect(r.upSec).toBeCloseTo((64 * (500 / 1024) * (960 / 1023)) / 12800, 9);   // 每柜出柜带宽
    expect(r.commSec).toBe(Math.max(r.npuSec, r.upSec)); expect(r.stepSec).toBeCloseTo(0.5 + r.commSec, 12);
    expect(r.speed).toBe(1);
  });
  it('出柜带宽是瓶颈：两两交换时每张卡出柜只有 200 GB/s，小于自身的 840 GB/s', () => { const r = commStep(ATLAS950, { ...COMM_DEFAULTS, computeSec: 0.001 }); expect(r.upSec).toBeGreaterThan(r.npuSec); expect(r.bottleneck).toBe('uplink'); });
  it('只和同柜交换：没有出柜流量，互联柜离线不影响', () => {
    const p = { ...COMM_DEFAULTS, pattern: 'local' as const }; expect(commStep(ATLAS950, p).crossShare).toBe(0); expect(commStep(ATLAS950, p, { icab: [1, 2, 3] }).speed).toBe(1);
  });
  it('一个互联柜离线：出柜带宽 75%，出柜通信时间变成 4/3', () => {
    const h = commStep(ATLAS950, COMM_DEFAULTS), d = commStep(ATLAS950, COMM_DEFAULTS, { icab: [1] });
    expect(d.uplinkGBs).toBe(9600); expect(d.upSec).toBeCloseTo((h.upSec * 4) / 3, 12); expect(d.speed).toBeCloseTo(h.stepSec / d.stepSec, 12); expect(d.speed).toBeLessThan(1);
  });
  it('一块互联刀片失效：只有那个柜变紧，整体速度由它决定（同步训练被最慢的拖住）', () => {
    const d = commStep(ATLAS950, { ...COMM_DEFAULTS, computeSec: 0.001 }, { blade: ['5-1'] }); expect(d.worstCabinet).toBe(5); expect(d.uplinkGBs).toBe(9600); expect(d.speed).toBeLessThan(1);
  });
  it('互联柜全部离线：跨柜通信中断，速度为 0', () => expect(commStep(ATLAS950, COMM_DEFAULTS, { icab: [1, 2, 3, 4] })).toMatchObject({ speed: 0, bottleneck: 'broken' }));
  it('任务只占一个柜：不受互联柜影响', () => expect(commStep(ATLAS950, { ...COMM_DEFAULTS, cabinets: [3] }, { icab: [1, 2, 3, 4] }).speed).toBe(1));
  it('单柜形态没有出柜流量', () => expect(commStep(variant(ATLAS950, { cabinets: 1 }), COMM_DEFAULTS)).toMatchObject({ crossShare: 0, upSec: 0 }));
  it('通信占比越大，带宽下降的影响越大；和简化式一致', () => {
    const p = { ...COMM_DEFAULTS, computeSec: 0.0005 }, h = commStep(ATLAS950, p), d = commStep(ATLAS950, p, { icab: [1, 2] });
    expect(d.speed).toBeCloseTo(speedByShare(h.upSec / h.stepSec, 0.5), 9);
    expect(commStep(ATLAS950, COMM_DEFAULTS, { icab: [1, 2] }).speed).toBeGreaterThan(d.speed);
  });
  it('速度曲线单调', () => { const c = speedCurve(ATLAS950, { ...COMM_DEFAULTS, computeSec: 0.001 }); expect(c[0]).toEqual({ f: 1, speed: 1 }); for (let i = 1; i < c.length; i++) expect(c[i].speed).toBeLessThanOrEqual(c[i - 1].speed); });
  it('简化式：占比 0.2 时 75% / 50% / 25% 带宽的速度', () => { expect(speedByShare(0.2, 0.75)).toBeCloseTo(0.9375, 4); expect(speedByShare(0.2, 0.5)).toBeCloseTo(0.8333, 4); expect(speedByShare(0.2, 0.25)).toBeCloseTo(0.625, 4); });
});

describe('流量仿真接受失效集合和重构占用', () => {
  const P = (o = {}) => ({ ...defaults(), ...o });
  it('不给失效集合时结果不变', () => { expect(caps(P()).cabUp).toBe(12800); expect(caps(P({ target: 'param' })).drainNode).toBe(200); });
  it('给了失效集合：出柜带宽取最紧的柜', () => { expect(caps(P({ failed: { icab: [1] } })).cabUp).toBe(9600); expect(caps(P({ failed: { blade: ['2-1'] } })).cabUp).toBe(9600); expect(caps(P({ failed: {} })).cabUp).toBe(12800); });
  it('参数面端口失效：落盘走参数面时每节点出口变小', () => expect(caps(P({ target: 'param', failed: { paramPort: ['1-1-1', '1-1-2', '1-1-3', '1-1-4'] } })).drainNode).toBe(150));
  it('存储重构占用后端带宽：落盘和加载都变慢', () => {
    const a = simulate(P({ skew: 0 })), b = simulate(P({ skew: 0, bgRate: 200 }));
    expect(b.tDurable / a.tDurable).toBeGreaterThan(1.95); expect(b.tDurable / a.tDurable).toBeLessThan(2.05); expect(b.tBlock).toBeCloseTo(a.tBlock, 6);
    expect(simulateLoad(P({ bgRate: 200 })).tBlock).toBeGreaterThan(simulateLoad(P()).tBlock * 1.8);   // 各节点速率有 ±10% 的差，尾部略短于 2 倍
  });
  it('重构再多也给落盘留 5% 的后端带宽', () => expect(caps(P({ bgRate: 400 })).backend).toBe(20));
  it('跨柜副本在互联柜大量离线时受出柜带宽限制', () => {
    const ok = simulate(P({ replica: 'sn', bufCap: 512 })), bad = simulate(P({ replica: 'sn', bufCap: 512, failed: { icab: [1, 2, 3] }, hostBw: 1200 }));
    expect(ok.writeLimit).toBe('host'); expect(bad.C.cabUp).toBe(3200); expect(bad.writeLimit).toBe('up');
  });
});
