// 信号流向分析（纯 TS，无 UI / 无宿主依赖）
//
// 需求（2026-09-29）：模块详情里点击信号后，除“相关语句”外再给一张
// **信号流向图**——在本模块范围内回答：
//   这个信号从哪儿来 → 流经哪个子模块 → 去向哪里。
//
// 判定规则（结构启发式，UI 会标注“粗略”）：
//   1) 端口：本模块 input 端口 → 来源为外部；output 端口 → 去向为外部。
//   2) 实例端口连接：表达式里整词出现该信号时，按**子模块对应端口的方向**判定：
//        - 子模块 output 端口 → 该实例是信号的来源（实例输出驱动本信号）
//        - 子模块 input 端口  → 该实例是信号的去向（本信号喂给该实例）
//        - 方向解析不到（黑盒/位置连接）→ 标记“方向未解析”
//   3) 内部语句：把模块体切成顶层语句单元，再切成内层语句，逐个找赋值：
//        - 信号在赋值左侧 → 这是驱动点；右侧标识符即来源
//        - 信号只在右侧   → 这是消费点；左侧标识符即去向
//        - 出现在 posedge/negedge/wait 等事件控制中 → 记为时序用途

import type { ModuleInfo } from './types'
import {
  blankComments, moduleBody, lineOfOffset, oneLine, sliceStatements,
} from './signalIndex'
import { classifySignal, normalizeExpr, type SignalKind } from './clock'

/** 流向节点类别 */
export type FlowNodeKind =
  | 'input-port'      // 本模块输入端口（来源：外部）
  | 'output-port'     // 本模块输出端口（去向：外部）
  | 'instance-out'    // 子模块输出端口驱动本信号
  | 'instance-in'     // 本信号驱动子模块输入端口
  | 'instance-unknown'// 子模块端口方向未解析
  | 'logic'           // 模块内信号/内部逻辑
  | 'const'           // 常量/字面量

/** 逻辑类型：用于在流向图里画成门级符号或平行四边形 */
export type LogicKind = 'mux' | 'and' | 'or' | 'not' | 'xor' | 'arith' | 'seq' | 'other'

/**
 * 从驱动语句判断逻辑类型（画图用，结构启发式）：
 * - 含 `? :` 或 case/if-else 多分支 → 选择器 mux
 * - 位运算 & | ~ ^ → 与/或/非/异或门
 * - 时序块（always/always_ff/process）→ 寄存器级
 * - 其余（算术、复杂表达式）→ other（画成平行四边形）
 */
export function classifyLogic(stmt: string, kind?: string): LogicKind {
  const s = stmt.replace(/\/\/[^\n]*/g, ' ')
  const seq = /^(always|always_ff|always_latch|process)\b/.test((kind ?? '').trim())
    || /\b(posedge|negedge|rising_edge|falling_edge)\b/.test(s)
  if (/\?/.test(s) && /:/.test(s)) return 'mux'
  if (/\bcase[xz]?\b/.test(s) && /:/.test(s)) return 'mux'
  if (seq) return 'seq'
  if (/~|!(?!=)/.test(s) && !/[&|^]/.test(s)) return 'not'
  if (/\^/.test(s)) return 'xor'
  if (/&/.test(s) && !/\|\|?/.test(s)) return 'and'
  if (/\|/.test(s) && !/&/.test(s)) return 'or'
  if (/[+\-*/%]/.test(s.replace(/\[[^\]]*\]/g, ''))) return 'arith'
  return 'other'
}

export interface FlowNode {
  kind: FlowNodeKind
  /** 主标签：信号名或 "实例名.端口名" */
  label: string
  /** 次级说明 */
  detail?: string
  /** 源码行 */
  line?: number
  /** 驱动/消费该节点的语句原文（内部逻辑节点用） */
  stmt?: string
  /** 该跳的逻辑类型（内部逻辑节点用） */
  logicKind?: LogicKind
}

/** 信号直连的子模块实例 */
export interface FlowViaInstance {
  instanceName: string
  moduleName: string
  portName: string
  direction: 'in' | 'out' | 'unknown'
  line: number
}

export interface SignalFlow {
  signal: string
  language: ModuleInfo['language']
  origin: 'input' | 'output' | 'inout' | 'internal'
  isInputPort: boolean
  isOutputPort: boolean
  /** 来源（谁驱动它） */
  sources: FlowNode[]
  /** 去向（它驱动谁） */
  sinks: FlowNode[]
  /** 直连的实例端口 */
  viaInstances: FlowViaInstance[]
  /** 驱动语句摘要（信号在赋值左侧） */
  drivers: string[]
  /** 消费语句摘要（信号在右侧） */
  readers: string[]
  /** 说明/不确定项 */
  notes: string[]
}

