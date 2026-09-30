# RTLCockpit P1 设计稿 v1：进程内模型调用与 `rtl` profile 退役

> 日期：2026-09-30 ｜ 状态：**方案 A 已批准并开始实施** ——
> **P1a-1 已完成**（能力探测 + 插件 `Config` + 请求构造/replayState 往返/协议帧的纯逻辑与断言）；
> **P1a-2 已完成**（`/vibe/chat/stream` NDJSON 流式端点 + 进程内 `ctx.llm` 调用 + 前端消费 +
> 真实 `usage` 落库 + 取消替代硬超时；dev 形态同协议）；
> **P1a-3 已完成**（上下文预算：`cursor` 默认档 + `maxContextTokens` 阶梯裁剪 + 截断可见；
> 纯前端 + 纯 core，**不依赖宿主重载**）；
> **P1a-4 / P1b / P1c 未实施**。
>
> **⚠ 2026-09-30 补记（DSH 升级导致的失效与修复，详见 `regression/测试记录.md` 第 11 条）**：
> 环境已升级到 **DSH 0.2.0-rc.2**。本次会话发现并修掉 4 个缺陷，其中 2 个直接落在本设计稿范围内：
> 1. **P1a-1 引入的 `Config` 写法在 0.2.0 下让插件彻底失效。** 本稿 §5.5.1 当初按
>    `references/host-plugin.md` 的示例写成 `export const Config = { type:'object', properties:{…} }`
>    （JSON Schema 字面量），但 0.2.0 的 cordis 激活时执行 `Config['~standard'].validate(config)`
>    → `TypeError: Cannot read properties of undefined (reading 'validate')` → `fiberPhase=failed`
>    → **两条前缀路由一个都没注册**（线上 `/rtlcockpit/` 404、API 401，页面上却只表现为"离线演示"）。
>    **修正：`Config` 必须是原生 Schemastery**（`import z from '@deepseek-ai/schemastery'; z.object({…})`）。
>    §5.5.1 的示例已按此改写；新增 **RT-M11 + P0-8 离线契约检查**（打开产物、真调 `apply()`）锁住它。
> 2. **`/vibe/chat/stream` 从未被宿主分派**（前端有回落，所以 404 被长期掩盖）。路由清单已抽到
>    `src/core/pluginRoutes.ts`，用 **RT-M12** 逐条断言"声明即分派"。
> 3. 另两处（插件 API 面绕过 0.2.0 的浏览器认证 → 新增 `Config.requireBrowserAuth` +
>    `connection.requestRejection()` 围栏；宿主端 `fs/file` 未挡绝对路径 → 红线 8 补齐）见第 11 条。
 4. §5.5 的**分层修正已落地**：宿主 `Config` 只保留部署策略，已**移除** `includeFileMode`/`maxContextTokens`
    （归浏览器 `CockpitConfig.vibeChat`），避免"两处都能配同一个开关"。
 5. **P1a-2 此前从未被真机验证过** —— 端点因路由漏接一直是 404，前端又有回落，所以"完成"是假的。
    重启后真机实测接连抓到 3 个缺陷（全部已修，见下 §5.2 与 §5.8）：
    `INVALID_PREPARED_CALL`（stream 选项没继承 `prepared.config`）、
    **消息形状错误**（`content` 必须是 `ContentBlock[]`；assistant 必须带 `id`+`source`）、
    以及 `req.on('close')` 导致"每一轮都在模型调用前被取消"。
    **现状（2026-09-30 实测，:3099 隔离实例）**：`RT-M13` **15 通过 / 0 失败 / 1 跳过** ——
    真实回答 + 真实 `usage`（`inputTokens=64, outputTokens=107, totalTokens=171`）+
    `replayState` 回传 + 中途取消生效 + **首字节 824ms**（对比 spawn 时代的 3–4s 进程冷启动）。
    `cacheReadTokens=0`（该 provider 本轮未报前缀缓存命中）→ 命中率曲线待后续观察。
 6. **§5.6 的缓存命中率公式是错的**：设计稿写 `cacheReadTokens / inputTokens`，但 DSH 的
    `TokenUsage` 明确是 **DISJOINT** 计数（`inputTokens` 只是"未命中"部分，
    billed input = input + cacheRead + cacheWrite）。按原公式会算出 >100%（例：未命中 10 + 命中 1000
    → "命中率 10000%"）。已改为 `cacheRead / (input + cacheRead + cacheWrite)`，并加断言。
>
> 上游：`RTLCockpit_doc/RTLCockpit 开发交接与架构说明 v1.md`（红线与已知坑）、
> `regression/回归清单.md`（门禁项）、`regression/测试记录.md` 第 6/9/10/11 条。
> 本稿回答：**怎么把 Vibe Coding 从"每轮 spawn `dsh --profile rtl`"换成 DSH 进程内调用，
> 并退役 `rtl` profile**，以及评审 4.2/4.3 剩下的部分（工具暴露、上下文预算、进度流）。

---

## 0. 一句话结论

**推荐走「进程内 `ctx.llm.stream()` 旁路调用」路线（方案 A），不把 Vibe Chat 变成真正的 DSH agent 会话（方案 B）。**
理由不只是"轻"：方案 A 能让模型**零工具面**（不传 `tools`），而现状每轮 spawn 出来的
`dsh --profile rtl <task>` 是一个**完整 agent**，工具面与权限都不受插件约束 ——
这正是评审 4.2 担心的安全问题，方案 A 顺手解决。

代价必须写清楚：**旁路调用不进会话日志**，因此 Vibe Chat 的对话是"插件自有数据"，
不参与 DSH 的 fork/resume/replay，也不进 Harness 的成本归集。见 §3、§4。

---

## 1. 目标与非目标

### 目标（P1 范围）

