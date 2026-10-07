// Vibe Coding 的「进程内模型调用」请求构造与流式协议（纯 TS，无 UI / 无宿主依赖）
//
// 对应 `RTLCockpit P1 设计稿 v1.md` §5.1–§5.7：
//   · 请求形状：system 独立传（不再把角色拍平进一个字符串），历史只追加不重写；
//   · `replayState` 往返：provider 的续跑/缓存状态随 assistant 消息的 `source` 回传
//     —— 有会话日志时 DSH 替你存，旁路调用必须我们自己存；
//   · 流式帧：NDJSON 编解码（含增量半行处理）。
//
// 红线段 3：本文件**不得** import 宿主类型（`ctx.llm` 的 `GenerateOptions` 等），
// 这里定义**结构等价**的本地类型，由宿主适配器负责对接；这样 core 仍可搬进测试与宿主。

import {
  VIBE_SYSTEM_PROMPT, renderFileContext as renderChatFileContext,
  type ChatMessage, type ChatUsage, type ChatModelMeta,
} from './chat'

/** 用量与模型归属的形状定义在 `chat.ts`（协议层唯一来源），此处仅别名 */
export type VibeUsage = ChatUsage

// ------------------------------------------------------------------
// 1. 请求形状
// ------------------------------------------------------------------

/** provider 归属信息：回传 assistant 消息时必须带（`RequestUserInput` 明确 `source?: never`） */
export type VibeModelMeta = ChatModelMeta

/** 一次工具调用（原生 tool-call 块） */
export interface VibeToolCall {
  id: string
  name: string
  /** 原始 JSON 字符串（模型产出） */
  arguments: string
}

export interface VibeRequestMessage {
  /**
   * `assistant`：模型回复（可带 toolCalls）；
   * `tool`：某个工具调用的结果（原生 tool-role 消息）。
   */
  role: 'user' | 'assistant' | 'tool'
  content: string
  /** 仅 assistant 可带；user 一律不带（契约要求） */
  source?: VibeModelMeta
  /** 仅 assistant：本轮请求的工具调用 */
  toolCalls?: VibeToolCall[]
  /** 仅 tool：回答哪一次调用 */
  toolCallId?: string
  /** 仅 tool：该调用是否失败 */
  isError?: boolean
}

export interface VibeRequest {
  /** 固定不变的系统提示词（前缀稳定性的第一要件） */
  system: string
  messages: VibeRequestMessage[]
}

export interface VibeFileContext {
  file: string
  cursorLine?: number
  /** 已按档位裁剪后的文件内容 */
  text: string
  /** 是否发生过截断（会在请求里显式标注，便于模型与用户都知道） */
  truncated?: boolean
  /** 实际附带的行区间，用于 UI 提示 */
  lineRange?: [number, number]
}

export interface BuildVibeRequestInput {
  /** 历史（只追加；不含本轮提问） */
  history: readonly Pick<ChatMessage, 'role' | 'content'>[] & readonly { meta?: VibeModelMeta }[]
  /** 本轮用户提问 */
  userText: string
  fileContext?: VibeFileContext
  /** 全工程检索结果（已渲染文本）——与 chat.ts 的 searchContext 追加次序必须一致 */
  searchContext?: string
  /**
   * 本轮已产生的**工具轮**（assistant 的 toolCalls + tool 结果），按时间顺序追加在本轮提问之后。
   * 2026-10-01（原生工具）：一次提问可能有多个"模型要工具 → 我们执行 → 再问"的回合，
   * 这些回合必须原样带回去，模型才能对上 tool-call id。
   */
  extraMessages?: VibeRequestMessage[]
  /**
   * 历史里的 assistant 消息若缺 `meta`（旧数据 / 离线演示产物），
   * 用当前模型信息补齐 —— 契约要求 assistant 消息必须带 `source`。
   */
  fallbackMeta?: VibeModelMeta
}

/** 文件上下文块：附在**最后一条 user 消息**上，保证此前前缀逐字不变 */
// 文件上下文的渲染**唯一实现在 core/chat.ts**（R13：两条链路必须逐字一致）。
// 这里只做字段适配（本文件的 VibeFileContext 用 `text`，chat 的 ChatFileContext 用 `content`），
// 不再各写一份文案 —— 早期两份措辞不同，导致估算 token 与真实请求对不上。
export function renderFileContext(fc: VibeFileContext): string {
  return renderChatFileContext({ ...fc, content: fc.text })
}

