// 模块详情面板（图区右侧抽屉）
// 内容：模块功能描述、时钟域信息、功能复杂度、generate 结构、信号清单。
// （2026-10-01 按用户反馈移除「内部逻辑」区块：逐条逻辑与框图里的平行四边形逻辑节点重复，
//   放在抽屉里既占地方又没人看。纯逻辑归纳仍在——框图的"内部"视图靠它画平行四边形，
//   复杂度评分与功能描述也仍然用它，只是不再在详情面板里逐条列。）
// 点击信号：并排弹出两窗 ——
//   左：该信号在本文件中的全部完整相关语句（代码高亮）；
//   右：该信号的流向图（来源 → 本模块信号 → 去向，含途经实例）。
//   两窗共用一次关闭（任一 ✕ / 点遮罩 / Esc 都同时关闭）。
// 描述/复杂度/流向均为结构启发式结果，固定标注“粗略”；后续可由 DSH 当前模型增强。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ComplexityInfo } from '../../core/complexity'
import type { ModuleDescription } from '../../core/describe'
import type { DomainInfo } from '../../core/clock'
import {
  applyStatementEdits, locateStatement, splitBySignal,
  type SignalDef, type SignalLookup, type SignalSnippet, type StatementSpan,
} from '../../core/signalIndex'
import { analyzeSignalFlow, emptySignalFlow, type SignalFlow } from '../../core/signalFlow'
import type { GenerateFrame, ModuleInfo } from '../../core/types'
import SignalFlowView from './SignalFlowView'
import { FsmDiagram } from './FsmDiagram'
import { detectFsms, fsmForSignal, type FsmModel } from '../../core/fsm'

interface TargetRef { moduleName: string; file: string; pathId?: string }

interface Props {
  target: TargetRef
  complexity: ComplexityInfo
  description: ModuleDescription
  signalIndex: SignalLookup
  domain: DomainInfo | null
  /** 目标模块定义（信号流向分析用） */
  mod: ModuleInfo
  /** 目标模块所在文件全文（信号流向分析用） */
  source: string
  /** 按模块名查定义（判定实例端口方向；黑盒返回 undefined） */
  lookupModule: (moduleName: string) => ModuleInfo | undefined
  /** 当前工程是否可写回（示例工程只读 → 弹窗内不可编辑） */
  editable: boolean
  /** AI 生成的模块功能描述（没有 = 还没分析过；过时 = 源码变了） */
  funcEntry?: { text: string; at: number; model?: string; digest: string }
  /** 该条分析是否过时（模块源码已变） */
  funcStale?: boolean
  /** 是否有分析正在进行（按钮禁用） */
  funcRunning?: boolean
  /** 只分析**当前模块**（详情页里的按钮） */
  onAnalyzeModule?: () => void
  /** 打开「接口时序」浮层（静态推导的示意波形；常驻入口，不需要开关） */
  onShowPortTiming?: () => void
  /** 跳到源码某一行（状态机图的"证据行号"用；App 复用 reveal 通路） */
  onRevealLine?: (line: number) => void
  /** 打开状态机大窗口（R59） */
  onOpenFsm?: (fsm: FsmModel, highlight: string[], reason: string) => void
  /** 保存整份文件新内容（由 App 写回磁盘/状态） */
  onSaveSource: (newSource: string) => Promise<void>
  onClose: () => void
  onViewInOverview: () => void
}

function ComplexityBadge(props: { level: ComplexityInfo['level']; label: string }) {
  return <span className={`detail-badge ${props.level}`}>{props.label}复杂度</span>
}

const ORIGIN_LABEL: Record<SignalDef['origin'], string> = {
  input: '输入', output: '输出', inout: '双向', internal: '内部',
}

/**
 * 渲染一条（可能多行的）相关语句：
 * - 信号名整词出现处用 <mark> 醒目标出；
 * - 命中信号名的整行加柔和底色 + 左侧色条，更突出。
 */