| # | 目标 | 对应评审 |
| - | ---- | -------- |
| G1 | Vibe Chat 走进程内 `ctx.llm.stream()`，保留流式输出 | 4.2 |
| G2 | 取消 180s 硬超时 + SIGKILL：改为**可取消**（客户端 abort → 服务端 abort 模型调用） | 4.2/4.3 |
| G3 | 拿到**真实用量**（`usage` 分片，含 `cacheReadTokens`），替换 P0-2 的本地预估 | 4.3 |
| G4 | 退役 `rtl` profile（消除"两个 profile 手工同步"这一漂移根源） | 4.1 |
| G5 | 上下文按需注入（光标附近）+ token 预算上限 + 截断提示 | 4.3 |
| G6 | 把 core 的解析/信号链/时钟域注册成 DSH 可调用**只读**工具（默认关闭） | 4.2 |
| G7 | 新增宿主可调参数进插件 `Config`（用户 patch 层可覆盖、跨升级保留） | practices |
| G8 | **性能与成本可度量且不劣化**：消除每轮进程冷启动；保持请求前缀稳定以复用 provider 前缀缓存；用 `usage.cacheReadTokens` 量化命中率 | 4.3 |

### 非目标（明确不做，避免范围蔓延）

- **不改 UI 渲染面**：不把 RTLCockpit 改写为 Harness 内的 slot 页面。它是独立驾驶舱页面
  （`/rtlcockpit/`），这是产品定位。**代价**：拿不到宿主主题 token / 明暗切换 / `ctx.locale`，
  与 `practices.md` §UI 的建议**有意偏离**，记入设计决定 D4。
- 不动**写回安全模型**（红线 7：定位不到就跳过）——P1 不改这条。
- 不做会话压缩（compaction）、不做多轮工具循环（agent loop）——那是方案 B 的范畴。
- 不引入任何自建模型端点/Key（红线 4 不变）。

---

## 2. 已核实的事实（写码前不必再猜）

来源：`cordis_inspect_query`（Host `Service`）——**以本机安装的 Harness 为准**。

### 2.1 `ctx.llm`（`inject: ['llm']`；可选访问 `ctx.get("llm")`）

```
stream(options: GenerateOptions): AsyncIterable<StreamChunk>
prepareCall(config: LlmCallConfig, signal?): Promise<PreparedLlmCall>
resolveCallConfig(config: LlmCallConfig, signal?): Promise<LlmCallConfig>
listProviders(): LlmProviderInfo[]        // @Remote
listModels(provider): Promise<LlmModelInfo[]>
resolveModelInfo(provider, model, signal?): Promise<LlmResolvedModelInfo>
```

```
GenerateOptions = {
  provider: string; model: string
  reasoningEffort?: ReasoningEffortId
  messages: RequestMessage[]; system?: string
  tools?: ToolSchema[]; toolHistory?: ToolHistory
  temperature?: number; maxTokens?: number; stop?: string[]
  signal?: AbortSignal
  sessionId?: Branded<'SessionId'>          // 归属用；见 §3 的取舍
  purpose?: 'compaction' | 'session-title'  // 只有这两个取值 → 旁路调用**不传**
}
PreparedLlmCall = { config; retryPolicy; context?; inputModalities?;
                    systemPromptUpdate?; toolUpdate?; adapterDefaults;
                    stream(options): AsyncIterable<StreamChunk> }
StreamChunk = block-start | text-delta | reasoning-delta | tool-call-delta
            | block-end | usage | finish(reason, replayState?)
TokenUsage  = { inputTokens; outputTokens; totalTokens?;
                cacheReadTokens?; cacheWriteTokens?; reasoningTokens? }
FinishReason = stop | tool-calls | max-tokens | error(failure) | aborted(failure)
```

**两个直接可用的收益**：
1. `usage` 分片 → G3 的真实用量与**缓存命中**（`cacheReadTokens`），正好是评审 4.3 缺的东西。
2. `signal` → G2 的可取消，替代 180s 硬超时。

**一个必须记住的限制**：`purpose` 只有 `'compaction' | 'session-title'`，旁路对话**不传**。
`sessionId` 传不传见 §4 的决策 D1。

### 2.2 `ctx.agentDefaultModel`（P0-1 已在用）

```
currentSelection(): ModelSelection      // 当前默认 provider/model(/reasoningEffort)
saveSelection(next): Promise<void>
```

### 2.3 `ctx.tools`（G6）

```
register(definition: ToolDefinition): () => void   // 返回精确 disposer；重复名与保留名 run_code 会失败
restrict({allow?, deny?}): () => void              // 只能"移除"
guard((exec) => string | undefined): () => void    // 只能"拒绝"（同步）
schemas(scope?): ToolSchema[]
```

```
ToolDefinition extends ToolSchema {
  output: { schema: JsonSchemaNode; render(args, value): ContentBlock[]; presentationMeta? }
  execute(args: unknown, exec: ToolRunContext): Promise<unknown>
  projectContent? / finalizeContent? / presentCall? / presentResult?
  timeoutMs?: number; isConcurrencySafe?(args): boolean
}
ToolRunContext extends ToolExecution {
  deferContext(context: UserMessage): void    // 把结果以外的上下文带回 agent
  concludeTurn(): void
}
ToolCallKind = 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'fetch' | 'other'
```

### 2.4 其它相关服务

| 服务 | 用途 | 关键签名 |
| ---- | ---- | -------- |
| `ctx.tokenMeter` | 宿主侧令牌估算（与本地粗估交叉验证） | `measure(session, header?)`, `estimateMessage(message)` |
| `ctx.toolResultPruner` | 工具结果裁剪（上下文预算） | `pruneContent(blocks)`, `measureContent(blocks)` |
| `ctx.webServer` | 已有：`register({kind:'prefix', path, handler})` | 现用 |
| `ctx.configEditor` | 程序化配置写入（4.1 的"由程序写入 profile"） | `entries()`, `configuration()`, `edit(entry, change)` |

### 2.5 插件导出形态（来自 `references/host-plugin.md`）

