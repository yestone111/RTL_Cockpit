// 时钟域 / 复位域分析（v1.5 修 9：确定 / 推断 / 未知 三级；
// 简化规则见 v1.0 §5.3：只做端口直连传播，分频/门控不做语义）

import type { InstanceNode, ModuleInfo, PortConnection } from './types'
import type { Project } from './project'

export type Certainty = 'certain' | 'inferred' | 'unknown'

export interface DomainInfo {
  /** 主时钟域（多时钟域时取确定优先的一个，用于节点底色等单值场景） */
  clockId: string | null
  clockCert: Certainty
  /**
   * 该实例**涉及的全部**时钟域。
   * 多时钟模块很常见（如 tc_quad 同时吃 nap_clk / reg_clk / mlp_clk），
   * 只保留一个会让“按信号名高亮”漏掉其它时钟，也会让部分时钟永远进不了图例。
   */
  clockIds: string[]
  /** 主复位域 */
  resetId: string | null
  resetCert: Certainty
  /** 该实例涉及的全部复位域 */
  resetIds: string[]
  /**
   * 本模块**输入端口名 → 域 id** 的映射（时钟 / 复位各一份）。
   * 模块内部逻辑的敏感表写的是端口名（如 `always @(posedge i_mlp_clk)`），
   * 有了这张表才能把“某段内部逻辑属于哪个时钟域”判准（多时钟模块必需）。
   */
  clockPorts: Record<string, string>
  resetPorts: Record<string, string>
}

export type SignalKind = 'clock' | 'reset' | 'data'

/**
 * 复位名判定：**按段判断**而不是裸子串，否则 `burst`/`first`/`worst` 里都含 "rst"，
 * 会被误判成复位（实测 `tc_ost_burst` 就被当成了复位域）。
 * 逐段匹配：整段形如 n?rst/reset/arst/srst + 后缀 n/b/i。
 */
function isResetName(n: string): boolean {
  for (const tok of n.split(/[^a-z]+/)) {
    if (tok && /^n?(rst|reset|arst|areset|srst|sreset)[nbi]*$/.test(tok)) return true
  }
  return false
}

export function classifySignal(name: string): SignalKind {
  const n = name.toLowerCase()
  if (isResetName(n)) return 'reset'
  // 时钟：`clk`/`clock` 出现在名字里基本都是时钟（aclk/hclk/wrclk/clk_out…）
  if (/clk|clock|ck(_|$)/.test(n)) return 'clock'
  return 'data'
}

/** 连接表达式 → 信号名（去位选/取反/括号） */
export function normalizeExpr(expr: string): string {
  let s = expr.trim()
  s = s.replace(/^[~!]+\s*/, '')
  const m = s.match(/([A-Za-z_]\w*)/)
  return m ? m[1] : ''
}

interface SignalDomain { id: string; cert: Certainty }

function findConn(conns: PortConnection[], portName: string, portIdx: number): PortConnection | undefined {
  const named = conns.find(c => c.portName === portName)
  if (named) return named
  const star = conns.find(c => c.portName === '*')
  if (star) return { portName, expr: portName, index: portIdx } // .* 隐式同名连接
  const positional = conns.find(c => c.portName === null && c.index === portIdx)
  return positional
}

/** 从实例化连接推导子模块各输入时钟/复位端口的域 */
function derivePortDomains(
  node: InstanceNode,
  mod: ModuleInfo,
  parentClk: Map<string, SignalDomain>,
  parentRst: Map<string, SignalDomain>,
): { clk: Map<string, SignalDomain>; rst: Map<string, SignalDomain> } {
  const clk = new Map<string, SignalDomain>()
  const rst = new Map<string, SignalDomain>()
  mod.ports.forEach((p, idx) => {
    if (p.dir === 'output') return
    const kind = classifySignal(p.name)
    if (kind === 'data') return
    const conn = findConn(node.portConnections, p.name, idx)
    const sig = conn ? normalizeExpr(conn.expr) : ''
    const parentMap = kind === 'clock' ? parentClk : parentRst
    const target = kind === 'clock' ? clk : rst
    if (sig && parentMap.has(sig)) {
      target.set(p.name, parentMap.get(sig)!)
    } else if (sig && classifySignal(sig) === kind) {
      // 信号名像时钟/复位但无法经端口连接证实 → 推断（修 9）
      target.set(p.name, { id: sig, cert: 'inferred' })
    } else if (!conn || !sig) {
      target.set(p.name, { id: p.name, cert: 'unknown' })
    }
  })
  return { clk, rst }
}

/** 端口域表 → { 端口名: 域 id }（剔除 unknown） */
function portDomainMap(ports: Map<string, SignalDomain>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, v] of ports) {
    if (v.cert === 'unknown') continue
    out[name] = v.id
  }
  return out
}

/** 取一份端口域表里的全部域 id（去重、剔除 unknown） */
function allDomainIds(ports: Map<string, SignalDomain>): string[] {
  const out: string[] = []
  for (const v of ports.values()) {
    if (v.cert === 'unknown') continue
    if (!out.includes(v.id)) out.push(v.id)
  }
  return out
}

