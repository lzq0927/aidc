import { afterEach, expect, it, vi } from 'vitest';

// 有库条目不代表该代际的当前布局中一定有这种设备。直接使用评测相同的定位、注入接口。
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

for (const layout of ['pod', 'wuhu']) {
  it(`${layout} 两代方案中的每个单故障用例都有可注入目标`, async () => {
    vi.stubGlobal('__AIDC_LAYOUT__', layout);
    const { Sim, LAYOUT } = await import('../../src/sim/sim.js');
    const { casesOf } = await import('../../src/platform/cases.ts');
    expect(LAYOUT).toBe(layout);
    for (const gen of ['gen1', 'gen2'] as const) {
      const ids = new Set(casesOf(gen).filter(c => c.kind === '单条故障').map(c => c.modeId));
      expect(ids.size).toBeGreaterThan(0);
      const sim = new Sim(42, { gen });
      for (const id of ids) {
        const target = sim.pickTarget(id, { pod: '1' });
        expect.soft(target && sim.inject(target, id), [gen, id, target].join(' ')).toBeTruthy();
        if (target) sim.repair(target);
      }
    }
  });
}
