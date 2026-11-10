// Monaco 编辑面板（v1.0 §3.1：可编辑 + 光标位置事件，防抖 150ms）
//
// 保存（2026-10-01 新增）：编辑器改动**不再每次按键就写盘**，而是显式保存——
// 页签栏右侧有「💾 保存」按钮 + 状态文字（未保存 / 保存中 / 已保存 / 失败原因），
// 未保存的文件页签带 ● 标记；Ctrl/Cmd+S 与点按钮等价。
// 内置示例工程只读：按钮禁用并写明原因（旧实现是"静默不写盘"，用户只会觉得"保存不了"）。

import { useEffect, useRef, useState } from 'react'
import { setupMonaco, languageOfFile, monaco } from '../monaco/setup'
import {
  DEFINITION_HINT, listDefinitionLinks, type DefinitionLink, type DefinitionTarget,
} from '../../core/definition'

/** 保存状态（按钮旁的状态文字用它） */
export interface SaveStatus {
  kind: 'idle' | 'saving' | 'ok' | 'err'
  msg?: string
}

interface Props {
  activeFile: string
  content: string
  /** 切到某个文件（入历史） */
  onSelectFile: (f: string) => void
  /** 浏览历史里的上一个 / 下一个文件（2026-10-01，R28：取代多页签） */
  onPrevFile: () => void
  onNextFile: () => void
  canPrev: boolean
  canNext: boolean
  /** 历史位置（第几个 / 共几个），显示成 `3/12` */
  navPos: { index: number; total: number }
  /** 跳转到定义（例化模块 / `include 文件 / 信号声明）；纯解析在 core/definition.ts */
  resolveDefinition: (q: { file: string; line: number; token: string }) => DefinitionTarget[]
  /** 工程与文件内容（链接线索枚举用；两者都可能为空） */
  projectForLinks: unknown
  filesForLinks: Record<string, string>
  /**
   * 当前文件里**被条件编译禁用**的行区间（1 基闭区间；2026-10-16 define 筛选）。
   * 编辑器把这些行画灰 —— 与宏求值同源（core/preprocess.ts），不另算一套。
   */
  disabledRanges: readonly [number, number][]
  /**
   * 覆盖率行标记（P1 只读，2026-10-21）：命中=绿、未命中=红。
   * 只画"工程内文件能对上"的那些行（App 侧已按文件过滤），对不上就不画，避免错行。
   */
  coverageMarks: readonly { line: number; hits: number }[]
  /** 跳到某个文件的某一行（与框图跳转共用通路） */
  onReveal: (file: string, line: number) => void
  /** 最近打开的文件（按打开时间倒序） */
  recentFiles: string[]
  onChange: (f: string, content: string) => void
  onCursor: (f: string, line: number) => void
  reveal: { file: string; line: number; nonce: number } | null
  /** 有未保存改动的文件（页签上加 ●） */
  dirtyFiles: ReadonlySet<string>
  /** 未在页签里的未保存文件数（关掉页签后仍留着的改动，不能悄悄丢） */
  hiddenDirty: number
  /** 当前工程是否可写回磁盘（内置示例工程为只读） */
  writable: boolean
  /** 保存当前文件 */
  onSave: () => void
  /** 保存结果 */
  saveStatus: SaveStatus
}

/** model URI 里编码工程路径（跳转/链接线索都要据此反查"这是哪个文件"） */
const URI_SCHEME = 'inmemory://rtl/'
const uriOfFile = (file: string) => monaco.Uri.parse(`${URI_SCHEME}${encodeURIComponent(file)}`)
function fileOfUri(uri: monaco.Uri): string {
  const m = /^\/?(.*)$/.exec(uri.path)
  try { return decodeURIComponent(m?.[1] ?? '') } catch { return m?.[1] ?? '' }
}
/**
 * 链接线索（下划线 + "Ctrl+点击/F12 跳到 X" 提示）只能**全局注册一次**，
 * 所以回调走模块级 ref：编辑器实例变化时更新它即可。
 */
let linkLister: (file: string) => DefinitionLink[] = () => []
let linkProviderRegistered = false
function ensureLinkProvider(): void {
  if (linkProviderRegistered) return
  linkProviderRegistered = true
  monaco.languages.registerLinkProvider(['verilog', 'systemverilog', 'vhdl'], {
    provideLinks(model) {
      const links = linkLister(fileOfUri(model.uri)).map(l => ({
        range: new monaco.Range(l.startLine, l.startColumn, l.endLine, l.endColumn),
        tooltip: l.tooltip,
      }))
      return links.length > 0 ? { links } : { links: [] }
    },
  })
}

