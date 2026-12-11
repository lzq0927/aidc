// 推理业务仿真：故障 → 检测 → 编排器指令 → 恢复 的全过程，以及和整实例重启的对照。
import { describe, it, expect } from 'vitest';
import { simulate, compare, genRequests, preconditions, decodeCapacity, stepMs, rebalancedRow, popularity, mulberry32, fitRedundant, DEFAULTS, type ServeConfig, type ServeResult } from '../../src/sim/serve/serve.ts';
import { replicaCount } from '../../src/sim/serve/eplb.ts';

const C = (o: Partial<ServeConfig> = {}): ServeConfig => ({ ...DEFAULTS, duration: 240, qps: 8, faultAt: 40, ...o });
const states = (r: ServeResult, rank: number) => r.segs[rank].map((s) => s.state).filter((s, i, a) => s !== a[i - 1]);
const posts = (r: ServeResult) => r.orch.filter((o) => o.method === 'POST').map((o) => o.body as { instruction: string; params: Record<string, unknown>; request_id: string });

describe('负载', () => {
  it('同一个种子结果相同', () => {
    const a = simulate(C()), b = simulate(C());
    expect(a.summary).toEqual(b.summary);
    expect(a.orch).toEqual(b.orch);
  });
  it('Azure 轨迹：长度取自真实业务，请求率缩放到目标值', () => {
    const rs = genRequests(C({ workload: 'azure-conv', qps: 10, duration: 300 }));
    expect(rs.length).toBeGreaterThan(2400); expect(rs.length).toBeLessThan(3600);
    const mean = rs.reduce((a, r) => a + r.prompt, 0) / rs.length;
    expect(mean).toBeGreaterThan(800); expect(mean).toBeLessThan(1500);
    expect(rs.every((r, i) => i === 0 || r.arrival >= rs[i - 1].arrival)).toBe(true);
  });
  it('泊松负载：请求数和平均长度接近设定', () => {
    const rs = genRequests(C({ workload: 'poisson', qps: 10, duration: 300, promptMean: 400, outMean: 150 }));
    expect(Math.abs(rs.length - 3000)).toBeLessThan(200);
    expect(Math.abs(rs.reduce((a, r) => a + r.prompt, 0) / rs.length - 400)).toBeLessThan(40);
  });
});

describe('没有故障', () => {
  const r = simulate(C({ faultAt: 1e9 }));
  it('全程 4 个引擎健康，没有拒绝、没有失败', () => {
    expect(r.segs.every((s) => s.length === 1 && s[0].state === 'healthy')).toBe(true);
    expect(r.summary.rejects).toBe(0); expect(r.summary.failedStream + r.summary.failedTimeout).toBe(0);
    expect(r.summary.done + r.summary.pending).toBe(r.summary.total);
    expect(r.summary.slo).toBeGreaterThan(0.99);
    expect(r.orch.length).toBe(0);
  });
  it('负载越高，每步越慢', () => {
    const lo = simulate(C({ faultAt: 1e9, qps: 4 })), hi = simulate(C({ faultAt: 1e9, qps: 12 }));
    expect(hi.summary.tpotP50).toBeGreaterThan(lo.summary.tpotP50);
  });
});

