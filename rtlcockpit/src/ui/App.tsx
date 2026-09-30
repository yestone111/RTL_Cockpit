// RTLCockpit 主组件（v1.4 布局六区 + 全部状态编排）

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createWorkspace } from '../core/workspace'
import { buildProject, expandPathTo } from '../core/project'
import { computeDomains } from '../core/clock'
import { moduleForFile } from '../core/cursorMap'
import { computeMetrics } from '../core/metrics'
import { parseSimReport, parseTimingReport, simProgress, timingProgress } from '../core/reports'
import { runLiveSim } from './simClient'
import type { SimReport, TimingReport } from '../core/reports'
import { computeSchedule } from '../core/schedule'
import type { Milestone } from '../core/schedule'
import { TemplateCommentary, ActivityClock } from '../core/commentary'
import type { CommentaryRecord, TriggerType } from '../core/commentary'
import { loadConfig, saveConfig, loadUiState, saveUiState } from '../core/config'
import type { CockpitConfig, UiState } from '../core/config'
import CommentaryTicker from './components/CommentaryTicker'
import EditorPanel from './components/EditorPanel'
import DiagramPanel from './components/DiagramPanel'
import type { DiagramView } from './components/DiagramPanel'
import ProgressBar from './components/ProgressBar'
import SchedulePanel from './components/SchedulePanel'
import ConfigPage from './components/ConfigPage'
import DirectoryPicker from './components/DirectoryPicker'
import SpecLensView from './components/SpecLensView'
import VibeChat from './components/VibeChat'
import FileExplorer from './components/FileExplorer'
import { loadTreePaths } from './treeClient'
import { analyzeModuleLogic } from '../core/logicAnalyzer'
import type { ModuleLogicAnalysis } from '../core/logicAnalyzer'
import { computeComplexity } from '../core/complexity'
import type { ComplexityInfo } from '../core/complexity'
import { describeModule } from '../core/describe'
import { buildSignalIndex } from '../core/signalIndex'
import type { SignalLookup } from '../core/signalIndex'
import type { ModuleDescription } from '../core/describe'
import ModuleDetailPanel from './components/ModuleDetailPanel'
import CodeReview from './components/CodeReview'

export function moduleKey(file: string, moduleName: string): string {
  return `${file}::${moduleName}`
}
import type { InstanceNode, ModuleInfo } from '../core/types'

const COMMENTARY_KEY = 'rtlcockpit.commentary'

type CurrentModuleRef = { moduleName: string; file: string; pathId?: string }