```js
export function apply(ctx, config) {}      // 二选一，不要混用
export const inject = ['webServer']        // 可选服务写这里或 ctx.inject([...], ...)
export const Config = { ... }              // 声明后行内 config 在激活时校验
```
> `Config` 声明后，用户可在 `cordis.patch.yml` 覆盖且**跨升级保留** —— G7 就落在这里。

---

## 3. 三条来自 `practices.md` 的硬约束（它们改变了设计）

### C1. 会话日志是唯一真相源

> "Anything the model sees must be reconstructable from committed session events. Plugin memory is a derived cache."

**对设计的影响（本稿最重要的一条）**：旁路 `ctx.llm.stream()` 的 messages **不进会话日志**，
所以 Vibe Chat 的对话**不可重放、不参与 fork/resume**。

处理方式（**如实声明，不含糊**）：
- RTLCockpit 的 Vibe Chat 定义为**插件自有数据**，不是 DSH 会话的一部分；
- 它**绝不**把结果写进任何 DSH 会话（不 append 事件、不冒充会话内容）；
- 持久化不用 localStorage 长期承载，改用 inspection 找到的 storage 服务（实施时确认具体服务名），
  并标注 `stateVersion` 以便升级；
- UI 上**明确**它不是 Harness 会话（文案：`本期对话保存在 RTLCockpit 内，不进入 DSH 会话历史`）。

> 为什么这不算违反 C1：C1 约束的是"某个会话里模型看到的内容"。旁路调用**没有会话**，
> 我们不去伪造一个。真正要避免的是"看起来像会话、实际不可重建"——所以要把边界写在界面上。

### C2. 可选服务必须可选

> "Put optional services in `inject` or `ctx.inject([...], ...)` so the plugin stays inactive in profiles without them instead of throwing."

**影响**：`llm` / `tools` 一律走**可选**注入（`ctx.get(...)` + undefined 检查），
因为：`rtl` 等 profile 可能没有 llm 适配器、裸 profile 也没有。
**插件在任何 profile 都必须能加载**，只是能力降级。P0-1 的 `ctx.get('agentDefaultModel')` 已经是这个写法。

### C3. 可调参数进插件 `Config`

> "Put tunable values in the plugin's `Config` so users change them in `cordis.patch.yml`; the user's patch layer survives upgrades."

**影响**：新增的**宿主策略**旋钮（是否走进程内、超时、上下文预算、RTL 工具开关）放 `Config`；
浏览器 localStorage 里的 `CockpitConfig` 只保留**用户界面偏好**（弹幕行数、分隔比例等）。
两者边界要在产品手册里写清，避免"配了没生效"。

### C4（附带）. UI 渲染面偏离

> "Do not serve an HTML page from the Host and embed it in an iframe… Render plugin pages as React components in a slot."

RTLCockpit 目前是宿主提供的独立页面。**记为有意偏离（D4）**：产品要的是整屏驾驶舱，
而 slot 页面拿不到这种布局自由度。代价：主题 token / 明暗 / locale 不共享。
**P1 不改这一点**，但要在手册里写明"RTLCockpit 页面的配色不随 DSH 明暗主题变化"。

---

## 4. 关键决策（需要评审拍板）

### D1. 旁路调用要不要传 `sessionId`？

| 选项 | 好处 | 代价 |
| ---- | ---- | ---- |
| **不传**（推荐） | 语义干净：这是插件自己的调用，不冒充会话；不会在某个会话里留下"看不见的消息" | 不进会话成本归集；`tokenMeter.measure(session)` 用不上（改用 `estimateMessage` 做本地估算） |
| 传固定 sessionId | 用量可归集到指定会话 | 该会话的日志里会出现**没有对应消息**的用量，破坏"日志可重建"；fork/resume 语义变脏 |

**推荐不传**，并把用量记在 RTLCockpit 自己的对话记录里（UI 展示 + 本地统计）。

### D2. `rtl` profile 退役节奏

分三阶段，每阶段可独立交付、可回滚（见 §7）。

### D3. RTL 工具默认开关

**默认关闭**（`rtlTools.enabled: false`）。理由：注册工具会改变**所有** agent 看到的工具面
（`tools.register` 是全局或调用作用域），属于"扩展点被别人共享"的情形。
默认关闭 = 不改变现有用户的 agent 行为；要用的用户在 patch 里显式打开。

### D4. 接受 UI 渲染面偏离（见 C4）

### D5. 上下文注入默认档位

`includeFileMode` 默认从 `full` 改为 **`cursor`**（光标附近 ±80 行）。
理由：评审 4.3 指出"整文件默认全带"导致成本线性上涨；而 Vibe Coding 的绝大多数提问
只关心光标附近。**破坏性**：习惯"整文件上下文"的用户会觉得回答变差 → 保留 `full` 选项，
并在气泡上显示"已附带 N 行 / 已截断"。

---

## 5. 接口设计

### 5.1 新增流式端点（保留旧端点）

```
POST /api/rtlcockpit/vibe/chat/stream      （插件形态）
POST /api/vibe/chat/stream                 （dev 形态，红线 6：两形态必须等价）
Content-Type: application/x-ndjson         （每行一个 JSON 帧；SSE 亦可，选 NDJSON 因实现更简单）
```

请求体：`{ task: string, system?: string, history?: {role,content}[], fileContext?: {...} }`
→ 复用现有 `buildWireMessages()` 的产物，但把 system 拆到 `GenerateOptions.system`（见 5.3）。

响应帧（映射到现有 `ChatStreamChunk`，前端 `chatProvider` 无需大改）：

| 帧 | 含义 |
| -- | ---- |
| `{"type":"delta","text":"…"}` | 文本增量 |
| `{"type":"usage","usage":{inputTokens,outputTokens,cacheReadTokens,…}}` | 真实用量（P0-2 的预估在此被替换） |
| `{"type":"error","message":"…","code":"NO_ADAPTER"}` | 失败（分类见 5.4） |
| `{"type":"done","finishReason":"stop"}` | 结束 |

**兼容**：旧 `POST /vibe/chat` 保留（返回整段 JSON），供旧前端/脚本使用；两形态都实现。

