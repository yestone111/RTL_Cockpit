// Vibe Coding 对话区（编辑器下方）
// 后端：DSH 宿主桥接（DSH 当前模型）优先；独立网页形态回退离线演示。
// RTLCockpit 不提供任何模型设置项。

import { useEffect, useMemo, useRef, useState } from 'react'
import type { CockpitConfig } from '../../core/config'
import { estimateTokens, estimateTokensOfAll, formatTokens } from '../../core/tokens'
import { applyContextBudget, sliceFileForContext, type IncludeFileMode } from '../../core/contextBudget'
import { buildWireMessages, VIBE_SYSTEM_PROMPT, 
  newChatId,
  toSegments,
  OfflineChatProvider,
  type ChatMessage,
  type ChatProvider,
} from '../../core/chat'
import { selectChatProvider } from '../chatProvider'
import {
  buildProjectSearchContext, extractSearchTerms, searchProject,
  type ProjectSearchResult,
} from '../../core/projectSearch'
import {
  AGENT_TOOL_SCHEMAS, duplicateCallNotice, runAgentTool, toolCallKey, type AgentToolResult,
} from '../../core/agentTools'
import { copyText, type ClipboardDeps } from '../../core/clipboard'
import { judgeReply, judgementLabel, type EvidenceItem } from '../../core/evidence'
import type { Project } from '../../core/project'
import type { VibeToolCall } from '../../core/vibeRequest'

/**
 * 工具轮（本轮提问内"模型要工具 → 本地执行 → 再问"产生的消息）。
 * 形状与 `ChatTurnRequest.extraMessages` 对齐（chat.ts 不依赖 vibeRequest，故在此就地声明）。
 */
type ToolRound = {
  role: 'assistant' | 'tool'
  content: string
  toolCalls?: VibeToolCall[]
  toolCallId?: string
  isError?: boolean
}
import StatusBar from './StatusBar'

const QUICK_PROMPTS = [
  '解释当前模块的功能',
  '检查这段代码的潜在问题',
  '帮我重命名并整理信号',
]

interface Props {
  cfg: CockpitConfig['vibeChat']
  /** 完整配置（供顶部状态栏的 SpecLens/TokenStats 开关使用） */
  fullCfg: CockpitConfig
  projectRoot: string
  activeFile: string
  fileContent: string
  /** 整个工程的文件（相对路径 → 内容），全工程检索用 */
  projectFiles: Record<string, string>
  /** 已解析工程（module_summary 工具用；未就绪时传 null） */
  project?: Project | null
  /** 助手新建文件（create_file 工具）；失败要抛，工具会把原因回给模型 */
  onCreateFile: (path: string, content: string) => Promise<void>
  /** 当前工程是否可写（内置示例工程只读 → create_file 直接拒绝） */
  writable: boolean
  cursorLine?: number
  collapsed: boolean
  onToggleCollapsed: () => void
  /** AI 代码提交为待审修改：代码区立即显示红绿 diff，可同意/不同意 */
  onProposeChange: (code: string, mode: 'replace' | 'append') => void
  onToggleSpeclens: () => void
  onToggleTokenStats: () => void
  /** 结构闸门（rtl-gate）开关与最近一次结果 */
  onToggleGate: () => void
  /** 打开全工程体检浮层（R39） */
  onOpenGatePanel?: () => void
  gateSummary?: { errors: number; warns: number } | null
  /** 打开夜间任务只读浮层 */
  onOpenNightPanel?: () => void
  onOpenConfig: () => void
}

function storageKey(projectRoot: string): string {
  return `rtlcockpit.vibechat:${projectRoot}`
}

function loadMessages(projectRoot: string): ChatMessage[] {
  try {
    const raw = localStorage.getItem(storageKey(projectRoot))
    return raw ? JSON.parse(raw) as ChatMessage[] : []
  } catch { return [] }
}