function HighlightedSnippet(props: { text: string; name: string }) {
  // 去掉单个结尾换行，避免末尾多出一个空行
  const body = props.text.endsWith('\n') ? props.text.slice(0, -1) : props.text
  return (
    <pre className="signal-snippet-code">
      {body.split('\n').map((line, li) => {
        const parts = splitBySignal(line, props.name)
        const lineHit = parts.some(pt => pt.hit)
        return (
          <div key={li} className={lineHit ? 'sig-hit-line' : undefined}>
            {line === ''
              ? ' '
              : parts.map((pt, pi) => pt.hit
                  ? <mark key={pi} className="sig-hit-token">{pt.text}</mark>
                  : <span key={pi}>{pt.text}</span>)}
          </div>
        )
      })}
    </pre>
  )
}

/**
 * 信号双窗：左侧“相关语句”，右侧“信号流向”。
 * 两窗共用一次关闭（任一 ✕ / 点遮罩 / Esc 都同时关闭）。
 *
 * 左窗滚动条设计（均常驻）：
 * - 纵向滚动条：内容区右侧，overflow-y: scroll；
 * - 横向滚动条：独立固定在弹窗最底部的一条（overflow-x: scroll），
 *   不再随内容沉底，通过 JS 与内容区的 scrollLeft 双向同步，随时可拖。
 */
