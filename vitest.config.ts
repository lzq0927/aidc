import { defineConfig } from 'vitest/config';

// 单元测试几秒跑完；故障回归每个用例约 3 秒、共 62 个，分成两个文件并行跑
export default defineConfig({
  test: { include: ['tests/**/*.test.ts'], environment: 'node', testTimeout: 60_000 },
});