/**
 * 构造进程内模型调用请求。
 *
 * 前缀稳定性规则（决定 provider 前缀缓存命中率，见设计稿 §5.6）：
 *   1. `system` 恒为 `VIBE_SYSTEM_PROMPT`，不随轮次变化；
 *   2. 历史按原顺序**逐字**放进 messages，不做合并/重排/重写；
 *   3. 本轮文件上下文只追加在**最后一条 user 消息**尾部。
 * 因此：`history` 追加一轮后再构造，前面的 messages 必须逐字相同（RT-K12 断言这条）。
 */
export function buildVibeRequest(input: BuildVibeRequestInput): VibeRequest {
  const messages: VibeRequestMessage[] = []

  for (const m of input.history) {
    const content = (m.content ?? '').trim()
    if (!content) continue
    if (m.role === 'user') {
      // user 消息一律不带 source
      messages.push({ role: 'user', content: m.content })
    } else {
      const meta = (m as { meta?: VibeModelMeta }).meta ?? input.fallbackMeta
      messages.push(meta
        ? { role: 'assistant', content: m.content, source: meta }
        : { role: 'assistant', content: m.content })
    }
  }

  // 顺序必须与 chat.ts 的 buildWireMessages 完全一致：文件上下文 → 全工程检索结果
  const text = input.userText
    + (input.fileContext ? renderFileContext(input.fileContext) : '')
    + (input.searchContext ?? '')
  messages.push({ role: 'user', content: text })
  for (const m of input.extraMessages ?? []) messages.push(m)

  return { system: VIBE_SYSTEM_PROMPT, messages }
}

/** 从 `finish.replayState` 生成本轮 assistant 消息要保存的 meta（下一轮原样回传） */
export function metaFromFinish(
  provider: string,
  model: string,
  replayState: unknown,
): VibeModelMeta {
  const meta: VibeModelMeta = { provider, model }
  if (replayState !== undefined && replayState !== null) meta.replayState = replayState
  return meta
}

// ------------------------------------------------------------------
// 2. 流式协议（NDJSON：每行一个 JSON 帧）
// ------------------------------------------------------------------

export type VibeFrame =
  | { type: 'delta'; text: string }
  | { type: 'usage'; usage: VibeUsage }
  | { type: 'error'; message: string; code?: string }
  /**
   * 模型请求调用工具（2026-10-01，原生工具）。
   * 由宿主从 `block-end`（完整 tool-call 块）翻译而来 —— 一条调用只发一帧完整参数，
   * 客户端不必自己拼增量片段。
   */
  | { type: 'tool-call'; id: string; name: string; arguments: string }
  /** 本轮工具调用的收尾（客户端可以据此判断"这一轮要不要继续跑"） */
  | { type: 'tool-round'; calls: number }
  | { type: 'done'; finishReason?: string; meta?: VibeModelMeta }

export function encodeVibeFrame(f: VibeFrame): string {
  return JSON.stringify(f) + '\n'
}

/**
 * 增量解析 NDJSON：返回已完整的帧与残留的半行。
 * 客户端按 chunk 到达逐次调用即可（最后残留不足一行时留在 `rest`）。
 */
export function decodeVibeFrames(buffer: string): { frames: VibeFrame[]; rest: string } {
  const frames: VibeFrame[] = []
  let idx = 0
  let nl = buffer.indexOf('\n')
  while (nl >= 0) {
    const line = buffer.slice(idx, nl).trim()
    idx = nl + 1
    if (line) {
      try {
        const parsed = JSON.parse(line) as VibeFrame
        if (parsed && typeof parsed === 'object' && typeof (parsed as { type?: unknown }).type === 'string') {
          frames.push(parsed)
        }
      } catch {
        // 半行/损坏行忽略：协议容错优先，网络分片不以行为界
      }
    }
    nl = buffer.indexOf('\n', idx)
  }
  return { frames, rest: buffer.slice(idx) }
}

/**
 * 消费 NDJSON 异步字符流：把网络分片（可能半行、可能一次多行）转成完整帧。
 * 客户端只需 `for await`，无需关心分片边界。
 */
export async function* framesFromStream(chunks: AsyncIterable<string>): AsyncGenerator<VibeFrame> {
  let buf = ''
  for await (const c of chunks) {
    buf += c
    const { frames, rest } = decodeVibeFrames(buf)
    buf = rest
    for (const f of frames) yield f
  }
  // 收尾：最后若还有完整行（无换行结尾），也解析出来
  const tail = buf.trim()
  if (tail) {
    const { frames } = decodeVibeFrames(tail + '\n')
    for (const f of frames) yield f
  }
}

