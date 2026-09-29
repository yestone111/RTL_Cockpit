// 模块内部逻辑分析（纯 TS，无 UI / 无宿主依赖）
//
// 目标（2026-09-26 需求）：“当前模块”视图不仅显示子 module，
// 还提取模块内部的纯逻辑（assign / always / process / 并发赋值），
// 并按功能归纳为若干逻辑组节点。
//
// 分类为确定性启发式（信号名 + 语句特征），UI 上诚实标注“粗略”；
// 后续可由 DSH 当前模型替换/增强分类（RTLCockpit 不另配模型）。

import type { ModuleInfo } from './types'

export type LogicCategory = 'clocking' | 'register' | 'control' | 'datapath' | 'glue'

export interface LogicItem {
  id: string
  kind: 'assign' | 'always' | 'always_ff' | 'always_comb' | 'process' | 'concurrent'
  /** 单行摘要（已压缩空白、截断） */
  summary: string
  lineRange: [number, number]
  /** 语句涉及的信号名（启发式提取，去重，限量） */
  signals: string[]
  /** 敏感表原文（如 posedge clk or negedge rst_n） */
  sensitivity?: string
  /** 完整原文（详情面板查看；较长） */
  text: string
  category: LogicCategory
}

export interface LogicGroup {
  category: LogicCategory
  label: string
  icon: string
  items: LogicItem[]
}

export interface ModuleLogicAnalysis {
  items: LogicItem[]
  groups: LogicGroup[]
}

export const CATEGORY_META: Record<LogicCategory, { label: string; icon: string }> = {
  clocking: { label: '时钟/复位逻辑', icon: '⏱' },
  register: { label: '寄存器组', icon: '▤' },
  control: { label: '控制逻辑', icon: '⚙' },
  datapath: { label: '数据通路', icon: '⊕' },
  glue: { label: '组合连线', icon: '⇄' },
}

// ------------------------------------------------------------------
// 通用文本工具
// ------------------------------------------------------------------

const VERILOG_KEYWORDS = new Set([
  'module', 'endmodule', 'input', 'output', 'inout', 'wire', 'reg', 'logic',
  'assign', 'always', 'begin', 'end', 'if', 'else', 'case', 'endcase', 'posedge',
  'negedge', 'or', 'and', 'not', 'parameter', 'localparam', 'default', 'for',
  'generate', 'endgenerate', 'integer', 'assign', 'initial', 'function', 'endfunction',
])

function oneLine(s: string, max = 72): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, max - 1) + '…' : t
}

function extractSignals(text: string, keywords: Set<string>, limit = 8): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  for (const m of text.matchAll(/[A-Za-z_]\w*/g)) {
    const w = m[0]
    if (keywords.has(w.toLowerCase()) || seen.has(w)) continue
    seen.add(w)
    out.push(w)
    if (out.length >= limit) break
  }
  return out
}

/** 在跳过注释/字符串的同时，找与起始括号匹配的位置 */
function matchBlock(text: string, start: string, end: string): number {
  let depth = 0
  let i = 0
  while (i < text.length) {
    // 注释 / 字符串 / SV 属性整体跳过（属性里也可能出现 end 之类字样）
    const skipped = skipNonCode(text, i)
    if (skipped !== i) { i = skipped; continue }
    const rest = text.slice(i)
    if (new RegExp(`^${start}\\b`).test(rest)) depth++
    if (new RegExp(`^${end}\\b`).test(rest)) {
      depth--
      if (depth === 0) return i
    }
    i++
  }
  return -1
}

/**
 * 跳过“不是代码”的片段：注释、字符串、SystemVerilog 属性 `(* ... *)`。
 * 属性必须整体跳过——它的 `(*` / `*)` 会被误当成括号配对：
 * 实测 `(* must_keep = 1 *) t_ACX_USER_REG x[...] /* synthesis *\/;` 会让
 * 深度变成 -1，之后所有 `;` 都匹配不上，整个模块的逻辑提取直接失效。
 * @returns 跳过后的新下标；未命中任何片段时返回原下标
 */
function skipNonCode(text: string, i: number): number {
  const ch = text[i]
  if (ch === '/' && text[i + 1] === '/') {
    const nl = text.indexOf('\n', i)
    return nl < 0 ? text.length : nl
  }
  if (ch === '/' && text[i + 1] === '*') {
    const close = text.indexOf('*/', i + 2)
    return close < 0 ? text.length : close + 2
  }
  if (ch === '"') {
    let j = i + 1
    while (j < text.length) {
      if (text[j] === '\\') { j += 2; continue }
      if (text[j] === '"') return j + 1
      j++
    }
    return text.length
  }
  if (ch === '(' && text[i + 1] === '*') {
    const close = text.indexOf('*)', i + 2)
    return close < 0 ? text.length : close + 2
  }
  return i
}

