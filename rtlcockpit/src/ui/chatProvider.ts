// ChatProvider 选择：
//   1) DSH 宿主桥接（若以后作为 DSH client 插件注入 window.__RTLCOCKPIT_BRIDGE__）
//   2) Vite 中间件 /api/vibe（调用本地 dsh --profile rtl，使用 DSH 当前模型）
//   3) 离线演示（中间件不可用时）
//
// RTLCockpit 自身始终不保存任何模型端点 / key。

import {
  OfflineChatProvider,
  buildWireMessages,
  type ChatProvider,
  type ChatStreamChunk,
  type ChatTurnRequest,
} from '../core/chat'
import { buildVibeRequest, framesFromStream } from '../core/vibeRequest'
import { getDshBridge } from './dshBridge'
import { API_BASE } from '../core/apiBase'

interface VibeHealth {
  available: boolean
  profile?: string
  provider?: string
  model?: string
  /** 模型信息来源：agentDefaultModel（进程内，权威）/ profile-patch / settings / unknown */
  source?: string
  /** 人类可读结论（含漂移提示） */
  message?: string
  /** 进程内当前模型与 chat profile 模型是否不一致 */
  drift?: boolean
  chatProfile?: string
  chatProvider?: string
  chatModel?: string
  mode?: string
  capabilities?: { inProcessLlm?: boolean; agentDefaultModel?: boolean; tools?: boolean }
  config?: { useInProcessLlm?: boolean }
}

async function checkVibeApi(): Promise<VibeHealth | null> {
  try {
    const res = await fetch(`${API_BASE}/vibe/health`)
    if (!res.ok) return null
    return (await res.json()) as VibeHealth
  } catch {
    return null
  }
}

/**
 * 进程内链路请求体：结构化 messages + 独立 system（P1a-2）。
 * 注意这里**不**把角色拍平 —— 拍平会丢角色语义，且让 provider 侧前缀缓存更易失效。
 * 同时带上 headless 兜底所需的扁平 task 文本（宿主按能力选择用哪个）。
 */
function buildStreamBody(
  req: ChatTurnRequest,
): { system: string; messages: unknown[]; task: string; tools?: ChatTurnRequest['tools'] } {
  const files = req.fileContext
    ? {
      file: req.fileContext.file,
      cursorLine: req.fileContext.cursorLine,
      text: req.fileContext.content,
      truncated: req.fileContext.truncated,
      lineRange: req.fileContext.lineRange,
    }
    : undefined
  // 注意：这里必须把 `searchContext`（全工程检索结果）一起传下去 ——
  // 漏传过一次：进程内链路（真实链路）收不到检索结果，而 headless 兜底的 task 文本却有，
  // 表现为"界面上说搜到了，模型却说没看到"。两条链路的入参必须一一对应。
  const built = buildVibeRequest({
    history: req.history, userText: req.message, fileContext: files,
    searchContext: req.searchContext,
    extraMessages: req.extraMessages,
  })
  // 工具声明按调用下发（缺省不下发 = 零工具面）
  const tools = req.tools && req.tools.length > 0 ? req.tools : undefined
  return { system: built.system, messages: built.messages, task: buildTaskText(req), tools }
}

/** 构造发给模型的任务文本：系统提示 + 历史 + 可选当前文件（复用 core 的消息组装） */
function buildTaskText(req: ChatTurnRequest): string {
  const wires = buildWireMessages(req)
  return wires.map(m => {
    const role = m.role === 'system' ? '[系统]' : m.role === 'assistant' ? '[助手]' : '[用户]'
    return `${role}\n${m.content}`
  }).join('\n\n')
}

/** Vite /api/vibe 后端：经本地 dsh 一次性 profile 调 DSH 当前模型 */
function createVibeApiProvider(health: VibeHealth): ChatProvider {
  const modelText = [health.provider, health.model].filter(Boolean).join('/')
  let mode: 'in-process' | 'headless' | 'offline' = 'headless'
  return {
    id: health.capabilities?.inProcessLlm && health.config?.useInProcessLlm !== false
      ? 'dsh-in-process'
      : 'dsh-headless',
    live: true,
    label: `DSH 当前模型：${modelText || health.profile || 'rtl'}`,
    warning: health.drift ? health.message : undefined,
    get mode() { return mode },

    async *stream(req: ChatTurnRequest): AsyncIterable<ChatStreamChunk> {
      try {
        const res = await fetch(`${API_BASE}/vibe/chat/stream`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(buildStreamBody(req)),
          // 「停止」按钮：中止本轮（含 agent 循环里正在飞的那一次请求）
          signal: req.signal,
        })
        if (!res.ok) {
          // 老宿主没有该端点时回落旧的非流式接口，避免前后端版本错配直接失效
          const legacy = await fetch(`${API_BASE}/vibe/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ task: buildTaskText(req) }),
          })
          const j = await legacy.json() as { ok?: boolean; text?: string; error?: string }
          if (j.ok && typeof j.text === 'string' && j.text) yield { type: 'delta', text: j.text }
          else yield { type: 'error', message: j.error || `请求失败 ${res.status}` }
          yield { type: 'done' }
          return
        }
        // 真实链路模式（in-process / headless）由响应头如实告知
        mode = (res.headers.get('X-RTLCockpit-Mode') as 'in-process' | 'headless' | null)
          ?? 'headless'
        const body = res.body
        if (!body) { yield { type: 'error', message: '响应无流式主体' }; yield { type: 'done' }; return }
        const reader = (body as ReadableStream<Uint8Array>).getReader()
        const decoder = new TextDecoder()
        async function* chunks(): AsyncGenerator<string> {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) return
            yield decoder.decode(value, { stream: true })
          }
        }
        for await (const frame of framesFromStream(chunks())) {
          if (frame.type === 'delta') yield { type: 'delta', text: frame.text }
          else if (frame.type === 'tool-call') {
            yield { type: 'tool-call', id: frame.id, name: frame.name, arguments: frame.arguments }
          }
          else if (frame.type === 'usage') yield { type: 'usage', usage: frame.usage }
          else if (frame.type === 'error') yield { type: 'error', message: frame.message, code: frame.code }
          else if (frame.type === 'done') yield { type: 'done', finishReason: frame.finishReason, meta: frame.meta }
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        yield { type: 'error', message: msg }
        yield { type: 'done' }
      }
    },
  }
}

/** 选择聊天后端：宿主桥接 → /api/vibe 真实后端 → 离线演示 */
export async function selectChatProvider(): Promise<ChatProvider> {
  const bridge = getDshBridge()
  if (bridge) {
    return {
      id: 'dsh-bridge',
      live: true,
      label: `DSH 当前模型：${bridge.model.displayName}`,
      stream(req) {
        return bridge.chat.stream({ messages: buildWireMessages(req), source: 'vibe-chat' })
      },
    }
  }

  const health = await checkVibeApi()
  if (health?.available) return createVibeApiProvider(health)

  return OfflineChatProvider
}
