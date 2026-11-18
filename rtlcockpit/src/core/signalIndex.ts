// 信号清单与“按信号摘选完整语句”（纯 TS，无 UI / 无宿主依赖）
//
// 需求（2026-09-26）：
//   模块详情中列出文件内所有定义过的信号；点击某个信号，摘出该信号在本文件中
//   出现的全部相关语句，且 always/process 等块要保持完整，不能只摘一行。
//
// 做法：
//   1) 信号定义：从模块端口 + 声明语句中提取（Verilog wire/reg/logic/integer/…，
//      以及 VHDL signal）。
//   2) 语句切片：把模块体切成顶层语句单元。简单语句到分号；块语句
//      （always/process/assign…含 begin/end）整体作为一个单元。
//   3) 命中：单元原文里以“整词”方式出现该信号即收录。

import type { ModuleInfo } from './types'

export interface SignalDef {
  name: string
  /** 来源：端口输入/输出/内部声明 */
  origin: 'input' | 'output' | 'inout' | 'internal'
  /** 定义所在行 */
  line: number
  /** 定义原文（已压缩） */
  decl: string
  /** 声明中的位宽/类型片段（启发式，可空） */
  typeText?: string
}

export interface SignalSnippet {
  /** 起始行 */
  line: number
  kind: string
  text: string
}

export interface SignalLookup {
  signals: SignalDef[]
  /** name → 命中的完整语句 */
  snippets: Map<string, SignalSnippet[]>
}

// ------------------------------------------------------------------
// 注释剥离（保留行号：替换为等长空格/换行）
// ------------------------------------------------------------------

export function blankComments(src: string): string {
  let out = ''
  let i = 0
  while (i < src.length) {
    if (src[i] === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i)
      const end = nl < 0 ? src.length : nl
      out += ' '.repeat(end - i)
      i = end
      continue
    }
    if (src[i] === '/' && src[i + 1] === '*') {
      const close = src.indexOf('*/', i + 2)
      const end = close < 0 ? src.length : close + 2
      for (let j = i; j < end; j++) out += src[j] === '\n' ? '\n' : ' '
      i = end
      continue
    }
    out += src[i]
    i++
  }
  return out
}

export function lineOfOffset(offset: number, text: string): number {
  let line = 1
  for (let i = 0; i < offset && i < text.length; i++) if (text[i] === '\n') line++
  return line
}

/** 行号（1 基）→ 该行行首的字符偏移；超出文件末尾时返回文本长度 */
export function offsetOfLine(text: string, line: number): number {
  if (line <= 1) return 0
  let n = 1
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== '\n') continue
    n++
    if (n === line) return i + 1
  }
  return text.length
}

export function oneLine(s: string, max = 70): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? t.slice(0, max - 1) + '…' : t
}

// ------------------------------------------------------------------
// Verilog 信号定义
// ------------------------------------------------------------------

const VERILOG_TYPE_WORDS = new Set([
  'wire', 'reg', 'logic', 'bit', 'byte', 'integer', 'longint', 'shortint',
  'time', 'real',
])

/** 从一条声明中提取“类型/位宽”前缀与被声明的名字（支持逗号多名字） */
function parseVerilogDecl(statement: string): { names: string[]; typeText?: string } {
  // 去掉可能的 signed 等修饰，定位类型词
  const m = new RegExp(
    `\\b(?:${[...VERILOG_TYPE_WORDS].join('|')})\\b([\\s\\S]*)`,
  ).exec(statement)
  if (!m) return { names: [] }
  const rest = m[1]
  // 类型前缀：`signed?` + **连续的**方括号组。
  // 2026-10-01 修：原先只取第一个 `[..]`，二维声明（`logic [A][B] x;`）在信号清单里
  // 只会显示 `[A]`，看不出来是二维数组（名字本身一直能取到，所以只是显示不全）。
  const dimsM = /^\s*(?:(?:signed|unsigned)\s+)?((?:\[[^\]]*\]\s*)*)/.exec(rest)
  const typeText = dimsM?.[1]?.trim() || undefined
  // 去掉 signed/位宽，剩余按逗号分割，每段取首个标识符（去掉数组下标 [..]）
  let tail = rest.replace(/^\s*(?:(?:signed|unsigned)\s+)?(?:\[[^\]]*\]\s*)*/, '')
  // 只取第一个 '=' 之前的声明名列表
  tail = tail.split('=')[0]
  const names: string[] = []
  for (const part of tail.split(',')) {
    const nm = /\s*([A-Za-z_]\w*)/.exec(part)
    if (nm) names.push(nm[1])
  }
  return { names, typeText }
}

