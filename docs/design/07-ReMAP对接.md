# 07 ReMAP 对接

这一篇讲的是和 ReMAP 之间**通过文件交换参数**这件事。可用度评估本身已经不靠文件来回传：ReMAP 的计算核心后来原样迁入了本仓库（`src/remap/`），工作台里直接出评估结果，方法和口径见 [13](13-可靠性四步与分层建模.md)。

## 1 分工和方向

两个工具各自独立运行，通过文件交换数据（你选定的方式）。

```mermaid
flowchart LR
  subgraph ReMAP
    RM[统一模型 remap-core.v1：模块 · 故障模式 · 措施]
    RT[超节点拓扑 SupernodeTopology]
  end
  subgraph AIDC
    AL[故障模式库 · 机制库]
    AP[超节点形态]
    AS[事件仿真 · 流量仿真]
  end
  RM -- 导入：失效率、检出率、恢复链参数 --> AL
  AP -- 导出：数量 --> RT
  AS -- 导出：证据包（参数取值和依据） --> RM
```

| 方向 | 内容 | 用途 |
|---|---|---|
| ReMAP → AIDC | 故障模式的失效率、检出率、检出时间、恢复链各级的成功率和耗时 | AIDC 的两个库和 ReMAP 保持一致，不各写一份 |
| AIDC → ReMAP | 超节点的数量关系 | ReMAP 按规模折算部件数量 |
| AIDC → ReMAP | 仿真算出的参数取值和依据 | ReMAP 的措施参数有物理依据 |

交换的文件里不含评估结果（可用度、MTBF、达标判定）：这些数现在由迁入的计算核心在本仓库里算，只在 [13](13-可靠性四步与分层建模.md) 和页面上出现。

## 2 导入：ReMAP 模型 → AIDC 的库

### 2.1 来源

ReMAP 任务里的统一模型。文件里的字段是 `schemaVersion`（值为 `remap-core.v1`）、`scenario`、`groups`、`modules`、`modes`（故障模式）、`measures`（措施）、`allocation`。AIDC 读其中的 `modes`、`measures` 和 `scenario.overhead`。

实现时用 ReMAP 的默认模型（`defaultCoreModel()`，12 个模块、15 条故障模式、29 条措施）核对过这些字段，这份文件留在 `tests/fixtures/remap-core.default.json` 里当测试用例。

### 2.2 字段对应

故障模式：

| ReMAP 字段 | AIDC 用在 | 说明 |
|---|---|---|
| `id`、`moduleId`、`name` | 对应到 AIDC 的故障模式 | 两边标识不同，靠一张对应表（见 2.3） |
| `kind`（hard / slow / sdc） | `kind` | 含义相同 |
| `fit` | `fit` | 每卡等效 FIT；只用于展示和加权随机注入 |
| `coverage` | 检测机制的检出率 | |
| `detectHours`、`lateDetectHours` | 检测机制的及时检出耗时、漏检后发现时间 | 小时换成秒 |
| `ladder.{级别}.success` | 恢复阶梯这一级是否适用、成功率 | 成功率为 0 表示不适用 |
| `ladder.{级别}.hours` | 恢复阶梯这一级的耗时 | 标为"由流量仿真给出"的参数只作对照，不覆盖 |
| `reworkHours` | 只作对照 | AIDC 按任务实际运行算重算时间 |
| `impact` | 只作对照 | AIDC 由带宽和速度算影响 |

措施：只读 `effects` 里的参数取值，用来在界面上显示"ReMAP 现在取多少"，方便和仿真结果并排比较。

### 2.3 对应表

两边的故障模式不是一一对应的：AIDC 为了能注入到具体位置，把对象拆得更细，还加了供电和冷却的设施级条目。所以需要一张人工维护的对应表：

```ts
interface ModeMapping {
  aidc: string;              // 'MEMP-hard'
  remap: string | null;      // ReMAP 的故障模式标识；null 表示 ReMAP 里没有
  share?: number;            // 一条 ReMAP 模式拆成多条 AIDC 模式时，各占多少 FIT
}
```

- 导入时逐条报告：对上的、ReMAP 有而 AIDC 没有的、AIDC 有而 ReMAP 没有的。
- 对不上的不猜，保持 AIDC 原值并在报告里列出。

### 2.4 导入后的规则

- 导入的值来源标为 `remap`，带上文件名和导入时间。
- 导入不改变 AIDC 的因果规则，只改参数。
- 导入前后跑一遍回归，结局发生变化的用例列出来给人确认。

## 3 导出：超节点形态 → ReMAP 拓扑

ReMAP 的 `SupernodeTopology` 描述各层的数量关系，用来按规模折算部件数量。AIDC 的形态可以直接给出这些数。

