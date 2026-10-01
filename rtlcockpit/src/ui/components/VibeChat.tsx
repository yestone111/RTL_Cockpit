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
  cursorLine?: number
  collapsed: boolean
  onToggleCollapsed: () => void
  /** AI 代码提交为待审修改：代码区立即显示红绿 diff，可同意/不同意 */
  onProposeChange: (code: string, mode: 'replace' | 'append') => void
  onToggleSpeclens: () => void
  onToggleTokenStats: () => void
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
  }, [messages])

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
    const budget = applyContextBudget({
      systemTokens: estimateTokens(VIBE_SYSTEM_PROMPT),
      history,
      userText: text,
      file: fileWindow,
      maxContextTokens: vc.maxContextTokens,
      historyKeepRounds: vc.historyKeepRounds,
    })
    setCtxNotices(budget.notices)
    const req = {
      history: budget.history,
      message: text,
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
      setCtxBrief(`${filePart} · 历史 ${req.history.length} 条 · 预估 ${formatTokens(inputTokens)} tokens`)
    }

    try {
      for await (const chunk of provider.stream(req)) {
        if (chunk.type === 'delta') {
          setMessages(prev => prev.map(m =>
            m.id === assistantId ? { ...m, content: m.content + chunk.text } : m))
        } else if (chunk.type === 'usage') {
          // 真实用量（含缓存命中）—— 覆盖此前的本地粗估
          const u = chunk.usage
          setMessages(prev => prev.map(m => m.id === assistantId
            ? { ...m, tokens: { input: u.inputTokens, output: u.outputTokens, cacheRead: u.cacheReadTokens, estimated: false } }
            : m))
        } else if (chunk.type === 'done') {
          // replayState 必须存下来并在下一轮原样回传（见 P1 设计稿 §5.6）
          if (chunk.meta) {
            setMessages(prev => prev.map(m => m.id === assistantId ? { ...m, meta: chunk.meta } : m))
          }
        } else if (chunk.type === 'error') {
          setMessages(prev => prev.map(m =>
            m.id === assistantId ? { ...m, content: m.content + `\n⚠️ ${chunk.message}` } : m))
        }
      }
    } finally {
      setMessages(prev => prev.map(m => m.id === assistantId
        ? {
          ...m,
          pending: false,
          // 已有真实 usage 就不覆盖（真实值优先）
          tokens: m.tokens && m.tokens.estimated === false
            ? m.tokens
            : { input: m.tokens?.input, output: estimateTokens(m.content), estimated: true },
        }
        : m))
      setSending(false)
    }
  }

  const clearHistory = () => {
    if (confirm('确定清空当前工程的 Vibe Coding 对话历史？')) {
      setMessages([])
    }
  }

  const copyCode = (code: string) => {
    void navigator.clipboard?.writeText(code)
  }

  return (
    <div className="vibe-chat">
      {/* 全局状态开关：置顶于 Vibe Coding 窗口最上方（2026-09-26 自顶部状态栏迁入） */}
      {!p.collapsed && (
        <StatusBar
          cfg={p.fullCfg}
          onToggleSpeclens={p.onToggleSpeclens}
          onToggleTokenStats={p.onToggleTokenStats}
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
        <label className="vibe-toggle" title="发送时附带当前文件完整内容">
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
                  {ctxNotices.length > 0 && (
                    <div className="vibe-ctx-notice" title="上下文预算裁剪结果（P1：避免整文件 + 全量历史导致成本线性上涨）">
                      ⚠ 已裁剪：{ctxNotices.join('；')}
                    </div>
                  )}
                </div>
              </div>
            )}
            {messages.map(m => (
              <div key={m.id} className={`vibe-msg ${m.role}`}>
                <span className="vibe-role">{m.role === 'user' ? '我' : 'AI'}</span>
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
                  {toSegments(m.content).map((seg, i) => seg.type === 'text'
                    ? <span key={i} className="vibe-text">{seg.text}{m.pending && i === 0 ? '▍' : ''}</span>
                    : (
                      <div key={i} className="vibe-codeblock">
                        <div className="vibe-code-header">
                          <span>{seg.block.language}</span>
                          <span className="spacer" />
                          <button className="code-mini" onClick={() => copyCode(seg.block.code)}>复制</button>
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

          <div className="vibe-input">
            <textarea
              ref={taRef}
              value={input}
              rows={2}
              placeholder="描述你想做的修改…（Enter 发送，Shift+Enter 换行）"
              onChange={e => setInput(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  void send()
                }
              }}
            />
            <button className="mini-btn primary" disabled={sending || !input.trim()} onClick={() => void send()}>
              {sending ? '生成中…' : '发送'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