// ------------------------------------------------------------------
// 词法小工具
// ------------------------------------------------------------------

/** HDL 关键字（用于把标识符和关键字区分开） */
const KEYWORDS = new Set([
  // Verilog / SystemVerilog
  'module', 'endmodule', 'begin', 'end', 'input', 'output', 'inout', 'wire', 'reg',
  'logic', 'bit', 'byte', 'integer', 'longint', 'shortint', 'time', 'real', 'assign',
  'always', 'always_ff', 'always_comb', 'always_latch', 'initial', 'final', 'if',
  'else', 'case', 'casex', 'casez', 'endcase', 'default', 'for', 'while', 'repeat',
  'forever', 'do', 'posedge', 'negedge', 'edge', 'or', 'and', 'not', 'xor', 'nand',
  'nor', 'xnor', 'buf', 'signed', 'unsigned', 'parameter', 'localparam', 'defparam',
  'genvar', 'generate', 'endgenerate', 'function', 'endfunction', 'task', 'endtask',
  'return', 'typedef', 'enum', 'struct', 'packed', 'union', 'interface', 'endinterface',
  'package', 'endpackage', 'import', 'export', 'extern', 'virtual', 'pure', 'static',
  'automatic', 'local', 'protected', 'rand', 'randc', 'constraint', 'covergroup',
  'property', 'endproperty', 'sequence', 'endsequence', 'disable', 'fork', 'join',
  'join_any', 'join_none', 'wait', 'break', 'continue', 'unique', 'priority',
  'timescale', 'include', 'define', 'ifdef', 'ifndef', 'endif', 'else', 'supply0',
  'supply1', 'tri', 'tri0', 'tri1', 'wand', 'wor', 'string', 'chandle', 'event',
  'void', 'type', 'ref', 'new', 'null', 'this', 'super', 'assert', 'assume', 'cover',
  'expect', 'property', 'endproperty', 'inside', 'with', 'dist', 'iff', 'wildcard',
  // VHDL
  'entity', 'architecture', 'is', 'of', 'port', 'map', 'component', 'end', 'signal',
  'variable', 'constant', 'process', 'downto', 'to', 'others', 'when', 'elsif',
  'then', 'library', 'use', 'all', 'std_logic', 'std_logic_vector', 'std_ulogic',
  'array', 'range', 'generic', 'in', 'out', 'buffer', 'linkage', 'after', 'until',
  'report', 'severity', 'note', 'warning', 'error', 'failure', 'loop', 'next',
  'exit', 'alias', 'attribute', 'block', 'configuration', 'disconnect', 'file',
  'for', 'function', 'generate', 'generic', 'guarded', 'impure', 'inertial',
  'label', 'literal', 'new', 'nor', 'not', 'null', 'on', 'open', 'package',
  'procedure', 'pure', 'record', 'register', 'reject', 'rem', 'select', 'shared',
  'sla', 'sll', 'sra', 'srl', 'subtype', 'transport', 'type', 'unaffected', 'units',
  'wait', 'with', 'xnor', 'xor',
])

/** 数字/位宽字面量（1'b0、8'hFF、32'd10、'1 等） */
function isNumberLiteral(t: string): boolean {
  return /^\d[\d_]*$/.test(t) || /^\d*'[sS]?[bBoOdDhH][0-9a-fA-FxXzZ?_]*$/.test(t)
}

/** 从表达式中提取标识符（去掉关键字与字面量，保留信号名） */
function identifiersIn(expr: string, caseInsensitive: boolean): string[] {
  const out: string[] = []
  const re = /[A-Za-z_]\w*|\d+'[sS]?[bBoOdDhH][0-9a-fA-FxXzZ?_]+/g
  let m: RegExpExecArray | null
  while ((m = re.exec(expr)) !== null) {
    const t = m[0]
    if (/^\d/.test(t) && !/^[A-Za-z_]/.test(t)) continue      // 纯数字 / 位宽字面量
    if (isNumberLiteral(t)) continue
    if (KEYWORDS.has(t)) continue
    if (caseInsensitive && KEYWORDS.has(t.toLowerCase())) continue
    out.push(t)
  }
  return out
}

/** 行为块语句类型（只有这类语句里“出现但判定不了流向”才值得提示） */
const BLOCK_KINDS = /^(always|always_ff|always_comb|always_latch|assign|initial|process)$/

/** 整词正则 */
function wholeWordRe(name: string): RegExp {
  return new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)
}