describe('卡掉线：减卡缩容', () => {
  const r = simulate(C());
  it('状态走向：坏的引擎 DEAD 后被摘除；其余卡住 → 诊断 → UNHEALTHY → 恢复 → 健康', () => {
    expect(states(r, 1)).toEqual(['healthy', 'hung', 'dead', 'removed']);
    for (const k of [0, 2, 3]) expect(states(r, k)).toEqual(['healthy', 'hung', 'diagnosing', 'unhealthy', 'recovering', 'healthy']);
    expect(r.summary.engines1).toBe(3);
  });
  it('每个引擎的时间线首尾相接，盖满全程', () => {
    for (const s of r.segs) { expect(s[0].t0).toBe(0); expect(s[s.length - 1].t1).toBe(240); for (let i = 1; i < s.length; i++) expect(s[i].t0).toBeCloseTo(s[i - 1].t1, 9); }
  });
  it('编排器只在全部存活引擎都 UNHEALTHY 之后发指令，各引擎同一个 request_id', () => {
    const p = posts(r);
    expect(p.length).toBe(1);
    expect(p[0]).toEqual({ instruction: 'scale_down', params: { removed_dp_ranks: [1] }, request_id: 'ft-round-1' });
    const post = r.orch.find((o) => o.method === 'POST')!;
    expect(post.to).toEqual([0, 2, 3]); expect(post.status).toBe('202');
    expect(post.t).toBeGreaterThanOrEqual(40 + 10);
  });
  it('发现和恢复都在上游端到端用例的时限之内（45 s、90 s）', () => {
    const i = r.incidents[0];
    expect(i.detected! - i.t0).toBeLessThan(45);
    expect(i.recovered! - i.acted!).toBeLessThan(90);
    expect(i.outcome).toContain('DP 4 → 3');
  });
  it('缩容后的放置：死 rank 上没有专家，每层每个专家至少一个副本', () => {
    const p = r.placements[r.placements.length - 1];
    expect(p.kind).toBe('scale_down'); expect(p.deadDp).toEqual([1]);
    for (const row of p.layers) {
      expect(row.slice(p.nLocal, 2 * p.nLocal).every((x) => x === -1)).toBe(true);
      expect(Math.min(...replicaCount(row, 128))).toBeGreaterThanOrEqual(1);
    }
    expect(p.q[1]).toBe(0);
    expect(p.q.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9);
    expect(p.elastic!.slice(0, 4)).toEqual([1, 3, 0, 132]);
    expect(p.reloadGB[1]).toBe(0);
    expect(r.summary.reloadGB).toBeCloseTo(p.changed.reduce((a, s) => a + s.length, 0) * 4.7 / 1024, 6);
  });
  it('缩容后容量不恢复：上限低于四分之三，协调器和 EPLB 重平衡停用', () => {
    const s = r.summary;
    expect(s.capAfter).toBeLessThan(s.capBefore * 0.76);
    expect(s.imbalanceAfter).toBeGreaterThanOrEqual(1);
    expect(r.flags[r.flags.length - 1]).toMatchObject({ coordinatorDisabled: true, eplbSuppressed: true });
  });
  it('坏的那个引擎上已经在输出的请求救不回来；其余引擎上的请求重算后接着输出', () => {
    expect(r.summary.failedStream).toBeGreaterThan(0);
    expect(r.summary.recomputedTokens).toBeGreaterThan(0);
    expect(r.summary.maxStall).toBeGreaterThan(10);
  });
  it('摘掉的是 rank 0（DP store 所在）时，指令里带新的 store 地址', () => {
    const p = posts(simulate(C({ faultRank: 0 })))[0];
    expect(p.params.removed_dp_ranks).toEqual([0]);
    expect(p.params.dp_master_ip).toBe('10.0.0.11'); expect(typeof p.params.dp_store_port).toBe('number');
  });
  it('fail 策略：存活引擎上在输出的请求也全部中止', () => {
    const f = simulate(C({ policy: 'fail' }));
    expect(f.summary.recomputedTokens).toBe(0);
    expect(f.summary.failedStream).toBeGreaterThan(r.summary.failedStream * 2);
  });
  it('DP4 × TP2：摘一个 DP rank 是两张卡', () => {
    const t = simulate(C({ tp: 2, nRedundant: 64, maxBatchedTokens: 1024 }));
    const p = t.placements[t.placements.length - 1];
    expect(p.kind).toBe('scale_down'); expect(p.nLocal).toBe(24);
    expect(p.layers[0].slice(48, 96).every((x) => x === -1)).toBe(true);
    expect(p.elastic!.slice(0, 4)).toEqual([1, 6, 0, 144]);
  });
});