export default function EditorPanel(p: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const modelsRef = useRef(new Map<string, monaco.editor.ITextModel>())
  /** 条件编译禁用行的 decoration 集合（灰色） */
  const decoRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null)
  /** 覆盖率热图的 decoration 集合 */
  const covDecoRef = useRef<monaco.editor.IEditorDecorationsCollection | null>(null)
  // 链接线索的数据源（模块级 ref 让全局注册的 provider 能拿到最新工程数据）
  linkLister = (file: string) => listDefinitionLinksRef.current(file)
  /** 每个文件上次的视图状态（滚动 + 光标）：切回来还停在原来看的那一行（R28） */
  const viewStatesRef = useRef(new Map<string, monaco.editor.ICodeEditorViewState | null>())
  const lastFileRef = useRef<string>('')
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const suppressChangeRef = useRef(false)
  const activeFileRef = useRef(p.activeFile)
  activeFileRef.current = p.activeFile
  // Ctrl/Cmd+S：编辑器只初始化一次，用 ref 取最新的保存回调
  const saveRef = useRef(p.onSave)
  saveRef.current = p.onSave
  // 跳转定义同理：编辑器只创建一次，用 ref 拿最新的解析器与 reveal 回调
  const resolveDefRef = useRef(p.resolveDefinition)
  resolveDefRef.current = p.resolveDefinition
  const revealRef = useRef(p.onReveal)
  revealRef.current = p.onReveal
  // 链接线索：只枚举本文件（例化 / include / 信号声明），供悬停下划线用
  const listDefinitionLinksRef = useRef<(file: string) => DefinitionLink[]>((file) =>
    listDefinitionLinks({ project: p.projectForLinks as never, files: p.filesForLinks, file }))
  listDefinitionLinksRef.current = (file) =>
    listDefinitionLinks({ project: p.projectForLinks as never, files: p.filesForLinks, file })
  // 「🕘 最近」下拉
  const recentRef = useRef<HTMLDivElement>(null)
  const [recentOpen, setRecentOpen] = useState(false)

  // 点空白处收下拉
  useEffect(() => {
    if (!recentOpen) return
    const onDown = (e: MouseEvent) => {
      if (!recentRef.current?.contains(e.target as Node)) setRecentOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [recentOpen])

  // 初始化编辑器
  useEffect(() => {
    setupMonaco()
    if (!hostRef.current) return
    const ed = monaco.editor.create(hostRef.current, {
      automaticLayout: true,
      fontSize: 13,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      renderWhitespace: 'none',
      // 让 Monaco 把"可跳转的位置"渲染成链接（悬停下划线 + Ctrl+点击 提示）
      links: true,
    })
    editorRef.current = ed
    // 条件编译禁用行的灰色标记（整行底色 + 文本变灰）
    decoRef.current = ed.createDecorationsCollection([])
    covDecoRef.current = ed.createDecorationsCollection([])
    ensureLinkProvider()

    // Ctrl/Cmd+S → 保存当前文件（浏览器默认的"保存网页"由 App 里的全局监听拦掉）
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveRef.current())

    /**
     * 跳转到定义（2026-10-01，R30）：把光标处的词交给 core/definition.ts 解析，
     * 命中就切文件 + 落到目标行（走 App 既有的 reveal 通路）。
     * 用 F12 与 Ctrl/Cmd+点击两种触发方式（对齐常见 IDE 手感）。
     */
    const jumpToDefinition = (position: monaco.Position | null) => {
      const cur = editorRef.current
      const model = cur?.getModel()
      if (!cur || !model || !position) return
      /**
       * 取光标处的词。两个真实场景要照顾（都实测踩到）：
       *  · 用查找框跳过去时 Monaco 会**选中**匹配串，而 `getPosition()` 给的是选区**末尾**
       *    （`w_mid[0]` 的末尾是 `]` 之后）→ 取不到词。有选区时按选区**起点**取（IDE 习惯）；
       *  · 光标停在词**后面**（词尾）时，回退一个字符再取。
       */
      const sel = cur.getSelection()
      const wordPos = sel && !sel.isEmpty() ? sel.getStartPosition() : position
      const token = model.getWordAtPosition(wordPos)?.word
        ?? (wordPos.column > 1
          ? model.getWordAtPosition(new monaco.Position(wordPos.lineNumber, wordPos.column - 1))?.word
          : undefined)
        ?? ''
      if (!token) return
      const targets = resolveDefRef.current({
        file: fileOfUri(model.uri), line: position.lineNumber, token,
      })
      const t = targets[0]
      if (!t) return
      revealRef.current(t.file, t.line)
    }
    ed.addAction({
      id: 'rtlcockpit.gotoDefinition',
      label: '跳转到定义（实例 / include / 信号）',
      keybindings: [monaco.KeyCode.F12],
      run: () => jumpToDefinition(editorRef.current?.getPosition() ?? null),
    })
    ed.onMouseDown(e => {
      if (!(e.event.ctrlKey || e.event.metaKey)) return
      const pos = e.target.position
      if (!pos) return
      e.event.preventDefault()
      jumpToDefinition(pos)
    })

    ed.onDidChangeCursorPosition(e => {
      if (debounceRef.current) clearTimeout(debounceRef.current)
      debounceRef.current = setTimeout(() => {
        p.onCursor(activeFileRef.current, e.position.lineNumber)
      }, 150) // 防抖 150ms（v1.0 §10）
    })
    ed.onDidChangeModelContent(() => {
      if (suppressChangeRef.current) return
      const model = ed.getModel()
      if (model) p.onChange(activeFileRef.current, model.getValue())
    })
    return () => { ed.dispose() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 切换文件：按文件缓存 model，并**按文件保存/恢复视图状态**（滚动位置、光标）
  useEffect(() => {
    const ed = editorRef.current
    if (!ed || !p.activeFile) return
    // 先把"要离开的这个文件"的视图状态存下来（必须在 setModel 之前）
    const leaving = lastFileRef.current
    if (leaving && leaving !== p.activeFile) {
      viewStatesRef.current.set(leaving, ed.saveViewState())
    }
    lastFileRef.current = p.activeFile
    let model = modelsRef.current.get(p.activeFile)
    if (!model) {
      model = monaco.editor.createModel(p.content, languageOfFile(p.activeFile), uriOfFile(p.activeFile))
      modelsRef.current.set(p.activeFile, model)
    }
    if (ed.getModel() !== model) ed.setModel(model)
    // 恢复该文件上次的滚动/光标位置；第一次打开则回到第 1 行
    const vs = viewStatesRef.current.get(p.activeFile)
    if (vs) ed.restoreViewState(vs)
    else ed.setPosition({ lineNumber: 1, column: 1 })
    // 点击文件/模块页签后，立即把新 model 的光标位置通知框图；
    // 不能继续沿用上一个文件的 cursor，否则右侧会停留在旧模块。
    p.onCursor(p.activeFile, ed.getPosition()?.lineNumber ?? 1)
    // 外部内容变化（如 SpecLens 注入）时同步
    if (model.getValue() !== p.content) {
      suppressChangeRef.current = true
      model.setValue(p.content)
      suppressChangeRef.current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.activeFile])

  // 条件编译禁用行 → 灰色（2026-10-16 define 筛选）
  useEffect(() => {
    const coll = decoRef.current
    if (!coll) return
    const decos = p.disabledRanges.map(([a, b]) => ({
      range: new monaco.Range(a, 1, b, 1),
      options: {
        isWholeLine: true,
        className: 'rtl-def-disabled-line',
        inlineClassName: 'rtl-def-disabled-text',
        hoverMessage: { value: '这段代码在当前 define 设置下**不会编译**（被 `` `ifdef ``/`` `else `` 排除）' },
      },
    }))
    coll.set(decos)
  }, [p.activeFile, p.disabledRanges])

  // 覆盖率热图（命中绿 / 未命中红）
  useEffect(() => {
    const coll = covDecoRef.current
    if (!coll) return
    coll.set(p.coverageMarks.map(m => ({
      range: new monaco.Range(m.line, 1, m.line, 1),
      options: {
        isWholeLine: true,
        className: m.hits > 0 ? 'rtl-cov-hit' : 'rtl-cov-miss',
        hoverMessage: { value: m.hits > 0 ? `覆盖率：命中 ${m.hits} 次` : '覆盖率：这一行从未执行（未被仿真覆盖）' },
      },
    })))
  }, [p.activeFile, p.coverageMarks])

  // 外部内容同步（编辑自己触发的除外：Monaco 已是源头）
  useEffect(() => {
    const model = modelsRef.current.get(p.activeFile)
    if (model && model.getValue() !== p.content) {
      suppressChangeRef.current = true
      model.setValue(p.content)
      suppressChangeRef.current = false
    }
  }, [p.content, p.activeFile])

  // 跳转源码（点击框图节点 / 找到我）
  useEffect(() => {
    const ed = editorRef.current
    if (!ed || !p.reveal) return
    if (p.reveal.file !== p.activeFile) p.onSelectFile(p.reveal.file)
    setTimeout(() => {
      ed.revealLineInCenter(p.reveal!.line)
      ed.setPosition({ lineNumber: p.reveal!.line, column: 1 })
      ed.focus()
    }, 50)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.reveal?.nonce])

  const dirtyActive = p.dirtyFiles.has(p.activeFile)
  // 状态文字优先级：只读说明 > 保存中 > 失败 > 已保存 > 未保存
  const status: { text: string; cls: string; hint: string } | null =
    !p.writable
      ? {
          text: dirtyActive ? '示例工程只读 · 改动不会落盘' : '示例工程只读',
          cls: 'ro',
          hint: '内置示例工程不可写盘；点左侧「📂 打开」载入你自己的工程（绝对路径）后即可保存',
        }
      : p.saveStatus.kind === 'saving'
        ? { text: '保存中…', cls: 'saving', hint: '正在写回磁盘' }
        : p.saveStatus.kind === 'err'
          ? { text: `保存失败：${p.saveStatus.msg ?? ''}`, cls: 'err', hint: p.saveStatus.msg ?? '' }
          : dirtyActive
            ? { text: '有未保存改动', cls: 'dirty', hint: '按 Ctrl/Cmd+S 或点右侧「保存」写回磁盘' }
            : p.saveStatus.kind === 'ok'
              ? { text: '已保存', cls: 'ok', hint: p.saveStatus.msg ?? '已写回磁盘' }
              : null

  return (
    <div className="editor-panel">
      {/* 多页签已去掉（2026-10-01，R28）：改成「◀ 上一个 / 下一个 ▶」在浏览历史里前后走 */}
      <div className="file-tabs-row">
        <div className="file-nav">
          <button className="mini-btn" data-testid="file-prev"
                  disabled={!p.canPrev}
                  title="上一个浏览过的文件（按浏览历史回退）"
                  onClick={p.onPrevFile}>◀ 上一个</button>
          <button className="mini-btn" data-testid="file-next"
                  disabled={!p.canNext}
                  title="下一个浏览过的文件（按浏览历史前进）"
                  onClick={p.onNextFile}>下一个 ▶</button>
          <span className="file-nav-current" data-testid="file-current"
                title={p.activeFile || '（没有打开文件）'}>
            {p.activeFile
              ? <>{p.activeFile}{p.dirtyFiles.has(p.activeFile) && <span className="dirty-dot">●</span>}</>
              : <span className="file-tabs-empty">没有打开文件 —— 在左侧文件树点一个文件</span>}
          </span>
          {p.navPos.total > 1 && (
            <span className="file-nav-pos" title="浏览历史里的位置">
              {p.navPos.index}/{p.navPos.total}
            </span>
          )}
          <span className="file-nav-hint" data-testid="def-hint" title={DEFINITION_HINT}>
            F12 跳定义
          </span>
        </div>
        <div className="file-tabs-actions">
          {p.hiddenDirty > 0 && (
            <span className="save-status dirty"
                  title="这些文件有未保存改动（改动仍在内存里）；点「🕘 最近」或左侧文件树找回来继续保存">
              另有 {p.hiddenDirty} 个未保存
            </span>
          )}
          <div className="recent-menu" ref={recentRef}>
            <button className="mini-btn" aria-expanded={recentOpen}
                    title="最近打开的文件（按打开时间倒序）"
                    onClick={() => setRecentOpen(v => !v)}>🕘 最近</button>
            {recentOpen && (
              <div className="recent-list">
                {p.recentFiles.length === 0
                  ? <div className="recent-empty">还没有打开过文件</div>
                  : p.recentFiles.map(f => (
                      <button key={f} className="recent-item" title={f}
                              onClick={() => { setRecentOpen(false); p.onSelectFile(f) }}>
                        {p.dirtyFiles.has(f) && <span className="dirty-dot">●</span>}
                        <span className="recent-item-name">{f}</span>
                      </button>
                    ))}
              </div>
            )}
          </div>
          {status && <span className={`save-status ${status.cls}`} title={status.hint}>{status.text}</span>}
          <button className="mini-btn primary save-btn"
                  disabled={!p.writable || !dirtyActive || p.saveStatus.kind === 'saving'}
                  title={!p.writable
                    ? '内置示例工程只读；点左侧「📂 打开」载入你自己的工程后可保存到磁盘'
                    : dirtyActive
                      ? '保存到磁盘（Ctrl/Cmd+S）'
                      : '当前文件没有未保存的改动'}
                  onClick={() => p.onSave()}>
            {p.saveStatus.kind === 'saving' ? '保存中…' : '💾 保存'}
          </button>
        </div>
      </div>
      <div ref={hostRef} className="editor-host" />
      {!p.activeFile && (
        <div className="editor-empty">
          <div className="editor-empty-title">没有打开的文件</div>
          <div className="editor-empty-hint">
            在左侧文件树点一个文件，或用右上角「🕘 最近」回到刚看过的代码
          </div>
        </div>
      )}
    </div>
  )
}
