// 专家重分配移植的对拍：基准数据是把上游 vLLM 的函数源码原样执行得到的（见 fixture 里的 source / commit / note）。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { initialPlacement, minRedundant, deadEpRanks, markDead, redistribute, RedundancyError, origToDense, elasticInfo, densify, replicaCount, rankLoad } from '../../src/sim/serve/eplb.ts';

interface Case {
  name: string; nLogical: number; nRedundant: number; dp: number; tp: number; deadDp: number[]; deadEp: number[]; nLocal: number;
  before: number[][]; marked: number[][]; after: number[][] | null; reassign: [number, number][] | null; error: string | null;
}
const fx = JSON.parse(readFileSync(new URL('../fixtures/vllm-eplb-redistribute.json', import.meta.url), 'utf8')) as { commit: string; cases: Case[] };

describe('专家重分配：和上游 vLLM 逐项一致', () => {
  it('基准数据覆盖成功和冗余不足两类', () => {
    expect(fx.cases.length).toBeGreaterThanOrEqual(20);
    expect(fx.cases.some((c) => c.error)).toBe(true);
    expect(fx.cases.some((c) => c.reassign && c.reassign.length > 0)).toBe(true);
  });
  it('上游端到端用例的起点就是启动时的顺序放置', () => {
    const c = fx.cases[0];
    expect(c.name).toContain('e2e');
    expect(c.before[0]).toEqual(initialPlacement(c.nLogical, c.nRedundant));
  });
  for (const c of fx.cases) {
    it(c.name, () => {
      // 起点用基准数据里的放置：一部分用例是打乱过的，代表 EPLB 已经重平衡过的状态
      const p2l = c.before.map((row) => [...row]);
      const dead = deadEpRanks(c.deadDp, c.tp);
      expect(dead).toEqual(c.deadEp);
      expect(p2l[0].length / (c.dp * c.tp)).toBe(c.nLocal);
      markDead(p2l, dead, c.nLocal);
      expect(p2l).toEqual(c.marked);
      if (c.error) {
        expect(() => redistribute(p2l, c.nLogical, c.nLocal)).toThrow(c.error);
      } else {
        const re = redistribute(p2l, c.nLogical, c.nLocal);
        expect(p2l).toEqual(c.after);
        expect(re).toEqual(c.reassign);
      }
    });
  }
});

describe('专家放置的辅助函数', () => {
  it('最少冗余数让槽位总数被 EP 数整除', () => {
    expect(minRedundant(128, 4)).toBe(0);
    expect(minRedundant(256, 12)).toBe(8);
    expect((128 + minRedundant(128, 12)) % 12).toBe(0);
  });
  it('一个 DP rank 占连续的 TP 个 EP rank', () => {
    expect(deadEpRanks([1], 4)).toEqual([4, 5, 6, 7]);
    expect(deadEpRanks([2, 0], 2)).toEqual([0, 1, 4, 5]);
  });
  it('重分配以后每个逻辑专家至少一个副本，死 rank 上没有专家', () => {
    const p2l = [initialPlacement(128, 48)];
    markDead(p2l, [1], 44);
    redistribute(p2l, 128, 44);
    expect(Math.min(...replicaCount(p2l[0], 128))).toBeGreaterThanOrEqual(1);
    expect(p2l[0].slice(44, 88).every((x) => x === -1)).toBe(true);
  });
  it('冗余不足时报错信息带层号和专家号', () => {
    const p2l = [initialPlacement(128, 0)];
    markDead(p2l, [0], 32);
    let err: unknown;
    try { redistribute(p2l, 128, 32); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(RedundancyError);
    expect((err as RedundancyError).layer).toBe(0);
    expect((err as RedundancyError).logical).toBe(0);
  });
  it('elastic_info：头四项、原始到压缩表、压缩到原始表', () => {
    expect(origToDense(4, [1])).toEqual([0, -1, 1, 2]);
    expect(elasticInfo(4, [1], 44)).toEqual([1, 3, 0, 132, 0, -1, 1, 2, 0, 2, 3, -1]);
  });
  it('路由表压缩：跳过死 rank；指到死 rank 或空槽位就报错', () => {
    const o2d = origToDense(4, [1]);
    expect(densify([0, 43, 88, 131, 175], o2d, 44)).toEqual([0, 43, 44, 87, 131]);
    expect(() => densify([44], o2d, 44)).toThrow('dead EP ranks');
    expect(() => densify([-1], o2d, 44)).toThrow('empty slots');
  });
  it('各 rank 的负载占比合计为 1，死 rank 为 0', () => {
    const p2l = [initialPlacement(128, 48)];
    const pop = new Array<number>(128).fill(1 / 128);
    const q0 = rankLoad(p2l[0], 128, 44, pop);
    expect(q0.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    markDead(p2l, [1], 44); redistribute(p2l, 128, 44);
    const q1 = rankLoad(p2l[0], 128, 44, pop);
    expect(q1[1]).toBe(0);
    expect(q1.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
  });
});
