// rtl-gate 静态检查闸门（15 条规则）——逐条忠实移植自 rtl-gate/gate.py
//
// 移植原则：解析辅助函数与 15 个 chk_* 的**正则与判定语义与 Python 1:1 照抄**，
// 不做“顺手优化”、不换解析思路（后续可按需单独升级某条规则，本版必须保真）。
// 每个函数上方用 “⚠ 对应 gate.py:x-y” 标注出处；纯函数、无外部依赖、不用 class。
//
// Python 语义差异备忘（已尽量按 Python 语义实现，见各辅助函数注释）：
//   · \w / \b：Python str 正则是 Unicode 感知的，JS 是 ASCII —— 对非 ASCII 标识符会有差异
//     （RTL 源码里的中文都在注释中，strip_comments 之后不影响；examples 全 ASCII 完全一致）
//   · 集合迭代顺序：Python set 是哈希序，JS Set 是插入序 —— 只影响“同类命中之间的先后”，
//     不影响命中条数（除非触发 out[:N] 截断，见 chk_dead_signal）
//   · line/snippet 的索引语义（0 基跨文件命中、1 基行号、[:110] 码点切片）已按 Python 对齐

export type GateSeverity = 'error' | 'warn'

export interface GateHit {
  file: string
  line: number
  msg: string
  snippet: string
}

export interface GateRuleResult {
  id: string
  title: string
  severity: GateSeverity
  hits: GateHit[]
  skipped: boolean
}

export interface GateReport {
  ok: boolean
  errors: number
  warns: number
  results: GateRuleResult[]
}

/** 默认规则表（15 条，阈值与 rules/gate-rules.yaml 一致） */
export const GATE_RULES: ReadonlyArray<{
  id: string
  title: string
  severity: GateSeverity
  kind: string
  params?: Record<string, number | string>
}> = [
  { id: 'R1', title: '长表达式未打拍（逻辑级数可能过深）', severity: 'warn', kind: 'expr_depth', params: { max_ops: 4 } },
  { id: 'R2', title: '跨时钟域缺两级同步', severity: 'error', kind: 'cdc_sync' },
  { id: 'R3', title: '组合逻辑可能有环', severity: 'error', kind: 'comb_loop' },
  { id: 'R4', title: '组合 always 有 if 无 else（锁存器风险）', severity: 'error', kind: 'latch_risk' },
  { id: 'R5', title: '时钟未在 SDC 中约束（覆盖率）', severity: 'error', kind: 'sdc_coverage' },
  { id: 'R6', title: '复位风格不一致（同文件混用异步/同步）', severity: 'warn', kind: 'reset_style' },
  { id: 'R7', title: '时钟命名不规范', severity: 'warn', kind: 'naming', params: { clock_prefix: 'clk' } },
  { id: 'R8', title: '位宽不一致（可能被静默截断/扩展）', severity: 'warn', kind: 'width_mismatch' },
  { id: 'R9', title: '多驱动（同一信号多处赋值）', severity: 'error', kind: 'multi_driver' },
  { id: 'R10', title: '死信号（声明后未使用）', severity: 'warn', kind: 'dead_signal' },
  { id: 'R11', title: '时序块内使用阻塞赋值', severity: 'warn', kind: 'blocking_in_seq' },
  { id: 'R12', title: '组合块内使用非阻塞赋值', severity: 'warn', kind: 'nonblocking_in_comb' },
  { id: 'R13', title: 'if/else-if 链过长（建议 case 或打拍）', severity: 'warn', kind: 'if_chain_depth', params: { max_branches: 4 } },
  { id: 'R14', title: '疑似门控时钟（建议用时钟使能 CE）', severity: 'error', kind: 'clock_gating' },
  { id: 'R15', title: '模块完整性（module/endmodule 配对、名与文件名一致）', severity: 'warn', kind: 'module_integrity' },
]

type GateRule = (typeof GATE_RULES)[number]