| ReMAP 字段 | 950 的 1024 卡形态 | 取自形态的 |
|---|---|---|
| `cardsPerSupernode` | 1024 | 柜 × 节点 × 每节点卡数 |
| `cardsPerRack` | 64 | 节点 × 每节点卡数 |
| `cardsPerNode` | 8 | 每节点卡数 |
| `cardsPerBoard` | 8 | 一块 NPU 刀片 |
| `scaleUpSwitchesPerRack` | 4 | 每柜互联刀片 |
| `interconnectRacksPerSupernode` | 4 | 互联柜数 |
| `l2DevicesPerSupernode` | 16 | 互联设备数 |
| `ioBladesPerRack` | 2 | 每柜 IO 转换刀片 |
| `planesPerSupernode` | 8 | 平面数 |
| `opticalLinksPerNode` | 16 | 每柜 128 条 ÷ 8 个节点 |
| `source` | 官方资料链接和取用日期 | 形态的来源字段 |

说明：

- `supernodesPerPod` 不导出。ReMAP 里的"Pod"是平台分组（默认 32 个超节点一组），AIDC 里的 `pod` 是冷源分区（`wuhu` 布局下是象限，13 个超节点；`pod` 布局下是 POD，4 个超节点），两者不是一个概念。
- 互联柜数量官方有两种说法（正文 2 柜、图和官网规格 4 柜）。导出时带上当前形态用的是哪一种，ReMAP 那边已经把它记为"来源冲突"。
- 核对：按 ReMAP 的光模块公式，2 × 节点数 × 每节点光链路 = 2 × 128 × 16 = 4096，和 AIDC 的 2048 条链路 × 2 端一致。

## 4 导出：证据包

### 4.1 内容

证据包是一个 JSON 文件。每一项对应 ReMAP 里一条措施的一组参数，格式直接符合 ReMAP 的措施定义，ReMAP 读进来就是一条措施；另外附上依据，让人能追到这个数是怎么来的。

```ts
interface EvidencePackage {
  version: 'aidc-evidence.v1';
  createdAt: string;
  scenario: Scenario;                  // 产生这些结果的完整输入，可以在 AIDC 里重新打开复算
  schemeName?: string;
  items: EvidenceItem[];
}
interface EvidenceItem {
  measure: {                           // 字段和 ReMAP 的措施定义一致
    id: string; name: string;
    category: 'checkpoint' | string;
    modeIds: string[];                 // 作用的故障模式（ReMAP 标识）
    effects: { param: string; op: 'set'; value: number }[];
    applicability: number; enabled: boolean; hold: boolean;
    evidence: 'assumed';               // 见 4.3
    rationale: string;                 // 一段话说明依据
    source: string;                    // 'AIDC 流量仿真 F1/F2 · 方案名 · 日期'
  };
  basis: {
    scenarioRef: string;               // 场景哈希
    results: Record<string, number>;   // 仿真的原始结果，AIDC 的单位
    official: string[];                // 用到的官方数据
    assumed: { name: string; value: number; unit: string }[];   // 用到的假设值
    bottleneck: string;                // 卡在哪一段
  };
}
```

### 4.2 参数对应

| AIDC 的结果 | ReMAP 参数 | 换算 |
|---|---|---|
| 每次保存阻塞、保存间隔 | `overhead` | 阻塞 ÷（间隔 + 阻塞） |
| 平均重算 | `reworkHours` | 秒 ÷ 3600 |
| 恢复时间（固定耗时 + 加载） | `restart.hours` | 秒 ÷ 3600 |
| 弹性恢复耗时 | `elastic.hours` | 秒 ÷ 3600 |
| 进程重调度耗时 | `process.hours` | 秒 ÷ 3600 |
| 检出时间 | `detectHours` | 秒 ÷ 3600 |
| 网络退化期间的速度损失 | `{级别}.impact` 或 `impact` | 1 − 速度系数 |

现在导出的只有前三项（`overhead`、`restart.hours`、`reworkHours`，见 `src/io/evidence.ts`）。检出时间、弹性恢复和进程重调度的耗时仍取机制库里的值，没有导出；网络退化对训练速度的影响不做成措施参数，只放在 `findings` 里（见 4.5）。

和 ReMAP 现有措施的对照，以默认场景为例：

| 参数 | ReMAP "CKPT 回滚优化"的取值 | AIDC 默认场景算出的 |
|---|---|---|
| `overhead` | 0.1 秒 ÷ 120 秒 ≈ 0.08% | 0.2 秒 ÷ 600 秒 ≈ 0.033% |
| `restart.hours` | 300 秒 | 268 秒（其中 240 秒是假设的固定耗时） |
| `reworkHours` | 60 秒（间隔 120 秒的一半） | 326 秒（间隔 600 秒的一半 + 26 秒未落盘） |

### 4.3 可信程度

ReMAP 的措施有三种证据状态：已有实测证据、已立项待验证、设计假设。

AIDC 导出的一律记为**设计假设**。理由：仿真不是实测；而且多数结果依赖官方没有给的带宽。`rationale` 里写清楚用了哪些官方数据、哪些假设值，由 ReMAP 的使用者决定采不采用。等有了实测带宽，把假设值换成实测值重新导出，证据状态由使用者在 ReMAP 里改。

### 4.4 文件示例

