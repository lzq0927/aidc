// 推理业务仿真：故障 → 检测 → 编排器指令 → 恢复 的全过程，以及和整实例重启的对照。
import { describe, it, expect } from 'vitest';
import { simulate, compare, fmea, cardsAt, genRequests, preconditions, decodeCapacity, stepMs, rebalancedRow, popularity, mulberry32, fitRedundant, DEFAULTS, FAULTS, FAULT_KINDS, CHECKIN_TIMEOUT, type ServeConfig, type ServeResult } from '../../src/sim/serve/serve.ts';
import { replicaCount } from '../../src/sim/serve/eplb.ts';

const C = (o: Partial<ServeConfig> = {}): ServeConfig => ({ ...DEFAULTS, duration: 240, qps: 8, faultAt: 40, ...o });
const states = (r: ServeResult, rank: number) => r.segs[rank].map((s) => s.state).filter((s, i, a) => s !== a[i - 1]);
type Body = { instruction: string; params: Record<string, unknown>; request_id: string };
const allPosts = (r: ServeResult) => r.orch.filter((o) => o.method === 'POST').map((o) => o.body as Body);
/** 恢复指令（不算 pause）。 */
const posts = (r: ServeResult) => allPosts(r).filter((b) => b.instruction !== 'pause');
const resp = (r: ServeResult, pred: (x: Record<string, unknown>) => boolean) => r.orch.some((o) => Array.isArray(o.resp) && (o.resp as Record<string, unknown>[]).some(pred));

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
    const post = r.orch.find((o) => o.method === 'POST' && (o.body as Body).instruction === 'scale_down')!;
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
    // 一个进程退出，平台就重建整个实例：其余引擎还卡在收发上就被一起重启
    expect(states(rs, 0)).toEqual(['healthy', 'hung', 'restarting', 'healthy']);
    expect(states(rs, 1)).toEqual(['healthy', 'hung', 'dead', 'removed']);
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

describe('故障模式库', () => {
  it('九种故障都有说明和上游代码位置', () => {
    expect(FAULT_KINDS.length).toBe(9);
    for (const k of FAULT_KINDS) { const f = FAULTS[k]; expect(f.name && f.what && f.detect && f.action && f.src).toBeTruthy(); }
  });
  it('每一种都能收场：要么恢复接业务，要么明确报出无卡可用', () => {
    const rows = fmea(C());
    expect(rows.map((x) => x.kind)).toEqual(FAULT_KINDS);
    for (const x of rows) expect(x.outcome).not.toBe('到结束还没恢复');
    const by = Object.fromEntries(rows.map((x) => [x.kind, x]));
    expect(by.transient.engines1).toBe(4); expect(by.optimeout.engines1).toBe(4); expect(by.slow.engines1).toBe(4); expect(by['uce-kv'].engines1).toBe(4);
    expect(by.kill.engines1).toBe(3); expect(by.engine.engines1).toBe(3); expect(by.link.engines1).toBe(3); expect(by['uce-nonkv'].engines1).toBe(3);
    expect(by.node.engines1).toBe(0);   // 4 张卡都在同一个节点上
    expect(by.link.outage).toBeGreaterThan(by.kill.outage + 10);
  });
});

describe('进程和整机', () => {
  it('引擎进程崩溃：状态接口连不上，编排器当成失联处理；卡没坏', () => {
    const r = simulate(C({ faultKind: 'engine' }));
    expect(states(r, 1)).toEqual(['healthy', 'dead', 'removed']);
    expect(resp(r, (x) => x.rank === 1 && x.error === 'connection refused')).toBe(true);
    expect(posts(r).map((p) => p.instruction)).toEqual(['scale_down']);
    expect(r.cards[r.cards.length - 1].bad).toEqual([]);
  });
  it('卡掉线：引擎还在，状态是 dead；卡记为坏卡', () => {
    const r = simulate(C());
    expect(resp(r, (x) => x.rank === 1 && x.status === 'dead' && x.fault_info === 'RuntimeError')).toBe(true);
    expect(cardsAt(r, 39).bad).toEqual([]); expect(cardsAt(r, 41).bad).toEqual([1]);
  });
  it('整节点掉电（两个节点）：一次摘掉一半的 rank，冗余给够就能接着跑', () => {
    const r = simulate(C({ faultKind: 'node', dp: 16, nRedundant: 128, qps: 12 }));
    expect(r.incidents[0].ranks).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    const p = posts(r);
    expect(p.length).toBe(1); expect(p[0].params.removed_dp_ranks).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(p[0].params.dp_master_ip).toBe('10.0.0.18');
    expect(r.summary.engines1).toBe(8);
    expect(cardsAt(r, 100).bad).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });
  it('整节点掉电（冗余不够）：缩容失败是终态，转整实例重启，只剩另一个节点', () => {
    const r = simulate(C({ faultKind: 'node', dp: 16, nRedundant: 48, qps: 12, duration: 480 }));
    expect(r.placements.map((p) => p.kind)).toEqual(['init', 'failed', 'restart']);
    expect(r.summary.engines1).toBe(8);
  });
  it('整节点掉电（只有一个节点）：全部失联，重启也无卡可用', () => {
    const r = simulate(C({ faultKind: 'node' }));
    expect(r.incidents[0].outcome).toBe('无卡可用，服务中断');
    expect(r.summary.engines1).toBe(0); expect(posts(r).length).toBe(0);
    expect(r.summary.outage).toBeCloseTo(200, 0);
  });
});

