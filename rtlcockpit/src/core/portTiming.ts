// 接口时序（静态推导）—— 本仓自建视图，**不挂论文编号**（2026-10-12 用户口径：
// "和论文没关系就别写编号，默认开启，也不用在增强模块里显示"）。
// 做法上借鉴了"把波形相关的赋值追踪回源码语句"这个通用思路（AST 波形追踪），
// 但它**不是**任何论文方法的实现，界面与报告里都不做那样的声称。
//
// 它回答的问题：**这个模块的入口（input 端口）到出口（output 端口）之间，逻辑上隔了几拍、
// 是不是跨时钟域、出口到底有没有被本模块驱动**。做法是把模块体内的
// `assign` 与 `always` 块解析成一张"信号 → 信号"的图（边带 0/1 拍权重），
// 再对每个出口做最短路（最少拍）与最长路（最多拍）：
//
//   · 0 拍 = 纯组合路径；N 拍 = 中间经过 N 级寄存器；跨 ≥2 个时钟 → 标 cdc；
//   · 出口没有任何入边 → **unknown**（很可能是例化子模块驱动，或语句形式没被支持）；
//   · 只被常量驱动 → **const**。
//
// ⚠ 诚实边界（界面与报告里必须原样显示，不许省）：
//   这是**静态推导，不是仿真**。它只反映"端口之间隔了几级寄存器"，
//   **推不出**激励相关行为（握手、FIFO 满空、状态机走向、复位序列、X 传播）。
//   带条件的赋值（if/case）只做保守近似（取所有分支里出现过的边，并打 approx 标记）。
//   真要波形，得走仿真出 VCD 那条路（另做）。

import { blankComments, moduleBody, sliceStatements } from './signalIndex'
import type { ModuleInfo, PortDecl } from './types'

/** 一条边：信号 from 经过 cycles 级后影响信号 to */
export interface TimingEdge {
  from: string
  to: string
  /** 0 = 组合直连；1 = 过了一级寄存器 */
  cycles: 0 | 1
  /** 该边所在的时序块时钟（组合边为 undefined） */
  clock?: string
  /** 边所在的源码行（1 基） */
  line: number
  /** 语句原文（压缩成一行，给"依据"列显示） */
  text: string
}

/** 一个出口端口的时序结论 */
export interface PortTimingEntry {
  port: string
  /** 端口声明行 */
  line: number
  /** 位宽原文（无位宽为空串） */
  width: string
  /** 最少拍（null = 未知） */
  minCycles: number | null
  /** 最多拍（null = 未知或不适用） */
  maxCycles: number | null
  kind: 'comb' | 'reg' | 'cdc' | 'unknown' | 'const'
  /** 各入口到这个出口的拍数（按拍数升序） */
  fromPorts: { from: string; cycles: number }[]
  /** 决定性入口（拍数最少的那个；未知时为 null） */
  from: string | null
  /** 依据（源码行 + 语句），按路径顺序 */
  evidence: { line: number; text: string }[]
  /** 结论是否含近似（带条件赋值 / 多路径 / 反馈环） */
  approx: boolean
  /** 人话结论 */
  note: string
}

/** 未被本模块解析出驱动的信号（多半来自例化子模块） */
export interface UnresolvedSignal {
  signal: string
  reason: string
}

export interface PortTimingReport {
  module: string
  language: ModuleInfo['language']
  /** 识别到的时钟（出现在 posedge/negedge 里；isPort=false 表示它不在端口表上） */
  clocks: { name: string; line: number; isPort: boolean }[]
  /** 识别到的复位端口（名字像 rst/reset 且出现在时序块条件里） */
  resets: { name: string; line: number; activeLow: boolean; isPort: boolean }[]
  /** 每个出口一条 */
  entries: PortTimingEntry[]
  /** 入口端口（画波形用） */
  inputPorts: { name: string; line: number; width: string }[]
  unresolved: UnresolvedSignal[]
  /** 图上出现的所有边（面板"依据"与调试用） */
  edges: TimingEdge[]
  /** 画多少拍（= 2 + 最大已知拍数，夹在 3..12） */
  cycles: number
  /** 必须原样显示的诚实边界 */
  disclaimer: string
}

export const PORT_TIMING_DISCLAIMER =
  '静态推导（源自 RTL 的 assign / always 结构），**不是仿真**：只说明入口到出口隔了几级寄存器，'
  + '推不出激励相关行为（握手 / FIFO 满空 / 状态机走向 / 复位序列 / X 传播）。带条件的赋值按保守近似处理。'

const SV_KEYWORDS = new Set([
  'begin', 'end', 'if', 'else', 'case', 'casex', 'casez', 'endcase', 'default', 'for', 'while',
  'posedge', 'negedge', 'edge', 'always', 'always_ff', 'always_comb', 'always_latch', 'initial',
  'assign', 'wire', 'reg', 'logic', 'bit', 'input', 'output', 'inout', 'module', 'endmodule',
  'generate', 'endgenerate', 'genvar', 'localparam', 'parameter', 'signed', 'unsigned', 'integer',
  'function', 'endfunction', 'task', 'endtask', 'return', 'unique', 'priority', 'automatic',
  'and', 'or', 'not', 'xor', 'nand', 'nor', 'xnor', 'buf', 'true', 'false', 'null',
])

/** 压缩成一行（报告里显示用；不动源码） */
function oneLine(t: string): string {
  return t.replace(/\s+/g, ' ').trim().slice(0, 160)
}

