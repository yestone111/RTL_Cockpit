// RTLCockpit DSH 宿主桥接（阶段 6c 接入时启用）
//
// 模型策略（用户明确要求）：
//   RTLCockpit 不管理任何模型端点 / API Key。
//   Vibe Coding 对话与吐槽 LLM 化统一通过 ctx.llm 调用 “DSH 当前配置的模型”。
//
// 本文件为纯 ESM（不含 TypeScript 类型，避免在独立 Web 构建中引入宿主依赖）。
// 依据 @deepseek-ai/dsh 0.1.5 的已确认接口编写：
//   ctx.llm.resolveCallConfig(config)  校验 provider/model 路由
//   ctx.llm.stream(generateOptions)    产出 StreamChunk（text-delta / finish 等）
//
// 6c 封装时，bundle 的 client 注入端把 createRtlCockpitBridge(ctx) 的返回值
// 挂到 window.__RTLCOCKPIT_BRIDGE__ 即可，UI 侧自动识别并从离线演示切换为真实模型。

/**
 * 解析本次调用使用的模型路由。
 * 6c 绑定点：由宿主根据当前会话的 model-selection（dsh-agent/model-selection）
 * 给出 { provider, model }；在未接入会话选择器前，允许使用客户端传来的
 * routeHint，但必须经 ctx.llm.resolveCallConfig 校验，不信任裸值。
 *
 * @param {object} ctx DSH 插件上下文
 * @param {{provider?: string, model?: string}} routeHint 客户端所知的当前路由
 */
async function resolveActiveRoute(ctx, routeHint) {
  const candidate = {
    provider: routeHint?.provider,
    model: routeHint?.model,
  }
  if (!candidate.provider || !candidate.model) {
    throw new Error('无法解析 DSH 当前模型路由：缺少 provider/model（6c 会话选择器绑定后提供）')
  }
  // resolveCallConfig 会校验路由合法性并补全默认值；路由不存在时直接抛错。
  return await ctx.llm.resolveCallConfig(candidate)
}

/**
 * 把 RTLCockpit 的简单消息（role + 纯文本）映射为 DSH 消息格式。
 * @param {{role: string, content: string}[]} messages
 */
function toLlmMessages(messages) {
  return messages.map(m => ({
    role: m.role,
    content: [{ type: 'text', text: m.content }],
  }))
}

/**
 * 创建 RTLCockpit 宿主桥接对象。
 * @param {object} ctx DSH 插件上下文（需含 llm 服务）
 */
export function createRtlCockpitBridge(ctx) {
  return {
    /**
     * 聊天流（Vibe Coding / 吐槽 LLM 共用）。
     * @param {{messages: {role:string,content:string}[], source: string,
     *          routeHint?: {provider?:string, model?:string},
     *          signal?: AbortSignal}} payload
     */
    chat: {
      async *stream(payload) {
        try {
          const callConfig = await resolveActiveRoute(ctx, payload.routeHint)
          const generateOptions = {
            provider: callConfig.provider,
            model: callConfig.model,
            messages: toLlmMessages(payload.messages),
            signal: payload.signal,
          }
          for await (const chunk of ctx.llm.stream(generateOptions)) {
            if (chunk.type === 'text-delta') {
              yield { type: 'delta', text: chunk.text }
            } else if (chunk.type === 'finish') {
              yield { type: 'done' }
            }
            // reasoning-delta / block-start / block-end / usage 等块在本通道忽略
          }
        } catch (e) {
          yield { type: 'error', message: String(e?.message ?? e) }
        }
      },
    },
  }
}

/** Cordis 插件声明（6c bundle patch 引用） */
export const name = 'rtlcockpit-bridge'
export const inject = ['llm']

export function apply(ctx) {
  // 6c：在此把 createRtlCockpitBridge(ctx) 注册到 host→client 传输，
  // 并由 client 注入端挂到 window.__RTLCOCKPIT_BRIDGE__。
  // core/ui 层无需任何改动。
  return createRtlCockpitBridge(ctx)
}
