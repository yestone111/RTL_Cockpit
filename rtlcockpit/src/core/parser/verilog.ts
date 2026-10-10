// Verilog / SystemVerilog 解析器（v1.5 修 12：纯 TS tokenizer，零原生依赖）
// 覆盖：module/endmodule 边界、ANSI/非 ANSI 端口声明、实例化（含 #() 参数跳过、
// 命名/位置端口连接、.* 隐式连接标记）。web-tree-sitter 可经同一 Parser 接口替换。

import type {
  GenerateFrame, InstanceInfo, ModuleInfo, ParamDecl,
  PortConnection, PortDecl,
} from '../types'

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
/**
 * 编译器指令关键字（IEEE 1800 §22）。
 * 只有这些词跟在反引号后才是"整行指令"，可以整行吞掉；其余一律按**宏使用**处理（R18）。
 */
const DIRECTIVES = new Set([
  'include', 'define', 'undef', 'undefineall', 'ifdef', 'ifndef', 'elsif', 'else', 'endif',
  'timescale', 'default_nettype', 'resetall', 'celldefine', 'endcelldefine',
  'unconnected_drive', 'nounconnected_drive', 'line', 'begin_keywords', 'end_keywords',
  'pragma', '__FILE__', '__LINE__',
  'delay_mode_path', 'delay_mode_unit', 'delay_mode_zero', 'protect', 'endprotect',
])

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
      if (c === '`') {
        // 反引号有两种完全不同的含义，**必须分开处理**（2026-10-01 修 R18）：
        //   ① 行首的编译器**指令**（`include/`define/`ifdef/`timescale…）→ 整行吞掉（保留换行）；
        //   ② 表达式里的**宏使用**（如 `.TX_RX_MODE (`ACX_ETH_MODE_100G),`）→ **只**把反引号去掉、
        //      保留宏名与整行其余内容。绝不能吞整行：那会连带吃掉同一行后面的 `),`，
        //      在 `#(...)` 里留下**永不闭合的括号**，使 matchParen 一路匹配到文件尾返回 -1
        //      → **整个实例被静默丢弃**（真实工程 `ebl_ep_link.sv` 例化 `eth_board_link_channel` 就是这样丢的）。
        //      同理，`logic [`W-1:0] x;` 这类声明以前整行被吞 → 信号直接消失。
        let k = i + 1
        while (k < n && /[A-Za-z0-9_$]/.test(src[k])) k++
        const word = src.slice(i + 1, k)
        if (DIRECTIVES.has(word)) {
          while (i < n && src[i] !== '\n') { out += ' '; i++ }
          continue
        }
        i++            // 宏使用：去掉反引号，宏名原样写出
        out += ' '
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

/**
 * ANSI 端口列表。
 *
 * 2026-10-01 修：位宽原先写成 `(\[[^\]]*\])?`——**只认一个方括号组**，
 * 遇到二维端口（`output wire [NUM_TC_QUAD-1:0][6:0] o_tc_ffn_layer`）整个正则匹配失败，
 * 代码走到 `continue` **静默丢掉该端口**：端口表、模块详情信号清单、时钟域/复杂度全都看不到它。
 * 实测 `top_ctrl` 53 个端口只解析出 41 个，丢的 10 个**全是二维端口**。
 * 现在按 IEEE 1800 的次序匹配：`dir? net_type? signed? packed_dims* name unpacked_dims*`，
 * 并允许「先 signed 后位宽」的常见写法（`input signed [7:0] a`，旧正则同样会丢）。
 */
function parseAnsiPorts(inner: string): PortDecl[] {
  const ports: PortDecl[] = []
  let lastDir: PortDecl['dir'] = 'unknown'
  let lastWidth: string | undefined
  // 维度文本：连续的方括号组（可 0 个，可以是 [A][B]）
  const DIMS = '((?:\\[[^\\]]*\\]\\s*)*)'
  /**
   * 2026-10-01 修（R42）：端口可以声明成**用户自定义类型**（typedef / 结构体 / 包限定名），
   * 例如 `input t_ffn_pl_route i_rt_pl`。旧正则没有"类型"这一档 → **整条匹配失败被静默丢掉**
   * （和上面二维端口那次是同一处 `continue`）→ `i_rt_pl` 在端口表、信号清单、信号流向里都不存在。
   * 现在按 IEEE 1800 的次序补一档：`dir? net_type? signed? user_type? packed* name unpacked*`，
   * 并把类型名单独记下来（`PortDecl.type`），供"捆信号"分组用。
   */
  const re = new RegExp(
    `^(?:(?<dir>input|output|inout)\\b)?\\s*(?:(?:wire|reg|logic|tri|var)\\s+)?`
    + `(?:(?:signed|unsigned)\\s+)?`
    + `(?:(?<utype>[A-Za-z_]\\w*(?:\\s*::\\s*[A-Za-z_]\\w*)?)\\s+)?`
    + `(?<pdims>(?:\\[[^\\]]*\\]\\s*)*)\\s*(?<name>[A-Za-z_]\\w*)?`
    + `\\s*(?<udims>(?:\\[[^\\]]*\\]\\s*)*)\\s*(?:=\\s*.*)?$`,
  )
  for (const part of splitTopLevel(inner)) {
    const t = part.text.trim()
    if (!t) continue
    const m = t.match(re)
    if (!m || !m.groups) continue
    const g = m.groups
    if (g.dir) { lastDir = g.dir as PortDecl['dir']; lastWidth = undefined }
    // ⚠ 一律用**命名组**取字段：加了命名组之后位置索引会整体后移，
    //    继续用 m[2]/m[4] 会把"类型/名字"当成位宽（R42 实测踩到）
    const packed = g.pdims?.trim()
    const unpacked = g.udims?.trim()
    if (packed) lastWidth = packed
    if (!g.name) continue
    // packed（类型自带的维度）+ unpacked（名字后面的维度）都记下来，二维才显示得全
    const width = [lastWidth, unpacked].filter(Boolean).join('')
    // ⚠ 类型档会把 `wire`/`logic` 这类 net 关键字当成"类型"吗？先看它是否已被前一档吃掉：
    //    正则里 net_type 档在前，故 `wire [7:0] a` 走 net_type；只有真·自定义类型才会落到这里。
    const utype = g.utype?.trim()
    const isNetWord = !!utype && /^(wire|reg|logic|tri|var|signed|unsigned)$/.test(utype)
    ports.push({
      name: g.name, dir: lastDir, width: width || undefined,
      type: utype && !isNetWord ? utype : undefined,
    })
  }
  return ports
}

/** 去掉表达式/声明开头的平衡方括号（位宽 [31:0] / 数组） */
function stripLeadingBrackets(text: string): string {
  let t = text
  while (/^\s*\[/.test(t)) {
    const at = t.indexOf('[')
    let depth = 0, end = -1
    for (let i = at; i < t.length; i++) {
      if (t[i] === '[') depth++
      else if (t[i] === ']') { depth--; if (depth === 0) { end = i; break } }
    }
    if (end < 0) break
    t = t.slice(end + 1).trim()
  }
  return t
}

/** 从一条参数声明里取 名字=表达式（支持 signed / 位宽前缀） */
function singleParamDecl(raw: string): ParamDecl | null {
  let t = raw.trim()
  t = t.replace(/^(parameter|localparam)\b/, '').trim()
  t = t.replace(/^signed\b/, '').trim()
  t = stripLeadingBrackets(t)
  const m = /^([A-Za-z_]\w*)\s*=\s*([\s\S]+)$/.exec(t)
  if (!m) return null
  return { name: m[1], expr: m[2].trim() }
}

/** 解析模块头参数表 #(parameter NAME = EXPR, ...) */
function parseModuleParams(inner: string): ParamDecl[] {
  const out: ParamDecl[] = []
  for (const part of splitTopLevel(inner)) {
    const d = singleParamDecl(part.text)
    if (d) out.push(d)
  }
  return out
}

/** 非 ANSI：模块体内 parameter/localparam 声明（`parameter NAME = expr;`） */
function scanBodyParams(body: string): ParamDecl[] {
  const out: ParamDecl[] = []
  const re = /\b(?:parameter|localparam)\b[^;]*?([A-Za-z_]\w*)\s*=\s*([^;]+);/g
  let m: RegExpExecArray | null
  while ((m = re.exec(body))) {
    // 跳过头部 ANSI 表里也会出现的情况（body 不含头部，安全）
    out.push({ name: m[1], expr: m[2].trim() })
  }
  return out
}

/**
 * 解析实例 `#(...)` 参数覆盖：
 *   .NAME(expr) 命名；.NAME 简写（=自身）；纯 expr 位置参数
 */
function parseParamOverrides(inner: string): {
  named?: Record<string, string>; positional?: string[]
} {
  const named: Record<string, string> = {}
  const positional: string[] = []
  for (const part of splitTopLevel(inner)) {
    const t = part.text.trim()
    if (!t) continue
    const nm = /^\.\s*([A-Za-z_]\w*)\s*(?:\(([\s\S]*)\))?$/.exec(t)
    if (nm) named[nm[1]] = nm[2] !== undefined ? nm[2].trim() : nm[1]
    else positional.push(t)
  }
  return {
    named: Object.keys(named).length > 0 ? named : undefined,
    positional: positional.length > 0 ? positional : undefined,
  }
}

/** 非 ANSI：模块体内的端口声明补充方向/位宽（同样要认多个方括号组，见 parseAnsiPorts 的说明） */
function applyBodyPortDecls(body: string, ports: PortDecl[]): void {
  const re = /\b(input|output|inout)\b\s*(?:(?:wire|reg|logic|var)\s+)?(?:(?:signed|unsigned)\s+)?((?:\[[^\]]*\]\s*)*)\s*([^;]+);/g
  let m: RegExpExecArray | null
  while ((m = re.exec(body))) {
    const dir = m[1] as PortDecl['dir']
    const width = m[2]?.trim()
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

/**
 * 取某偏移处由外到内的 generate 上下文。
 * 注意：此处**不**解析循环组数——参数默认值不等于实际值，实例 #() 会覆盖，
 * 组数由 project 建树（elaboration）按每个实例的参数作用域分别计算，
 * 否则同一模块被不同参数例化时会串值（红线 1 同类问题）。
 */
function generatePathAt(blocks: GenBlock[], offset: number): GenerateFrame[] {
  return blocks
    .filter(b => b.start <= offset && offset < b.end)
    .sort((a, b) => a.start - b.start)
    .map(b => ({ label: b.label, kind: b.kind, bound: b.bound, line: b.line }))
}

/** 实例化候选扫描：modname [#(...)] instname ( conns ); */
function scanInstances(
  body: string, bodyOffset: number, src: string, file: string,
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
    let overrides: InstanceInfo['paramOverrides']
    let positionalOverrides: InstanceInfo['paramPositional']
    if (body[cursor] === '#') {
      cursor++
      skipWs()
      if (body[cursor] !== '(') continue
      const openParen = cursor
      const close = matchParen(body, cursor)
      if (close < 0) continue
      const parsed = parseParamOverrides(body.slice(openParen + 1, close))
      overrides = parsed.named
      positionalOverrides = parsed.positional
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
      generatePath: generatePathAt(genBlocks, m.index),
      paramOverrides: overrides,
      paramPositional: positionalOverrides,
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
    // 可选参数表 #(...)：解析参数声明
    let headerParams: ParamDecl[] = []
    if (m[2]) {
      while (cursor < clean.length && /\s/.test(clean[cursor])) cursor++
      if (clean[cursor] === '(') {
        const openParen = cursor
        const close = matchParen(clean, cursor)
        if (close < 0) continue
        headerParams = parseModuleParams(clean.slice(openParen + 1, close))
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
          // 非 ANSI 头部只列名字：名字后面可能带维度（`(a [0:3], b)`），
          // 取首个标识符当名字，否则端口名会变成 "a [0:3]" 这种，后续 find(p => p.name === name) 永远配不上
          ports = splitTopLevel(inner)
            .map(p => p.text.trim().match(/^([A-Za-z_]\w*)/)?.[1])
            .filter((n): n is string => !!n)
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

    // 体内 parameter/localparam（非 ANSI 风格；头部声明过的不重复收录）
    const bodyParams = scanBodyParams(body)
      .filter(p => !headerParams.some(h => h.name === p.name))
    const params = [...headerParams, ...bodyParams]

    const instances = scanInstances(body, bodyStart, clean, file)
    modules.push({
      moduleName: name,
      file,
      lineRange: [lineOf(clean, startIdx), lineOf(clean, endM.index + 'endmodule'.length)],
      ports,
      instances,
      language,
      params: params.length > 0 ? params : undefined,
    })
    modRe.lastIndex = endM.index + 'endmodule'.length
  }
  return modules
}
