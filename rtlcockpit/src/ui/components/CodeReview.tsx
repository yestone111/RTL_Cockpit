// AI 代码修改审核（编辑器区域内嵌）
//
// 用 Monaco DiffEditor 的“内联（unified）”模式实时显示 AI 提出的修改：
//   新增行绿色背景、删除行红色背景；与普通编辑器同位置，无需刷新。
// 顶部审核条：新增/删除统计 + 同意修改 / 不同意修改。
//   同意   → 写入新内容，回到普通编辑器，无任何底色
//   不同意 → 保持原文，回到普通编辑器，无任何底色

import { useEffect, useMemo, useRef } from 'react'
import type { GateReport } from '../../core/gate'
import GateView from './GateView'
import { setupMonaco, languageOfFile, monaco } from '../monaco/setup'
import { diffLines } from '../../core/diff'

interface Props {
  file: string
  original: string
  proposed: string
  onApprove: () => void
  onReject: () => void
  /**
   * 结构闸门对**这份待审改动**的检查结果（R39）：
   * 闸门是"AI 输出前的一道约束" —— AI 给出改动 → 闸门先过一遍 → 你在这一屏就能看到它触犯了什么。
   * 未开启闸门时为 null（不显示这一节）。
   */
  gateReport?: GateReport | null
  /**
   * 闸门是否**拦住**这次采纳（严格模式 + 有 error 级问题）——
   * 按钮禁用并说明原因：这才是"闸门"的字面意义（R39）。
   */
  gateBlocksApprove?: boolean
}

export default function CodeReview(p: Props) {
  const hostRef = useRef<HTMLDivElement>(null)
  const diffEditorRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null)
  const originalModelRef = useRef<monaco.editor.ITextModel | null>(null)
  const modifiedModelRef = useRef<monaco.editor.ITextModel | null>(null)

  const { stats } = useMemo(
    () => diffLines(p.original, p.proposed),
    [p.original, p.proposed],
  )

  useEffect(() => {
    setupMonaco()
    if (!hostRef.current) return

    // 内联（非左右并排）diff：适配较窄的编辑列
    const diffEditor = monaco.editor.createDiffEditor(hostRef.current, {
      renderSideBySide: false,
      readOnly: true,
      automaticLayout: true,
      fontSize: 13,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      // 内联模式下删除/新增行默认即带红/绿背景；显式开启指示器
      renderIndicators: true,
      renderLineHighlight: 'none',
    })
    diffEditorRef.current = diffEditor

    const lang = languageOfFile(p.file)
    const originalModel = monaco.editor.createModel(p.original, lang)
    const modifiedModel = monaco.editor.createModel(p.proposed, lang)
    originalModelRef.current = originalModel
    modifiedModelRef.current = modifiedModel
    diffEditor.setModel({ original: originalModel, modified: modifiedModel })

    return () => {
      diffEditor.dispose()
      originalModel.dispose()
      modifiedModel.dispose()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="code-review">
      <div className="review-header">
        <b>AI 修改预览</b>
        <span className="review-file" title={p.file}>{p.file}</span>
        <span className="review-stat add">+{stats.added}</span>
        <span className="review-stat del">−{stats.removed}</span>
        <span className="spacer" />
        <button className="mini-btn reject"
                title="放弃修改，恢复原文件（无底色标注）"
                onClick={p.onReject}>
          不同意修改
        </button>
        <button className="mini-btn approve"
                data-testid="review-approve"
                disabled={p.gateBlocksApprove === true}
                title={p.gateBlocksApprove
                  ? `闸门拦住了：这份改动有 ${p.gateReport?.errors ?? 0} 个错误级问题（严格模式）。`
                    + '先让 AI 改、或手动改，也可以关掉「闸门严格模式」后再采纳'
                  : '采纳修改，写入文件（无底色标注）'}
                onClick={p.onApprove}>
          {p.gateBlocksApprove ? '闸门拦住（不可采纳）' : '同意修改'}
        </button>
      </div>
      <div ref={hostRef} className="review-host" />
      {/* 闸门 = "AI 输出前的一道约束"（R39）：这份待审改动触犯了哪些结构规则，在这里先看到 */}
      {p.gateReport && !p.gateReport.ok && (
        <div className="review-gate" data-testid="review-gate">
          <GateView
            compact
            report={p.gateReport}
            running={false}
            strict={false}
            fileCount={1}
            hasSdc={true}
            onRun={() => {}}
            onJump={() => {}}
          />
        </div>
      )}
    </div>
  )
}