function extractVerilogSignals(clean: string, mod: ModuleInfo): SignalDef[] {
  const signals: SignalDef[] = []
  const seen = new Set<string>()

  // 端口优先登记（dir 取值为 input/output/inout）
  for (const p of mod.ports) {
    if (seen.has(p.name)) continue
    seen.add(p.name)
    signals.push({
      name: p.name,
      origin: p.dir === 'input' ? 'input' : p.dir === 'output' ? 'output' : 'inout',
      line: mod.lineRange[0],
      decl: `port ${p.dir} ${p.width ?? ''} ${p.name}`.replace(/\s+/g, ' ').trim(),
      // 自定义类型优先（`t_ffn_pl_route i_rt_pl`）：它才是"一捆信号"的判据（R42）
      typeText: p.type ?? p.width,
    })
  }

  // 只在**本模块自己的**模块体内扫描声明：既要跳过端口表，也不能串到同文件的下一个模块
  // （早期实现从端口表切到文件末尾，导致第 2 个模块的内部信号出现在第 1 个模块的
  //   信号清单里 —— 点开它们既没有语句也没有流向，正是“弹窗空白”的来源）。
  const bodyStart = findBodyStart(clean, mod)
  const bodyEnd = moduleEndOffset(clean, bodyStart, mod)
  const body = clean.slice(bodyStart, bodyEnd)
  const re = new RegExp(
    `\\b(?:${[...VERILOG_TYPE_WORDS].join('|')})\\b[^;]*;`,
    'g',
  )
  let dm: RegExpExecArray | null
  while ((dm = re.exec(body))) {
    const stmt = dm[0]
    const { names, typeText } = parseVerilogDecl(stmt)
    for (const name of names) {
      if (seen.has(name)) continue
      seen.add(name)
      signals.push({
        name,
        origin: 'internal',
        line: lineOfOffset(bodyStart + dm.index, clean),
        decl: oneLine(stmt),
        typeText,
      })
    }
  }

  /**
   * 第二趟：**用户自定义类型声明**（2026-11-18，R55）
   *
   * 背景（用户报）：`eth_board_link_channel_rx` 里的 `tRxStateType rx_state;` **不在信号清单里** ——
   * 第一趟只认内建类型（wire/reg/logic/…），`<用户类型> <名字>;` 整行被跳过。
   * 后果不只是"少一个信号"：它是**状态寄存器**，导致状态机图没法以它为基准、信号流向也缺它。
   *
   * 形状：`<TypeIdent> [位宽] <name> [数组], <name2>;`（不含 `(` / `=` / `.` / `:`）
   * —— 有 `(` 的是例化、有 `=` 的是赋值/带初值、有 `.` 的是端口连接，都不算声明。
   */
  const KEYWORDS = new Set([
    'module', 'endmodule', 'assign', 'always', 'always_ff', 'always_comb', 'always_latch', 'initial',
    'function', 'endfunction', 'task', 'endtask', 'typedef', 'struct', 'enum', 'union', 'package',
    'if', 'else', 'case', 'casez', 'casex', 'endcase', 'begin', 'end', 'for', 'while', 'repeat',
    'parameter', 'localparam', 'generate', 'endgenerate', 'genvar', 'input', 'output', 'inout',
    'wire', 'reg', 'logic', 'bit', 'byte', 'integer', 'longint', 'shortint', 'time', 'real',
    'return', 'default', 'import', 'export', 'interface', 'endinterface', 'modport', 'class',
  ])
  const userDeclRe = /(?:^|[;{}\n])[ \t]*([A-Za-z_]\w*)[ \t]+([A-Za-z_]\w*(?:[ \t]*\[[^\]]*\])?(?:[ \t]*,[ \t]*[A-Za-z_]\w*(?:[ \t]*\[[^\]]*\])?)*)[ \t]*;/g
  let um: RegExpExecArray | null
  while ((um = userDeclRe.exec(body))) {
    const typeWord = um[1]
    if (KEYWORDS.has(typeWord)) continue
    const listText = um[2]
    const names: string[] = []
    for (const part of listText.split(',')) {
      const nm = /[ \t]*([A-Za-z_]\w*)/.exec(part)
      if (nm) names.push(nm[1])
    }
    const stmtStart = bodyStart + um.index
    for (const name of names) {
      if (seen.has(name)) continue
      seen.add(name)
      signals.push({
        name,
        origin: 'internal',
        line: lineOfOffset(stmtStart, clean),
        decl: oneLine(um[0].replace(/^[;{}\n]/, '')),
        // 自定义类型就是"一捆信号"的判据（与端口那条口径一致，R42）
        typeText: typeWord,
      })
    }
  }
  return signals
}

