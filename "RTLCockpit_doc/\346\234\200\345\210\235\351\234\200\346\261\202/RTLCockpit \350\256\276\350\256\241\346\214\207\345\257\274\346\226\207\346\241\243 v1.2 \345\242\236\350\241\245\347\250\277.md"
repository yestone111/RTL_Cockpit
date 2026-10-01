# RTLCockpit 设计指导文档 v1.2 增补稿

> 本增补稿并入《RTLCockpit 设计指导文档 v1.0》与《v1.1 增强模块开关设计》，形成 v1.2。
> 核心变化：**后台模型统一继承 DSH + 能力侦测 + 策略自适应；配置统一入口 + 七类分组 + 热生效。**
> 本稿为独立完整版本，可直接替换前稿中相关章节。

---

## 一、设计背景

v1.0 定稿时，后台模型写的是“平台用 DeepSeek、SpecLens 用 GLM 5.3”。这是**特例**，不是常态。实际部署中：

- 用户可能换模型，RTLCockpit 不应该硬编码某个 provider。
- DSH 已经管理了模型配置和 API key，RTLCockpit 再管一份是重复。
- 不同模型能力差异大（tool calling、JSON mode、上下文长度），策略必须自适应。

因此 v1.2 确立两条原则：

**原则一：RTLCockpit 不自己管 LLM 端点，直接继承 DSH 当前模型。**
**原则二：模型能力决定策略，策略自适应，用户可覆盖。**

---

## 二、后台模型：统一继承 DSH

### 2.1 模型来源

| 层级                 | 模型来源                 | 说明                |
| ------------------ | -------------------- | ----------------- |
| **RTLCockpit 核心**  | 继承 DSH 当前模型          | 框图生成、吐槽、进度估算、工期倒推 |
| **增强模块（SpecLens）** | 默认继承 DSH，允许 override | 用户可在配置页指定独立模型     |
| **用户显式指定**         | 配置页覆盖                | 最高优先级             |

这样用户只维护一份模型配置，不需要在每个插件里重复填 endpoint 和 key。

### 2.2 为什么不自己管

- **避免重复配置**：DSH 已经有模型管理和 SecretStorage。
- **避免状态不一致**：两套配置容易出现“DSH 用的是 A，RTLCockpit 用的是 B”。
- **避免兼容性问题**：DSH 升级模型接口时，RTLCockpit 自动跟随。
- **降低用户心智负担**：换模型只改一处。

### 2.3 允许 override 的场景

- SpecLens 需要特定模型（如 GLM 5.3）做约束推导。
- 用户想用便宜模型跑吐槽，用强模型跑框图。
- 公司自建推理机只在特定模块可用。

Override 通过配置页指定，不写死在代码里。

---

## 三、模型侦测

### 3.1 侦测目标

RTLCockpit 启动时，从 DSH 运行时读取当前模型信息，构建 `ModelProfile`：

```typescript
interface ModelProfile {
  provider: string        // 'deepseek' | 'openai' | 'anthropic' | 'glm' | 'local' | 'unknown'
  modelId: string         // 'deepseek-v4' | 'glm-5.3' | 'o3-mini' | ...
  displayName: string     // 用于 UI 显示
  capabilities: {
    toolCalling: boolean      // 支持原生 function calling
    toolStream: boolean       // 支持流式工具调用
    jsonMode: boolean         // 支持 JSON mode
    streaming: boolean        // 支持流式输出
    vision: boolean           // 支持图像输入
    maxContext: number        // 最大上下文 token 数
    maxOutput: number         // 最大输出 token 数
  }
  detectedAt: number      // 侦测时间戳
  source: 'runtime' | 'prefix' | 'probe' | 'manual'
}
```

### 3.2 侦测优先级

1. **DSH 运行时元数据**（首选）：DSH 暴露的模型信息最准确。
2. **模型 ID 前缀匹配**（fallback）：如 `deepseek-*`、`glm-*`、`o3-*`、`claude-*`。
3. **能力探测**（首次运行）：发一个最小 tool call 请求，确认是否支持。
4. **用户手动指定**（配置页）：最高优先级，覆盖以上所有。

### 3.3 能力探测

当 DSH 没有暴露模型信息、且前缀匹配失败时，做一次**最小能力探测**：