/** 按分号切内层语句（忽略 ()[]{} 内部的分号，避免 for 头被切断）
 *
 *  每段带上它在入参 `text` 里的起始偏移：调用方据此算**每条语句自己的行号**。
 *  2026-10-01 修：早期只返回字符串，调用方只能用整个 unit 的起始行，
 *  导致 always 块内所有语句的行号都显示成块首那一行（`sync1 <= din;` 在 L16，
 *  却显示 L11）——流向图节点的 L 号、驱动/使用语句列表都跟着错。
 */
function innerStatements(text: string): { text: string; start: number }[] {
  const out: { text: string; start: number }[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '(' || ch === '[' || ch === '{') depth++
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1)
    else if (ch === ';' && depth === 0) {
      // 与旧实现一致：段文本**不含**分号
      out.push({ text: text.slice(start, i), start })
      start = i + 1
    }
  }
  const tail = text.slice(start)
  if (tail.trim()) out.push({ text: tail, start })
  return out
}

/** 找赋值运算符（跳过括号内的比较，如 if (a <= b)） */
function firstAssignOp(s: string): { idx: number; op: string } | null {
  let depth = 0
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '(' || c === '[' || c === '{') { depth++; continue }
    if (c === ')' || c === ']' || c === '}') { depth = Math.max(0, depth - 1); continue }
    if (depth > 0) continue
    const prev = s[i - 1] ?? ''
    const next = s[i + 1] ?? ''
    if (c === '<' && next === '=') return { idx: i, op: '<=' }
    if (c === ':' && next === '=') return { idx: i, op: ':=' }
    if (c === '=' && next !== '=' && !'=!<>+-*/%&|^'.includes(prev)) return { idx: i, op: '=' }
  }
  return null
}

/** 按分隔符切分（忽略 ()[]{} 内的分隔符） */
function splitTopLevel(text: string, sep: string): string[] {
  const out: string[] = []
  let depth = 0
  let cur = ''
  for (const ch of text) {
    if (ch === '(' || ch === '[' || ch === '{') depth++
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1)
    if (ch === sep && depth === 0) { out.push(cur); cur = ''; continue }
    cur += ch
  }
  out.push(cur)
  return out
}

/**
 * 解析赋值左侧：区分**赋值目标**与**下标/位选**。
 * 例如 `mem[wr_ptr] <= din`：目标是 mem，wr_ptr 只是下标（读取）。
 */
function assignTargets(lhsText: string, ci: boolean): { targets: string[]; indexIds: string[] } {
  const targets: string[] = []
  const indexIds: string[] = []
  for (const part of splitTopLevel(lhsText, ',')) {
    const m = /^\s*([A-Za-z_]\w*)/.exec(part)
    if (!m) continue
    targets.push(m[1])
    for (const id of identifiersIn(part.slice(m[0].length), ci)) indexIds.push(id)
  }
  return { targets, indexIds }
}

/**
 * 取赋值左侧文本：从最近的语句分隔处切到运算符前。
 *
 * 注意 `+:` / `-:` 是**索引位选**语法（`o_act[p*DW +: DW] = act_r`），
 * 其中的冒号不是语句分隔符；`[...]` 内的冒号同理。早期版本把 `:` 一律当分隔，
 * 导致这类赋值的左边被切碎、识别不出驱动源（实测漏掉了 swiglu 的全部输出赋值）。
 */
function lhsBefore(s: string, idx: number): string {
  const head = s.slice(0, idx)
  let cut = 0
  let depth = 0
  for (let i = 0; i < head.length; i++) {
    const ch = head[i]
    if (ch === '(' || ch === '[' || ch === '{') { depth++; continue }
    if (ch === ')') { depth = Math.max(0, depth - 1); if (depth === 0) cut = i + 1; continue }
    if (ch === ']' || ch === '}') { depth = Math.max(0, depth - 1); continue }
    if (depth > 0) continue                       // 括号内不算分隔
    if (ch === ';') { cut = i + 1; continue }
    if (ch === ':') {
      const prev = head[i - 1] ?? ''
      if (prev === '+' || prev === '-') continue  // +: / -: 位选
      cut = i + 1
      continue
    }
  }
  let text = head.slice(cut)
  // begin/else/then 等块关键字之后再取一段
  const kw = /\b(begin|else|then|do|loop)\b/g
  let m: RegExpExecArray | null
  let last = -1
  while ((m = kw.exec(text)) !== null) last = m.index + m[0].length
  if (last >= 0) text = text.slice(last)
  // 2026-10-01（R14）：**声明即赋值**（`wire [W-1:0] x = expr;`）的赋值目标以前解析不出来——
  // 这里只剥了 assign/always 等语句关键字，没剥**类型词**，于是 `wire [W-1:0] rtn_now` 的
  // "目标"被当成 `wire`，真正的信号名落进 indexIds（当成下标读取）→ 信号来源整个丢失，
  // 还会多出一个名叫 `wire` 的假节点。真实工程里这种写法有 272 处。
  // 现在按声明前缀的正确次序反复剥：`方向? 类型? 限定词?` + 前置打包维度 `[..]`。
  for (let guard = 0; guard < 8 && DECL_PREFIX_RE.test(text); guard++) {
    text = text.replace(DECL_PREFIX_RE, '')
  }
  return stripLeadingBracketGroups(text).trim()
}

