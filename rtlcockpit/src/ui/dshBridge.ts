// DSH 宿主桥接接缝
//
// 当 RTLCockpit 以 DSH 客户端插件形态运行时（阶段 6c），宿主侧通过
// window.__RTLCOCKPIT_BRIDGE__ 注入桥接对象。桥接内部使用 ctx.llm 调用
// DSH 当前配置的模型 —— RTLCockpit 不持有 endpoint / apiKey，也不允许
// 指定独立模型。
//
// 注入契约（host 侧实现见 host/dsh-bridge.host.js）：
//   bridge.model.displayName       当前模型显示名
//   bridge.chat.stream(payload)    异步迭代器，产出 token delta / done / error
// 吐槽 LLM 化（6d）复用同一 bridge，不新增模型通道。

import type { ChatStreamChunk, WireMessage } from '../core/chat'

export interface DshModelInfo {
  /** 模型显示名，如 “DeepSeek V4” */
  displayName: string
  /** 模型 id（仅展示用） */
  id?: string
}

export interface ChatBridgePayload {
  messages: WireMessage[]
  /** 业务来源标识：vibe coding 与未来 commentary 共用同一模型通道 */
  source: 'vibe-chat' | 'commentary'
}

export interface DshBridge {
  /** DSH 当前配置的模型（只读展示） */
  model: DshModelInfo
  chat: {
    stream(payload: ChatBridgePayload): AsyncIterable<ChatStreamChunk>
  }
}

declare global {
  interface Window {
    __RTLCOCKPIT_BRIDGE__?: DshBridge
  }
}

/** 获取宿主桥接；独立 Web 形态返回 null（此时回退离线演示） */
export function getDshBridge(): DshBridge | null {
  return window.__RTLCOCKPIT_BRIDGE__ ?? null
}
