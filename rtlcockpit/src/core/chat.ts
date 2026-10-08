// Vibe Coding 对话核心（纯 TS，无 UI / 无宿主依赖）
//
// 模型来源原则（用户明确要求）：
//   RTLCockpit 自己不配置、不保存任何模型端点。
//   Vibe Coding 对话与吐槽 LLM 化（阶段 6d）统一通过 DSH 宿主的 ctx.llm 调用
//   “DeepSeek Harness 当前配置的模型”。
//   - DSH 形态：DshBridgeChatProvider → window.__RTLCOCKPIT_BRIDGE__ → host ctx.llm
//   - 独立 Web/开发形态：OfflineChatProvider（本地确定性演示，不产生任何外部请求）

export type ChatRole = 'user' | 'assistant' | 'system'

export interface ChatCodeBlock {
  language: string
  code: string
}

export type ChatSegment =
  | { type: 'text'; text: string }
  | { type: 'code'; block: ChatCodeBlock }

export interface ChatMessage {
  id: string
  role: Exclude<ChatRole, 'system'>
  content: string
  at: number
  /** 助手消息尚未完成（流式输出中） */
  pending?: boolean
  /** 本轮令牌数：`estimated` 为本地粗估，`usage` 为模型返回的真实用量 */
  tokens?: { input?: number; output?: number; cacheRead?: number; estimated?: boolean }
  /**
   * provider 归属与续跑状态（P1 §5.6）：assistant 消息必须带上它并在下一轮原样回传，
   * 否则每轮都退化成“全新对话”，丢掉 provider 侧的续跑/前缀缓存好处。
   * 离线演示产生的消息没有它。
   */
  meta?: ChatModelMeta
}

/** 当前文件上下文：随对话一起提供给模型，模型据此进行 vibe coding */
export interface ChatFileContext {
  file: string
  content: string
  cursorLine?: number
  /** 内容是否被上下文预算截断（会在请求里显式标注，见 P1 设计稿 §6） */
  truncated?: boolean
  /** 实际附带的行区间 */
  lineRange?: [number, number]
}

/** 模型用量（真实值来自 provider 的 usage 分片；此前只有本地粗估） */
export interface ChatUsage {
  inputTokens: number
  outputTokens: number
  totalTokens?: number
  /** 前缀缓存命中（成本关键指标，可算命中率） */
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
}

/** provider 归属与续跑状态：assistant 消息必须保留并原样回传（P1 设计稿 §5.6） */
export interface ChatModelMeta {
  provider: string
  model: string
  replayState?: unknown
}

export interface ChatTurnRequest {
  /** 历史消息（不含本轮输入） */
  history: ChatMessage[]
  /** 本轮用户输入 */
  message: string
  /** 当前编辑器文件上下文（可由用户配置是否自动附带） */
  fileContext?: ChatFileContext
  /**
   * 全工程检索结果（已渲染成文本，见 core/projectSearch.ts）。
   * 2026-10-01：默认针对当前文件提问；当提问涉及当前文件之外的标识符时，
   * 由 UI 侧先在全工程检索，把命中位置附在这里 —— 两条链路都追加同一段文本。
   */
  searchContext?: string
  /** 原生工具声明（按调用下发；缺省 = 零工具面） */
  tools?: readonly { name: string; description: string; parameters: Record<string, unknown> }[]
  /**
   * 本轮已产生的工具轮（assistant 的 toolCalls + tool 结果）。
   * 两条链路（估算/离线的 wire 与进程内真实请求）都要带上，估算才准。
   */
  extraMessages?: {
    role: 'assistant' | 'tool' | 'user'
    content: string
    toolCalls?: { id: string; name: string; arguments: string }[]
    toolCallId?: string
  }[]
  /** 中止信号（仅客户端用：不进请求体，用于「停止」按钮中断本轮循环） */
  signal?: AbortSignal
}

export type ChatStreamChunk =
  | { type: 'delta'; text: string }
  /** 模型请求调用工具（2026-10-01 原生工具）：一条调用一帧，arguments 是完整 JSON 串 */
  | { type: 'tool-call'; id: string; name: string; arguments: string }
  /** 真实用量（进程内链路才有；收到后应替换本地粗估） */
  | { type: 'usage'; usage: ChatUsage }
  /** 结束：带上本轮 assistant 消息要保存的 meta（replayState 往返用） */
  | { type: 'done'; finishReason?: string; meta?: ChatModelMeta }
  | { type: 'error'; message: string; code?: string }