/** 声明前缀关键字（方向词、类型词、限定词）——声明即赋值的赋值目标解析用 */
const DECL_PREFIX_RE =
  /^\s*(?:assign|always(?:_(?:ff|comb|latch))?|initial|process|signal|variable|if|else|begin|end|input|output|inout|wire|reg|logic|bit|byte|integer|longint|shortint|time|realtime|real|var|tri|tri0|tri1|triand|trior|wand|wor|supply0|supply1|signed|unsigned|automatic|static|const|local|protected|rand|randc|genvar)\b/

/** 去掉开头的平衡方括号组（`[7:0] a` → `a`；可有多组，如 `[A][B] a`） */
function stripLeadingBracketGroups(text: string): string {
  let t = text.trimStart()
  while (t.startsWith('[')) {
    let depth = 0
    let end = -1
    for (let i = 0; i < t.length; i++) {
      if (t[i] === '[') depth++
      else if (t[i] === ']') { depth--; if (depth === 0) { end = i; break } }
    }
    if (end < 0) break
    t = t.slice(end + 1).trimStart()
  }
  return t
}

/** 单元是否以声明开头（`wire/reg/logic/...`）——决定 RHS 要不要按顶层逗号截断 */
const DECL_UNIT_RE = /^\s*(?:wire|reg|logic|bit|byte|integer|longint|shortint|time|realtime|real|var|tri|tri0|tri1|wand|wor)\b/

/** 取到第一个**顶层**逗号为止（声明多声明符 `wire a = x, b = y;` 时只保留第一个声明符的表达式） */
function beforeFirstTopComma(text: string): string {
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '(' || ch === '[' || ch === '{') depth++
    else if (ch === ')' || ch === ']' || ch === '}') depth = Math.max(0, depth - 1)
    else if (ch === ',' && depth === 0) return text.slice(0, i)
  }
  return text
}

// ------------------------------------------------------------------
// 模块内实例之间的信号连接（“信号流向”视图用）
// ------------------------------------------------------------------

/**
 * 结构框图（代码框架）里"看得见的实例连线"（2026-10-01，R23）。
 *
 * 背景：用户问"ep_msg_demux 的 o_act_data 不是连到 ep_act_ingress 么？怎么结构框图中没有显示"。
 * 事实：`analyzeModuleConnections` 早就算出了这条边（`i_ep_msg_demux.o_act_data --act_data-->
 * i_ep_act_ingress.i_act_data`），但它只被"信号流向"视图用（而且要"光标在模块内 + 选模块 + 点信号"
 * 三个条件才画）。结构框图只画层次，所以看不到实例间的关系。
 *
 * 本函数把"当前**展开可见**的兄弟实例之间的连线"筛出来，并加两个护栏：
 *   · 只保留 **data** 类（时钟/复位边数量大且噪声高，另有专门的时钟树/复位树视图）；
 *   · 总量上限（默认 80 条），超出按"两端都在可见集合里"的先后顺序截断并置 `truncated`。
 */
export interface VisibleConnectionResult {
  edges: ConnectionEdge[]
  /** 因为上限被截断 */
  truncated: boolean
  /** 该模块内的 data 类连线总数（未截断前） */
  total: number
}

export function visibleConnectionEdges(
  mod: ModuleInfo,
  lookupModule: ((moduleName: string) => ModuleInfo | undefined) | undefined,
  visibleInstances: readonly string[],
  maxEdges = 80,
): VisibleConnectionResult {
  const visible = new Set(visibleInstances)
  const all = analyzeModuleConnections(mod, lookupModule)
    .filter(e => e.kind === 'data' && visible.has(e.fromInstance) && visible.has(e.toInstance))
  const edges = all.slice(0, Math.max(0, maxEdges))
  return { edges, truncated: all.length > edges.length, total: all.length }
}