export default function App() {
  // ---- 数据层 ----
  const [files, setFiles] = useState<Record<string, string>>({})
  const [loadError, setLoadError] = useState<string | null>(null)
  // 手动触发重新加载（错误页「重试」）
  const [reloadNonce, setReloadNonce] = useState(0)
  const [cfg, setCfg] = useState<CockpitConfig>(loadConfig)
  const [ui, setUi] = useState<UiState>(loadUiState)

  const [activeFile, setActiveFile] = useState<string>('')
  const [cursor, setCursor] = useState<{ file: string; line: number } | null>(null)
  // 框图视图：框架结构 / 信号流向 / 时钟树 / 复位树（原“跟随”模式已取消）
  const [diagramView, setDiagramView] = useState<DiagramView>('structure')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(ui.expandedNodes))
  const [findMeNonce, setFindMeNonce] = useState(0)
  const [reveal, setReveal] = useState<{ file: string; line: number; nonce: number } | null>(null)

  const [simReport, setSimReport] = useState<SimReport | null>(null)
  const [timingReport, setTimingReport] = useState<TimingReport | null>(null)
  const [simRunning, setSimRunning] = useState(false)
  const [showConfig, setShowConfig] = useState(false)
  const [showPicker, setShowPicker] = useState(false)

  // 当前工程根：可由用户“打开文件夹”切换；持久化最近选择，默认取配置中的示例工程
  const [projectRoot, setProjectRoot] = useState<string>(() => {
    return localStorage.getItem('rtlcockpit.projectRoot') || loadConfig().paths.projectRoot
  })

  // AI 代码修改审核：存在待审修改时，编辑器区域显示红绿 diff 预览
  const [pendingChange, setPendingChange] = useState<{
    file: string
    original: string
    proposed: string
  } | null>(null)
  // 采纳后用于强制重建普通编辑器，确保不刷新页面也显示最新内容
  const [editorKey, setEditorKey] = useState(0)
  const [commentary, setCommentary] = useState<CommentaryRecord[]>(() => {
    try { return JSON.parse(localStorage.getItem(COMMENTARY_KEY) ?? '[]') } catch { return [] }
  })

  const ws = useMemo(() => createWorkspace(projectRoot), [projectRoot])

  const [treePaths, setTreePaths] = useState<{ paths: string[]; live: boolean }>({ paths: [], live: false })

  // 模块详情目标（点击节点 ℹ）与“内部”视图目标
  const [detailTarget, setDetailTarget] = useState<CurrentModuleRef | null>(null)

  // ---- 加载工程：projectRoot 变化时重新加载并重置相关状态 ----
  useEffect(() => {
    let cancelled = false
    setLoadError(null)
    setPendingChange(null)
    setDetailTarget(null)
    ws.listFiles()
      .then(async list => {
        const entries = await Promise.all(list.map(async f => [f, await ws.readFile(f)] as const))
        if (cancelled) return
        const map: Record<string, string> = {}
        for (const [f, content] of entries) map[f] = content
        setFiles(map)
        setActiveFile(list[0] ?? '')
      })
      .catch(e => { if (!cancelled) setLoadError(String(e)) })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws, reloadNonce])

  // ---- 加载文件树路径（绝对路径走 fs-api，示例走 workspace-api/manifest） ----
  useEffect(() => {
    let cancelled = false
    loadTreePaths(projectRoot)
      .then(r => { if (!cancelled) setTreePaths({ paths: r.paths, live: r.live }) })
      .catch(() => {})
    return () => { cancelled = true }
  }, [projectRoot])

  // 选择工程目录：持久化并触发重新加载
  const onPickProject = useCallback((absPath: string) => {
    const normalized = absPath.replace(/\/+$/, '')
    setProjectRoot(normalized)
    localStorage.setItem('rtlcockpit.projectRoot', normalized)
    setShowPicker(false)
  }, [])

  // 启动失败自救：清除已保存的工程路径，回到只读示例工程（保证页面可进入）
  const onResetToSample = useCallback(() => {
    localStorage.removeItem('rtlcockpit.projectRoot')
    setProjectRoot('sample-rtl/')
    setReloadNonce(n => n + 1)
  }, [])

  // ---- 派生：解析 → 索引 → 树 → 域 → 度量 ----
  const project = useMemo(() => Object.keys(files).length > 0 ? buildProject(files) : null, [files])
  const domains = useMemo(() => project ? computeDomains(project) : new Map(), [project])
  const metrics = useMemo(() => project ? computeMetrics(project, files) : null, [project, files])
  // 模块内部分析 / 复杂度 / 描述（模块定义级，key = file::moduleName）
  const moduleInsights = useMemo(() => {
    const m = new Map<string, {
      analysis: ModuleLogicAnalysis
      complexity: ComplexityInfo
      description: ModuleDescription
      signalIndex: SignalLookup
      /** 模块定义与全文：信号流向分析用 */
      mod: ModuleInfo
      src: string
    }>()
    if (!project) return m
    for (const mod of project.allModules) {
      const src = files[mod.file] ?? ''
      if (!src) continue
      const analysis = analyzeModuleLogic(mod, src)
      const complexity = computeComplexity(mod, analysis, src)
      // 模块定义级的域：取该模块任一实例节点的域（找不到则 null）
      const node = project.nodesByFile.get(mod.file)?.find(n => n.moduleName === mod.moduleName)
      const domain = node ? domains.get(node.pathId) ?? null : null
      const description = describeModule(mod, analysis, domain, complexity)
      const signalIndex = buildSignalIndex(mod, src)
      m.set(moduleKey(mod.file, mod.moduleName), { analysis, complexity, description, signalIndex, mod, src })
    }
    return m
  }, [project, files, domains])

  /** 取某文件源码：信号清单 / 全链路追踪用 */
  const getSource = useCallback((file: string): string => files[file] ?? '', [files])

  /** 按模块名查定义：信号流向分析判定实例端口方向用（黑盒返回 undefined） */
  const lookupModule = useCallback(
    (name: string): ModuleInfo | undefined => project?.moduleIndex.get(name)?.[0],
    [project],
  )

  const current = useMemo(() => {
    if (!project || !activeFile) return null
    // 点击左侧页签后，cursor 可能仍指向上一个文件；此时以 activeFile 为准。
    const cursorInActive = cursor?.file === activeFile
    return moduleForFile(project, activeFile, cursorInActive ? cursor.line : undefined)
  }, [cursor, project, activeFile])

  // ---- 持久化 ----
  useEffect(() => { saveConfig(cfg) }, [cfg])
  useEffect(() => { saveUiState({ ...ui, expandedNodes: [...expanded] }) }, [ui, expanded])
  useEffect(() => {
    if (cfg.commentary.persistHistory)
      localStorage.setItem(COMMENTARY_KEY, JSON.stringify(commentary.slice(-cfg.commentary.historyLimit)))
  }, [commentary, cfg.commentary.persistHistory, cfg.commentary.historyLimit])

  // ---- 吐槽引擎 ----
  const generatorRef = useRef(new TemplateCommentary(cfg.commentary.persona))
  generatorRef.current = new TemplateCommentary(cfg.commentary.persona)
  const clockRef = useRef(new ActivityClock())
  const pushCommentary = useCallback((trigger: TriggerType, subject?: string, detail?: string) => {
    const ctx = { trigger, subject, detail }
    const text = generatorRef.current.generate(ctx, commentaryRef.current)
    const tone = generatorRef.current.toneOf(ctx)
    setCommentary(prev => [...prev, {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      at: Date.now(), text, trigger, tone, subject,
    }])
  }, [])
  const commentaryRef = useRef(commentary)
  commentaryRef.current = commentary

  // 定时触发（修 10：活动检测）
  useEffect(() => {
    const t = setInterval(() => {
      if (clockRef.current.tick(cfg.commentary.frequencyMin * 60 * 1000))
        pushCommentary('timer', undefined, '定时冒泡')
    }, 5000)
    return () => clearInterval(t)
  }, [cfg.commentary.frequencyMin, pushCommentary])

  // 进展触发：doneModules 增加 → progress 事件
  const prevDoneRef = useRef<number | null>(null)
  useEffect(() => {
    if (!metrics) return
    if (prevDoneRef.current != null && metrics.doneModules > prevDoneRef.current && cfg.commentary.progressTrigger) {
      pushCommentary('progress', undefined, `完成模块 ${prevDoneRef.current} → ${metrics.doneModules}`)
    }
    prevDoneRef.current = metrics.doneModules
  }, [metrics, cfg.commentary.progressTrigger, pushCommentary])

  // ---- 工期 ----
  const milestones: Milestone[] = useMemo(() => {
    const total = cfg.progress.confirmedTotalModules
    const codeProg = metrics && total ? Math.min(1, metrics.doneModules / total) : 0
    return cfg.schedule.milestones
      .filter(m => m.date)
      .map(m => ({
        ...m,
        progress: m.id === 'coding' ? codeProg
          : m.id === 'sim' ? simProgress(simReport) ?? 0
          : timingProgress(timingReport) ?? 0,
      }))
  }, [cfg.schedule.milestones, cfg.progress.confirmedTotalModules, metrics, simReport, timingReport])

  const remainingWork = metrics && cfg.progress.confirmedTotalModules
    ? Math.max(0, cfg.progress.confirmedTotalModules - metrics.doneModules)
    : 0

  const schedule = useMemo(() => computeSchedule({
    milestones, riskBuffer: cfg.schedule.riskBuffer,
    excludeWeekends: cfg.schedule.excludeWeekends, holidays: cfg.schedule.holidays,
    remainingWork, historicalRate: cfg.schedule.manualRate,
  }), [milestones, cfg.schedule, remainingWork])

  // 落后触发
  const prevVerdictRef = useRef<string | null>(null)
  useEffect(() => {
    if (!schedule) return
    if (prevVerdictRef.current != null && prevVerdictRef.current !== schedule.verdict
        && (schedule.verdict === 'tight' || schedule.verdict === 'impossible')
        && cfg.commentary.behindTrigger) {
      pushCommentary('behind', undefined, `每日需 ${schedule.dailyRequired} 模块`)
    }
    prevVerdictRef.current = schedule.verdict
  }, [schedule, cfg.commentary.behindTrigger, pushCommentary])

  // ---- 交互回调 ----
  const onCursor = useCallback((file: string, line: number) => {
    clockRef.current.activity()
    setCursor({ file, line })
  }, [])

  const onEdit = useCallback((f: string, content: string) => {
    clockRef.current.activity()
    setFiles(prev => ({ ...prev, [f]: content }))
    // 真实工程：编辑内容写回磁盘（示例工程只读，仅存内存）
    if (ws.writable && ws.writeFile) {
      ws.writeFile(f, content).catch(e => setLoadError(String(e)))
    }
  }, [ws])

  const onToggleExpand = useCallback((pathId: string) => {
    setExpanded(prev => {
      const next = new Set(prev)
      if (next.has(pathId)) next.delete(pathId); else next.add(pathId)
      return next
    })
  }, [])

  const onJumpToSource = useCallback((node: InstanceNode) => {
    setReveal({ file: node.file, line: node.lineRange[0], nonce: Date.now() })
  }, [])

  const onFindMe = useCallback(() => {
    if (!current || !project) return
    // 修 17：合并语义展开到当前模块路径
    let targetPath: string | null = null
    const walk = (n: InstanceNode) => {
      if (n.moduleName === current.moduleName && n.file === current.file && !targetPath) targetPath = n.pathId
      n.children.forEach(walk)
    }
    project.roots.forEach(walk)
    if (targetPath) setExpanded(prev => expandPathTo(prev, targetPath!))
    setFindMeNonce(Date.now())
  }, [current, project])

  // SpecLens：送入框图联动（v1.4 §3.3）
  const onInjectRtl = useCallback((fileName: string, content: string) => {
    clockRef.current.activity()
    setFiles(prev => ({ ...prev, [fileName]: content }))
    setUi(prev => ({ ...prev, rightTab: 'diagram' }))
    pushCommentary('milestone', fileName, 'SpecLens 候选送入框图')
  }, [pushCommentary])

  // 文件树：点击文件 → 打开到编辑器；未加载的文件按需读入
  const onOpenTreeFile = useCallback((path: string) => {
    clockRef.current.activity()
    setActiveFile(path)
    setFiles(prev => {
      if (path in prev) return prev
      ws.readFile(path)
        .then(content => setFiles(p2 => ({ ...p2, [path]: content })))
        .catch(() => {})
      return { ...prev, [path]: '' }
    })
  }, [ws])

  // Vibe Coding：AI 代码块写回当前编辑器文件（替换 / 追加）
  // AI 代码块按钮：不直接落盘，而是产生待审修改，代码区立即显示红绿 diff
  const onProposeChange = useCallback((code: string, mode: 'replace' | 'append') => {
    if (!activeFile) return
    const original = files[activeFile] ?? ''
    const proposed = mode === 'replace'
      ? code
      : `${original.replace(/\s*$/, '')}\n\n${code}\n`
    if (proposed === original) return
    setPendingChange({ file: activeFile, original, proposed })
    clockRef.current.activity()
  }, [activeFile, files])

  // 同意修改：写入新内容 → 回到普通编辑器（强制重建，无任何底色）
  const onApproveChange = useCallback(() => {
    if (!pendingChange) return
    setFiles(prev => ({ ...prev, [pendingChange.file]: pendingChange.proposed }))
    setPendingChange(null)
    setEditorKey(k => k + 1)
    pushCommentary('progress', 'Vibe Coding', 'AI 修改已采纳并写入文件')
  }, [pendingChange, pushCommentary])

  // 不同意修改：保持原文 → 回到普通编辑器（无任何底色）
  const onRejectChange = useCallback(() => {
    setPendingChange(null)
    setEditorKey(k => k + 1)
    pushCommentary('progress', 'Vibe Coding', 'AI 修改已放弃，恢复原文件')
  }, [pushCommentary])

  // 审核期间切换到其它文件：视为放弃本次修改
  useEffect(() => {
    if (pendingChange && activeFile !== pendingChange.file) setPendingChange(null)
  }, [activeFile, pendingChange])

  // 找到我按钮注入 DiagramPanel 工具条：放在右侧面板头部
  const speclensOn = cfg.enhancements.speclens.enabled
  const rightTab = speclensOn ? ui.rightTab : 'diagram'

  const onShowDetail = useCallback((ref: CurrentModuleRef) => {
    setDetailTarget(ref)
  }, [])

  const onViewChange = useCallback((v: DiagramView) => {
    setDiagramView(v)
  }, [])

  // ---- 布局 ----
  const [dragging, setDragging] = useState(false)
  const [vDragging, setVDragging] = useState(false)
  const [eDragging, setEDragging] = useState(false)
  const mainRef = useRef<HTMLDivElement>(null)
  const editorSideRef = useRef<HTMLDivElement>(null)

  // 文件树列宽拖动
  useEffect(() => {
    if (!eDragging) return
    const move = (e: MouseEvent) => {
      const rect = mainRef.current?.getBoundingClientRect()
      if (!rect) return
      const width = Math.min(420, Math.max(140, e.clientX - rect.left - 3))
      setUi(prev => ({ ...prev, explorerWidth: width }))
    }
    const up = () => setEDragging(false)
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
  }, [eDragging])

  useEffect(() => {
    if (!dragging) return
    const move = (e: MouseEvent) => {
      const rect = mainRef.current?.getBoundingClientRect()
      if (!rect) return
      // 比例只针对文件树右侧区域：编辑器 / (编辑器+框图)
      const reserved = ui.explorerCollapsed ? 28 : ui.explorerWidth + 5
      const usable = rect.width - reserved - 5
      const x = e.clientX - rect.left - reserved
      const ratio = Math.min(0.8, Math.max(0.2, x / usable))
      setUi(prev => ({ ...prev, splitRatio: ratio }))
    }
    const up = () => setDragging(false)
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
  }, [dragging])

  // 左侧纵向分隔条：编辑器 / Vibe Coding 高度比例
  useEffect(() => {
    if (!vDragging) return
    const move = (e: MouseEvent) => {
      const rect = editorSideRef.current?.getBoundingClientRect()
      if (!rect) return
      const ratio = Math.min(0.8, Math.max(0.15, (e.clientY - rect.top) / rect.height))
      // ratio = 编辑器占比；对话区占比 = 1 - ratio
      setUi(prev => ({ ...prev, vibeHeightRatio: Math.min(0.8, Math.max(0.2, 1 - ratio)) }))
    }
    const up = () => setVDragging(false)
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up) }
  }, [vDragging])

  if (loadError) return (
    <div className="boot-error">
      <div className="boot-error-title">工程加载失败</div>
      <div className="boot-error-detail">{String(loadError)}</div>
      <div className="boot-error-hint">
        当前工程路径：<code>{projectRoot}</code>
        {' '}· 常见原因：dsh web 刚重启（浏览器会话过期）、网络代理拦截了本机请求、工程目录已移动或删除
      </div>
      <div className="boot-error-actions">
        <button type="button" onClick={() => setReloadNonce(n => n + 1)}>🔄 重试</button>
        <button type="button" onClick={onResetToSample}>🧭 恢复示例工程</button>
      </div>
    </div>
  )

  return (
    <div className="app">
      {/* DSH 插件形态：返回宿主首页入口（dev 独立形态不显示）。 */}
      {!import.meta.env.DEV && (
        <a className="back-to-dsh" href="/" title="返回 DeepSeek Harness">← 返回 DSH</a>
      )}

      {/* 顶部状态栏已移除：RTLCockpit/SpecLens/TokenStats/模型/齿轮
          统一迁入 Vibe Coding 窗口最上方（2026-09-26）。 */}

      <div className="main-area" ref={mainRef}>
        {/* 最左侧：文件结构树（Vibe Coding 左边），可折叠为窄条 */}
        {ui.explorerCollapsed ? (
          <div className="explorer-collapsed">
            <button title="展开文件结构"
                    onClick={() => setUi(prev => ({ ...prev, explorerCollapsed: false }))}>
              📁
            </button>
          </div>
        ) : (
          <div className="explorer-side" style={{ width: `${ui.explorerWidth}px` }}>
            <FileExplorer
              paths={treePaths.paths}
              live={treePaths.live}
              projectRoot={projectRoot}
              activeFile={activeFile}
              onOpenFile={onOpenTreeFile}
              onOpenFolderPicker={() => setShowPicker(true)}
            />
          </div>
        )}
        <div className="splitter explorer-splitter" onMouseDown={() => setEDragging(true)} />

        <div className="editor-side" ref={editorSideRef}
             style={{ flex: `${ui.splitRatio} 1 0%` }}>
          <div className="editor-wrap"
               style={{ flex: ui.vibeCollapsed ? '1 1 0%' : `${1 - ui.vibeHeightRatio} 1 0%` }}>
            {pendingChange
              ? (
                <CodeReview
                  file={pendingChange.file}
                  original={pendingChange.original}
                  proposed={pendingChange.proposed}
                  onApprove={onApproveChange}
                  onReject={onRejectChange}
                />
              )
              : activeFile && (
                <EditorPanel
                  key={editorKey}
                  files={Object.keys(files)}
                  activeFile={activeFile}
                  content={files[activeFile] ?? ''}
                  onSelectFile={setActiveFile}
                  onChange={onEdit}
                  onCursor={onCursor}
                  reveal={reveal}
                />
              )}
          </div>
          {!ui.vibeCollapsed && (
            <div className="h-splitter" onMouseDown={() => setVDragging(true)} />
          )}
          <div className="vibe-wrap"
               style={{ flex: ui.vibeCollapsed ? '0 0 30px' : `${ui.vibeHeightRatio} 1 0%` }}>
            <VibeChat
              cfg={cfg.vibeChat}
              fullCfg={cfg}
              projectRoot={cfg.paths.projectRoot}
              activeFile={activeFile}
              fileContent={files[activeFile] ?? ''}
              cursorLine={cursor?.file === activeFile ? cursor.line : undefined}
              collapsed={ui.vibeCollapsed}
              onToggleCollapsed={() => setUi(prev => ({ ...prev, vibeCollapsed: !prev.vibeCollapsed }))}
              onProposeChange={onProposeChange}
              onToggleSpeclens={() => setCfg(prev => ({
                ...prev,
                enhancements: { ...prev.enhancements, speclens: { enabled: !prev.enhancements.speclens.enabled } },
              }))}
              onToggleTokenStats={() => setCfg(prev => ({
                ...prev,
                enhancements: { ...prev.enhancements, tokenStats: { enabled: !prev.enhancements.tokenStats.enabled } },
              }))}
              onOpenConfig={() => setShowConfig(true)}
            />
          </div>
        </div>
        <div className="splitter" onMouseDown={() => setDragging(true)} />
        <div className="diagram-side" style={{ flex: `${1 - ui.splitRatio} 1 0%` }}>
          {/* 吐槽区停靠右侧列上部（2026-09-26 布局调整：原顶部通栏浪费横向空间） */}
          <CommentaryTicker
            records={commentary}
            cfg={cfg.commentary}
            collapsed={ui.tickerCollapsed}
            onToggleCollapsed={() => setUi(prev => ({ ...prev, tickerCollapsed: !prev.tickerCollapsed}))}
            onManual={() => { clockRef.current.activity(); pushCommentary('manual') }}
          />
          {speclensOn && (
            <div className="right-tabs">
              <button className={rightTab === 'diagram' ? 'tab active' : 'tab'}
                      onClick={() => setUi(prev => ({ ...prev, rightTab: 'diagram' }))}>框图</button>
              <button className={rightTab === 'speclens' ? 'tab active' : 'tab'}
                      onClick={() => setUi(prev => ({ ...prev, rightTab: 'speclens' }))}>SpecLens</button>
              <span className="spacer" />
              <button className="mini-btn" onClick={onFindMe} disabled={!current}>找到我</button>
            </div>
          )}
          {!speclensOn && (
            <div className="right-tabs">
              <span className="spacer" />
              <button className="mini-btn" onClick={onFindMe} disabled={!current}>找到我</button>
            </div>
          )}
          {rightTab === 'diagram' && project && (
            <DiagramPanel
              project={project}
              domains={domains}
              view={diagramView}
              current={current ? { moduleName: current.moduleName, file: current.file } : null}
              currentFile={cursor?.file ?? ''}
              cfg={cfg.diagram}
              expanded={expanded}
              onToggleExpand={onToggleExpand}
              onViewChange={onViewChange}
              onJumpToSource={onJumpToSource}
              findMeNonce={findMeNonce}
              logicByModule={moduleInsights}
              onShowDetail={onShowDetail}
              getSource={getSource}
            />
          )}
          {detailTarget && project && (() => {
            const insight = moduleInsights.get(moduleKey(detailTarget.file, detailTarget.moduleName))
            const domain = detailTarget.pathId ? domains.get(detailTarget.pathId) ?? null : null
            if (!insight) return null
            // 详情中的入口：切到框架结构视图并展开该模块
            const onViewInOverview = () => {
              setDiagramView('structure')
              setExpanded(prev => {
                const next = new Set(prev)
                const walk = (nodes: InstanceNode[]) => {
                  for (const n of nodes) {
                    if (n.moduleName === detailTarget.moduleName && n.file === detailTarget.file) {
                      next.add(n.pathId)
                    }
                    walk(n.children)
                  }
                }
                walk(project.roots)
                return next
              })
              setDetailTarget(null)
            }
            return (
              <ModuleDetailPanel
                target={detailTarget}
                analysis={insight.analysis}
                complexity={insight.complexity}
                description={insight.description}
                signalIndex={insight.signalIndex}
                domain={domain}
                mod={insight.mod}
                source={insight.src}
                lookupModule={lookupModule}
                editable={ws.writable}
                onSaveSource={(next) => onEdit(insight.mod.file, next)}
                onClose={() => setDetailTarget(null)}
                onViewInOverview={onViewInOverview}
              />
            )
          })()}
          {rightTab === 'speclens' && (
            <SpecLensView
              blocks={ui.speclensBlocks}
              cfg={cfg}
              onToggleBlock={(id, currentlyOpen) => setUi(prev => ({
                ...prev,
                speclensBlocks: { ...prev.speclensBlocks, [id]: !currentlyOpen },
              }))}
              onInjectRtl={onInjectRtl}
            />
          )}
        </div>
      </div>

      <ProgressBar
        metrics={metrics}
        simReport={simReport}
        timingReport={timingReport}
        simProgress={simProgress(simReport)}
        timingProgress={timingProgress(timingReport)}
        cfg={cfg.progress}
        simRunning={simRunning}
        onRunSim={() => {
          if (simRunning) return
          setSimRunning(true)
          pushCommentary('progress', '仿真实跑', `启动 ${cfg.sim.defaultBackend} 实跑`)
          runLiveSim(cfg)
            .then(out => {
              setSimReport(out.report)
              if (out.failure) pushCommentary('milestone', '仿真实跑', out.failure)
              else pushCommentary('milestone', '仿真实跑',
                `${out.backend} 实跑通过 ${out.report.passedTests}/${out.report.totalTests}（${(out.durationMs / 1000).toFixed(1)}s）`)
            })
            .catch(e => pushCommentary('milestone', '仿真实跑', `实跑失败：${String(e)}`))
            .finally(() => setSimRunning(false))
        }}
        onConfirmTotal={total => {
          setCfg(prev => ({ ...prev, progress: { ...prev.progress, confirmedTotalModules: total } }))
          pushCommentary('milestone', '总量目标', `确认目标 ${total} 个模块`)
        }}
        onImportSim={text => {
          const r = parseSimReport(text)
          if (r.ok) { setSimReport(r.value); pushCommentary('milestone', '仿真报告', `导入 ${r.value.tool} 报告`) }
          else alert(`仿真报告导入失败：${r.error}`)
        }}
        onImportTiming={text => {
          const r = parseTimingReport(text)
          if (r.ok) { setTimingReport(r.value); pushCommentary('milestone', '时序报告', '导入时序报告') }
          else alert(`时序报告导入失败：${r.error}`)
        }}
      />

      <SchedulePanel
        result={schedule}
        cfg={cfg.schedule}
        expanded={ui.scheduleExpanded}
        onToggleExpanded={() => setUi(prev => ({ ...prev, scheduleExpanded: !prev.scheduleExpanded }))}
        taskStatus={ui.taskStatus}
        onSetTaskStatus={(id, s) => setUi(prev => ({
          ...prev,
          taskStatus: s === 'pending'
            ? Object.fromEntries(Object.entries(prev.taskStatus).filter(([k]) => k !== id))
            : { ...prev.taskStatus, [id]: s },
        }))}
        milestoneProgress={Object.fromEntries(milestones.map(m => [m.id, m.progress]))}
        onOpenConfig={() => setShowConfig(true)}
      />

      {showConfig && <ConfigPage cfg={cfg} onChange={setCfg} onClose={() => setShowConfig(false)} />}
      {showPicker && (
        <DirectoryPicker
          initialPath={projectRoot.startsWith('/') ? projectRoot : undefined}
          onCancel={() => setShowPicker(false)}
          onPick={onPickProject}
        />
      )}
    </div>
  )
}
