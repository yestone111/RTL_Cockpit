// 模块层次框图（v1.0 §4：D3 tree layout + SVG，不用 Mermaid、不用 force）
// 修 14：同层超阈值分组；修 15：跟随模式语义 + 同文件高亮；修 17：找到我合并语义
// 修 9：时钟域三级着色；v1.0 §5.2：时钟/复位树边随展开显示

import { useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties } from 'react'
import * as d3 from 'd3'
import type { GenerateFrame, InstanceNode } from '../../core/types'
import type { Project } from '../../core/project'
import type { DomainInfo } from '../../core/clock'
import { classifySignal } from '../../core/clock'
import type { CockpitConfig } from '../../core/config'
import {
  analyzeModuleConnections, layoutFlowGraph, visibleConnectionEdges, type ConnectionEdge, type LogicKind,
} from '../../core/signalFlow'
import { classifySignalRole, orderInstancesByMainline, splitEdgesByRole } from '../../core/mainline'
import { pruneChain, scopesWithInternal, traceSignalChain, type ChainRole } from '../../core/signalChain'
import { buildSignalIndex } from '../../core/signalIndex'
import type { LogicGroup, LogicItem, ModuleLogicAnalysis } from '../../core/logicAnalyzer'
import { CATEGORY_META } from '../../core/logicAnalyzer'
import type { ModuleInfo } from '../../core/types'

export interface CurrentModule { moduleName: string; file: string }
export interface ModuleRef { moduleName: string; file: string; pathId?: string }

export interface ModuleInsight {
  analysis: ModuleLogicAnalysis
}

interface DNode {
  id: string
  label: string
  sublabel: string
  node?: InstanceNode
  mod?: ModuleInfo
  groupMembers?: InstanceNode[]
  logicGroup?: LogicGroup
  logicItem?: LogicItem
  /** generate 分组节点（把同一 generate 块内的实例收拢成一个可见组框） */
  genGroup?: GenerateFrame
  /**
   * 组节点（generate 组 / 修 14 同模块分组）所辖真实实例的 pathId 列表。
   * 折叠时 children 为空，仍要靠它继承成员的时钟/复位域——否则组框不会
   * 跟着高亮，连到它的边也会因为“查不到域”而淡化，看起来像断线。
   */
  memberPaths?: string[]
  /**
   * 纯逻辑组/逻辑条目直接给出的域提示。
   * 由敏感表（posedge clk / rising_edge(clk)）经模块端口→域映射算出，
   * 这样多时钟模块里的逻辑块也能落到正确的时钟域上。
   */
  domainsHint?: string[]
  children: DNode[]
  hasRealChildren: boolean
}

/** 从敏感表文本里取事件控制信号名（posedge/negedge clk、rising_edge(clk)） */
function sensitivitySignals(text?: string): string[] {
  if (!text) return []
  const out: string[] = []
  const re = /\b(?:posedge|negedge)\s+([A-Za-z_]\w*)|\b(?:rising_edge|falling_edge)\s*\(\s*([A-Za-z_]\w*)\s*\)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    const sig = m[1] ?? m[2]
    if (sig && !out.includes(sig)) out.push(sig)
  }
  return out
}

/** 递归收集一组显示节点所辖的真实实例 pathId */
function collectMemberPaths(dns: DNode[]): string[] {
  const out: string[] = []
  const walk = (x: DNode) => {
    if (x.node) { out.push(x.node.pathId); return }
    if (x.memberPaths) { out.push(...x.memberPaths); return }
    for (const c of x.children) walk(c)
  }
  for (const d of dns) walk(d)
  return out
}

const GEN_KIND_LABEL: Record<GenerateFrame['kind'], string> = {
  for: 'generate for',
  if: 'generate if',
  case: 'generate case',
  block: 'generate block',
  generate: 'generate',
}

/** generate 分组的唯一键（同标签同名不同行也区分） */
function genKeyOf(f: GenerateFrame): string {
  return `${f.kind}|${f.label}|${f.line}`
}

/** 取一个显示节点所属的 generate 上下文（修 14 的虚拟分组节点取其成员的代表） */
function framesOf(dn: DNode): GenerateFrame[] {
  if (dn.node) return dn.node.generatePath ?? []
  if (dn.groupMembers && dn.groupMembers.length > 0) return dn.groupMembers[0].generatePath ?? []
  return []
}

const NODE_W = 176
const NODE_H = 46
const X_GAP = 240
const Y_GAP = 62
/** 平行四边形（纯逻辑节点）的水平倾斜量 */
const SKEW = 16

function parallelogramPoints(w: number, h: number, skew = SKEW): string {
  // 上边从 skew 开始，下边在 w-skew 结束 → 左右两条斜边
  return `${skew},0 ${w},0 ${w - skew},${h} 0,${h}`
}

function domainHue(id: string): number {
  let h = 0
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360
  return h
}

function nodeFill(info: DomainInfo | undefined, enabled: boolean): { fill: string; dashed: boolean } {
  if (!enabled || !info || !info.clockId || info.clockCert === 'unknown')
    return { fill: '#e8e8ec', dashed: info?.clockCert === 'unknown' && !!info }
  const hue = domainHue(info.clockId)
  if (info.clockCert === 'certain') return { fill: `hsl(${hue} 45% 85%)`, dashed: false }
  return { fill: `hsl(${hue} 45% 88% / 0.55)`, dashed: true } // inferred：半透明 + 虚线（修 9）
}



/** 修 14：同层子节点超过 groupSize 时，按 moduleName 分组成虚拟节点 */
function groupChildren(
  children: InstanceNode[],
  parentPath: string,
  groupSize: number,
  expanded: Set<string>,
  buildChild: (c: InstanceNode) => DNode,
): DNode[] {
  if (children.length <= groupSize) return children.map(buildChild)
  const out: DNode[] = []
  const byMod = new Map<string, InstanceNode[]>()
  for (const c of children) {
    const list = byMod.get(c.moduleName) ?? []
    list.push(c)
    byMod.set(c.moduleName, list)
  }
  for (const [mod, list] of byMod) {
    if (list.length <= groupSize) { out.push(...list.map(buildChild)); continue }
    const gid = `${parentPath}#group:${mod}`
    if (expanded.has(gid)) {
      out.push(...list.map(buildChild))
    } else {
      out.push({
        id: gid, label: `+${list.length} 个实例`, sublabel: mod,
        groupMembers: list, memberPaths: list.map(c => c.pathId),
        children: [], hasRealChildren: false,
      })
    }
  }
  return out
}

/** 框图视图：框架结构 / 信号流向 / 时钟树 / 复位树 */
export type DiagramView = 'structure' | 'flow' | 'clock' | 'reset'

export const VIEW_LABEL: Record<DiagramView, string> = {
  structure: '代码框架',
  flow: '信号流向',
  clock: '时钟树',
  reset: '复位树',
}

interface Props {
  project: Project
  domains: Map<string, DomainInfo>
  view: DiagramView
  current: CurrentModule | null
  currentFile: string
  cfg: CockpitConfig['diagram']
  expanded: Set<string>
  onToggleExpand: (pathId: string) => void
  onViewChange: (v: DiagramView) => void
  onJumpToSource: (node: InstanceNode) => void
  findMeNonce: number
  /** 模块内部逻辑分析（key = file::moduleName） */
  logicByModule: Map<string, ModuleInsight>
  onShowDetail: (ref: ModuleRef) => void
  /** 取某文件的源码（信号清单 / 全链路追踪用） */
  getSource: (file: string) => string
}


/** 门级/选择器节点的符号文字 */
const GATE_GLYPH: Record<LogicKind, string> = {
  mux: 'MUX', and: '&', or: '≥1', not: '1', xor: '=1', seq: 'REG', arith: '+', other: '',
}

/**
 * 按逻辑类型给出节点外框：
 * - 选择器 → 梯形（MUX 符号）
 * - 与/或/非/异或 → 门电路符号
 * - 其余（寄存器/算术/复杂表达式）→ 平行四边形
 */
function flowShape(kind: LogicKind, W: number, H: number): JSX.Element | null {
  const common = { fill: '#fdf6e3', stroke: '#c9a24a', strokeWidth: 1.3 }
  switch (kind) {
    case 'mux':
      return <path d={`M 0 0 L ${W} ${H * 0.24} L ${W} ${H * 0.76} L 0 ${H} Z`} {...common} />
    case 'and':
      return <path d={`M 0 0 H ${W - 24} A ${H / 2} ${H / 2} 0 0 1 ${W - 24} ${H} H 0 Z`} {...common} />
    case 'or':
      return (
        <path d={`M 0 0 Q ${W * 0.45} 2 ${W - 4} ${H / 2} Q ${W * 0.45} ${H - 2} 0 ${H}`
          + ` Q ${W * 0.18} ${H / 2} 0 0 Z`} {...common} />
      )
    case 'xor':
      return (
        <g>
          <path d={`M 0 0 Q ${W * 0.45} 2 ${W - 14} ${H / 2} Q ${W * 0.45} ${H - 2} 0 ${H}`
            + ` Q ${W * 0.18} ${H / 2} 0 0 Z`} {...common} />
          <path d={`M -7 0 Q ${W * 0.12} ${H / 2} -7 ${H}`} fill="none" stroke="#c9a24a" strokeWidth={1.3} />
        </g>
      )
    case 'not':
      return (
        <g>
          <path d={`M 0 0 L ${W - 18} ${H / 2} L 0 ${H} Z`} {...common} />
          <circle cx={W - 11} cy={H / 2} r={6} fill="#fdf6e3" stroke="#c9a24a" strokeWidth={1.3} />
        </g>
      )
    default:
      // 其余逻辑：平行四边形（与代码框架视图里的纯逻辑块一致）
      return <polygon points={parallelogramPoints(W, H)} {...common} />
  }
}