/** 检查器签名：与 Python `fn(src, sdc, rule)` 对应（sdc 以“文本 + 显示路径”两段传入） */
interface SdcCtx {
  /** SDC 文本（对应 Python 打开 sdc 文件读到的内容）；null = 未提供 */
  text: string | null
  /** 命中里 file 字段要写的路径（对应 Python 里的 sdc 路径变量） */
  path: string
}

type Checker = (src: Record<string, string>, sdc: SdcCtx, rule: GateRule) => GateHit[]

// ---------------- 基础解析 ----------------

/** ⚠ 对应 gate.py:10-12 strip_comments：先删 // 行注释，再删 /* *​/ 块注释（DOTALL 非贪婪） */
function stripComments(text: string): string {
  return text.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
}

/**
 * ⚠ 对应 gate.py:14-33 always_blocks：按 begin/end 配对提取 always 块（比正则前瞻可靠）
 * 注意：Python 用 `text.find` 的“从 i 开始搜索”语义，这里用 fresh /g 正则的 lastIndex 复刻。
 */
interface AlwaysBlock {
  sens: string
  body: string
  pos: number
}

function alwaysBlocks(text: string): AlwaysBlock[] {
  const out: AlwaysBlock[] = []
  const reAlways = /always\s*@\s*\(([^)]*)\)/g
  let m: RegExpExecArray | null
  while ((m = reAlways.exec(text)) !== null) {
    const sens = m[1].trim()
    const i = m.index + m[0].length // == Python m.end()
    const reBegin = /\bbegin\b/g
    reBegin.lastIndex = i
    const mb = reBegin.exec(text)
    const reSemi = /;/g
    reSemi.lastIndex = i
    const me = reSemi.exec(text)
    let body: string
    if (mb && (!me || mb.index < me.index)) {
      const bodyStart = mb.index + mb[0].length
      let depth = 1
      let j = text.length
      const reTok = /\b(begin|end)\b/g
      reTok.lastIndex = bodyStart
      let tok: RegExpExecArray | null
      while ((tok = reTok.exec(text)) !== null) {
        depth += tok[1] === 'begin' ? 1 : -1
        if (depth === 0) {
          j = tok.index
          break
        }
      }
      body = text.slice(bodyStart, j)
    } else {
      const j = me ? me.index + me[0].length : text.length
      body = text.slice(i, j)
    }
    out.push({ sens, body, pos: m.index })
  }
  return out
}

/** ⚠ 对应 gate.py:35-37 clk_of：sens 里第一个 posedge 后的名字，没有则 None */
function clkOf(sens: string): string | null {
  const all = Array.from(sens.matchAll(/posedge\s+(\w+)/g), (x) => x[1])
  return all.length ? all[0] : null
}

/** ⚠ 对应 gate.py:39-46 decl_names：按 `logic/reg/wire [..] 名字列表;` 抓声明名 */
function declNames(text: string): string[] {
  const names: string[] = []
  const re = /\b(?:logic|reg|wire)\b(?:\s*\[[^\]]*\])?\s*([\w\s,]+);/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    for (const raw of m[1].split(',')) {
      const n = raw.trim()
      // Python re.fullmatch(r'\w+', n)
      if (/^\w+$/.test(n)) names.push(n)
    }
  }
  return names
}

/** ⚠ 对应 gate.py:49-63 assign_ops：按 ; 切句，剥掉 if/else/begin/end 前导词后取赋值 */
function assignOps(body: string): Array<[string, string]> {
  const out: Array<[string, string]> = []
  for (const seg of body.split(';')) {
    let s = seg.trim()
    for (let k = 0; k < 3; k++) {
      let s2 = s.replace(/^(?:begin|end|else)\b\s*/, '')
      s2 = s2.replace(/^if\s*\([^)]*\)\s*/, '')
      if (s2 === s) break
      s = s2
    }
    const m = /^(\w+)\s*(<=|=(?!=))/.exec(s)
    if (m) out.push([m[1], m[2]])
  }
  return out
}

