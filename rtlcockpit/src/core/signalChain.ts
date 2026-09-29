// 信号全链路追踪（纯 TS，无 UI / 无宿主依赖）
//
// 需求（2026-09-29）：在某个模块里点一个信号，能沿着实例化层级**跨模块**追踪：
//   向前（上游）→ 一直追到驱动它的上一级模块端口/实例输出；
//   向后（下游）→ 一直追到被谁使用、进入哪个子模块、从哪里输出。
//
// 追踪单位是「(作用域实例, 信号名)」：
//   - 同一作用域内：信号 A 经内部逻辑驱动/流入信号 B → 同层一跳；
//   - 跨边界：子实例端口 ↔ 父作用域里的连接表达式（由该实例的 portConnections 得到）。
//
// 结果是一张有向无环图（访问集合去重），交给 layoutFlowGraph 排成自左向右的流向图。

import type { InstanceNode, ModuleInfo } from './types'
import type { Project } from './project'
import { analyzeSignalFlow, type LogicKind } from './signalFlow'
import { buildSignalIndex } from './signalIndex'
import { normalizeExpr } from './clock'

export type ChainRole = 'port-in' | 'port-out' | 'port-inout' | 'internal'

export interface ChainNode {
  /** `${pathId}::${signal}` */
  id: string
  /** 作用域实例 pathId（工程内唯一） */
  pathId: string
  /** 作用域显示名（实例名） */
  scopeName: string
  moduleName: string
  file: string
  /** 该作用域内的信号名 */
  signal: string
  role: ChainRole
  /** 起点=0；向上一级为负、向下一级为正（仅用于展示方向感） */
  up: number
  down: number
}

export interface ChainEdge {
  from: string
  to: string
  /** 边上的说明（信号名 / 端口名） */
  label: string
  /** 跨模块边（穿过实例边界） */
  crossScope: boolean
  /** 同模块内的逻辑类型（用于画门级符号） */
  logic?: LogicKind
  /** 驱动/消费语句摘要 */
  stmt?: string
}

export interface SignalChain {
  rootId: string
  nodes: ChainNode[]
  edges: ChainEdge[]
  /** 因深度/节点数上限被截断 */
  truncated: boolean
}

export interface TraceOptions {
  project: Project
  getSource: (file: string) => string
  /** 起点作用域（实例 pathId） */
  startPathId: string
  signal: string
  /** 上下游各自最多跨几级（默认 5，足以覆盖常见 3~4 级例化链） */
  maxDepth?: number
  /** 节点总数上限（默认 120） */
  maxNodes?: number
  /**
   * 是否展开**模块内部**信号（同作用域的信号→信号推导）。
   * true = 微观（默认）：连线到模块内的每一级信号；
   * false = 宏观：只在跨模块边界时跳转，得到“该信号流经的所有 module”。
   */
  includeInternalLogic?: boolean
}

function splitInstancePort(label: string): [string, string] | null {
  const i = label.lastIndexOf('.')
  if (i <= 0) return null
  return [label.slice(0, i), label.slice(i + 1)]
}

/** 某个实例作用域的定义（优先同文件） */
function defOf(project: Project, node: InstanceNode): ModuleInfo | undefined {
  const defs = project.moduleIndex.get(node.moduleName)
  return defs?.find(d => d.file === node.file) ?? defs?.[0]
}

/** 父作用域里连到本实例某端口上的信号名（取自本实例的 portConnections） */
function parentSignalOf(node: InstanceNode, portName: string): string | null {
  const named = node.portConnections.find(c => c.portName === portName)
  if (named && named.expr) return normalizeExpr(named.expr) || null
  const star = node.portConnections.find(c => c.portName === '*')
  if (star) return portName
  return null
}

