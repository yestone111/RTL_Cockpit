// Verilog / SystemVerilog 解析器（v1.5 修 12：纯 TS tokenizer，零原生依赖）
// 覆盖：module/endmodule 边界、ANSI/非 ANSI 端口声明、实例化（含 #() 参数跳过、
// 命名/位置端口连接、.* 隐式连接标记）。web-tree-sitter 可经同一 Parser 接口替换。

import type { GenerateFrame, InstanceInfo, ModuleInfo, PortConnection, PortDecl } from '../types'

const KEYWORDS = new Set([
  'module', 'endmodule', 'input', 'output', 'inout', 'wire', 'reg', 'logic',
  'always', 'always_ff', 'always_comb', 'always_latch', 'assign', 'begin', 'end',
  'if', 'else', 'case', 'casez', 'casex', 'endcase', 'for', 'while', 'repeat',
  'forever', 'generate', 'endgenerate', 'genvar', 'function', 'endfunction',
  'task', 'endtask', 'initial', 'parameter', 'localparam', 'typedef', 'enum',
  'struct', 'union', 'packed', 'signed', 'unsigned', 'integer', 'real', 'time',
  'return', 'posedge', 'negedge', 'or', 'and', 'not', 'nand', 'nor', 'xor',
  'xnor', 'buf', 'interface', 'endinterface', 'package', 'endpackage', 'import',
  'export', 'clocking', 'endclocking', 'property', 'endproperty', 'sequence',
  'endsequence', 'program', 'endprogram', 'class', 'endclass', 'new', 'this',
  'super', 'typedef', 'var', 'tri', 'supply0', 'supply1', 'wand', 'wor',
  'automatic', 'static', 'const', 'ref', 'void', 'int', 'bit', 'byte',
  'shortint', 'longint', 'shortreal', 'string', 'event', 'wait', 'fork', 'join',
  'join_any', 'join_none', 'disable', 'unique', 'unique0', 'priority',
])

/** 去除注释与字符串内容，保留行号结构 */
export function stripComments(src: string): string {
  let out = ''
  let i = 0
  const n = src.length
  let state: 'code' | 'line' | 'block' | 'str' = 'code'
  while (i < n) {
    const c = src[i]
    const c2 = i + 1 < n ? src[i + 1] : ''
    if (state === 'code') {
      if (c === '/' && c2 === '/') { state = 'line'; out += '  '; i += 2; continue }
      if (c === '/' && c2 === '*') { state = 'block'; out += '  '; i += 2; continue }
      if (c === '"') { state = 'str'; out += '"'; i++; continue }
      if (c === '`') { // 宏：吞掉整行（保留换行）
        while (i < n && src[i] !== '\n') { out += ' '; i++ }
        continue
      }
      out += c; i++; continue
    }
    if (state === 'line') {
      if (c === '\n') { state = 'code'; out += '\n' } else out += ' '
      i++; continue
    }
    if (state === 'block') {
      if (c === '*' && c2 === '/') { state = 'code'; out += '  '; i += 2; continue }
      out += c === '\n' ? '\n' : ' '; i++; continue
    }
    // str：字符串内容置空，避免其中的关键字干扰
    if (c === '\\') { out += '  '; i += 2; continue }
    if (c === '"') { state = 'code'; out += '"'; i++; continue }
    out += c === '\n' ? '\n' : ' '; i++; continue
  }
  return out
}

function lineOf(src: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset && i < src.length; i++) if (src[i] === '\n') line++
  return line
}

/** 在 text 中从 openIdx（必须是 '('）起找匹配右括号，返回右括号下标 */
function matchParen(text: string, openIdx: number): number {
  let depth = 0
  for (let i = openIdx; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')') { depth--; if (depth === 0) return i }
  }
  return -1
}

/** 括号内容按顶层逗号切分 */
function splitTopLevel(inner: string): { text: string; start: number }[] {
  const parts: { text: string; start: number }[] = []
  let depth = 0, cur = '', curStart = 0
  for (let i = 0; i <= inner.length; i++) {
    const c = inner[i]
    if (i === inner.length || (c === ',' && depth === 0)) {
      if (cur.trim() !== '' || parts.length > 0) parts.push({ text: cur, start: curStart })
      cur = ''; curStart = i + 1
      continue
    }
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    cur += c
  }
  return parts
}

