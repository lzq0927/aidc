// 视图读仿真用的只读接口（任务 2.6）。
// 3D 和它的子模块只拿到这个对象：能读状态、能查某个机柜和 NPU 的明细，不能注入故障、不能推进时间、不能开关机制。
// 说明：这里给出的是同一批状态对象的引用，不是每帧拷贝一份；约束的是"视图能调用什么"，对象内部的字段没有逐个冻结。
/* eslint-disable @typescript-eslint/no-explicit-any */

export interface SimView {
  /** 仿真时刻，真实秒 */
  readonly t: number;
  /** 复位次数；视图用它判断"是不是换了一次仿真" */
  readonly resetCount: number;
  /** 全部部件，按编号索引 */
  readonly comps: Readonly<Record<string, any>>;
  readonly pods: Readonly<Record<string, any>>;
  readonly sns: Readonly<Record<string, any>>;
  readonly jobs: readonly any[];
  readonly gens: readonly any[];
  /** 设施架构：gen1 当前一代，gen2 下一代 */
  readonly gen: string;
  /** 一个计算柜里 8 个节点、64 张 NPU 的状态 */
  rackUnits(rackId: string): any;
  /** 一张 NPU 里 36 个 AI 子系统的状态 */
  npuCores(rackId: string, node: number, npu: number): any;
  /** 柜内部件的中文名 */
  unitName(path: string): string;
}

const READ = ['t', 'resetCount', 'comps', 'pods', 'sns', 'jobs', 'gens', 'gen'] as const;
const CALL = ['rackUnits', 'npuCores', 'unitName'] as const;

/** 给仿真对象套一层只读外壳。读清单以外的成员会直接报错，方便在开发时发现视图越界。 */
export function viewOf(sim: any): SimView {
  const v: Record<string, unknown> = {};
  for (const k of READ) Object.defineProperty(v, k, { get: () => sim[k], enumerable: true });
  for (const k of CALL) v[k] = (...a: unknown[]) => sim[k](...a);
  return new Proxy(Object.freeze(v), {
    get(target, key) {
      if (typeof key === 'symbol' || key in target) return (target as any)[key];
      throw new Error(`视图读了只读接口以外的仿真成员：${String(key)}`);
    },
    set(_t, key) { throw new Error(`视图不能改仿真状态：${String(key)}`); },
  }) as unknown as SimView;
}
