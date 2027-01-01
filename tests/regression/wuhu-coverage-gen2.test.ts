// 覆盖检查 · 下一代设施（按华为公开图纸的象限布局：4 个象限 × 13 个超节点）。用例和 POD 布局是同一份。
// 图纸只覆盖当前一代；下一代在这种布局下只是沿用分区的划分和台数。
import { vi } from 'vitest';
vi.hoisted(() => { (globalThis as any).__AIDC_LAYOUT__ = 'wuhu'; });
import { coverageGen2 } from './coverage-gen2-cases.ts';

coverageGen2();