/** 聊天后端接口：DSH 桥接实现与离线演示实现共同遵循 */
export interface ChatProvider {
  readonly id: string
  /** 是否为真实模型调用（DSH 宿主桥接 = true） */
  readonly live: boolean
  /** 人类可读的后端说明，用于 UI 头部 */
  readonly label: string
  /**
   * 需要提示给用户的告警（当前用途：DSH 当前模型与 Vibe Chat 实际使用的 profile 模型不一致）。
   * UI 以 ⚠ 徽标 + tooltip 呈现；不影响调用。
   */
  readonly warning?: string
  /** 实际链路（真实后端才有）：进程内 / headless 兜底 / 离线演示 */
  readonly mode?: 'in-process' | 'headless' | 'offline'
  stream(req: ChatTurnRequest): AsyncIterable<ChatStreamChunk>
}

export function newChatId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

/** Vibe Coding 系统提示词：限定助手职责为 RTL 协同编程 */
export const VIBE_SYSTEM_PROMPT = [
  '你是 RTLCockpit 内置的 Vibe Coding 编程助手，运行在 DeepSeek Harness 中。',
  '职责：与工程师围绕当前打开的 Verilog / SystemVerilog / VHDL 文件进行协同编程，',
  '解释设计意图、指出潜在问题、给出可直接使用的 RTL 代码修改建议。',
  '要求：',
  '1. 给出完整可综合代码时，使用对应语言的三引号代码块（```verilog / ```systemverilog / ```vhdl）；',
  '2. 先简要说明修改思路，再给代码，代码块内只放 RTL，不要混入解释；',
  '3. 不臆造不存在的模块端口；不确定时主动说明；',
  '4. 回复使用中文，简洁直接。',
  // 2026-10-01（R13）：用户默认就是"针对当前打开的文件"提问，不该再要求用户报文件名。
  // 这段规则必须放在 system（恒为同一字符串 → 不破坏前缀缓存），不能塞进每轮都变的 user 消息。
  '5. 用户的问题**默认针对消息里附带的「当前文件」**：不要反问“是哪个文件”，',
  '   也不要要求用户重复文件名，直接按这个文件作答。',
  '6. 若附带内容被标注为裁剪/截断，或不足以回答，直接说明你需要该文件的哪一段（文件名 + 行号），',
  '   不要泛泛地要求“请提供代码”。',
  '7. 引用代码位置时写清 文件名 + 行号。',
].join('\n')

/**
 * 文件上下文的**唯一**渲染实现（2026-10-01，R13）。
 *
 * 为什么必须唯一：同一段文本有两个消费方 ——
 *   · `buildWireMessages()`：token 估算 / 离线演示 / DSH 桥接（本文件）
 *   · `buildVibeRequest()`：进程内流式链路**真正发给模型**的 messages（vibeRequest.ts）
 * 早期两处各写一份、措辞不同（估算路径少了行区间与截断说明），
 * 于是"估算的 token"与"真发的 token"对不上，模型看到的上下文也与离线时不一致。
 *
 * 措辞上把它写成**本轮的默认上下文**（而不是附在问题后面的注脚）：
 * 用户提问默认就是针对这个文件。
 */
export function renderFileContext(fc: ChatFileContext): string {
  const parts: string[] = [`【本轮默认上下文】当前打开的文件：${fc.file}`]
  if (fc.cursorLine) parts.push(`光标位于第 ${fc.cursorLine} 行`)
  if (fc.lineRange) parts.push(`已附带第 ${fc.lineRange[0]}–${fc.lineRange[1]} 行`)
  if (fc.truncated) parts.push('内容已按上下文预算裁剪，未展示全文')
  const fence = '```'
  return `\n\n${parts.join(' · ')}\n${fence}\n${fc.content}\n${fence}`
}

