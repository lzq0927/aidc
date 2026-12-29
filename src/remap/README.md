# ReMAP 计算核心（迁入）

本目录除 `aidc-scenario.ts` 和本文件外，都是从 `lzq0927/remap` 的 `main` 分支（提交 `2a01b80`）`packages/core/src/` 原样拷入的，没有改动。
它是纯计算代码，只依赖 zod：模型定义、目标分配、可用度评估、措施设计（贡献、推荐）、离散事件仿真验证，以及"组网口径"的典型组网和场景。

`aidc-scenario.ts` 是本项目新增的：在组网口径（Atlas 950 参考设计）之上，把机房供配电换成本项目园区模型的分层设施（外电、楼内配电、POD 供电、冷却），得到整座 AIDC 的模型。

要跟上游同步时，重新拷 `packages/core/src/*.ts` 覆盖即可；`tests/unit/remap-topology.test.ts` 是上游同名测试，用来确认拷入后结果不变。