/** 解析 ANSI 端口列表 */
function parseAnsiPorts(inner: string): PortDecl[] {
  const ports: PortDecl[] = []
  let lastDir: PortDecl['dir'] = 'unknown'
  let lastWidth: string | undefined
  for (const part of splitTopLevel(inner)) {
    const t = part.text.trim()
    if (!t) continue
    const m = t.match(/^(?:(input|output|inout)\b)?\s*(?:(?:wire|reg|logic|tri|var)\s+)?(\[[^\]]*\])?\s*(?:signed|unsigned)?\s*([A-Za-z_]\w*)?\s*(?:=\s*.*)?$/)
    if (!m) continue
    if (m[1]) { lastDir = m[1] as PortDecl['dir']; lastWidth = undefined }
    if (m[2]) lastWidth = m[2]
    if (m[3]) ports.push({ name: m[3], dir: lastDir, width: lastWidth })
  }
  return ports
}

/** 非 ANSI：模块体内的端口声明补充方向/位宽 */
function applyBodyPortDecls(body: string, ports: PortDecl[]): void {
  const re = /\b(input|output|inout)\b\s*(?:(?:wire|reg|logic)\s+)?(\[[^\]]*\])?\s*([^;]+);/g
  let m: RegExpExecArray | null
  while ((m = re.exec(body))) {
    const dir = m[1] as PortDecl['dir']
    const width = m[2]
    for (const raw of m[3].split(',')) {
      const name = raw.trim().match(/([A-Za-z_]\w*)/)?.[1]
      if (!name) continue
      const p = ports.find(p => p.name === name)
      if (p) { p.dir = dir; if (width) p.width = width }
    }
  }
}

/** 解析端口连接表 */
export function parsePortConnections(inner: string): PortConnection[] {
  const conns: PortConnection[] = []
  const parts = splitTopLevel(inner)
  let posIdx = 0
  for (const part of parts) {
    const t = part.text.trim()
    if (!t) { posIdx++; continue }
    if (t === '.*') {
      conns.push({ portName: '*', expr: '.*', index: posIdx })
      posIdx++; continue
    }
    const named = t.match(/^\.([A-Za-z_]\w*)\s*\((.*)\)$/s)
    if (named) {
      conns.push({ portName: named[1], expr: named[2].trim(), index: posIdx })
    } else {
      conns.push({ portName: null, expr: t, index: posIdx })
    }
    posIdx++
  }
  return conns
}

/** 语句起始前允许出现的结构关键字（实例化可紧跟其后） */
const STRUCTURAL_KEYWORDS = new Set([
  'begin', 'end', 'endgenerate', 'generate', 'else', 'endcase', 'join',
  'join_any', 'join_none', 'fork', 'endfunction', 'endtask',
  'initial', 'always', 'always_ff', 'always_comb', 'always_latch',
])

/**
 * 判断某个标识符是否处于“语句起始”位置。
 *
 * 用于排除表达式中间的标识符被误判成实例。此前只允许前一个非空白字符是
 * `; : }`，导致 **generate 块（`begin : label` 之后）里的实例全部漏判**：
 *   generate
 *     for (i=0;i<N;i=i+1) begin : gen_x
 *       my_mod u_x ( ... );     ← 之前的字符是标签名，于是被跳过
 *     end
 * 现在额外允许：结构关键字（begin/end/else/…）、generate 块标签（`begin : 标签`）、
 * `)`（`if (cond) u_mod inst(...)` 这种不带 begin 的生成块）。
 */
function atStatementStart(body: string, index: number): boolean {
  let p = index - 1
  while (p >= 0 && /\s/.test(body[p])) p--
  if (p < 0) return true                                   // 模块体起点
  const ch = body[p]
  if (ch === ';' || ch === ':' || ch === '}' || ch === ')') return true

  // 回退一个标识符：可能是结构关键字，也可能是 generate 块标签
  let q = p
  while (q >= 0 && /[A-Za-z0-9_$]/.test(body[q])) q--
  const word = body.slice(q + 1, p + 1)
  if (STRUCTURAL_KEYWORDS.has(word)) return true

  // `begin : <label>` 形式：标签之前应当是冒号
  let r = q
  while (r >= 0 && /\s/.test(body[r])) r--
  if (r >= 0 && body[r] === ':') return true
  return false
}

// ------------------------------------------------------------------
// generate 结构：把实例所处的 generate 上下文解析出来
// ------------------------------------------------------------------

interface GenBlock {
  label: string
  kind: 'for' | 'if' | 'case' | 'block' | 'generate'
  bound?: string
  start: number
  end: number
  line: number
}