describe('设备和链路', () => {
  it('设备挂死：出事的卡自己也要等算子超时，全部引擎同时报出来，retry 恢复', () => {
    const r = simulate(C({ faultKind: 'optimeout' }));
    for (const k of [0, 1, 2, 3]) expect(states(r, k)).toEqual(['healthy', 'hung', 'diagnosing', 'unhealthy', 'recovering', 'healthy']);
    expect(allPosts(r).map((p) => p.instruction)).toEqual(['retry']);
    expect(r.incidents[0].detected! - 40).toBeGreaterThanOrEqual(10);
  });
  it('链路故障：retry 失败不是终态；带外定位后结束坏卡的进程，再缩容', () => {
    const r = simulate(C({ faultKind: 'link' }));
    expect(allPosts(r).map((p) => p.instruction)).toEqual(['retry', 'scale_down']);
    expect(resp(r, (x) => x.status === 'unhealthy' && x.ft_state === 'failed' && x.ft_error === '[FT] Recovery vote failed')).toBe(true);
    expect(r.orch.some((o) => o.path === '结束进程' && o.to[0] === 1)).toBe(true);
    expect(r.segs[0].every((s) => s.state !== 'dead')).toBe(true);
    expect(r.summary.engines1).toBe(3); expect(r.summary.restartSec).toBe(0);
  });
  it('链路故障、没有带外定位：只能整实例重启；有备卡就回到满配', () => {
    const a = simulate(C({ faultKind: 'link', oobLocate: false, duration: 480 }));
    expect(a.incidents[0].chain).toEqual(['retry', '整实例重启']);
    expect(a.summary.engines1).toBe(3);
    const b = simulate(C({ faultKind: 'link', oobLocate: false, duration: 480, spare: 1 }));
    expect(b.summary.engines1).toBe(4);
    expect(b.cards[b.cards.length - 1].map[1]).toEqual([4]); expect(b.cards[b.cards.length - 1].bad).toEqual([1]);
  });
  it('重试次数：多试一次，多花一轮超时', () => {
    const a = simulate(C({ faultKind: 'link' })), b = simulate(C({ faultKind: 'link', maxRetry: 2 }));
    expect(posts(b).map((p) => p.instruction)).toEqual(['retry', 'retry', 'scale_down']);
    expect(b.summary.outage).toBeGreaterThan(a.summary.outage + 10);
  });
  it('慢节点，卡顿比超时短：全体停一会儿，没有任何指令', () => {
    const r = simulate(C({ faultKind: 'slow', slowSec: 6 }));
    for (const k of [0, 1, 2, 3]) expect(states(r, k)).toEqual(['healthy', 'hung', 'healthy']);
    expect(allPosts(r).length).toBe(0);
    expect(r.summary.outage).toBeCloseTo(6, 1);
    expect(r.summary.failedStream + r.summary.failedTimeout).toBe(0);
    expect(r.incidents[0].detected).toBeNull();
  });
  it('慢节点，卡顿比超时长：同伴误判成故障，中断比卡顿本身还长', () => {
    const r = simulate(C({ faultKind: 'slow', slowSec: 25 }));
    expect(states(r, 0)).toEqual(['healthy', 'hung', 'diagnosing', 'unhealthy', 'recovering', 'healthy']);
    expect(posts(r).map((p) => p.instruction)).toEqual(['retry']);
    expect(r.summary.engines1).toBe(4);
    expect(r.summary.outage).toBeGreaterThan(25 + 10);
    // 超时放宽到比卡顿长，就只是一次卡顿
    expect(simulate(C({ faultKind: 'slow', slowSec: 25, npuOpTimeout: 30 })).summary.outage).toBeCloseTo(25, 1);
  });
  it('没开容错时，慢节点的误判代价是一次整实例重启', () => {
    const r = simulate(C({ faultKind: 'slow', slowSec: 25, strategy: 'restart', duration: 480 }));
    expect(r.summary.restartSec).toBeGreaterThan(180); expect(r.summary.engines1).toBe(4);
  });
});