```typescript
async function probeCapabilities(endpoint: string, modelId: string): Promise<Capabilities> {
  const result: Capabilities = {
    toolCalling: false,
    toolStream: false,
    jsonMode: false,
    streaming: false,
    vision: false,
    maxContext: 4096,   // 保守默认
    maxOutput: 1024,
  }

  // 探测 tool calling
  try {
    const r = await callWithTool({
      tools: [{ name: 'echo', parameters: { type: 'object', properties: { msg: { type: 'string' } } } }],
      messages: [{ role: 'user', content: 'Call echo with msg="hi"' }],
    })
    result.toolCalling = r.toolCalls?.length > 0
  } catch { /* 不支持 */ }

  // 探测 JSON mode
  try {
    const r = await callWithJsonMode({ messages: [{ role: 'user', content: 'Return {"ok":true}' }] })
    result.jsonMode = isValidJson(r.content)
  } catch { /* 不支持 */ }

  // 探测 streaming
  try {
    const r = await callStreaming({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 5 })
    result.streaming = r.chunks > 1
  } catch { /* 不支持 */ }

  // toolStream 依赖 toolCalling + streaming
  result.toolStream = result.toolCalling && result.streaming

  return result
}
```

探测只做一次，结果缓存到 `.rtlcockpit/cache/model-profile.json`。用户可以手动重新探测或手动覆盖。

### 3.4 侦测结果存储

```json
{
  "provider": "deepseek",
  "modelId": "deepseek-v4",
  "displayName": "DeepSeek V4",
  "capabilities": {
    "toolCalling": true,
    "toolStream": true,
    "jsonMode": true,
    "streaming": true,
    "vision": false,
    "maxContext": 128000,
    "maxOutput": 8192
  },
  "detectedAt": 1730000000000,
  "source": "runtime"
}
```

---

## 四、根据模型类型选择策略

### 4.1 策略模型

```typescript
interface ModelStrategy {
  // 调用方式
  useToolCalling: boolean       // 用原生 function calling
  useJsonMode: boolean          // 用 JSON mode
  useStreaming: boolean         // 用流式输出

  // 容错
  maxRetries: number            // 失败重试次数
  retryWithDegrade: boolean     // 重试时降级 prompt

  // 上下文
  chunkContext: boolean         // 是否分块传上下文
  maxContextPerCall: number     // 单次最大上下文

  // 任务特定
  diagramMode: 'direct' | 'structured-json'   // 框图生成方式
  constraintMode: 'one-shot' | 'stepwise'      // 约束推导方式
  commentaryMode: 'llm' | 'template'           // 吐槽生成方式
  estimationMode: 'one-shot' | 'stepwise'      // 进度估算方式
}
```

### 4.2 策略选择器

```typescript
function selectStrategy(profile: ModelProfile, userOverride?: Partial<ModelStrategy>): ModelStrategy {
  const strong = profile.capabilities.toolCalling
    && profile.capabilities.jsonMode
    && profile.capabilities.maxContext >= 32000

  const base: ModelStrategy = strong ? {
    useToolCalling: true,
    useJsonMode: true,
    useStreaming: true,
    maxRetries: 1,
    retryWithDegrade: false,
    chunkContext: false,
    maxContextPerCall: profile.capabilities.maxContext,
    diagramMode: 'direct',
    constraintMode: 'one-shot',
    commentaryMode: 'llm',
    estimationMode: 'one-shot',
  } : {
    useToolCalling: false,
    useJsonMode: false,
    useStreaming: false,
    maxRetries: 3,
    retryWithDegrade: true,
    chunkContext: true,
    maxContextPerCall: Math.min(profile.capabilities.maxContext, 16000),
    diagramMode: 'structured-json',
    constraintMode: 'stepwise',
    commentaryMode: 'template',
    estimationMode: 'stepwise',
  }

  return { ...base, ...userOverride }
}
```

### 4.3 策略矩阵

