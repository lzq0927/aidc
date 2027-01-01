// 覆盖检查（按华为公开图纸的布局：4 个象限 × 13 个超节点，每象限 3 个中压组）。用例和 POD 布局是同一份。
import { vi } from 'vitest';
vi.hoisted(() => { (globalThis as any).__AIDC_LAYOUT__ = 'wuhu'; });
import { coverage } from './coverage-cases.ts';

coverage();