describe('检测', () => {
  it('同伴卡在主机侧的 CPU 组上：等的是 CPU 组超时', () => {
    const r = simulate(C({ detectPath: 'cpu' }));
    expect(r.incidents[0].path).toBe('CPU 组超时 15 s');
    expect(r.incidents[0].detected! - 40).toBeGreaterThanOrEqual(15);
    expect(simulate(C()).incidents[0].path).toBe('NPU 算子超时 10 s');
  });
  it('自动：按故障落在一步里的位置定；空闲时起步先碰到的是 CPU 组', () => {
    const r = simulate(C({ detectPath: 'auto' }));
    expect(['CPU 组超时 15 s', 'NPU 算子超时 10 s']).toContain(r.incidents[0].path);
    const idle = simulate(C({ detectPath: 'auto', workload: 'poisson', qps: 0.02, proactivePause: false, duration: 480 }));
    expect(idle.incidents[0].path).toBe('空闲，没有步在跑');
  });
  it('全部空闲时卡掉线：其余引擎一直报健康，pause 让它们停下来，再缩容', () => {
    const r = simulate(C({ workload: 'poisson', qps: 0.02, duration: 300 }));
    expect(allPosts(r).map((p) => p.instruction)).toEqual(['pause', 'scale_down']);
    expect(states(r, 0)).toEqual(['healthy', 'diagnosing', 'unhealthy', 'recovering', 'healthy']);
    expect(resp(r, (x) => x.status === 'unhealthy' && x.fault_info === 'FaultTolerancePause')).toBe(true);
    expect(r.incidents[0].recovered! - 40).toBeLessThan(20);
  });
  it('不主动 pause：要等下一个请求进来、卡住、超时，才轮到缩容', () => {
    const a = simulate(C({ workload: 'poisson', qps: 0.02, duration: 300 })), b = simulate(C({ workload: 'poisson', qps: 0.02, duration: 300, proactivePause: false }));
    expect(allPosts(b).map((p) => p.instruction)).toEqual(['scale_down']);
    expect(b.incidents[0].recovered!).toBeGreaterThan(a.incidents[0].recovered! + 10);
  });
  it('空闲时的设备类故障是潜伏的：要到有步在跑才暴露', () => {
    const r = simulate(C({ faultKind: 'transient', workload: 'poisson', qps: 0.02, duration: 300 }));
    expect(r.incidents[0].t0).toBeGreaterThan(40);
    expect(r.events.some((e) => e.text.includes('要等下一个请求进来才暴露'))).toBe(true);
  });
  it('忙的时候 pause 不能让卡住的引擎提前停下：准入先关掉，还是要等超时', () => {
    const r = simulate(C());
    expect(allPosts(r).map((p) => p.instruction)).toEqual(['pause', 'scale_down']);
    const diag = r.segs[0].find((s) => s.state === 'diagnosing')!;
    expect(diag.t0).toBeLessThan(40 + 3);
    expect(r.segs[0].find((s) => s.state === 'unhealthy')!.t0).toBeGreaterThanOrEqual(40 + 10);
  });
  it('缩容以后协调器停用，引擎空闲时也在跑空批：再出事不用等请求', () => {
    const r = simulate(C({ dp: 8, nRedundant: 64, workload: 'poisson', qps: 0.02, duration: 300, proactivePause: false, fault2: true, fault2At: 200, fault2Rank: 5 }));
    const second = r.incidents[1];
    expect(r.incidents[0].path).toBe('空闲，没有步在跑');
    expect(second.path).toBe('NPU 算子超时 10 s');
    expect(second.detected! - second.t0).toBeLessThan(11);
  });
});