/** 把内核的 StreamChunk 形状（结构等价）折算成 UI 需要的帧序列 */
export function framesFromChunk(chunk: unknown, provider: string, model: string): VibeFrame[] {
  const c = chunk as {
    type?: string; text?: string; usage?: VibeUsage
    reason?: { kind?: string; failure?: { message?: string; code?: string; status?: number } }
    replayState?: unknown
    block?: { type?: string; id?: string; name?: string; arguments?: string }
  }
  switch (c?.type) {
    case 'text-delta':
      return c.text ? [{ type: 'delta', text: c.text }] : []
    /**
     * 工具调用：**只在 `block-end`（块完整）时下发**，一条调用一帧、参数是完整的 JSON 串。
     * 理由：`tool-call-delta` 是增量片段（`argumentsDelta`），让客户端自己拼容易出错；
     * `block-end` 的 `block` 已经是 `{type:'tool-call', id, name, arguments}` 的完整形状。
     * 注意 `block-end` 对文本块也会触发 → 只有 tool-call 块才翻译成帧。
     */
    case 'block-end': {
      const block = (chunk as { block?: { type?: string; id?: string; name?: string; arguments?: string } }).block
      if (block?.type !== 'tool-call') return []
      return [{
        type: 'tool-call',
        id: String(block.id ?? ''),
        name: String(block.name ?? ''),
        arguments: String(block.arguments ?? ''),
      }]
    }
    case 'usage':
      return c.usage ? [{ type: 'usage', usage: c.usage }] : []
    case 'finish': {
      const kind = c.reason?.kind
      const frames: VibeFrame[] = []
      /**
       * `finish` 的 `error` 与 `aborted` 两种 kind 都带 `failure`，且**不含文本、不含 usage**。
       * `error` **必须翻译成 error 帧**：否则模型侧失败会变成"一条空回答 + 静默结束"，
       * 用户只看到 AI 说了个空白，无从判断（2026-09-30 实测：provider 立即失败，
       * 全程 5ms、零正文、零 usage、只有一个 done 帧）。
       * `aborted` 是用户自己取消的，不当作错误播报，只如实标记结束原因。
       */
      if (kind === 'error') {
        frames.push({
          type: 'error',
          message: c.reason?.failure?.message || '模型调用失败（provider 未提供原因）',
          code: c.reason?.failure?.code || 'LLM_FINISH_ERROR',
        })
      }
      frames.push({
        type: 'done',
        finishReason: kind,
        meta: metaFromFinish(provider, model, c.replayState),
      })
      return frames
    }
    default:
      return []
  }
}

// ------------------------------------------------------------------
// 2.5 发送给 `ctx.llm` 的**消息形状**（2026-09-30 按实际类型契约修正）
// ------------------------------------------------------------------
//
// 设计稿 §5.2 把这一步留成了"实施时从 `lib/types/**/*.d.ts` 确认后落地 —— 本稿不臆造类型"
// （风险 R2）。实测证明这个风险是真的：最初按 `{role, content: '字符串'}` 发送，
// provider 侧直接失败（`DeepSeek Messages transport failed` / `TRANSPORT`，11ms 本地即失败）。
//
// 实际契约（`@deepseek-ai/dsh-llm` 的 `message.d.ts` / `types.d.ts`）：
//   · `MessageBase.content` 是 **`readonly ContentBlock[]`**，文本块是 `{ type:'text'; text:string }`；
//   · `RequestUserInput`（一次性 user 输入）**不得带 `id` / `source`**（显式 `never`）；
//   · assistant 消息必须带 **`id: MessageId`** 与 **`source: ModelMessageSource`**
//     （`{ kind:'model', provider, model, replayState? }`）—— 这正是 replayState 往返的载体。
//
// core 依然**不 import 宿主类型**（红线 3）：这里定义结构等价的本地类型，
// 由宿主适配器直接使用（结构相同即可，无需转换）。

export interface DshTextBlock {
  type: 'text'
  text: string
}

export interface DshModelSource {
  kind: 'model'
  provider: string
  model: string
  replayState?: unknown
}

export interface DshToolCallBlock {
  type: 'tool-call'
  id: string
  name: string
  /** 原始 JSON 字符串（模型产出，原样回传） */
  arguments: string
}
export interface DshToolMessageSource { kind: 'tool'; callId: string }