// ------------------------------------------------------------------
// VHDL 信号定义
// ------------------------------------------------------------------

function extractVhdlSignals(clean: string, mod: ModuleInfo): SignalDef[] {
  const signals: SignalDef[] = []
  const seen = new Set<string>()

  for (const p of mod.ports) {
    if (seen.has(p.name)) continue
    seen.add(p.name)
    signals.push({
      name: p.name,
      origin: p.dir === 'input' ? 'input' : p.dir === 'output' ? 'output' : 'inout',
      line: mod.lineRange[0],
      decl: `port ${p.dir} ${p.name}`,
    })
  }

  // architecture 区域内的 signal a, b : type;
  // 范围按**本模块的行范围**裁剪（VHDL 的信号声明在 begin 之前的声明区，
  // 不能像 Verilog 那样从 begin 之后开始扫；同时避免串到同文件的下一个架构）。
  const vStart = offsetOfLine(clean, mod.lineRange[0])
  const vEnd = offsetOfLine(clean, mod.lineRange[1] + 1)
  const scope = clean.slice(vStart, Math.max(vEnd, vStart))
  const sigRe = /\bsignal\b([^;]*);/gi
  let sm: RegExpExecArray | null
  while ((sm = sigRe.exec(scope))) {
    const stmt = sm[0]
    const head = sm[1]
    const colon = head.lastIndexOf(':')
    const namesPart = colon >= 0 ? head.slice(0, colon) : head
    const typePart = colon >= 0 ? head.slice(colon + 1) : ''
    for (const part of namesPart.split(',')) {
      const nm = /\s*([A-Za-z_]\w*)/.exec(part)
      if (!nm || seen.has(nm[1])) continue
      seen.add(nm[1])
      signals.push({
        name: nm[1],
        origin: 'internal',
        line: lineOfOffset(vStart + sm.index, clean),
        decl: oneLine(stmt),
        typeText: oneLine(typePart, 30),
      })
    }
  }
  return signals
}

// ------------------------------------------------------------------
// 顶层语句切片（保持块完整）
// ------------------------------------------------------------------

export interface StatementUnit { start: number; end: number; text: string; kind: string }

const BLOCK_INTRO = /^(always(?:_(?:comb|ff|latch))?|assign|initial)\b/
/**
 * 设计单元结束关键字：语句切片到此为止。
 * 注意必须区分两类（否则会吞掉后面的内容或错误截断模块体）：
 *   · 设计单元终止（endmodule/…）：切片直接结束；
 *   · 顶层可续块结束（endgenerate）：只结束当前语句，跳过该关键字后继续切片。
 * generate 区块常与 assign/实例混排，把它当终止符会让 `endgenerate` 之后的语句丢失。
 */
const END_KEYWORDS = new Set([
  'endmodule', 'endprogram', 'endinterface', 'endpackage',
  'endarchitecture', 'endentity', 'endconfiguration', 'endpackagebody',
])
/** 顶层出现、只结束当前语句而不结束整个设计单元的关键字 */
const RESUMABLE_END_KEYWORDS = new Set(['endgenerate', 'endfunction', 'endtask'])
const IS_END_KEYWORD = (w: string): boolean =>
  END_KEYWORDS.has(w) || RESUMABLE_END_KEYWORDS.has(w)