export interface ConnectionEdge {
  fromInstance: string
  fromPort: string
  toInstance: string
  toPort: string
  /** 连接的信号名（已归一化，去位选/取反） */
  signal: string
  /** 信号类别：data / clock / reset */
  kind: SignalKind
}

/**
 * 找出同一模块内**实例到实例**的信号连接：
 * 某实例的输出端口信号，喂给了另一个实例的输入端口。
 * 依据子模块端口方向判定收发关系（子模块定义缺失时该连接无法判定，跳过）。
 */
export function analyzeModuleConnections(
  mod: ModuleInfo,
  lookupModule?: (moduleName: string) => ModuleInfo | undefined,
): ConnectionEdge[] {
  const producers = new Map<string, { inst: string; port: string }[]>()
  const consumers = new Map<string, { inst: string; port: string }[]>()
  const push = (
    m: Map<string, { inst: string; port: string }[]>,
    key: string, v: { inst: string; port: string },
  ) => {
    const list = m.get(key) ?? []
    list.push(v)
    m.set(key, list)
  }

  for (const inst of mod.instances) {
    const child = lookupModule?.(inst.moduleName)
    for (const conn of inst.portConnections) {
      if (!conn.expr || conn.expr === '.*') continue
      const positional = conn.portName === null || conn.portName === undefined
      const portName = positional
        ? (child?.ports[conn.index]?.name ?? `#${conn.index}`)
        : conn.portName as string
      const cd = positional
        ? child?.ports[conn.index]?.dir
        : child?.ports.find(p => p.name === portName)?.dir
      const dir = cd === 'input' ? 'in' : cd === 'output' ? 'out' : 'unknown'
      if (dir === 'unknown') continue
      const sig = normalizeExpr(conn.expr)
      if (!sig) continue
      if (dir === 'out') push(producers, sig, { inst: inst.instanceName, port: portName })
      else push(consumers, sig, { inst: inst.instanceName, port: portName })
    }
  }

  const out: ConnectionEdge[] = []
  for (const [sig, prods] of producers) {
    const cons = consumers.get(sig)
    if (!cons) continue
    for (const a of prods) {
      for (const b of cons) {
        if (a.inst === b.inst) continue
        out.push({
          fromInstance: a.inst, fromPort: a.port,
          toInstance: b.inst, toPort: b.port,
          signal: sig, kind: classifySignal(sig),
        })
      }
    }
  }
  return out
}

// ------------------------------------------------------------------
// 流向图布局：分层 + 回流复制，保证所有箭头自左向右
// ------------------------------------------------------------------

export interface FlowNodeIn {
  /** 稳定 key（同模块内同名实例用序号区分） */
  key: string
  instanceName: string
  moduleName: string
}

export interface FlowEdgeIn {
  from: string
  to: string
  signal: string
}

export interface FlowNodeOut extends FlowNodeIn {
  /** 层号（0 = 最左） */
  layer: number
  /** 该节点是回流复制出来的副本；值为原节点 key */
  duplicateOf?: string
}

export interface FlowEdgeOut {
  from: string
  to: string
  signal: string
  /** 该边连到回流副本上（原方向是回流的） */
  toDuplicate?: boolean
}

export interface FlowLayout {
  nodes: FlowNodeOut[]
  edges: FlowEdgeOut[]
  /** 最大层号（列数 = maxLayer + 1） */
  maxLayer: number
  /** 因回流而新增的副本数 */
  duplicates: number
}

/**
 * 把「实例 + 数据连接」排成自左向右的分层流向图。
 *
 * - 用 DFS 找出**回流边**（指向祖先的边）；
 * - 先按无环子图做最长路径分层，箭头一律 layer 递增；
 * - 每条回流边 u→v：把 v **复制一份**放到 layer[u]+1 层，边改为连到副本
 *   —— 这样图里不再有反向箭头（用户要求：回流就再画一个模块副本）。
 */
