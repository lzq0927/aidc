// 专家放置，以及减卡缩容时的专家重分配。
//
// 出处：vLLM 的容错框架（vllm/v1/worker/sentinel/eplb_redistribute.py、vllm/distributed/eplb/eplb_state.py）
// 和 vllm-ascend 在它上面做的昇腾适配（vllm_ascend/worker/sentinel、distributed/device_communicators/npu_communicator.py）。
// 这里是逐句移植，不是重新设计：遍历顺序、排序方向、报错条件都和上游一致，
// tests/unit/serve-eplb.test.ts 用"原样执行上游函数源码"得到的结果逐项对拍（tests/fixtures/vllm-eplb-redistribute.json）。
//
// 几个概念：
//   · 逻辑专家：模型里的一个 MoE 专家，编号 0..N-1。
//   · 物理槽位：某个 EP rank 上的一份专家权重。槽位总数 = N + 冗余数 R，每个 EP rank 拿连续的 (N+R)/EP 个。
//   · physical_to_logical（p2l）：每一层一行，p2l[槽位] = 这个槽位里放的逻辑专家；-1 表示槽位所在的 rank 已经死了。
//   · 一个 DP rank（一个引擎）占连续的 TP 个 EP rank。减卡缩容摘掉的单位是 DP rank，也就是 TP 张卡。

/** 初始放置：先放一遍全部逻辑专家，再把冗余槽位按 i % N 补上（EplbState.build_initial_global_physical_to_logical_map）。 */
export function initialPlacement(nLogical: number, nRedundant: number): number[] {
  const row = Array.from({ length: nLogical }, (_, i) => i);
  for (let i = 0; i < nRedundant; i++) row.push(i % nLogical);
  return row;
}

/** 槽位总数要能被 EP 数整除，最少要补几个冗余（vllm.config.parallel.get_min_num_redundant_experts）。 */
export const minRedundant = (nLogical: number, epSize: number) => ((-nLogical % epSize) + epSize) % epSize;

/** 死掉的 DP rank 对应哪些 EP rank：每个 DP rank 占连续的 tp × pcp 个（compute_dead_ep_ranks）。 */
export function deadEpRanks(deadDp: Iterable<number>, tp: number, pcp = 1): number[] {
  const block = tp * pcp, out: number[] = [];
  for (const d of deadDp) for (let o = 0; o < block; o++) out.push(d * block + o);
  return out.sort((a, b) => a - b);
}

/** 把死 rank 的槽位原地标成 -1，形状不变（mark_dead_expert_slots_inplace）。 */
export function markDead(p2l: number[][], deadEp: Iterable<number>, nLocal: number): void {
  const dead = [...deadEp];
  for (const row of p2l) for (const r of dead) for (let s = 0; s < nLocal; s++) row[r * nLocal + s] = -1;
}

/** 存活槽位不够放下全部逻辑专家。上游在这里抛 RuntimeError，缩容失败，引擎转为 DEAD。 */
export class RedundancyError extends Error {
  layer: number; logical: number;
  constructor(layer: number, logical: number) {
    super(`Layer ${layer}: no redundant slot for missing expert ${logical}. EPLB redundancy insufficient.`);
    this.layer = layer; this.logical = logical;
  }
}

/**
 * 给丢了全部副本的逻辑专家找新槽位：从副本数大于 1 的专家那里借（redistribute_expert_placement）。
 * 原地改 p2l，返回需要从磁盘重载权重的（层，逻辑专家）列表，按层、专家编号升序。
 * 各存活 rank 各自跑一遍这个函数，结果必须逐位相同，所以全程没有随机、没有跨 rank 通信。
 */