describe('编排器和恢复期限', () => {
  it('request_id 发得不一致：签到 10 秒超时，这一轮作废，重发才成', () => {
    const a = simulate(C()), r = simulate(C({ orchBug: 'rid' }));
    expect(posts(r).map((p) => p.instruction)).toEqual(['scale_down', 'scale_down']);
    expect(resp(r, (x) => typeof x.ft_error === 'string' && x.ft_error.includes('Not all engines joined recovery round'))).toBe(true);
    expect(r.segs[0].every((s) => s.state !== 'dead')).toBe(true);
    expect(r.summary.outage - a.summary.outage).toBeGreaterThan(CHECKIN_TIMEOUT - 0.01);
    expect(r.summary.engines1).toBe(3);
  });
  it('漏发一个引擎：同样是签到超时', () => {
    const r = simulate(C({ faultKind: 'transient', orchBug: 'partial' }));
    const sent = r.orch.filter((o) => o.method === 'POST' && (o.body as Body).instruction === 'retry').map((o) => o.to);
    expect(sent).toEqual([[0, 1, 2], [0, 1, 2, 3]]);
    expect(r.summary.engines1).toBe(4);
  });
  it('恢复期限不因为失败的轮次重新计：期限太短，恢复到一半引擎就退出了', () => {
    const r = simulate(C({ orchBug: 'rid', recoveryTimeout: 15, duration: 480 }));
    expect(r.events.some((e) => e.text.includes('No recovery within 15s timeout'))).toBe(true);
    expect(r.orch.some((o) => o.path === '整实例重启')).toBe(true);
    expect(r.summary.restartSec).toBeGreaterThan(180);
  });
  it('scale_down 进行中又坏一张：参与的引擎等 CPU 组超时后全部 DEAD（终态），整实例重启', () => {
    const r = simulate(C({ duration: 480, fault2: true, fault2At: 54, fault2Rank: 2 }));
    expect(r.incidents.length).toBe(1); expect(r.incidents[0].ranks).toEqual([1, 2]);
    expect(r.segs[0].some((s) => s.state === 'dead' && s.label === 'Recovery failed; full restart required')).toBe(true);
    expect(r.summary.engines1).toBe(2);
  });
  it('retry 进行中坏一张：这一轮失败但不是终态，接着缩容', () => {
    const r = simulate(C({ faultKind: 'transient', fault2: true, fault2At: 53, fault2Rank: 2 }));
    expect(posts(r).map((p) => p.instruction)).toEqual(['retry', 'scale_down']);
    expect(r.segs[0].every((s) => s.state !== 'dead')).toBe(true);
    expect(r.summary.engines1).toBe(3);
  });
  it('已经缩过容的实例再遇到 KV 区内存错误：做不了原地恢复，只能重启', () => {
    const r = simulate(C({ duration: 480, fault2: true, fault2Kind: 'uce-kv', fault2At: 120, fault2Rank: 2 }));
    expect(r.orch.some((o) => o.note.includes('HBM UCE recovery after scale-down requires engine restart'))).toBe(true);
    expect(r.incidents[1].chain[r.incidents[1].chain.length - 1]).toBe('整实例重启');
  });
  it('状态接口：恢复中报 unhealthy + ft_state recovering；缩容以后掩码里有死 rank', () => {
    const r = simulate(C({ dp: 8, nRedundant: 64, qps: 12, duration: 300, fault2: true, fault2At: 120, fault2Rank: 5 }));
    const masks = r.orch.flatMap((o) => (Array.isArray(o.resp) ? (o.resp as Record<string, unknown>[]) : [])).filter((x) => x.mask).map((x) => (x.mask as number[]).join(''));
    expect(masks).toContain('00000000'); expect(masks).toContain('01000000');
  });
});

describe('恢复容量', () => {
  it('不开容错 + 备卡：重启时备卡顶替坏卡，回到满配', () => {
    const r = simulate(C({ strategy: 'restart', spare: 1, duration: 480 }));
    expect(r.summary.engines1).toBe(4);
    const last = r.cards[r.cards.length - 1];
    expect(last.map[1]).toEqual([4]); expect(last.spare).toEqual([]); expect(last.bad).toEqual([1]);
  });
  it('TP=2：坏一张卡，同组的好卡跟着停；备卡只换坏的那张', () => {
    const r = simulate(C({ tp: 2, nRedundant: 64, maxBatchedTokens: 1024, strategy: 'restart', spare: 1, duration: 480 }));
    const last = r.cards[r.cards.length - 1];
    expect(last.map[1]).toEqual([8, 3]); expect(last.bad).toEqual([2]);
    expect(r.summary.engines1).toBe(4);
  });
  it('计划内恢复满配：摘流、排空、重启，回到 DP=4', () => {
    const r = simulate(C({ duration: 600, restoreAt: 150 }));
    expect(r.incidents.map((x) => x.kind)).toEqual(['kill', 'planned']);
    expect(r.segs[0].some((s) => s.state === 'draining')).toBe(true);
    expect(r.placements.map((p) => p.kind)).toEqual(['init', 'scale_down', 'restart']);
    expect(r.summary.engines1).toBe(4);
    expect(r.flags[r.flags.length - 1]).toMatchObject({ coordinatorDisabled: false, eplbSuppressed: false });
    expect(r.cards[r.cards.length - 1].bad).toEqual([]);
  });
  it('引擎进程崩溃（卡没坏）以后缩了容：不换件，计划内重启就能回满配', () => {
    const r = simulate(C({ faultKind: 'engine', duration: 600, restoreAt: 150 }));
    expect(r.summary.engines1).toBe(4);
    expect(r.orch.find((o) => o.path === '计划内重启')!.note).not.toContain('更换');
  });
  it('已经是满配就不做', () => {
    const r = simulate(C({ faultKind: 'transient', restoreAt: 150 }));
    expect(r.incidents.length).toBe(1); expect(r.orch.some((o) => o.path === '计划内重启')).toBe(false);
  });
});