const WORD_AT = (text: string, i: number): string => {
  const m = /^[A-Za-z_]\w*/.exec(text.slice(i))
  return m?.[0] ?? ''
}

export function sliceStatements(clean: string): StatementUnit[] {
  const units: StatementUnit[] = []
  const n = clean.length
  let i = 0

  const skipSpace = () => {
    while (i < n && /\s/.test(clean[i])) i++
  }
  const skipSpaceFrom = (from: number): number => {
    let k = from
    while (k < n && /\s/.test(clean[k])) k++
    return k
  }

  while (i < n) {
    skipSpace()
    if (i >= n) break
    const start = i
    const word = WORD_AT(clean, i)
    const isBlockIntro = BLOCK_INTRO.test(word)

    // 找到语句终点：用“顶层分号”，或者 **begin…end 块的配对闭合处**。
    // 深度计入 ()[]{} 以及 begin/end，因此 always/process 块内部分号不会提前结束。
    let depth = 0
    let j = i
    let end = -1
    let hardStop = -1   // 设计单元/可续块结束关键字位置
    let blockEnd = -1   // begin…end 配对闭合处（块尾没有分号，必须在这里收尾）
    while (j < n) {
      const ch = clean[j]
      const w = WORD_AT(clean, j)
      // 结束关键字：语句到此为止，不能被吞进最后一条语句
      if (IS_END_KEYWORD(w)) { hardStop = j; break }
      if (ch === '(' || ch === '[' || ch === '{') depth++
      else if (ch === ')' || ch === ']' || ch === '}') depth--
      if (w === 'begin') depth++
      // 仅匹配独立 end（不匹配 endmodule/endcase/endprocess）
      if (w === 'end') {
        depth--
        if (depth === 0) {
          // begin…end 闭合，且块外没有分号——语句就到这里。
          // 2026-10-01 修：早期实现只认“depth==0 处的分号”，而块尾 `end` 之后
          // 常常直接跟下一条语句（`end` 后换行写 `assign dout = sync2;`），
          // 于是扫描越过块尾把下一条语句吞进同一个 unit：
          //   · `assign` 的左值被解析成 `end` → 流向图出现名为 `end` 的假节点，
          //     真正的驱动信号（如 sync2）只出现在右侧 → 被记成“读取”而不是“驱动”，
          //     表现为**信号来源整个丢失**、左窗“相关语句”把两块粘成一条；
          //   · 语句行号全部落在块首那一行。
          // 两个例外必须继续/延伸，否则会把一条语句劈成两半：
          //   · `end else …`：if/else 是一条语句，不能切在 else 前；
          //   · `end : 块名`（命名块）：块名属于这条语句。
          const after = skipSpaceFrom(j + w.length)
          if (WORD_AT(clean, after) === 'else') { j = after; continue }
          if (clean[after] === ':') {
            const m = /^:\s*[A-Za-z_]\w*/.exec(clean.slice(after))
            blockEnd = m ? after + m[0].length - 1 : after
          } else {
            blockEnd = j + w.length - 1
          }
          break
        }
      }
      if (ch === ';' && depth === 0) { end = j; break }
      j += w ? w.length : 1
    }

    // 当前语句起点就是结束关键字：说明本单元语句已经切完。
    // 早期实现在这里会吐出一个 1 字符的伪语句，然后从关键字中间继续扫，
    // 把后续内容全吞成一条“语句”（多模块文件里表现为摘到别的模块的代码）。
    if (hardStop === start) {
      const kw = WORD_AT(clean, start)
      if (RESUMABLE_END_KEYWORDS.has(kw)) { i = start + kw.length; continue }
      break
    }

    let stop = hardStop >= 0 ? hardStop - 1
      : blockEnd >= 0 ? blockEnd
      : (end >= 0 ? end : n - 1)
    // 回退掉尾部的空白/空行，使语句原文以最后一个非空白字符结尾
    while (stop > start && /\s/.test(clean[stop])) stop--
    stop = Math.max(stop, start)
    const text = clean.slice(start, stop + 1)
    const kind = isBlockIntro ? word : (word || 'stmt')
    units.push({ start, end: stop, text, kind })
    i = stop + 1
  }
  return units
}