function SignalPopup(props: {
  signal: SignalDef
  snippets: SignalSnippet[]
  flow: SignalFlow
  mod: ModuleInfo
  source: string
  editable: boolean
  onSaveSource: (newSource: string) => Promise<void>
  onClose: () => void
  /** 流向图里能否点节点切到另一个信号（本模块信号清单判定） */
  canPick: (label: string) => boolean
  /** 点流向图节点 / 明细行 → 以该信号为基准重开两窗 */
  onPick: (name: string) => void
  /** 该模块里的状态机（外层已算好；空数组 = 没认出） */
  moduleFsms: FsmModel[]
  /** 当前信号与状态机的关系 */
  fsmInfo: { fsm: FsmModel | null; reason: string; statesTouched: string[] }
  /** 跳到源码某行（状态机图的证据行号） */
  onRevealLine?: (line: number) => void
  /** 打开**状态机大窗口**（R59：流向窗地方太小 → 独立置顶大窗） */
  onOpenFsm?: (fsm: FsmModel, highlight: string[], reason: string) => void
}) {
  const { signal, snippets, flow, mod, source, editable } = props

  // 编辑态：drafts 按语句序号保存草稿文本
  const [editing, setEditing] = useState(false)
  const [drafts, setDrafts] = useState<Record<number, string>>({})
  const [saveMsg, setSaveMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  // 切换信号 → 丢弃草稿
  useEffect(() => { setEditing(false); setDrafts({}); setSaveMsg(null) }, [signal.name])

  const dirtyCount = snippets.filter((sn, i) => drafts[i] !== undefined && drafts[i] !== sn.text).length

  /** 保存：把改动过的语句按原文位置写回整份文件（等真实写盘结果，失败要如实报） */
  const doSave = async () => {
    const edits: { span: StatementSpan; text: string }[] = []
    const missed: number[] = []
    snippets.forEach((sn, i) => {
      const draft = drafts[i]
      if (draft === undefined || draft === sn.text) return
      const span = locateStatement(source, mod, sn.line, sn.text)
      if (!span) { missed.push(sn.line); return }
      edits.push({ span, text: draft })
    })
    if (edits.length === 0) {
      setSaveMsg({
        kind: 'err',
        text: missed.length > 0
          ? `无法在原文中定位第 ${missed.join('、')} 行，未保存`
          : '没有检测到改动',
      })
      return
    }
    const suffix = missed.length > 0 ? `（另有 ${missed.length} 处未定位，已跳过）` : ''
    setSaveMsg({ kind: 'ok', text: `正在保存 ${edits.length} 处…` })
    try {
      await props.onSaveSource(applyStatementEdits(source, edits))
    } catch (e) {
      // 2026-10-01：以前这里同步返回后直接宣告"已保存"，写盘失败也会谎报成功
      setSaveMsg({ kind: 'err', text: `写盘失败：${e instanceof Error ? e.message : String(e)}${suffix}` })
      return
    }
    setDrafts({})
    setEditing(false)
    setSaveMsg({ kind: 'ok', text: `已保存 ${edits.length} 处${suffix}` })
  }

  // Esc：编辑中先取消编辑；否则与 ✕ 一样关掉两窗
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (editing) { setEditing(false); setDrafts({}) } else props.onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [editing, props])

  const bodyRef = useRef<HTMLDivElement>(null)   // 纵向滚动容器（内容）
  const barRef = useRef<HTMLDivElement>(null)    // 底部固定横向滚动条
  const padRef = useRef<HTMLDivElement>(null)    // 横向滚动条的撑宽垫片
  const syncing = useRef(false)

  useEffect(() => {
    const body = bodyRef.current
    const bar = barRef.current
    const pad = padRef.current
    if (!body || !bar || !pad) return

    // 2026-10-01：切换信号（点流向图节点）时内容整体换了一茬，
    // 必须①重算横向垫片宽度（ResizeObserver 只看容器尺寸，内容变化不触发），
    // ②把两个方向都滚回起点，否则新信号是接着上一个信号的滚动位置显示的。
    body.scrollTop = 0
    body.scrollLeft = 0
    bar.scrollLeft = 0

    // 垫片宽度 = 内容实际宽度（含超出部分）
    const syncWidth = () => { pad.style.width = `${body.scrollWidth}px` }
    syncWidth()
    const t1 = setTimeout(syncWidth, 60)   // 字体加载等兜底
    const t2 = setTimeout(syncWidth, 300)
    const ro = new ResizeObserver(syncWidth)
    ro.observe(body)

    // 底部横条 → 内容横向滚动
    const onBarScroll = () => {
      if (syncing.current) return
      syncing.current = true
      body.scrollLeft = bar.scrollLeft
      syncing.current = false
    }
    // 内容横向位置变化（如触控板）→ 回同步到底条
    const onBodyScroll = () => {
      if (syncing.current) return
      syncing.current = true
      bar.scrollLeft = body.scrollLeft
      syncing.current = false
    }
    bar.addEventListener('scroll', onBarScroll)
    body.addEventListener('scroll', onBodyScroll)

    return () => {
      clearTimeout(t1); clearTimeout(t2)
      ro.disconnect()
      bar.removeEventListener('scroll', onBarScroll)
      body.removeEventListener('scroll', onBodyScroll)
    }
  }, [signal.name, snippets.length])

  return createPortal(
    <div className="signal-popup-mask" onClick={props.onClose}>
      <div className="signal-duo" onClick={e => e.stopPropagation()}>

        {/* ---------- 左窗：相关语句 ---------- */}
        <div className="signal-popup signal-popup-code">
          <div className="signal-popup-header">
            <b>{signal.name}</b>
            <span className="signal-popup-origin">{ORIGIN_LABEL[signal.origin]}</span>
            {signal.typeText && <code className="signal-popup-type">{signal.typeText}</code>}
            <span className="spacer" />
            <span className="signal-popup-count">相关语句 {snippets.length} 处</span>

            {editing ? (
              <>
                {dirtyCount > 0 && <span className="signal-edit-badge">已改 {dirtyCount} 处</span>}
                <button className="mini-btn primary" title="写回源文件" onClick={() => { void doSave() }}>保存</button>
                <button className="mini-btn" title="放弃本次编辑（Esc）"
                        onClick={() => { setEditing(false); setDrafts({}); setSaveMsg(null) }}>取消</button>
              </>
            ) : (
              <button className="mini-btn" disabled={!editable}
                      title={editable
                        ? '编辑这些语句（可加注释），保存后写回源文件'
                        : '示例工程为只读；用「📂 打开」载入自己的工程后可编辑'}
                      onClick={() => { setEditing(true); setSaveMsg(null) }}>
                ✏️ 编辑
              </button>
            )}
            <button className="mini-btn" title="关闭（同时关闭流向图）"
                    onClick={props.onClose}>✕</button>
          </div>

          {/* 保存结果提示 */}
          {saveMsg && (
            <div className={saveMsg.kind === 'ok' ? 'signal-save-msg ok' : 'signal-save-msg err'}>
              {saveMsg.text}
            </div>
          )}
          {editing && !editable && (
            <div className="signal-save-msg err">当前工程只读，无法写回</div>
          )}

          {/* 内容区：仅纵向滚动常驻；横向超出交给底部固定横条 */}
          <div className="signal-popup-body" ref={bodyRef}>
            {snippets.length === 0
              ? <p className="detail-muted">该信号在模块体内没有可摘选的语句。</p>
              : snippets.map((sn, i) => (
                  <div key={i} className="signal-snippet">
                    <div className="signal-snippet-head">
                      <span className="detail-line-no">L{sn.line}</span>
                      <span className="signal-snippet-kind">{sn.kind}</span>
                      {drafts[i] !== undefined && drafts[i] !== sn.text && (
                        <span className="signal-snippet-dirty">已修改</span>
                      )}
                    </div>
                    {editing
                      ? (
                        <textarea
                          className="signal-snippet-edit"
                          spellCheck={false}
                          value={drafts[i] ?? sn.text}
                          onChange={e => setDrafts(d => ({ ...d, [i]: e.target.value }))}
                          onKeyDown={e => {
                            // Ctrl/Cmd+S 保存；Tab 插入两个空格而不是跳出焦点
                            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                              e.preventDefault(); void doSave()
                            } else if (e.key === 'Tab') {
                              e.preventDefault()
                              const ta = e.currentTarget
                              const { selectionStart: s, selectionEnd: en, value } = ta
                              const next = `${value.slice(0, s)}  ${value.slice(en)}`
                              setDrafts(d => ({ ...d, [i]: next }))
                              requestAnimationFrame(() => { ta.selectionStart = ta.selectionEnd = s + 2 })
                            }
                          }}
                        />
                      )
                      : <HighlightedSnippet text={sn.text} name={signal.name} />}
                  </div>
                ))}
          </div>

          {/* 常驻弹窗底部的横向滚动条 */}
          <div className="signal-popup-hscroll" ref={barRef}>
            <div className="signal-popup-hscroll-pad" ref={padRef} />
          </div>
        </div>

        {/* ---------- 右窗：信号流向 ---------- */}
        <div className="signal-popup signal-popup-flow">
          <div className="signal-popup-header">
            <b>{signal.name}</b>
            <span className="signal-popup-origin">信号流向</span>
            <span className="spacer" />
            <button className="mini-btn" title="关闭（同时关闭语句窗）"
                    onClick={props.onClose}>✕</button>
          </div>
          <div className="signal-popup-body signal-flow-body">
            <SignalFlowView flow={flow} canPick={props.canPick} onPick={props.onPick} />
            {/* 2026-11-18（R59，用户）：流 向窗里地方太小 → 改成**一个按钮**，点开在**独立大窗口**里看状态机 */}
            {props.fsmInfo.fsm !== null
              ? (
                <div className="fsm-entry" data-testid="fsm-entry">
                  <button className="mini-btn fsm-open" data-testid="fsm-open"
                          onClick={() => props.onOpenFsm?.(props.fsmInfo.fsm!, props.fsmInfo.statesTouched, props.fsmInfo.reason)}>
                    🧩 打开状态机图（{props.fsmInfo.fsm.states.length} 状态 / {props.fsmInfo.fsm.edges.length} 迁移）
                  </button>
                  <span className="fsm-entry-hint">{props.fsmInfo.reason}</span>
                </div>
              )
              : (props.moduleFsms.length > 0 && (
                <div className="fsm-none" data-testid="fsm-none">
                  该模块有状态机（{props.moduleFsms.map(f => f.stateVar).join('、')}），但{props.fsmInfo.reason}
                </div>
              ))}
          </div>
        </div>

      </div>
    </div>,
    document.body,
  )
}

