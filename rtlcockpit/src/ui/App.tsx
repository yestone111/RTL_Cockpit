// RTLCockpit 主组件（v1.4 布局六区 + 全部状态编排）

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react'
import { loadIncludeClosure } from '../core/includeResolver'
import { resolveDefinitionAt, type DefinitionTarget } from '../core/definition'
import { evaluateGate, type GateReport } from '../core/gate'
import GateView from './components/GateView'
import NightPanel from './components/NightPanel'
import PortTimingView from './components/PortTimingView'
import {
  buildAnalysisPrompt, chunkModules, moduleDigest, isStale, moduleKey as funcKey,
  parseAnalysisResponse, parseStoredFunctions, funcStorageKey,
  type ModuleFunctionEntry, type ModuleFunctionMap,
} from '../core/functionAnalysis'
import { selectChatProvider } from './chatProvider'
import { createWorkspace, isAbsoluteProjectRoot, readFilesBatched } from '../core/workspace'
import { PARSE_BUDGET, parseBudgetMessage } from '../core/remoteBrowse'
import { buildProject, expandPathTo } from '../core/project'
import { API_BASE } from '../core/apiBase'
import { preprocessProject, type DefineSet } from '../core/preprocess'
import { DefineFilter } from './components/DefineFilter'
import { CoveragePanel } from './components/CoveragePanel'
import { FsmDiagram } from './components/FsmDiagram'
import type { FsmModel } from '../core/fsm'
import { parseLcov, aggregateByModule, resolveCoveragePath, type CoverageReport } from '../core/coverage'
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
import { isDesktopWindowUA } from '../core/windowChrome'
import CommentaryTicker from './components/CommentaryTicker'
import EditorPanel from './components/EditorPanel'
import type { SaveStatus } from './components/EditorPanel'
import DiagramPanel from './components/DiagramPanel'
import type { DiagramView } from './components/DiagramPanel'
import ProgressBar from './components/ProgressBar'
import SchedulePanel from './components/SchedulePanel'
import ConfigPage from './components/ConfigPage'
import DirectoryPicker from './components/DirectoryPicker'
import { clearSnapshots, loadSnapshot, saveSnapshot } from './projectSnapshot'

import RemoteSshPanel from './components/RemoteSshPanel'
import SpecLensView from './components/SpecLensView'
import VibeChat from './components/VibeChat'
import FileExplorer from './components/FileExplorer'
import { loadTreePaths, loadTreeSignature } from './treeClient'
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


/**
 * 解析耗时埋点（诊断用，2026-12-10）。
 *
 * 为什么留在代码里：大工程的"卡"是**哪一步**卡，必须能量出来才好优化 ——
 * 实测 3,715 文件：读 3.7s + 解析 17.3s，解析内部再细分靠这些日志。
 * 只在超过 150ms 时打印，正常小工程不会刷屏。
 */
function timeIt<T>(label: string, fn: () => T): T {
  const t0 = performance.now()
  const out = fn()
  const ms = performance.now() - t0
  if (ms > 150) console.info(`[rtlcockpit][parse] ${label}: ${ms.toFixed(0)}ms`)
  return out
}
const COMMENTARY_KEY = 'rtlcockpit.commentary'

type CurrentModuleRef = { moduleName: string; file: string; pathId?: string }

/** 每模块的深度产物（按需计算，不落盘 —— 实测 IndexedDB 存不下） */
type ModuleInsight = {
  analysis: ModuleLogicAnalysis
  complexity: ComplexityInfo
  description: ModuleDescription
  signalIndex: SignalLookup
  mod: ModuleInfo
  src: string
}

const EMPTY_INSIGHTS = new Map<string, ModuleInsight>()

/**
 * 是否运行在 DSH 桌面窗口（Electron）里。
 * 页面加载时算一次即可：UA 在会话内不会变，没必要进 state 触发重渲染。
 * 读 navigator 的动作留在 UI 层（core 只做纯判定，见 IN-01）。
 */
