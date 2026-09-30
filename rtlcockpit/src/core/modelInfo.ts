// 模型信息来源与一致性判定（纯 TS，无 UI / 无宿主依赖）
//
// 背景（评审 4.1）：原来由插件用**正则扫 `cordis.patch.yml` / `settings.yaml`** 取 provider/model，
// 结构一变就失灵且只取第一个匹配。DSH 其实暴露了进程内服务：
//
//     ctx.agentDefaultModel.currentSelection(): ModelSelection
//
// 所以现在：**进程内读取为准**，正则解析降级为兜底（服务缺失 / dev 形态）。
//
// 另一个必须解决的问题：Vibe Chat 目前仍走 `dsh --profile rtl`（一次 headless 子进程），
// 真正干活的是 **rtl profile 的模型**，而 `agentDefaultModel` 反映的是**本 profile（web）的模型**。
// 两者一旦手工没同步就会静默不一致 —— 这里把差异显式判出来（drift），让 UI 直接提示，
// 而不是让用户以为“用的是 DSH 当前模型”其实不是。

export interface ModelSelectionLike {
  provider?: string
  model?: string
  /** 推理档位（部分 provider 支持）；仅用于展示 */
  reasoningEffort?: string
}

export type ModelSource =
  | 'agentDefaultModel'   // 进程内服务（权威、无解析）
  | 'profile-patch'       // 兜底：正则解析 cordis.patch.yml
  | 'settings'            // 兜底：正则解析 settings.yaml[.imported]
  | 'unknown'             // 都没拿到

export interface ModelInfoReport {
  /** 界面展示用的当前模型（优先取进程内选择） */
  provider?: string
  model?: string
  source: ModelSource
  /** Vibe Chat 实际使用的 profile 名 */
  chatProfile: string
  /** 该 profile 配置文件里读到的模型（尽力而为；读不到则 undefined） */
  chatProvider?: string
  chatModel?: string
  /** 进程内当前模型 与 chat profile 模型 是否不一致 */
  drift: boolean
  /** 面向 UI/日志的一句话结论（已包含漂移提示） */
  message: string
}

function fmt(p?: string, m?: string): string {
  const s = [p, m].filter(Boolean).join('/')
  return s || '（未配置）'
}

/**
 * 汇总模型信息并判定漂移。
 *
 * @param selection 进程内 `agentDefaultModel.currentSelection()` 的结果（拿不到传 null）
 * @param chat      正则兜底读到的 **chat profile** 模型（拿不到传 undefined/{}）
 * @param chatProfile Vibe Chat 使用的 profile 名（如 `rtl`）
 * @param fallbackSource 当没有 selection 时，chat 值来自哪里（'profile-patch' | 'settings'）
 */
export function deriveModelInfo(
  selection: ModelSelectionLike | null | undefined,
  chat: ModelSelectionLike | undefined,
  chatProfile: string,
  fallbackSource: ModelSource = 'profile-patch',
): ModelInfoReport {
  const hasSel = !!(selection && (selection.provider || selection.model))
  const hasChat = !!(chat && (chat.provider || chat.model))

  // 展示用的当前模型：进程内优先
  const provider = hasSel ? selection!.provider : (hasChat ? chat!.provider : undefined)
  const model = hasSel ? selection!.model : (hasChat ? chat!.model : undefined)
  const source: ModelSource = hasSel ? 'agentDefaultModel' : (hasChat ? fallbackSource : 'unknown')

  // 只有两边都明确给出 provider 或 model 时才可能判定漂移；
  // 任一侧缺失一律不报漂移（避免把“读不到”误报成“不一致”）。
  const drift = !!(
    selection && chat &&
    (selection.provider || selection.model) && (chat.provider || chat.model) &&
    ((selection.provider ?? '') !== (chat.provider ?? '') ||
     (selection.model ?? '') !== (chat.model ?? ''))
  )

  let message: string
  if (drift) {
    message = `模型不一致：DSH 当前 ${fmt(selection!.provider, selection!.model)}，` +
      `但 Vibe Chat 实际走 ${chatProfile} profile 的 ${fmt(chat!.provider, chat!.model)}` +
      `（改主 profile 后需同步 ${chatProfile} profile）`
  } else if (hasSel) {
    message = `DSH 当前模型：${fmt(provider, model)}`
  } else if (hasChat) {
    message = `DSH 当前模型：${fmt(provider, model)}（来源：${chatProfile} profile 配置，未能进程内读取）`
  } else {
    message = '未能读取模型配置（进程内服务不可用，且 profile 配置解析失败）'
  }

  return {
    provider, model, source, chatProfile,
    chatProvider: hasChat ? chat!.provider : undefined,
    chatModel: hasChat ? chat!.model : undefined,
    drift, message,
  }
}