| 能力        | 强模型                 | 弱模型                                    |
| --------- | ------------------- | -------------------------------------- |
| **工具调用**  | 原生 function calling | 封装 `llm_json`，强制 JSON + schema 校验 + 重试 |
| **结构化输出** | JSON mode 直接返回      | prompt 约束 + 解析 + 失败重试 2–3 次            |
| **流式**    | 开启，减少 token 消耗      | 关闭，等完整响应                               |
| **重试次数**  | 1–2 次               | 3 次，且降级 prompt                         |
| **上下文**   | 可传完整 RTL            | 分块，只传相关模块                              |
| **框图生成**  | 直接生成 Mermaid/JSON   | 先生成结构化 JSON，代码再转图                      |
| **约束推导**  | 一次生成                | 分步生成，逐步验证                              |
| **吐槽生成**  | LLM 自由生成            | 模板 + 槽位填充                              |
| **进度估算**  | 一次估算                | 分步问，不让一次估太多                            |

### 4.4 应用点

| 模块                       | 策略影响                              |
| ------------------------ | --------------------------------- |
| **框图生成**                 | 强模型直接出 Mermaid；弱模型出结构化 JSON，代码生成图 |
| **SpecLens 的 LLM Agent** | 强模型用 tool calling；弱模型走 `llm_json` |
| **吐槽生成**                 | 弱模型降级为模板 + 槽位填充                   |
| **进度估算**                 | 弱模型分步问，不让一次估太多                    |
| **上下文管理**                | 弱模型自动分块，只传当前模块相关代码                |
| **模块层次索引**               | 弱模型只索引当前文件，强模型可全项目                |
| **CDC 分析**               | 弱模型只做信号名启发式，强模型可语义推理              |

### 4.5 `llm_json` 辅助函数

弱模型必须走这条路径：

```typescript
async function llmJson<T>(opts: {
  prompt: string
  schema: JSONSchema
  maxRetries?: number
  strategy: ModelStrategy
}): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
  const maxRetries = opts.maxRetries ?? opts.strategy.maxRetries
  let lastError = ''

  for (let i = 0; i < maxRetries; i++) {
    const prompt = i === 0
      ? opts.prompt
      : `${opts.prompt}\n\n上次输出不符合 schema：${lastError}\n请严格按 schema 输出 JSON，不要任何解释。`

    const raw = await callModel(prompt, { jsonMode: opts.strategy.useJsonMode })
    const parsed = tryParseJson(raw)
    if (!parsed) { lastError = '非法 JSON'; continue }

    const validated = validateSchema(parsed, opts.schema)
    if (!validated.ok) { lastError = validated.error; continue }

    return { ok: true, value: parsed as T }
  }

  return { ok: false, error: `重试 ${maxRetries} 次仍失败：${lastError}` }
}
```

**关键约束**：`llm_json` 必须返回结构化结果，绝不能让自由文本进入下游确定性工具。

### 4.6 侦测结果展示

配置页和状态栏都显示当前模型和策略：

```text
┌─────────────────────────────────────┐
│  🟢 RTLCockpit   ⚫ SpecLens   ⚙️   │
│  模型: DeepSeek V4 (强)             │
│  策略: tool calling + JSON mode     │
└─────────────────────────────────────┘
```

弱模型时：

```text
┌─────────────────────────────────────┐
│  🟢 RTLCockpit   ⚫ SpecLens   ⚙️   │
│  模型: 本地小模型 (弱)              │
│  策略: llm_json + 分块 + 重试3次    │
└─────────────────────────────────────┘
```

用户能看到“系统认为当前模型是强还是弱”，如果判断错了，可以在配置页手动覆盖。

---

## 五、统一配置页

### 5.1 入口

RTLCockpit 状态栏右侧加一个 **齿轮按钮 ⚙️**，点击跳转到配置页面。

配置页面作为 DSH Web UI 的一个**独立标签页**打开，不挤占聊天面板。

### 5.2 页面布局