/** 去掉下标/位选/成员访问，取基础标识符：`a[3:0]` → `a`，`s.x` → `s` */
function baseName(expr: string): string {
  return expr.replace(/\s+/g, '')
}

/** 从一段表达式里取所有"可能被读的标识符" */
function readNames(expr: string): string[] {
  const out: string[] = []
  const re = /[A-Za-z_][A-Za-z0-9_$]*/g
  let m: RegExpExecArray | null
  while ((m = re.exec(expr)) !== null) {
    const w = m[0]
    if (SV_KEYWORDS.has(w)) continue
    // 排除 `3'd5` / `32'hDEAD_BEEF` 这类**进制字面量**：紧跟在单引号后面的那段不是信号名
    // （旧写法只挡单字符 b/d/h/o，`1'b0` 会被当成信号 `b0`，「常量驱动」被误判成「未知」）
    const before = expr.slice(0, m.index)
    if (/'\s*$/.test(before)) continue
    out.push(w)
  }
  return out
}

/** 名字像时钟/复位（仅用于**候选**，最终是否算时钟要看它出现在正/负沿列表里） */
const CLOCKISH = /^(?:.*_)?(?:clk|clock|ck)(?:_|$|\d)/i
const CLOCKISH_PLAIN = /^(?:i_|o_)?(?:clk|clock|ck)$/i
const RESETISH = /^(?:i_|o_|n_|s_|a_)?(?:rst|reset|rst_n|reset_n|arst|areset|srst|sync_rst)/i

/** 行号（1 基）：把绝对偏移换算成行号 */
function lineAt(clean: string, offset: number, lineStarts: number[]): number {
  let lo = 0
  let hi = lineStarts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (lineStarts[mid] <= offset) lo = mid
    else hi = mid - 1
  }
  return lo + 1
}

function lineStartsOf(text: string): number[] {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1)
  return starts
}

/**
 * 端口声明行（`PortDecl` 本身不带行号，这里按"模块头范围内第一次出现该名字"定位）。
 * 找不到就返回 0 —— 宁可显示 0，也不编一个像模像样的行号。
 */
function portLine(clean: string, mod: ModuleInfo, lineStarts: number[], bodyStart: number, name: string): number {
  const from = lineStarts[Math.max(0, (mod.lineRange?.[0] ?? 1) - 1)] ?? 0
  const region = clean.slice(from, bodyStart)
  try {
    const m = new RegExp(`\\b${name}\\b`).exec(region)
    if (m) return lineAt(clean, from + m.index, lineStarts)
  } catch { /* 名字里有正则元字符（极少见）：退回 0 */ }
  return 0
}

/**
 * 这个端口是不是被**例化子模块**驱动的（在某个实例的端口连接表达式里出现过）。
 *
 * 为什么要单独认这一种：真实工程的顶层往往只有例化、没有一句 `assign`，
 * 于是出口"没有入边"。这时如果说成"没找到驱动"，用户会以为工具坏了；
 * 如实说成"由子模块驱动、子模块内部级数不在本图范围"才是真的。
 */
function instanceDriverOf(mod: ModuleInfo, portName: string):
  { instance: string; moduleName: string; line: number } | null {
  for (const inst of mod.instances ?? []) {
    for (const conn of inst.portConnections ?? []) {
      const named = conn.portName === portName
      let mentioned = false
      if (conn.expr) {
        try {
          mentioned = new RegExp(`\\b${portName}\\b`).test(conn.expr)
        } catch { mentioned = false }
      }
      if (named || mentioned) {
        return { instance: inst.instanceName, moduleName: inst.moduleName, line: inst.lineRange?.[0] ?? 0 }
      }
    }
  }
  return null
}

/**
 * 顺着入边往回走到"没有驱动源"的根信号（出口为什么走不到任何入口的取证）。
 * 只走有限步；环会被 seen 挡住。
 */
function rootsOf(start: string, incoming: Map<string, TimingEdge[]>): string[] {
  const seen = new Set<string>()
  const roots = new Set<string>()
  const walk = (n: string): void => {
    if (seen.has(n)) return
    seen.add(n)
    const ins = (incoming.get(n) ?? []).filter(e => e.from !== '(常量)')
    if (ins.length === 0) { roots.add(n); return }
    for (const e of ins) walk(e.from)
  }
  walk(start)
  return [...roots].sort()
}

/**
 * 出口"走不到任何入口"时的如实解释：说清它是被谁驱动的、那个驱动源又断在哪里。
 * 顶层只有例化是常态，含糊成"只有内部信号驱动"等于什么都没说。
 */
function explainUnreachable(
  mod: ModuleInfo,
  portName: string,
  incoming: Map<string, TimingEdge[]>,
): { note: string; reason: string } {
  const roots = rootsOf(portName, incoming)
  for (const r of roots) {
    const inst = instanceDriverOf(mod, r)
    if (inst) {
      return {
        note: `未知：它由 ${r} 驱动，而 ${r} 由子模块 ${inst.instance}（${inst.moduleName}）驱动 —— 子模块内部时序不在本图范围`,
        reason: `驱动源 ${r} 来自例化子模块 ${inst.instance}（${inst.moduleName}${inst.line ? ` · L${inst.line}` : ''}）`,
      }
    }
  }
  const named = roots.slice(0, 4).join('、')
  return {
    note: `未知：它的驱动源（${named || portName}）在本模块内没有赋值语句（未支持的写法 / 黑盒）`,
    reason: `驱动源 ${named || portName} 在本模块内没有被赋值`,
  }
}

