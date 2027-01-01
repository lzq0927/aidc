// 冷却系统图和供电单线图，图纸布局（wuhu）：一个象限 13 个超节点、13 台冷却塔、3 个中压组。
// 布局在模块加载时定，所以要在所有 import 之前改（参照 tests/regression/wuhu-layout.test.ts）。测试主体在 plant-suite.ts 里，和 POD 布局共用。
import { vi } from 'vitest';
vi.hoisted(() => { (globalThis as any).__AIDC_LAYOUT__ = 'wuhu'; });
import { plantSuite } from './plant-suite.ts';

plantSuite('wuhu');