function findSemicolon(text: string): number {
  let depth = 0
  let i = 0
  while (i < text.length) {
    const skipped = skipNonCode(text, i)
    if (skipped !== i) { i = skipped; continue }
    const ch = text[i]
    if (ch === '(' || ch === '[' || ch === '{') depth++
    if (ch === ')' || ch === ']' || ch === '}') depth--
    if (ch === ';' && depth === 0) return i
    i++
  }
  return -1
}

function lineOf(offset: number, text: string): number {
  let line = 1
  for (let i = 0; i < offset && i < text.length; i++) if (text[i] === '\n') line++
  return line
}

// ------------------------------------------------------------------
// Verilog / SystemVerilog 提取
// ------------------------------------------------------------------

function scanVerilog(body: string, lineOffset: number): Omit<LogicItem, 'category'>[] {
  const items: Omit<LogicItem, 'category'>[] = []
  let i = 0
  let seq = 0

  const skipBlanks = () => {
    while (i < body.length) {
      // 空白 / 注释 / SV 属性 `(* ... *)` 都跳过，否则属性名会被当成语句起始关键字
      const m = /^\s+|^\/\/[^\n]*|^\/\*[\s\S]*?\*\/|^\(\*[\s\S]*?\*\)/.exec(body.slice(i))
      if (!m) break
      i += m[0].length
    }
  }

  /** 声明关键字：声明内初始化（wire x = expr;）等同连续赋值；
   *  parameter/localparam 是常量，故意不包含 */
  const DECL_WITH_INIT = new Set(['wire', 'logic', 'reg', 'integer', 'bit', 'byte'])

  while (i < body.length) {
    skipBlanks()
    const wordM = /^[A-Za-z_]\w*/.exec(body.slice(i))
    if (!wordM) { i++; continue }
    const word = wordM[0]
    const start = i
    i += word.length

    if (word === 'assign') {
      const semi = findSemicolon(body.slice(i))
      const end = semi >= 0 ? i + semi : body.length
      const text = body.slice(start, end + 1)
      items.push({
        id: `logic-${seq++}`, kind: 'assign', summary: oneLine(text),
        lineRange: [lineOffset + lineOf(start, body), lineOffset + lineOf(end, body)],
        signals: extractSignals(text, VERILOG_KEYWORDS), text,
      })
      i = end + 1
      continue
    }

    if (word === 'always') {
      // 变体：always / always_comb / always_ff / always_latch（下一 token 可能直接是 @）
      let rest = body.slice(i)
      let variant: LogicItem['kind'] = 'always'
      const suffix = /^_(comb|ff|latch)\b/.exec(rest)
      if (suffix) {
        if (suffix[1] === 'comb') variant = 'always_comb'
        if (suffix[1] === 'ff') variant = 'always_ff'
        i += suffix[0].length
        rest = body.slice(i)
      }

      let sensitivity: string | undefined
      const atM = /^\s*@/.exec(rest)
      if (atM) {
        const paren = rest.indexOf('(')
        if (paren >= 0) {
          let depth = 0
          let j = paren
          for (; j < rest.length; j++) {
            if (rest[j] === '(') depth++
            if (rest[j] === ')') { depth--; if (depth === 0) break }
          }
          sensitivity = rest.slice(paren + 1, j).replace(/\s+/g, ' ').trim()
          i += j + 1
        }
      }

      // 语句体：begin...end 或到第一个分号
      let bodyEnd: number
      const tail = body.slice(i)
      if (/^\s*begin\b/.test(tail)) {
        const rel = matchBlock(tail, 'begin', 'end')
        bodyEnd = rel >= 0 ? i + rel + 3 : body.length
      } else {
        const semi = findSemicolon(tail)
        bodyEnd = semi >= 0 ? i + semi : body.length
      }
      const text = body.slice(start, Math.min(bodyEnd + 1, body.length))
      items.push({
        id: `logic-${seq++}`, kind: variant, summary: oneLine(text),
        lineRange: [lineOffset + lineOf(start, body), lineOffset + lineOf(bodyEnd, body)],
        signals: extractSignals(text, VERILOG_KEYWORDS), sensitivity, text,
      })
      i = bodyEnd + 1
      continue
    }

    // 其它语句（声明 / 实例化 / module 头 / input/output 等）：跳到分号；
    // 若为带初始化的信号声明，则作为连续赋值记录。
    const semi = findSemicolon(body.slice(i))
    const end = semi >= 0 ? i + semi : body.length
    const declText = body.slice(start, end + 1)
    // 匹配初始化 =，排除 <=、==、>=、!=、+= 等
    if (DECL_WITH_INIT.has(word) && /(?<![<>=!+\-])=(?!=)/.test(declText)) {
      items.push({
        id: `logic-${seq++}`, kind: 'assign', summary: oneLine(declText),
        lineRange: [lineOffset + lineOf(start, body), lineOffset + lineOf(end, body)],
        signals: extractSignals(declText, VERILOG_KEYWORDS), text: declText,
      })
    }
    i = end + 1
  }

  return items
}