const inDesktopWindow = typeof navigator !== 'undefined' && isDesktopWindowUA(navigator.userAgent)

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
  // 保存（2026-10-01）：编辑器改动先进缓冲区并标记脏，由「💾 保存」/Ctrl+S 显式写盘
  const [dirtyFiles, setDirtyFiles] = useState<Set<string>>(() => new Set())
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ kind: 'idle' })
  // 编辑器的**页签 = 真正打开过的文件**（2026-10-01）。
  // 以前页签直接列 `Object.keys(files)`，也就是"工程里已加载的全部文件"——
  // 真实工程 66 个文件会全部变成页签，用户找不到刚点开的那一个。
  // 现在 `files` 只作为内容缓存（框图/分析仍依赖它），页签单独维护 + 可关闭 + 最近打开列表。
  /**
   * **浏览历史**（2026-10-01，R28）：页签行已去掉，改用「◀ 上一个 / 下一个 ▶」在历史里前后走。
   * 只有**显式打开**（文件树 / 检索 / 跳转 / AI）才入历史；用按钮前后切换**不入**历史，
   * 否则会在两个文件之间来回打转。像浏览器一样：入了新历史会截断"前进"分支。
   */
  const [nav, setNav] = useState<{ list: string[]; idx: number }>({ list: [], idx: -1 })
  const [recentFiles, setRecentFiles] = useState<string[]>([])
  // 保存回调要读"最新"的缓冲区与当前页签：不能依赖可能过期的闭包
  const filesRef = useRef(files)
  filesRef.current = files
  const activeFileRef = useRef(activeFile)
  activeFileRef.current = activeFile
  const navRef = useRef(nav)
  navRef.current = nav
  /** openFile 的 ref：onReveal 需要在 openFile 之前定义（避免声明顺序依赖） */
  const openFileRef = useRef<((path: string) => void) | null>(null)

  // 框图视图：框架结构 / 信号流向 / 时钟树 / 复位树（原“跟随”模式已取消）
  const [diagramView, setDiagramView] = useState<DiagramView>('structure')
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(ui.expandedNodes))
  const [findMeNonce, setFindMeNonce] = useState(0)
  const [reveal, setReveal] = useState<{ file: string; line: number; nonce: number } | null>(null)
  /**
   * 结构闸门（rtl-gate，R36）：最近一次报告 + 运行中标志。
   * 只在**用户手动点**「运行闸门」时跑（按用户口径：不做自动触发）。
   */

  const [simReport, setSimReport] = useState<SimReport | null>(null)
  const [timingReport, setTimingReport] = useState<TimingReport | null>(null)
  const [simRunning, setSimRunning] = useState(false)
  const [showConfig, setShowConfig] = useState(false)
  const [showPicker, setShowPicker] = useState(false)
  /** 远程 SSH 只读浏览面板（R73） */
  const [showRemote, setShowRemote] = useState(false)
  /** 解析预算拦截（P2，2026-12-10）：超预算先问，不直接读 */
  const [budgetBlock, setBudgetBlock] = useState<null | { root: string; files: number }>(null)
  /** 加载进度（分批读，可取消） */
  const [loadProgress, setLoadProgress] = useState<null | { done: number; total: number }>(null)
  /** 用户点了「仍然加载」的工程根（只对它放行一次） */
  const forceLoadRootRef = useRef<string | null>(null)
  /** 取消标志（ref，避免 effect 重跑丢了状态） */
  const cancelledRef = useRef(false)
  /** 快照水合出来的工程模型（命中时跳过 buildProject） */
  const snapshotProjectRef = useRef<{ digest: string; project: ReturnType<typeof buildProject> } | null>(null)
  /** 本次加载的原始文件数（快照的失效判据，注意不是 Object.keys(files).length —— 后者含 include 追加） */
  const loadedCountRef = useRef(0)
  /** 本次加载的工程签名（size+mtime 摘要）；旧宿主拿不到时退回文件数 */
  const latestDigestRef = useRef('')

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
  /** 助手新建的文件（2026-10-01 原生工具）：要立刻出现在文件树里 */
  const [createdPaths, setCreatedPaths] = useState<string[]>([])
  /** `include 跟随结果（2026-10-01）：让"某个 include 没载入"这件事看得见，而不是静默黑盒 */
  const [includeReport, setIncludeReport] = useState<{
    loaded: string[]; unresolved: { from: string; target: string }[]
  }>({ loaded: [], unresolved: [] })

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
        // 快照命中：文件内容 + 工程模型直接水合，省掉"读 3.7s + buildProject 2.6s"
        // 失效判据（2026-12-10 收紧）：**工程签名**（size+mtime 摘要）不一致就重算；
        // 旧宿主没有 /fs/sig 端点时退回"文件数 + 30 分钟 TTL"的弱判据。
        loadedCountRef.current = list.length
        const sig = await loadTreeSignature(projectRoot)
        const snapDigest = sig?.digest ?? String(list.length)
        latestDigestRef.current = snapDigest
        const snap = await loadSnapshot(projectRoot, snapDigest)
        if (cancelled) return
        if (snap) {
          snapshotProjectRef.current = { digest: snapDigest, project: snap.project }
          setFiles(snap.files)
          setIncludeReport({ loaded: [], unresolved: [] })
          const first = list.find(f => snap.files[f] !== undefined) ?? Object.keys(snap.files)[0] ?? ''
          setNav(first ? { list: [first], idx: 0 } : { list: [], idx: -1 })
          setRecentFiles(first ? [first] : [])
          setActiveFile(first)
          return
        }
        snapshotProjectRef.current = null
        // 解析预算（2026-12-10 实测踩坑）：3,715 个 RTL 文件一次性全读会把渲染进程锁死。
        // 这里在**读之前**就拦：超预算先问用户，而不是让他等死。
        // 放在加载管道里（而不是某个按钮上）—— 📂 打开 / 拉回本地镜像 / 以后任何入口都一起受保护。
        if (list.length > PARSE_BUDGET.files && forceLoadRootRef.current !== projectRoot) {
          setBudgetBlock({ root: projectRoot, files: list.length })
          return
        }
        setBudgetBlock(null)
        // 分批读 + 每批让出事件循环：进度条与「取消」才点得动
        cancelledRef.current = false
        setLoadProgress({ done: 0, total: list.length })
        const { map, stopped } = await readFilesBatched(ws, list, {
          onProgress: (done, total) => { if (!cancelled) setLoadProgress({ done, total }) },
          shouldStop: () => cancelledRef.current,
        })
        setLoadProgress(null)
        if (stopped) { setLoadError('已取消加载'); return }
        if (cancelled) return
        if (list.length > 0 && Object.keys(map).length === 0) {
          throw new Error('工程内 RTL 文件均读取失败，请检查文件权限或文件大小后重试')
        }
        // `include 跟随（2026-10-01）：真实工程的 `include 常指向工程根**之外**
        //（如 rtl_prj/include/*.svh），只扫根目录会让这些文件从不进 files →
        // 里面定义的模块成黑盒、信号流向解析不出端口方向。这里把能读到的都读进来。
        let merged = map
        let report: { loaded: string[]; unresolved: { from: string; target: string }[] } =
          { loaded: [], unresolved: [] }
        if (ws.readAbsolute && ws.browseAbsolute) {
          const closure = await loadIncludeClosure({
            files: map,
            root: isAbsoluteProjectRoot(projectRoot) ? projectRoot : '',
            // 先列目录确认存在再读：不做"试读不存在的路径"，否则控制台会刷 400
            fs: { list: dir => ws.browseAbsolute!(dir), read: abs => ws.readAbsolute!(abs) },
            knownRootPaths: list,
          })
          const loaded = Object.keys(closure.added)
          if (loaded.length > 0) merged = { ...map, ...closure.added }
          report = { loaded, unresolved: closure.unresolved }
        }
        if (cancelled) return
        setFiles(merged)
        setIncludeReport(report)
        // 载入后只打开第一个文件作为初始页签（不再把全部文件铺成页签）；
        // 若排序第一个恰好读取失败，退到第一个成功载入的文件
        const first = list.find(f => merged[f] !== undefined) ?? ''
        setNav(first ? { list: [first], idx: 0 } : { list: [], idx: -1 })
        setRecentFiles(first ? [first] : [])
        setActiveFile(first)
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
  /**
   * 条件编译宏集合（2026-10-16，R50）：按**工程根**持久化 —— 不同工程的宏设置不能互相串。
   * 用户切一个宏 → 下面 project 用新集合重算 → 框图/信号流自动跟着变。
   */
  const [defines, setDefines] = useState<DefineSet>(() => {
    try { return JSON.parse(localStorage.getItem(`rtlcockpit.defines::${localStorage.getItem('rtlcockpit.projectRoot') ?? ''}`) ?? '{}') } catch { return {} }
  })
  useEffect(() => {
    try { setDefines(JSON.parse(localStorage.getItem(`rtlcockpit.defines::${projectRoot}`) ?? '{}')) } catch { setDefines({}) }
  }, [projectRoot])
  useEffect(() => {
    try { localStorage.setItem(`rtlcockpit.defines::${projectRoot}`, JSON.stringify(defines)) } catch { /* 存不下就算了 */ }
  }, [defines, projectRoot])
  /** buildProject 在真机 70 文件上约 250-300ms：用 deferred 值让界面不被这次重算卡住 */
  const deferredDefines = useDeferredValue(defines)
  const recomputingDefines = deferredDefines !== defines
  /** 宏/条件的清单与禁用区间（纯预处理，真机 9-24ms，可随输入实时重算） */
  const pre = useMemo(() => timeIt('preprocessProject', () => preprocessProject(files, deferredDefines)), [files, deferredDefines])
  const project = useMemo(
    () => {
      if (Object.keys(files).length === 0) return null
      // 快照水合：同一份文件列表且没有宏变化时，直接复用上次的工程模型（省 2.6s）
      const snap = snapshotProjectRef.current
      if (snap && snap.digest === String(loadedCountRef.current) && Object.keys(deferredDefines).length === 0) {
        return snap.project
      }
      return timeIt('buildProject', () => buildProject(files, { defines: deferredDefines }))
    },
    [files, deferredDefines],
  )
  /**
   * 覆盖率（P1 只读，2026-10-21）：优先自动读 `<工程根>/.rtlcockpit/coverage/lcov.info`，
   * 也可以由用户在面板里手动载入。**没有数据就是没有**（不显示 0%）。
   */
  const [cov, setCov] = useState<{ report: CoverageReport | null; source: string; error: string; loading: boolean }>(
    { report: null, source: '', error: '', loading: false },
  )
  const loadCoverageFrom = useCallback((path: string) => {
    setCov(prev => ({ ...prev, loading: true, error: '' }))
    // 只有"约定路径"（<root>/.rtlcockpit/coverage/lcov.info）才先问状态端点；
    // 用户填的任意绝对路径直接读（状态端点只服务约定位置）。
    const isCanonical = /\/\.rtlcockpit\/coverage\/lcov\.info$/.test(path)
    if (!isCanonical) {
      void fetch(`${API_BASE}/fs/file?path=${encodeURIComponent(path)}`)
        .then(async (r) => {
          const j = await r.json() as { ok?: boolean; content?: string; error?: string }
          if (!r.ok || j.ok !== true || typeof j.content !== 'string') {
            setCov({ report: null, source: path, error: j.error ?? `HTTP ${r.status}`, loading: false })
            return
          }
          setCov({ report: parseLcov(j.content), source: path, error: '', loading: false })
        })
        .catch((e: unknown) => setCov({ report: null, source: path, error: String(e), loading: false }))
      return
    }
    // 先问只读状态端点（**文件不存在也是 200**）：避免直接读不存在的文件让控制台刷 4xx
    const apiRoot = path.replace(/\/\.rtlcockpit\/coverage\/lcov\.info$/, '')
    void fetch(`${API_BASE}/coverage/status?root=${encodeURIComponent(apiRoot)}`)
      .then(async (sr) => {
        const sj = await sr.json() as { ok?: boolean; exists?: boolean; path?: string; error?: string }
        if (sr.status === 404) {
          // 旧宿主还没有 coverage/status（plugin-host 改动需重启 dsh web）→ 兜底直接读文件
          return fetch(`${API_BASE}/fs/file?path=${encodeURIComponent(path)}`)
        }
        if (sj.ok !== true || sj.exists !== true) {
          setCov({ report: null, source: sj.path ?? path, error: sj.error ?? '', loading: false })
          return null
        }
        return fetch(`${API_BASE}/fs/file?path=${encodeURIComponent(path)}`)
      })
      .then(async (r) => {
        if (r === null) return
        return r.json().then((j: { ok?: boolean; content?: string; error?: string }) => {
          if (j.ok !== true || typeof j.content !== 'string') {
            setCov({ report: null, source: path, error: j.error ?? '读取失败', loading: false })
            return
          }
          setCov({ report: parseLcov(j.content), source: path, error: '', loading: false })
        })
      })
      .catch((e: unknown) => setCov({ report: null, source: path, error: String(e), loading: false }))
  }, [])
  /** 覆盖率数据路径（面板打开时才去查 —— 不再随工程加载无条件请求） */
  const coveragePath = useMemo(
    () => (projectRoot ? `${projectRoot.replace(/\/$/, '')}/.rtlcockpit/coverage/lcov.info` : ''),
    [projectRoot],
  )
  /** 覆盖率行标记：只在"工程内文件"能对上时给（对不上就不画，避免错行） */
  const coverageMarks = useMemo(() => {
    const rep = cov.report
    if (!rep || !activeFile) return []
    const keys = Object.keys(files)
    const out: { line: number; hits: number }[] = []
    for (const f of rep.files) {
      if (resolveCoveragePath(f.sf, keys).key !== activeFile) continue
      for (const l of f.lines) out.push({ line: l.line, hits: l.hits })
    }
    return out
  }, [cov.report, activeFile, files])
  /** 按模块汇总（用工程里已解析的模块行范围） */
  const coverageModules = useMemo(() => {
    if (!cov.report || !project) return []
    return aggregateByModule(cov.report, project.allModules, Object.keys(files))
  }, [cov.report, project, files])

  const domains = useMemo(() => project ? timeIt('computeDomains', () => computeDomains(project)) : new Map(), [project])
  const metrics = useMemo(() => project ? timeIt('computeMetrics', () => computeMetrics(project, files)) : null, [project, files])
  // 模块内部分析 / 复杂度 / 描述（模块定义级，key = file::moduleName）
  /**
   * 每模块的深度产物（逻辑分析 / 复杂度 / 描述 / 信号索引）——**按需计算**。
   *
   * 2026-12-10 实测三段账：
   *   · 一次性算全部模块：565 个模块 13.5 秒（大工程"像死机"的主因）；
   *   · 想把它塞进 IndexedDB 缓存：`Data cannot be cloned, out of memory`（产物太大）→ 放弃；
   *   · 改成 **用到哪个模块才算哪个**（单模块 ~24ms），框图/文件树不再等它。
   * 于是冷启动从 30 秒降到 ~9 秒，且点开详情时那 24ms 完全无感。
   */
  const insightsRef = useRef(new Map<string, ModuleInsight>())
  /** 缓存随工程/源码变化失效 */
  useEffect(() => { insightsRef.current = new Map() }, [project, files, domains])

  const getInsight = useCallback((file: string, moduleName: string): ModuleInsight | null => {
    const key = moduleKey(file, moduleName)
    const hit = insightsRef.current.get(key)
    if (hit) return hit
    const mod = project?.allModules.find(m => m.file === file && m.moduleName === moduleName)
    const src = files[file] ?? ''
    if (!mod || !src) return null
    const analysis = analyzeModuleLogic(mod, src)
    const complexity = computeComplexity(mod, analysis, src)
    const node = project?.nodesByFile.get(mod.file)?.find(n => n.moduleName === mod.moduleName)
    const domain = node ? domains.get(node.pathId) ?? null : null
    const description = describeModule(mod, analysis, domain, complexity)
    const signalIndex = buildSignalIndex(mod, src)
    const value: ModuleInsight = { analysis, complexity, description, signalIndex, mod, src }
    insightsRef.current.set(key, value)
    return value
  }, [project, files, domains])

  /** 已算过的那些（DiagramPanel 只用来着色，缺的模块按"未分析"处理） */
  const [insights, setInsights] = useState<Map<string, ModuleInsight>>(new Map())
  const syncInsights = useCallback(() => setInsights(new Map(insightsRef.current)), [])

  /**
   * 工程模型就绪后写快照（延后 1.5s，别和首帧渲染抢主线程）。
   * 刚水合出来的那份不重复回写；应用内保存文件时由 saveActive 清空快照（避免拿旧内容渲染）。
   */
  useEffect(() => {
    if (!project) return
    const count = loadedCountRef.current
    if (count === 0) return
    if (snapshotProjectRef.current?.digest && snapshotProjectRef.current.digest === latestDigestRef.current) return
    const timer = setTimeout(() => {
      void saveSnapshot(projectRoot, latestDigestRef.current || String(count), files, treePaths.paths, project)
    }, 1500)
    return () => clearTimeout(timer)
  }, [project, files, projectRoot, treePaths])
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
    // 2026-10-01：不再每次按键就写盘（无提示、无顺序保证，失败还会把整个应用换成启动失败页）。
    // 现在只标记"有未保存改动"，由「💾 保存」/Ctrl+S 显式写回。
    setDirtyFiles(prev => prev.has(f) ? prev : new Set(prev).add(f))
    setSaveStatus(s => (s.kind === 'saving' ? s : { kind: 'idle' }))
  }, [])

  /** 把某个文件的当前内容写回磁盘；失败时抛错（调用方决定怎么提示），同时更新保存状态 */
  const writeFileToDisk = useCallback(async (f: string, content: string): Promise<void> => {
    if (!ws.writable || !ws.writeFile) {
      const msg = '内置示例工程只读，改动不会写盘（点「📂 打开」载入自己的工程）'
      setSaveStatus({ kind: 'err', msg })
      throw new Error(msg)
    }
    setSaveStatus({ kind: 'saving' })
    try {
      await ws.writeFile(f, content)
    } catch (e) {
      // 关键：写盘失败**不能**走 setLoadError —— 那会把整个应用替换成启动失败页，
      // 用户看到的现象就是"编辑了保存不了"。这里只在保存按钮旁给出可重试的原因。
      const msg = e instanceof Error ? e.message : String(e)
      setSaveStatus({ kind: 'err', msg })
      throw new Error(msg)
    }
    // 只在这个文件"写下去的内容"仍是当前缓冲区时才清脏：
    // 写盘期间用户又敲了字，就仍然是脏的（否则会谎报已保存）
    setDirtyFiles(prev => {
      if (filesRef.current[f] !== content) return prev
      const n = new Set(prev); n.delete(f); return n
    })
    setSaveStatus({ kind: 'ok', msg: `已保存 ${f}` })
  }, [ws])

  /** 保存当前打开的文件（按钮 / Ctrl+S） */
  const saveActive = useCallback(() => {
    const f = activeFileRef.current
    if (!f) return
    // 保存后源码变了 → 快照必须作废，否则下次进入会拿旧内容渲染（快照的失效判据只看文件数/时间）
    void clearSnapshots()
    // 失败原因已经进了 saveStatus，这里不再重复弹窗
    void writeFileToDisk(f, filesRef.current[f] ?? '').catch(() => {})
  }, [writeFileToDisk])

  // Ctrl/Cmd+S 全局保存：焦点在 Monaco 里时由编辑器命令处理（EditorPanel 内），
  // 焦点在别处时落到这里；两处都要 preventDefault，否则浏览器会弹"保存网页"对话框。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        saveActive()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [saveActive])

  // 有未保存改动时离开页面给浏览器级提醒（显式保存下这是最后一道防线）。
  // 只读工程不提醒：那里根本存不了，弹了也没用。
  useEffect(() => {
    if (dirtyFiles.size === 0 || !ws.writable) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirtyFiles.size, ws.writable])

  // 换工程（ws 变化）→ 旧的"未保存"状态对新工程没有意义，清掉
  useEffect(() => {
    setDirtyFiles(new Set())
    setSaveStatus({ kind: 'idle' })
  }, [ws])

  /**
   * 助手新建文件（`create_file` 工具）。
   *
   * 边界（用户拍板）：**仅工程根内、仅新建、不覆盖**。
   * 这里再兜一道：已存在就抛（工具实现里也判过，双保险），只读工程直接抛。
   */
  const onCreateFile = useCallback(async (path: string, content: string) => {
    if (!ws.writeFile) throw new Error('当前工程是只读的（内置示例工程），不能新建文件')
    if (files[path] !== undefined) throw new Error(`${path} 已存在，助手新建工具不覆盖已有文件`)
    await ws.writeFile(path, content)
    setFiles(prev => ({ ...prev, [path]: content }))
    setCreatedPaths(prev => (prev.includes(path) ? prev : [...prev, path]))
  }, [ws, files])

  // ---- 模块功能分析（2026-10-01，R22）----
  // 结果按 `file::module` 存 localStorage 并带源码指纹：模块源码变了就标记"过时"。
  const [moduleFuncs, setModuleFuncs] = useState<ModuleFunctionMap>(
    () => parseStoredFunctions(localStorage.getItem(funcStorageKey(projectRoot))),
  )
  const [funcProgress, setFuncProgress] = useState<
    { done: number; total: number; running: boolean; error?: string } | null
  >(null)
  const funcCancelRef = useRef(false)

  // 切换工程 → 载入该工程的分析结果
  useEffect(() => {
    setModuleFuncs(parseStoredFunctions(localStorage.getItem(funcStorageKey(projectRoot))))
    setFuncProgress(null)
  }, [projectRoot])

  // 持久化（配额满等异常不能把界面打挂）
  useEffect(() => {
    try {
      localStorage.setItem(funcStorageKey(projectRoot), JSON.stringify(moduleFuncs))
    } catch { /* 忽略配额错误 */ }
  }, [moduleFuncs, projectRoot])

  /**
   * 分析一组模块的功能（**批量**：一次请求分析一批，默认 8 个）。
   * 全局按钮传 project.allModules；详情页按钮只传当前模块。可随时停止。
   */
  const analyzeModules = useCallback(async (targets: ModuleInfo[]) => {
    if (targets.length === 0 || funcProgress?.running) return
    funcCancelRef.current = false
    setFuncProgress({ done: 0, total: targets.length, running: true })
    try {
      const provider = await selectChatProvider()
      if (!provider.live) throw new Error('当前没有可用的模型（DSH 未连接）')
      let done = 0
      for (const batch of chunkModules(targets)) {
        if (funcCancelRef.current) break
        const items = batch.map(mod => {
          const src = files[mod.file] ?? ''
          const insight = getInsight(mod.file, mod.moduleName)
          syncInsights()
          return {
            mod,
            source: src,
            roughSummary: insight?.description.summary,
            logicHints: insight?.description.points.slice(0, 6),
          }
        })
        const prompt = buildAnalysisPrompt(items)
        let text = ''
        for await (const chunk of provider.stream({ history: [], message: prompt.text })) {
          if (chunk.type === 'delta') text += chunk.text
          else if (chunk.type === 'error') throw new Error(chunk.message)
        }
        const parsed = parseAnalysisResponse(text, prompt.moduleNames)
        const at = Date.now()
        setModuleFuncs(prev => {
          const next = { ...prev }
          for (const it of items) {
            const desc = parsed[it.mod.moduleName]
            if (!desc) continue
            next[funcKey(it.mod.file, it.mod.moduleName)] = {
              text: desc, at, model: provider.label, digest: moduleDigest(it.source, it.mod),
            }
          }
          return next
        })
        done += batch.length
        setFuncProgress({ done, total: targets.length, running: true })
      }
      setFuncProgress(prev => prev ? { ...prev, running: false } : null)
    } catch (e) {
      setFuncProgress(prev => ({
        done: prev?.done ?? 0, total: prev?.total ?? targets.length, running: false,
        error: e instanceof Error ? e.message : String(e),
      }))
    }
  }, [files, funcProgress?.running, getInsight, syncInsights])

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

  /**
   * 编辑器内"跳转到定义"（2026-10-01，R30）：例化模块名 / `include 文件名 / 信号名。
   * 解析在 `core/definition.ts`（纯逻辑，可冒烟），这里只提供工程数据。
   */
  const resolveDefinition = useCallback(
    (q: { file: string; line: number; token: string }): DefinitionTarget[] =>
      resolveDefinitionAt({ project, files, ...q }),
    [project, files],
  )

  /**
   * 跑一遍结构闸门：把**当前工程已载入的 RTL 文件**交给 `evaluateGate`（纯前端、不写盘）。
   * SDC 目前不进工程模型（只加载 .v/.sv/.svh/.vh）→ 不传，规则 R5 会如实标"跳过"。
   */
  /** 工程里可用的 SDC 文件（`.sdc` 本来就在 files 里 —— /fs/tree 返回全部文件） */
  /** 自动仿真（P2b）：宿主端生成 TB → verilator → 回写 lcov，然后重载覆盖率 */
  const [simGen, setSimGen] = useState<{ running: boolean; message: string }>({ running: false, message: '' })
  /** 状态机大窗口（R59）：{fsm, highlight, reason}，null=关闭 */
  const [fsmPopup, setFsmPopup] = useState<{ fsm: FsmModel; highlight: string[]; reason: string } | null>(null)
  // Esc 关闭状态机大窗口
  useEffect(() => {
    if (!fsmPopup) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setFsmPopup(null) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [fsmPopup])
  const runAutoSim = useCallback(() => {
    const moduleName = current?.moduleName ?? ''
    if (!moduleName) { setSimGen({ running: false, message: '没有选中模块：请把光标放到某个模块里，或先打开模块详情' }); return }
    setSimGen({ running: true, message: `正在为 ${moduleName} 生成 TB 并编译运行（verilator，通常 5～20 秒）…` })
    void fetch(`${API_BASE}/sim/gen-run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectRoot, module: moduleName, defines, cycles: 32 }),
    })
      .then(async (r) => ({ status: r.status, body: await r.json() as Record<string, unknown> }))
      .then(({ status, body }) => {
        if (status === 404) {
          setSimGen({ running: false, message: '宿主还没重启：/sim/gen-run 端点不存在（plugin-host 改动需重启 dsh web）' })
          return
        }
        const ok = body.ok === true
        const warn = Array.isArray(body.tbWarnings) && (body.tbWarnings as string[]).length > 0
          ? `｜警告：${(body.tbWarnings as string[]).slice(0, 2).join('；')}` : ''
        if (ok) {
          setSimGen({
            running: false,
            message: `✅ 仿真完成（${body.durationMs} ms）｜TB: ${String(body.tbPath)}｜覆盖率: ${String(body.lcovPath)}`
              + `｜时钟 ${(body.clocks as string[])?.join(',') || '无'}｜复位 ${(body.resets as { name: string }[])?.map(x => x.name).join(',') || '无'}${warn}`,
          })
          loadCoverageFrom(String(body.lcovPath ? `${projectRoot.replace(/\/$/, '')}/${String(body.lcovPath)}` : coveragePath))
        } else {
          const tail = String(body.compileTail ?? body.runTail ?? body.hint ?? '').slice(-600)
          setSimGen({ running: false, message: `❌ ${String(body.error ?? '仿真失败')}${warn}\n${tail}` })
        }
      })
      .catch((e: unknown) => setSimGen({ running: false, message: `❌ 请求失败：${String(e)}` }))
  }, [current, projectRoot, defines, coveragePath, loadCoverageFrom])
  const sdcFiles = useMemo(
    () => Object.keys(files).filter(f => /\.sdc$/i.test(f)).sort(),
    [files],
  )

  /**
   * 结构闸门 = **AI 输出前的一道约束**（R39，用户口径）：
   * 每次 AI 给出待审改动（红绿 diff）时，自动对**这份改动**跑一遍 15 条结构规则，
   * 结果直接显示在审核面板里 —— 不用手动点、也不占用右侧框图的位置。
   */
  /** 待审改动 `include 进来的头文件（按文件名后缀匹配工程内已载入文件）——闸门要求"连同头文件一起看" */
  const includeClosureOf = useCallback((text: string, file: string): Record<string, string> => {
    const out: Record<string, string> = {}
    const re = /^\s*`include\s+"([^"]+)"|^\s*`include\s+<([^>]+)>/gm
    for (const m of text.matchAll(re)) {
      const target = (m[1] ?? m[2] ?? '').trim()
      if (!target) continue
      const base = target.slice(target.lastIndexOf('/') + 1)
      const hit = Object.keys(files).find(f => f !== file
        && (f.endsWith(`/${target}`) || f === target || f.slice(f.lastIndexOf('/') + 1) === base))
      if (hit) out[hit] = files[hit]
    }
    return out
  }, [files])

  const pendingGate = useMemo(() => {
    if (!cfg.enhancements.gate.enabled || !pendingChange) return null
    const chosen = cfg.enhancements.gate.sdcFile || sdcFiles[0] || ''
    const sdcText = chosen && chosen !== '__none__' ? files[chosen] : undefined
    return evaluateGate({
      files: {
        [pendingChange.file]: pendingChange.proposed,
        ...includeClosureOf(pendingChange.proposed, pendingChange.file),
        ...(sdcText && chosen ? { [chosen]: sdcText } : {}),
      },
      sdc: sdcText,
      strict: cfg.enhancements.gate.strict,
      ruleOverrides: cfg.enhancements.gate.rules,
    })
  }, [cfg.enhancements.gate, pendingChange, files, sdcFiles, includeClosureOf])

  /** 严格模式下闸门真的拦住采纳（有 error 级问题就禁用「同意修改」） */
  const gateBlocksApprove = useMemo(
    () => cfg.enhancements.gate.enabled && cfg.enhancements.gate.strict
      && !!pendingGate && pendingGate.errors > 0,
    [cfg.enhancements.gate.enabled, cfg.enhancements.gate.strict, pendingGate],
  )

  /** 全工程体检：**浮层**（不占右侧框图位置，看完关掉）——R39 按用户口径调整 */
  const [showGatePanel, setShowGatePanel] = useState(false)
  /** 夜间任务：只读浮层（数据来自 /api/rtlcockpit/night/status；调度在 DSH 宿主） */
  const [showNightPanel, setShowNightPanel] = useState(false)
  /** 端口时序（2408.08927）：静态推导的示意波形浮层（入口在模块详情面板里） */
  const [showPortTiming, setShowPortTiming] = useState(false)
  const [fullGateReport, setFullGateReport] = useState<GateReport | null>(null)
  const [gateRunning, setGateRunning] = useState(false)
  const runFullGate = useCallback(() => {
    if (gateRunning) return
    setGateRunning(true)
    setTimeout(() => {
      try {
        const rtl = Object.fromEntries(
          Object.entries(files).filter(([f]) => /\.(v|sv|svh|vh)$/i.test(f)))
        const chosen = cfg.enhancements.gate.sdcFile || sdcFiles[0] || ''
        const sdcText = chosen && chosen !== '__none__' ? files[chosen] : undefined
        setFullGateReport(evaluateGate({
          files: sdcText && chosen ? { ...rtl, [chosen]: sdcText } : rtl,
          sdc: sdcText,
          strict: cfg.enhancements.gate.strict,
          ruleOverrides: cfg.enhancements.gate.rules,
        }))
      } finally {
        setGateRunning(false)
      }
    }, 0)
  }, [files, sdcFiles, gateRunning, cfg.enhancements.gate])

  /** 跳到某个文件的某一行（与框图跳转共用 reveal 通路：切文件 + 居中显示 + 落光标） */
  const onReveal = useCallback((file: string, line: number) => {
    setReveal({ file, line, nonce: Date.now() })
    openFileRef.current?.(file)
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
  // 2026-10-01：所有"打开某个文件"的入口都走 openFile —— 它同时负责开页签、记最近、按需读内容
  /** 切到某个文件（读入内容，记 activeFile）；**不动历史** */
  const activateFile = useCallback((path: string) => {
    if (!path) return
    setActiveFile(path)
    // 按需读入（真实工程在载入时已全量读过；这里兜住"树里点开尚未加载的文件"）
    setFiles(prev => {
      if (path in prev) return prev
      ws.readFile(path)
        .then(content => setFiles(p2 => ({ ...p2, [path]: content })))
        .catch(() => {})
      return { ...prev, [path]: '' }
    })
  }, [ws])

  /** 记一次浏览历史（同一文件不重复入历史；上限 50 条） */
  const pushNav = useCallback((path: string) => {
    setNav(prev => {
      if (prev.list[prev.idx] === path) return prev
      const list = [...prev.list.slice(0, prev.idx + 1), path]
      const capped = list.length > 50 ? list.slice(list.length - 50) : list
      return { list: capped, idx: capped.length - 1 }
    })
  }, [])

  /** 上一个 / 下一个浏览过的文件（历史里前后移动，本身不入历史） */
  const goPrevFile = useCallback(() => {
    const { list, idx } = navRef.current
    if (idx <= 0) return
    setNav({ list, idx: idx - 1 })
    clockRef.current.activity()
    activateFile(list[idx - 1])
  }, [activateFile])

  const goNextFile = useCallback(() => {
    const { list, idx } = navRef.current
    if (idx < 0 || idx >= list.length - 1) return
    setNav({ list, idx: idx + 1 })
    clockRef.current.activity()
    activateFile(list[idx + 1])
  }, [activateFile])

  /** 显式打开文件（文件树 / 检索 / 跳转 / AI）：入历史 + 更新最近列表 + 切过去 */
  const openFile = useCallback((path: string) => {
    if (!path) return
    clockRef.current.activity()
    pushNav(path)
    setRecentFiles(prev => [path, ...prev.filter(x => x !== path)].slice(0, 15))
    activateFile(path)
  }, [activateFile, pushNav])
  openFileRef.current = openFile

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
      {/* DSH 桌面窗口（Electron）：顶部让出一条 40px 的 titlebar。
          原生最小化/最大化/关闭按钮浮在页面右上角（DSH titleBarOverlay.height=40），
          不预留就会压住 `.right-tabs` 与弹幕栏按钮（2026-12-10 Windows 实测）。
          普通浏览器不渲染这条，布局与以前一致。条带本身是窗口拖动区。 */}
      {inDesktopWindow && (
        <div className="dsh-titlebar" data-testid="dsh-titlebar" aria-hidden="true">
          <span className="dsh-titlebar-brand">RTLCockpit</span>
        </div>
      )}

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
              scanning={treePaths.paths.length === 0 && !treePaths.live}
              projectRoot={projectRoot}
              activeFile={activeFile}
              onOpenFile={openFile}
              onOpenFolderPicker={() => setShowPicker(true)}
              onOpenRemote={() => setShowRemote(true)}
              includeReport={includeReport}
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
                  gateReport={pendingGate}
                  gateBlocksApprove={gateBlocksApprove}
                  file={pendingChange.file}
                  original={pendingChange.original}
                  proposed={pendingChange.proposed}
                  onApprove={onApproveChange}
                  onReject={onRejectChange}
                />
              )
              : (
                // 即使一个页签都没打开也保留 EditorPanel：页签栏右侧的「🕘 最近」
                // 正是"全部关掉后想找回刚看过的代码"时最顺手的入口，不能跟着一起消失。
                <EditorPanel
                  key={editorKey}
                  onPrevFile={goPrevFile}
                  onNextFile={goNextFile}
                  canPrev={nav.idx > 0}
                  canNext={nav.idx >= 0 && nav.idx < nav.list.length - 1}
                  navPos={{ index: nav.idx + 1, total: nav.list.length }}
                  activeFile={activeFile}
                  content={activeFile ? (files[activeFile] ?? '') : ''}
                  onSelectFile={openFile}
                  onChange={onEdit}
                  onCursor={onCursor}
                  reveal={reveal}
                  dirtyFiles={dirtyFiles}
                  writable={ws.writable}
                  onSave={saveActive}
                  saveStatus={saveStatus}
                  recentFiles={recentFiles}
                  hiddenDirty={[...dirtyFiles].filter(f => f !== activeFile).length}
                  resolveDefinition={resolveDefinition}
                  onReveal={onReveal}
                  projectForLinks={project}
                  filesForLinks={files}
              disabledRanges={pre.disabled[activeFile] ?? []}
              coverageMarks={coverageMarks}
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
              // 必须用**当前工程根**（state），不是配置里的存档值：
              // VibeChat 用它做对话历史的 localStorage key，用错就会"切换工程后历史串台"
              // （2026-10-01 实测：临时工程读到了 sample-rtl 的 10 条历史，把上下文预算吃光 → 文件被整段丢掉）
              projectRoot={projectRoot}
              activeFile={activeFile}
              fileContent={files[activeFile] ?? ''}
              projectFiles={files}
              project={project}
              onCreateFile={onCreateFile}
              writable={ws.writable}
              cursorLine={cursor?.file === activeFile ? cursor.line : undefined}
              collapsed={ui.vibeCollapsed}
              onToggleCollapsed={() => setUi(prev => ({ ...prev, vibeCollapsed: !prev.vibeCollapsed }))}
              onProposeChange={onProposeChange}
              onToggleSpeclens={() => setCfg(prev => ({
                ...prev,
                enhancements: { ...prev.enhancements, speclens: { enabled: !prev.enhancements.speclens.enabled } },
              }))}
              onOpenGatePanel={() => {
                setShowGatePanel(true)
                if (!fullGateReport) runFullGate()
              }}
              onOpenNightPanel={() => setShowNightPanel(true)}
              onToggleGate={() => setCfg(prev => {
                const enabled = !prev.enhancements.gate.enabled
                return {
                  ...prev,
                  enhancements: { ...prev.enhancements, gate: { ...prev.enhancements.gate, enabled } },
                }
              })}
              gateSummary={pendingGate ? { errors: pendingGate.errors, warns: pendingGate.warns } : null}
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
          <div className="right-tabs">
            {speclensOn && (
              <>
                <button className={rightTab === 'diagram' ? 'tab active' : 'tab'}
                        onClick={() => setUi(prev => ({ ...prev, rightTab: 'diagram' }))}>框图</button>
                <button className={rightTab === 'speclens' ? 'tab active' : 'tab'}
                        onClick={() => setUi(prev => ({ ...prev, rightTab: 'speclens' }))}>SpecLens</button>
              </>
            )}
            <span className="spacer" />
            {/* 条件编译宏设置（2026-10-16，R50）：与「找到我」同一行 —— 都是"这个面板显示什么"的工具。
                合并前这一行在两个分支里各写了一遍（speclensOn 开/关），这里统一成一处。 */}
            <DefineFilter
              macros={pre.macros}
              conditions={pre.conditions}
              totals={pre.totals}
              errors={pre.errors}
              defines={defines}
              onChange={setDefines}
              counts={{
                modules: project?.allModules.length ?? 0,
                // 实例**出现次数**（与核心回归基线同一口径）；树节点数另列，两者含义不同
                instances: project ? project.allModules.reduce((n, m) => n + m.instances.length, 0) : 0,
                nodes: project?.nodeByPath.size ?? 0,
              }}
              recomputing={recomputingDefines}
            />
            <CoveragePanel
              report={cov.report}
              source={cov.source}
              error={cov.error}
              loading={cov.loading}
              currentDefines={defines}
              modules={coverageModules}
              onReveal={(file, line) => {
                const key = resolveCoveragePath(file, Object.keys(files)).key
                if (key) setReveal({ file: key, line, nonce: Date.now() })
              }}
              onLoadText={(text, name) => setCov({ report: parseLcov(text), source: name, error: '', loading: false })}
              onLoadPath={(p) => loadCoverageFrom(p)}
              currentModule={current?.moduleName ?? ''}
              onSimulate={runAutoSim}
              simState={simGen}
              defaultPath={coveragePath}
              onReload={() => { if (coveragePath) loadCoverageFrom(coveragePath) }}
            />
            <button className="mini-btn" onClick={onFindMe} disabled={!current}>找到我</button>
            <button className="mini-btn" data-testid="analyze-all"
                    onClick={() => { if (project) void analyzeModules(project.allModules) }}
                    disabled={!project || funcProgress?.running}
                    title={funcProgress?.error
                      ? `上次分析失败：${funcProgress.error}`
                      : '用当前模型逐个分析工程内所有模块的功能，结果写进「模块详情 → 功能描述」'}>
              {funcProgress?.running
                ? `🧠 分析中 ${funcProgress.done}/${funcProgress.total}`
                : '🧠 全局功能分析'}
            </button>
            {funcProgress?.running && (
              <button className="mini-btn" data-testid="analyze-stop"
                      onClick={() => { funcCancelRef.current = true }}>停止</button>
            )}
          </div>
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
              logicByModule={insights ?? EMPTY_INSIGHTS}
              onShowDetail={onShowDetail}
              getSource={getSource}
            />
          )}
          {detailTarget && project && (() => {
            const insight = getInsight(detailTarget.file, detailTarget.moduleName)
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
                complexity={insight.complexity}
                description={insight.description}
                signalIndex={insight.signalIndex}
                domain={domain}
                mod={insight.mod}
                source={insight.src}
                lookupModule={lookupModule}
                editable={ws.writable}
                onSaveSource={async (next) => {
                  // 弹窗里的「保存」是显式动作：立即写盘并等结果（失败要如实告诉用户，
                  // 不能像以前那样同步返回、然后自己宣告"已保存 N 处"）
                  onEdit(insight.mod.file, next)
                  await writeFileToDisk(insight.mod.file, next)
                }}
                onClose={() => { setDetailTarget(null); setShowPortTiming(false) }}
                onViewInOverview={onViewInOverview}
                funcEntry={moduleFuncs[funcKey(insight.mod.file, insight.mod.moduleName)]}
                funcStale={isStale(moduleFuncs[funcKey(insight.mod.file, insight.mod.moduleName)],
                  moduleDigest(insight.src, insight.mod))}
                funcRunning={!!funcProgress?.running}
                onAnalyzeModule={() => void analyzeModules([insight.mod])}
                onShowPortTiming={() => setShowPortTiming(true)}
              onRevealLine={(line) => { if (detailTarget) setReveal({ file: detailTarget.file, line, nonce: Date.now() }) }}
              onOpenFsm={(fsm, highlight, reason) => setFsmPopup({ fsm, highlight, reason })}
              />
            )
          })()}
          {showGatePanel && (
            <div className="gate-overlay" data-testid="gate-overlay">
              <div className="gate-overlay-head">
                <b>结构闸门 · 全工程体检</b>
                <span className="gate-overlay-sub">（浮层：看完关掉，右侧框图不受影响）</span>
                <span className="spacer" />
                <button className="mini-btn" onClick={() => setShowGatePanel(false)}>关闭</button>
              </div>
              <GateView
                report={fullGateReport}
                running={gateRunning}
                strict={cfg.enhancements.gate.strict}
                fileCount={Object.keys(files).filter(f => /\.(v|sv|svh|vh)$/i.test(f)).length}
                hasSdc={!!(cfg.enhancements.gate.sdcFile || sdcFiles[0])}
                onRun={runFullGate}
                onJump={onReveal}
              />
            </div>
          )}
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

      {/* 状态机大窗口（R59）：置顶覆盖、接近全屏，宽度按需自动换列 */}
      {fsmPopup && (
        <div className="fsm-overlay" data-testid="fsm-overlay" onClick={(e) => {
          if (e.target === e.currentTarget) setFsmPopup(null)
        }}>
          <div className="fsm-modal">
            <div className="fsm-modal-head">
              <b>🧩 状态机：{fsmPopup.fsm.stateVar}</b>
              {fsmPopup.fsm.stateType && <span className="fsm-type">{fsmPopup.fsm.stateType}</span>}
              <span className="spacer" />
              <button className="mini-btn" data-testid="fsm-close" onClick={() => setFsmPopup(null)}>关闭（Esc）</button>
            </div>
            <div className="fsm-modal-body">
              <FsmDiagram fsm={fsmPopup.fsm} highlight={fsmPopup.highlight} reason={fsmPopup.reason}
                          onReveal={(line) => {
                            if (!detailTarget) return
                            setReveal({ file: detailTarget.file, line, nonce: Date.now() })
                          }} />
            </div>
          </div>
        </div>
      )}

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

      {/* 端口时序（推导）浮层：只在模块详情里点开；目标模块一旦关闭就一起收掉 */}
      {showPortTiming && detailTarget && (() => {
        const insight = getInsight(detailTarget.file, detailTarget.moduleName)
        if (!insight) return null
        return (
          <div className="pt-overlay" data-testid="port-timing-overlay">
            <PortTimingView
              mod={insight.mod}
              source={insight.src}
              onClose={() => setShowPortTiming(false)}
              onJumpLine={line => { onReveal(insight.mod.file, line) }}
            />
          </div>
        )
      })()}

      {/* 夜间任务只读浮层（固定右下角，默认不渲染 → 不影响任何既有布局/回归项） */}
      {showNightPanel && (
        <div className="night-overlay" data-testid="night-overlay">
          <NightPanel onClose={() => setShowNightPanel(false)} />
        </div>
      )}

      {showConfig && <ConfigPage cfg={cfg} sdcFiles={sdcFiles}
                                  onChange={setCfg} onClose={() => setShowConfig(false)} />}
      {/* 解析预算拦截（P2）：任何入口切换工程都先过这里，避免几千文件一次性读死界面 */}
      {budgetBlock && (
        <div className="pull-mask" data-testid="budget-block">
          <div className="pull-dialog">
            <div className="pull-head">
              <strong>⚠ 超出解析预算</strong>
              <span className="spacer" />
              <button className="mini-btn" onClick={onResetToSample} data-testid="budget-sample">恢复示例工程</button>
            </div>
            <div className="pull-body">
              <div className="remote-err" data-testid="budget-block-message">
                {parseBudgetMessage({ files: budgetBlock.files, bytes: 0 })}
              </div>
              <div className="pull-hint">
                工程：<code>{budgetBlock.root}</code>
                <br />
                现状：<b>{budgetBlock.files}</b> 个 RTL 文件（上限 {PARSE_BUDGET.files}）。
                建议换到这个工程的某个子目录（例如只放 RTL 源码的那一层）。
              </div>
              <div className="pull-actions">
                <button className="mini-btn" data-testid="budget-block-pick"
                        onClick={() => { setBudgetBlock(null); setShowPicker(true) }}>换个目录</button>
                <button className="mini-btn primary" data-testid="budget-block-force"
                        onClick={() => {
                          if (!budgetBlock) return
                          forceLoadRootRef.current = budgetBlock.root
                          setBudgetBlock(null)
                          setReloadNonce(n => n + 1)
                        }}>
                  仍然全部加载（可能很卡）
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 加载进度（分批读 + 让出事件循环，可取消） */}
      {loadProgress && (
        <div className="pull-mask" data-testid="load-progress">
          <div className="pull-dialog" style={{ width: 420 }}>
            <div className="pull-body">
              <div className="pull-summary">
                正在加载工程：{loadProgress.done}/{loadProgress.total} 个文件
              </div>
              <div className="pull-bar">
                <div className="pull-bar-fill"
                     style={{ width: `${Math.round((loadProgress.done / Math.max(1, loadProgress.total)) * 100)}%` }} />
              </div>
              <div className="pull-actions">
                <button className="mini-btn" data-testid="load-cancel"
                        onClick={() => { cancelledRef.current = true }}>取消加载</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showPicker && (
        <DirectoryPicker
          initialPath={isAbsoluteProjectRoot(projectRoot) ? projectRoot : undefined}
          onCancel={() => setShowPicker(false)}
          onPick={onPickProject}
        />
      )}
      {showRemote && (
        <RemoteSshPanel
          onClose={() => setShowRemote(false)}
          onOpenLocal={(abs) => { setShowRemote(false); onPickProject(abs) }}
        />
      )}
    </div>
  )
}