function mergeDomains(ports: Map<string, SignalDomain>): SignalDomain | null {
  if (ports.size === 0) return null
  const vals = [...ports.values()]
  const certain = vals.find(v => v.cert === 'certain')
  if (certain) return certain
  const inferred = vals.find(v => v.cert === 'inferred')
  if (inferred) return inferred
  return vals[0]
}

/** 计算全工程实例节点的域归属 */
export function computeDomains(project: Project): Map<string, DomainInfo> {
  const result = new Map<string, DomainInfo>()

  const walk = (
    node: InstanceNode,
    parentClk: Map<string, SignalDomain>,
    parentRst: Map<string, SignalDomain>,
    isRoot = false,
  ) => {
    const defs = project.moduleIndex.get(node.moduleName)
    const mod = defs?.find(d => d.file === node.file) ?? defs?.[0]

    let info: DomainInfo = {
      clockId: null, clockCert: 'unknown', clockIds: [],
      resetId: null, resetCert: 'unknown', resetIds: [],
      clockPorts: {}, resetPorts: {},
    }
    let childClk = parentClk
    let childRst = parentRst

    if (isRoot) {
      // 顶层：输入时钟/复位端口即域源头（确定，修 9）
      const c = mergeDomains(parentClk)
      const r = mergeDomains(parentRst)
      if (c) {
        info = {
          ...info, clockId: c.id, clockCert: 'certain',
          clockIds: allDomainIds(parentClk), clockPorts: portDomainMap(parentClk),
        }
      }
      if (r) {
        info = {
          ...info, resetId: r.id, resetCert: 'certain',
          resetIds: allDomainIds(parentRst), resetPorts: portDomainMap(parentRst),
        }
      }
    } else if (mod) {
      const { clk, rst } = derivePortDomains(node, mod, parentClk, parentRst)
      const c = mergeDomains(clk)
      const r = mergeDomains(rst)
      if (c) {
        info = {
          ...info, clockId: c.id, clockCert: c.cert,
          clockIds: allDomainIds(clk), clockPorts: portDomainMap(clk),
        }
      }
      if (r) {
        info = {
          ...info, resetId: r.id, resetCert: r.cert,
          resetIds: allDomainIds(rst), resetPorts: portDomainMap(rst),
        }
      }
      // 子作用域可见的信号 = 本模块输入端口的域（按端口名）
      childClk = new Map(clk)
      childRst = new Map(rst)
      // 本模块输出端口若名为 clk/rst，无法确认来源 → 推断域（如分频器输出）
      for (const p of mod.ports) {
        if (p.dir !== 'output') continue
        const kind = classifySignal(p.name)
        if (kind === 'clock' && !childClk.has(p.name)) childClk.set(p.name, { id: p.name, cert: 'inferred' })
        if (kind === 'reset' && !childRst.has(p.name)) childRst.set(p.name, { id: p.name, cert: 'inferred' })
      }
    }

    result.set(node.pathId, info)
    for (const child of node.children) walk(child, childClk, childRst)
  }

  for (const root of project.roots) {
    // 顶层：输入时钟/复位端口即域源头（确定）
    const defs = project.moduleIndex.get(root.moduleName)
    const mod = defs?.find(d => d.file === root.file) ?? defs?.[0]
    const clkSrc = new Map<string, SignalDomain>()
    const rstSrc = new Map<string, SignalDomain>()
    if (mod) {
      for (const p of mod.ports) {
        if (p.dir === 'output') continue
        const kind = classifySignal(p.name)
        if (kind === 'clock') clkSrc.set(p.name, { id: p.name, cert: 'certain' })
        if (kind === 'reset') rstSrc.set(p.name, { id: p.name, cert: 'certain' })
      }
    }
    walk(root, clkSrc, rstSrc, true)
  }

  return result
}

/** 时钟/复位树边：子节点的时钟端口连接到父作用域中的某信号 → 一条域边 */
export interface DomainEdge {
  from: string // 父 pathId
  to: string   // 子 pathId
  kind: 'clock' | 'reset'
  domainId: string
  cert: Certainty
}

export function computeDomainEdges(
  project: Project,
  domains: Map<string, DomainInfo>,
): DomainEdge[] {
  const edges: DomainEdge[] = []
  for (const [childPath, parent] of project.parentOf) {
    const info = domains.get(childPath)
    if (!info) continue
    // 多时钟域实例（如同时吃 nap/mlp/reg 三个时钟）要为每个域各出一条边
    for (const id of info.clockIds) {
      edges.push({ from: parent.pathId, to: childPath, kind: 'clock', domainId: id, cert: info.clockCert })
    }
    for (const id of info.resetIds) {
      edges.push({ from: parent.pathId, to: childPath, kind: 'reset', domainId: id, cert: info.resetCert })
    }
  }
  return edges
}