// ------------------------------------------------------------------
// 对外入口
// ------------------------------------------------------------------

export function buildSignalIndex(mod: ModuleInfo, source: string): SignalLookup {
  const clean = blankComments(source)

  const signals = mod.language === 'vhdl'
    ? extractVhdlSignals(clean, mod)
    : extractVerilogSignals(clean, mod)

  // 只在**本模块**范围内切片（既减少端口表噪声，也避免摘到同文件其它模块的语句）
  const { start: bodyStart, text: body } = moduleBody(clean, mod)
  const units = sliceStatements(body)

  const snippets = new Map<string, SignalSnippet[]>()
  for (const sig of signals) {
    const nameRe = new RegExp(`\\b${sig.name.replace(/\W/g, m => `\\${m}`)}\\b`)
    const hits: SignalSnippet[] = []
    for (const u of units) {
      if (!nameRe.test(u.text)) continue
      hits.push({
        line: lineOfOffset(bodyStart + u.start, clean),
        kind: u.kind,
        text: u.text.replace(/^\s+/, '').replace(/\s+$/, ''),
      })
    }
    snippets.set(sig.name, hits)
  }

  // 端口声明摘选：**所有端口信号都要带上**（2026-10-01 修 R19）。
  //
  // 旧实现在这里写的是"只出现在端口表、模块体里一条都摘不到时才补一条"
  // （`if ((snippets.get(sig.name) ?? []).length > 0) continue`），
  // 后果：信号只要在模块体里被用过一次，**端口声明行就消失了**。
  // 用户报："tc_quad.sv 的 i_tc_ffn_phase 点详情，列出的代码行没有端口那一行" ——
  // 实测 tc_quad 的 54 个端口**全部**如此（`i_tc_ffn_phase` 只剩 L229/L249 两条 always）。
  //
  // 现在：端口（input/output/inout）把声明行放在**第一条**（读代码顺序：先看声明再看用法），
  // 其余语句按行号跟在后面；文本取自剥注释后的 clean（与模块体摘选一致，才能被 locateStatement 定位）。
  const headerStart = offsetOfLine(clean, mod.lineRange[0])
  const headerEnd = Math.max(bodyStart, headerStart)
  if (mod.language !== 'vhdl' && headerEnd > headerStart) {
    const header = clean.slice(headerStart, headerEnd)
    for (const sig of signals) {
      if (sig.origin === 'internal') continue
      const m = new RegExp(`\\b${escapeRegExp(sig.name)}\\b`).exec(header)
      if (!m) continue
      const line = lineOfOffset(headerStart + m.index, clean)
      const lineStart = offsetOfLine(clean, line)
      const nl = clean.indexOf('\n', lineStart)
      const text = clean.slice(lineStart, nl < 0 ? clean.length : nl).trim()
      // 只认**带方向的端口声明行**（ANSI 头）。非 ANSI 的 `module m (a, b);` 行没有方向词，
      // 那种写法真正的声明在模块体内，已被语句摘选覆盖 —— 不再多塞一行噪声。
      if (!/\b(input|output|inout)\b/.test(text)) continue
      const existing = snippets.get(sig.name) ?? []
      if (existing.some(x => x.line === line)) continue
      snippets.set(sig.name, [{ line, kind: 'port', text }, ...existing])
    }
  }

  return { signals, snippets }
}

// ------------------------------------------------------------------
// 语句定位与写回（信号弹窗里编辑代码后回写原文用）
// ------------------------------------------------------------------

export interface StatementSpan {
  /** 语句在原文件中的起止字符偏移（含结尾分号） */
  start: number
  end: number
  line: number
}

/**
 * 在源文件中定位某条语句的字符区间。
 * 依据：语句起始行相同，且（去除首尾空白后的）原文与摘选文本一致。
 * blankComments 用等长空格替换注释，因此清洗后文本的偏移与原文件一致。
 */