export interface DshRequestMessage {
  role: 'user' | 'assistant' | 'tool'
  content: (DshTextBlock | DshToolCallBlock)[]
  /** user 不带；assistant/tool 必带（宿主契约） */
  id?: string
  /** assistant：provider 归属 + replayState；tool：{kind:'tool', callId} */
  source?: DshModelSource | DshToolMessageSource
  /** 仅 tool：回答哪一次调用 */
  toolCallId?: string
  /** 仅 tool：该调用是否失败 */
  isError?: boolean
}

/** 稳定且唯一的消息 id：同一 (角色, 内容, 续跑状态) 永远得到同一个 id（前缀稳定性） */
function messageIdOf(role: string, content: string, replayState: unknown): string {
  const src = `${role}\u0000${content}\u0000${replayState === undefined ? '' : JSON.stringify(replayState)}`
  let h = 2166136261
  for (let i = 0; i < src.length; i++) {
    h ^= src.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return `vibe-${(h >>> 0).toString(36)}`
}

/**
 * 把我们的对话消息转成 `ctx.llm` 要求的请求消息数组。
 *
 * `fallbackMeta` 用于历史 assistant 消息缺 `source` 的情况（旧数据/离线产物）：
 * 契约要求 assistant 必须有 source，缺了就用当前模型信息补齐。
 */
export function toRequestMessages(
  messages: readonly VibeRequestMessage[],
  fallbackMeta?: VibeModelMeta,
): DshRequestMessage[] {
  const out: DshRequestMessage[] = []
  for (const m of messages) {
    const text = m.content ?? ''
    // ---- 工具结果（原生 tool-role）----
    if (m.role === 'tool') {
      out.push({
        role: 'tool',
        id: messageIdOf('tool', `${m.toolCallId ?? ''}\u0000${text}`, undefined),
        source: { kind: 'tool', callId: m.toolCallId ?? '' },
        toolCallId: m.toolCallId ?? '',
        content: [{ type: 'text', text }],
        ...(m.isError ? { isError: true } : {}),
      })
      continue
    }
    if (m.role === 'user') {
      // 契约：user 输入不得带 id / source
      out.push({ role: 'user', content: [{ type: 'text', text }] })
      continue
    }
    const meta = m.source ?? fallbackMeta
    const provider = meta?.provider ?? ''
    const model = meta?.model ?? ''
    const replayState = meta?.replayState
    // assistant：正文 + 本轮的工具调用块（原样回传，模型据此对上 id）
    const content: (DshTextBlock | DshToolCallBlock)[] = []
    if (text) content.push({ type: 'text', text })
    for (const tc of m.toolCalls ?? []) {
      content.push({ type: 'tool-call', id: tc.id, name: tc.name, arguments: tc.arguments })
    }
    const msg: DshRequestMessage = {
      role: 'assistant',
      id: messageIdOf('assistant', `${text}\u0000${JSON.stringify(m.toolCalls ?? [])}`, replayState),
      content,
    }
    if (provider && model) {
      msg.source = replayState === undefined
        ? { kind: 'model', provider, model }
        : { kind: 'model', provider, model, replayState }
    }
    out.push(msg)
  }
  return out
}

// ------------------------------------------------------------------
// 3. 进程内调用的请求选项（宿主 `ctx.llm` 的 GenerateOptions 形状）
// ------------------------------------------------------------------

export interface InProcessOptionsInput {
  /**
   * `ctx.llm.prepareCall(...)` 返回的**已解析**调用配置（`PreparedLlmCall.config`）。
   *
   * ⚠ 必须以它为基，不能从零自己拼 provider/model：`prepareCall` 会**补齐默认值**
   * （`maxTokens` ← 模型 `defaultMaxTokens`、`reasoningEffort` ← 模型默认档），
   * 而 `prepared.stream(options)` 在派发前会用 `callConfigEquals(options, resolvedConfig)` 校验，
   * 少一个被补出来的字段就直接抛
   * `INVALID_PREPARED_CALL: prepared LLM call config changed before adapter dispatch`。
   * 这正是 2026-09-30 实测抓到的缺陷 —— P1a-2 的端点此前一直不可达，所以从未暴露。
   */
  callConfig: Record<string, unknown>
  /**
   * 已按宿主契约构造好的请求消息（`toRequestMessages()` 的产物）。
   * 这里对内容**不透明**：本函数只负责把它放进 stream 选项，不做任何翻译。
   */
  messages: readonly unknown[]
  /** 固定系统提示词（走独立字段，不拼进 messages —— 前缀稳定性第一要件） */
  system?: string
  /**
   * 原生工具声明（`GenerateOptions.tools`）。**默认不传**（保持"零工具面"）；
   * 只有调用方显式给出工具集时才下发 —— 见下面的注释与冒烟断言 RT-M08。
   */
  tools?: readonly { name: string; description: string; parameters: Record<string, unknown> }[]
  signal?: unknown
}

/**
 * 构造进程内 `ctx.llm` 调用的选项对象。
 *
 * 之所以做成**纯函数**：三条硬约束必须能被断言锁住，而不是靠人记得 ——
 *   1. **以 `prepared.config` 为基**（否则 `callConfigEquals` 拒绝派发，见上）；
 *   2. **默认不传 `tools`** ⇒ 默认零工具面。这是方案 A 相对"spawn 一个完整 agent"
 *      的安全前提（spawn 出来的 dsh 是完整 agent，工具面/权限都不受插件约束）。
 *      **2026-10-01 变更（用户明确要求"像正常 agent 那样工作"）**：允许调用方显式传入
 *      工具集 → 按调用下发（`GenerateOptions.tools`，**不注册全局工具面**，因此不会改变
 *      其它 agent 看到的工具集）。默认仍为空，RT-M08 断言改为锁"**不传就一个都没有**"；
 *   3. **绝不传 `purpose`** ⇒ 契约只允许 `compaction` / `session-title` 两个取值，
 *      旁路对话不属于任何会话能力。
 */
export function buildInProcessOptions(i: InProcessOptionsInput): Record<string, unknown> {
  const o: Record<string, unknown> = { ...i.callConfig, messages: i.messages }
  if (i.system) o.system = i.system
  // 原生工具（2026-10-01）：**按调用**下发（GenerateOptions.tools），
  // 不注册到宿主全局工具面 —— 因此不会改变其它 agent 看到的工具集（设计稿 D3 的顾虑就此绕开）。
  if (i.tools && i.tools.length > 0) o.tools = i.tools
  if (i.signal !== undefined) o.signal = i.signal
  return o
}

/**
 * 组装交给 `prepareCall` 的**调用配置**（request controls 在这一步就定，不能留到 stream 阶段改）。
 *
 * `reasoningEffort` 必须在这里给：`prepareCall` 会拿模型的 reasoning 能力校验它，
 * 不支持的档位当场报 `UNSUPPORTED_REASONING_EFFORT`，比派发时才发现要好。
 */
export function buildInProcessCallConfig(
  provider: string, model: string, reasoningEffort?: string,
): Record<string, unknown> {
  const c: Record<string, unknown> = { provider, model }
  if (reasoningEffort) c.reasoningEffort = reasoningEffort
  return c
}

// ------------------------------------------------------------------
// 4. 模式选择（降级链，见设计稿 §5.4）
// ------------------------------------------------------------------

export type VibeMode = 'in-process' | 'headless' | 'offline'

export interface VibeModeInput {
  /** 宿主是否提供可用的 `ctx.llm.stream` */
  llm: boolean
  /** 是否拿到了当前模型 provider/model */
  selection: boolean
  /** 插件 Config：是否允许走进程内 */
  useInProcess: boolean
  /** 是否找得到 dsh 可执行文件（headless 兜底前提） */
  dshBin: boolean
}

/** 决定实际使用的链路：进程内 → headless 兜底 → 离线演示 */
export function chooseVibeMode(i: VibeModeInput): VibeMode {
  if (i.useInProcess && i.llm && i.selection) return 'in-process'
  if (i.dshBin) return 'headless'
  return 'offline'
}

/**
 * 前缀缓存命中率（成本验收指标，设计稿 §5.6；分母为 0 时返回 null）。
 *
 * ⚠ **口径修正（2026-09-30，按 DSH 契约）**：设计稿原文写的是
 * `cacheReadTokens / inputTokens`，但 `TokenUsage` 明确写着
 * **"Counts are DISJOINT: `inputTokens` is uncached input only; cached input is
 * reported separately as cacheReadTokens/cacheWriteTokens（billed input = 三者和）"**。
 * 用 inputTokens 当分母会算出 >100%（例如未命中 10 + 命中 1000 → "命中率 10000%"），
 * 看起来像 bug。正确分母是**全部输入**：inputTokens + cacheReadTokens + cacheWriteTokens。
 */
export function cacheHitRate(usage: VibeUsage): number | null {
  const read = usage.cacheReadTokens ?? 0
  const total = (usage.inputTokens ?? 0) + read + (usage.cacheWriteTokens ?? 0)
  if (total <= 0) return null
  return read / total
}