const FENCE_RE = /```([^\n`]*)\n([\s\S]*?)```/g

/** 从 markdown 文本中提取全部三引号代码块（去尾部空行） */
export function extractCodeBlocks(content: string): ChatCodeBlock[] {
  const blocks: ChatCodeBlock[] = []
  let m: RegExpExecArray | null
  FENCE_RE.lastIndex = 0
  while ((m = FENCE_RE.exec(content))) {
    blocks.push({ language: m[1].trim() || 'text', code: m[2].replace(/\n+$/, '') })
  }
  return blocks
}

/** 把 markdown 文本切分为文本段与代码段，供 UI 分段渲染 */
export function toSegments(content: string): ChatSegment[] {
  const segments: ChatSegment[] = []
  let last = 0
  let m: RegExpExecArray | null
  FENCE_RE.lastIndex = 0
  while ((m = FENCE_RE.exec(content))) {
    if (m.index > last) segments.push({ type: 'text', text: content.slice(last, m.index) })
    segments.push({
      type: 'code',
      block: { language: m[1].trim() || 'text', code: m[2].replace(/\n+$/, '') },
    })
    last = m.index + m[0].length
  }
  if (last < content.length) segments.push({ type: 'text', text: content.slice(last) })
  return segments
}

/** 序列化为模型消息（角色 + 文本内容） */
export interface WireMessage { role: ChatRole; content: string }

export function buildWireMessages(req: ChatTurnRequest): WireMessage[] {
  const out: WireMessage[] = [{ role: 'system', content: VIBE_SYSTEM_PROMPT }]
  for (const m of req.history) {
    if (!m.content.trim()) continue
    out.push({ role: m.role, content: m.content })
  }
  let userText = req.message
  // 与 buildVibeRequest（进程内真实链路）共用同一个渲染函数，两处文案必须逐字一致
  if (req.fileContext) userText += renderFileContext(req.fileContext)
  if (req.searchContext) userText += req.searchContext
  out.push({ role: 'user', content: userText })
  // 工具轮：assistant 的调用与 tool 的结果都要进 wire（估算与离线路径同样）
  for (const m of req.extraMessages ?? []) {
    const calls = (m.toolCalls ?? []).map(c => `[工具调用 ${c.name} ${c.arguments}]`).join(' ')
    out.push({ role: m.role === 'tool' ? 'user' : 'assistant',
      content: m.role === 'tool' ? `[工具结果] ${m.content}` : `${m.content}${calls ? ` ${calls}` : ''}`.trim() })
  }
  return out
}

/**
 * 离线演示后端（独立 Web / 无 DSH 桥接时使用）。
 * 确定性输出，不访问网络：说明当前为演示模式，并在识别到 RTL 相关关键词时
 * 给出一个代码块，便于完整体验“对话 → 提取代码 → 写入文件”链路。
 */
export const OfflineChatProvider: ChatProvider = {
  id: 'offline-demo',
  live: false,
  label: '离线演示（接入 DSH 后自动使用其当前模型）',

  async *stream(req: ChatTurnRequest) {
    const hasFile = !!req.fileContext
    const asksCode = /代码|写|生成|模块|示例|模板|code|module|verilog|vhdl|sv/i.test(req.message)
    const lang = /vhdl/i.test(req.message) ? 'vhdl'
      : /systemverilog|\bsv\b/i.test(req.message) ? 'systemverilog'
      : 'verilog'

    const intro = [
      '当前为**离线演示模式**：独立网页无法直接访问 DSH 模型配置。',
      '以 DSH 插件形态运行时，我会自动使用 DeepSeek Harness 当前配置的模型，无需在此单独设置。',
      hasFile ? `我已收到当前文件 \`${req.fileContext!.file}\` 的完整内容。` : '',
      `已理解你的需求：${req.message.slice(0, 80)}`,
    ].filter(Boolean).join('\n')

    yield { type: 'delta', text: intro + '\n\n' }

    if (asksCode) {
      const code = lang === 'vhdl'
        ? [
            'library ieee;',
            'use ieee.std_logic_1164.all;',
            '',
            'entity demo_module is',
            '    port (clk : in std_logic; rst_n : in std_logic);',
            'end entity demo_module;',
            '',
            'architecture rtl of demo_module is',
            'begin',
            '    -- TODO: 在此实现需求：' + req.message.slice(0, 40),
            'end architecture rtl;',
          ].join('\n')
        : [
            'module demo_module (',
            '    input  wire clk,',
            '    input  wire rst_n',
            ');',
            '    // TODO: 在此实现需求：' + req.message.slice(0, 40),
            'endmodule',
          ].join('\n')
      yield { type: 'delta', text: '示例代码块如下，可直接“写入当前文件”：\n' }
      yield { type: 'delta', text: '```' + lang + '\n' + code + '\n```' }
    }
    yield { type: 'done' }
  },
}