export function redistribute(p2l: number[][], nLogical: number, nLocal: number): [number, number][] {
  const out: [number, number][] = [];
  p2l.forEach((row, layer) => {
    const count = new Map<number, number>();
    for (const l of row) if (l >= 0) count.set(l, (count.get(l) ?? 0) + 1);
    const missing: number[] = [];
    for (let l = 0; l < nLogical; l++) if (!count.has(l)) missing.push(l);
    if (!missing.length) return;
    // 每个 rank 上可以让出来的槽位：里面的专家还有别的副本。先让副本最多的；同样多时让槽位号大的（Python 元组倒序）
    const byRank = new Map<number, [number, number][]>();
    row.forEach((l, slot) => {
      if (l >= 0 && (count.get(l) ?? 0) > 1) {
        const r = Math.floor(slot / nLocal);
        if (!byRank.has(r)) byRank.set(r, []);
        byRank.get(r)!.push([count.get(l)!, slot]);
      }
    });
    const buckets = [...byRank.keys()].sort((a, b) => a - b).map((r) => byRank.get(r)!.sort((a, b) => b[0] - a[0] || b[1] - a[1]));
    // 各 rank 轮流出一个（zip_longest），重载的权重量在各 rank 上大致平均
    const queue: number[] = [], longest = Math.max(0, ...buckets.map((b) => b.length));
    for (let i = 0; i < longest; i++) for (const b of buckets) if (i < b.length) queue.push(b[i][1]);
    let qi = 0;
    for (const logical of missing) {
      for (;;) {
        if (qi >= queue.length) throw new RedundancyError(layer, logical);
        const slot = queue[qi++], prev = row[slot];
        // 再查一次：前面的借用可能已经让 prev 只剩一个副本，这个槽位就不能再让了
        if ((count.get(prev) ?? 0) > 1) { row[slot] = logical; count.set(prev, count.get(prev)! - 1); out.push([layer, logical]); break; }
      }
    }
  });
  return out.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

/** 原始 EP rank → 压缩后的 rank（死 rank 是 -1）。MC2 的 dispatch / combine 按存活 rank 的次序索引。 */
export function origToDense(epSize: number, deadEp: Iterable<number>): number[] {
  const dead = new Set(deadEp), t = new Array<number>(epSize).fill(-1);
  let k = 0;
  for (let r = 0; r < epSize; r++) if (!dead.has(r)) t[r] = k++;
  return t;
}

/**
 * 每次 MC2 调用都带上的 elastic_info（_NpuAll2AllManager._rebuild_elastic_info）：
 * [是否缩容中, 存活 EP 数, 共享专家 rank 数, 存活的物理专家数] + 原始→压缩表 + 压缩→原始表。
 * 死 rank 留在设备的 EP 组里，靠这张表被跳过；张量原地改写，已经捕获的图不用重建。
 */
export function elasticInfo(epSize: number, deadEp: Iterable<number>, nLocal: number): number[] {
  const t1 = origToDense(epSize, deadEp), alive = t1.flatMap((d, r) => (d >= 0 ? [r] : []));
  const t2 = new Array<number>(epSize).fill(-1);
  alive.forEach((r, i) => { t2[i] = r; });
  return [1, alive.length, 0, alive.length * nLocal, ...t1, ...t2];
}

/** 路由表里的物理专家号改成"压缩 rank × 每 rank 槽位数 + 槽位"（densify_routing_tables）。指到死 rank 上就报错。 */
export function densify(ids: number[], o2d: number[], nLocal: number): number[] {
  return ids.map((id) => {
    if (id < 0) throw new Error('[FT] expert replica routing table references empty slots after redistribution; every logical expert must have a live replica.');
    const d = o2d[Math.floor(id / nLocal)];
    if (d < 0) throw new Error('[FT] expert replica routing table references dead EP ranks after redistribution; the placement did not vacate the dead ranks.');
    return d * nLocal + (id % nLocal);
  });
}

/** 每个逻辑专家现在有几个副本。 */
export function replicaCount(row: number[], nLogical: number): number[] {
  const c = new Array<number>(nLogical).fill(0);
  for (const l of row) if (l >= 0) c[l]++;
  return c;
}

/**
 * 每个 EP rank 分到的 MoE 负载占比（合计为 1；死 rank 是 0）。
 * 一个逻辑专家的 token 在它的各个副本之间平分，popularity 是各逻辑专家被路由到的概率（合计为 1）。
 */
export function rankLoad(row: number[], nLogical: number, nLocal: number, popularity: number[]): number[] {
  const c = replicaCount(row, nLogical), q = new Array<number>(row.length / nLocal).fill(0);
  row.forEach((l, slot) => { if (l >= 0) q[Math.floor(slot / nLocal)] += popularity[l] / c[l]; });
  return q;
}