### 5.2 宿主实现骨架（伪码，落到 `plugin-host/entry.ts`）

```ts
// 可选服务，绝不硬依赖
const llm = ctx.get('llm')
const sel = ctx.get('agentDefaultModel')?.currentSelection?.()

// ⚠ request controls（reasoningEffort 等）要在 prepareCall 阶段给：它会补齐默认值并校验档位能力
const prepared = await llm.prepareCall(
  { provider: sel.provider, model: sel.model, ...(sel.reasoningEffort ? { reasoningEffort: sel.reasoningEffort } : {}) },
  ac.signal,
)
const ac = new AbortController()
// ⚠ **不要用 req.on('close')**：实测它在"请求体读完"时就触发（+19ms），
//   模型调用还没开始就被 cancel 掉。正确判据是 res 的 close 且 !res.writableEnded。
res.on('close', () => { if (!res.writableEnded) ac.abort() })

for await (const chunk of prepared.stream({
  ...prepared.config,                       // ⚠ 必须继承已解析配置，否则 callConfigEquals 拒绝派发
  system: VIBE_SYSTEM_PROMPT,               // ← 走 system 字段，不再塞进 messages
  messages: toRequestMessages(history, userText),
  signal: ac.signal,
  // 注意：不传 tools ⇒ 模型零工具面（方案 A 的安全优势）
  // 注意：不传 purpose（只有 compaction/session-title 两个合法值）
})) {
  if (chunk.type === 'text-delta') write({ type: 'delta', text: chunk.text })
  else if (chunk.type === 'usage') write({ type: 'usage', usage: chunk.usage })
  else if (chunk.type === 'finish') write({ type: 'done', finishReason: chunk.reason.kind })
}
```

> **`toRequestMessages` 的具体消息形状（风险 R2）已于 2026-09-30 从实际类型契约确认并落地**
> （`@deepseek-ai/dsh-llm` 的 `message.d.ts` / `types.d.ts`）：
> - `content` 必须是 **`readonly ContentBlock[]`**，文本块 = `{ type:'text'; text:string }`；
>   之前按 `{role, content:'字符串'}` 发送，provider 侧直接失败
>   （`DeepSeek Messages transport failed` / `TRANSPORT`，**11ms 本地即失败**）。
> - `RequestUserInput`（一次性 user 输入）**不得带 `id` / `source`**（契约里是显式 `never`）。
> - assistant 消息**必须带 `id: MessageId` 与 `source: { kind:'model', provider, model, replayState? }`**
>   —— `source` 就是 `replayState` 往返的载体；`id` 必须**跨轮逐字一致**（用内容+续跑状态派生确定性
>   id，否则每轮换 id 会打掉前缀缓存）。
> core 仍不 import 宿主类型（红线 3）：本地定义结构等价的 `DshRequestMessage`，结构相同即可直接用。

### 5.3 与现有 `core/chat.ts` 的关系

- `buildWireMessages()` **保留**（dev 兜底路径与离线演示仍在用），但进程内路径改为
  把系统提示词交给 `GenerateOptions.system`，`messages` 只放历史 + 本轮用户文本。
- 新增 `core/chat.ts: toRequestMessages()`（纯函数、可测）：把 `ChatMessage[]` 转成 DSH 请求消息数组。
  **不为 DSH 类型建依赖**（core 不得依赖宿主，红线 3）→ 用结构等价的本地类型 + 适配函数。

### 5.4 降级链（三级，前端可观测）

```
① in-process   ctx.get('llm') 有 + agentDefaultModel 有 provider/model
② headless     现状：spawn dsh --profile rtl（P1 保留为兜底，P1c 后移除）
③ offline      离线演示（不变）
```

`ChatProvider` 增加 `mode: 'in-process' | 'headless' | 'offline'`，UI 灯色/文案：
`🟢 DSH 进程内 · provider/model`、`🟡 headless 兜底（rtl profile）`、`⚪ 离线演示`。
错误分类文案：`NO_ADAPTER` → "当前 profile 未安装该 provider 适配器"（替代手册 FAQ Q4 的旧解释）。

### 5.5 配置分层（G7）—— **2026-09-30 修正**

> **修正原因（P1a-2 复盘发现）**：初稿把 `includeFileMode`/`maxContextTokens` 也放进了插件 `Config`，
> 但**裁剪发生在客户端**（`chatProvider.buildStreamBody()` 组请求时，文件内容来自浏览器里的
> `fileContent`）。宿主配置要经 `health.config` 绕一圈才能到前端，且会形成"两处都能配同一个开关"的
> 双源问题。故按"**用户偏好 vs 部署策略**"重新分层：

| 旋钮 | 归属 | 理由 |
| ---- | ---- | ---- |
| `includeFileMode`、`maxContextTokens`、`historyKeepRounds` | **浏览器 `CockpitConfig.vibeChat`**（走 `CONFIG_VERSION` 迁移，红线 9） | 裁剪在客户端做；与既有 `autoIncludeFile` 同类，属用户即时偏好 |
| `useInProcessLlm`、`chatTimeoutMs`、`rtlTools.enabled` | **插件 `Config`**（`cordis.patch.yml` 可覆盖、跨升级保留） | 影响宿主行为与全局 agent 工具面，属部署方策略 |

`health.config` 只回传**部署策略**（供 UI 展示"当前链路为何是这样"），不再承载用户偏好。

### 5.5.1 插件 `Config`（部署策略）—— **2026-09-30 按 0.2.0 修正**

> ⚠ **初稿这里是错的，代价是一次线上失效（见文末补记与 `测试记录.md` 第 11 条）。**
> 原稿写成 JSON Schema 字面量（`{ type:'object', properties:{…} }`），0.1.x 容忍，
> **0.2.0 不容忍**：cordis 激活时执行 `runtime.Config['~standard'].validate(config)`，
> 普通对象没有 `~standard` → `TypeError: Cannot read properties of undefined (reading 'validate')`
> → `fiberPhase=failed` → **插件两条前缀路由一个都不注册**（线上 `/rtlcockpit/` 404、API 401）。
> **必须是原生 Schemastery schema。** 落地形态：