/** 从 for 头文本里取循环边界（如 "i=0;i<NUM_TC_QUAD;i=i+1" → "NUM_TC_QUAD"） */
function loopBoundOf(header: string): string | undefined {
  const parts = header.split(';')
  const cond = parts[1] ?? ''
  const m = /[<>]=?\s*([A-Za-z_]\w*|\d+)/.exec(cond)
  return m ? m[1] : undefined
}

/**
 * 扫描模块体内的 generate 区块（`generate`/`endgenerate` 与 `begin`/`end` 配对），
 * 记录每个块的标签、生成方式（for/if/case）、循环边界与字符区间。
 */
function scanGenerateBlocks(body: string, src: string, bodyOffset: number): GenBlock[] {
  const blocks: GenBlock[] = []
  const stack: { idx: number; isGenerate: boolean }[] = []
  const re = /\b(generate|endgenerate|begin|end|for|if|case|else)\b/g
  let lastHeader: { kind: 'for' | 'if' | 'case'; text: string } | null = null
  let m: RegExpExecArray | null

  while ((m = re.exec(body))) {
    const kw = m[1]
    if (kw === 'for' || kw === 'if' || kw === 'case') {
      const p = body.indexOf('(', m.index)
      if (p >= 0 && p - m.index < 40) {
        const close = matchParen(body, p)
        if (close > 0) {
          lastHeader = { kind: kw, text: body.slice(p + 1, close) }
          re.lastIndex = close + 1
          continue
        }
      }
      lastHeader = null
      continue
    }
    if (kw === 'generate') {
      const idx = blocks.length
      blocks.push({ label: '', kind: 'generate', start: m.index, end: -1, line: lineOf(src, bodyOffset + m.index) })
      stack.push({ idx, isGenerate: true })
      lastHeader = null
      continue
    }
    if (kw === 'endgenerate') {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].isGenerate) {
          blocks[stack[i].idx].end = m.index + m[0].length
          stack.splice(i, 1)
          break
        }
      }
      lastHeader = null
      continue
    }
    if (kw === 'begin') {
      // 可选标签 `begin : name`
      let label = ''
      let p = m.index + m[0].length
      while (p < body.length && /\s/.test(body[p])) p++
      if (body[p] === ':') {
        p++
        while (p < body.length && /\s/.test(body[p])) p++
        const lm = /^([A-Za-z_]\w*)/.exec(body.slice(p))
        if (lm) label = lm[1]
      }
      const kind = lastHeader?.kind ?? 'block'
      const bound = lastHeader?.kind === 'for' ? loopBoundOf(lastHeader.text) : undefined
      const idx = blocks.length
      blocks.push({
        label, kind, bound, start: m.index, end: -1,
        line: lineOf(src, bodyOffset + m.index),
      })
      stack.push({ idx, isGenerate: false })
      lastHeader = null
      continue
    }
    if (kw === 'end') {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (!stack[i].isGenerate) {
          blocks[stack[i].idx].end = m.index + m[0].length
          stack.splice(i, 1)
          break
        }
      }
      lastHeader = null
      continue
    }
    // else
    lastHeader = null
  }
  // 未闭合的块延伸到末尾
  for (const b of blocks) if (b.end < 0) b.end = body.length
  return blocks
}

/** 取某偏移处由外到内的 generate 上下文 */
function generatePathAt(blocks: GenBlock[], offset: number, params: Map<string, number>): GenerateFrame[] {
  const hit = blocks
    .filter(b => b.start <= offset && offset < b.end)
    .sort((a, b) => a.start - b.start)
  const out: GenerateFrame[] = []
  for (const b of hit) {
    const count = b.bound !== undefined
      ? (/^\d+$/.test(b.bound) ? Number(b.bound) : params.get(b.bound))
      : undefined
    out.push({ label: b.label, kind: b.kind, bound: b.bound, count, line: b.line })
  }
  return out
}

/** 从模块文本里收集 parameter/localparam 的数值（用于把循环边界换算成组数） */
function resolveParams(moduleText: string): Map<string, number> {
  const map = new Map<string, number>()
  const re = /\b(?:parameter|localparam)\b([^;=]*?)([A-Za-z_]\w*)\s*=\s*(\d+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(moduleText))) map.set(m[2], Number(m[3]))
  return map
}

