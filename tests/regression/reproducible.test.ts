// T7：同一个场景、同一个种子，事件日志必须逐条相同
import { expect, it } from 'vitest';
import { runCase } from './cases.ts';

it('UPS 故障跑两次，事件日志完全相同', () => {
  const log = () => runCase((sim) => sim.inject('ups_1_A'), false).sim.events.map((e: any) => `${e.t.toFixed(6)} ${e.comp} ${e.msg}`);
  const a = log(), b = log();
  expect(a.length).toBeGreaterThan(10);
  expect(a).toEqual(b);
});
it('换种子，检查点的保存相位不同，回滚说明里的数字随之不同', () => {
  const text = (seed: number) => runCase((sim) => sim.inject('ups_1_A'), false, seed).sim.events.map((e: any) => e.msg).join('\n');
  expect(text(7)).not.toEqual(text(11));
});
