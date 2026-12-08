# 备份卡策略报告

发布文件：`public/reports/spare-cards/index.html`。运行 Vite 后访问 `/reports/spare-cards/index.html`；也可直接打开 HTML 离线使用。文件内包含样式、图表、数据、交互逻辑及两份可下载的 Python 复算脚本，无外部 CDN。只下载 HTML 时也能在启用 JavaScript 的浏览器中导出数据和脚本。

## 修改与构建

要求项目既有的 Node.js 24+ 和 Python 3.10+，无需安装 Python 第三方库。

```bash
npm run report:build
npm run report:test
npm run build
```

`report:build` 重新计算数据并生成 HTML、JSON 和脚本副本；`report:test` 运行数学校验并检查发布文件是否与源文件一致。`npm run build` 按 Vite 的规则把已生成的 `public/` 内容复制到 `dist/`，无需改变现有仿真入口。

| 文件 | 用途 |
|---|---|
| `calculate.py` | 精确 T 窗口概率、年度界限、最小库存搜索、敏感性场景 |
| `annual_bounds.py` | 年度二阶组合矩的解析上界 |
| `template.html` | 报告正文、输入条件与完整推导 |
| `style.css` | 桌面、手机、打印样式 |
| `report.js` | 构建与浏览器共用的图表渲染、交互和导出 |
| `build.mjs` | 生成静态可读且离线可交互的单文件报告 |
| `REVIEW.md` | 原附件核验结论、修正项与证据范围 |
| `../../tests/reports/test_spare_cards.py` | 独立组合枚举、数值积分、原报告数值对照及边界测试 |

不要直接修改 `public/reports/spare-cards/` 下的生成文件。页面的初始图表与后续交互使用同一套渲染函数；即使禁用 JavaScript，默认结论和全部静态数据表仍然可读。

## 复算

```bash
cd reports/spare-cards
python3 calculate.py --output /tmp/spare-cards-data.json
```

输出的 `window_days` 明确记录精确公式的窗口长度 **H=T**。`annual_*` 对应 `horizon_days`（报告中固定 365 天）的界限。特别是 6/12 小时维修场景，`window_safe` 不是 24 小时满足率。

`annual_risk_lower` 与 `annual_risk_upper` 直接计算短缺风险，避免对接近 1 的满足率做减法丢失极小概率。数学界限在模型假设下成立；实现使用双精度浮点，显示值舍入。最小库存只有在本组下界达标、前一组上界不达标时才称为“已证明最小”。

## 证据范围

这是独立的库存规划报告，不修改数字孪生的故障注入、检查点或恢复内核。4K/8K 表示抽象共享资源池；实际 Atlas 950 的通信和调度能力仍需另行验证。该模型不覆盖共因故障、备卡失效、维修排队、亲和性碎片或激活失败。
