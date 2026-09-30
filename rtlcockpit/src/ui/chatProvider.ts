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
  return {
    id: 'dsh-headless',
    live: true,
    label: `DSH 当前模型：${modelText || health.profile || 'rtl'}`,
    warning: health.drift ? health.message : undefined,

    async *stream(req: ChatTurnRequest): AsyncIterable<ChatStreamChunk> {
      try {
        const res = await fetch(`${API_BASE}/vibe/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ task: buildTaskText(req) }),
        })
        const j = await res.json() as { ok?: boolean; text?: string; error?: string }
        if (j.ok && typeof j.text === 'string') {
          if (j.text) yield { type: 'delta', text: j.text }
        } else {
          yield { type: 'error', message: j.error || '模型调用失败' }
        }
        yield { type: 'done' }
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