/** 一个时序块的时钟（从敏感列表里取 posedge/negedge 的信号名） */
function clockOfUnit(unitText: string): string | undefined {
  const m = /@\s*\(([^)]*)\)/.exec(unitText)
  if (!m) return undefined
  const sens = m[1]
  const cm = /\b(?:pos|neg)edge\s+([A-Za-z_][A-Za-z0-9_$]*)/.exec(sens)
  return cm ? cm[1] : undefined
}

/** 该块是否含条件（用于打 approx 标记） */
function hasConditional(unitText: string): boolean {
  return /\b(if|case|casex|casez)\b/.test(unitText)
}

/**
 * 分析一个模块的端口时序。
 *
 * @param mod    模块定义（来自工程索引）
 * @param source 该模块所在文件全文
 */
export function analyzePortTiming(mod: ModuleInfo, source: string): PortTimingReport {
  const clean = blankComments(source)
  const lineStarts = lineStartsOf(clean)
  const { start: bodyStart, text: body } = moduleBody(clean, mod)
  const units = sliceStatements(body)

  const ports = mod.ports ?? []
  const inputPorts = ports.filter(p => p.dir === 'input')
  const outputPorts = ports.filter(p => p.dir === 'output')
  const portByName = new Map(ports.map(p => [p.name, p]))

  /** 该模块内出现过的信号名（端口 + 内部声明 + 图上节点） */
  const isKnownSignal = (n: string): boolean => {
    if (portByName.has(n)) return true
    return declared.has(n)
  }
  const declared = new Set<string>()
  for (const u of units) {
    // 内部声明：`logic/wire/reg [..] a, b;`
    const dm = /^\s*(?:logic|wire|reg|bit|integer|genvar)\b[^;]*/i.exec(u.text)
    if (!dm) continue
    for (const n of readNames(dm[0])) {
      if (SV_KEYWORDS.has(n)) continue
      declared.add(n)
    }
  }

  const edges: TimingEdge[] = []
  const clocksFound = new Map<string, number>()
  const resetsFound = new Map<string, { line: number; activeLow: boolean; strength: number; why: string }>()

  for (const u of units) {
    const line = lineAt(clean, bodyStart + u.start, lineStarts)
    const clock = clockOfUnit(u.text)
    const seq = clock !== undefined && /\b(?:always|always_ff)\b/.test(u.text)
    const approxUnit = hasConditional(u.text)
    if (clock) clocksFound.set(clock, clocksFound.get(clock) ?? line)

    // 逐个赋值：`lhs <= rhs;` / `lhs = rhs;`
    const re = /([A-Za-z_][A-Za-z0-9_$]*(?:\s*\[[^\]]*\])?)\s*(<=|=)(?!=)/g
    let m: RegExpExecArray | null
    while ((m = re.exec(u.text)) !== null) {
      const lhsRaw = m[1]
      const op = m[2]
      const lhs = readNames(lhsRaw)[0]
      if (!lhs) continue
      const semi = u.text.indexOf(';', m.index + m[0].length)
      const rhs = u.text.slice(m.index + m[0].length, semi < 0 ? u.text.length : semi)
      const cycles: 0 | 1 = seq && op === '<=' ? 1 : 0
      for (const r of readNames(rhs)) {
        if (r === lhs) continue
        edges.push({
          from: r,
          to: lhs,
          cycles,
          clock: cycles === 1 ? clock : undefined,
          line,
          text: oneLine(`${lhs} ${op} ${rhs}`),
        })
      }
      // 常量驱动（RHS 里没有任何已知信号）
      const rhsNames = readNames(rhs).filter(isKnownSignal)
      if (rhsNames.length === 0 && !edges.some(e => e.to === lhs && e.line === line && e.cycles === cycles)) {
        edges.push({ from: '(常量)', to: lhs, cycles, clock: cycles === 1 ? clock : undefined, line, text: oneLine(`${lhs} ${op} ${rhs}`) })
      }
    }

    // 复位识别（2026-10-12 重写，用户报 `ep_act_ingress` 的 i_rstn 画反了）
    //
    // 三层证据，**强度高的赢，弱的绝不覆盖强的**（旧实现里后出现的 `if (i_rstn)` 把
    // 前面正确的 `if (~i_rstn)` 覆盖成高有效 —— 那段其实只是 `ifndef SYNTHESIS` 里的 $error 守护，
    // 不含任何赋值，根本不是复位分支）：
    //   4 = 敏感列表边沿（negedge → 低有效 / posedge → 高有效）
    //   3 = 带赋值的复位条件（`if (~rst_n)` / `if (!rst_n)` / `if (rst_n == 1'b0)` / `if (rst)`）
    //   1 = 不带赋值的条件（多半是守护/调试块）或仅凭名字（n 结尾 = 低有效）
    if (seq) {
      const note = (name: string, activeLow: boolean, strength: number, why: string): void => {
        if (!portByName.has(name) || !RESETISH.test(name)) return
        const prev = resetsFound.get(name)
        if (prev === undefined || strength > prev.strength) {
          resetsFound.set(name, { line, activeLow, strength, why })
        }
      }
      // 4：敏感列表边沿（异步复位的强证据）
      const sens = /@\s*\(([^)]*)\)/.exec(u.text)?.[1] ?? ''
      for (const m of sens.matchAll(/\b(negedge|posedge)\s+([A-Za-z_][A-Za-z0-9_$]*)/g)) {
        note(m[2], m[1] === 'negedge', 4, `${m[1]} 边沿`)
      }
      // 3 / 1：条件分支（`!` 与 `~` 都算取反；支持 == 0 / == 1'b0 / == 1 的显式比较）
      for (const cm of u.text.matchAll(/\bif\s*\(\s*([\s\S]{0,60}?)\)/g)) {
        const cond = cm[1]
        const assignBody = (() => {
          // 取 if 之后到块尾的一段（够长即可），看里面有没有非阻塞/阻塞赋值
          const after = u.text.slice((cm.index ?? 0) + cm[0].length, (cm.index ?? 0) + cm[0].length + 400)
          return /<=|(?<![=<>!])=(?!=)/.test(after)
        })()
        const polarity = (name: string): boolean | undefined => {
          const esc = name.replace(/[$]/g, '\\$')
          if (new RegExp(`[!~]\\s*${esc}\\b`).test(cond)) return true
          const eqLow = new RegExp(`${esc}\\s*={2,3}\\s*(1'b0|1'd0|1'h0|0)\\b`).test(cond)
          const eqHigh = new RegExp(`${esc}\\s*={2,3}\\s*(1'b1|1'd1|1'h1|1)\\b`).test(cond)
          if (eqLow) return true
          if (eqHigh) return false
          if (new RegExp(`\\b${esc}\\b`).test(cond)) return false   // 裸 `if (rst)` = 高有效
          return undefined
        }
        for (const name of readNames(cond)) {
          if (!portByName.has(name) || !RESETISH.test(name)) continue
          const low = polarity(name)
          if (low === undefined) continue
          note(name, low, assignBody ? 3 : 1, assignBody ? `条件分支（含赋值）` : `条件分支（不含赋值，多半是守护块）`)
        }
      }
      // 1：仅凭名字（最后的兜底；只在没有任何更强证据时生效）
      for (const n of readNames(u.text)) {
        if (RESETISH.test(n) && portByName.has(n)) note(n, /n$|_n$/i.test(n), 1, '按名字（n 结尾 = 低有效）')
      }
    }
    if (approxUnit) {
      for (const e of edges) if (e.line === line) e.text = `${e.text} （含条件分支，保守近似）`
    }
  }

  // 邻接表（同一对 (from,to) 只保留"拍数最小"的那条边，便于最短路）
  const adj = new Map<string, TimingEdge[]>()
  for (const e of edges) {
    const arr = adj.get(e.from) ?? []
    arr.push(e)
    adj.set(e.from, arr)
  }
  const incoming = new Map<string, TimingEdge[]>()
  for (const e of edges) {
    const arr = incoming.get(e.to) ?? []
    arr.push(e)
    incoming.set(e.to, arr)
  }

  /** 从某个入口出发：到各节点的最少拍 + 时钟集合 + 依据（0/1 权重最短路） */
  const shortestFrom = (src: string): Map<string, { cycles: number; clocks: Set<string>; path: TimingEdge[] }> => {
    const best = new Map<string, { cycles: number; clocks: Set<string>; path: TimingEdge[] }>()
    best.set(src, { cycles: 0, clocks: new Set(), path: [] })
    // 简单 Dijkstra（图很小；0/1 权重）
    const seen = new Set<string>()
    for (;;) {
      let pick: string | null = null
      let pickC = Infinity
      for (const [n, v] of best) {
        if (seen.has(n)) continue
        if (v.cycles < pickC) { pick = n; pickC = v.cycles }
      }
      if (pick === null) break
      seen.add(pick)
      const cur = best.get(pick)!
      for (const e of adj.get(pick) ?? []) {
        const nc = cur.cycles + e.cycles
        const prev = best.get(e.to)
        if (prev === undefined || nc < prev.cycles) {
          const clocks = new Set(cur.clocks)
          if (e.clock) clocks.add(e.clock)
          best.set(e.to, { cycles: nc, clocks, path: [...cur.path, e] })
        }
      }
    }
    return best
  }

  /** 最长路（有环就给 null + 说明） */
  const longestTo = (out: string): { max: number | null; cyclic: boolean } => {
    const memo = new Map<string, number>()
    const inStack = new Set<string>()
    let cyclic = false
    const walk = (n: string): number => {
      if (inStack.has(n)) { cyclic = true; return 0 }
      const cached = memo.get(n)
      if (cached !== undefined) return cached
      inStack.add(n)
      let best = 0
      for (const e of incoming.get(n) ?? []) {
        if (e.from === '(常量)') continue
        best = Math.max(best, e.cycles + walk(e.from))
      }
      inStack.delete(n)
      memo.set(n, best)
      return best
    }
    const max = walk(out)
    return { max: cyclic ? null : max, cyclic }
  }

  const entries: PortTimingEntry[] = []
  const unresolved: UnresolvedSignal[] = []

  for (const p of outputPorts) {
    const ins = (incoming.get(p.name) ?? []).filter(e => e.from !== '(常量)')
    const constOnly = ins.length === 0 && (incoming.get(p.name) ?? []).length > 0
    const base = {
      port: p.name,
      line: portLine(clean, mod, lineStarts, bodyStart, p.name),
      width: p.width ?? '',
    }

    if (ins.length === 0) {
      if (constOnly) {
        entries.push({
          ...base, minCycles: 0, maxCycles: 0, kind: 'const', fromPorts: [], from: null,
          evidence: (incoming.get(p.name) ?? []).map(e => ({ line: e.line, text: e.text })),
          approx: false, note: '只被常量驱动（与入口无关）',
        })
        continue
      }
      const inst = instanceDriverOf(mod, p.name)
      unresolved.push({
        signal: p.name,
        reason: inst
          ? `由例化子模块驱动：${inst.instance}（${inst.moduleName}${inst.line ? ` · L${inst.line}` : ''}）的端口连接里连到它 —— 子模块内部的寄存器级数不在本图范围`
          : '本模块内没找到驱动它的语句（可能是未支持的写法或黑盒）',
      })
      entries.push({
        ...base, minCycles: null, maxCycles: null, kind: 'unknown', fromPorts: [], from: null, evidence: [],
        approx: false,
        note: inst
          ? `未知：本模块内没有驱动它，由子模块 ${inst.instance}（${inst.moduleName}）驱动 —— 子模块内部时序不在本图范围`
          : '未知：本模块内没有驱动它的语句（可能是未支持的写法 / 黑盒）',
      })
      continue
    }

    // 每个入口到这个出口的最少拍
    const fromPorts: { from: string; cycles: number }[] = []
    let best: { from: string; cycles: number; clocks: Set<string>; path: TimingEdge[] } | null = null
    for (const ip of inputPorts) {
      const sp = shortestFrom(ip.name)
      const hit = sp.get(p.name)
      if (!hit) continue
      fromPorts.push({ from: ip.name, cycles: hit.cycles })
      if (best === null || hit.cycles < best.cycles) best = { from: ip.name, cycles: hit.cycles, clocks: hit.clocks, path: hit.path }
    }
    fromPorts.sort((a, b) => a.cycles - b.cycles || a.from.localeCompare(b.from))

    const lp = longestTo(p.name)
    const cdc = best !== null && best.clocks.size >= 2
    const multiPath = ins.length > 1 || (adj.get(p.name)?.length ?? 0) > 1
    const approxFlag = lp.cyclic || (best !== null && best.path.some(e => /保守近似/.test(e.text)))

    let kind: PortTimingEntry['kind']
    let note: string
    if (best === null) {
      kind = 'unknown'
      const ex = explainUnreachable(mod, p.name, incoming)
      note = ex.note
      unresolved.push({ signal: p.name, reason: ex.reason })
    } else if (cdc) {
      kind = 'cdc'
      note = `跨时钟域：路径经过 ${[...best.clocks].join(' → ')}（${best.cycles} 拍）`
    } else if (best.cycles === 0) {
      kind = 'comb'
      note = lp.max !== null && lp.max > 0
        ? `纯组合（0 拍）；但同样影响它的路径最长 ${lp.max} 拍（多路径，看入口到出口的表）`
        : '纯组合：入口变化当拍就到（0 拍）'
    } else {
      kind = 'reg'
      note = `寄存 ${best.cycles} 拍（${lp.max !== null && lp.max !== best.cycles ? `最长 ${lp.max} 拍` : '各路径一致'}）`
    }
    if (lp.cyclic) note += '；图上有反馈/组合环，最长级数无法给出'

    entries.push({
      ...base,
      minCycles: best?.cycles ?? null,
      maxCycles: lp.cyclic ? null : lp.max,
      kind,
      fromPorts,
      from: best?.from ?? null,
      evidence: best?.path.map(e => ({ line: e.line, text: e.text })) ?? [],
      approx: approxFlag,
      note,
    })
  }

  const knownCycles = entries.map(e => e.minCycles ?? 0)
  const maxKnown = knownCycles.length > 0 ? Math.max(...knownCycles) : 0
  const cycles = Math.min(12, Math.max(3, maxKnown + 2))

  return {
    module: mod.moduleName,
    language: mod.language,
    clocks: [...clocksFound.entries()].map(([name, line]) => ({ name, line, isPort: portByName.has(name) })).sort((a, b) => a.line - b.line),
    resets: [...resetsFound.entries()].map(([name, v]) => ({
      name, line: v.line, activeLow: v.activeLow, isPort: portByName.has(name), why: v.why,
    })).sort((a, b) => a.line - b.line),
    entries,
    inputPorts: inputPorts.map(p => ({ name: p.name, line: portLine(clean, mod, lineStarts, bodyStart, p.name), width: p.width ?? '' })),
    unresolved,
    edges,
    cycles,
    disclaimer: PORT_TIMING_DISCLAIMER,
  }
}