```ts
import z from '@deepseek-ai/schemastery'   // DSH 自带的 schema 库（插件里被打包内联）

export const Config = z.object({
  useInProcessLlm: z.boolean().default(true)
    .description('优先用宿主进程内 ctx.llm；关闭则回落到 spawn dsh --profile rtl'),
  chatTimeoutMs: z.natural().default(0)
    .description('0 = 不设硬超时（改用客户端取消）；>0 = 兜底超时毫秒'),
  // 0.2.0 新增：DSH 给 /api 加了浏览器认证，而插件用 webServer 自挂 /api/rtlcockpit
  // 会按最长前缀盖过它 —— 必须自己调 connection.requestRejection() 补围栏。
  requireBrowserAuth: z.boolean().default(true)
    .description('要求 /api/rtlcockpit/* 通过 DSH 浏览器会话认证（Host/Origin 围栏 + 签名 Cookie）'),
  rtlTools: z.object({
    enabled: z.boolean().default(false)
      .description('是否把 RTL 只读分析注册为 DSH 工具（默认关闭，会影响所有 agent 的工具面）'),
  }).default({ enabled: false }),
  // 注意：includeFileMode / maxContextTokens **不在这里** —— 它们是用户偏好，
  // 归浏览器 CockpitConfig.vibeChat（裁剪在客户端做，见 §5.5 修正说明）。
})
```

> 实施时用 `Config.listConfigs` 读回已安装插件的投影 schema 校验，再写 `cordis.patch.yml`。
> 另外：**回归里要有一道"打开产物、真调 `apply()`"的离线检查**（本工程是
> `regression/plugin-contract-check.mjs`，门禁 P0-8）—— 类型检查、构建、冒烟全绿也照样漏掉这类错误。

---

### 5.6 前缀稳定性与 `replayState` 往返（性能与成本的关键）

**先说结论：性能取决于"我们发出去的 token 序列"，不取决于"有没有会话日志"。**
会话日志是 DSH 的持久化记账（供 replay / fork / resume / compaction），它**不参与模型请求**；
每次推理只看到 `messages`。所以"不进日志"与"推理变慢"之间没有因果。

但有一件事必须我们自己做，否则**真会退化**：

```
StreamChunk.finish = { type:'finish'; reason; replayState?: ReplayEnvelope }
ReplayEnvelope     = { response: unknown; blocks?: readonly unknown[] }

AssistantMessage extends MessageBase { role:'assistant'; source: ModelMessageSource }
ModelMessageSource extends AssistantProviderMetadata { kind:'model' }
AssistantProviderMetadata = { provider: string; model: string; replayState?: unknown }

RequestUserInput = { role:'user'; content: …; id?: never; source?: never }
```

即：**provider 的续跑/缓存状态（`replayState`）是随 assistant 消息的 `source` 回传的**。
有会话日志时 DSH 替你存；旁路调用时**必须由插件把 `finish.replayState` 存进自己保存的
assistant 消息里**，下一轮原样发回。否则每轮都是"全新对话"，可能损失 provider 侧的
续跑优化与缓存复用 —— 这才是"不进日志"的真实代价，而且是**可修的**。

反向约束也要遵守：
- 我们构造的 **user 消息不得带 `source`**（`source?: never`）；
- 回传的 assistant 消息**必须带 `source`**（含 `provider`/`model`/`replayState`）。

**前缀稳定性策略**（决定了前缀缓存命中率）：

1. system 提示词固定不变（走 `GenerateOptions.system`，**不要**每轮拼接改动）；
2. 历史**只追加、绝不重写**（不要像现状那样把整段对话重新拼成一个字符串）；
3. 上下文裁剪只从**尾部/中段**裁，且裁剪要"成块"（按轮），避免每轮产生不同前缀；
4. 关注契约里的 `systemPromptUpdate: 'in-history'`、`toolUpdate: 'in-history' | 'addition-only'`
   —— 它们存在的目的就是提示"哪些变更会打断前缀"，我们自己组装请求时按同样原则办。

**可度量指标**（P1 的验收口）：每轮记录 `usage.inputTokens` / `cacheReadTokens` / `cacheWriteTokens`，
UI 显示 **`缓存命中率 = cacheReadTokens / (inputTokens + cacheReadTokens + cacheWriteTokens)`**。

> ⚠ **公式修正（2026-09-30）**：原稿写的是 `cacheReadTokens / inputTokens`，但 DSH 的 `TokenUsage`
> 明确写着 **"Counts are DISJOINT: inputTokens is uncached input only"**（billed input = 三者和）。
> 用 inputTokens 当分母会算出 >100% 的"命中率"（未命中 10 + 命中 1000 → 10000%），看起来像 bug。
> 已按上式修正并加断言（`cacheHitRate()`）。

改造前后对比这条曲线，就能用数据回答"到底快了还是慢了"，而不是靠感觉。**实测首字节 824ms**
（同机对比：spawn 路径固定要先付 3–4s 进程冷启动）。

### 5.7 性能对照：现状 vs P1（方案 A）

| 维度 | 现状（每轮 spawn `dsh --profile rtl`） | P1（进程内旁路调用） |
| ---- | -------------------------------------- | -------------------- |
| 每轮固定延迟 | **3–4s 进程冷启动**（实施计划 §10 实测）叠加在模型耗时上 | 无进程启动，只剩模型耗时 |
| 请求形态 | `buildTaskText()` 把 system/历史/文件拼成**一个字符串**，作为**一个 CLI 参数**传入（`spawn(bin,['--profile',rtl,task])`） | 结构化 `messages` + 独立 `system` |
| 角色语义 | 用 `[系统]/[助手]/[用户]` 中文标签"假装"角色 | 真实 role，模型侧语义正确 |
| 输出策略可定制性 | **基本没有着力点**（`temperature`/`maxTokens`/`stop`/`reasoningEffort` 都不可控） | 全在 `GenerateOptions` 里，可直接定制 |
| 用量/成本 | **完全不可测**（只拿得到 stdout 文本） | `usage` 含 input/output/**cacheRead**/cacheWrite/reasoning |
| 取消 | 180s 硬超时 + `SIGKILL` | `signal` 取消，客户端断开即中止 |
| 每轮 token 量 | 全量历史 + **整文件**默认带上 | 预算裁剪 + `cursor` 档（默认） |