/** 实例化候选扫描：modname [#(...)] instname ( conns ); */
function scanInstances(
  body: string, bodyOffset: number, src: string, file: string,
  params: Map<string, number>,
): InstanceInfo[] {
  const genBlocks = scanGenerateBlocks(body, src, bodyOffset)
  const out: InstanceInfo[] = []
  // 手动扫描：找标识符起头的语句
  const re = /([A-Za-z_]\w*)\s*(#\s*\()?/g
  let m: RegExpExecArray | null
  while ((m = re.exec(body))) {
    const modName = m[1]
    if (KEYWORDS.has(modName)) continue
    // 边界检查：必须处于语句起始位置（见 atStatementStart）
    if (!atStatementStart(body, m.index)) continue

    let cursor = m.index + modName.length
    // 跳过空白
    const skipWs = () => { while (cursor < body.length && /\s/.test(body[cursor])) cursor++ }
    skipWs()
    // 可选参数覆盖 #(...)
    if (body[cursor] === '#') {
      cursor++
      skipWs()
      if (body[cursor] !== '(') continue
      const close = matchParen(body, cursor)
      if (close < 0) continue
      cursor = close + 1
      skipWs()
    }
    // 实例名
    const instMatch = /^([A-Za-z_]\w*)/.exec(body.slice(cursor))
    if (!instMatch) continue
    const instName = instMatch[1]
    if (KEYWORDS.has(instName)) continue
    cursor += instName.length
    skipWs()
    if (body[cursor] !== '(') continue
    const close = matchParen(body, cursor)
    if (close < 0) continue
    const connsInner = body.slice(cursor + 1, close)
    // 支持一条语句多实例：modname u1(...), u2(...);  仅取第一个（v1 快照行为）
    let after = close + 1
    while (after < body.length && /\s/.test(body[after])) after++
    if (body[after] !== ';' && body[after] !== ',') continue

    const absStart = bodyOffset + m.index
    out.push({
      instanceName: instName,
      moduleName: modName,
      file,
      lineRange: [lineOf(src, absStart), lineOf(src, bodyOffset + after)],
      portConnections: parsePortConnections(connsInner),
      generatePath: generatePathAt(genBlocks, m.index, params),
    })
    re.lastIndex = after + 1
  }
  return out
}

export function parseVerilog(src: string, file: string, language: 'verilog' | 'systemverilog'): ModuleInfo[] {
  const clean = stripComments(src)
  const modules: ModuleInfo[] = []
  const modRe = /\bmodule\s+([A-Za-z_]\w*)\s*(#\s*)?/g
  let m: RegExpExecArray | null
  while ((m = modRe.exec(clean))) {
    const name = m[1]
    const startIdx = m.index
    let cursor = m.index + m[0].length
    // 可选参数表 #(...)
    if (m[2]) {
      while (cursor < clean.length && /\s/.test(clean[cursor])) cursor++
      if (clean[cursor] === '(') {
        const close = matchParen(clean, cursor)
        if (close < 0) continue
        cursor = close + 1
      }
    }
    // 端口表 (...)
    while (cursor < clean.length && /\s/.test(clean[cursor])) cursor++
    let ports: PortDecl[] = []
    let headerIsAnsi = false
    if (clean[cursor] === '(') {
      const close = matchParen(clean, cursor)
      if (close >= 0) {
        const inner = clean.slice(cursor + 1, close)
        if (/\b(input|output|inout)\b/.test(inner)) {
          ports = parseAnsiPorts(inner)
          headerIsAnsi = true
        } else {
          ports = splitTopLevel(inner)
            .map(p => p.text.trim())
            .filter(Boolean)
            .map(n => ({ name: n, dir: 'unknown' as const }))
        }
        cursor = close + 1
      }
    }
    // 头部结束 ';'
    while (cursor < clean.length && /\s/.test(clean[cursor])) cursor++
    if (clean[cursor] !== ';') continue
    const bodyStart = cursor + 1
    // 找 endmodule
    const endRe = /\bendmodule\b/g
    endRe.lastIndex = bodyStart
    const endM = endRe.exec(clean)
    if (!endM) continue
    const body = clean.slice(bodyStart, endM.index)
    if (!headerIsAnsi) applyBodyPortDecls(body, ports)

    const instances = scanInstances(
      body, bodyStart, clean, file,
      resolveParams(clean.slice(startIdx, endM.index)),
    )
    modules.push({
      moduleName: name,
      file,
      lineRange: [lineOf(clean, startIdx), lineOf(clean, endM.index + 'endmodule'.length)],
      ports,
      instances,
      language,
    })
    modRe.lastIndex = endM.index + 'endmodule'.length
  }
  return modules
}
