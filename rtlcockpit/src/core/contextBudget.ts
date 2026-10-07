// 上下文预算：文件窗口切片 + 令牌裁剪（纯 TS，无 UI / 无宿主依赖）
//
// 对应 `RTLCockpit P1 设计稿 v1.md` §6（评审 4.3）：
//   · `includeFileMode`：off / cursor（光标附近 + 模块头）/ full；
//   · `maxContextTokens`：单轮预算，超限按 **历史 → 文件区间 → 丢文件** 的顺序裁；
//   · **当前提问永不裁剪**；
//   · 每一层裁剪都要能解释（notices），UI 必须显示出来，不能静默省钱。
//
// 配置来源：**浏览器 CockpitConfig.vibeChat**（用户偏好），不是插件 Config —— 见设计稿 §5.5 修正。

import type { ChatMessage } from './chat'
import { estimateTokens } from './tokens'

export type IncludeFileMode = 'off' | 'cursor' | 'full'

/** 文件窗口切片结果；`null` 表示不带文件上下文 */
export interface FileWindow {
  text: string
  /** 实际附带的行区间（1 基，闭区间） */
  lineRange: [number, number]
  /** 前面/后面被省略的行数（用于显式标注） */
  omittedFront: number
  omittedBack: number
  truncated: boolean
}

/**
 * "并上模块头"的最大跨度（行）：端口表离窗口超过这么多行就不再拖回第 1 行。
 * 见 sliceFileForContext 里的说明（R20：无条件拖回会让窗口翻倍，收缩阶梯失效）。
 */
const HEADER_MERGE_MAX_GAP = 120

/** 光标模式默认窗口：前后各多少行 */
export const DEFAULT_CURSOR_WINDOW = 80

/**
 * 找模块头结束位置（行号，1 基）。
 * 目的：光标在模块中部时，仍把端口表带给模型 —— 否则它不知道信号的方向/位宽。
 * 用与 `signalIndex.findBodyStart` 相同的口径（第一个 `module` 关键字后的第一个 `;`）。
 */
export function findModuleHeaderEndLine(text: string): number | null {
  const m = /\bmodule\b[\s\S]*?;/.exec(text)
  if (!m) return null
  let line = 1
  for (let i = 0; i < m.index + m[0].length && i < text.length; i++) {
    if (text[i] === '\n') line++
  }
  return line
}

/**
 * 按档位切出要附带的文件内容。
 *
 * `cursor` 档 = 光标前后各 `windowLines` 行 ∪ 模块头（端口表）。
 * 两端省略都写成显式标记行，让模型（和用户）都知道这里有缺口。
 */
export function sliceFileForContext(
  text: string,
  cursorLine: number | undefined,
  mode: IncludeFileMode,
  windowLines: number = DEFAULT_CURSOR_WINDOW,
): FileWindow | null {
  if (mode === 'off' || !text) return null
  const lines = text.split('\n')
  const total = lines.length

  if (mode === 'full') {
    return { text, lineRange: [1, total], omittedFront: 0, omittedBack: 0, truncated: false }
  }

  // cursor 档：没有光标位置时退化为文件开头（至少给点上下文）
  const at = Math.min(Math.max(cursorLine ?? 1, 1), total)
  const start = Math.max(1, at - windowLines)
  const end = Math.min(total, at + windowLines)

  // 并上模块头（端口表）：两种情况
  //   · 头完全在窗口之前 → 从第 1 行开始，把端口表带上（否则模型不知道信号方向/位宽）；
  //   · 窗口切在头内部（光标就在端口表附近）→ 把窗口右边界补到头结束，避免端口表被切一半。
  // 修正记录：原实现用 min(start, headerEnd) 会从 header **之后**开始，反而把端口表切掉。
  let from = start
  let to = end
  const headerEnd = findModuleHeaderEndLine(text)
  if (headerEnd !== null) {
    // 2026-10-01（R20）：只有**离窗口不远**时才"拖回第 1 行"把端口表一起带上。
    // 此前无条件 `from = 1`：光标在 600 行、窗口 200–1000 时会被拖成 **1–1000**，
    // 行数与 token 直接翻倍 —— 收缩阶梯（400/200/120/80/40）怎么收都超预算，
    // 最后"整段文件被省略"，用户看到的就是"AI 一个字节都没拿到"。
    if (headerEnd < from && from - headerEnd <= HEADER_MERGE_MAX_GAP) from = 1
    else if (headerEnd > to && headerEnd - to <= 40) to = headerEnd
  }

  const parts: string[] = []
  const omittedFront = from - 1
  const omittedBack = total - to
  if (omittedFront > 0) parts.push(`// …（省略前 ${omittedFront} 行）…`)
  parts.push(lines.slice(from - 1, to).join('\n'))
  if (omittedBack > 0) parts.push(`// …（省略后 ${omittedBack} 行）…`)

  return {
    text: parts.join('\n'),
    lineRange: [from, to],
    omittedFront,
    omittedBack,
    truncated: omittedFront > 0 || omittedBack > 0,
  }
}