describe('别的故障', () => {
  it('一次性异常：retry 原样恢复，不减卡', () => {
    const r = simulate(C({ faultKind: 'transient' }));
    expect(posts(r).map((p) => p.instruction)).toEqual(['retry']);
    expect(r.summary.engines1).toBe(4);
    expect(states(r, 1)).toEqual(['healthy', 'diagnosing', 'unhealthy', 'recovering', 'healthy']);
    expect(r.placements.length).toBe(1);
    expect(r.summary.capAfter).toBeCloseTo(r.summary.capBefore, 6);
  });
  it('内存错误落在 KV 区：第一轮 retry 被要求带 abort，第二轮成功，在跑的请求全部放弃', () => {
    const r = simulate(C({ faultKind: 'uce-kv' }));
    const p = posts(r);
    expect(p.map((x) => [x.instruction, x.params.abort ?? false])).toEqual([['retry', false], ['retry', true]]);
    expect(p[0].request_id).not.toBe(p[1].request_id);
    expect(r.summary.engines1).toBe(4);
    expect(r.orch.some((o) => o.note.includes('abort=True on every worker'))).toBe(true);
    expect(r.summary.failedStream).toBeGreaterThan(simulate(C({ faultKind: 'transient' })).summary.failedStream);
  });
  it('内存错误落在权重区：retry 时出事的 DP 退出，再走缩容', () => {
    const r = simulate(C({ faultKind: 'uce-nonkv' }));
    expect(posts(r).map((x) => x.instruction)).toEqual(['retry', 'scale_down']);
    expect(r.summary.engines1).toBe(3);
    expect(states(r, 1).slice(-2)).toEqual(['dead', 'removed']);
  });
});

describe('缩容做不成的情况', () => {
  it('950 按上游现状：前置检查拒绝 → 全部 DEAD → 只能整实例重启', () => {
    const r = simulate(C({ assume950: false }));
    expect(r.preconds.find((p) => p.key === 'a5')!.ok).toBe(false);
    expect(r.orch.some((o) => o.note.includes('not supported on Ascend 950 (A5)'))).toBe(true);
    expect(r.segs[0].some((s) => s.state === 'dead' && s.label === 'Recovery failed; full restart required')).toBe(true);
    expect(r.orch.some((o) => o.path === '整实例重启')).toBe(true);
    expect(r.summary.restartSec).toBeGreaterThan(180);
    expect(simulate(C({ platform: 'a3', assume950: false })).summary.restartSec).toBe(0);
  });
  it('冗余不够：重分配报错，和上游同一条错误', () => {
    const r = simulate(C({ nRedundant: 40 }));
    const f = r.placements.find((p) => p.kind === 'failed')!;
    expect(f.error).toMatch(/^Layer 0: no redundant slot for missing expert \d+\. EPLB redundancy insufficient\.$/);
    expect(f.deadDp).toEqual([1]);
    expect(r.preconds.find((p) => p.key === 'slots')!.ok).toBe(false);
    expect(r.orch.some((o) => o.path === '整实例重启')).toBe(true);
  });
  it('第二张卡再坏：累计摘两个 rank，冗余 48 不够，转整实例重启，以 DP=2 拉起', () => {
    const r = simulate(C({ duration: 480, fault2: true, fault2At: 120, fault2Rank: 2 }));
    expect(r.incidents.length).toBe(2);
    expect(posts(r).map((p) => p.params.removed_dp_ranks)).toEqual([[1], [2]]);
    expect(r.placements.map((p) => p.kind)).toEqual(['init', 'scale_down', 'failed', 'restart']);
    const last = r.placements[3];
    expect(last.ranks).toEqual([0, 3]); expect(last.layers[0].length % 2).toBe(0);
    expect(r.summary.engines1).toBe(2);
  });
  it('冗余给够（DP8，冗余 64）就能连摘两个', () => {
    const r = simulate(C({ dp: 8, nRedundant: 64, qps: 12, duration: 300, fault2: true, fault2At: 120, fault2Rank: 5 }));
    expect(r.placements.map((p) => p.kind)).toEqual(['init', 'scale_down', 'scale_down']);
    expect(r.placements[2].deadDp).toEqual([1, 5]);
    expect(r.summary.engines1).toBe(6);
  });
});