// ------------------------------------------------------------------
// 波形模型（**示意**）：把上面的结论摊成"时间轴上的跳变 / 有效窗口"
// ------------------------------------------------------------------
//
// 2026-10-12 用户口径：接口时序里要能看出 **valid 拉高 = 数据有效**、
// **valid 拉低 = 数据无效** 这两个时刻（升降都要），所以这里不只是"一个跳变"：
//   · valid 类端口 → 一条**高电平窗口**（第 1 拍拉高、保持 VALID_HOLD_CYCLES 拍、然后拉低）；
//   · data 类端口 → 同一个窗口里标"数据有效"，窗口外标"无效（x）"；
//   · 出口侧 → 两个沿**各自**按推导拍数后移，并生成两个标记（数据有效 / 数据无效）。
// ⚠ 这些都是**示意**：valid 保持几拍由真实协议决定，这里固定拍数只为把两个沿画出来。

/** 端口角色（靠名字 + 位宽启发式判定；界面上如实说明是启发式） */
export type PortKind = 'clock' | 'reset' | 'valid' | 'data' | 'other'

const VALIDISH = /(?:^|_)(?:valid|vld|dv|val)(?:_|$|\d)/i
const DATAISH = /(?:^|_)(?:data|dat|din|dout|payload|wdata|rdata)(?:_|$|\d)/i