// ------------------------------------------------------------------
// 预算裁剪
// ------------------------------------------------------------------

export interface BudgetInput<H extends Pick<ChatMessage, 'role' | 'content'> = ChatMessage> {
  /** 系统提示词的令牌开销（固定部分，必算进去） */
  systemTokens: number
  /** 历史（只读，不修改入参） */
  history: readonly H[]
  /** 本轮提问（**永不裁剪**） */
  userText: string
  file: FileWindow | null
  /**
   * 光标行（2026-10-01）：文件超预算需要收缩时，**围绕真实光标**收缩。
   * 此前这里写死 `cursorGuess = 1`，于是 1217 行的文件被裁成"第 1–41 行"——
   * 用户看到的正是这个区间，误以为"AI 没拿到文件"（实测报告："第 1–41 行到了，42 行以后一个字节都没到"）。
   */
  cursorLine?: number
  /**
   * 全工程检索结果（已渲染文本，见 core/projectSearch.ts）。
   * 2026-10-01：这是"用户在问当前文件之外的东西"时唯一的线索，**最后**才裁它。
   */
  search?: string
  maxContextTokens: number
  /** 至少保留最近几轮历史（超出才裁） */
  historyKeepRounds: number
  /** 重算某个组合的令牌数（默认用 estimateTokens 粗估；测试可注入精确值） */
  measure?: (parts: { history: readonly H[]; userText: string; fileText: string }) => number
}

export interface BudgetResult<H extends Pick<ChatMessage, 'role' | 'content'> = ChatMessage> {
  /** 实际要发送的历史（截断后的前缀；元素类型与入参一致，meta 等字段不丢） */
  history: H[]
  file: FileWindow | null
  /** 实际保留的全工程检索结果（可能因预算被丢弃） */
  search?: string
  /** 估算令牌（裁剪后） */
  estimatedTokens: number
  /** 被丢弃的历史条数 */
  droppedMessages: number
  /** 用户可读的裁剪说明（UI 必须显示） */
  notices: string[]
  /** 是否发生了任何裁剪 */
  trimmed: boolean
}

const defaultMeasure = (p: {
  history: readonly Pick<ChatMessage, 'role' | 'content'>[]
  userText: string
  fileText: string
}): number => {
  let n = 0
  for (const m of p.history) n += estimateTokens(m.content)
  n += estimateTokens(p.userText)
  n += estimateTokens(p.fileText)
  return n
}

/**
 * 应用上下文预算。裁剪顺序（设计稿 §6）：
 *   ① 先丢最旧的历史，直到只剩 `historyKeepRounds` 轮（按条丢，尾部保持稳定）；
 *   ② 还不够就把文件窗口按阶梯收缩（80 → 40 → 20 → 10 行）；
 *   ③ 最后整段文件也不要了。
 * 全程不动 `userText`。
 */