export function layoutFlowGraph(nodes: FlowNodeIn[], edges: FlowEdgeIn[]): FlowLayout {
  const byKey = new Map(nodes.map(n => [n.key, n]))
  const valid = edges.filter(e => byKey.has(e.from) && byKey.has(e.to) && e.from !== e.to)

  // 邻接表
  const out = new Map<string, FlowEdgeIn[]>()
  for (const n of nodes) out.set(n.key, [])
  for (const e of valid) out.get(e.from)!.push(e)

  // DFS 找回流边（gray = 当前递归栈上）
  const color = new Map<string, 0 | 1 | 2>()
  for (const n of nodes) color.set(n.key, 0)
  const back = new Set<FlowEdgeIn>()
  const visit = (key: string) => {
    color.set(key, 1)
    for (const e of out.get(key) ?? []) {
      const c = color.get(e.to) ?? 0
      if (c === 1) back.add(e)
      else if (c === 0) visit(e.to)
    }
    color.set(key, 2)
  }
  for (const n of nodes) if (color.get(n.key) === 0) visit(n.key)

  const forward = valid.filter(e => !back.has(e))
  const incoming = new Map<string, FlowEdgeIn[]>()
  for (const n of nodes) incoming.set(n.key, [])
  for (const e of forward) incoming.get(e.to)!.push(e)

  // Kahn 拓扑序 + 最长路径分层
  const indeg = new Map<string, number>()
  for (const n of nodes) indeg.set(n.key, incoming.get(n.key)!.length)
  const layer = new Map<string, number>()
  for (const n of nodes) layer.set(n.key, 0)
  const queue = nodes.filter(n => indeg.get(n.key) === 0).map(n => n.key)
  while (queue.length > 0) {
    const key = queue.shift()!
    for (const e of out.get(key) ?? []) {
      if (back.has(e)) continue
      layer.set(e.to, Math.max(layer.get(e.to) ?? 0, (layer.get(key) ?? 0) + 1))
      indeg.set(e.to, (indeg.get(e.to) ?? 1) - 1)
      if (indeg.get(e.to) === 0) queue.push(e.to)
    }
  }

  const outNodes: FlowNodeOut[] = nodes.map(n => ({ ...n, layer: layer.get(n.key) ?? 0 }))
  const outEdges: FlowEdgeOut[] = forward.map(e => ({ from: e.from, to: e.to, signal: e.signal }))

  // 回流边 → 复制目标节点到源节点右侧一层
  const dupBy = new Map<string, string>()   // `${targetKey}@${layer}` → 副本 key
  let dupSeq = 0
  for (const e of back) {
    const srcLayer = layer.get(e.from) ?? 0
    const wantLayer = srcLayer + 1
    const sig = `${e.to}@${wantLayer}`
    let dupKey = dupBy.get(sig)
    if (!dupKey) {
      dupKey = `${e.to}~ret${++dupSeq}`
      dupBy.set(sig, dupKey)
      const orig = byKey.get(e.to)!
      outNodes.push({ ...orig, key: dupKey, layer: wantLayer, duplicateOf: e.to })
    }
    outEdges.push({ from: e.from, to: dupKey, signal: e.signal, toDuplicate: true })
  }

  const maxLayer = outNodes.reduce((m, n) => Math.max(m, n.layer), 0)
  return { nodes: outNodes, edges: outEdges, maxLayer, duplicates: dupSeq }
}

// ------------------------------------------------------------------
// 主分析入口
// ------------------------------------------------------------------

/**
 * 空流向（兜底）：保证「点信号一定弹出两个窗口」。
 * 只要信号点得动，就不会出现“点了没反应”的静默失败 ——
 * 右窗退化为“未识别到来源/去向”，而不是整窗不弹。
 */
export function emptySignalFlow(
  signalName: string,
  origin: SignalFlow['origin'] = 'internal',
  language: ModuleInfo['language'] = 'verilog',
): SignalFlow {
  return {
    signal: signalName,
    language,
    origin,
    isInputPort: origin === 'input',
    isOutputPort: origin === 'output',
    sources: [],
    sinks: [],
    viaInstances: [],
    drivers: [],
    readers: [],
    notes: ['未分析出流向（信号可能只出现在模块端口表中，或模块内没有可解析的语句）'],
  }
}

/**
 * 分析某信号在本模块内的流向。
 *
 * @param mod        目标模块定义
 * @param source     该模块所在文件全文
 * @param signalName 信号名
 * @param lookupModule 可选：按模块名查子模块定义（用于判定实例端口方向；
 *                     缺省时实例端口方向记为“未解析”）
 */