/** 逐层追踪信号全链路 */
export function traceSignalChain(opts: TraceOptions): SignalChain {
  const { project, getSource, startPathId, signal } = opts
  const maxDepth = opts.maxDepth ?? 5
  const maxNodes = opts.maxNodes ?? 120
  const withInternal = opts.includeInternalLogic !== false

  const startNode = project.nodeByPath.get(startPathId) ?? project.roots.find(r => r.pathId === startPathId)
  const nodes = new Map<string, ChainNode>()
  const edges: ChainEdge[] = []
  const edgeSeen = new Set<string>()
  let truncated = false

  const modCache = new Map<string, ModuleInfo | undefined>()
  const modOf = (n: InstanceNode): ModuleInfo | undefined => {
    const key = `${n.file}::${n.moduleName}`
    if (!modCache.has(key)) modCache.set(key, defOf(project, n))
    return modCache.get(key)
  }

  /**
   * 该模块**真正声明过的信号名**（端口 + wire/reg/logic/signal 声明）。
   * 同层扩展只用它过滤：否则表达式里的关键字（localparam/endcase/wire）、
   * 参数名（DW/NPAIR）、genvar 与循环变量都会被当成“信号”，微观视图会糊成一片。
   */
  const sigSetCache = new Map<string, Set<string>>()
  const signalSetOf = (mod: ModuleInfo): Set<string> => {
    const key = `${mod.file}::${mod.moduleName}`
    let set = sigSetCache.get(key)
    if (!set) {
      const src = getSource(mod.file)
      set = src ? new Set(buildSignalIndex(mod, src).signals.map(s => s.name)) : new Set<string>()
      sigSetCache.set(key, set)
    }
    return set
  }

  const roleOf = (mod: ModuleInfo | undefined, sig: string): ChainRole => {
    const p = mod?.ports.find(x => x.name === sig)
    if (!p) return 'internal'
    if (p.dir === 'input') return 'port-in'
    if (p.dir === 'output') return 'port-out'
    if (p.dir === 'inout') return 'port-inout'
    return 'internal'
  }

  const addEdge = (
    from: string, to: string, label: string, crossScope: boolean,
    logic?: LogicKind, stmt?: string,
  ) => {
    const k = `${from}→${to}`
    if (edgeSeen.has(k)) return
    edgeSeen.add(k)
    edges.push({ from, to, label, crossScope, logic, stmt })
  }

  const makeNode = (n: InstanceNode, sig: string, up: number, down: number): ChainNode | null => {
    const id = `${n.pathId}::${sig}`
    if (nodes.has(id)) return nodes.get(id)!
    if (nodes.size >= maxNodes) { truncated = true; return null }
    const mod = modOf(n)
    const node: ChainNode = {
      id, pathId: n.pathId, scopeName: n.instanceName, moduleName: n.moduleName,
      file: mod?.file ?? n.file, signal: sig, role: roleOf(mod, sig), up, down,
    }
    nodes.set(id, node)
    return node
  }

  const rootChainNode = startNode ? makeNode(startNode, signal, 0, 0) : null
  if (!rootChainNode) {
    return { rootId: `${startPathId}::${signal}`, nodes: [], edges: [], truncated: false }
  }

  // BFS：双向扩展
  const queue: ChainNode[] = [rootChainNode]
  const visited = new Set<string>([rootChainNode.id])
  while (queue.length > 0) {
    const cur = queue.shift()!
    const scopeNode = project.nodeByPath.get(cur.pathId)
    if (!scopeNode) continue
    const mod = modOf(scopeNode)
    if (!mod) continue
    const src = getSource(mod.file)
    if (!src) continue
    const flow = analyzeSignalFlow(mod, src, cur.signal, m => project.moduleIndex.get(m)?.[0])
    const declared = signalSetOf(mod)

    const link = (
      target: ChainNode | null, label: string, cross: boolean, fromCur: boolean,
      logic?: LogicKind, stmt?: string,
    ) => {
      if (!target) return
      if (fromCur) addEdge(cur.id, target.id, label, cross, logic, stmt)
      else addEdge(target.id, cur.id, label, cross, logic, stmt)
      if (!visited.has(target.id)) { visited.add(target.id); queue.push(target) }
    }

    // 深度按“跨模块层级”计：同一模块内的逻辑跳不增加层级，
    // 只受 maxNodes 约束（否则一条 d→r→q 就把层级预算吃光了）。
    const upCross = cur.up + 1
    const downCross = cur.down + 1

    // ---- 上游：谁驱动了 cur.signal ----
    for (const s of flow.sources) {
      if (s.kind === 'instance-out') {
        if (cur.up >= maxDepth) continue
        const sp = splitInstancePort(s.label)
        if (!sp) continue
        const child = scopeNode.children.find(c => c.instanceName === sp[0])
        if (!child) continue
        link(makeNode(child, sp[1], upCross, cur.down), `${sp[0]}.${sp[1]}`, true, false)
      } else if (s.kind === 'input-port' && s.label === cur.signal) {
        // 本作用域输入端口：向父作用域回溯到连到该端口的那根信号
        if (cur.up >= maxDepth) continue
        const parent = project.parentOf.get(cur.pathId)
        if (!parent) continue
        const pSig = parentSignalOf(scopeNode, cur.signal)
        if (!pSig) continue
        link(makeNode(parent, pSig, upCross, cur.down), pSig, true, false)
      } else if (withInternal && s.kind === 'logic' && declared.has(s.label)) {
        // 同作用域内：别的**已声明信号**经内部逻辑驱动了它（不增加层级）
        link(makeNode(scopeNode, s.label, cur.up, cur.down), s.label, false, false, s.logicKind, s.stmt)
      }
    }

    // ---- 下游：cur.signal 流去哪 ----
    for (const s of flow.sinks) {
      if (s.kind === 'instance-in') {
        if (cur.down >= maxDepth) continue
        const sp = splitInstancePort(s.label)
        if (!sp) continue
        const child = scopeNode.children.find(c => c.instanceName === sp[0])
        if (!child) continue
        link(makeNode(child, sp[1], cur.up, downCross), `${sp[0]}.${sp[1]}`, true, true)
      } else if (s.kind === 'output-port' && s.label === cur.signal) {
        // 本作用域输出端口：向父作用域延伸（父里那根被驱动的信号）
        if (cur.down >= maxDepth) continue
        const parent = project.parentOf.get(cur.pathId)
        if (!parent) continue
        const pSig = parentSignalOf(scopeNode, cur.signal)
        if (!pSig) continue
        link(makeNode(parent, pSig, cur.up, downCross), pSig, true, true)
      } else if (withInternal && s.kind === 'logic' && declared.has(s.label)) {
        link(makeNode(scopeNode, s.label, cur.up, cur.down), s.label, false, true, s.logicKind, s.stmt)
      }
    }
  }

  return { rootId: rootChainNode.id, nodes: [...nodes.values()], edges, truncated }
}