export function applyContextBudget<H extends Pick<ChatMessage, 'role' | 'content'>>(
  input: BudgetInput<H>,
): BudgetResult<H> {
  const measure = input.measure ?? defaultMeasure
  const notices: string[] = []
  const max = Math.max(1000, input.maxContextTokens)

  let history = [...input.history]
  let file = input.file
  let search = input.search ?? ''
  let dropped = 0

  const size = (): number =>
    input.systemTokens +
    measure({ history, userText: input.userText, fileText: (file?.text ?? '') + search })

  // ① 裁历史（至少留 historyKeepRounds 条；从最旧的开始丢）
  const keep = Math.max(0, input.historyKeepRounds)
  while (size() > max && history.length > keep) {
    history = history.slice(1)
    dropped++
  }
  if (dropped > 0) {
    notices.push(`旧历史已裁 ${dropped} 条（保留最近 ${history.length} 条）`)
  }

  // ② 收缩文件窗口（阶梯）
  if (file && file.truncated === false && size() > max) {
    // 注意：这里必须用**原始**行数作为比较基准，收缩后再与当前行数比 ——
    // 原先拿同一个数组的 length 和自己比，导致「已收缩」说明永远不触发（P1a-3 自测发现）。
    const originalLines = (file.text || '').split('\n').length
    // 阶梯从大到小：先保住一大段（±400 行）、实在超预算再往下收，最后退回 ±40/±20/±10。
    // 旧阶梯是 [40,20,10]，第一次收缩就把上下文砍到 41 行 —— 对"让 AI 看懂代码"太狠。
    // ⚠ 两处细节都踩过坑：
    //   · 某一档对当前文件"并不更小"时必须 **continue 而不是 break** ——
    //     否则第一档 ±400 对 400 行的文件是空操作，直接跳出循环 → 文件被整段丢掉（既有断言 ⑥ 抓到）；
    //   · 必须拿**收缩前**的文本与"相对本窗口的光标"去切，并把结果行号还原成**原文件行号**，
    //     否则对"本来就是一个窗口"的文件会切错区域、行号也会错。
    const baseFrom = file.lineRange[0]
    const baseText = file.text
    const relCursor = Math.min(
      Math.max((input.cursorLine ?? 1) - (baseFrom - 1), 1),
      Math.max(1, baseText.split('\n').length),
    )
    for (const w of [400, 200, 120, 80, 40, 20, 10]) {
      if (size() <= max) break
      const smaller = sliceFileForContext(baseText, relCursor, 'cursor', w)
      if (!smaller || smaller.text.length >= file.text.length) continue
      file = baseFrom === 1
        ? smaller
        : { ...smaller, lineRange: [smaller.lineRange[0] + baseFrom - 1, smaller.lineRange[1] + baseFrom - 1] }
    }
    // ③ 还超就把文件整段去掉
    if (size() > max) {
      file = null
      notices.push('当前文件上下文因超出预算已整体省略（可在配置页调高预算或改用整文件档）')
    } else if (file && file.text.split('\n').length !== originalLines) {
      notices.push(`文件上下文已收缩至第 ${file.lineRange[0]}–${file.lineRange[1]} 行`)
    }
  } else if (file && size() > max) {
    file = null
    notices.push('当前文件上下文因超出预算已整体省略（可在配置页调高预算或改用整文件档）')
  }

  // ④ 还超预算：先丢**全工程检索结果**（它是"当前文件之外"的线索，但不如当前文件本身重要）
  if (search && size() > max) {
    search = ''
    notices.push('全工程检索结果因超出预算已省略（可在配置页调高上下文预算）')
  }

  const estimatedTokens = size()
  if (estimatedTokens > max) {
    // 极端情况：提问本身就超预算 —— 如实告知，不静默截断用户的提问
    notices.push(`即使裁到最小仍超出预算（约 ${estimatedTokens} > ${max}）—— 提问本身较长，建议拆分`)
  }

  return {
    history,
    file,
    search: search || undefined,
    estimatedTokens,
    droppedMessages: dropped,
    notices,
    trimmed: dropped > 0 || notices.length > 0,
  }
}
