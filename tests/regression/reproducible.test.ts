// T7：同一个场景、同一个种子，事件日志必须逐条相同
import { expect, it } from 'vitest';
import { runCase } from './cases.ts';
import { PRESETS } from '../../src/sim/sim.js';
// 单独一路 UPS 故障现在业务无感、事件很少；用“另一侧有模块在检修时 UPS 故障”这个会走到封顶、倒换、回滚的场景
const MAINT = (PRESETS as any[]).find((p) => p.id === 'ups_maint');

it('UPS 故障跑两次，事件日志完全相同', () => {
  const log = () => runCase((sim) => sim.injectPreset(MAINT), false).sim.events.map((e: any) => `${e.t.toFixed(6)} ${e.comp} ${e.msg}`);
  const a = log(), b = log();
  expect(a.length).toBeGreaterThan(10);
  expect(a).toEqual(b);
});
it('换种子，检查点的保存相位不同，回滚说明里的数字随之不同', () => {
  const text = (seed: number) => runCase((sim) => sim.injectPreset(MAINT), false, seed).sim.events.map((e: any) => e.msg).join('\n');
  expect(text(7)).not.toEqual(text(11));
});