export default function VibeChat(p: Props) {
  // 初始先用离线占位，health 检查完成后自动切换为真实后端。
  // DSH 重启/网络瞬断时探测可能失败，因此离线状态下自动重试（退避），
  // 也可点击状态灯手动立即重连 —— 避免一次失败就永久锁死“离线演示”。
/** 到顶收尾时附给模型的一句话（实测有效：不带工具 + 明确要求作答 → 会给出带出处的结论） */
const WRAP_UP_NOTE = '（工具步数已达上限，请不要再调用任何工具，直接基于上面已经读到的内容给出结论与依据；'
  + '如信息不足请明确说明还缺什么。）'

  const [provider, setProvider] = useState<ChatProvider>(() => OfflineChatProvider)
  const [connecting, setConnecting] = useState(false)
  const reconnectAttempt = useRef(0)
  useEffect(() => {
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null

    async function attempt() {
      if (cancelled) return
      setConnecting(true)
      try {
        const pr = await selectChatProvider()
        if (cancelled) return
        if (pr.live) {
          reconnectAttempt.current = 0
          setProvider(() => pr)
        } else {
          // 仍离线：退避后重试（0.8s×2、1.5s×2、3s×2、5s×2、8s…，上限约 1 分钟）
          const step = reconnectAttempt.current++
          if (step < 12) {
            const delays = [800, 800, 1500, 1500, 3000, 3000, 5000, 5000, 8000, 8000, 12000, 12000]
            timer = setTimeout(attempt, delays[step] ?? 12000)
          }
          setProvider(() => pr)
        }
      } finally {
        if (!cancelled) setConnecting(false)
      }
    }

    void attempt()
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [])

  // 手动立即重连
  const reconnectManually = () => {
    reconnectAttempt.current = 0
    setConnecting(true)
    void selectChatProvider()
      .then(pr => { if (pr.live) setProvider(() => pr); else setProvider(() => pr) })
      .finally(() => setConnecting(false))
  }
  const [messages, setMessages] = useState<ChatMessage[]>(() => loadMessages(p.projectRoot))
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  /** 「停止」：中止本轮（含 agent 循环里在飞的请求）。R29 新增 —— 长循环以前只能干等 */
  const abortRef = useRef<AbortController | null>(null)
  /** 本轮已等待秒数（等待指示必须能看出"还在动"，否则用户分不清卡死还是在回复） */
  const [elapsed, setElapsed] = useState(0)
  /**
   * 工具活动日志（2026-10-01 原生工具）：每一步"模型要什么工具、拿回什么"都要看得见 ——
   * 否则用户只看到 AI 停顿几秒，不知道它在自己翻文件。
   */
  const toolLogRef = useRef<{ step: number; name: string; args: string; preview: string; isError?: boolean; running?: boolean }[]>([])
  const [toolLog, setToolLog] = useState<
    { step: number; name: string; args: string; preview: string; isError?: boolean; running?: boolean }[]
  >([])
  /** 上一轮全工程检索的结果摘要（让"搜了整个工程"这件事看得见） */
  const [lastSearch, setLastSearch] = useState<
    { terms: string[]; total: number; files: number; truncated: boolean; dropped: boolean } | null
  >(null)
  const [includeFile, setIncludeFile] = useState(p.cfg.autoIncludeFile)
  /** 本轮上下文裁剪说明（P1a-3：裁剪必须可见，不能静默省钱） */
  const [ctxNotices, setCtxNotices] = useState<string[]>([])
  const [ctxBrief, setCtxBrief] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)
  const taRef = useRef<HTMLTextAreaElement>(null)

  // 切换工程时载入对应历史
  useEffect(() => { setMessages(loadMessages(p.projectRoot)) }, [p.projectRoot])

  // 历史持久化 + 条数裁剪
  useEffect(() => {
    const trimmed = messages.slice(-p.cfg.historyLimit)
    localStorage.setItem(storageKey(p.projectRoot), JSON.stringify(trimmed))
  }, [messages, p.projectRoot, p.cfg.historyLimit])

  // 新消息自动滚到底
  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [messages, sending])

  // 等待计时：sending 期间每 500ms 刷新一次，回合结束归零
  useEffect(() => {
    if (!sending) { setElapsed(0); return }
    const t0 = Date.now()
    const id = setInterval(() => setElapsed((Date.now() - t0) / 1000), 500)
    return () => clearInterval(id)
  }, [sending])

  const updateMessage = (id: string, patch: Partial<ChatMessage>) => {
    setMessages(prev => prev.map(m => m.id === id ? { ...m, ...patch } : m))
  }

  const send = async (rawText?: string) => {
    const text = (rawText ?? input).trim()
    if (!text || sending) return
    setSending(true)
    setInput('')

    const history = messages.slice(-p.cfg.historyLimit)
    const userMsg: ChatMessage = { id: newChatId(), role: 'user', content: text, at: Date.now() }
    const assistantId = newChatId()
    const assistantMsg: ChatMessage = { id: assistantId, role: 'assistant', content: '', at: Date.now(), pending: true }
    setMessages(prev => [...prev.slice(-p.cfg.historyLimit), userMsg, assistantMsg])

    // ---- 上下文预算（P1a-3，设计稿 §6）----
    // 档位：总开关关掉或档位为 off → 不带文件；否则按 cursor/full 切片，再按预算裁剪。
    const vc = p.fullCfg.vibeChat
    const mode: IncludeFileMode = (!includeFile || vc.includeFileMode === 'off') ? 'off' : vc.includeFileMode
    const fileWindow = p.activeFile ? sliceFileForContext(p.fileContent, p.cursorLine, mode) : null
    // 全工程检索（2026-10-01）：提问里若出现**当前文件没有的标识符**，或点名了工程内的文件，
    // 就先把整个工程搜一遍，把命中位置附给模型 —— 这样"默认针对当前文件"与"需要时搜全工程"两件事同时成立。
    const search = vc.projectSearch
      ? buildProjectSearchContext(text, p.projectFiles, p.activeFile || undefined, p.fileContent)
      : { text: '', result: { terms: [], mentionedFiles: [], hits: [], files: [], total: 0, truncated: false, text: '' } as ProjectSearchResult }

    const budget = applyContextBudget({
      systemTokens: estimateTokens(VIBE_SYSTEM_PROMPT),
      history,
      userText: text,
      file: fileWindow,
      cursorLine: p.cursorLine,
      search: search.text,
      maxContextTokens: vc.maxContextTokens,
      historyKeepRounds: vc.historyKeepRounds,
    })
    setCtxNotices(budget.notices)
    const sentSearch = !!budget.search
    setLastSearch(search.result.terms.length > 0 || search.result.mentionedFiles.length > 0
      ? {
        terms: search.result.terms,
        total: sentSearch ? search.result.total : 0,
        files: sentSearch ? search.result.files.length : 0,
        truncated: search.result.truncated,
        dropped: !sentSearch,
      }
      : null)
    const req = {
      history: budget.history,
      message: text,
      searchContext: budget.search,
      fileContext: budget.file && p.activeFile
        ? {
          file: p.activeFile,
          content: budget.file.text,
          cursorLine: p.cursorLine,
          truncated: budget.file.truncated,
          lineRange: budget.file.lineRange,
        }
        : undefined,
    }

    // 输入侧预估：按**真正发给模型的 wire 内容**估算（system + 全量历史 + 可选整文件）
    if (p.fullCfg.enhancements.tokenStats.enabled) {
      const inputTokens = estimateTokensOfAll(buildWireMessages(req).map(w => w.content))
      updateMessage(userMsg.id, { tokens: { input: inputTokens, estimated: true } })
      // 上下文简报：让"这一轮到底带了多少"一眼可见
      const filePart = req.fileContext
        ? `文件 ${req.fileContext.lineRange ? `第 ${req.fileContext.lineRange[0]}–${req.fileContext.lineRange[1]} 行` : '全部'}${req.fileContext.truncated ? '（已截断）' : ''}`
        : '未带文件'
      const searchPart = budget.search ? ` · 工程检索 ${search.result.total} 处` : ''
      setCtxBrief(`${filePart} · 历史 ${req.history.length} 条${searchPart} · 预估 ${formatTokens(inputTokens)} tokens`)
    }

    /**
     * 原生工具 + agent 循环（2026-10-01；步数上限与收尾见 R29）。
     *
     * 每一"步"= 一次模型调用：模型要么直接回答（没有工具调用 → 退出循环），
     * 要么请求若干工具 → 我们**在本地执行**（工程文件在内存里，写操作走既有围栏）
     * → 把 assistant(带 toolCalls) 与 tool(结果) 追加进 `extra` 后再问一次。
     *
     * 三条保护（用户报"已达工具步数上限（6 步）"之后加的，实测很有必要：
     * 真实模型面对稍宽的问题会连续 6–8 步**只调工具、一个字都不输出**）：
     *   ① 上限默认 12（配置可调），
     *   ② **到顶后强制收尾**：不再下发工具、并明确要求"直接作答"，保证用户一定拿到答复
     *      （而不是只看到一个"已达上限"的提示）；
     *   ③ 同一工具 + 同参数的**重复调用短路**，不白烧一步。
     * 另外提供「停止」：`abortRef` 中断在飞的请求，循环在下一次迭代前退出。
     */
    const useTools = vc.agentTools === true
    const maxSteps = Math.max(1, Math.min(20, vc.agentMaxSteps ?? 12))
    const extra: ToolRound[] = []
    const seenCalls = new Map<string, string>()
    const abort = new AbortController()
    abortRef.current = abort
    toolLogRef.current = []
    setToolLog([])
    try {
      let stepsUsed = 0
      let stopNoted = false
      /** 循环退出时**模型是否仍在要工具**（= 因达上限或用户停止而退出，而不是自己答完了） */
      let pendingTools = false
      for (let step = 1; step <= maxSteps; step++) {
        if (abort.signal.aborted) break
        stepsUsed = step
        const roundReq = {
          ...req,
          signal: abort.signal,
          tools: useTools ? AGENT_TOOL_SCHEMAS : undefined,
          extraMessages: extra.length > 0 ? extra : undefined,
        }
        const calls: VibeToolCall[] = []
        let roundText = ''
        for await (const chunk of provider.stream(roundReq)) {
          if (chunk.type === 'delta') {
            roundText += chunk.text
            setMessages(prev => prev.map(m =>
              m.id === assistantId ? { ...m, content: m.content + chunk.text } : m))
          } else if (chunk.type === 'usage') {
            // 真实用量（含缓存命中）—— 覆盖此前的本地粗估
            const u = chunk.usage
            setMessages(prev => prev.map(m => m.id === assistantId
              ? { ...m, tokens: { input: u.inputTokens, output: u.outputTokens, cacheRead: u.cacheReadTokens, estimated: false } }
              : m))
          } else if (chunk.type === 'tool-call') {
            calls.push({ id: chunk.id, name: chunk.name, arguments: chunk.arguments })
          } else if (chunk.type === 'done') {
            // replayState 必须存下来并在下一轮原样回传（见 P1 设计稿 §5.6）
            if (chunk.meta) {
              setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, meta: chunk.meta } : m))
            }
          } else if (chunk.type === 'error') {
            // 用户点了「停止」时，provider 会把 fetch 的 AbortError 转成 error 帧
            // （message 形如 "signal is aborted without reason"）—— 这不是失败，不写 ⚠️，
            // 循环结束后统一写"已停止"（R29 实测踩到）。
            if (!abort.signal.aborted) {
              setMessages(prev => prev.map(m =>
                m.id === assistantId ? { ...m, content: m.content + `\n⚠️ ${chunk.message}` } : m))
            }
          }
        }
        // 没有工具调用 → 模型直接给了答案，循环结束（**不需要**收尾请求）
        if (calls.length === 0) { pendingTools = false; break }
        if (!useTools) { pendingTools = false; break }
        pendingTools = true
        // 记下这一轮的 assistant（含工具调用），下一轮必须原样带回（模型要对上 call id）
        extra.push({ role: 'assistant', content: roundText, toolCalls: calls })
        for (const c of calls) {
          const logIdx = toolLogRef.current.length
          toolLogRef.current = [...toolLogRef.current, {
            step, name: c.name, args: c.arguments, preview: '', running: true,
          }]
          setToolLog(toolLogRef.current)
          const callKey = toolCallKey(c.name, c.arguments)
          const cached = seenCalls.get(callKey)
          let result: AgentToolResult
          try {
            result = cached !== undefined
              ? { text: `${duplicateCallNotice(c.name)}\n\n${cached}` }
              : await runAgentTool(c.name, c.arguments, {
                files: p.projectFiles,
                project: p.project ?? undefined,
                activeFile: p.activeFile || undefined,
                root: p.projectRoot,
                writable: p.writable,
                createFile: p.onCreateFile,
              })
          } catch (e) {
            result = { text: `工具执行异常：${e instanceof Error ? e.message : String(e)}`, isError: true }
          }
          if (cached === undefined && !result.isError) seenCalls.set(callKey, result.text)
          extra.push({ role: 'tool', content: result.text, toolCallId: c.id, isError: result.isError })
          const preview = result.text.replace(/\s+/g, ' ').slice(0, 160)
          toolLogRef.current = toolLogRef.current.map((t, i) =>
            i === logIdx ? { ...t, preview, isError: result.isError, running: false } : t)
          setToolLog(toolLogRef.current)
        }
      }
      // ---- 强制收尾（R29）：**因达上限而退出**（模型仍在要工具）时，
      // 再问一次"不带工具、直接作答"，保证用户一定拿到答复 ----
      if (useTools && pendingTools && !abort.signal.aborted) {
        setCtxBrief(prev => `${prev}${prev ? ' · ' : ''}收尾作答（不再调用工具）`)
        const wrapReq = {
          ...req,
          signal: abort.signal,
          tools: undefined,
          extraMessages: [...extra, { role: 'user' as const, content: WRAP_UP_NOTE }],
        }
        for await (const chunk of provider.stream(wrapReq)) {
          if (chunk.type === 'delta') {
            setMessages(prev => prev.map(m =>
              m.id === assistantId ? { ...m, content: m.content + chunk.text } : m))
          } else if (chunk.type === 'usage') {
            const u = chunk.usage
            setMessages(prev => prev.map(m => m.id === assistantId
              ? { ...m, tokens: { input: u.inputTokens, output: u.outputTokens, cacheRead: u.cacheReadTokens, estimated: false } }
              : m))
          } else if (chunk.type === 'error') {
            if (!abort.signal.aborted) {
              setMessages(prev => prev.map(m =>
                m.id === assistantId ? { ...m, content: m.content + `\n⚠️ ${chunk.message}` } : m))
            }
          }
        }
        setMessages(prev => prev.map(m => m.id === assistantId
          ? { ...m, content: m.content + `\n\nℹ️ 本轮已用 ${stepsUsed} 步工具（达上限 ${maxSteps} 步）`
            + '，以上答复基于已读到的内容。想继续深挖可以再问一句，或在配置页把「工具最大步数」调大。' }
          : m))
      }
      if (abort.signal.aborted && !stopNoted) {
        stopNoted = true
        setMessages(prev => prev.map(m => m.id === assistantId
          ? { ...m, content: m.content + '\n\n（已按你的要求停止本轮。）' }
          : m))
      }
    } catch (e) {
      // 用户点了「停止」→ fetch 被 abort，异常是 AbortError（message 常是
      // "signal is aborted without reason"）。这**不是失败**，要如实说成"已停止"，
      // 否则用户会看到一个莫名其妙的报错（R29 实测踩到）。
      if (abort.signal.aborted) {
        setMessages(prev => prev.map(m => m.id === assistantId
          ? { ...m, content: m.content + '\n\n（已按你的要求停止本轮。）' } : m))
      } else {
        // 2026-10-01：provider.stream 抛异常以前会直接冒出去（未捕获）——
        // 气泡永远空着、也没有任何提示，用户只能猜"是不是死了"。现在如实写进气泡。
        const msg = e instanceof Error ? e.message : String(e)
        setMessages(prev => prev.map(m => m.id === assistantId
          ? { ...m, content: m.content + `\n⚠️ 请求失败：${msg}` } : m))
      }
    } finally {
      setMessages(prev => prev.map(m => {
        if (m.id !== assistantId) return m
        // 正常收尾但一个字都没有 → 也必须说清楚，别留一个空气泡
        const empty = m.content.trim() === ''
        return {
          ...m,
          content: empty ? '（模型没有返回内容：可能是链路中断或本轮被取消）' : m.content,
          pending: false,
          // 已有真实 usage 就不覆盖（真实值优先）
          tokens: m.tokens && m.tokens.estimated === false
            ? m.tokens
            : { input: m.tokens?.input, output: estimateTokens(m.content), estimated: true },
        }
      }))
      abortRef.current = null
      setSending(false)
    }
  }

  /** 最后一条 assistant 消息的 id（工具活动挂在它下面） */
  const lastAssistantId = useMemo(
    () => [...messages].reverse().find(m => m.role === 'assistant')?.id ?? null,
    [messages])

  /** 输入过程中预览：这一问会不会触发"全工程检索"（只看当前文件里没有的标识符） */
  const previewTerms = useMemo(
    () => (p.fullCfg.vibeChat.projectSearch ? extractSearchTerms(input, p.fileContent) : []),
    [input, p.fileContent, p.fullCfg.vibeChat.projectSearch])

  /**
   * 本轮**真正会发出去**的文件区间（2026-10-01，R20）。
   *
   * 以前这一行提示用的是"预算之前"的切片，于是文件被预算裁成第 1–41 行时，
   * 提示仍然写着"附带第 1–1217 行"——**提示在撒谎**，用户因此以为文件发出去了。
   * 现在预览也走 `applyContextBudget`（与发送时同一函数），提示与实际一致。
   * 依赖里不含输入框内容：文件区间基本由"文件 + 光标 + 历史 + 预算"决定。
   */
  const attachActual = useMemo(() => {
    const vc = p.fullCfg.vibeChat
    const mode: IncludeFileMode = (!includeFile || vc.includeFileMode === 'off') ? 'off' : vc.includeFileMode
    const win = p.activeFile ? sliceFileForContext(p.fileContent, p.cursorLine, mode) : null
    if (!win) return null
    const b = applyContextBudget({
      systemTokens: estimateTokens(VIBE_SYSTEM_PROMPT),
      history: messages.slice(-p.cfg.historyLimit),
      userText: '',
      file: win,
      cursorLine: p.cursorLine,
      maxContextTokens: vc.maxContextTokens,
      historyKeepRounds: vc.historyKeepRounds,
    })
    return { range: b.file?.lineRange ?? null, dropped: !b.file, notices: b.notices }
  }, [includeFile, p.fullCfg.vibeChat, p.activeFile, p.fileContent, p.cursorLine, messages.length, p.cfg.historyLimit])

  /**
   * 本轮实际会附带什么（2026-10-01，R13）。
   * 与 send() 里用的是**同一个** `sliceFileForContext`，所以这条提示不会撒谎。
   * 目的：让"默认就是针对当前文件提问"这件事**看得见**，用户不必在问题里再报文件名。
   */
  const attach = useMemo(() => {
    const vc = p.fullCfg.vibeChat
    const mode: IncludeFileMode = (!includeFile || vc.includeFileMode === 'off') ? 'off' : vc.includeFileMode
    if (mode === 'off') return { on: false as const, noFile: false }
    const win = sliceFileForContext(p.fileContent, p.cursorLine, mode)
    if (!win) return { on: false as const, noFile: !p.activeFile }
    return { on: true as const, noFile: false, range: win.lineRange, truncated: win.truncated }
  }, [includeFile, p.fullCfg.vibeChat, p.activeFile, p.fileContent, p.cursorLine])

  const clearHistory = () => {
    if (confirm('确定清空当前工程的 Vibe Coding 对话历史？')) {
      setMessages([])
    }
  }

  /** 复制反馈：`{ 目标, 是否成功 }`，1.6 秒后自动消失 */
  const [copied, setCopied] = useState<{ key: string; ok: boolean } | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  /** 真实剪贴板依赖（回退路径用临时 textarea + execCommand，覆盖非安全上下文） */
  const clipboardDeps = (): ClipboardDeps => ({
    writeText: navigator.clipboard
      ? (t: string) => navigator.clipboard.writeText(t)
      : undefined,
    execCopy: (t: string) => {
      try {
        const ta = document.createElement('textarea')
        ta.value = t
        ta.setAttribute('readonly', '')
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        const ok = document.execCommand('copy')
        document.body.removeChild(ta)
        return ok
      } catch {
        return false
      }
    },
  })

  /** 一键复制（消息正文 / 代码块都用它）：成功与失败都要**看得见** */
  const copyToClipboard = async (key: string, text: string) => {
    const res = await copyText(text, clipboardDeps())
    setCopied({ key, ok: res.ok })
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => setCopied(null), 1600)
  }
  const copyLabel = (key: string) => (copied && copied.key === key
    ? (copied.ok ? '✓ 已复制' : '复制失败')
    : '复制')

  return (
    <div className="vibe-chat">
      {/* 全局状态开关：置顶于 Vibe Coding 窗口最上方（2026-09-26 自顶部状态栏迁入） */}
      {!p.collapsed && (
        <StatusBar
          cfg={p.fullCfg}
          onToggleSpeclens={p.onToggleSpeclens}
          onToggleTokenStats={p.onToggleTokenStats}
          onToggleGate={p.onToggleGate}
          onOpenGatePanel={p.onOpenGatePanel}
          gateSummary={p.gateSummary}
          onOpenNightPanel={p.onOpenNightPanel}
          onOpenConfig={p.onOpenConfig}
        />
      )}
      <div className="vibe-header">
        <button className="vibe-collapse" onClick={p.onToggleCollapsed} title={p.collapsed ? '展开' : '折叠'}>
          {p.collapsed ? '▶' : '▼'}
        </button>
        <b className="vibe-title">Vibe Coding</b>
        {provider.live ? (
          <span className="vibe-backend live" title="RTLCockpit 不单独配置模型，始终使用 DSH 当前模型">
            🟢 {provider.label}
            {provider.mode === 'in-process' && (
              <span className="vibe-mode" title="调用走宿主进程内 ctx.llm：无每轮冷启动，用量与缓存命中为实测值">进程内</span>
            )}
            {provider.mode === 'headless' && (
              <span className="vibe-mode headless" title="回落到 spawn dsh --profile rtl：每轮有进程冷启动，用量不可测">headless</span>
            )}
            {provider.warning && (
              <span className="vibe-warn" title={provider.warning}>⚠ 模型不一致</span>
            )}
          </span>
        ) : (
          <button className="vibe-backend offline" onClick={reconnectManually} disabled={connecting}
                  title={connecting ? '正在连接 DSH 当前模型…' : '未连接模型，点击立即重试'}>
            {connecting ? '🟡' : '⚪'} {connecting ? '正在连接…' : `${provider.label}（点击重连）`}
          </button>
        )}
        <span className="spacer" />
        <label className="vibe-toggle" title="默认开启：发送时附带当前文件（按上下文预算裁剪；关闭后本轮不带文件）">
          <input type="checkbox" checked={includeFile} onChange={e => setIncludeFile(e.target.checked)} />
          附带当前文件
        </label>
        <button className="mini-btn" onClick={clearHistory}>清空</button>
      </div>

      {!p.collapsed && (
        <div className="vibe-body">
          <div className="vibe-messages" ref={scrollRef}>
            {messages.length === 0 && (
              <div className="vibe-empty">
                和编程助手聊聊当前 RTL —— 例如让它解释模块、检查问题或生成修改建议。
                <div className="vibe-context-note">
                  {p.activeFile ? `当前文件：${p.activeFile}` : '暂无打开文件'}
                  {ctxBrief && <div className="vibe-ctx-brief">上轮上下文：{ctxBrief}</div>}
                </div>
              </div>
            )}
            {messages.map(m => (
              <div key={m.id} className={`vibe-msg ${m.role}`}>
                <span className="vibe-role">{m.role === 'user' ? '我' : 'AI'}</span>
                {/* 等待/生成中：必须**常驻可见且会动**，否则用户分不清"卡死"与"正在回复" */}
                {m.role === 'assistant' && m.pending && (
                  <span className="vibe-pending-badge" title="模型正在生成这一轮回复">
                    {m.content ? '生成中' : '等待模型'} {elapsed.toFixed(1)}s
                  </span>
                )}
                {/**
                  * 证据与验收（R46）：把这一轮工具调用里**能当独立证据**的那部分收集起来，
                  * 再去核对 AI 的结论性自述。⚠ 只有"检查/闸门"类工具算结构证据；
                  * 本仓目前没有仿真/综合/形式化工具链 → 那类结论一律判"未验证"（这正是论文要点）。
                  */}
                {p.fullCfg.enhancements.evidence.enabled && m.role === 'assistant' && !m.pending
                  && (() => {
                    const ev: EvidenceItem[] = toolLog
                      .filter(t => !t.running && !t.isError && /gate|闸门|check/i.test(t.name))
                      .map(t => ({ source: 'gate' as const, detail: `${t.name}：${t.preview.slice(0, 60)}`, supports: ['structure' as const] }))
                    const j = judgeReply(m.content, ev)
                    const label = judgementLabel(j)
                    if (!label) return null
                    return (
                      <span className={`vibe-evidence${j.overclaim ? ' warn' : ' ok'}`}
                            data-testid="vibe-evidence"
                            title={j.claims.map(c => `${c.verified ? '✓' : '⚠'} ${c.claim.kind}：${c.claim.phrase}`).join('\n')
                              + (j.overclaim ? '\n（提示：让 AI 真的跑一遍检查/仿真，或你自己核对后再采信）' : '')}>
                        {label}
                      </span>
                    )
                  })()}
                {p.fullCfg.enhancements.tokenStats.enabled && m.tokens && (
                  <span className="vibe-tokens"
                        title={m.tokens.estimated === false
                          ? `模型返回的真实用量${m.tokens.cacheRead ? `；前缀缓存命中 ${m.tokens.cacheRead}/${m.tokens.input}（${Math.round((m.tokens.cacheRead / (m.tokens.input || 1)) * 100)}%）` : ''}`
                          : '本地粗估（CJK≈1 token/字，其余≈1 token/4 字符）'}>
                    {m.role === 'user'
                      ? `↑${formatTokens(m.tokens.input ?? 0)}`
                      : `↓${formatTokens(m.tokens.output ?? 0)}`}
                    {m.tokens.estimated === false ? ' 实测' : ' 预估'}
                    {m.tokens.estimated === false && m.tokens.cacheRead
                      ? ` · 缓存 ${Math.round((m.tokens.cacheRead / (m.tokens.input || 1)) * 100)}%`
                      : ''}
                  </span>
                )}
                <div className="vibe-content">
                  {/* 工具活动（2026-10-01 原生工具）：让"AI 在自己翻文件"这件事看得见。
                      挂在最后一条 assistant 气泡里，按发生顺序列出：工具名 + 参数 + 结果摘要。 */}
                  {m.role === 'assistant' && toolLog.length > 0 && m.id === lastAssistantId && (
                    <div className="vibe-tool-log" data-testid="tool-log">
                      {toolLog.map((t, i) => (
                        <div key={i} className={`vibe-tool-row${t.isError ? ' err' : ''}`}>
                          <span className="vibe-tool-step">第{t.step}步</span>
                          <span className="vibe-tool-name">
                            {t.running ? '⏳' : t.isError ? '⚠️' : '🔧'} {t.name}
                          </span>
                          <span className="vibe-tool-args" title={t.args}>{t.args.slice(0, 100)}</span>
                          {!t.running && <span className="vibe-tool-preview" title={t.preview}>{t.preview.slice(0, 110)}</span>}
                        </div>
                      ))}
                    </div>
                  )}
                  {/* 还没有任何正文时的等待指示：三点脉冲 + 计时 + 一句状态。
                      以前这里是**空气泡**——用户完全看不出模型是死了还是在回复。 */}
                  {m.role === 'assistant' && m.pending && m.content === '' && (
                    <div className="vibe-thinking" role="status" aria-live="polite"
                         title="已发出请求，正在等模型返回第一个字">
                      <span className="vibe-dots" aria-hidden="true"><i /><i /><i /></span>
                      <span className="vibe-thinking-text">正在等待模型回复…</span>
                      <span className="vibe-thinking-sec">{elapsed.toFixed(1)}s</span>
                      {elapsed >= 15 && (
                        <span className="vibe-thinking-slow" title="等待超过 15 秒：模型可能较慢，或链路卡住">
                          （较久，仍在等待）
                        </span>
                      )}
                    </div>
                  )}
                  {toSegments(m.content).map((seg, i) => seg.type === 'text'
                    ? <span key={i} className="vibe-text">{seg.text}{m.pending && i === 0 ? '▍' : ''}</span>
                    : (
                      <div key={i} className="vibe-codeblock">
                        <div className="vibe-code-header">
                          <span>{seg.block.language}</span>
                          <span className="spacer" />
                          <button className="code-mini"
                                  data-testid={`copy-code-${i}`}
                                  title="复制这段代码"
                                  onClick={() => void copyToClipboard(`code:${m.id}:${i}`, seg.block.code)}>
                            {copyLabel(`code:${m.id}:${i}`)}
                          </button>
                          <button className="code-mini"
                                  title="提交为修改建议：代码区立即显示红绿 diff，可同意/不同意"
                                  onClick={() => p.onProposeChange(seg.block.code, 'replace')}>
                            替换当前文件
                          </button>
                          <button className="code-mini"
                                  title="作为追加修改建议：代码区立即显示红绿 diff，可同意/不同意"
                                  onClick={() => p.onProposeChange(seg.block.code, 'append')}>
                            追加
                          </button>
                        </div>
                        <pre>{seg.block.code}</pre>
                      </div>
                    ))}
                  {/* 复制按钮放在**正文下方**（2026-10-01，R35：用户要求"放在一段话的下方比较好"） */}
                  <div className="vibe-copy-row">
                    <button className={`vibe-copy${copied && copied.key === `msg:${m.id}` ? (copied.ok ? ' ok' : ' err') : ''}`}
                            data-testid={`copy-msg-${m.role}`}
                            title={m.role === 'user' ? '复制我这句话' : '复制这条回复（含代码块原文）'}
                            onClick={() => void copyToClipboard(`msg:${m.id}`, m.content)}>
                      {copyLabel(`msg:${m.id}`)}
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>

          <div className="vibe-quick">
            {QUICK_PROMPTS.map(q => (
              <button key={q} className="mini-btn" disabled={sending}
                      onClick={() => { setInput(q); taRef.current?.focus() }}>
                {q}
              </button>
            ))}
          </div>

          <div className="vibe-scope-wrap">
            <div className={`vibe-scope ${attach.on ? 'on' : 'off'}`}
                 title="这一行就是本轮会发给模型的文件上下文；与真正发送时用的是同一个切片函数">
              {attach.on
                ? (
                  <>
                    🎯 默认针对：<b>{p.activeFile}</b>
                    {p.cursorLine ? `（光标第 ${p.cursorLine} 行）` : ''}
                    {attachActual?.dropped
                      ? ' · ⚠ 文件过大，本轮**不带**文件内容'
                      : attachActual?.range
                        ? ` · 连带第 ${attachActual.range[0]}–${attachActual.range[1]} 行`
                        : attach.range ? ` · 连带第 ${attach.range[0]}–${attach.range[1]} 行` : ''}
                    {attachActual?.notices.length ? ' · 已裁剪' : ''}
                  </>
                )
                : attach.noFile
                  ? <>未打开文件 —— 本轮不带文件内容</>
                  : <>未附带文件 —— 勾选右上「附带当前文件」即可</>}
              <span className="vibe-scope-hint">
                {previewTerms.length > 0
                  ? `🔍 将全工程检索：${previewTerms.join('、')}`
                  : '直接问就行，不用说明是哪个文件；问别处的名字会自动搜整个工程'}
              </span>
            </div>
            {attachActual && attachActual.notices.length > 0 && (
              <div className="vibe-ctx-notice" data-testid="attach-notice"
                   title="上下文预算裁剪结果：这一行就是模型实际收到的内容范围">
                ⚠ {attachActual.notices.join('；')}
                {attachActual.range ? `（本轮实际只带了第 ${attachActual.range[0]}–${attachActual.range[1]} 行）` : ''}
                —— 可在配置页调高「上下文预算」
              </div>
            )}
            {lastSearch && (
              <div className="vibe-scope-search" title="上一轮实际执行的全工程检索（命中的文件与行号已附给模型）">
                🔍 {lastSearch.terms.length > 0 ? `已搜 ${lastSearch.terms.join('、')}` : '已附你点名的文件'}
                {' · '}
                {lastSearch.dropped
                  ? '检索结果因超出上下文预算被省略（可调高预算或改小附带粒度）'
                  : lastSearch.total > 0
                    ? `命中 ${lastSearch.total} 处 / ${lastSearch.files} 个文件${lastSearch.truncated ? '（已截断）' : ''}`
                    : '工程内无命中（可确认下名字拼写）'}
              </div>
            )}
          </div>

          <div className="vibe-input">
            <textarea
              ref={taRef}
              value={input}
              rows={2}
              placeholder={p.activeFile
                ? `针对 ${p.activeFile} 提问…（Enter 发送，Shift+Enter 换行）`
                : '描述你想做的修改…（Enter 发送，Shift+Enter 换行）'}
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void send()
                }
              }}
            />
            {sending && (
              <button className="mini-btn" data-testid="vibe-stop"
                      title="停止本轮（含正在进行的工具步骤）"
                      onClick={() => abortRef.current?.abort()}>停止</button>
            )}
            <button className="mini-btn primary" disabled={sending || !input.trim()} onClick={() => void send()}>
              {sending ? '生成中…' : '发送'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