/** 端口角色分类（clock/reset 复用上面的名字判据） */
export function classifyPortKind(name: string, width: string): PortKind {
  if (CLOCKISH.test(name) || CLOCKISH_PLAIN.test(name)) return 'clock'
  if (RESETISH.test(name)) return 'reset'
  if (VALIDISH.test(name)) return 'valid'
  if (width !== '' || DATAISH.test(name)) return 'data'
  return 'other'
}

/**
 * 示意段长（2026-10-12 用户口径）：
 *   `1 拍空闲 → valid 拉高 → 3 拍（保持）→ 「……」→ 3 拍（保持）→ valid 拉低 → 1 拍空闲`
 * 中间的省略号表示"valid 一直保持，真实持续多久由协议决定"（不假装知道具体拍数）。
 */
export const VALID_IDLE_BEFORE = 1
export const VALID_HIGH_AFTER_RISE = 3
export const VALID_HIGH_BEFORE_FALL = 3
export const VALID_IDLE_AFTER = 1
/** 兼容旧名（= 拉高后保持的拍数）：报告/断言里还在用 */
export const VALID_HOLD_CYCLES = VALID_HIGH_AFTER_RISE

/** 时间轴上的标记（valid 拉高 / 拉低这两个时刻） */
export interface TimingMarker {
  cycle: number
  role: 'valid-rise' | 'valid-fall'
  side: 'input' | 'output'
  label: string
  /** 该标记属于哪个端口（出口侧标记用） */
  port?: string
}