const CHAIN_ROLE_TEXT: Record<ChainRole, string> = {
  'port-in': '输入端口',
  'port-out': '输出端口',
  'port-inout': '双向端口',
  internal: '内部信号',
}

export default function DiagramPanel(p: Props) {
  const svgRef = useRef<SVGSVGElement>(null)
  const contentRef = useRef<SVGGElement>(null)
  const zoomRef = useRef<d3.ZoomBehavior<SVGSVGElement, unknown> | null>(null)
  const [transform, setTransform] = useState<d3.ZoomTransform>(d3.zoomIdentity)
  // 时钟树/复位树：图例里选中的域（点击信号名联动高亮框图与走线）
  const [activeDomain, setActiveDomain] = useState<string | null>(null)
  useEffect(() => { setActiveDomain(null) }, [p.view, p.project])

  // 信号流向视图：用户手动选择的模块（null = 跟随光标所在模块）
  const [flowPick, setFlowPick] = useState<string | null>(null)
  // 选中的信号（点选后追踪全链路；null = 显示该模块的数据流总览）
  const [flowSignal, setFlowSignal] = useState<string | null>(null)
  // 已展开内部逻辑的模块作用域（点节点右上角 + 展开）
  const [expandedScopes, setExpandedScopes] = useState<Set<string>>(() => new Set())
  // 已“引出来”的模块作用域：初始只有所选模块，靠左右箭头逐级引出前后模块
  const [revealedScopes, setRevealedScopes] = useState<Set<string>>(() => new Set())
  const [sigFilter, setSigFilter] = useState('')

  // 自适应窗口：默认开启；用户手动缩放/平移后自动关闭，点“自适应”恢复
  const [autoFit, setAutoFit] = useState(true)
  /**
   * 结构框图里显示**实例间数据连线**（2026-10-01，R23）。
   * 背景：用户问"o_act_data 不是连到 ep_act_ingress 么？结构框图中怎么没有" ——
   * 结构视图只画层次，实例间关系只在"信号流向"视图里、且要三个条件才出现。这里直接画出来。
   * 默认开；连线多时只标注数量、不逐条写信号名（避免糊成一团）。
   */
  const [showConns, setShowConns] = useState(true)
  /** 悬停的节点：只强调与它相关的连线并显示信号名（避免几十条标签糊在一起） */
  const [hoverPathId, setHoverPathId] = useState<string | null>(null)
  const autoFitRef = useRef(autoFit)
  autoFitRef.current = autoFit

  /**
   * 构建一个模块节点自身的纯逻辑归纳块（平行四边形）。
   * 展开状态按“父节点 pathId + 逻辑类别”键控，各视图通用。
   */
  const buildLogicGroups = (n: InstanceNode): DNode[] => {
    const insight = p.logicByModule.get(`${n.file}::${n.moduleName}`)
    if (!insight) return []
    // 时钟/复位树视图：逻辑组要能跟着所属域一起高亮。
    // 优先用敏感表把逻辑块落到具体时钟/复位域；无敏感表时继承所在模块实例的域。
    const info = p.domains.get(n.pathId)
    const portMap = p.view === 'clock' ? info?.clockPorts
      : p.view === 'reset' ? info?.resetPorts : undefined
    const fallback = p.view === 'clock' ? (info?.clockIds ?? [])
      : p.view === 'reset' ? (info?.resetIds ?? []) : []
    const wantKind = p.view === 'reset' ? 'reset' : 'clock'

    return insight.analysis.groups.map(g => {
      const meta = CATEGORY_META[g.category]
      const gid = `${n.pathId}#logic:${g.category}`
      const groupOpen = p.expanded.has(gid)

      const own = new Set<string>()
      for (const it of g.items) {
        for (const sig of sensitivitySignals(it.sensitivity)) {
          const mapped = portMap?.[sig]
          if (mapped) own.add(mapped)
          else if (classifySignal(sig) === wantKind) own.add(sig)
        }
      }
      const domainsHint = (p.view === 'clock' || p.view === 'reset')
        ? (own.size > 0 ? [...own] : fallback)
        : undefined

      const itemNodes: DNode[] = g.items.map(it => ({
        id: `${gid}#item:${it.id}`,
        label: it.kind,
        sublabel: it.summary,
        logicItem: it,
        domainsHint,
        memberPaths: [n.pathId],
        children: [],
        hasRealChildren: false,
      }))
      return {
        id: gid,
        label: `${meta.icon} ${meta.label}`,
        sublabel: `${g.items.length} 处纯逻辑`,
        logicGroup: g,
        domainsHint,
        memberPaths: [n.pathId],
        children: groupOpen ? itemNodes : [],
        hasRealChildren: true,
      }
    })
  }

  /**
   * 把显示节点按 generate 上下文逐层包成组框（图形上表现为可展开的堆叠组）。
   *
   * 展开语义与其它节点相反：**默认展开**（直接看到组内实例），点一下折叠——
   * 所以“id 出现在 expanded 集合里”表示该组被折叠。这样既能看到 generate 分了
   * 几组，又不会把原本一眼可见的实例默认藏起来。
   */
  const wrapByGenerate = (dnodes: DNode[], parentPath: string, depth: number): DNode[] => {
    const out: DNode[] = []
    const done = new Set<string>()
    for (const dn of dnodes) {
      const frames = framesOf(dn)
      if (frames.length <= depth) { out.push(dn); continue }
      const f = frames[depth]
      const key = genKeyOf(f)
      if (done.has(key)) continue
      done.add(key)
      const members = dnodes.filter(x => {
        const fx = framesOf(x)[depth]
        return !!fx && genKeyOf(fx) === key
      })
      const gid = `${parentPath}#gen:${key}`
      const collapsed = p.expanded.has(gid)
      const instCount = members.reduce(
        (s, m) => s + (m.node ? 1 : m.groupMembers?.length ?? 0), 0,
      )
      const iter = f.count !== undefined ? ` ×${f.count} 组` : f.bound ? ` ×${f.bound} 组` : ''
      out.push({
        id: gid,
        label: f.label || GEN_KIND_LABEL[f.kind],
        sublabel: `${GEN_KIND_LABEL[f.kind]}${iter} · ${instCount} 条实例化`,
        genGroup: f,
        // 记录所辖实例：折叠时也要能继承成员的时钟/复位域
        memberPaths: collectMemberPaths(members),
        children: collapsed ? [] : wrapByGenerate(members, parentPath, depth + 1),
        hasRealChildren: true,
      })
    }
    return out
  }

  // 显示树构建：每个模块节点下，子模块（矩形）之后直接挂纯逻辑归纳块（平行四边形）
  const displayForest = useMemo(() => {
    const build = (n: InstanceNode): DNode => {
      const childInstances = p.expanded.has(n.pathId) ? n.children : []
      const flatDnodes = groupChildren(
        childInstances, n.pathId, p.cfg.groupSize, p.expanded, build,
      )
      // generate 结构可见化：把同组实例包进 generate 组框
      const instanceDnodes = wrapByGenerate(flatDnodes, n.pathId, 0)
      // 节点展开后挂纯逻辑组
      const logicDnodes = p.expanded.has(n.pathId) ? buildLogicGroups(n) : []
      return {
        id: n.pathId, label: n.instanceName, sublabel: n.moduleName, node: n,
        children: [...instanceDnodes, ...logicDnodes],
        hasRealChildren: n.children.length > 0 || logicDnodes.length > 0,
      }
    }
    return p.project.roots.map(build)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.project, p.expanded, p.cfg.groupSize, p.logicByModule, p.view, p.domains])

  // D3 布局
  /**
   * 每个模块的实例间连线缓存（结构视图布局与连线渲染都要用；避免重复分析）。
   */
  const edgesByModule = useMemo(() => {
    const m = new Map<string, ConnectionEdge[]>()
    if (!p.project) return m
    for (const mod of p.project.allModules) {
      m.set(mod.moduleName, analyzeModuleConnections(mod, n => p.project.moduleIndex.get(n)?.[0]))
    }
    return m
  }, [p.project])

  /**
   * 结构视图布局：**以数据流为主线**（2026-10-01，R24）。
   *
   * 与 d3.tree 的区别：同一父模块下的子实例不再都落在"同一列"，
   * 而是按**主线层级**分列 —— 主线（名字带 data/din/dout/payload/wdata/rdata）从左到右排开，
   * 其余（配置/握手/时钟复位）统一放到主线右侧的那一列。
   * 每个子树在自己的垂直带里递归布局；父节点垂直居中于其子节点。
   */
  const structureLayout = useMemo(() => {
    if (p.view !== 'structure') return null
    type LNode = { data: { dn: DNode }; x: number; y: number }
    const nodes: LNode[] = []
    const links: { source: LNode; target: LNode }[] = []
    const GAP_Y = 20
    /**
     * ⚠ 坐标系：渲染器用 `translate(d.y - W/2, d.x - H/2)` ——
     * **d.y 是 SVG 的 x（列/深度）**，**d.x 是 SVG 的 y（行/广度）**。写反过一次，实测才发现。
     */
    const place = (dn: DNode, col: number, row: number): LNode => {
      const n = { data: { dn }, x: row, y: col * X_GAP }
      nodes.push(n)
      return n
    }
    /** 每一列自己的"下一个空行"，避免同列节点重叠 */
    const nextFree = new Map<number, number>()
    const takeRow = (col: number, desired: number): number => {
      const r = Math.max(desired, nextFree.get(col) ?? desired)
      nextFree.set(col, r + Y_GAP)
      return r
    }
    /** 收集该子树里可见的实例名（穿 generate / 同层分组包装） */
    const instNamesUnder = (dn: DNode, acc: string[] = []): string[] => {
      if (dn.node) acc.push(dn.node.instanceName)
      for (const c of dn.children) instNamesUnder(c, acc)
      return acc
    }

    /**
     * 递归布局。返回该子树占据的最下行（用于把"其余实例"放到主线下方）。
     *
     * 布局规则（用户口径）：
     *   · **主线**（名字带 data/din/dout/payload/wdata/rdata）按数据流层级**同排向右**递进 ——
     *     `ep_msg_demux --act_data--> ep_act_ingress --x_wr_data--> tc_quad …` 就是一条横线；
     *   · **其余**（配置/握手/时钟复位）排在主线下方、父节点右侧那一列；
     *   · 每一列有自己的行游标，保证同列不重叠。
     */
    const layoutOne = (dn: DNode, col: number, desiredRow: number): { node: LNode; bottom: number } => {
      const row = takeRow(col, desiredRow)
      const me = place(dn, col, row)
      let bottom = row
      const kids = dn.children
      if (kids.length === 0) return { node: me, bottom }
      /**
       * 包装节点（generate 组框 / 同层分组）**不额外占一列**：
       * 它只是把下面几个实例框起来，如果也加一列，`i_tc_quad` 这种"被 generate 包着的主线实例"
       * 就会被推到下游实例右边（实测：tc_quad 跑到 up_result 右侧，方向反了）。
       * 所以包装节点的子节点列偏移乘 0 —— 直接落在包装节点自己那一列。
       */
      const childBase = (dn.genGroup || dn.groupMembers) ? 0 : 1

      // 计算子节点的列偏移：主线取层级，其余取 0（紧跟父节点右侧那一列）
      const offsets = new Map<DNode, number>()
      let hasMainline = false
      if (dn.node && kids.length > 0) {
        const edges = edgesByModule.get(dn.node.moduleName) ?? []
        const allNames: string[] = []
        for (const k of kids) instNamesUnder(k, allNames)
        const ord = orderInstancesByMainline(allNames, edges)
        for (const k of kids) {
          const names = instNamesUnder(k)
          let off = 0
          for (const n of names) if (ord.level.has(n)) off = Math.max(off, ord.level.get(n)! + 1)
          // off = 0 表示"不在主线上"或"主线第 0 级"；用 level.has 区分
          const onMain = names.some(n => ord.level.has(n))
          if (onMain) hasMainline = true
          offsets.set(k, onMain ? off : 0)
        }
      }
      const onMainline = (k: DNode): boolean => (offsets.get(k) ?? 0) > 0
      const mainKids = kids.filter(onMainline)
        .sort((a, b) => (offsets.get(a) ?? 0) - (offsets.get(b) ?? 0) || kids.indexOf(a) - kids.indexOf(b))
      const restKids = kids.filter(k => !onMainline(k))

      // ① 主线：与父节点**同一排**，按层级向右递进
      for (const k of mainKids) {
        const r = layoutOne(k, col + (offsets.get(k) ?? 1) * childBase, row)
        links.push({ source: me, target: r.node })
        bottom = Math.max(bottom, r.bottom)
      }
      // ② 其余：父节点右侧那一列，从主线下方开始往下堆
      let restCursor = Math.max(row + Y_GAP, bottom + GAP_Y)
      for (const k of restKids) {
        const r = layoutOne(k, col + 1 * childBase, restCursor)
        links.push({ source: me, target: r.node })
        bottom = Math.max(bottom, r.bottom)
        restCursor = r.bottom + GAP_Y
      }
      void hasMainline
      return { node: me, bottom }
    }

    let cursor = 0
    for (const dn of displayForest) {
      const r = layoutOne(dn, 0, cursor)
      cursor = r.bottom + Y_GAP * 2
    }
    return { nodes, links }
  }, [p.view, displayForest, edgesByModule])

  const treeLayout = useMemo(() => {
    interface H { id: string; dn: DNode; children?: H[] }
    const toH = (dn: DNode): H => ({ id: dn.id, dn, children: dn.children.map(toH) })
    const virtualRoot: H = { id: '__root__', dn: { id: '__root__', label: '', sublabel: '', children: [], hasRealChildren: false }, children: displayForest.map(toH) }
    const root = d3.hierarchy(virtualRoot)
    const tree = d3.tree<H>().nodeSize([Y_GAP, X_GAP])
    tree(root)
    const nodes = root.descendants().filter(d => d.data.id !== '__root__')
    const links = root.links().filter(l => l.source.data.id !== '__root__')
    return { nodes, links }
  }, [displayForest])

  /** 视图 → 布局：结构视图走"数据流分层"（R24），时钟/复位树继续用 d3.tree */
  const layout = (p.view === 'structure' && structureLayout ? structureLayout : treeLayout) as
    typeof treeLayout

  /**
   * 结构视图的**实例间连线**（R23）。
   *
   * 只画"两端都可见"的边：父节点已展开、且两个子实例都渲染成了独立节点
   * （被"同层分组"折叠成 `+N 个实例` 的实例不算 —— 它们没有独立坐标）。
   */
  const structureConns = useMemo(() => {
    if (p.view !== 'structure' || !showConns) return { edges: [], truncated: false, total: 0, labelCap: 0 }
    const pos = new Map<string, { x: number; y: number; w: number; h: number }>()
    for (const n of layout.nodes) {
      const dn = n.data.dn
      if (!dn.node) continue
      // 结构视图节点中心 = (d3.y, d3.x)（布局把 x 映射到 SVG 的 y，是"自左向右"的树）
      pos.set(dn.node.pathId, { x: n.y ?? 0, y: n.x ?? 0, w: NODE_W, h: NODE_H })
    }
    const out: { from: string; to: string; signal: string; title: string }[] = []
    let total = 0
    let truncated = false
    for (const n of layout.nodes) {
      const dn = n.data.dn
      const node = dn.node
      if (!node || !p.expanded.has(node.pathId) || node.children.length === 0) continue
      const mod = p.project.moduleIndex.get(node.moduleName)?.[0]
      if (!mod) continue
      /**
       * 可见子实例：**递归穿过 generate 组框 / 同层分组包装**收集 ——
       * 只取直接子节点会漏掉"被 generate 包着的主线实例"（实测 tc_quad 在包装里，
       * 于是 `x_wr_data`/`ur_ye_wdata` 两条主线边都没画出来）。
       */
      const childDn = new Map<string, DNode>()
      const collect = (c: DNode): void => {
        if (c.node) childDn.set(c.node.instanceName, c)
        for (const g of c.children) collect(g)
      }
      for (const c of dn.children) collect(c)
      const visible = [...childDn.keys()]
      if (visible.length < 2) continue
      const r = visibleConnectionEdges(mod, m => p.project.moduleIndex.get(m)?.[0], visible)
      total += r.total
      if (r.truncated) truncated = true
      for (const e of r.edges) {
        const a = childDn.get(e.fromInstance)
        const b = childDn.get(e.toInstance)
        if (!a || !b || !pos.has(a.node!.pathId) || !pos.has(b.node!.pathId)) continue
        out.push({
          from: a.node!.pathId, to: b.node!.pathId, signal: e.signal,
          title: `${e.signal}: ${e.fromInstance}.${e.fromPort} → ${e.toInstance}.${e.toPort}`,
        })
      }
    }
    // 每个模块的连线数决定"要不要写信号名"：多则只画线（避免标签糊在一起）
    return { edges: out, truncated, total, labelCap: 12 }
  }, [p.view, showConns, layout, p.project, p.expanded])

  /** 结构视图的节点中心坐标表（连线渲染用；与 structureConns 同一口径） */
  const npos = useMemo(() => {
    const m = new Map<string, { x: number; y: number; w: number; h: number }>()
    if (p.view !== 'structure') return m
    for (const n of layout.nodes) {
      const dn = n.data.dn
      if (dn.node) m.set(dn.node.pathId, { x: n.y ?? 0, y: n.x ?? 0, w: NODE_W, h: NODE_H })
    }
    return m
  }, [p.view, layout])

  /**
   * 结构视图连线 → 可直接渲染的数据（R23）。
   * 坐标取自 `npos`（节点中心）；同一列的兄弟节点用"右侧绕行"的贝塞尔，避开节点框。
   */
  const structureConnPaths = useMemo(() => {
    if (p.view !== 'structure' || !showConns) return []
    const bulge = 34
    const defaultLabel = structureConns.total <= structureConns.labelCap
    const out: {
      key: string; d: string; title: string; signal: string
      lx: number; ly: number; showLabel: boolean; hot: boolean; main: boolean
    }[] = []
    for (const [i, e] of structureConns.edges.entries()) {
      const hot = hoverPathId !== null && (e.from === hoverPathId || e.to === hoverPathId)
      const role = classifySignalRole(e.signal)
      const main = role === 'data'
      // 悬停时只强调相关连线（其余淡出），并强制显示信号名 —— 这是回答"这个实例连到谁"的关键
      // 悬停时只留与它相关；**主线永远保留**（那是要看的主干）
      if (hoverPathId !== null && !hot && !main) continue
      const a = npos.get(e.from)
      const b = npos.get(e.to)
      if (!a || !b) continue
      const ax = a.x + a.w / 2
      const ay = a.y
      const bx = b.x + b.w / 2
      const by = b.y
      out.push({
        key: `conn:${e.from}->${e.to}:${e.signal}:${i}`,
        d: `M ${ax + a.w / 2} ${ay} C ${ax + a.w / 2 + bulge} ${ay}, ${bx + b.w / 2 + bulge} ${by}, ${bx + b.w / 2} ${by}`,
        title: `${e.title}${main ? '（数据主线）' : ''}`,
        signal: e.signal,
        lx: (ax + bx) / 2 + bulge + 4,
        ly: (ay + by) / 2 + 3,
        // 主线**始终**标注信号名（数量少、且是要看的主干）；次要只在悬停或很少时标
        showLabel: main || hot || defaultLabel,
        hot,
        main,
      })
    }
    return out
  }, [p.view, showConns, structureConns, npos, hoverPathId])

  /** 自适应：计算内容包围盒，缩放平移使全部节点居中适配 SVG 视口 */
  const fitToView = () => {
    const svg = svgRef.current
    const content = contentRef.current
    if (!svg || !content || !zoomRef.current) return
    const box = content.getBBox()
    if (!(box.width > 0) || !(box.height > 0)) return
    const vw = svg.clientWidth
    const vh = svg.clientHeight
    const pad = 48
    // 留边后取等比缩放；限制在 zoom scaleExtent 内
    const k = Math.max(0.15, Math.min(2.5,
      Math.min((vw - pad * 2) / box.width, (vh - pad * 2) / box.height)))
    const t = d3.zoomIdentity
      .translate(vw / 2 - k * (box.x + box.width / 2), vh / 2 - k * (box.y + box.height / 2))
      .scale(k)
    d3.select(svg).call(zoomRef.current.transform as never, t as never)
  }

  const fitRef = useRef(fitToView)
  fitRef.current = fitToView

  // zoom 行为
  useEffect(() => {
    if (!svgRef.current) return
    const zoom = d3.zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.15, 2.5])
      .on('zoom', e => {
        setTransform(e.transform)
        // 仅用户交互（滚轮/拖拽）触发的 zoom 才退出自适应；程序 transform 无 sourceEvent
        if (e.sourceEvent) setAutoFit(false)
      })
    zoomRef.current = zoom
    d3.select(svgRef.current).call(zoom)
    return () => { d3.select(svgRef.current!).on('.zoom', null) }
  }, [])

  const centerOn = (x: number, y: number) => {
    // 用户主动“找到我”定位，退出自适应，避免随后被自动 fit 覆盖
    setAutoFit(false)
    const svg = svgRef.current
    if (!svg || !zoomRef.current) return
    const { width, height } = svg.getBoundingClientRect()
    const t = d3.zoomIdentity.translate(width / 2 - y * transform.k, height / 2 - x * transform.k).scale(transform.k)
    const sel = d3.select(svg)
    if (p.cfg.animation) sel.transition().duration(600).call(zoomRef.current.transform as never, t as never)
    else sel.call(zoomRef.current.transform as never, t as never)
  }

  // 找到我（修 17：合并语义由 App 层 expandPathTo 保证，这里负责滚动定位）
  useEffect(() => {
    if (p.findMeNonce === 0 || !p.current) return
    const target = layout.nodes.find(d =>
      d.data.dn.node?.moduleName === p.current!.moduleName && d.data.dn.node?.file === p.current!.file)
    if (target) centerOn(target.x ?? 0, target.y ?? 0)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.findMeNonce])

  // 自适应：布局内容变化（展开/折叠、跟随切换、新文件注入等）且处于 autoFit 时，
  // 在 DOM 渲染后重新适配窗口。
  useEffect(() => {
    if (autoFit) fitRef.current()
  }, [layout, autoFit])

  // 自适应：SVG 视口尺寸变化（窗口/分隔条调整）时重新 fit
  useEffect(() => {
    const svg = svgRef.current
    if (!svg || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (autoFitRef.current) fitRef.current()
    })
    ro.observe(svg)
    return () => ro.disconnect()
  }, [])

  /** 点击“自适应”按钮：立即 fit 并保持 autoFit */
  const onClickFit = () => {
    setAutoFit(true)
    fitRef.current()
  }

  // 曲线：水平三次贝塞尔（v1.0 §4.4：曲线，不要直线——直线为配置项备选）
  const linkPath = (sx: number, sy: number, tx: number, ty: number): string => {
    if (p.cfg.linkStyle === 'straight') return `M${sx},${sy} L${tx},${ty}`
    const mx = (sx + tx) / 2
    return `M${sx},${sy} C${mx},${sy} ${mx},${ty} ${tx},${ty}`
  }

  const isCurrentNode = (n?: InstanceNode) =>
    !!n && !!p.current && n.moduleName === p.current.moduleName && n.file === p.current.file
  const isCurrentDn = (dn: DNode) =>
    !!p.current &&
    ((!!dn.node && dn.node.moduleName === p.current.moduleName && dn.node.file === p.current.file)
      || (!!dn.mod && dn.mod.moduleName === p.current.moduleName && dn.mod.file === p.current.file))

  const LOGIC_FILL: Record<string, string> = {
    clocking: '#e8f0fb',
    register: '#eaf6ec',
    control: '#f7f0e2',
    datapath: '#f5e9f4',
    glue: '#eef0f2',
  }

  const renderNode = (d: d3.HierarchyPointNode<{ id: string; dn: DNode }>) => {
    const dn = d.data.dn
    const info = dn.node ? p.domains.get(dn.node.pathId) : undefined
    const { fill, dashed } = nodeFill(info, p.cfg.clockDomainColor)
    const cur = isCurrentDn(dn)
    const isGroup = !!dn.groupMembers
    const isLogicGroup = !!dn.logicGroup
    const isLogicItem = !!dn.logicItem
    const isGenGroup = !!dn.genGroup
    const isModule = !isGroup && !isLogicGroup && !isLogicItem && !isGenGroup

    // 全览：模块节点可展开/折叠（含子模块或纯逻辑）；
    // 跟随/全览：纯逻辑归纳组都可展开查看每条逻辑；generate 组任何模式都可折叠
    const expandable = isGenGroup || dn.hasRealChildren || isGroup || isLogicGroup
    // generate 组默认展开：集合里有它表示“已折叠”
    const isOpen = isGenGroup || isLogicGroup
      ? (isGenGroup ? !p.expanded.has(dn.id) : p.expanded.has(dn.id))
      : p.expanded.has(dn.id)

    const rectFill = isGenGroup ? '#f3f0fd'
      : isGroup ? '#f5f0e6'
      : isLogicGroup ? LOGIC_FILL[dn.logicGroup!.category] ?? '#f0f0f4'
      : isLogicItem ? '#fbfbfd'
      : fill
    // 时钟树/复位树视图：节点描边跟着所属域走（组节点继承成员域）
    const domIds = domainIdsOf(dn)
    // 时钟/复位树视图下域色优先（纯逻辑组也要跟着域变色）；其它视图保持原样
    const domStroke = (p.view === 'clock' || p.view === 'reset') && domIds.length >= 1
    const strokeColor = cur ? '#e6a23c'
      : domStroke ? `hsl(${domainHue(domIds[0])} 55% 45%)`
      : isGenGroup && domIds.length === 0 ? '#8f7fd6'
      : isLogicGroup ? '#a8a2b8'
      : isLogicItem ? '#c8c8d0'
      : domIds.length >= 1 ? `hsl(${domainHue(domIds[0])} 55% 45%)`
      : dn.node?.blackbox ? '#999'
      : '#b8b8c0'

    // 模块定义引用（供详情按钮与跳转）
    const modRef: ModuleRef | null = dn.node
      ? { moduleName: dn.node.moduleName, file: dn.node.file, pathId: dn.node.pathId }
      : dn.mod
        ? { moduleName: dn.mod.moduleName, file: dn.mod.file }
        : null

    // 选中的时钟/复位域：本域节点（含 generate 组框）亮起并在边缘闪同色光环
    const domActive = activeDomain !== null && domIds.includes(activeDomain)
    const domColor = domActive && activeDomain
      ? `hsl(${domainHue(activeDomain)} 60% 45%)`
      : domIds.length === 1 ? `hsl(${domainHue(domIds[0])} 60% 45%)` : null
    // 纯逻辑组/条目同样参与联动：不属于所选域就淡出，属于就一起亮
    const domDim = activeDomain !== null && !domActive

    const isPara = isLogicGroup || isLogicItem
    // 文字起点：平行四边形要避开左侧斜边
    const textX = isPara ? SKEW + 8 : 10
    const shapeProps = {
      fill: rectFill,
      stroke: strokeColor,
      strokeWidth: cur ? 2.5 : isLogicItem ? 1 : 1.2,
      strokeDasharray: isGenGroup ? '6 3' : dashed ? '5 3' : dn.node?.blackbox ? '3 3' : undefined,
      style: {
        filter: cur ? 'drop-shadow(0 0 6px rgba(230,162,60,.8))' : 'drop-shadow(0 1px 2px rgba(0,0,0,.15))',
        cursor: 'pointer',
      },
      onClick: () => {
        if (isGroup || isLogicGroup || isGenGroup) { p.onToggleExpand(dn.id); return }
        if (dn.node && isModule) p.onJumpToSource(dn.node)
      },
    }

    const gClass = ['node', cur ? 'pulse' : '', domActive ? 'dom-active' : '', domDim ? 'dom-dim' : '']
      .filter(Boolean).join(' ')

    return (
      <g key={dn.id} transform={`translate(${d.y - NODE_W / 2},${d.x - NODE_H / 2})`}
         className={gClass}
         onMouseEnter={dn.node ? () => setHoverPathId(dn.node!.pathId) : undefined}
         onMouseLeave={dn.node ? () => setHoverPathId(null) : undefined}
         style={domColor ? ({ '--dom': domColor } as CSSProperties) : undefined}>
        {/* 选中的域：边缘闪同色光环（颜色随域变化；平行四边形节点用同形状描边） */}
        {domActive && (isPara
          ? <polygon points={parallelogramPoints(NODE_W + 8, NODE_H + 8, SKEW)}
                     transform="translate(-4,-4)" fill="none"
                     stroke={domColor ?? '#4f8ef7'} strokeWidth={2.5}
                     className="dom-ring" pointerEvents="none" />
          : <rect x={-4} y={-4} width={NODE_W + 8} height={NODE_H + 8} rx={11}
                  fill="none" stroke={domColor ?? '#4f8ef7'} strokeWidth={2.5}
                  className="dom-ring" pointerEvents="none" />)}
        {/* generate 组：背后两层错位虚线框 = 堆叠语义（一组/多组实例） */}
        {isGenGroup && (
          <>
            <rect x={7} y={7} width={NODE_W} height={NODE_H} rx={8} fill="#fff"
                  stroke="#c9c0ee" strokeDasharray="6 3" opacity={0.5} pointerEvents="none" />
            <rect x={3.5} y={3.5} width={NODE_W} height={NODE_H} rx={8} fill="#fff"
                  stroke="#c9c0ee" strokeDasharray="6 3" opacity={0.75} pointerEvents="none" />
          </>
        )}
        {isPara
          ? <polygon points={parallelogramPoints(NODE_W, NODE_H)} {...shapeProps} />
          : <rect width={NODE_W} height={NODE_H} rx={8} {...shapeProps} />}
        <text x={textX} y={19} fontSize={12} fontWeight={600} fill="#2c2c34" pointerEvents="none">
          {isLogicItem ? '▸ ' : isGenGroup ? '⧉ ' : ''}
          {dn.label.length > 18 ? dn.label.slice(0, 17) + '…' : dn.label}
        </text>
        <text x={textX} y={36} fontSize={10.5} fill="#6a6a76" pointerEvents="none">
          {isLogicItem ? dn.sublabel.slice(0, 28)
            : dn.sublabel}
          {dn.node?.recursive ? '  ⟳ 递归截断' : ''}
          {dn.node?.blackbox ? '  ▨ 黑盒' : ''}
          {info && !isLogicItem && p.cfg.clockDomainColor && info.clockId && info.clockCert !== 'unknown'
            ? (info.clockIds.length > 1
                ? `  ◔ ${info.clockIds.slice(0, 2).join('/')}${info.clockIds.length > 2 ? `+${info.clockIds.length - 2}` : ''}`
                : `  ◔ ${info.clockId}${info.clockCert === 'inferred' ? '?' : ''}`)
            : ''}
        </text>
        {expandable && (
          <g transform={`translate(${isModule ? NODE_W - 36 : NODE_W - 30},${NODE_H / 2})`}
             onClick={e => { e.stopPropagation(); p.onToggleExpand(dn.id) }}
             style={{ cursor: 'pointer' }}>
            <circle r={9} fill="#fff" stroke="#a0a0ac" />
            <text textAnchor="middle" dy={3.5} fontSize={11} fill="#50505c">{isOpen ? '−' : '+'}</text>
          </g>
        )}
        {/* 每个 module 节点的详情按钮 */}
        {isModule && modRef && (
          <g transform={`translate(${NODE_W - 16},${NODE_H / 2})`}
             onClick={e => { e.stopPropagation(); p.onShowDetail(modRef) }}
             style={{ cursor: 'pointer' }}>
            <circle r={9} fill="#eaf2fe" stroke="#4f8ef7" />
            <text textAnchor="middle" dy={3.4} fontSize={11} fontWeight={700} fill="#4f8ef7">i</text>
          </g>
        )}
      </g>
    )
  }

  /**
   * 节点在当前视图下涉及的时钟/复位域列表。
   * 用「全部域」而不是单一主域：tc_quad 这类同时吃 nap/mlp/reg 三个时钟的实例，
   * 选任一时钟都应高亮，图例也要能把三个时钟都列出来。
   */
  const domainIdsAt = (pathId: string): string[] => {
    const info = p.domains.get(pathId)
    if (!info) return []
    if (p.view === 'clock') {
      const ids = info.clockIds.length > 0 ? info.clockIds
        : (info.clockId && info.clockCert !== 'unknown' ? [info.clockId] : [])
      return ids
    }
    if (p.view === 'reset') {
      const ids = info.resetIds.length > 0 ? info.resetIds
        : (info.resetId && info.resetCert !== 'unknown' ? [info.resetId] : [])
      return ids
    }
    return []
  }

  /** 单值场景（节点描边/底色）用的代表域 */
  const primaryDomainAt = (pathId: string): string | null => {
    const ids = domainIdsAt(pathId)
    return ids.length > 0 ? ids[0] : null
  }

  /**
   * 一个显示节点涉及的域：真实实例看自身；generate 组 / 同模块分组这类
   * 中间层节点继承所辖成员的域（否则组框不闪、连到它的边也会断色）。
   */
  const domainIdsOf = (dn: DNode): string[] => {
    // 纯逻辑组/条目：用敏感表算出的域提示（更精确，多时钟模块必需）
    if (dn.domainsHint) return dn.domainsHint
    const paths = dn.node
      ? [dn.node.pathId]
      : (dn.memberPaths ?? collectMemberPaths(dn.children))
    const ids = new Set<string>()
    for (const path of paths) {
      for (const id of domainIdsAt(path)) ids.add(id)
    }
    return [...ids]
  }

  /** 层次边取色用的域：优先选中的域，其次唯一域；混合域组返回 null */
  const linkDomainId = (dn: DNode): string | null => {
    const ids = domainIdsOf(dn)
    if (activeDomain !== null && ids.includes(activeDomain)) return activeDomain
    return ids.length === 1 ? ids[0] : null
  }

  /** 层次边的域着色：时钟树/复位树视图强制着色；代码框架视图沿用配置项 */
  const domainLinkClass = (l: d3.HierarchyPointLink<{ id: string; dn: DNode }>) => {
    const tdn = l.target.data.dn
    const id = linkDomainId(tdn)
    if (id) return `hsl(${domainHue(id)} 55% 50%)`
    const t = tdn.node
    if (p.view === 'structure' && t) {
      const info = p.domains.get(t.pathId)
      if (!info) return null
      if (p.cfg.clockTree && info.clockId && info.clockCert !== 'unknown')
        return `hsl(${domainHue(info.clockId)} 55% 55%)`
      if (p.cfg.resetTree && info.resetId && info.resetCert !== 'unknown')
        return `hsl(${domainHue(info.resetId)} 45% 58%)`
    }
    return null
  }

  /** 时钟/复位域统计（图例用）：只统计当前可见节点 */
  const domainLegend = useMemo(() => {
    if (p.view !== 'clock' && p.view !== 'reset') return []
    const count = new Map<string, number>()
    for (const d of layout.nodes) {
      const dn = d.data.dn
      if (!dn.node || dn.node.recursive) continue
      // 按“涉及的全部域”计数：多时钟实例会为每个时钟各记一次
      for (const id of domainIdsAt(dn.node.pathId)) {
        count.set(id, (count.get(id) ?? 0) + 1)
      }
    }
    const list = [...count.entries()].sort((a, b) => b[1] - a[1])
    const top = list.slice(0, 24)
    if (activeDomain && !top.some(([id]) => id === activeDomain)) {
      const found = list.find(([id]) => id === activeDomain)
      if (found) top.push(found)
    }
    return top
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.view, layout, p.domains, activeDomain])

  // ------- 信号流向视图：模块内实例的数据流分层图（自左向右 + 回流副本 + 蛇形） -------

  /** 可选的模块列表（含实例间数据连接的模块），按连接数排序 */
  const flowModuleList = useMemo(() => {
    const list: { key: string; moduleName: string; file: string; edges: number }[] = []
    for (const mod of p.project.allModules) {
      const n = analyzeModuleConnections(mod, m => p.project.moduleIndex.get(m)?.[0])
        .filter(e => e.kind === 'data').length
      if (n > 0) list.push({ key: `${mod.file}::${mod.moduleName}`, moduleName: mod.moduleName, file: mod.file, edges: n })
    }
    return list.sort((a, b) => b.edges - a.edges)
  }, [p.project])

  const currentModKey = useMemo(() => {
    if (!p.current) return null
    const k = `${p.current.file}::${p.current.moduleName}`
    return flowModuleList.some(m => m.key === k) ? k : null
  }, [p.current, flowModuleList])

  // 规矩 1：选择模块之前什么都不显示（不自动跟随、不预选）
  const flowKey = flowPick

  // 切换模块时清空已选信号（避免信号名对不上）
  useEffect(() => { setFlowSignal(null) }, [flowKey])
  // 换信号时清空展开状态，并重新把视野收回到所选模块
  useEffect(() => {
    setExpandedScopes(new Set())
    setRevealedScopes(new Set())
  }, [flowSignal])

  /** 选中模块的定义与源码 */
  const flowMod = useMemo(
    () => (p.view === 'flow' && flowKey
      ? p.project.allModules.find(m => `${m.file}::${m.moduleName}` === flowKey) ?? null
      : null),
    [p.view, flowKey, p.project],
  )
  const flowSrc = flowMod ? p.getSource(flowMod.file) : ''

  /** 该模块的信号清单（点选后追踪全链路） */
  const flowSignals = useMemo(
    () => (flowMod && flowSrc ? buildSignalIndex(flowMod, flowSrc).signals : []),
    [flowMod, flowSrc],
  )

  /** 选中模块对应的作用域实例（优先光标所在实例） */
  const flowScopePathId = useMemo(() => {
    if (!flowMod) return null
    const nodes = (p.project.nodesByFile.get(flowMod.file) ?? [])
      .filter(n => n.moduleName === flowMod.moduleName)
    if (nodes.length === 0) return null
    if (p.current && p.current.file === flowMod.file && p.current.moduleName === flowMod.moduleName) {
      return nodes[0].pathId
    }
    return nodes[0].pathId
  }, [flowMod, p.project, p.current])

  /** 过滤后的信号列表 */
  const flowSignalsShown = useMemo(
    () => (sigFilter
      ? flowSignals.filter(s => s.name.toLowerCase().includes(sigFilter.toLowerCase()))
      : flowSignals),
    [flowSignals, sigFilter],
  )

  /**
   * 流向视图的渲染数据，两种来源：
   * - 选中了信号 → 跨模块全链路（宏观=只看模块间，微观=深入模块内部逻辑）
   * - 未选信号   → 该模块的实例间数据流总览
   */
  const flowView = useMemo(() => {
    if (p.view !== 'flow' || !flowMod) return null
    type RNode = {
      key: string; label: string; sublabel: string; tone: string
      pathId?: string; line?: number; stmt?: string; scopeName?: string; modName?: string
      h?: number
      stages?: { name: string; kind?: LogicKind; stmt?: string }[]
    }
    type REdge = {
      from: string; to: string; label: string; cross: boolean; dup: boolean
      logic?: LogicKind; stmt?: string
    }
    const boxes: RNode[] = []
    const redges: REdge[] = []
    const logic = new Map<string, LogicKind | undefined>()
    const arrows = new Map<string, { up: string[]; down: string[] }>()
    let expandable: string[] = []
    let truncated = false
    let title = ''
    let nodeCount = 0

    const scopeNode = flowScopePathId ? p.project.nodeByPath.get(flowScopePathId) : undefined
    const originName = scopeNode?.instanceName ?? flowMod.moduleName

    // 规矩 2：选了模块但没选信号 → 只显示该模块本身，不画任何走线
    if (!flowSignal || !flowScopePathId || !scopeNode) {
      boxes.push({
        key: `box:${flowScopePathId ?? 'origin'}`,
        label: originName,
        sublabel: flowMod.moduleName,
        tone: 'root',
        pathId: flowScopePathId ?? undefined,
      })
      const lay = layoutFlowGraph(
        boxes.map(n => ({ key: n.key, instanceName: n.label, moduleName: '' })), [],
      )
      return {
        rnodes: boxes, redges, lay, tone: new Map(), truncated: false, title: '',
        mod: flowMod, expandable, logic, arrows, nodeCount: 1, allScopes: [] as string[],
      }
    }

    // 规矩 3 的基础：先做完整链路追踪（跨模块），再按“已引出”的范围渲染
    const traced = traceSignalChain({
      project: p.project, getSource: p.getSource,
      startPathId: flowScopePathId, signal: flowSignal,
      maxDepth: 8, maxNodes: 200,
    })
    truncated = traced.truncated
    title = `${flowSignal} 全链路`
    for (const e of traced.edges) if (e.logic) logic.set(e.to, e.logic)
    const succ = new Map<string, string[]>()
    for (const e of traced.edges) succ.set(e.from, [...(succ.get(e.from) ?? []), e.to])
    const scopeOfId = (id: string) => id.slice(0, id.lastIndexOf('::'))
    const sigOfId = (id: string) => id.slice(id.lastIndexOf('::') + 2)

    // 作用域之间的相邻关系（按数据流方向）
    const adj = new Map<string, { up: Set<string>; down: Set<string> }>()
    const ensure = (pid: string) => {
      let a = adj.get(pid)
      if (!a) { a = { up: new Set(), down: new Set() }; adj.set(pid, a) }
      return a
    }
    const scopesInChain = [...new Set(traced.nodes.map(n => n.pathId))]
    for (const pid of scopesInChain) ensure(pid)
    for (const e of traced.edges) {
      const a = scopeOfId(e.from)
      const b = scopeOfId(e.to)
      if (a === b) continue
      ensure(a).down.add(b)
      ensure(b).up.add(a)
    }

    // 已引出的作用域：默认只有起点模块
    const revealed = new Set(revealedScopes)
    revealed.add(flowScopePathId)
    const visibleScopes = scopesInChain.filter(pid => revealed.has(pid))

    expandable = scopesWithInternal(traced)

    for (const pid of visibleScopes) {
      const members = traced.nodes.filter(n => n.pathId === pid)
      const internals = members.filter(n => n.role === 'internal' && n.id !== traced.rootId)
      const isOrigin = pid === flowScopePathId
      // 起点模块自动展开（规矩 2：显示该信号在本模块内的走向）；其它模块靠 + 手动展开
      const expanded = isOrigin ? internals.length > 0 : expandedScopes.has(pid) && internals.length > 0
      let stages: { name: string; kind?: LogicKind; stmt?: string }[] = []
      if (expanded) {
        const internalIds = new Set(internals.map(n => n.id))
        const ordered: typeof internals = []
        const seenI = new Set<string>()
        const entry = traced.edges.find(e => e.crossScope && internalIds.has(e.to))?.to
        const queue = entry ? [internals.find(n => n.id === entry)!] : [internals[0]]
        while (queue.length > 0) {
          const cur = queue.shift()!
          if (!cur || seenI.has(cur.id)) continue
          seenI.add(cur.id)
          ordered.push(cur)
          for (const nx of succ.get(cur.id) ?? []) {
            const node = internals.find(n => n.id === nx)
            if (node && !seenI.has(node.id)) queue.push(node)
          }
        }
        for (const n of internals) if (!seenI.has(n.id)) ordered.push(n)
        stages = ordered.map(n => ({ name: n.signal, kind: logic.get(n.id) }))
      }
      // 该模块左右还有没有“没引出来”的邻居 → 决定是否显示 ← / →
      const a = adj.get(pid)!
      const hiddenUp = [...a.up].filter(x => !revealed.has(x))
      const hiddenDown = [...a.down].filter(x => !revealed.has(x))
      if (hiddenUp.length > 0 || hiddenDown.length > 0) arrows.set(pid, { up: hiddenUp, down: hiddenDown })

      boxes.push({
        key: `box:${pid}`,
        label: members[0].scopeName,
        sublabel: members[0].moduleName,
        tone: isOrigin ? 'root' : 'box',
        pathId: pid,
        stages: expanded ? stages : undefined,
        h: expanded ? 34 + stages.length * 26 + 8 : undefined,
      })
    }

    // 只画两端都已引出的连线；标签用父作用域里的信号名
    const seenEdge = new Set<string>()
    for (const e of traced.edges) {
      const from = scopeOfId(e.from)
      const to = scopeOfId(e.to)
      if (from === to || !revealed.has(from) || !revealed.has(to)) continue
      const k = `${from}→${to}`
      if (seenEdge.has(k)) continue
      seenEdge.add(k)
      const parentIsFrom = to.startsWith(`${from}/`)
      const label = parentIsFrom ? sigOfId(e.from)
        : from.startsWith(`${to}/`) ? sigOfId(e.to) : e.label
      redges.push({ from: `box:${from}`, to: `box:${to}`, label, cross: true, dup: false, logic: e.logic, stmt: e.stmt })
    }

    // 同名实例加父名区分
    const nameCount = new Map<string, number>()
    for (const b of boxes) nameCount.set(b.label, (nameCount.get(b.label) ?? 0) + 1)
    for (const b of boxes) {
      const pid = b.pathId ?? ''
      if ((nameCount.get(b.label) ?? 0) > 1 && pid.includes('/')) {
        const parent = pid.slice(0, pid.lastIndexOf('/')).split('/').pop() ?? ''
        b.sublabel = `${b.sublabel} · ←${parent}`
      }
    }

    nodeCount = boxes.length
    const lay = layoutFlowGraph(
      boxes.map(n => ({ key: n.key, instanceName: n.label, moduleName: '' })),
      redges.map(e => ({ from: e.from, to: e.to, signal: e.label })),
    )
    const tone = new Map(boxes.map(n => [n.key, n.tone]))
    return {
      rnodes: boxes, redges, lay, tone, truncated, title,
      mod: flowMod, expandable, logic, arrows, nodeCount, allScopes: scopesInChain,
    }
  }, [p.view, flowMod, flowSignal, flowScopePathId, expandedScopes, revealedScopes, p.project, p.getSource])

  /** 蛇形排布：层 → (行, 列)，奇数行反向，形成往复走位 */
  const flowPos = useMemo(() => {
    const lay = flowView?.lay
    if (!lay) return null
    const NW = 170, NH = 44, GX = 104, GY = 16, PAD = 26, COLS = 6
    // 每个节点的高度：展开的模块容器更高
    const hOf = new Map<string, number>()
    for (const n of flowView!.rnodes) hOf.set(n.key, n.h ?? NH)
    const cols = Math.max(1, Math.min(lay.maxLayer + 1, COLS))
    const rows = Math.max(1, Math.ceil((lay.maxLayer + 1) / cols))
    const place = (layer: number) => {
      const row = Math.floor(layer / cols)
      const idx = layer % cols
      return { row, col: row % 2 === 0 ? idx : cols - 1 - idx }
    }
    const layerNodes = new Map<number, string[]>()
    for (const n of lay.nodes) layerNodes.set(n.layer, [...(layerNodes.get(n.layer) ?? []), n.key])
    const layerH = (layer: number) =>
      (layerNodes.get(layer) ?? []).reduce((s, k) => s + (hOf.get(k) ?? NH) + GY, 0)
    const rowH: number[] = []
    for (let r = 0; r < rows; r++) {
      let mx = NH + GY
      for (let c = 0; c < cols; c++) mx = Math.max(mx, layerH(r * cols + c))
      rowH[r] = mx + 46
    }
    const rowY: number[] = []
    let acc = PAD
    for (let r = 0; r < rows; r++) { rowY[r] = acc; acc += rowH[r] }
    const pos = new Map<string, { x: number; y: number; h: number }>()
    const used = new Map<number, number>()
    for (const n of lay.nodes) {
      const { row, col } = place(n.layer)
      const k = used.get(n.layer) ?? 0
      used.set(n.layer, k + (hOf.get(n.key) ?? NH) + GY)
      pos.set(n.key, {
        x: PAD + col * (NW + GX),
        y: rowY[row] + 18 + k,
        h: hOf.get(n.key) ?? NH,
      })
    }
    return {
      pos, NW, NH,
      totalW: PAD * 2 + cols * NW + (cols - 1) * GX,
      totalH: acc + PAD,
      cols, rows,
    }
  }, [flowView])

  return (
    <div className="diagram-panel">
      <div className="diagram-toolbar">
        {(Object.keys(VIEW_LABEL) as DiagramView[]).map(v => (
          <button key={v} className={p.view === v ? 'tab active' : 'tab'}
                  onClick={() => p.onViewChange(v)}>
            {VIEW_LABEL[v]}
          </button>
        ))}
        <button className={autoFit ? 'tab fit-tab active' : 'tab fit-tab'}
                title="框图自动缩放适配窗口；手动缩放后自动关闭，点击重新开启"
                onClick={onClickFit}>
          ⛶ 自适应
        </button>
        {p.view === 'structure' && (
          <button className={showConns ? 'tab fit-tab active' : 'tab fit-tab'}
                  data-testid="toggle-conns"
                  title="显示实例之间的数据连线（同一父模块内，输出→输入；时钟/复位连线请用时钟树/复位树视图）"
                  onClick={() => setShowConns(v => !v)}>
            ⇄ 实例连线{showConns && structureConns.total > 0 ? ` ${structureConns.edges.length}${structureConns.truncated ? '+' : ''}` : ''}
          </button>
        )}
        <span className="toolbar-hint">
          {p.current
            ? `当前: ${p.current.moduleName} (${p.current.file})`
            : '光标移入模块以定位'}
          {p.view === 'structure' && showConns && structureConns.total > 0
            ? ` · 展开的模块内共 ${structureConns.total} 条数据连线${structureConns.truncated ? '（已按上限截断显示）' : ''}`
            : ''}
        </span>
      </div>
      {p.view === 'flow' && (
        <div className="diagram-note flow-toolbar">
          <span>模块：</span>
          <select value={flowKey ?? ''} onChange={e => setFlowPick(e.target.value || null)}>
            <option value="">— 请选择模块 —</option>
            {flowModuleList.length === 0 && <option value="" disabled>（无带数据连接的模块）</option>}
            {flowModuleList.map(m => (
              <option key={m.key} value={m.key}>
                {m.moduleName}（{m.edges} 条连接）
              </option>
            ))}
          </select>
          {flowView && (
            <span className="flow-stat">
              {flowView.rnodes.length} 节点 · {flowView.redges.length} 连线 · 分层 {flowView.lay.maxLayer + 1} 列
              {flowView.lay.duplicates > 0 && ` · 回流副本 ${flowView.lay.duplicates} 个`}
              {flowPos && flowPos.rows > 1 && ` · 蛇形 ${flowPos.rows} 行`}
              {flowView.truncated && ' · 已截断'}
            </span>
          )}
          {flowSignal && flowView && flowView.expandable.length > 0 && (
            <button type="button" className="legend-clear"
                    title="折叠所有已展开的模块内部逻辑"
                    onClick={() => setExpandedScopes(new Set())}>全部折叠</button>
          )}
          {flowPick === null && currentModKey && (
            <button type="button" className="legend-clear"
                    title={`用光标所在模块：${currentModKey.split('::')[1]}`}
                    onClick={() => setFlowPick(currentModKey)}>
              用光标模块
            </button>
          )}
          <span className="flow-hint">箭头一律自左向右；回流会复制模块副本</span>
        </div>
      )}
      {(p.view === 'clock' || p.view === 'reset') && (
        <div className="diagram-legend">
          <span className="legend-title">
            {p.view === 'clock' ? '时钟信号' : '复位信号'}（点击联动高亮）：
          </span>
          {domainLegend.length === 0
            ? <span className="legend-empty">未识别到域（展开节点或检查信号命名）</span>
            : domainLegend.map(([id, n]) => {
                const hue = `hsl(${domainHue(id)} 58% 45%)`
                const on = activeDomain === id
                return (
                  <button key={id} type="button"
                          className={on ? 'legend-item active' : 'legend-item'}
                          style={{ borderColor: hue, background: on ? hue : undefined,
                                   color: on ? '#fff' : undefined }}
                          title="点击高亮该域对应的框图与走线；再次点击取消"
                          onClick={() => setActiveDomain(on ? null : id)}>
                    <i style={{ background: on ? '#fff' : hue }} />
                    {id} <em style={{ color: on ? '#eef' : undefined }}>{n}</em>
                  </button>
                )
              })}
          {activeDomain !== null && (
            <button type="button" className="legend-clear" onClick={() => setActiveDomain(null)}>
              清除高亮
            </button>
          )}
        </div>
      )}
      <div className="diagram-stage">
        {p.view === 'flow' && (
          <div className="flow-side">
            <input className="signal-filter-input" placeholder="筛选信号…"
                   value={sigFilter} onChange={e => setSigFilter(e.target.value)} />
            <div className="flow-sig-list">
              {(flowSignal
                ? flowSignals.filter(s => s.name === flowSignal)
                : flowSignalsShown).length === 0
                ? <p className="detail-muted">无匹配信号</p>
                : (flowSignal ? flowSignals.filter(s => s.name === flowSignal) : flowSignalsShown).map(s => (
                    <button key={s.name}
                            className={flowSignal === s.name ? 'signal-chip active' : 'signal-chip'}
                            title={`${s.decl}${s.typeText ? ` · ${s.typeText}` : ''}`}
                            onClick={() => setFlowSignal(flowSignal === s.name ? null : s.name)}>
                      <span className={`signal-origin-dot ${s.origin}`} />
                      {s.name}
                    </button>
                  ))}
            </div>
            {flowSignal && (
              <button type="button" className="flow-clear-btn" onClick={() => setFlowSignal(null)}>
                返回模块总览
              </button>
            )}
          </div>
        )}
      <svg ref={svgRef} className="diagram-svg">
        <defs>
          <marker id="flow-arrow" viewBox="0 0 10 10" refX="9" refY="5"
                  markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#c98a2e" />
          </marker>
          <marker id="flow-arrow-in" viewBox="0 0 10 10" refX="9" refY="5"
                  markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z" fill="#a9b4c6" />
          </marker>
        </defs>
        <g ref={contentRef} transform={transform.toString()}>
          {/* ---------- 信号流向：自左向右的分层流向图（信号全链路 / 模块数据流） ---------- */}
          {p.view === 'flow' && flowView && flowPos && (() => {
            const { NW, NH } = flowPos
            const meta = new Map(flowView.rnodes.map(n => [n.key, n]))
            const TONE_FILL: Record<string, string> = {
              root: '#e8f0ff', port: '#eef4fe', logic: '#fdf6e3', module: '#eef4fe', box: '#fffaf0',
            }
            const TONE_STROKE: Record<string, string> = {
              root: '#4f8ef7', port: '#7aa7e6', logic: '#c9a24a', module: '#7aa7e6', box: '#c9a24a',
            }
            const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t)
            return (
              <>
                {flowView.lay.edges.map((e, i) => {
                  const a = flowPos.pos.get(e.from)
                  const b = flowPos.pos.get(e.to)
                  if (!a || !b) return null
                  const orig = flowView.redges.find(r => r.from === e.from && r.to === e.to && r.label === e.signal)
                  const isCross = orig?.cross ?? false
                  const isDup = e.toDuplicate
                  const rightward = b.x > a.x + 4
                  const d = rightward
                    ? `M ${a.x + NW} ${a.y + a.h / 2} C ${a.x + NW + 48} ${a.y + a.h / 2}, `
                      + `${b.x - 48} ${b.y + b.h / 2}, ${b.x} ${b.y + b.h / 2}`
                    // 换行（蛇形折返）时从底边出、顶边进
                    : `M ${a.x + NW / 2} ${a.y + a.h} C ${a.x + NW / 2} ${a.y + a.h + 42}, `
                      + `${b.x + NW / 2} ${b.y - 42}, ${b.x + NW / 2} ${b.y}`
                  // 标签放在两框之间的空隙正中（而不是紧贴右侧模块）
                  const lx = rightward ? (a.x + NW + b.x) / 2 : a.x + NW / 2 + 8
                  const ly = rightward ? (a.y + b.y + a.h / 2 + b.h / 2) / 2 - 3 : (a.y + a.h + b.y) / 2
                  return (
                    <g key={`${e.from}->${e.to}:${e.signal}:${i}`} className="flow-edge">
                      <title>{`${e.signal}: ${meta.get(e.from)?.label ?? ''} → ${meta.get(e.to)?.label ?? ''}`}</title>
                      <path d={d} fill="none"
                            stroke={isDup ? '#b06b2e' : isCross ? '#c98a2e' : '#a9b4c6'}
                            strokeWidth={isCross ? 1.8 : 1.3}
                            strokeDasharray={isDup ? '6 3' : isCross ? undefined : '4 3'}
                            markerEnd={isCross ? 'url(#flow-arrow)' : 'url(#flow-arrow-in)'}
                            opacity={isCross ? 0.92 : 0.7} />
                      <text x={lx} y={ly} fontSize={9.5} fill={isCross ? '#8a6520' : '#8a93a3'}
                            textAnchor={rightward ? 'middle' : 'start'} pointerEvents="none">
                        {clip(e.signal, 15)}
                      </text>
                    </g>
                  )
                })}
                {flowView.lay.nodes.map(n => {
                  const pos = flowPos.pos.get(n.key)
                  if (!pos) return null
                  const info = meta.get(n.key)
                  const tone = flowView.tone.get(n.key) ?? 'module'
                  const isRoot = tone === 'root'
                  const isLogic = tone === 'logic'
                  const isBox = tone === 'box'
                  const kind = flowView.logic.get(n.key)
                  const file = flowView.mod.file
                  const scopePath = info?.pathId ?? ''
                  const canExpand = flowView.expandable.includes(scopePath)
                  const isExpanded = expandedScopes.has(scopePath)
                  const H = pos.h
                  const toggle = (e: React.MouseEvent) => {
                    e.stopPropagation()
                    setExpandedScopes(prev => {
                      const next = new Set(prev)
                      if (next.has(scopePath)) next.delete(scopePath); else next.add(scopePath)
                      return next
                    })
                  }
                  const arrowInfo = flowView.arrows.get(scopePath)
                  const arrowBtn = (dir: 'up' | 'down') => {
                    const list = dir === 'up' ? arrowInfo?.up : arrowInfo?.down
                    if (!list || list.length === 0) return null
                    const x = dir === 'up' ? -17 : NW + 17
                    return (
                      <g className="flow-arrow-btn" transform={`translate(${x},${H / 2})`}
                         onClick={e => {
                           e.stopPropagation()
                           setRevealedScopes(prev => new Set([...prev, ...list]))
                           requestAnimationFrame(() => requestAnimationFrame(() => {
                             setAutoFit(true)
                             fitToView()
                           }))
                         }}>
                        <title>{dir === 'up'
                          ? `引出上一级模块（${list.length} 个）`
                          : `引出下一级模块（${list.length} 个）`}</title>
                        <circle r={12} />
                        <text y={4} textAnchor="middle" pointerEvents="none">
                          {dir === 'up' ? '←' : '→'}
                        </text>
                      </g>
                    )
                  }
                  const plusBtn = canExpand && (
                    <g className="flow-plus" transform={`translate(${NW - 12},${-10})`} onClick={toggle}>
                      <title>{isExpanded ? '收起该模块内部逻辑' : '展开该模块内部逻辑（看信号经过几组逻辑）'}</title>
                      <circle r={9} />
                      <text y={4} textAnchor="middle" pointerEvents="none">{isExpanded ? '−' : '+'}</text>
                    </g>
                  )

                  // 展开后的模块：一个“长大”的容器，内部逻辑画在框里
                  if (isBox) {
                    const stages = info?.stages ?? []
                    return (
                      <g key={n.key} transform={`translate(${pos.x},${pos.y})`}
                         className="node flow-node flow-box-node">
                        <title>{`${info?.label ?? ''} (${info?.sublabel ?? ''}) 内部逻辑 ${stages.length} 级`}</title>
                        <rect width={NW} height={H} rx={10} fill="#fffaf0" stroke="#c9a24a"
                              strokeWidth={1.6} strokeDasharray="7 4" />
                        <text x={9} y={16} fontSize={11} fontWeight={700} fill="#8a6520" pointerEvents="none">
                          ▣ {clip(info?.label ?? '', 17)}
                        </text>
                        <text x={9} y={28} fontSize={9} fill="#a98846" pointerEvents="none">
                          {clip(info?.sublabel ?? '', 24)} · 逻辑 {stages.length} 级
                        </text>
                        {stages.map((st, i) => (
                          <g key={i} transform={`translate(0,${34 + i * 26})`}>
                            <title>{st.stmt ?? st.name}</title>
                            <rect x={6} y={0} width={NW - 12} height={22} rx={5}
                                  fill="#fff" stroke="#e6d3a8" strokeWidth={1} />
                            <text x={14} y={15} fontSize={10.5} fontWeight={700} fill="#5b4a12"
                                  textAnchor="middle" pointerEvents="none">
                              {st.kind ? GATE_GLYPH[st.kind] || '▱' : '▱'}
                            </text>
                            <text x={(st.kind ? 42 : 34)} y={15} fontSize={10.5} fill="#2c3444" pointerEvents="none">
                              {clip(st.name, st.kind ? 15 : 16)}
                            </text>
                          </g>
                        ))}
                        {plusBtn}
                        {arrowBtn('up')}
                        {arrowBtn('down')}
                      </g>
                    )
                  }

                  const gate = isLogic ? GATE_GLYPH[kind ?? 'other'] : null
                  const shape = isLogic && kind ? flowShape(kind, NW, H) : null
                  const textX = shape ? 44 : 10
                  const clipN = shape ? 15 : 21
                  return (
                    <g key={n.key} transform={`translate(${pos.x},${pos.y})`}
                       className={isRoot ? 'node flow-node root' : 'node flow-node'}
                       style={{ cursor: 'pointer' }}
                       onClick={() => {
                         const line = info?.line ?? 1
                         p.onJumpToSource({
                           moduleName: n.instanceName, file,
                           lineRange: [line, line],
                         } as unknown as InstanceNode)
                       }}>
                      <title>{`${info?.label ?? n.instanceName}\n${info?.sublabel ?? ''}${kind ? `\n逻辑: ${kind}` : ''}${info?.stmt ? `\n${info.stmt}` : ''}`}</title>
                      {shape ?? (
                        <rect width={NW} height={H} rx={8}
                              fill={TONE_FILL[tone] ?? '#eef4fe'}
                              stroke={isRoot ? '#e6a23c' : TONE_STROKE[tone] ?? '#7aa7e6'}
                              strokeWidth={isRoot ? 2.2 : 1.3} />
                      )}
                      {gate && (
                        <text x={20} y={H / 2 + 4} fontSize={12} fontWeight={700} fill="#5b4a12"
                              textAnchor="middle" pointerEvents="none">{gate}</text>
                      )}
                      <text x={textX} y={18} fontSize={11.5} fontWeight={600} fill="#2c3444" pointerEvents="none">
                        {clip(n.instanceName, clipN)}
                      </text>
                      <text x={textX} y={33} fontSize={9.5} fill="#6a7280" pointerEvents="none">
                        {clip(n.moduleName, shape ? 17 : 24)}
                      </text>
                      {plusBtn}
                      {arrowBtn('up')}
                      {arrowBtn('down')}
                    </g>
                  )
                })}
                {flowView.lay.nodes.length === 0 && (
                  <text x={40} y={60} fill="#888" fontSize={13}>该模块没有可画的实例</text>
                )}
              </>
            )
          })()}

          {p.view === 'flow' && !flowKey && (
            <text x={40} y={60} fill="#8a8a96" fontSize={13}>
              请先在左上方选择模块；选完模块后再点选信号查看走向
            </text>
          )}

          {p.view !== 'flow' && layout.links.map((l, i) => {
            const s = l.source as { x: number; y: number }
            const t = l.target as { x: number; y: number }
            const path = linkPath(s.y + NODE_W / 2, s.x, t.y - NODE_W / 2, t.x)
            const domainColor = domainLinkClass(l as never)
            const tdn = l.target.data.dn
            // 组节点（generate / 同层分组）是结构中间层：即使域是混合的，
            // 也保持正常灰度连线，不能当成“无域”淡化掉，否则看起来像断线
            const isWrapper = !!tdn.genGroup || !!tdn.groupMembers
            const dim = (p.view === 'clock' || p.view === 'reset') && !domainColor && !isWrapper
            // 选中域联动：本域走线加粗点亮，其它走线淡出
            const edgeActive = activeDomain !== null && domainIdsOf(tdn).includes(activeDomain)
            const edgeDim = activeDomain !== null && !edgeActive
            return (
              <g key={i} className={edgeDim ? 'link-dim' : undefined}>
                <path d={path} fill="none" stroke={dim ? '#e4e4ea' : '#c5c5cf'} strokeWidth={1.2}
                      strokeDasharray={p.view === 'structure' ? '4 4' : undefined} />
                {domainColor && (
                  <path d={path} fill="none" stroke={domainColor}
                        strokeWidth={edgeActive ? 4 : 2.6}
                        strokeDasharray={edgeActive ? undefined : '2 5'}
                        strokeLinecap="round"
                        opacity={edgeActive ? 1 : 0.9} />
                )}
              </g>
            )
          })}

          {/* 实例间数据连线（R23）：画在层次连线之后、节点之前，虚线琥珀色、不拦截鼠标 */}
          {structureConnPaths.map(c => (
            <g key={c.key}
               className={`${c.main ? 'struct-conn mainline' : 'struct-conn'}${c.hot ? ' hot' : ''}`}
               pointerEvents="none">
              <title>{c.title}</title>
              {c.main
                ? (
                  // 数据主线：**实线 + 箭头 + 加粗**（用户要求"以数据流为主线"）
                  <path d={c.d} fill="none" stroke="#2f7d5a" strokeWidth={c.hot ? 3 : 2.2}
                        markerEnd="url(#flow-arrow)" opacity={0.95} />
                )
                : (
                  // 配置/握手/时钟复位：淡虚线；悬停实例时才点亮
                  <path d={c.d} fill="none" stroke="#c98a2e"
                        strokeWidth={c.hot ? 2.2 : 1.1} strokeDasharray={c.hot ? undefined : '5 3'}
                        opacity={c.hot ? 0.95 : 0.45} />
                )}
              {c.showLabel && (
                <text x={c.lx} y={c.ly} fontSize={c.main || c.hot ? 10.5 : 9}
                      fontWeight={c.main || c.hot ? 600 : 400}
                      fill={c.main ? '#2f7d5a' : '#8a6520'} textAnchor="start">
                  {c.signal.length > 14 ? `${c.signal.slice(0, 13)}…` : c.signal}
                </text>
              )}
            </g>
          ))}

          {p.view !== 'flow' && layout.nodes.map(d => renderNode(d as never))}
          {p.view !== 'flow' && layout.nodes.length === 0 && (
            <text x={40} y={60} fill="#888" fontSize={13}>工程为空</text>
          )}
        </g>
      </svg>

        {/* 左下角：一键看该信号的全链路（宏观 = 模块级） */}
        {p.view === 'flow' && flowSignal && (
          <button type="button" className="flow-chain-btn"
                  title="按模块级宏观视角，自适应显示该信号流经的所有模块"
                  onClick={() => {
                    // 一键引出该信号流经的所有模块（模块级宏观）
                    if (flowView?.allScopes?.length) setRevealedScopes(new Set(flowView.allScopes))
                    setExpandedScopes(new Set())
                    requestAnimationFrame(() => requestAnimationFrame(() => {
                      setAutoFit(true)
                      fitToView()
                    }))
                  }}>
            🔗 {flowSignal} 全链路
          </button>
        )}
      </div>
    </div>
  )
}
