// T6：故障回归。故障模式库里每一条各注入一次，再跑组合用例。
// 每个用例用一个新的仿真对象和固定种子，互不影响，可以单独跑。
// 仿真内核还是 JavaScript（迁移中），这里先按 any 使用。
import { describe, expect, it } from 'vitest';
import { Sim, PRESETS, PRESETS_GEN2 } from '../../src/sim/sim.js';
import { FAULT_MODES, forGen, type GenId } from '../../src/data/library.ts';
import { buildSteps } from '../../src/sim/story.ts';

// 时间是真实秒：注入前先走 1 分钟，注入后至少看 12 小时（人工恢复 4 小时 + 计算侧现场更换 2 小时都在里面）；启用现场更换时看到设施部件换好为止
const SEED = 42, WARMUP = 60, HORIZON = 12 * 3600;

/** contained / recovered = 多久处置完成 / 多久完全恢复（真实秒，取整到 10 秒，避免微小的数值差异让基准抖动） */
export interface Summary { state: string; alarms: number; podOk: number; events: number; mechs: string[]; contained: number | null; recovered: number | null }

export function runCase(inject: (sim: any) => void, repair: boolean, seed = SEED, horizon = HORIZON, gen: GenId = 'gen1'): { sim: any; summary: Summary } {
  const sim: any = new (Sim as any)(seed, { gen });
  sim.mech['M-REPAIR'] = repair;
  sim.advance(WARMUP);
  inject(sim);
  if (repair) {
    // 现场更换的时间按部件类型取设施可靠性数据表（修理时间 + 到场和备件等待），长的要四十多小时：看到最慢的那个部件换好之后再过 2 小时
    sim.advance(30);   // 组合用例里延迟注入的那几条也注入了
    const slowest = Math.max(0, ...Object.values(sim.comps as Record<string, any>).filter((c) => c.type !== 'rack' && sim.hasFault(c.id)).map((c) => sim.repairSeconds(c)));
    sim.advance(Math.max(horizon, slowest + 2 * 3600) - 30);
  } else sim.advance(horizon);
  const mechs = [...new Set<string>(sim.events.map((e: any) => e.mech).filter(Boolean))].sort();
  const r10 = (v: number | null | undefined) => (v == null ? null : Math.round(v / 10) * 10);
  return { sim, summary: { state: sim.ep.state, alarms: sim.kpi.alarms, podOk: sim.kpi.podOk, events: sim.events.length, mechs, contained: r10(sim.ep.conRec), recovered: r10(sim.ep.redRec) } };
}

type Case = [string, (sim: any) => void];
/** 这一代适用的每条故障模式各注入一次，再加组合用例。下一代的组合只取不改室外气温的（高温天的几组在 gen2.test.ts 里断言：气温不回落就谈不上“完全恢复”）。 */
const casesOf = (gen: GenId): Case[] => [
  ...forGen(FAULT_MODES, gen).map((m): Case => [m.id, (sim) => sim.inject(sim.pickTarget(m.id, { pod: '1' }), m.id)]),
  ...((gen === 'gen2' ? PRESETS_GEN2 : PRESETS) as any[]).filter((p) => p.ambient == null).map((p): Case => [`组合：${p.title}`, (sim) => sim.injectPreset(p)]),
];
/** 不修就不会“处置完成”的故障：只看它还撑着的那一段（小时）。放空以后的过程在 coverage 测试里断言。 */
const HOLD_ONLY: Record<string, number> = { 'WATER-hard': 6, 'SECLEAK-hard': 3, '组合：超节点 1-1 二次侧漏液：TMU 不停机补液': 3 };
/** 步数上限的例外：比 8 步多几步。 */
const EXTRA_STEPS: Record<string, number> = { 'TX-hard': 1, 'UTIL-hard@gen2': 2 };
/** 不启用现场更换时走不到“结果”的用例：全园区掉电，没有可倒换的地方（见下面的说明）。 */
const NO_END = new Set(['组合：市电中断 + 储能故障 + 两组柴发起不来：BBU 几分钟放空']);

/**
 * repair = false：不启用现场更换，结局必须是"已处置"或"完全恢复"。
 * repair = true：启用现场更换，结局必须是"完全恢复"，告警清零，16 个 POD 全部正常。
 * 每个用例的摘要（结局、事件数、触发过的机制）存成基准；改动之后摘要变了，测试会提示差异，由人确认。
 */
export function faultRegression(repair: boolean, gen: GenId = 'gen1') {
  const CASES = casesOf(gen), G2 = gen === 'gen2';
  describe(`故障回归 · ${G2 ? '下一代 · ' : ''}${repair ? '启用现场更换' : '不启用现场更换'}`, () => {
    if (G2) it('用例数 = 这一代适用的故障模式 + 不改气温的组合', () => expect(CASES).toHaveLength(forGen(FAULT_MODES, 'gen2').length + (PRESETS_GEN2 as any[]).filter((p) => p.ambient == null).length));
    else it('用例数 = 46 条故障模式 + 5 组组合', () => expect(CASES).toHaveLength(51));
    it.each(CASES)('%s', (_name, inject) => {
      // 补水中断不修的话，蓄水 12 小时（假设）放空后全园区冷源失效，那不是“处置完成”；下一代的二次侧漏液同理（补液箱 4 小时，假设）。这里只看还撑着的阶段
      const { sim, summary } = runCase(inject, repair, SEED, !repair && HOLD_ONLY[_name] ? HOLD_ONLY[_name] * 3600 : HORIZON, gen);
      // 讲解：第一步是故障，最后一步是结果；单条故障不超过 8 步（变压器故障多一段"UPS 转电池"，9 步；启用现场更换再多一步）
      const steps = buildSteps(sim);
      expect(steps[0].cls).toBe('fault');
      // 例外：下一代“市电中断 + 储能故障 + 两组柴发起不来”。下一代的柴发按园区合并（4 组需 3 组），坏两组就是全园区掉电，
      // 热备超节点也在同一个园区里，不修就恢复不了。这一条不修时停在“已中断”，没有结果步
      if (repair || !NO_END.has(_name)) expect(steps[steps.length - 1].cls).toBe('result');
      expect(new Set(steps.map((s) => s.id)).size).toBe(steps.length);
      // 例外：启用现场更换的补水中断。公开数据里市政停水平均 12.68 小时（转引），比蓄水 12 小时（假设）长约 40 分钟：
      // 蓄水在补水恢复前放空，全园区冷源失效、逐个超节点过温降频和回滚，补水恢复后回到正常。步数很多，结局仍必须是“完全恢复”
      if (!_name.startsWith('组合') && !(repair && _name === 'WATER-hard')) expect(steps.length).toBeLessThanOrEqual(8 + (EXTRA_STEPS[G2 ? `${_name}@gen2` : _name] ?? 0) + (repair ? 1 : 0));
      if (repair) expect(summary).toMatchObject({ state: 'recovered', alarms: 0, podOk: 16 });
      else expect(NO_END.has(_name) ? ['ongoing'] : ['recovered', 'contained']).toContain(summary.state);
      expect(summary).toMatchSnapshot();
    }, 300_000);   // 启用现场更换时最长的用例要仿真四十多小时
  });
}