/**
 * 轨道**形状**：视图按它选**唯一一个**渲染分支。
 * 为什么要有它：2026-10-12 用户报"rst_n 过了一拍又低又高" —— 根因是复位轨道给了两个沿，
 * 被"valid 高电平窗口"的通用双沿分支顺手画成了两条线。用形状把分支定死，
 * 每类轨道只可能走一条渲染路径（并配断言：复位轨道只有一个沿）。
 */
export type TimingTrackShape = 'clock' | 'level' | 'pulse' | 'bus'

export interface TimingTrack {
  name: string
  role: 'clock' | 'reset' | 'input' | 'output'
  /** 渲染分支（唯一） */
  shape: TimingTrackShape
  /** 复位专用：低有效（`rst_n`）时，初始电平是低（有效），释放后为高 */
  activeLow?: boolean
  /** 位宽原文（空串 = 单 bit） */
  width: string
  /** 值发生变化的拍号（0 基）；空数组 = 这条线上没有变化（不许瞎画） */
  changes: number[]
  /** 一拍内是否来回翻转（时钟专用） */
  toggles?: boolean
  /** 该条线的一句话说明 */
  label: string
  /** 出口专用：结论类别（决定配色/虚实） */
  kind?: PortTimingEntry['kind']
  /** 端口角色（valid / data / …）——决定画法：窗口 or 单跳变 */
  kindClass: PortKind
  /** 有效窗口 [from, to)：valid 类＝高电平窗口；data 类＝数据有效窗口 */
  window?: [number, number]
}

/**
 * 时间轴布局：**列号**取代"连续拍号"（因为中间那一列是省略号，不是真实的一拍）。
 * 列标签由模型给出（视图只负责画），这样"……"与 `T-3 / T-2 / T-1 / T` 的口径只有一处实现。
 */
export interface TimingLayout {
  /** 总列数 */
  cols: number
  /** 省略号所在列（没有 valid 时为 null） */
  gapCol: number | null
  /** 每一列的轴标签：'0'、'1'…、'……'、'T-3'… */
  colLabels: string[]
  /** 入口 valid 拉高的列（没有 valid 时为入口变化列） */
  riseCol: number
  /** 入口 valid 拉低的列（没有 valid 时为 null） */
  fallCol: number | null
  /** 拉高后保持几列（真实保持时间由协议决定，这里是示意） */
  highAfterRise: number
  /** 拉低前保留几列 */
  highBeforeFall: number
}

export interface TimingWaveform {
  cycles: number
  layout: TimingLayout
  tracks: TimingTrack[]
  markers: TimingMarker[]
  stimulus: {
    /** 示意的 valid 保持拍数 */
    validHoldCycles: number
    /** 识别到的 valid 类入口 */
    validInputs: string[]
    /** 识别到的 data 类入口 */
    dataInputs: string[]
    /** 有没有 valid 类入口（没有就不编造有效窗口） */
    hasValid: boolean
  }
  /** 假设（画图前提，必须显示给人看） */
  assumptions: string[]
}

