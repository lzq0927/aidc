// 工作台页签：5 个主页签 + 下一代放最后；每个子页只属于一个主页签；供电、制冷的每条故障都能在独立仿真里走出过程。
import { describe, expect, it } from 'vitest';
import { GROUPS, TABS, groupOf } from '../../src/views/workbench/store.ts';
import { FAULT_MODES, forGen } from '../../src/data/library.ts';
import { trial } from '../../src/views/workbench/FaultMechTab.tsx';

describe('工作台页签', () => {
  it('主页签依次是 整体、分解、计算、供电、制冷，下一代在最后', () => {
    expect(GROUPS.map((g) => g[1])).toEqual(['整体', '分解', '计算', '供电', '制冷', '下一代']);
  });
  it('每个子页恰好属于一个主页签；旧页签编号都还在', () => {
    const all = GROUPS.flatMap((g) => [...g[2]]) as string[];
    expect([...all].sort()).toEqual(TABS.map((t) => t[0]).sort());
    expect(new Set(all).size).toBe(all.length);
    for (const old of ['arch', 'gen', 'rela', 'relc', 'net', 'cab', 'path', 'fault', 'cool', 'power', 'flow', 'comm', 'spare', 'serve', 'train', 'compare', 'spec']) expect(all).toContain(old);
    expect(groupOf('cool')[0]).toBe('cooling'); expect(groupOf('serve')[0]).toBe('compute'); expect(groupOf('gen')[0]).toBe('next');
  });
  it('“整体”里有薄弱点排序，排在整座结论后面', () => {
    const all = GROUPS[0][2] as readonly string[];
    expect(all).toContain('weak'); expect(all.indexOf('weak')).toBe(all.indexOf('sum') + 1); expect(groupOf('weak')[0]).toBe('all');
  });
  it('下一代的内容只在最后一个主页签里', () => {
    for (const g of GROUPS.slice(0, 5)) for (const t of g[2]) expect(t.startsWith('g2')).toBe(false);
  });
});

describe('供电、制冷的故障都能注入并走出过程（两代各跑自己适用的那些）', () => {
  const FAC = (m: { layer: string }) => m.layer === 'power' || m.layer === 'cooling';
  it.each((['gen1', 'gen2'] as const).flatMap((g) => forGen(FAULT_MODES, g).filter(FAC).map((m) => [g, m.id] as const)))('%s · %s', (g, id) => {
    const r = trial(id, [], 900, [], g);
    expect(r.steps.length).toBeGreaterThan(0); expect(r.steps[0].cls).toBe('fault'); expect(r.target).toBeTruthy();
  });
  it('下一代的两个故障与机制子页在“下一代”主页签里', () => { expect(groupOf('g2pfm')[0]).toBe('next'); expect(groupOf('g2cfm')[0]).toBe('next'); expect(groupOf('impact')[0]).toBe('all'); expect(TABS).toHaveLength(32); });
});