```json
{
  "version": "aidc-evidence.v1",
  "createdAt": "2026-12-04T10:00:00Z",
  "schemeName": "Host 内存缓冲 128GB · 业务面落盘",
  "items": [{
    "measure": {
      "id": "aidc-ckpt-tiered",
      "name": "检查点分层保存（Host 内存缓冲）",
      "category": "checkpoint",
      "modeIds": [],
      "effects": [
        { "param": "overhead", "op": "set", "value": 0.00033 },
        { "param": "restart.hours", "op": "set", "value": 0.0744 },
        { "param": "reworkHours", "op": "set", "value": 0.0906 }
      ],
      "applicability": 1, "enabled": false, "hold": false,
      "evidence": "assumed",
      "rationale": "AIDC 流量仿真：10 TB 检查点、1024 卡、本节点 Host 内存缓冲、落盘到远端存储走业务面。写入卡在 Host 内存写入带宽，排空卡在存储后端总带宽。依赖 3 个假设值：Host 内存 600 GB/s、存储后端 400 GB/s、固定耗时 240 秒。",
      "source": "AIDC 流量仿真 F1/F2 · 2026-12-04"
    },
    "basis": {
      "scenarioRef": "sha256:…",
      "results": { "saveBlockSec": 0.195, "durableSec": 26.5, "loadSec": 28.0, "restoreSec": 268, "avgReworkSec": 326 },
      "official": ["每张 NPU 互联带宽 1.68 TB/s", "业务面每节点 2 × 25GE", "每节点内存上限 24 × 96 GB"],
      "assumed": [
        { "name": "Host 内存读写带宽 / 节点", "value": 600, "unit": "GB/s" },
        { "name": "存储后端总带宽", "value": 400, "unit": "GB/s" },
        { "name": "加载以外的固定耗时", "value": 240, "unit": "秒" }
      ],
      "bottleneck": "存储后端总带宽"
    }
  }]
}
```

`enabled` 默认是 `false`：导入 ReMAP 以后是一条待启用的措施，不会自动改变评估结果。

### 4.5 实现时的调整

- 证据包多了两个字段：`findings`（不对应 ReMAP 某个参数、但设计时用得上的结论，目前是"互联柜离线时的训练速度"）和 `topology`（第 3 节的拓扑数量）。
- 网络退化对训练速度的影响没有做成措施。ReMAP 的 `impact` 是整条恢复链的系数，和"带宽下降时慢多少"不是一个含义，硬套会误导，所以只放在 `findings` 里。
- 包里同时带了流量和通信的原始参数（`flow`、`comm`），复算就是用它们重新跑一遍再比对。

## 5 校验

| 环节 | 校验 |
|---|---|
| 读 ReMAP 模型 | 版本标识是 `remap-core.v1`；按 AIDC 需要的字段做结构校验；多出来的字段忽略 |
| 写证据包 | 每个 `effects.param` 必须在 ReMAP 的参数清单里；数值在 ReMAP 允许的范围内（小时数 0 到 8760，比例 0 到 1） |
| 复算 | 证据包里带完整场景；在 AIDC 里重新打开，结果必须和包里的 `results` 一致 |
| 版本 | 两边的版本标识写在文件头；不认识的版本拒绝读取并说明原因 |

ReMAP 的参数清单和取值范围抄在 `src/io/remap.ts` 里（`REMAP_VERSION`、`REMAP_LEVELS`、`REMAP_PARAMS`、`REMAP_CATEGORIES`、`isRatioParam`），读模型的结构校验用 zod 写在同一个文件里。ReMAP 改了模型定义，这一份要跟着改；测试里用一份 ReMAP 的真实模型文件（`tests/fixtures/remap-core.default.json`）做读写往返，定义对不上时测试会失败。

## 6 ReMAP 一侧需要配合的事

这些不在 AIDC 仓库里做，列出来供你安排：

| 项 | 说明 |
|---|---|
| 导出统一模型 | ReMAP 能把当前任务的模型存成一个 JSON 文件（如果已有导出功能，直接用） |
| 导入证据包 | 读 `aidc-evidence.v1`，把每个 `measure` 加进措施表（默认不启用），把 `basis` 显示在措施的依据里 |
| 导入拓扑 | 读 AIDC 导出的拓扑数量，填进超节点拓扑配置 |

如果 ReMAP 暂时不加导入功能，证据包里的 `measure` 也可以由人照着填，因为字段是一一对应的。

## 7 工作流

```mermaid
sequenceDiagram
  participant U as 设计人员
  participant A as AIDC
  participant R as ReMAP
  U->>R: 导出当前模型
  U->>A: 导入模型，库与 ReMAP 一致
  U->>A: 在工作台调组网、任务、机制参数，比较方案
  A-->>U: 各方案的阻塞、恢复时间、瓶颈
  U->>A: 选定方案，导出证据包
  U->>R: 导入证据包，得到一条待启用的措施
  U->>R: 启用措施，重新评估可用度
  R-->>U: 是否达标
```