export function locateStatement(
  source: string,
  mod: ModuleInfo,
  line: number,
  snippetText: string,
): StatementSpan | null {
  const clean = blankComments(source)
  const { start: bodyStart, text: body } = moduleBody(clean, mod)
  const want = snippetText.trim()
  for (const u of sliceStatements(body)) {
    const uLine = lineOfOffset(bodyStart + u.start, clean)
    if (uLine !== line) continue
    if (u.text.trim() === want) return { start: bodyStart + u.start, end: bodyStart + u.end, line }
  }
  // 兜底：行号一致但文本有细微差异（例如宏/换行差异），按行首片段匹配
  const head = want.slice(0, 40)
  if (head) {
    for (const u of sliceStatements(body)) {
      const uLine = lineOfOffset(bodyStart + u.start, clean)
      if (uLine === line && u.text.trim().startsWith(head)) {
        return { start: bodyStart + u.start, end: bodyStart + u.end, line }
      }
    }
  }

  // 端口声明行在**模块头**里（不在模块体语句序列中）→ 按"整行"定位。
  // 2026-10-01 修 R19：端口声明摘选现在对所有端口都出现，必须能写回，
  // 否则用户改了端口行会被告知"无法定位、未保存"。
  // 注意 end 是**闭区间**的末字符下标（applyStatementEdits 用 slice(start, end + 1)）。
  const headerStart = offsetOfLine(clean, mod.lineRange[0])
  if (bodyStart > headerStart && line >= mod.lineRange[0] && line <= mod.lineRange[1]) {
    const lineStart = offsetOfLine(clean, line)
    if (lineStart >= headerStart && lineStart < bodyStart) {
      const nl = clean.indexOf('\n', lineStart)
      const lineEnd = nl < 0 ? clean.length : nl
      if (lineEnd > lineStart && clean.slice(lineStart, lineEnd).trim() === want) {
        return { start: lineStart, end: lineEnd - 1, line }
      }
    }
  }
  return null
}

/**
 * 应用一批语句替换，返回新全文。
 *
 * 区间起点紧跟在上一条语句的分号之后，因此区间文本形如
 * `"\n\n    always … end;"`：前导空白（空行 + 缩进）属于原文结构，
 * 必须原样保留，只替换其后的语句本体——否则会把语句挤到上一行。
 * 内部按位置倒序写入，保证前面的偏移不失效。
 */
export function applyStatementEdits(
  source: string,
  edits: { span: StatementSpan; text: string }[],
): string {
  const ordered = [...edits].sort((a, b) => b.span.start - a.span.start)
  let out = source
  for (const e of ordered) {
    const original = source.slice(e.span.start, e.span.end + 1)
    const lead = /^\s*/.exec(original)?.[0] ?? ''
    // 用户文本去掉首尾空白，首行缩进沿用原文（其余行保持用户输入）
    const body = e.text.replace(/^\s+/, '').replace(/\s+$/, '')
    out = out.slice(0, e.span.start) + lead + body + out.slice(e.span.end + 1)
  }
  return out
}

// ------------------------------------------------------------------
// 信号名高亮（信号弹窗用）
// ------------------------------------------------------------------

/** 转义正则特殊字符 */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 一行内的片段：hit=true 表示该片段就是信号名整词出现 */
export interface HighlightPart {
  text: string
  hit: boolean
}

/**
 * 按信号名整词边界（\b）把一行代码切成片段，供 UI 高亮。
 * 仅整词命中：`dout` 不会匹配 `dout_v` / `ndout`。
 */
export function splitBySignal(line: string, name: string): HighlightPart[] {
  if (!name) return [{ text: line, hit: false }]
  const re = new RegExp(`\\b${escapeRegExp(name)}\\b`, 'g')
  const parts: HighlightPart[] = []
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(line)) !== null) {
    if (m.index > last) parts.push({ text: line.slice(last, m.index), hit: false })
    parts.push({ text: m[0], hit: true })
    last = m.index + m[0].length
    if (m[0].length === 0) re.lastIndex++ // 兜底，防零宽死循环
  }
  if (last < line.length) parts.push({ text: line.slice(last), hit: false })
  return parts
}

