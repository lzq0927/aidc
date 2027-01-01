import { defineConfig } from 'vitest/config';

// 单元测试几秒跑完；故障回归每个用例约 3 秒、共 62 个，分成两个文件并行跑
export default defineConfig({
  // 现有测试按原来的 POD 布局跑（tests/setup-layout.ts）；按图纸的布局在 tests/**/wuhu-*.test.ts 里单独测
  test: { setupFiles: ['tests/setup-layout.ts'], include: ['tests/**/*.test.ts'], environment: 'node', testTimeout: 60_000 },
});
