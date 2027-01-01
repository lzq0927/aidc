// 覆盖检查（默认的 POD 布局）：故障模式库的每一条都能注入并走出因果过程；机制库的每一条都有仿真逻辑，可开关的开和关结果不同。
// 用例和两张对照表在 coverage-cases.ts；图纸布局在 wuhu-coverage.test.ts 里再跑一遍。
import { coverage } from './coverage-cases.ts';

coverage();