describe('对照：不开容错、没人发指令', () => {
  const [ft, rs, wt] = compare(C({ duration: 480 })).map((x) => x.r);
  it('整实例重启：中断时间是重启时长的量级，远大于缩容', () => {
    expect(rs.summary.outage).toBeGreaterThan(rs.summary.restartSec);
    expect(ft.summary.outage).toBeLessThan(40);
    expect(rs.summary.outage).toBeGreaterThan(ft.summary.outage * 5);
    expect(rs.summary.engines1).toBe(3);
    expect(states(rs, 0)).toEqual(['healthy', 'hung', 'dead', 'restarting', 'healthy']);
  });
  it('缩容保住的请求更多', () => {
    const lost = (r: ServeResult) => r.summary.failedStream + r.summary.failedTimeout;
    expect(lost(ft)).toBeLessThan(lost(rs) / 5);
    expect(ft.summary.slo).toBeGreaterThan(rs.summary.slo);
  });
  it('没人发指令：等满 engine_recovery_timeout_sec 才退出，比直接重启还多等这么久', () => {
    expect(wt.incidents[0].acted! - wt.incidents[0].t0).toBeGreaterThan(120);
    expect(wt.summary.outage).toBeGreaterThan(rs.summary.outage + 100);
  });
});

describe('模型里的小零件', () => {
  it('前置条件：默认配置全部满足；逐项破坏逐项报出', () => {
    expect(preconditions(DEFAULTS).every((p) => p.ok)).toBe(true);
    const bad = (o: Partial<ServeConfig>) => preconditions({ ...DEFAULTS, ...o }).filter((p) => !p.ok).map((p) => p.key);
    expect(bad({ nRedundant: 0 })).toEqual(['eplb', 'slots']);
    expect(bad({ maxBatchedTokens: 2048 })).toEqual(['mc2']);
    expect(bad({ fusedMc2: true })).toEqual(['fused']);
    expect(bad({ hierarchy: true })).toEqual(['hier']);
    expect(bad({ perExpertCkpt: false })).toEqual(['ckpt']);
    expect(bad({ dp: 1, nRedundant: 0 })).toContain('dp');
  });
  it('一步的时长：负载占比越不均，越慢', () => {
    const w = [10, 10, 10];
    expect(stepMs(DEFAULTS, w, [0.4, 0.3, 0.3])).toBeGreaterThan(stepMs(DEFAULTS, w, [1 / 3, 1 / 3, 1 / 3]));
    expect(decodeCapacity(DEFAULTS, [0.25, 0.25, 0.25, 0.25])).toBeGreaterThan(decodeCapacity(DEFAULTS, [1 / 3, 1 / 3, 1 / 3]));
  });
  it('EPLB 重平衡后的放置：每个专家都在，各 rank 负载接近', () => {
    const pop = popularity(128, 0.8, mulberry32(3)), row = rebalancedRow(pop, 176, 4);
    expect(Math.min(...replicaCount(row, 128))).toBe(1);
    expect(row.length).toBe(176); expect(row.every((x) => x >= 0)).toBe(true);
    const cnt = replicaCount(row, 128), q = [0, 0, 0, 0];
    row.forEach((l, s) => { q[Math.floor(s / 44)] += pop[l] / cnt[l]; });
    expect(Math.max(...q) / Math.min(...q)).toBeLessThan(1.05);
  });
  it('冗余数补到能整除', () => {
    expect(fitRedundant(128, 48, 4)).toBe(48);
    expect(fitRedundant(128, 48, 3)).toBe(49);
    expect(fitRedundant(256, 0, 12)).toBe(8);
  });
});
