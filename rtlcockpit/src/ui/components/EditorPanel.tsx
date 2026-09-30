// Monaco 编辑面板（v1.0 §3.1：可编辑 + 光标位置事件，防抖 150ms）

import { useEffect, useRef } from 'react'
import { setupMonaco, languageOfFile, monaco } from '../monaco/setup'

interface Props {
  files: string[]
  activeFile: string
  content: string
  onSelectFile: (f: string) => void
  onChange: (f: string, content: string) => void
  onCursor: (f: string, line: number) => void
  reveal: { file: string; line: number; nonce: number } | null
}

export default function EditorPanel(p: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const modelsRef = useRef(new Map<string, monaco.editor.ITextModel>())
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const suppressChangeRef = useRef(false)
  const activeFileRef = useRef(p.activeFile)
  activeFileRef.current = p.activeFile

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

  return (
    <div className="editor-panel">
      <div className="file-tabs">
        {p.files.map(f => (
          <button key={f} className={f === p.activeFile ? 'file-tab active' : 'file-tab'}
                  onClick={() => p.onSelectFile(f)}>
            {f}
          </button>
        ))}
      </div>
      <div ref={hostRef} className="editor-host" />
    </div>
  )
}