export default function ModuleDetailPanel(p: Props) {
  const f = p.complexity.factors
  const [activeSignal, setActiveSignal] = useState<SignalDef | null>(null)
  /** 该模块里的状态机（静态提取；空数组 = 没认出状态机） */
  const moduleFsms = useMemo(() => detectFsms(p.mod, p.source), [p.mod, p.source])
  /** 当前信号与状态机的关系（是不是状态寄存器 / 在分支里被引用 / 不相关） */
  const fsmInfo = useMemo(
    () => (activeSignal === null
      ? { fsm: null, reason: '还没选中信号', statesTouched: [] as string[] }
      : fsmForSignal(moduleFsms, p.mod, p.source, activeSignal.name)),
    [moduleFsms, activeSignal, p.mod, p.source],
  )
  const [signalFilter, setSignalFilter] = useState('')

  const filteredSignals = p.signalIndex.signals.filter(s =>
    signalFilter ? s.name.toLowerCase().includes(signalFilter.toLowerCase()) : true)

  // generate 结构清单：按完整的 generate 嵌套路径归并，统计各组的实例数与循环组数
  const genGroups = useMemo(() => {
    const out: { key: string; label: string; kind: GenerateFrame['kind']; iter: string; count: number; line: number }[] = []
    const idx = new Map<string, number>()
    for (const inst of p.mod.instances) {
      const path = inst.generatePath ?? []
      if (path.length === 0) continue
      const key = path.map(f => `${f.kind}|${f.label}|${f.line}`).join(' → ')
      let i = idx.get(key)
      if (i === undefined) {
        i = out.length
        idx.set(key, i)
        const last = path[path.length - 1]
        out.push({
          key,
          label: path.map(f => f.label || 'generate').join(' › '),
          kind: last.kind,
          iter: last.count !== undefined ? ` ×${last.count} 组` : last.bound ? ` ×${last.bound} 组` : '',
          count: 0,
          line: last.line,
        })
      }
      out[i].count++
    }
    return out
  }, [p.mod])

  // 选中信号的流向分析（结构启发式，仅在本模块范围内）；
  // 分析不出内容时退化为空流向，保证弹窗一定会开（点信号不能没反应）。
  const activeFlow = useMemo(() => {
    if (!activeSignal) return null
    const ownDir = p.mod.ports.find(pt => pt.name === activeSignal.name)?.dir
    const origin: SignalFlow['origin'] =
      ownDir === 'input' ? 'input' : ownDir === 'output' ? 'output' : ownDir === 'inout' ? 'inout' : 'internal'
    try {
      return analyzeSignalFlow(p.mod, p.source, activeSignal.name, p.lookupModule)
        ?? emptySignalFlow(activeSignal.name, origin, p.mod.language)
    } catch {
      return emptySignalFlow(activeSignal.name, origin, p.mod.language)
    }
  }, [activeSignal, p.mod, p.source, p.lookupModule])

  // 信号名 → 信号定义：流向图里点节点时按名字找回定义（与点信号清单等价）
  const signalByName = useMemo(
    () => new Map(p.signalIndex.signals.map(s => [s.name, s])),
    [p.signalIndex])
  const pickSignal = useCallback((name: string) => {
    const sig = signalByName.get(name)
    if (sig) setActiveSignal(sig)
  }, [signalByName])

  return (
    <div className="module-detail-panel">
      <div className="detail-header">
        <b>{p.target.moduleName}</b>
        <span className="detail-file" title={p.target.file}>{p.target.file}</span>
        <span className="spacer" />
        <button className="mini-btn" data-testid="port-timing-open"
                title="接口时序：从 assign/always 结构静态推导入口→出口隔了几级寄存器，弹层里上下两窗分别画入口/出口**示意**波形（示意，不是仿真）"
                onClick={() => p.onShowPortTiming?.()}>
          📈 接口时序
        </button>
        <button className="mini-btn"
                onClick={p.onViewInOverview}>
          在全览中展开
        </button>
        <button className="mini-btn" onClick={p.onClose}>✕</button>
      </div>

      <div className="detail-body">
        <section className="detail-section">
          <h4>
            功能描述
            {p.funcEntry
              ? (
                <>
                  <span className="ai-mark" title={p.funcEntry.model ? `由 ${p.funcEntry.model} 分析` : '由当前模型分析'}>
                    AI 分析
                  </span>
                  {p.funcStale && <span className="stale-mark" title="模块源码在分析之后改过，建议重新分析">已过时</span>}
                </>
              )
              : <span className="rough-mark">粗略</span>}
            <span className="spacer" />
            <button className="mini-btn" data-testid="analyze-module"
                    onClick={p.onAnalyzeModule}
                    disabled={!p.onAnalyzeModule || p.funcRunning}
                    title="用当前模型分析**这个模块**的功能（结果写进这里）">
              {p.funcRunning ? '分析中…' : p.funcEntry ? '重新分析' : '🧠 功能分析'}
            </button>
          </h4>
          {p.funcEntry
            ? (
              <>
                <p className="detail-summary" data-testid="func-ai">{p.funcEntry.text}</p>
                <div className="detail-func-meta">
                  {p.funcEntry.at ? `分析于 ${new Date(p.funcEntry.at).toLocaleString()}` : ''}
                  {p.funcEntry.model ? ` · ${p.funcEntry.model}` : ''}
                </div>
                <details className="detail-func-rough">
                  <summary>结构概览（基于端口/例化，自动生成）</summary>
                  <p className="detail-summary">{p.description.summary}</p>
                  <ul className="detail-points">
                    {p.description.points.map((pt, i) => <li key={i}>{pt}</li>)}
                  </ul>
                </details>
              </>
            )
            : (
              <>
                <p className="detail-summary" data-testid="func-rough">{p.description.summary}</p>
                <ul className="detail-points">
                  {p.description.points.map((pt, i) => <li key={i}>{pt}</li>)}
                </ul>
                <div className="detail-func-hint">
                  以上是**基于结构**的粗略描述。点右上「🧠 功能分析」让当前模型读代码后给出真正的功能描述。
                </div>
              </>
            )}
        </section>

        <section className="detail-section">
          <h4>时钟域信息</h4>
          {p.domain
            ? (
              <div className="detail-domain">
                <div>{p.description.clockLine}</div>
                <div className="detail-domain-rows">
                  <span>时钟确定性：{p.domain.clockCert}</span>
                  <span>复位确定性：{p.domain.resetCert}</span>
                </div>
              </div>
            )
            : <p className="detail-muted">该节点暂无实例级域信息（可能是模块定义视图）。</p>}
        </section>

        <section className="detail-section">
          <h4>功能复杂度</h4>
          <div className="detail-complexity">
            <ComplexityBadge level={p.complexity.level} label={p.complexity.levelLabel} />
            <span className="detail-score">粗略评分 {p.complexity.score}</span>
          </div>
          <div className="detail-factors">
            <span>行数 {f.lines}</span>
            <span>端口 {f.ports}</span>
            <span>子实例 {f.instances}</span>
            <span>赋值 {f.assigns}</span>
            <span>always/process {f.alwaysBlocks}</span>
            <span>嵌套 {f.maxNesting}</span>
            <span>运算符 {f.operators}</span>
            {f.todos > 0 && <span className="detail-todo">TODO {f.todos}</span>}
          </div>
        </section>

        {genGroups.length > 0 && (
          <section className="detail-section">
            <h4>generate 结构（{genGroups.length} 组）</h4>
            <div className="gen-list">
              {genGroups.map(g => (
                <div key={g.key} className="gen-row">
                  <span className="gen-label" title={g.key}>⧉ {g.label}</span>
                  <span className="gen-kind">{g.kind}{g.iter}</span>
                  <span className="gen-count">{g.count} 条实例化</span>
                  <span className="detail-line-no">L{g.line}</span>
                </div>
              ))}
            </div>
          </section>
        )}

        <section className="detail-section">
          <h4>信号清单（{p.signalIndex.signals.length}）</h4>
          <input
            className="signal-filter-input"
            placeholder="筛选信号名…"
            value={signalFilter}
            onChange={e => setSignalFilter(e.target.value)}
          />
          <div className="signal-list">
            {filteredSignals.length === 0
              ? <p className="detail-muted">无匹配信号</p>
              : filteredSignals.map(sig => (
                  <button key={sig.name}
                          className="signal-chip"
                          title={`${ORIGIN_LABEL[sig.origin]} · ${sig.decl}`}
                          onClick={() => setActiveSignal(sig)}>
                    <span className={`signal-origin-dot ${sig.origin}`} />
                    {sig.name}
                  </button>
                ))}
          </div>
        </section>
      </div>

      {activeSignal && activeFlow && (
        <SignalPopup
          signal={activeSignal}
          snippets={p.signalIndex.snippets.get(activeSignal.name) ?? []}
          flow={activeFlow}
          mod={p.mod}
          source={p.source}
          editable={p.editable}
          onSaveSource={p.onSaveSource}
          onClose={() => setActiveSignal(null)}
          // 只有「本模块信号清单里的另一个信号」才可切：实例端口连的就是当前这条线，
          // 常量/表达式占位不是信号——让它们不可点，比点了没反应诚实。
          moduleFsms={moduleFsms}
          fsmInfo={fsmInfo}
          onRevealLine={p.onRevealLine}
          onOpenFsm={p.onOpenFsm}
          canPick={(label) => label !== activeSignal.name && signalByName.has(label)}
          onPick={pickSignal}
        />
      )}
    </div>
  )
}
