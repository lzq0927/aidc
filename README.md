# AIDC 数字孪生

AI 数据中心的 3D 数字孪生、故障注入仿真和 2D 设计仿真工作台。超节点按 Atlas 950 SuperPoD 的 1024 卡形态建模，故障模式和可靠性机制参考 ReMAP。

- 设计文档：[docs/design](docs/design/README.md)
- 实施进度：[docs/design/08 第 6 节](docs/design/08-验证与实施计划.md)
- 备份卡策略：[交互报告](public/reports/spare-cards/index.html) · [复核记录](reports/spare-cards/REVIEW.md) · [计算与维护](reports/spare-cards/README.md)

## 运行

需要 Node.js 24 或更新版本。

```bash
npm install
```

```bash
npm run dev
```

打开终端里显示的地址。顶栏"设计工作台"进入 2D 工作台，也可以直接打开 `#/workbench/net`。

备份卡策略报告位于 `/reports/spare-cards/index.html`，构建时随 `public/` 一起复制。也可直接打开该 HTML 离线阅读、切换配置、下载内嵌的数据和复算脚本。修改报告源文件后运行 `npm run report:build`，用 `npm run report:test` 校验（需 Python 3，无第三方 Python 依赖）。

## 检查

| 命令 | 做什么 | 耗时 |
|---|---|---|
| `npm run typecheck` | 类型检查 | 几秒 |
| `npm test` | 单元测试：形态自检、官方数字、流量仿真手算核对等 | 几秒 |
| `npm run test:regression` | 故障回归：每条故障模式和组合用例各跑两遍，加可复现和检查点分层保存的用例 | 约 4 分钟 |
| `npm run check` | 类型检查 + 全部测试 + 构建 | 约 4 分钟 |

回归的基准在 `tests/regression/__snapshots__`。改动让某个用例的结局、事件数或触发的机制变了，测试会失败并列出差异；确认是有意的改动以后，用 `npx vitest run tests/regression -u` 更新基准。

## 目录

```
src/model      超节点形态、组网、通信路径、场景文件、资产清单（无界面依赖）
src/data       故障模式库、可靠性机制库
src/sim        事件仿真（真实时间）；flow/ 是流量仿真和训练通信模型；kernel/ 是公共部分；
               story.ts 把一次故障讲成几步；view.ts 是视图读仿真用的只读接口
src/io         和 ReMAP 的导入导出、证据包
src/views      twin3d 三维场景 · workbench 二维工作台 · shell 外壳 · shared 共用组件
tests/unit     单元测试
tests/regression  故障回归
docs/design    详细设计
```