**净结论：P1 是性能与成本的双向改善；"不进日志"带来的损失是可枚举、可自建的**：

| 失去什么 | 影响 | 自建替代 |
| -------- | ---- | -------- |
| 自动 compaction（窗口填满时压缩） | 长对话会撞上下文上限 | §6 的预算裁剪（按轮裁历史） |
| `replayState` 持久化 | 可能损失续跑/缓存复用 | §5.6：自己存回 assistant 的 `source` |
| `tokenMeter.measure(session)` 会话级计量 | 无会话就没有 fold | `estimateMessage` + 插件自己记账 |
| `systemPromptUpdate`/`toolUpdate` 等组装优化 | 需自己保证前缀稳定 | §5.6 的四条策略 |
| `toolResultPruner` | 仅在有工具时有意义 | 默认不注册工具（零工具面），不需要 |

> 反过来，方案 A 对**"后期定制输出策略"**更友好：`system`/`temperature`/`maxTokens`/`stop`/
> `reasoningEffort` 全由我们决定；方案 B（真 agent 会话）要通过 `systemPrompt.section()` 等
> 扩展点去"挤"提示词，还要与框架自己的工具协议共存，定制自由度反而更低。

## 6. 上下文预算（G5，评审 4.3）

**配置来源（§5.5 修正后）**：本节的旋钮都在**浏览器 `CockpitConfig.vibeChat`** 里，
属用户即时偏好；宿主 `Config` 只管部署策略。

**注入策略**（按 `includeFileMode`）：

| 档位 | 内容 | 默认 |
| ---- | ---- | ---- |
| `off` | 不带文件 | |
| `cursor` | 光标前后各 80 行 + 模块头（端口表） | ✅ |
| `full` | 整文件（现状） | |

**预算与裁剪顺序**（`maxContextTokens` 默认 12000，本地粗估口径）：

1. 先用 `estimateTokensOfAll()` 预算（本地，零成本）；
2. 超限 → 依次裁：**历史**（保最近 4 轮，其余丢弃并提示）→ **文件区间**（向光标收缩）→ **当前提问本身不裁**；
3. 每一层裁剪都在 UI 明示：`已截断：历史 -6 轮 / 文件 -240 行`；
4. 宿主侧用 `tokenMeter.estimateMessage` 交叉校验（仅当可用），偏差 >30% 时记 `console.warn`（用于后续修正本地系数）。

---

## 7. `rtl` profile 退役步骤（G4）

| 阶段 | 动作 | 观测/验收 | 回滚 |
| ---- | ---- | --------- | ---- |
| **P1a** | 实现进程内路径 + 保留 spawn 兜底；`useInProcessLlm` 默认 true；`health` 增加 `mode` | 门禁 P0-7 断言 health 返回 `mode: 'in-process'`；手工发一轮对话看到 `usage` | 改 patch `useInProcessLlm: false` |
| **P1b** | 文档标记：`DSH_VIBE_PROFILE` 为 legacy、手册 §3.2 的 `rtl` 创建步骤标"可跳过"；漂移提示保留（有 rtl 才判） | 手册/交接文档一致性（RT-P02） | 文档回退 |
| **P1c** | 删除 spawn 路径、`readPatchModel`/`readFallbackModel`、`rtl` 相关文档与 `drift` 判定；`health` 只报进程内 | 冒烟删除对应断言；手册 FAQ Q4 改写为 `NO_ADAPTER` 的进程内解释 | git 回退（**注意：本工程尚无 git**，见 §11 风险 R3） |

**每阶段的强制门禁**：`bash regression/run-all.sh` 全绿 + 新增对应回归项（§9）。
**P1a 完成后必须重启 `dsh web`** 才能验证（宿主端改动）。

---

## 8. RTL 能力注册为 DSH 工具（G6，评审 4.2 后半）

**默认关闭**（D3）。开启后注册 3 个**只读**工具，全部 `isConcurrencySafe: true`、
`timeoutMs: 20_000`，输入路径必须落在 workspace 内。

### 8.1 工具定义草案（遵循 `agent-experience`：参数规则放参数上、描述行为不描述实现）

| 工具名 | 作用 | 参数 |
| ------ | ---- | ---- |
| `rtl_module_summary` | 返回某模块的端口、子实例、复杂度与 generate 组数 | `path`（RTL 文件路径，相对 workspace）、`module`（可选，缺省=文件首个模块） |
| `rtl_signal_chain` | 返回某信号跨模块的全链路（来源/去向/途经实例） | `path`、`signal`、`depth`（默认 2，范围 1–4） |
| `rtl_clock_domains` | 返回工程的时钟/复位域清单及其实例数 | `scope`（可选，工程相对目录） |

- `description` 只写"做什么/返回什么"，不写"用了什么解析器"之类的实现细节；
- 输出体统一 **有界**：节点上限 200、线上限 300，超限显式标注 `truncated: true` 与总数；
- `execute()` 复用 `src/core`（`buildProject` / `traceSignalChain` / `computeDomains`）——
  **core 是纯 TS，可直接在宿主跑**（这也验证了红线 3 的价值）；
- 用 `deferContext()` 把"实际分析的文件与行范围"带回 agent（便于它接着读文件）；
- `presentCall`/`presentResult` 用 `kind: 'read'`，让 Harness UI 按"读文件"类卡片展示；
- **命名**：避开保留名 `run_code`；前缀 `rtl_` 降低与其它插件撞名概率。