/**
 * 按“哪些作用域已展开”裁剪链路：
 * - 保留端口节点与起点；
 * - 内部信号节点只在**其所在作用域被展开**时保留；
 * - 被折叠掉的内部节点两侧仍用一条直达边连通（不会断链）。
 *
 * 这样宏观/微观不再需要全局开关，而是每个模块节点自己点 + 展开。
 */
export function pruneChain(
  chain: SignalChain,
  keepInternal: (node: ChainNode) => boolean,
): SignalChain {
  const kept = new Set(
    chain.nodes
      .filter(n => n.id === chain.rootId || n.role !== 'internal' || keepInternal(n))
      .map(n => n.id),
  )
  const out = new Map<string, ChainEdge[]>()
  for (const e of chain.edges) {
    const list = out.get(e.from) ?? []
    list.push(e)
    out.set(e.from, list)
  }
  const edges: ChainEdge[] = []
  const seen = new Set<string>()
  for (const start of kept) {
    const stack = (out.get(start) ?? []).map(e => ({ e, path: [e] as ChainEdge[] }))
    const visited = new Set<string>([start])
    while (stack.length > 0) {
      const { e, path } = stack.pop()!
      if (visited.has(e.to)) continue
      visited.add(e.to)
      if (kept.has(e.to)) {
        const key = `${start}→${e.to}`
        if (!seen.has(key)) {
          seen.add(key)
          edges.push({
            from: start, to: e.to, label: e.label, crossScope: true,
            logic: path.find(x => x.logic)?.logic,
            stmt: path.find(x => x.stmt)?.stmt,
          })
        }
        continue
      }
      for (const nx of out.get(e.to) ?? []) stack.push({ e: nx, path: [...path, nx] })
    }
  }
  return {
    rootId: chain.rootId,
    nodes: chain.nodes.filter(n => kept.has(n.id)),
    edges,
    truncated: chain.truncated,
  }
}

/** 全折叠 = 模块级宏观视图（保留端口，内部信号全部折叠） */
export function collapseChain(chain: SignalChain): SignalChain {
  return pruneChain(chain, () => false)
}

/** 链路里哪些作用域含有内部信号节点（决定该模块节点是否显示 + 号） */
export function scopesWithInternal(chain: SignalChain): string[] {
  const out = new Set<string>()
  for (const n of chain.nodes) {
    if (n.role === 'internal' && n.id !== chain.rootId) out.add(n.pathId)
  }
  return [...out]
}