export function analyzeSignalFlow(
  mod: ModuleInfo,
  source: string,
  signalName: string,
  lookupModule?: (moduleName: string) => ModuleInfo | undefined,
): SignalFlow {
  const clean = blankComments(source)
  const { start: bodyStart, text: body } = moduleBody(clean, mod)
  const units = sliceStatements(body)
  const re = wholeWordRe(signalName)
  const ci = mod.language === 'vhdl'

  const portDir = new Map(mod.ports.map(p => [p.name, p.dir]))
  // 模块参数/局部参数：elaboration 时就是常量，**不是信号**。
  // 2026-10-01（R14）：以前它们和普通标识符一样被当成"内部逻辑"来源（如 `RD_LAT`），
  // 在界面上看着像信号、点它又什么都切不过去；现在按常量标注，诚实且不误导。
  const paramNames = new Set((mod.params ?? []).map(p => p.name))
  const ownDir = portDir.get(signalName)
  const origin: SignalFlow['origin'] =
    ownDir === 'input' ? 'input' : ownDir === 'output' ? 'output' : ownDir === 'inout' ? 'inout' : 'internal'

  const sources: FlowNode[] = []
  const sinks: FlowNode[] = []
  const viaInstances: FlowViaInstance[] = []
  const drivers: string[] = []
  const readers: string[] = []
  const notes: string[] = []

  // 1) 端口自身：输入端口来自外部；输出端口去往外部
  if (origin === 'input' || origin === 'inout') {
    sources.push({
      kind: 'input-port', label: signalName,
      detail: '本模块输入端口 · 来自上层/外部', line: mod.lineRange[0],
    })
  }
  if (origin === 'output' || origin === 'inout') {
    sinks.push({
      kind: 'output-port', label: signalName,
      detail: '本模块输出端口 · 送往上层/外部', line: mod.lineRange[0],
    })
  }

  // 2) 子模块实例端口连接
  for (const inst of mod.instances) {
    const child = lookupModule?.(inst.moduleName)
    const childDir = new Map((child?.ports ?? []).map(p => [p.name, p.dir]))
    for (const conn of inst.portConnections) {
      if (!conn.expr || !re.test(conn.expr)) continue
      const positional = conn.portName === null || conn.portName === undefined
      const portName = positional
        ? (child?.ports[conn.index]?.name ?? `#${conn.index}`)
        : conn.portName as string
      const cd = positional ? child?.ports[conn.index]?.dir : childDir.get(portName)
      const direction: FlowViaInstance['direction'] =
        cd === 'input' ? 'in' : cd === 'output' ? 'out' : 'unknown'

      viaInstances.push({
        instanceName: inst.instanceName, moduleName: inst.moduleName,
        portName, direction, line: inst.lineRange[0],
      })

      if (direction === 'out') {
        sources.push({
          kind: 'instance-out', label: `${inst.instanceName}.${portName}`,
          detail: `${inst.moduleName} 输出 · 驱动本信号`, line: inst.lineRange[0],
        })
      } else if (direction === 'in') {
        sinks.push({
          kind: 'instance-in', label: `${inst.instanceName}.${portName}`,
          detail: `本信号 · 送入 ${inst.moduleName} 输入`, line: inst.lineRange[0],
        })
      } else {
        sinks.push({
          kind: 'instance-unknown', label: `${inst.instanceName}.${portName}`,
          detail: `${inst.moduleName} 端口 · 方向未解析（黑盒或位置连接）`, line: inst.lineRange[0],
        })
        notes.push(`L${inst.lineRange[0]}：实例 ${inst.instanceName} 的端口 ${portName} 方向无法确定（子模块 ${inst.moduleName} 未找到定义或为位置连接）`)
      }
    }
  }

  // 3) 内部语句
  // 纯实例化语句已在第 2 步按端口方向处理，这里跳过以免重复计入与噪声说明。
  // 注意只跳过**本身就是实例化**的语句：generate 块里常常既例化又写 assign
  // （`generate for(…) begin … inst u(…); assign o_act[..] = r; end`），
  // 早期按“文本里出现实例名”就跳过整块，导致这类赋值全部丢失。
  const isInstanceUnit = (text: string): boolean => {
    if (/^\s*(assign|always|initial|generate|for|if|case|begin|end)\b/.test(text)) return false
    return mod.instances.some(inst => wholeWordRe(inst.instanceName).test(text))
  }

  for (const u of units) {
    if (!re.test(u.text)) continue
    if (isInstanceUnit(u.text)) continue
    const unitLine = lineOfOffset(bodyStart + u.start, clean)
    let touched = false

    for (const seg of innerStatements(u.text)) {
      const st = seg.text
      if (!re.test(st)) continue
      const op = firstAssignOp(st)
      if (!op) {
        // 无赋值的出现：事件控制（时钟/复位）等
        if (/\b(posedge|negedge|edge|wait|@|process)\b/.test(st)) {
          const line = lineOfOffset(bodyStart + u.start + seg.start, clean)
          notes.push(`L${line}：作为时序/事件控制参与（${oneLine(st, 46)}）`)
          touched = true
        }
        continue
      }
      // 行号取**赋值运算符**所在位置：innerStatements 的段起点在上一条语句的分号之后
      // （含换行与缩进），块内第一段还带着 `always @(...) begin` 前言，
      // 拿段起点算会分别偏 1 行和偏到块首行。运算符一定落在真正那条语句的行上。
      const line = lineOfOffset(bodyStart + u.start + seg.start + op.idx, clean)
      const lhsText = lhsBefore(st, op.idx)
      // 声明即赋值可能一条里写多个声明符（`wire a = x, b = y;`）：
      // 只保留第一个声明符的表达式，否则 b/y 会被当成 a 的来源（宁可少算，不要算错）
      const rhsRaw = st.slice(op.idx + op.op.length)
      const rhsText = DECL_UNIT_RE.test(st) ? beforeFirstTopComma(rhsRaw) : rhsRaw
      const { targets, indexIds } = assignTargets(lhsText, ci)
      const rhsIds = identifiersIn(rhsText, ci)
      const inTarget = targets.includes(signalName)
      const inIndex = indexIds.includes(signalName)
      const inRhs = rhsIds.includes(signalName)
      if (!inTarget && !inIndex && !inRhs) continue
      touched = true

      // (a) 该信号是赋值目标 → 这里是它的驱动点，右侧标识符即来源
      const logicKind = classifyLogic(st, u.kind)
      if (inTarget) {
        drivers.push(`L${line} ${oneLine(st, 78)}`)
        for (const id of rhsIds) {
          if (id === signalName) { notes.push(`L${line}：自反馈（右侧引用自身）`); continue }
          if (paramNames.has(id)) {
            sources.push({ kind: 'const', label: id, detail: '模块参数（elaboration 时常量，不是信号）', line })
          } else if (portDir.get(id) === 'input') {
            sources.push({ kind: 'input-port', label: id, detail: '本模块输入端口 · 参与驱动该信号', line })
          } else {
            sources.push({
              kind: 'logic', label: id, detail: `经 ${logicKind} 级逻辑驱动该信号`,
              line, stmt: oneLine(st, 90), logicKind,
            })
          }
        }
        if (rhsIds.length === 0 && /[0-9]|\'/.test(rhsText)) {
          sources.push({ kind: 'const', label: oneLine(rhsText, 22), detail: '常量/字面量驱动', line })
        }
      }

      // (b) 该信号只作下标/位选被读取（如 mem[wr_ptr]）→ 流向被选中的目标
      if (inIndex) {
        readers.push(`L${line} ${oneLine(st, 78)}`)
        for (const t of targets) {
          sinks.push({
            kind: 'logic', label: t, detail: '作为下标/位选读取该信号',
            line, stmt: oneLine(st, 90), logicKind,
          })
        }
      }

      // (c) 该信号出现在右侧 → 运算结果流向赋值目标
      if (inRhs && !inTarget) {
        readers.push(`L${line} ${oneLine(st, 78)}`)
        if (targets.length === 0) {
          sinks.push({ kind: 'logic', label: '表达式运算', detail: '该信号参与表达式运算', line })
        } else {
          for (const t of targets) {
            sinks.push({
              kind: 'logic', label: t, detail: `经 ${logicKind} 级逻辑流入该信号`,
              line, stmt: oneLine(st, 90), logicKind,
            })
          }
        }
      }
    }

    // 兜底说明只对行为块有意义：声明语句（wire/reg/signal…）里出现信号属于正常定义
    if (!touched && BLOCK_KINDS.test(u.kind)) {
      readers.push(`L${unitLine} ${oneLine(u.text, 78)}`)
      notes.push(`L${unitLine}：出现在 ${u.kind} 语句中，但未能判定流向（启发式）`)
    }
  }

  // 4) 去重（同 kind + label 只保留首次）
  const dedupe = (arr: FlowNode[]): FlowNode[] => {
    const seen = new Set<string>()
    return arr.filter(n => {
      const k = `${n.kind}|${n.label}`
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
  }
  const uniqSources = dedupe(sources)
  const uniqSinks = dedupe(sinks)

  if (uniqSources.length === 0) {
    notes.push(origin === 'internal'
      ? '未找到明确的驱动来源：可能是未初始化信号、黑盒输出，或写法超出结构启发式范围'
      : '未在本模块内找到驱动来源')
  }
  if (uniqSinks.length === 0) {
    notes.push('未找到明确的使用位置：该信号可能仅在声明或端口连接表达式中出现')
  }

  return {
    signal: signalName,
    language: mod.language,
    origin,
    isInputPort: origin === 'input' || origin === 'inout',
    isOutputPort: origin === 'output' || origin === 'inout',
    sources: uniqSources,
    sinks: uniqSinks,
    viaInstances,
    drivers: drivers.slice(0, 12),
    readers: readers.slice(0, 12),
    notes: notes.slice(0, 8),
  }
}