### 8.2 安全边界（必须写进文档）

- 只读；不提供任何写/执行类工具；
- 路径校验：相对路径、无 `..`、解析后仍在 workspace 内（复用 `isSafeRelativePath`/`isInside`）；
- 结果有界 + 显式截断标记；
- 开启开关的后果要写清：**`tools.register` 会影响所有 agent 看到的工具面**，
  所以默认关闭、且建议用 `tools.restrict`/`guard` 配合限域（实施时确认作用域用法）。

---

## 9. 改动清单与回归项

### 9.1 需要改动的文件

| 文件 | 改动 | 风险 |
| ---- | ---- | ---- |
| `plugin-host/entry.ts` | `Config` 导出；`ctx.get('llm')`；`/vibe/chat/stream`；取消/超时；`health.mode`；P1c 删 spawn | **高**（宿主层，需重启） |
| `vite/vibe-api.ts` | 对齐 `chat/stream`（dev 只能用 spawn，标注 `mode:'headless'`） | 中 |
| `src/core/chat.ts` | `toRequestMessages()`、`ChatProvider.mode`、预算裁剪函数 | 中 |
| `src/core/tokens.ts` | 裁剪策略所需的区间估算辅助 | 低 |
| `src/core/rtlTools.ts`（新） | 3 个工具的定义与执行体（纯 TS，可测） | 中 |
| `src/ui/chatProvider.ts` | 流式帧解析、`usage` 落库、`mode` 文案 | 中 |
| `src/ui/components/VibeChat.tsx` | 真实用量显示、截断提示、`N 轮历史已截断` | 低 |
| `src/core/config.ts` | `vibeChat.includeFileMode` / `maxContextTokens` / `historyKeepRounds` 默认值 + **迁移**（红线 9） | 中 |
| `tsconfig.node.json` / 门禁 | 加入新文件；P1 新断言 | 低 |

### 9.2 新增回归项（进 `regression/回归清单.md`）

| 编号 | 项 | 方式 |
| ---- | -- | ---- |
| RT-K07 | `ctx.get('llm')` 缺失时插件仍能加载并降级（不抛） | 自动（冒烟：降级链选择逻辑）+ 人工 |
| RT-K08 | 流式帧解析：`delta`/`usage`/`error`/`done` 顺序与内容 | 自动（冒烟 `toRequestMessages` + 帧解析） |
| RT-K09 | 上下文预算：超限按序裁剪、当前提问不被裁、UI 有截断提示 | 自动（冒烟）+ 人工 |
| RT-K10 | 真实用量替换预估：收到 `usage` 后 UI 显示实测值 | 人工（需真模型） |
| RT-L07 | `rtlTools` 默认关闭；开启后 3 个工具 schema 合法、只读、路径越界被拒、结果有界 | 自动（冒烟 `rtlTools` 定义与越界用例） |
| RT-M07 | `health.mode` 正确反映 in-process / headless / offline | 自动（api-regression） |
| RT-M08 | 进程内调用**不传 tools**（零工具面）；不传 `purpose` | 自动（冒烟：构造请求的断言） |
| RT-O06 | `includeFileMode`/`maxContextTokens` 默认值迁移（只迁旧默认） | 自动（冒烟） |
| RT-K11 | **`replayState` 往返**：`finish.replayState` 存入 assistant 消息的 `source` 并在下一轮原样发回；user 消息不带 `source` | 自动（冒烟：消息构造/回传的纯函数）+ 人工（真实模型下对比两轮） |
| RT-K12 | **前缀稳定性**：system 固定、历史只追加不重写；`usage.cacheReadTokens/inputTokens` 可作为命中率指标上报 | 自动（冒烟：连续两轮请求的前缀一致性断言）+ 人工（看命中率曲线） |
| RT-P05 | 手册/交接文档中 `rtl` profile 相关章节与代码状态一致 | 人工（发版前） |

---

## 10. 实施顺序（每步独立可交付）

| 步骤 | 内容 | 交付判据 |
| ---- | ---- | -------- |
| **P1a-1** | ✅ **已实施 2026-09-30**：`Config` 导出 + `ctx.get('llm')` 探测 + `health.capabilities` | 门禁 7/7；冒烟 271→**297**；宿主包加载与 `apply(空 ctx)` 均不抛错；health 新字段待一次宿主重载确认 |
| **P1a-2** | ✅ **已实施 2026-09-30**：`/vibe/chat/stream`（NDJSON）+ 进程内 `ctx.llm` + 前端消费 + `usage`/`replayState` 落库 + `abort()` 取消；dev 形态同协议 | 门禁 7 项（含 1 项 SKIP=宿主待重载）；冒烟 300；宿主包可加载；**待重载后实测**：手工对话看到实测 `↑/↓` 与缓存命中率、能中途取消 |
| **P1a-3.5** | ✅ **已实施 2026-09-30**（DSH 升级引发的修复，非原计划）：`Config` 改原生 Schemastery（修激活失败）+ 移除 `includeFileMode`/`maxContextTokens`（落地 §5.5 分层修正）+ 新增 `requireBrowserAuth` 与 `connection.requestRejection()` 认证围栏 + 路由表抽 `core/pluginRoutes.ts`（修 `/vibe/chat/stream` 未分派）+ `health.mode` 反映实际链路 + 红线 8 补绝对路径守卫 | P0-8 离线契约 **23/23**；冒烟 **358**、红线 10/10、类型 0 错误；**待重启 `dsh web`** 补 P0-6/P0-7 与进程内链路实测 |
| **P1a-3** | ✅ **已实施 2026-09-30**：`src/core/contextBudget.ts`（文件窗口切片 + 预算阶梯裁剪 + 可读说明）、`vibeChat.includeFileMode/maxContextTokens/historyKeepRounds`（默认 `cursor`/12000/4）、配置页三项控件、对话区显示「上轮上下文」与裁剪说明 | 门禁 6 PASS + 1 SKIP（宿主待重载）；冒烟 **327**；RT-K09 自动覆盖（含模块头、阶梯收缩、提问不裁、边界） |
| **P1a-4** | `rtlTools`（默认关闭） | 冒烟 RT-L07；开启后能在 DSH 里调用 |
| **P1b** | 文档标记 legacy + 手册改版 | RT-P05 |
| **P1c** | 删 spawn 路径与 `rtl` 文档 | 门禁全绿 + 冒烟断言同步删除 |

