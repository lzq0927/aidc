// 引擎内调度器：预算、并发上限、分块预填充、KV 抢占、故障时的两种处理。
import { describe, it, expect } from 'vitest';
import { Scheduler, newReq, type SchedConfig } from '../../src/sim/serve/sched.ts';

const cfg = (o: Partial<SchedConfig> = {}): SchedConfig => ({ maxNumSeqs: 8, maxBatchedTokens: 512, blockSize: 16, numBlocks: 1000, longPrefill: 0, ...o });
const run = (s: Scheduler, steps: number, t0 = 0) => { let t = t0; for (let i = 0; i < steps; i++) { const p = s.schedule(); t += 0.03; s.update(p, t); } return t; };

describe('调度器：一个请求从进来到结束', () => {
  it('提示词一步算完，同一步出第一个 token，之后每步一个', () => {
    const s = new Scheduler(cfg()), r = newReq(0, 0, 100, 5);
    s.add(r);
    const p = s.schedule();
    expect(p.items).toEqual([{ req: r, n: 100 }]);
    expect(p.prefillTokens).toBe(100);
    s.update(p, 0.03);
    expect(r.out).toBe(1); expect(r.firstTokenAt).toBe(0.03); expect(r.blocks).toBe(7);
    const p2 = s.schedule();
    expect(p2.items[0].n).toBe(1); expect(p2.decodeSeqs).toBe(1);
    s.update(p2, 0.06);
    run(s, 3, 0.06);
    expect(r.status).toBe('done'); expect(r.out).toBe(5);
    expect(s.running.length).toBe(0); expect(s.free).toBe(1000);
  });
  it('提示词比预算长就分几步预填充', () => {
    const s = new Scheduler(cfg()), r = newReq(0, 0, 1200, 3);
    s.add(r);
    const ns: number[] = [];
    for (let i = 0; i < 3; i++) { const p = s.schedule(); ns.push(p.items[0].n); s.update(p, i); }
    expect(ns).toEqual([512, 512, 176]);
    expect(r.out).toBe(1);
  });
  it('long_prefill_token_threshold 限制单个请求一步的预填充量', () => {
    const s = new Scheduler(cfg({ longPrefill: 128 })), r = newReq(0, 0, 300, 2);
    s.add(r);
    expect(s.schedule().items[0].n).toBe(128);
  });
});

describe('调度器：预算和并发上限', () => {
  it('一步里算的 token 不超过预算；正在跑的先排', () => {
    const s = new Scheduler(cfg());
    for (let i = 0; i < 6; i++) s.add(newReq(i, 0, 200, 50));
    for (let k = 0; k < 20; k++) {
      const p = s.schedule();
      expect(p.items.reduce((a, x) => a + x.n, 0)).toBeLessThanOrEqual(512);
      const firstNew = p.items.findIndex((x) => x.req.computed === 0);
      if (firstNew >= 0) expect(p.items.slice(firstNew).every((x) => x.req.computed === 0 || x.req.computed < x.req.prompt)).toBe(true);
      s.update(p, k);
    }
  });
  it('同时在跑的不超过 max_num_seqs', () => {
    const s = new Scheduler(cfg({ maxNumSeqs: 3 }));
    for (let i = 0; i < 10; i++) s.add(newReq(i, 0, 10, 100));
    for (let k = 0; k < 30; k++) { const p = s.schedule(); expect(s.running.length).toBeLessThanOrEqual(3); s.update(p, k); }
    expect(s.waiting.length).toBe(7);
  });
});

describe('调度器：KV 块', () => {
  it('块不够时抢占排在最后的请求，它从头重算；这一步不接新请求', () => {
    const s = new Scheduler(cfg({ numBlocks: 8 }));   // 128 个 token
    const a = newReq(0, 0, 60, 200), b = newReq(1, 0, 60, 200), c = newReq(2, 0, 10, 5);
    s.add(a); s.add(b);
    let pre: number[] = [];
    for (let k = 0; k < 12 && !pre.length; k++) { if (k === 3) s.add(c); const p = s.schedule(); pre = p.preempted.map((x) => x.id); if (pre.length) expect(p.items.some((x) => x.req.computed === 0 && x.req !== a)).toBe(false); s.update(p, k); }
    expect(pre.length).toBeGreaterThan(0);
    const victim = [a, b, c].find((x) => x.id === pre[0])!;
    expect(victim.status).toBe('waiting'); expect(victim.computed).toBe(0); expect(victim.blocks).toBe(0);
    expect(victim.recomputed).toBeGreaterThan(0);
    expect(s.waiting[0]).toBe(victim);
  });
  it('任何时刻：空闲块 + 各请求占的块 = 总块数', () => {
    const s = new Scheduler(cfg({ numBlocks: 40, maxNumSeqs: 6 }));
    const all = Array.from({ length: 30 }, (_, i) => newReq(i, 0, 20 + (i * 37) % 150, 5 + (i * 11) % 40));
    let k = 0;
    for (; k < 2000 && (all.some((r) => r.status !== 'done')); k++) {
      if (k < all.length) s.add(all[k]);
      const p = s.schedule(); s.update(p, k);
      expect(s.free + all.reduce((x, r) => x + r.blocks, 0)).toBe(40);
      expect(s.free).toBeGreaterThanOrEqual(0);
    }
    expect(all.every((r) => r.status === 'done' && r.out === r.maxOut)).toBe(true);
  });
});

describe('调度器：故障时的两种处理', () => {
  const warm = () => { const s = new Scheduler(cfg({ maxNumSeqs: 2 })); const rs = [0, 1, 2].map((i) => newReq(i, 0, 50, 100)); rs.forEach((r) => s.add(r)); run(s, 10); return { s, rs }; };
  it('recompute：在跑的回到等待队列，已生成的 token 保留，KV 清空，恢复后接着生成', () => {
    const { s, rs } = warm();
    const out0 = rs[0].out;
    expect(out0).toBeGreaterThan(0);
    s.preemptAll();
    expect(s.running.length).toBe(0); expect(s.waiting.length).toBe(3); expect(s.free).toBe(1000);
    expect(rs[0].out).toBe(out0); expect(rs[0].computed).toBe(0); expect(rs[0].recomputed).toBe(50 + out0 - 1);
    const p = s.schedule();
    expect(p.items.find((x) => x.req === rs[0])!.n).toBe(50 + out0);   // 提示词和已生成的一起重算
    s.update(p, 1);
    expect(rs[0].out).toBe(out0 + 1);
  });
  it('fail：在跑的和排队的全部中止', () => {
    const { s } = warm();
    const ab = s.abortAll();
    expect(ab.length).toBe(3); expect(s.unfinished).toBe(0); expect(s.free).toBe(1000);
    expect(ab.every((r) => r.blocks === 0 && r.computed === 0)).toBe(true);
  });
});