/**
 * 由报告生成**示意**波形。
 *
 * 画法（明确是示意，不是仿真采样）：
 *   · 入口 valid 类 → 第 1 拍拉高、保持 N 拍、拉低；data 类 → 同一窗口标"数据有效"；
 *   · 出口 → 两个沿各按推导拍数后移（`+N 拍`），并按角色生成"数据有效/无效"两个标记；
 *   · 未知出口**不画跳变**（画虚线并标注"未知"）；常量出口标注"与入口无关"。
 */
export function buildTimingWaveform(report: PortTimingReport, opts: { transitionCycle?: number; validHoldCycles?: number } = {}): TimingWaveform {
  const validInputs = report.inputPorts.filter(p => classifyPortKind(p.name, p.width) === 'valid')
  const dataInputs = report.inputPorts.filter(p => classifyPortKind(p.name, p.width) === 'data')
  const hasValid = validInputs.length > 0
  const maxKnown = report.entries.reduce((m, e) => Math.max(m, e.minCycles ?? 0), 0)

  // ── 时间轴：列号（`valid` 时中间插一列省略号） ───────────────────────────
  const idleBefore = VALID_IDLE_BEFORE
  // 拉高后要保持够画：至少 VALID_HIGH_AFTER_RISE 列，且要容得下最慢出口的延迟（否则出口的沿会越过省略号）
  const highAfterRise = Math.max(VALID_HIGH_AFTER_RISE, maxKnown + 1)
  const riseCol = hasValid ? idleBefore : Math.max(0, Math.floor(opts.transitionCycle ?? 1))
  const gapCol = hasValid ? riseCol + highAfterRise + 1 : null
  const highBeforeFall = VALID_HIGH_BEFORE_FALL
  const fallCol = hasValid && gapCol !== null ? gapCol + highBeforeFall + 1 : null
  const cols = hasValid && fallCol !== null
    ? fallCol + VALID_IDLE_AFTER + maxKnown + 1
    : Math.max(report.cycles, riseCol + 2)

  const colLabels: string[] = []
  for (let c = 0; c < cols; c++) {
    if (gapCol !== null && c === gapCol) { colLabels.push('……'); continue }
    if (gapCol !== null && c > gapCol && fallCol !== null) {
      // 省略号之后用"相对拉低时刻"的负计数（T-3 / T-2 / T-1 / T），这样不会假装知道省略了多少拍
      const rel = c - fallCol
      colLabels.push(rel === 0 ? 'T' : `T${rel}`)
      continue
    }
    colLabels.push(String(c))
  }
  const layout: TimingLayout = {
    cols, gapCol, colLabels, riseCol, fallCol, highAfterRise, highBeforeFall,
  }

  const W = VALID_HIGH_AFTER_RISE
  const tracks: TimingTrack[] = []
  const markers: TimingMarker[] = []

  for (const c of report.clocks) {
    tracks.push({
      name: c.name, role: 'clock', width: '', changes: [0], toggles: true, kindClass: 'clock', shape: 'clock',
      label: `${c.isPort ? '时钟入口' : '时钟（不在端口表上，来自敏感列表）'}：周期按 1 格示意，多个时钟的频率未按比例画`,
    })
  }
  for (const r of report.resets) {
    tracks.push({
      // 复位是**电平**：只有一个沿（释放），之后一直保持释放电平（不再画第二条线）
      name: r.name, role: 'reset', width: '', changes: [riseCol], kindClass: 'reset', shape: 'level',
      activeLow: r.activeLow,
      label: `${r.isPort ? '复位入口' : '复位（不在端口表上）'}：假设第 ${riseCol} 列前有效（${r.activeLow ? '低电平' : '高电平'}）、之后释放并**一直保持释放电平**`,
    })
  }
  for (const ip of report.inputPorts) {
    const cls = classifyPortKind(ip.name, ip.width)
    if (cls === 'clock' || cls === 'reset') continue
    if (hasValid && fallCol !== null && (cls === 'valid' || cls === 'data')) {
      tracks.push({
        name: ip.name, role: 'input', width: ip.width, changes: [riseCol, fallCol], kindClass: cls,
        shape: ip.width !== '' ? 'bus' : 'pulse',
        window: [riseCol, fallCol],
        label: cls === 'valid'
          ? `valid：第 ${riseCol} 列拉高 → 数据有效；第 T 列拉低 → 数据无效（中间省略号＝一直保持，示意保持 ${highAfterRise} 列）`
          : `数据：valid 窗口内有效（第 ${riseCol} 列 … T 列），窗口外无效（x）`,
      })
    } else {
      tracks.push({
        name: ip.name, role: 'input', width: ip.width, changes: [riseCol], kindClass: cls,
        shape: ip.width !== '' ? 'bus' : 'level',
        label: `入口（假设第 ${riseCol} 列变化一次）`,
      })
    }
  }
  for (const e of report.entries) {
    const known = e.minCycles !== null && e.kind !== 'unknown' && e.kind !== 'const'
    const cls = classifyPortKind(e.port, e.width)
    const N = e.minCycles ?? 0
    const useWindow = known && hasValid && fallCol !== null && (cls === 'valid' || cls === 'data')
    tracks.push({
      name: e.port, role: 'output', width: e.width,
      changes: known ? (useWindow ? [riseCol + N, fallCol + N] : [riseCol + N]) : [],
      kindClass: cls,
      shape: useWindow ? (e.width !== '' ? 'bus' : 'pulse') : (e.width !== '' ? 'bus' : 'level'),
      window: useWindow ? [riseCol + N, fallCol + N] : undefined,
      label: known
        ? cls === 'valid' && hasValid
          ? `出口 valid：入口 valid 延后 ${N} 列（拉高→数据有效 / 拉低→数据无效）`
          : cls === 'data' && hasValid
            ? `出口数据：延后 ${N} 列，valid 窗口内有效`
            : `出口：${e.kind === 'cdc' ? '跨时钟域' : e.minCycles === 0 ? '组合' : `寄存 ${e.minCycles} 拍`}`
        : e.kind === 'const' ? '出口：常量（与入口无关）' : '出口：未知（没找到驱动，不画跳变）',
      kind: e.kind,
    })
    if (useWindow) {
      markers.push({ cycle: riseCol + N, role: 'valid-rise', side: 'output', port: e.port, label: `${e.port}：valid 拉高 → 数据有效（+${N} 列）` })
      markers.push({ cycle: fallCol + N, role: 'valid-fall', side: 'output', port: e.port, label: `${e.port}：valid 拉低 → 数据无效（+${N} 列）` })
    }
  }

  if (hasValid && fallCol !== null) {
    markers.unshift({ cycle: riseCol, role: 'valid-rise', side: 'input', label: `${validInputs[0].name}：valid 拉高 → 数据有效` })
    markers.push({ cycle: fallCol, role: 'valid-fall', side: 'input', label: `${validInputs[0].name}：valid 拉低 → 数据无效` })
  }

  const assumptions = hasValid
    ? [
      `valid 的画法（示意）：${VALID_IDLE_BEFORE} 列空闲 → 拉高 → 保持 ${highAfterRise} 列 → **「……」省略号** → 保持 ${highBeforeFall} 列 → 拉低 → ${VALID_IDLE_AFTER} 列空闲`,
      '省略号表示"valid 一直保持"：真实保持多久由协议决定，这里不假装知道具体拍数（省略号之后的列用 T-3/T-2/T-1/T 相对计数）',
      `出口的两个沿各自后移推导拍数（如 +${Math.min(maxKnown, 9)} 列）；某条出口比"拉高后保持"更慢时，前段会自动加长以容纳它`,
      '未知出口不画跳变（宁可空着，也不画一条假的）',
    ]
    : [
      `入口统一假设在第 ${riseCol} 列变化一次（只为把"隔几拍"画出来，不是真实激励）`,
      '出口的跳变时刻 = 入口跳变 + 静态推导出的最少拍数',
      '未知出口不画跳变（宁可空着，也不画一条假的）',
      '没有识别到 valid 类入口 → 不编造有效窗口，入口只按单次跳变示意',
    ]

  return {
    cycles: cols,
    layout,
    tracks,
    markers,
    stimulus: {
      validHoldCycles: W,
      validInputs: validInputs.map(v => v.name),
      dataInputs: dataInputs.map(v => v.name),
      hasValid,
    },
    assumptions,
  }
}