**每步之后**：`bash regression/run-all.sh` → 写 `regression/测试记录.md` →（宿主改动）重启验证。

---

## 11. 风险与未决问题

| # | 风险/问题 | 缓解 |
| - | --------- | ---- |
| R1 | 旁路调用不入会话日志，与 `practices.md` C1 的张力 | 显式声明边界（§3 C1）+ UI 文案 + 不写入任何会话；**若评审认为不可接受，则转方案 B**（代价：工具面/权限/成本语义全变） |
| R2 | ~~`RequestMessage` 的 `content` 具体形状未确认~~ **已发生并已修**：形状写错导致 provider 直接失败（TRANSPORT，11ms） | 已按实际契约落地（见 §5.3）；**RT-M14 冒烟 + P0-8 离线契约**双重锁住（断言 content 是 `ContentBlock[]`、user 不带 id/source、assistant 带 id+source） |
| R3 | ~~本工程仍无 git~~ **已解决**：2026-09-30 已建立 git 基线（见 `测试记录.md` 第 9 条），P1c 可按提交回退 | 保持「每个 P1 步骤一个提交 + 门禁全绿」的节奏 |
| R4 | 宿主改动的生效方式**已查清**：DSH 只在启动时产生一次 JS 模块代次；`plugin_manager` 的 disable/enable **复用旧模块**（实测报错与改动前一模一样） | **改了 `plugin-host/entry.ts` 就必须重启 `dsh web`**；每次宿主改动后用 `api-regression.sh` / 离线契约核对，别靠感觉 |
| R5 | `includeFileMode` 默认改 `cursor` 可能让回答变差（用户感知回退） | 保留 `full` 选项 + 气泡显示附带行数；必要时先灰度（默认 `full`，下一版再切） |
| R6 | 注册工具会改变所有 agent 的工具面 | 默认关闭 + 文档写明 + 配合 `restrict/guard` |
| R7 | 用量与成本口径：不传 `sessionId` 时无法进 Harness 归集 | 在 RTLCockpit 自己的对话记录里累计展示；文档说明"不计入 DSH 会话统计" |
| R8 | ~~`replayState` 未做往返~~ **已实测通过**：provider 确实返回 `finish.replayState`，且第 2 轮原样回传被接受（`RT-M13`）；`cacheReadTokens` 本轮为 0，命中率曲线待持续观察 | §5.6 往返要求 + RT-K11 断言 + 离线契约（assistant 的 `source.replayState` 原样带上） |
| R9 | 上下文裁剪若每轮产生不同前缀，会**打掉前缀缓存**，省了 token 却更贵/更慢 | §5.6 的"按轮成块裁剪 + 只追加"策略；RT-K12 断言前缀一致性 |
| R10 | ~~宿主端"构建了但没上线"（触发条件不明）~~ **已查清并工具化**；**新增风险**：`Config` 不是原生 Schemastery 时**激活即失败**，而线上只表现为 404 / "离线演示" | 门禁 **P0-8**（`plugin-contract-check.mjs`：离线打开产物并真调 `apply()`）+ RT-M11；`/rtlcockpit/` 返 404 时先查 `fiberPhase` |

---

## 12. 需要评审回答的问题（含已决）

1. **D1｜已决**：旁路调用**不传 `sessionId`**（语义干净、不伪造会话）—— 已体现在
   `core/vibeRequest.ts` 的请求构造里；用量记在 RTLCockpit 自己的对话记录中。
2. **R1｜已决**：**采用方案 A**（2026-09-30 用户确认）。接受"Vibe Chat 对话不进 DSH 会话日志、
   不可 fork/resume"这一边界，并以 §5.6 的 `replayState` 往返 + 前缀稳定把性能/成本损失补回来。
3. **R3｜已决**：git 基线已建立（2026-09-30），P1c 可按提交回退。
4. **R10｜已决**：**宿主改动必须重启 `dsh web`**（DSH 只在启动时产生一次 JS 模块代次；
   `plugin_manager` 的 disable/enable 会复用旧模块，实测无效）。配套已从"靠人核对 health"
   升级为**工具化**：门禁 **P0-8** 离线打开产物并真调 `apply()`（23 项），覆盖
   `Config` schema、路由注册、认证边界 —— "构建成功但插件根本没激活"这类故障
   不再需要起服务或重启就能拦住。

> **2026-09-30 实测：P0-1 的漂移检测第一次上线就抓到真实不一致** ——
> `agentDefaultModel`（web profile）= `deepseek-official/deepseek-flash`，
> 而 Vibe Chat 实际走的 `rtl` profile = `ark-agent-plan-cn/doubao-seed-evolving`。
> 这正是评审 4.1 所说"手工同步易漂移"的实证；退役 `rtl` profile（P1c）后该问题结构性消失。

---

## 附：本稿的证据来源

- DSH 服务契约：`cordis_inspect_query`（Host `Service`）实时查询本机安装的 Harness：
  `llm`、`agentDefaultModel`、`tools`、`tokenMeter`、`toolResultPruner`、`webServer`、`configEditor`。
- 插件实践约束：`cordis-plugin-development` 技能的 `references/practices.md`（C1–C4）、
  `references/host-plugin.md`（导出形态与 `Config`）。
- 工具定义写法：`agent-experience` 技能（参数规则、行为描述、有界输出）。
- 项目现状：`regression/测试记录.md` 第 6 条（P0 三项已完成）、
  `RTLCockpit_doc/RTLCockpit 开发交接与架构说明 v1.md`（红线 1–9）。
