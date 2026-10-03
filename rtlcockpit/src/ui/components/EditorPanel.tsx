// Monaco 编辑面板（v1.0 §3.1：可编辑 + 光标位置事件，防抖 150ms）
//
// 保存（2026-10-01 新增）：编辑器改动**不再每次按键就写盘**，而是显式保存——
// 页签栏右侧有「💾 保存」按钮 + 状态文字（未保存 / 保存中 / 已保存 / 失败原因），
// 未保存的文件页签带 ● 标记；Ctrl/Cmd+S 与点按钮等价。
// 内置示例工程只读：按钮禁用并写明原因（旧实现是"静默不写盘"，用户只会觉得"保存不了"）。

import { useEffect, useRef, useState } from 'react'
import { setupMonaco, languageOfFile, monaco } from '../monaco/setup'

/** 保存状态（按钮旁的状态文字用它） */
export interface SaveStatus {
  kind: 'idle' | 'saving' | 'ok' | 'err'
  msg?: string
}

interface Props {
  /** 打开的页签（**不是**工程全部文件——那正是"页签太多找不到"的根因） */
  files: string[]
  activeFile: string
  content: string
  onSelectFile: (f: string) => void
  /** 关闭页签（内容与未保存标记都保留，重新打开可继续保存） */
  onCloseFile: (f: string) => void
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

export default function EditorPanel(p: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const modelsRef = useRef(new Map<string, monaco.editor.ITextModel>())
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const suppressChangeRef = useRef(false)
  const activeFileRef = useRef(p.activeFile)
  activeFileRef.current = p.activeFile
  // Ctrl/Cmd+S：编辑器只初始化一次，用 ref 取最新的保存回调
  const saveRef = useRef(p.onSave)
  saveRef.current = p.onSave
  // 「🕘 最近」下拉
  const tabsBarRef = useRef<HTMLDivElement>(null)
  const recentRef = useRef<HTMLDivElement>(null)
  const [recentOpen, setRecentOpen] = useState(false)

  // 当前页签必须可见：从框图/「找到我」跳到某个文件时，它的页签往往在滚动区外
  // ——用户"找不到最近点开的代码"的直接原因。这里只滚页签容器，不动页面。
  useEffect(() => {
    const box = tabsBarRef.current
    const cur = box?.querySelector<HTMLElement>('.file-tab-wrap.active')
    if (!box || !cur) return
    if (cur.offsetLeft < box.scrollLeft) box.scrollLeft = cur.offsetLeft
    else if (cur.offsetLeft + cur.offsetWidth > box.scrollLeft + box.clientWidth) {
      box.scrollLeft = cur.offsetLeft + cur.offsetWidth - box.clientWidth
    }
  }, [p.activeFile, p.files.length])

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
    })
    editorRef.current = ed

    // Ctrl/Cmd+S → 保存当前文件（浏览器默认的"保存网页"由 App 里的全局监听拦掉）
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => saveRef.current())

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

  // 切换文件：按文件缓存 model
  useEffect(() => {
    const ed = editorRef.current
    if (!ed || !p.activeFile) return
    let model = modelsRef.current.get(p.activeFile)
    if (!model) {
      model = monaco.editor.createModel(p.content, languageOfFile(p.activeFile))
      modelsRef.current.set(p.activeFile, model)
    }
    if (ed.getModel() !== model) ed.setModel(model)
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
      {/* 页签可以横向滚动，但保存/最近/状态**钉在右侧**不跟着滚（文件多时也够得着） */}
      <div className="file-tabs-row">
        <div className="file-tabs" ref={tabsBarRef}>
          {p.files.map(f => {
            const dirty = p.dirtyFiles.has(f)
            const active = f === p.activeFile
            return (
              <span key={f} className={active ? 'file-tab-wrap active' : 'file-tab-wrap'}>
                <button className="file-tab" onClick={() => p.onSelectFile(f)}
                        title={dirty ? `${f}（有未保存改动）` : f}>
                  {f}{dirty && <span className="dirty-dot">●</span>}
                </button>
                <button className="file-tab-close" aria-label={`关闭 ${f}`}
                        title={dirty
                          ? '关闭页签（未保存的改动仍在内存里，重新打开可继续保存）'
                          : '关闭页签'}
                        onClick={e => { e.stopPropagation(); p.onCloseFile(f) }}>✕</button>
              </span>
            )
          })}
          {p.files.length === 0 && (
            <span className="file-tabs-empty">没有打开的页签 —— 在左侧文件树点一个文件</span>
          )}
        </div>
        <div className="file-tabs-actions">
          {p.hiddenDirty > 0 && (
            <span className="save-status dirty"
                  title="这些文件有未保存改动但页签已关闭；点「🕘 最近」可以找回来继续保存">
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
