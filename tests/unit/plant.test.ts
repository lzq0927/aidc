// 冷却系统图和供电单线图，POD 布局（默认，见 tests/setup-layout.ts）：一个 POD 4 个超节点、4 台冷却塔、1 个中压组。
// 测试主体两种布局共用，在 plant-suite.ts 里；图纸布局的那一遍在 wuhu-plant.test.ts。
import { plantSuite } from './plant-suite.ts';

plantSuite('pod');
