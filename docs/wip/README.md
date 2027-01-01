# 未完成的改动

`gen2-faults-partial.patch`：“下一代的故障和机制做实”做到一半的改动（`src/sim/sim.js`、`src/data/library.ts`、`src/data/field-data.ts`），中途被打断，**没有跑过测试，没有并入代码**。

继续时：`git apply docs/wip/gen2-faults-partial.patch`，再按 `tests/regression/coverage-cases.ts` 的做法补下一代的覆盖测试并跑 `npm run check`。做完后删掉这个目录。