/**
 * ⚠ 对应 gate.py:65-73 write_sites：信号 → 被赋值的位置集合
 * Python 里是 set[tuple(kind, idx)]，这里等价表示：always 下标集合 + 是否有 assign。
 */
interface WriteSite {
  /** ('always', bi) 的下标 bi 集合 */
  alwaysIdx: Set<number>
  /** 是否存在 ('assign', -1) */
  hasAssign: boolean
}

function writeSites(text: string): Map<string, WriteSite> {
  const drv = new Map<string, WriteSite>()
  const get = (sig: string): WriteSite => {
    let e = drv.get(sig)
    if (!e) {
      e = { alwaysIdx: new Set<number>(), hasAssign: false }
      drv.set(sig, e)
    }
    return e
  }
  alwaysBlocks(text).forEach((b, bi) => {
    for (const [sig] of assignOps(b.body)) get(sig).alwaysIdx.add(bi)
  })
  for (const _m of text.matchAll(/\bassign\s+(\w+)/g)) get(_m[1]).hasAssign = true
  return drv
}

// ---------------- Python 语义小工具 ----------------

/** Python 的 str.splitlines()（含 \v \f \x1c-\x1e \x85 \u2028 \u2029；不含结尾空行） */
function pySplitLines(text: string): string[] {
  const out: string[] = []
  let start = 0
  let i = 0
  const breaks = '\n\v\f\x1c\x1d\x1e\x85\u2028\u2029'
  while (i < text.length) {
    const ch = text[i]
    if (ch === '\r') {
      out.push(text.slice(start, i))
      i += text[i + 1] === '\n' ? 2 : 1
      start = i
      continue
    }
    if (breaks.includes(ch)) {
      out.push(text.slice(start, i))
      i++
      start = i
      continue
    }
    i++
  }
  if (start < text.length) out.push(text.slice(start))
  return out
}

/** ⚠ 对应 Python `t[:pos].count('\n') + 1` */
function lineOf(text: string, pos: number): number {
  return text.slice(0, pos).split('\n').length
}

/** Python 的 [:n] 是码点切片，JS slice 是 UTF-16 —— 按码点切以保持一致 */
function pyHead(s: string, n: number): string {
  const chars = Array.from(s)
  return chars.length <= n ? s : chars.slice(0, n).join('')
}