// ------------------------------------------------------------------
// VHDL 提取（遵循 VHDL 简化原则：进程 + 并发赋值）
// ------------------------------------------------------------------

const VHDL_KEYWORDS = new Set([
  'entity', 'architecture', 'begin', 'end', 'process', 'port', 'signal',
  'component', 'is', 'of', 'if', 'then', 'else', 'elsif', 'case', 'when',
  'rising_edge', 'falling_edge', 'library', 'use', 'all', 'in', 'out',
])

function scanVhdl(body: string, lineOffset: number): Omit<LogicItem, 'category'>[] {
  const items: Omit<LogicItem, 'category'>[] = []
  let seq = 0

  // process(...) begin ... end process [label];
  const procRe = /([A-Za-z_]\w*\s*:\s*)?process\b([\s\S]*?)\bbegin\b([\s\S]*?)\bend\s+process\b[^;]*;/gi
  let pm: RegExpExecArray | null
  while ((pm = procRe.exec(body))) {
    const sensitivity = (pm[2] ?? '').replace(/\s+/g, ' ').trim()
    const text = pm[0]
    items.push({
      id: `logic-${seq++}`, kind: 'process', summary: oneLine(text),
      lineRange: [
        lineOffset + lineOf(pm.index, body),
        lineOffset + lineOf(pm.index + pm[0].length, body),
      ],
      signals: extractSignals(text, VHDL_KEYWORDS),
      sensitivity: sensitivity || undefined,
      text,
    })
  }

  // 移除 process 块后，剩余的 `<=` / `when ... else` 并发语句
  const stripped = body.replace(procRe, ' ')
  for (const part of stripped.split(';')) {
    if (!/<=|\bwhen\b[^;]*\belse\b/.test(part)) continue
    if (/^\s*$/.test(part)) continue
    const base = part + ';'
    items.push({
      id: `logic-${seq++}`, kind: 'concurrent', summary: oneLine(base),
      lineRange: [lineOffset, lineOffset + base.split('\n').length],
      signals: extractSignals(base, VHDL_KEYWORDS), text: base,
    })
  }

  return items
}

// ------------------------------------------------------------------
// 功能分类
// ------------------------------------------------------------------

function hasArithmetic(text: string): boolean {
  // 排除 <= / >= / == / != 等比较与赋值
  return /(?<![<>=!])\s*[*%/]\s*|(?<![<>=!+\-])[+\-](?![=+\-])/.test(text)
}

const CONTROL_HINTS = /\bcase\b|state|next_state|\bfsm\b|enable|\bstart\b|ready|valid|stall|\breq\b|\back\b|busy|done\b/i
const CLOCK_HINTS = /^(clk|clock|rst|reset|rst_n|arst|srst|cnt|count|div|tick|toggle|clk_slow|clk_fast)$/i

function classifyItem(item: Omit<LogicItem, 'category'>, mod: ModuleInfo): LogicCategory {
  const text = item.text
  const isClocked = item.kind === 'always_ff'
    || (item.kind === 'always' && /posedge|negedge/.test(item.sensitivity ?? ''))
    || (item.kind === 'process' && /rising_edge|falling_edge/.test(item.sensitivity ?? ''))

  if (isClocked) {
    // 分频/计数/复位：输出信号名全部为时钟类线索
    const dataPortNames = mod.ports.filter(p => p.dir !== 'output' && !CLOCK_HINTS.test(p.name)).map(p => p.name)
    const touchesData = item.signals.some(s => dataPortNames.includes(s))
    const clockLike = item.signals.length > 0 && item.signals.every(s => CLOCK_HINTS.test(s))
    if (!touchesData && (clockLike || /\brst\b|reset/i.test(item.sensitivity ?? text))) return 'clocking'
    return 'register'
  }

  if (CONTROL_HINTS.test(text)) return 'control'
  if (hasArithmetic(text)) return 'datapath'
  if (item.kind === 'assign' || item.kind === 'always_comb' || item.kind === 'concurrent') return 'glue'
  return 'control'
}

// ------------------------------------------------------------------
// 对外入口
// ------------------------------------------------------------------

export function analyzeModuleLogic(mod: ModuleInfo, source: string): ModuleLogicAnalysis {
  const lines = source.split('\n')
  const [l0, l1] = mod.lineRange
  const body = lines.slice(l0 - 1, l1).join('\n')
  const lineOffset = l0 - 1

  const raw = mod.language === 'vhdl' ? scanVhdl(body, lineOffset) : scanVerilog(body, lineOffset)
  const items: LogicItem[] = raw.map(r => ({ ...r, category: classifyItem(r, mod) }))

  const groups: LogicGroup[] = (Object.keys(CATEGORY_META) as LogicCategory[])
    .map(cat => ({
      category: cat,
      label: CATEGORY_META[cat].label,
      icon: CATEGORY_META[cat].icon,
      items: items.filter(it => it.category === cat),
    }))
    .filter(g => g.items.length > 0)

  return { items, groups }
}