```text
┌──────────────────────────────────────────────────────────┐
│  RTLCockpit 设置                              [保存] [重置] │
├──────────────┬───────────────────────────────────────────┤
│              │                                           │
│  A. 模型     │  ┌─────────────────────────────────────┐  │
│  B. 仿真后端 │  │ 模型来源                             │  │
│  C. 增强模块 │  │  ○ 继承 DSH（推荐）                  │  │
│  D. 框图显示 │  │  ○ 手动指定                          │  │
│  E. 进度工期 │  │                                     │  │
│  F. 吐槽专区 │  │ 当前模型: DeepSeek V4               │  │
│  G. 路径缓存 │  │ Provider: deepseek                  │  │
│              │  │ Model ID: deepseek-v4               │  │
│              │  │                                     │  │
│              │  │ 能力侦测结果:                        │  │
│              │  │  ☑ tool calling    ☑ JSON mode     │  │
│              │  │  ☑ streaming       ☐ vision        │  │
│              │  │  上下文: 128000   输出: 8192        │  │
│              │  │                                     │  │
│              │  │ [重新侦测] [手动覆盖能力]            │  │
│              │  └─────────────────────────────────────┘  │
│              │                                           │
│              │  策略覆盖:                                │
│              │  ○ 自动（根据能力）                       │
│              │  ○ 强制强模型策略                         │
│              │  ○ 强制弱模型策略                         │
│              │                                           │
├──────────────┴───────────────────────────────────────────┤
│  配置保存到 .rtlcockpit/config.json，热生效，无需重启      │
└──────────────────────────────────────────────────────────┘
```

### 5.3 配置分类

#### A. 模型

| 项        | 说明                                            | 默认       |
| -------- | --------------------------------------------- | -------- |
| 模型来源     | 继承 DSH / 手动指定                                 | 继承 DSH   |
| Provider | deepseek / openai / anthropic / glm / local   | 从 DSH 读取 |
| Model ID | 模型名                                           | 从 DSH 读取 |
| Endpoint | API 端点（手动指定时显示）                               | 从 DSH 读取 |
| API Key  | 密钥（走 SecretStorage）                           | 从 DSH 读取 |
| 能力覆盖     | tool calling / JSON mode / streaming / vision | 自动侦测     |
| 上下文长度    | max context                                   | 自动侦测     |
| 最大输出     | max output                                    | 自动侦测     |
| 策略覆盖     | 自动 / 强制强 / 强制弱                                | 自动       |
| 重新侦测     | 按钮                                            | —        |

#### B. 仿真后端

| 项            | 说明                             | 默认     |
| ------------ | ------------------------------ | ------ |
| 默认后端         | Icarus / Verilator / QuestaSim | Icarus |
| Icarus 路径    | `iverilog` 可执行文件目录             | 自动查找   |
| Verilator 路径 | `verilator` 可执行文件目录            | 自动查找   |
| QuestaSim 路径 | `qrun` / `vsim` 目录             | 空      |
| 最大仿真周期       | `run N` 上限                     | 10000  |
| 进程超时         | Node 层超时（秒）                    | 60     |
| 临时目录         | 每次仿真隔离                         | 系统临时目录 |
| 并发数          | 同时仿真数                          | 1      |

#### C. 增强模块

| 项                 | 说明            | 默认             |
| ----------------- | ------------- | -------------- |
| SpecLens          | 开 / 关         | 关              |
| SpecLens 模型       | 继承 DSH / 指定   | 继承 DSH         |
| SpecLens Provider | 仅当指定时显示       | 空              |
| SpecLens Endpoint | 仅当指定时显示       | 空              |
| SpecLens Model ID | 仅当指定时显示       | 空              |
| SpecLens 参数       | N / Q / P / M | 5 / 3 / 10 / 2 |
| Token Stats       | 开 / 关         | 关              |
| 其他增强              | 后续扩展          | —              |

#### D. 框图与显示

| 项         | 说明               | 默认    |
| --------- | ---------------- | ----- |
| 跟随模式高亮    | 所有匹配实例 / 精确到实例化处 | 所有匹配  |
| 全览模式初始    | 只显示顶层 / 自动展开到当前  | 只显示顶层 |
| 节点上限      | 超过后提示折叠          | 400   |
| 时钟域着色     | 开 / 关            | 开     |
| 时钟树       | 开 / 关            | 开     |
| 复位树       | 开 / 关            | 开     |
| 数据流       | 开 / 关            | 关     |
| 连线样式      | 曲线 / 直线          | 曲线    |
| 主题        | 跟随 DSH / 亮 / 暗   | 跟随    |
| 动画        | 开 / 关            | 开     |
| 自动滚动到当前模块 | 开 / 关            | 开     |

#### E. 进度与工期