/**
 * 把波形轨道拆成"入口窗"与"出口窗"两组（界面上下两个窗口各画一组）。
 *
 * 为什么把拆分也放 core：这是**显示契约**（时钟/复位算入口侧、其余按 role 分），
 * 放这里就能断言"两窗并起来必须等于全部轨道"——漏一条或重一条都会被抓住。
 */
export function splitTimingTracks(wave: TimingWaveform): { inputs: TimingTrack[]; outputs: TimingTrack[] } {
  const inputs: TimingTrack[] = []
  const outputs: TimingTrack[] = []
  for (const t of wave.tracks) {
    if (t.role === 'output') outputs.push(t)
    else inputs.push(t)
  }
  return { inputs, outputs }
}

/** 标记按拍号排序（画面上的先后与报告里的列表一致，断言也稳定） */
export function sortMarkers(markers: readonly TimingMarker[]): TimingMarker[] {
  return [...markers].sort((a, b) => a.cycle - b.cycle
    || (a.role === b.role ? 0 : a.role === 'valid-rise' ? -1 : 1)
    || (a.port ?? '').localeCompare(b.port ?? ''))
}

/**
 * 标签截断（视图左侧信号名用）：按"每字符约 charW 像素"估算，超出就加省略号。
 * 放 core 是为了能断言 —— 左侧名字过长会**压到波形上**（2026-10-12 用户报的遮挡问题）。
 */
export function ellipsizeLabel(text: string, maxWidthPx: number, charW = 7): string {
  const maxChars = Math.max(3, Math.floor(maxWidthPx / charW))
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars - 1)}…`
}

/**
 * 电平轨道的**起点电平**（视图画线必须调这里，不许自己再写一份规则）。
 *
 * 复位低有效（`rst_n` / `i_rstn`）→ 起点是**低**（复位有效），释放沿之后变高并一直保持高
 * —— 用户 2026-10-12 的原话："复位信号 n 结尾的时候，都是低有效，应该是由低到高"。
 */
export function trackStartsHigh(t: Pick<TimingTrack, 'role' | 'activeLow'>): boolean {
  if (t.role !== 'reset') return false
  return t.activeLow !== true
}

/**
 * 复位轨道的**唯一性**自查：只能有一个沿（释放），且必须带极性。
 * 2026-10-12 的缺陷就是"两个沿"被双沿分支画成了两条线，这里把它变成可断言的性质。
 */
export function resetTrackOk(t: TimingTrack): boolean {
  return t.shape === 'level' && t.changes.length <= 1 && typeof t.activeLow === 'boolean'
}
