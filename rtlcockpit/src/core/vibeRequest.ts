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

import { VIBE_SYSTEM_PROMPT, type ChatMessage, type ChatUsage, type ChatModelMeta } from './chat'

/** 用量与模型归属的形状定义在 `chat.ts`（协议层唯一来源），此处仅别名 */
export type VibeUsage = ChatUsage

// ------------------------------------------------------------------
// 1. 请求形状
// ------------------------------------------------------------------

/** provider 归属信息：回传 assistant 消息时必须带（`RequestUserInput` 明确 `source?: never`） */
export type VibeModelMeta = ChatModelMeta

export interface VibeRequestMessage {
  role: 'user' | 'assistant'
  content: string
  /** 仅 assistant 可带；user 一律不带（契约要求） */
  source?: VibeModelMeta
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
  /**
   * 历史里的 assistant 消息若缺 `meta`（旧数据 / 离线演示产物），
   * 用当前模型信息补齐 —— 契约要求 assistant 消息必须带 `source`。
   */
  fallbackMeta?: VibeModelMeta
}

/** 文件上下文块：附在**最后一条 user 消息**上，保证此前前缀逐字不变 */
export function renderFileContext(fc: VibeFileContext): string {
  const pos = fc.cursorLine ? `（光标位于第 ${fc.cursorLine} 行）` : ''
  const range = fc.lineRange ? `（第 ${fc.lineRange[0]}–${fc.lineRange[1]} 行）` : ''
  const tail = fc.truncated ? '\n（注意：以上内容已按上下文预算截断，未展示全文）' : ''
  const fence = '```'
  return `\n\n当前文件：${fc.file}${pos}${range}\n${fence}\n${fc.text}\n${fence}${tail}`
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

  const text = input.userText + (input.fileContext ? renderFileContext(input.fileContext) : '')
  messages.push({ role: 'user', content: text })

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
  const c = chunk as { type?: string; text?: string; usage?: VibeUsage; reason?: { kind?: string }; replayState?: unknown }
  switch (c?.type) {
    case 'text-delta':
      return c.text ? [{ type: 'delta', text: c.text }] : []
    case 'usage':
      return c.usage ? [{ type: 'usage', usage: c.usage }] : []
    case 'finish':
      return [{
        type: 'done',
        finishReason: c.reason?.kind,
        meta: metaFromFinish(provider, model, c.replayState),
      }]
    default:
      return []
  }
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
  messages: readonly VibeRequestMessage[]
  /** 固定系统提示词（走独立字段，不拼进 messages —— 前缀稳定性第一要件） */
  system?: string
  signal?: unknown
}

/**
 * 构造进程内 `ctx.llm` 调用的选项对象。
 *
 * 之所以做成**纯函数**：三条硬约束必须能被断言锁住，而不是靠人记得 ——
 *   1. **以 `prepared.config` 为基**（否则 `callConfigEquals` 拒绝派发，见上）；
 *   2. **绝不传 `tools`** ⇒ 模型零工具面。这是方案 A 相对"spawn 一个完整 agent"
 *      的安全前提（spawn 出来的 dsh 是完整 agent，工具面/权限都不受插件约束）；
 *   3. **绝不传 `purpose`** ⇒ 契约只允许 `compaction` / `session-title` 两个取值，
 *      旁路对话不属于任何会话能力。
 * 谁将来想加 `tools`，会先撞到冒烟断言（RT-M08），从而必须显式改设计而不是悄悄放开。
 */
export function buildInProcessOptions(i: InProcessOptionsInput): Record<string, unknown> {
  const o: Record<string, unknown> = { ...i.callConfig, messages: i.messages }
  if (i.system) o.system = i.system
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

/** 缓存命中率（成本验收指标；分母为 0 时返回 null） */
export function cacheHitRate(usage: VibeUsage): number | null {
  if (!usage.inputTokens) return null
  return (usage.cacheReadTokens ?? 0) / usage.inputTokens
}