| 项       | 说明                 | 默认     |
| ------- | ------------------ | ------ |
| 里程碑     | 编码完成 / 仿真通过 / 时序收敛 | 全选     |
| 风险缓冲    | 百分比                | 25%    |
| 排除周末    | 开 / 关              | 开      |
| 节假日     | 日期列表               | 空      |
| 速率基准    | LLM 估算 / 手动        | LLM 估算 |
| 手动速率    | 模块/天（手动时显示）        | 空      |
| 每日任务清单  | 开 / 关              | 开      |
| 清单展示形式  | 列表 / 甘特图           | 列表     |
| 进度统计粒度  | 模块定义 / 实例数         | 模块定义   |
| 显示实例数参考 | 开 / 关              | 开      |

#### F. 吐槽专区

| 项       | 说明                 | 默认  |
| ------- | ------------------ | --- |
| 频率      | 分钟                 | 45  |
| 人格预设    | 贱贱的 / 温和 / 毒舌 / 极简 | 贱贱的 |
| 自定义人格   | 文本（可覆盖预设）          | 空   |
| 里程碑触发   | 开 / 关              | 开   |
| 进展触发    | 开 / 关              | 开   |
| 落后触发    | 开 / 关              | 开   |
| 持久化历史   | 开 / 关              | 开   |
| 历史保留条数  | 数值                 | 100 |
| 跨用户互动   | 开 / 关（多用户后）        | 关   |
| 颜文字密度   | 低 / 中 / 高          | 中   |
| ASCII 画 | 开 / 关              | 开   |

#### G. 路径与缓存

| 项      | 说明                          | 默认                  |
| ------ | --------------------------- | ------------------- |
| 项目根目录  | RTL 工程根                     | 当前 workspace        |
| 缓存目录   | LLM 结果缓存                    | `.rtlcockpit/cache` |
| 仿真临时目录 | 隔离每次仿真                      | 系统临时目录              |
| 模块索引   | 全量 / 增量                     | 增量                  |
| 索引刷新间隔 | 秒                           | 30                  |
| 日志级别   | error / warn / info / debug | info                |
| 导出配置   | 按钮                          | —                   |
| 导入配置   | 按钮                          | —                   |

### 5.4 配置持久化

- **按 workspace** 保存到 `.rtlcockpit/config.json`。
- **全局默认**保存到 DSH 配置目录。
- **敏感信息**（API key）走 DSH SecretStorage，不落盘明文。
- **配置变更后热生效**，不需要重启 DSH。
- **配置版本号**：`config.json` 带 `version` 字段，升级时自动迁移。

```json
{
  "version": "1.2.0",
  "model": {
    "source": "inherit",
    "strategyOverride": "auto"
  },
  "sim": {
    "defaultBackend": "icarus",
    "maxSimCycles": 10000,
    "processTimeout": 60
  },
  "enhancements": {
    "speclens": { "enabled": false },
    "tokenStats": { "enabled": false }
  },
  "diagram": {
    "followHighlight": "all-instances",
    "overviewInitial": "top-only",
    "nodeLimit": 400,
    "clockDomainColor": true,
    "clockTree": true,
    "resetTree": true,
    "dataFlow": false
  },
  "schedule": {
    "milestones": ["coding", "sim", "timing"],
    "riskBuffer": 0.25,
    "excludeWeekends": true,
    "holidays": [],
    "rateSource": "llm"
  },
  "commentary": {
    "frequency": 45,
    "persona": "cheeky",
    "milestoneTrigger": true,
    "progressTrigger": true,
    "persistHistory": true,
    "historyLimit": 100
  },
  "paths": {
    "projectRoot": ".",
    "cacheDir": ".rtlcockpit/cache",
    "indexMode": "incremental"
  }
}
```

### 5.5 配置页技术形态

- 用 DSH Client 插件的 React 页面实现。
- 左侧分类导航，右侧表单，底部“保存 / 重置 / 恢复默认”。
- 每个配置项带 tooltip 说明。
- 修改后即时校验（如路径是否存在、端口是否合法）。
- 提供“导出 / 导入配置”按钮，方便团队共享。
- 配置页支持搜索，输入关键字定位配置项。
- 配置页支持“跳转到相关文档”。

---

## 六、与增强模块开关的关系

配置页里的“增强模块”分组，和状态栏的指示灯是**同一份状态**：

- 指示灯点击 → 改配置 → 配置页同步。
- 配置页改 → 指示灯同步。
- 两边都以插件返回的 `active` 为准。
- 状态按 workspace 持久化。

