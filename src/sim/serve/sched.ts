// 一个引擎（一个 DP rank）里的请求调度：连续批处理、分块预填充、KV 块池、抢占。
//
// 按 vLLM v1 调度器（vllm/v1/core/sched/scheduler.py 的 schedule / update_from_output / _preempt_request）的结构移植，
// 只留和容量、时延有关的部分：
//   · 每一步有一个 token 预算（max_num_batched_tokens）。先排正在跑的请求，再从等待队列里接新的；
//   · 一个请求这一步要算的 token = 提示词加已生成的 − 已经算进 KV 的；解码阶段每步 1 个；
//   · KV 按块分配（每块 16 个 token）。块不够时抢占排在最后的那个正在跑的请求：
//     释放它的块、已算的 token 清零、放回等待队列队首，以后从头重算；这一步不再接新请求；
//   · 一个请求把现有 token 全算完的那一步，采样出下一个 token。
// 没有移植的：前缀缓存、推测解码、多模态编码器、优先级调度、KV 连接器、异步调度。

export interface Req {
  id: number;
  /** 用户发出请求的时刻，秒。重试不改它。 */
  arrival: number;
  prompt: number;
  maxOut: number;
  engine: number;
  status: 'new' | 'waiting' | 'running' | 'done' | 'failed';
  /** 已经算进 KV 的 token 数。被抢占或故障后清零。 */
  computed: number;
  /** 已经生成的 token 数。 */
  out: number;
  blocks: number;
  firstTokenAt: number | null;
  finishAt: number | null;
  /** 被拒绝（503）或连接失败后重试的次数。 */
  rejects: number;
  /** 生成到一半被中止的次数（故障策略为 fail，或所在引擎死掉）。 */
  aborts: number;
  /** 因为抢占或故障恢复而重算的 token 数。 */
  recomputed: number;
  /** 相邻两个输出 token 之间最长的间隔，秒。 */
  maxGap: number;
  lastTokenAt: number | null;
  /** 失败原因：stream 是输出到一半连接断了，timeout 是一直进不了引擎、等到客户端放弃。 */
  fail: '' | 'stream' | 'timeout';
}

export const newReq = (id: number, arrival: number, prompt: number, maxOut: number): Req =>
  ({ id, arrival, prompt, maxOut, engine: -1, status: 'new', computed: 0, out: 0, blocks: 0, firstTokenAt: null, finishAt: null, rejects: 0, aborts: 0, recomputed: 0, maxGap: 0, lastTokenAt: null, fail: '' });

export interface SchedConfig {
  /** max_num_seqs：同时在跑的请求数上限。 */
  maxNumSeqs: number;
  /** max_num_batched_tokens：一步里最多算多少 token。 */
  maxBatchedTokens: number;
  blockSize: number;
  /** KV 块总数。 */
  numBlocks: number;
  /** long_prefill_token_threshold：单个请求一步里最多预填充多少 token；0 表示不限。 */
  longPrefill: number;
}

export interface StepPlan {
  items: { req: Req; n: number }[];
  /** 这一步里预填充的 token 数和解码的请求数。 */
  prefillTokens: number;
  decodeSeqs: number;
  preempted: Req[];
}

export class Scheduler {
  cfg: SchedConfig;
  waiting: Req[] = [];
  running: Req[] = [];
  free: number;
  constructor(cfg: SchedConfig) { this.cfg = cfg; this.free = cfg.numBlocks; }

  get unfinished() { return this.waiting.length + this.running.length; }
  get usedBlocks() { return this.cfg.numBlocks - this.free; }

  add(r: Req) { r.status = 'waiting'; this.waiting.push(r); }

  private need(r: Req, n: number) { return Math.ceil((r.computed + n) / this.cfg.blockSize) - r.blocks; }
  private release(r: Req) { this.free += r.blocks; r.blocks = 0; }

  /** 抢占：释放块，已算的清零，回到等待队列队首。调用方负责先把它从 running 里拿出来。 */
  preempt(r: Req) {
    r.recomputed += r.computed;
    this.release(r); r.computed = 0; r.status = 'waiting';
    this.waiting.unshift(r);
  }

  schedule(): StepPlan {
    const { maxNumSeqs, maxBatchedTokens, longPrefill } = this.cfg;
    const plan: StepPlan = { items: [], prefillTokens: 0, decodeSeqs: 0, preempted: [] };
    let budget = maxBatchedTokens;
    const take = (r: Req, n: number) => { const k = this.need(r, n); if (k > 0) { this.free -= k; r.blocks += k; } plan.items.push({ req: r, n }); budget -= n; };
    for (let i = 0; i < this.running.length && budget > 0;) {
      const r = this.running[i];
      let n = r.prompt + r.out - r.computed;
      if (longPrefill > 0 && n > longPrefill) n = longPrefill;
      n = Math.min(n, budget);
      if (n <= 0) { i++; continue; }
      let ok = true;
      while (this.need(r, n) > this.free) {
        const victim = this.running.pop()!;
        const at = plan.items.findIndex((x) => x.req === victim);
        if (at >= 0) { budget += plan.items[at].n; plan.items.splice(at, 1); }
        this.preempt(victim); plan.preempted.push(victim);
        if (victim === r) { ok = false; break; }
      }
      if (!ok) break;
      take(r, n); i++;
    }
    if (!plan.preempted.length) {
      while (this.waiting.length && budget > 0 && this.running.length < maxNumSeqs) {
        const r = this.waiting[0];
        let n = r.prompt + r.out - r.computed;
        if (longPrefill > 0 && n > longPrefill) n = longPrefill;
        n = Math.min(n, budget);
        if (this.need(r, n) > this.free) break;
        this.waiting.shift(); r.status = 'running'; this.running.push(r);
        take(r, n);
      }
    }
    for (const { req, n } of plan.items) { if (req.computed + n >= req.prompt + req.out && req.computed >= req.prompt) plan.decodeSeqs++; else plan.prefillTokens += n; }
    return plan;
  }

  /** 这一步算完：记进 KV，算完全部现有 token 的请求出一个新 token，到长度的请求结束并释放块。 */
  update(plan: StepPlan, now: number): { tokens: number; finished: Req[] } {
    let tokens = 0; const finished: Req[] = [];
    for (const { req, n } of plan.items) {
      if (req.status !== 'running') continue;
      req.computed += n;
      if (req.computed < req.prompt + req.out) continue;
      req.out++; tokens++;
      if (req.firstTokenAt == null) req.firstTokenAt = now;
      if (req.lastTokenAt != null) req.maxGap = Math.max(req.maxGap, now - req.lastTokenAt);
      req.lastTokenAt = now;
      if (req.out >= req.maxOut) { req.status = 'done'; req.finishAt = now; this.release(req); this.running.splice(this.running.indexOf(req), 1); finished.push(req); }
    }
    return { tokens, finished };
  }

  /** 故障策略 recompute：正在跑的全部抢占回等待队列，恢复以后从提示词和已生成的 token 重算 KV，接着生成。 */
  preemptAll() { while (this.running.length) this.preempt(this.running.pop()!); }

  /** 故障策略 fail、带 abort 的重试、引擎死掉：全部请求中止，返回被中止的请求。 */
  abortAll(): Req[] {
    const all = [...this.running, ...this.waiting];
    for (const r of all) { this.release(r); r.computed = 0; }
    this.running = []; this.waiting = []; this.free = this.cfg.numBlocks;
    return all;
  }
}