/**
 * 目标模块自身的模块体范围 `[bodyStart, end)`。
 *
 * 结束位置取两者较小值，双保险：
 *   · 本模块声明行范围结束的下一行行首（`mod.lineRange[1]`，解析器给出）；
 *   · 从模块体起第一个设计单元结束关键字（`endmodule` 等）。
 * 这样同文件后续模块的声明/语句不会再串进本模块。
 */
export function moduleEndOffset(clean: string, from: number, mod: ModuleInfo): number {
  let end = offsetOfLine(clean, mod.lineRange[1] + 1)
  const rest = clean.slice(from)
  const re = /\b[A-Za-z_]\w*/g
  let m: RegExpExecArray | null
  while ((m = re.exec(rest)) !== null) {
    if (END_KEYWORDS.has(m[0])) { end = Math.min(end, from + m.index); break }
  }
  return Math.max(end, from)
}

/** 目标模块自身的模块体：起始偏移 + 已按模块边界裁剪的文本 */
export function moduleBody(clean: string, mod: ModuleInfo): { start: number; text: string } {
  const start = findBodyStart(clean, mod)
  return { start, text: clean.slice(start, moduleEndOffset(clean, start, mod)) }
}

/**
 * 定位**目标模块自身**模块体的起始偏移（模块头结束的分号之后）。
 *
 * 关键点：一个文件里可能有多个 module/architecture（实测真实工程
 * `acx_fp_create_block.sv` 一个文件 4 个 module）。早期实现取“全文第一个 module”，
 * 导致第 2 个及以后的模块：
 *   · 语句切片从别的模块开始，`endmodule` 一到就截断 → 自己的模块体根本没被扫到；
 *   · “相关语句”里出现**其它模块**的语句（实测最多 210/224 条越界）。
 * 现在改为从 `mod.lineRange[0]` 起找 `module <mod.moduleName>`，找不到再退回旧行为。
 *
 * Verilog：`module 名 [import …] [#(…)] (…);` —— 模块头以第一个分号结束。
 * VHDL：优先取 `architecture … of <实体名> is … begin`，使模块体落在该实体对应的架构上；
 *       找不到再退回全文第一个 architecture（旧行为）。
 */
export function findBodyStart(clean: string, mod: ModuleInfo): number {
  if (mod.language === 'vhdl') return vhdlBodyStart(clean, mod)
  return verilogBodyStart(clean, mod)
}

function verilogBodyStart(clean: string, mod: ModuleInfo): number {
  const from = offsetOfLine(clean, mod.lineRange[0])
  const head = clean.slice(from)
  // 优先：声明行起第一个 `module <目标模块名>`
  const named = mod.moduleName
    ? new RegExp(`\\bmodule\\b\\s+(?:automatic\\s+|static\\s+)?${escapeRegExp(mod.moduleName)}\\b`).exec(head)
    : null
  // 兜底：声明行起第一个 `module`（模块名由宏展开等场景）
  const anyMod = /\bmodule\b/.exec(head)
  const rel = named?.index ?? anyMod?.index
  if (rel !== undefined) {
    const at = from + rel
    const semi = clean.indexOf(';', at)
    return semi >= 0 ? semi + 1 : clean.length
  }
  // 最后兜底：保留旧行为（全文第一个 module 头）
  const m = /\bmodule\b[\s\S]*?;/.exec(clean)
  return m ? m.index + m[0].length : 0
}

function vhdlBodyStart(clean: string, mod: ModuleInfo): number {
  const archRe = /\barchitecture\s+([A-Za-z_]\w*)\s+of\s+([A-Za-z_]\w*)\s+is\b/gi
  let m: RegExpExecArray | null
  while ((m = archRe.exec(clean)) !== null) {
    if (m[2].toLowerCase() !== mod.moduleName.toLowerCase()) continue
    const beginM = /\bbegin\b/i.exec(clean.slice(m.index))
    if (beginM) return m.index + beginM.index + beginM[0].length
  }
  const fallback = /\barchitecture\b[\s\S]*?\bbegin\b/i.exec(clean)
  return fallback ? fallback.index + fallback[0].length : 0
}