/** ⚠ 对应 Python 3.7+ re.escape（本文件只用于 \w+ 标识符，实际为恒等变换） */
function pyEscape(s: string): string {
  return s.replace(/[()[\]{}?*+\-|^$\\.&~#\t\n\r\v\f ]/g, '\\$&')
}

/** ⚠ 对应 Python sorted()（按码点排序；JS 默认 sort 按 UTF-16 码元） */
function pySorted(arr: string[]): string[] {
  const out = [...arr]
  out.sort((a, b) => {
    const A = Array.from(a)
    const B = Array.from(b)
    const n = Math.min(A.length, B.length)
    for (let i = 0; i < n; i++) {
      const d = A[i].codePointAt(0)! - B[i].codePointAt(0)!
      if (d !== 0) return d
    }
    return A.length - B.length
  })
  return out
}

/** ⚠ 对应 f"{sorted(wclks)}"：Python 列表 repr（时钟名都是 \w+，无需引号转义） */
function pyStrListRepr(arr: string[]): string {
  return '[' + arr.map((x) => `'${x}'`).join(', ') + ']'
}

/** ⚠ 对应 os.path.basename（POSIX 语义，只按 '/' 切） */
function pyBaseName(p: string): string {
  const i = p.lastIndexOf('/')
  return i < 0 ? p : p.slice(i + 1)
}

/** ⚠ 对应 Python int() 的可解析子集（前导/尾随空白、可选符号、下划线分隔数字） */
function pyIntOrNull(s: string): number | null {
  const t = s.trim()
  if (!/^[+-]?\d+(?:_\d+)*$/.test(t)) return null
  const v = Number(t.replace(/_/g, ''))
  return Number.isFinite(v) ? v : null
}

/**
 * Python `re.findall` 的等价物（本函数自建新正则，不复用 lastIndex）：
 * 无捕获组 → 整个匹配；恰好 1 个捕获组 → 该组内容（与 Python findall 一致）。
 * 注意：本文件不使用「≥2 个捕获组」的 findAll（那种情况 Python 返回元组，请直接用 matchAll）。
 */
function findAll(s: string, pattern: RegExp): string[] {
  const flags = pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g'
  const out: string[] = []
  for (const m of s.matchAll(new RegExp(pattern.source, flags))) {
    out.push(m.length === 2 ? (m[1] ?? '') : m[0])
  }
  return out
}

// ---------------- 检查器 ----------------

/** ⚠ 对应 gate.py:76-86 chk_expr_depth（R1） */
function chkExprDepth(src: Record<string, string>, _sdc: SdcCtx, rule: GateRule): GateHit[] {
  const out: GateHit[] = []
  const limRaw = rule.params?.max_ops
  const lim = typeof limRaw === 'number' ? limRaw : 4
  for (const [f, t] of Object.entries(src)) {
    pySplitLines(t).forEach((line, idx) => {
      const i = idx + 1
      if (/\bassign\b/.test(line) && line.includes('=')) {
        // Python line.split('=', 1)[1].rstrip(';')
        const rhs = line.slice(line.indexOf('=') + 1).replace(/;+$/, '')
        const n = findAll(rhs, /(\+|-|\*|&|\||\^|<<|>>|<=|>=|==|!=|[<>]|\?|:)/g).length
        if (n > lim) {
          out.push({
            file: f,
            line: i,
            msg: `RHS 运算符 ${n} 个 > ${lim}（考虑打拍/拆分）`,
            snippet: pyHead(line.trim(), 110),
          })
        }
      }
    })
  }
  return out
}

/** ⚠ 对应 gate.py:88-107 chk_cdc_sync（R2） */
function chkCdcSync(src: Record<string, string>, _sdc: SdcCtx, _rule: GateRule): GateHit[] {
  const out: GateHit[] = []
  const addTo = (map: Map<string, Set<string>>, key: string, val: string): void => {
    let e = map.get(key)
    if (!e) {
      e = new Set<string>()
      map.set(key, e)
    }
    e.add(val)
  }
  for (const [f, t] of Object.entries(src)) {
    const w = new Map<string, Set<string>>()
    const r = new Map<string, Set<string>>()
    const names = new Set<string>()
    for (const b of alwaysBlocks(t)) {
      for (const tok of findAll(b.body, /\w+/g)) names.add(tok)
      const c = clkOf(b.sens)
      if (!c) continue
      for (const m of b.body.matchAll(/(\w+)\s*<=/g)) addTo(w, m[1], c)
      for (const m of b.body.matchAll(/\b(\w+)\b/g)) addTo(r, m[1], c)
    }
    for (const [sig, wclks] of w) {
      for (const c of r.get(sig) ?? new Set<string>()) {
        if (wclks.has(c)) continue
        const synced = Array.from(names).some(
          (n) => n.startsWith(sig) && /(_meta|_sync|_syn\d|_ff\d)/.test(n),
        )
        if (!synced) {
          out.push({
            file: f,
            line: 0,
            msg: `CDC 风险：${sig} 写在 ${pyStrListRepr(pySorted(Array.from(wclks)))}、读在 ${c}，未见两级同步（命名 _meta/_sync*）`,
            snippet: '',
          })
        }
      }
    }
  }
  return out.slice(0, 50)
}

/** ⚠ 对应 gate.py:109-124 chk_comb_loop（R3） */
function chkCombLoop(src: Record<string, string>, _sdc: SdcCtx, _rule: GateRule): GateHit[] {
  const out: GateHit[] = []
  for (const [f, t] of Object.entries(src)) {
    const deps = new Map<string, Set<string>>()
    for (const m of t.matchAll(/\bassign\s+(\w+)\s*=\s*([^;]+);/g)) {
      deps.set(m[1], new Set(findAll(m[2], /\b(\w+)\b/g)))
    }
    for (const a of Array.from(deps.keys())) {
      const seen = new Set<string>()
      let stack = [a]
      while (stack.length) {
        const cur = stack.pop()!
        for (const nxt of deps.get(cur) ?? []) {
          if (nxt === a) {
            out.push({ file: f, line: 0, msg: `组合环：${a} ↔ ${cur}`, snippet: '' })
            stack = []
            break
          }
          if (!seen.has(nxt) && deps.has(nxt)) {
            seen.add(nxt)
            stack.push(nxt)
          }
        }
      }
    }
  }
  return out.slice(0, 50)
}

/** ⚠ 对应 gate.py:126-134 chk_latch_risk（R4） */
function chkLatchRisk(src: Record<string, string>, _sdc: SdcCtx, _rule: GateRule): GateHit[] {
  const out: GateHit[] = []
  for (const [f, t] of Object.entries(src)) {
    for (const b of alwaysBlocks(t)) {
      if (b.sens.trim() !== '*') continue
      if (/\bif\b/.test(b.body) && !/\belse\b/.test(b.body)) {
        out.push({
          file: f,
          line: lineOf(t, b.pos),
          msg: '组合 always 有 if 无 else（可能推锁存器；建议先赋默认值）',
          snippet: '',
        })
      }
    }
  }
  return out
}

/**
 * ⚠ 对应 gate.py:136-145 chk_sdc_coverage（R5）
 * Python 判定 `not sdc or not os.path.exists(sdc)`：本移植把“无 SDC 文本”视为缺失；
 * 命中里的 file 用 files 里第一个 *.sdc 的键名（等价于 Python 的 sdc 路径变量），
 * 找不到时退回 "(sdc)"；跳过命中的 file 一律是 "(sdc)"。
 */
function chkSdcCoverage(src: Record<string, string>, sdc: SdcCtx, _rule: GateRule): GateHit[] {
  if (!sdc.text) return [{ file: '(sdc)', line: 0, msg: '未提供 SDC → 跳过覆盖检查', snippet: '' }]
  const s = sdc.text
  const flat = new Set<string>()
  for (const m of s.matchAll(/create_clock[^\n]*?-name\s+(\w+)|create_clock[^\n]*?\[get_ports\s+(\w+)\]/g)) {
    if (m[1]) flat.add(m[1])
    if (m[2]) flat.add(m[2])
  }
  const used = new Set<string>()
  for (const t of Object.values(src)) {
    for (const m of t.matchAll(/always\s*@\s*\(\s*posedge\s+(\w+)/g)) used.add(m[1])
  }
  const missing = pySorted(Array.from(used).filter((c) => !flat.has(c)))
  return missing.map((c) => ({
    file: sdc.path,
    line: 0,
    msg: `时钟 ${c} 在 RTL 中使用，但 SDC 未 create_clock`,
    snippet: '',
  }))
}

/** ⚠ 对应 gate.py:147-160 chk_reset_style（R6） */
function chkResetStyle(src: Record<string, string>, _sdc: SdcCtx, _rule: GateRule): GateHit[] {
  const out: GateHit[] = []
  for (const [f, t] of Object.entries(src)) {
    let a = 0
    let s = 0
    for (const b of alwaysBlocks(t)) {
      if (!b.sens.includes('posedge')) continue
      const m = /if\s*\(\s*!?\s*(\w*rst\w*)\s*\)/.exec(b.body)
      if (!m) continue
      const rst = m[1]
      if (new RegExp('(negedge|posedge)\\s+' + pyEscape(rst)).test(b.sens)) a += 1
      else s += 1
    }
    if (a && s) {
      out.push({
        file: f,
        line: 0,
        msg: `复位风格不一致：${a} 个异步复位块 ＋ ${s} 个同步复位块`,
        snippet: '',
      })
    }
  }
  return out
}

/** ⚠ 对应 gate.py:162-173 chk_naming（R7） */
function chkNaming(src: Record<string, string>, _sdc: SdcCtx, rule: GateRule): GateHit[] {
  const pfxRaw = rule.params?.clock_prefix
  const pfx = typeof pfxRaw === 'string' ? pfxRaw : 'clk'
  const out: GateHit[] = []
  const seen = new Set<string>()
  for (const [f, t] of Object.entries(src)) {
    for (const b of alwaysBlocks(t)) {
      for (const m of b.sens.matchAll(/posedge\s+(\w+)/g)) {
        const c = m[1]
        if (!c.startsWith(pfx)) {
          const k = f + '\u0000' + c // Python 的 (f, c) 元组
          if (!seen.has(k)) {
            seen.add(k)
            out.push({ file: f, line: 0, msg: `时钟名 '${c}' 不以 '${pfx}' 开头（命名规范）`, snippet: '' })
          }
        }
      }
    }
  }
  return out
}

/** ⚠ 对应 gate.py:175-181 _width：选择子位宽（多位选择时 Python 抛 ValueError，这里同样抛） */
function widthOf(sel: string): number | null {
  const s = sel.replace(/^[\[\]]+/, '').replace(/[\[\]]+$/, '') // Python sel.strip('[]')
  if (s.includes(':')) {
    const parts = s.split(':')
    if (parts.length !== 2) throw new Error('too many values to unpack (expected 2)')
    const x = pyIntOrNull(parts[0])
    const y = pyIntOrNull(parts[1])
    if (x === null || y === null) return null
    return Math.abs(x - y) + 1
  }
  return 1
}

/** ⚠ 对应 gate.py:183-194 chk_width_mismatch（R8） */
function chkWidthMismatch(src: Record<string, string>, _sdc: SdcCtx, _rule: GateRule): GateHit[] {
  const out: GateHit[] = []
  for (const [f, t] of Object.entries(src)) {
    pySplitLines(t).forEach((line, idx) => {
      const i = idx + 1
      const m = /assign\s+(\w+)\s*(\[[^\]]+\])?\s*=\s*([^;]+);/.exec(line)
      if (!m || !m[2]) return
      const rsel = /\[([^\]]+)\]/.exec(m[3])
      if (!rsel) return
      const a = widthOf(m[2])
      const b = widthOf(rsel[1])
      if (a && b && a !== b) {
        out.push({
          file: f,
          line: i,
          msg: `位宽不一致：左 ${a} 位 ≠ 右 ${b} 位（可能被静默截断/扩展）`,
          snippet: pyHead(line.trim(), 110),
        })
      }
    })
  }
  return out
}

/** ⚠ 对应 gate.py:196-205 chk_multi_driver（R9） */
function chkMultiDriver(src: Record<string, string>, _sdc: SdcCtx, _rule: GateRule): GateHit[] {
  const out: GateHit[] = []
  for (const [f, t] of Object.entries(src)) {
    const drv = writeSites(t)
    for (const [sig, sites] of drv) {
      const nAlways = sites.alwaysIdx.size
      if (nAlways > 1 || (nAlways > 0 && sites.hasAssign)) {
        const nSites = nAlways + (sites.hasAssign ? 1 : 0) // len(sites)
        out.push({
          file: f,
          line: 0,
          msg: `多驱动：${sig} 被 ${nSites} 处赋值（多 always 或 always+assign 混用）`,
          snippet: '',
        })
      }
    }
  }
  return out.slice(0, 30)
}

/** ⚠ 对应 gate.py:207-213 chk_dead_signal（R10） */
function chkDeadSignal(src: Record<string, string>, _sdc: SdcCtx, _rule: GateRule): GateHit[] {
  const out: GateHit[] = []
  for (const [f, t] of Object.entries(src)) {
    for (const n of new Set(declNames(t))) {
      if (findAll(t, new RegExp('\\b' + pyEscape(n) + '\\b', 'g')).length <= 1) {
        out.push({ file: f, line: 0, msg: `死信号：${n} 声明后未被使用`, snippet: '' })
      }
    }
  }
  return out.slice(0, 30)
}

/** ⚠ 对应 gate.py:215-223 chk_blocking_in_seq（R11） */
function chkBlockingInSeq(src: Record<string, string>, _sdc: SdcCtx, _rule: GateRule): GateHit[] {
  const out: GateHit[] = []
  for (const [f, t] of Object.entries(src)) {
    for (const b of alwaysBlocks(t)) {
      if (!b.sens.includes('posedge')) continue
      for (const [sig, op] of assignOps(b.body)) {
        if (op === '=') {
          out.push({ file: f, line: 0, msg: `时序块内使用阻塞赋值：${sig} = ...（时序块应用 <=）`, snippet: '' })
        }
      }
    }
  }
  return out.slice(0, 20)
}

/** ⚠ 对应 gate.py:225-232 chk_nonblocking_in_comb（R12） */
function chkNonblockingInComb(src: Record<string, string>, _sdc: SdcCtx, _rule: GateRule): GateHit[] {
  const out: GateHit[] = []
  for (const [f, t] of Object.entries(src)) {
    for (const b of alwaysBlocks(t)) {
      if (b.sens.trim() !== '*') continue
      if (/\w+\s*<=/.test(b.body)) {
        out.push({ file: f, line: lineOf(t, b.pos), msg: '组合块内使用非阻塞赋值（风格建议用 =）', snippet: '' })
      }
    }
  }
  return out
}

/** ⚠ 对应 gate.py:234-243 chk_if_chain_depth（R13） */
function chkIfChainDepth(src: Record<string, string>, _sdc: SdcCtx, rule: GateRule): GateHit[] {
  const limRaw = rule.params?.max_branches
  const lim = typeof limRaw === 'number' ? limRaw : 4
  const out: GateHit[] = []
  for (const [f, t] of Object.entries(src)) {
    for (const b of alwaysBlocks(t)) {
      const n = findAll(b.body, /\belse\s+if\b/g).length + (/\bif\b/.test(b.body) ? 1 : 0)
      if (n > lim) {
        out.push({
          file: f,
          line: lineOf(t, b.pos),
          msg: `if/else-if 链 ${n} 级 > ${lim}（建议 case 或打拍）`,
          snippet: '',
        })
      }
    }
  }
  return out
}

/** ⚠ 对应 gate.py:245-251 chk_clock_gating（R14） */
function chkClockGating(src: Record<string, string>, _sdc: SdcCtx, _rule: GateRule): GateHit[] {
  const out: GateHit[] = []
  for (const [f, t] of Object.entries(src)) {
    pySplitLines(t).forEach((line, idx) => {
      const i = idx + 1
      if (/\b\w*clk\w*\s*&(?!&)|\band\s*\(\s*\w*clk|\bclk\w*\s*&&/i.test(line)) {
        out.push({ file: f, line: i, msg: '疑似门控时钟（建议用时钟使能 CE，而非门控）', snippet: pyHead(line.trim(), 110) })
      }
    })
  }
  return out.slice(0, 20)
}

/** ⚠ 对应 gate.py:253-263 chk_module_integrity（R15） */
function chkModuleIntegrity(src: Record<string, string>, _sdc: SdcCtx, _rule: GateRule): GateHit[] {
  const out: GateHit[] = []
  for (const [f, t] of Object.entries(src)) {
    const mods = Array.from(t.matchAll(/\bmodule\s+(\w+)/g), (m) => m[1])
    const ends = findAll(t, /\bendmodule\b/g).length
    if (mods.length !== ends) {
      out.push({ file: f, line: 0, msg: `module/endmodule 不配对（${mods.length} vs ${ends}）`, snippet: '' })
    }
    const base = pyBaseName(f).split('.').slice(0, -1).join('.') || pyBaseName(f) // Python rsplit('.', 1)[0]
    if (mods.length === 1 && mods[0] !== base) {
      out.push({ file: f, line: 0, msg: `模块名 ${mods[0]} 与文件名 ${base} 不一致`, snippet: '' })
    }
  }
  return out
}

/** ⚠ 对应 gate.py:265-272 CHECKERS（按 kind 派发） */
const CHECKERS: Record<string, Checker> = {
  expr_depth: chkExprDepth,
  cdc_sync: chkCdcSync,
  comb_loop: chkCombLoop,
  latch_risk: chkLatchRisk,
  sdc_coverage: chkSdcCoverage,
  reset_style: chkResetStyle,
  naming: chkNaming,
  width_mismatch: chkWidthMismatch,
  multi_driver: chkMultiDriver,
  dead_signal: chkDeadSignal,
  blocking_in_seq: chkBlockingInSeq,
  nonblocking_in_comb: chkNonblockingInComb,
  if_chain_depth: chkIfChainDepth,
  clock_gating: chkClockGating,
  module_integrity: chkModuleIntegrity,
}

/**
 * 主入口：
 * ⚠ 对应 gate.py:274-293 evaluate + gate.py:303-306 main 里的 ok/json 组装
 * files = {「工程内相对路径」: 源码}；sdc = SDC 文本（可选，缺失时 R5 skipped=true）。
 * 与 Python 一致：键名以 .sdc 结尾的文件不进 src；`strict` 时告警也让 ok=false。
 */
export function evaluateGate(input: {
  files: Record<string, string>
  sdc?: string
  only?: string[]
  strict?: boolean
  /** 逐条规则的开关与阈值覆盖（R38） */
  ruleOverrides?: Record<string, { enabled?: boolean; params?: Record<string, number | string> }>
}): GateReport {
  const { files, sdc, only, strict } = input

  let rules: ReadonlyArray<GateRule> = GATE_RULES
  /**
   * 规则覆盖（2026-10-01，R38）：用户可在增强模块设置里逐条开关 + 调阈值。
   * `{ R1: { enabled: false } }` / `{ R1: { params: { max_ops: 10 } } }`
   */
  const overrides = input.ruleOverrides ?? {}
  rules = rules
    .filter((r) => overrides[r.id]?.enabled !== false)
    .map((r) => (overrides[r.id]?.params
      ? { ...r, params: { ...(r.params ?? {}), ...overrides[r.id]!.params } }
      : r))
  const onlyText = (only ?? []).join(',')
  if (onlyText) {
    // Python: keep = {x.strip().upper() for x in only.split(',')}
    const keep = new Set(onlyText.split(',').map((x) => x.trim().toUpperCase()))
    rules = rules.filter((r) => keep.has(r.id.toUpperCase()))
  }

  const sdcKeys = Object.keys(files).filter((p) => p.endsWith('.sdc'))
  const ctx: SdcCtx = { text: sdc ?? null, path: sdcKeys.length ? sdcKeys[0] : '(sdc)' }

  const src: Record<string, string> = {}
  for (const [p, text] of Object.entries(files)) {
    if (p.endsWith('.sdc')) continue
    src[p] = stripComments(text)
  }

  const results: GateRuleResult[] = []
  let nerr = 0
  let nwarn = 0
  for (const rule of rules) {
    const fn = CHECKERS[rule.kind]
    if (!fn) continue
    const hits = fn(src, ctx, rule)
    const skipped = hits.length > 0 && hits[0].file === '(sdc)' && hits[0].msg.includes('跳过')
    results.push({ id: rule.id, title: rule.title, severity: rule.severity, hits, skipped })
    if (hits.length && !skipped) {
      if (rule.severity === 'error') nerr += hits.length
      else nwarn += hits.length
    }
  }

  const ok = nerr === 0 && (nwarn === 0 || !strict)
  return { ok, errors: nerr, warns: nwarn, results }
}