状态栏：

```text
┌─────────────────────────────────────┐
│  🟢 RTLCockpit   ⚫ SpecLens   ⚙️   │
│  已开启          已关闭             │
└─────────────────────────────────────┘
```

点击 SpecLens 灯 → 切换 `enhancements.speclens.enabled`。
点击齿轮 ⚙️ → 打开配置页。

---

## 七、模型侦测与策略的完整流程

```text
DSH 启动
  ↓
RTLCockpit 插件加载
  ↓
读取 DSH 当前模型元数据
  ↓
├─ 有元数据 → 构建 ModelProfile（source: runtime）
├─ 无元数据 → 前缀匹配 → 构建 ModelProfile（source: prefix）
├─ 前缀失败 → 能力探测 → 构建 ModelProfile（source: probe）
└─ 探测失败 → 保守默认（source: unknown）
  ↓
检查配置页 override
  ↓
├─ 有 override → 合并
└─ 无 override → 用侦测结果
  ↓
selectStrategy(profile, override)
  ↓
策略注入到各模块：
  ├─ 框图生成
  ├─ SpecLens Agent
  ├─ 吐槽生成
  ├─ 进度估算
  └─ 上下文管理
  ↓
状态栏显示模型名 + 强弱 + 策略
```

---

## 八、验收标准

### 8.1 模型侦测

- RTLCockpit 启动时能读到 DSH 当前模型，状态栏显示模型名和强弱判断。
- DSH 无元数据时，前缀匹配和探测能正常工作。
- 侦测结果缓存到 `.rtlcockpit/cache/model-profile.json`。
- 用户可在配置页手动覆盖模型能力和策略。

### 8.2 策略自适应

- 强模型走 tool calling + JSON mode，弱模型自动降级到 `llm_json` + 重试。
- 弱模型的框图生成走 structured-json 模式。
- 弱模型的吐槽走模板 + 槽位填充。
- 弱模型的上下文自动分块。
- 策略切换不需要重启。

### 8.3 配置页

- 状态栏齿轮按钮能打开配置页。
- 配置页包含 A–G 七类，左侧导航，右侧表单。
- 配置按 workspace 保存，热生效，敏感信息不落盘。
- 配置支持导出 / 导入。
- 配置页支持搜索。
- 配置版本号支持迁移。

### 8.4 增强模块开关

- 增强模块开关在状态栏和配置页双向同步。
- 关闭 SpecLens 时，调用 `speclens_run` 返回提示，不执行仿真、不调 LLM。
- 开启后，Stage I → II → III 正常跑通。
- Token Stats 可独立开关，不影响 SpecLens。

---

## 九、风险与注意事项

| 风险             | 影响      | 缓解                   |
| -------------- | ------- | -------------------- |
| DSH 不暴露模型元数据   | 侦测失败    | 前缀匹配 + 能力探测 + 手动覆盖   |
| 能力探测消耗 token   | 首次启动慢   | 只探测一次，结果缓存           |
| 弱模型策略降级过度      | 功能受限    | 允许用户强制覆盖策略           |
| 配置页与状态栏状态不一致   | 用户困惑    | 以插件返回的 `active` 为准   |
| 配置热生效触发重载      | 短暂卡顿    | 防抖 + 增量应用            |
| Override 配置丢失  | 用户重新配置  | 按 workspace 持久化 + 导出 |
| DSH 开发者预览破坏性变更 | 配置格式不兼容 | 配置带版本号 + 迁移逻辑        |

---

## 十、下一步

1. 把本增补稿并入《RTLCockpit 设计指导文档》，版本标为 **v1.2**。
2. 先实现模型侦测 + 策略选择器，在状态栏显示结果。
3. 再实现 `llm_json` 辅助函数，覆盖弱模型路径。
4. 实现配置页骨架（七类分组 + 持久化 + 热生效）。
5. 把增强模块开关接入配置页，和状态栏双向同步。
6. 用强模型和弱模型各跑一遍冒烟测试，验证策略自适应。

---

**文档状态：v1.2 增补稿定稿。**
**核心变化：模型统一继承 DSH + 能力侦测 + 策略自适应；配置统一入口 + 七类分组 + 热生效。**
**下一版预留：v1.3 可加入多用户协作、跨用户吐槽互动、云端同步配置。**
