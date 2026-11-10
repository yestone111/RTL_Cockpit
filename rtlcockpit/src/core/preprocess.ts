// 条件编译预处理器（2026-10-16，R50；用户要求"define 筛选"）
//
// 背景：在此之前引擎是**"两边都算"**的 —— `parser/verilog.ts` 只把 `` `ifdef/`else/`endif ``
// 这类指令行整行抹掉，两个分支的代码都进模型。于是框图/信号流看到的是各分支的**并集**，
// 用户看到的"结构不对"就是这个原因。
//
// 这里做三件事（全部纯逻辑、可冒烟）：
//   ① **求值** `` `ifdef/`ifndef/`elsif/`else/`endif ``（含嵌套）与 `` `define/`undef ``；
//   ② 把**被禁用**的行按"空白"输出（**行数不变** → 行号、写回定位、snippet 全部不受影响），
//      并给出被禁用行区间供编辑器画灰；
//   ③ 给 UI 提供"工程里有哪些条件名 / 哪些宏在哪儿定义 / 每处影响多少行"的清单。
//
// 诚实边界（写进代码也写进测试记录）：
//   · 宏表按**文件级**作用域处理（`` `define `` 在文件内向后生效）—— 真实工程里 `` `define ``
//     常写在被 include 的 .svh 里、跨文件生效；本仓的工程模型本来就是"逐文件解析 + include 跟随"，
//     跨文件宏泄漏**不做**模拟（要做需要先定编译顺序，属于下一步）。
//   · 不配对（缺 `` `endif `` / 多 `` `endif `` / `` `else `` 后又 `` `elsif ``）**如实报进 errors**，
//     不猜用户意图；报错时该文件仍按"能确定的按确定、不确定的按启用"处理并在 UI 上标出。
//   · `defined(...)` 这类表达式级用法、`if` 内宏展开**不支持**（不假装支持）。

/** 宏集合：出现即"已定义"；值为空串表示裸 `` `define NAME `` */
export type DefineSet = Record<string, string>

export interface FileCondition {
  /** 条件名（`` `else `` 沿用本块的条件名） */
  name: string
  /** 指令所在行（1 基） */
  line: number
  kind: 'ifdef' | 'ifndef' | 'elsif' | 'else'
  /** 该分支体是否生效 */
  taken: boolean
  /** 分支体行范围（1 基闭区间；空分支时 start > end） */
  bodyStart: number
  bodyEnd: number
}

export interface PreprocessResult {
  /** 禁用行按空白后的文本：**行数与原文件一致** */
  text: string
  /** 被禁用的行区间（1 基闭区间，已合并；含被禁用分支的指令行） */
  disabled: [number, number][]
  /** 每个条件块的每个分支 */
  conditions: FileCondition[]
  /** 本文件 `` `define `` 到的宏（文件内 `` `undef `` 抵消后的最终态） */
  defined: DefineSet
  /** 本文件判断过的宏名（按出现顺序去重） */
  uses: string[]
  /** 不配对等结构问题（如实报，不猜） */
  errors: string[]
}

const DIR_RE = /^[ \t]*`([A-Za-z_][A-Za-z0-9_$]*)(.*)$/

/** 去掉指令行尾的注释（`` `ifdef X // 说明 `` ） */
function stripLineComment(s: string): string {
  const i = s.indexOf('//')
  return i >= 0 ? s.slice(0, i) : s
}

interface Frame {
  name: string
  kind: 'ifdef' | 'ifndef'
  startLine: number
  /** 外层是否生效（父层全开销） */
  parentActive: boolean
  /** 本块已经有一支被选中 */
  taken: boolean
  /** 当前这一支是否生效 */
  active: boolean
  /** 当前分支体起始行 */
  bodyStart: number
  /** 当前分支的指令行 */
  headLine: number
  seenElse: boolean
  /** conditions 里的下标（每个分支一条） */
  condIndex: number
}

/**
 * 求值一个文件的 `` `ifdef `` 结构。
 *
 * `defines` 是**传入的命令行/工程级宏**；文件内 `` `define `` 在其上叠加（不改动入参）。
 */
export function applyDefines(src: string, defines: DefineSet = {}): PreprocessResult {
  const lines = src.split('\n')
  const out = lines.slice()
  const disabledLines: number[] = []
  const conditions: FileCondition[] = []
  const errors: string[] = []
  const macros: DefineSet = { ...defines }
  const uses: string[] = []
  const stack: Frame[] = []
  /** 当前是否处于生效代码里（栈上每层都 active） */
  const allActive = (): boolean => stack.every(f => f.active)

  const markDisabled = (i: number): void => { disabledLines.push(i + 1) }

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1
    const raw = lines[i]
    const m = DIR_RE.exec(stripLineComment(raw))
    const directive = m?.[1]
    const rest = (m?.[2] ?? '').trim()
    const name = rest.split(/\s+/)[0] ?? ''

    // 先判断"这一行是否落在被禁用区域"：父层不生效，或本层当前分支不生效
    const inDisabled = (): boolean => !allActive()

    switch (directive) {
      case 'ifdef':
      case 'ifndef': {
        if (!name) errors.push(`第 ${lineNo} 行：\`${directive} 缺少宏名`)
        const parentActive = allActive()
        const defined = Object.prototype.hasOwnProperty.call(macros, name)
        const active = parentActive && (directive === 'ifdef' ? defined : !defined)
        const condIndex = conditions.length
        conditions.push({
          name, line: lineNo, kind: directive, taken: active, bodyStart: lineNo + 1, bodyEnd: lineNo,
        })
        stack.push({
          name, kind: directive, startLine: lineNo, parentActive, taken: active, active,
          bodyStart: lineNo + 1, headLine: lineNo, seenElse: false, condIndex,
        })
        if (name && !uses.includes(name)) uses.push(name)
        if (!parentActive) markDisabled(i)
        out[i] = ''
        continue
      }
      case 'elsif': {
        const f = stack[stack.length - 1]
        if (!f) { errors.push(`第 ${lineNo} 行：\`elsif 没有配对的 \`ifdef/\`ifndef`); break }
        if (f.seenElse) errors.push(`第 ${lineNo} 行：\`else 之后又出现 \`elsif`)
        conditions[f.condIndex].bodyEnd = lineNo - 1
        const defined = Object.prototype.hasOwnProperty.call(macros, name)
        const active = f.parentActive && !f.taken && defined
        if (active) f.taken = true
        const condIndex = conditions.length
        conditions.push({
          name, line: lineNo, kind: 'elsif', taken: active, bodyStart: lineNo + 1, bodyEnd: lineNo,
        })
        f.active = active
        f.headLine = lineNo
        f.bodyStart = lineNo + 1
        f.condIndex = condIndex
        if (name && !uses.includes(name)) uses.push(name)
        if (!f.parentActive) markDisabled(i)
        out[i] = ''
        continue
      }
      case 'else': {
        const f = stack[stack.length - 1]
        if (!f) { errors.push(`第 ${lineNo} 行：\`else 没有配对的 \`ifdef/\`ifndef`); break }
        if (f.seenElse) errors.push(`第 ${lineNo} 行：重复的 \`else`)
        conditions[f.condIndex].bodyEnd = lineNo - 1
        const active = f.parentActive && !f.taken
        if (active) f.taken = true
        const condIndex = conditions.length
        conditions.push({
          name: f.name, line: lineNo, kind: 'else', taken: active, bodyStart: lineNo + 1, bodyEnd: lineNo,
        })
        f.active = active
        f.seenElse = true
        f.headLine = lineNo
        f.bodyStart = lineNo + 1
        f.condIndex = condIndex
        if (!f.parentActive) markDisabled(i)
        out[i] = ''
        continue
      }
      case 'endif': {
        const f = stack.pop()
        if (!f) { errors.push(`第 ${lineNo} 行：多余的 \`endif`); break }
        conditions[f.condIndex].bodyEnd = lineNo - 1
        if (!f.parentActive) markDisabled(i)
        out[i] = ''
        continue
      }
      case 'define': {
        if (inDisabled()) { markDisabled(i); out[i] = ''; continue }
        const val = rest.slice(name.length).trim()
        if (name) macros[name] = val === '' ? '' : val
        out[i] = ''
        continue
      }
      case 'undef': {
        if (inDisabled()) { markDisabled(i); out[i] = ''; continue }
        if (name) delete macros[name]
        out[i] = ''
        continue
      }
      default:
        break
    }

    // 普通代码行：不在生效区就置空（保留行号）
    if (inDisabled()) {
      markDisabled(i)
      out[i] = ''
    }
  }

  for (const f of stack) {
    conditions[f.condIndex].bodyEnd = lines.length
    errors.push(`第 ${f.startLine} 行的 \`${f.kind} ${f.name} 没有配对的 \`endif`)
  }

  return {
    text: out.join('\n'),
    disabled: mergeRanges(disabledLines),
    conditions,
    defined: macros,
    uses,
    errors,
  }
}

/** 行号数组 → 合并后的闭区间（输入可乱序） */
export function mergeRanges(lines: number[]): [number, number][] {
  if (lines.length === 0) return []
  const sorted = [...new Set(lines)].sort((a, b) => a - b)
  const out: [number, number][] = []
  let start = sorted[0]
  let prev = sorted[0]
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === prev + 1) { prev = sorted[i]; continue }
    out.push([start, prev])
    start = sorted[i]
    prev = sorted[i]
  }
  out.push([start, prev])
  return out
}

/** 行号是否落在某个禁用区间里（编辑器画灰 / 断言都用它） */
export function isDisabled(ranges: readonly [number, number][], line: number): boolean {
  for (const [a, b] of ranges) {
    if (line < a) return false
    if (line <= b) return true
  }
  return false
}

/** 一个宏在工程里的全貌（给弹层用） */
export interface MacroInfo {
  name: string
  /** 工程里 `` `define `` 的位置（多处取第一处） */
  definedAt: { file: string; line: number; value: string } | null
  /** 被 `` `ifdef/`ifndef/`elsif `` 判断的次数 */
  tests: number
  /** 判断它的文件（去重，按字典序） */
  files: string[]
}

export interface ProjectPreprocess {
  /** 每个文件：禁用行区间 */
  disabled: Record<string, [number, number][]>
  /** 每个文件：条件块分支 */
  conditions: Record<string, FileCondition[]>
  /** 宏清单（并集：工程里定义过的 + 被判断过的），按"被判断次数"降序 */
  macros: MacroInfo[]
  /** 合计 */
  totals: { disabledLines: number; affectedFiles: number; conditionBlocks: number }
  errors: string[]
}

/**
 * 整个工程的预处理视图（**不解析**，只算宏/条件/禁用区间 —— 所以可以随输入实时重算）。
 * `onlyConditional` 为 true 时，`disabled`/`conditions` 只含有条件编译的文件（弹层下栏用）。
 */
export function preprocessProject(files: Record<string, string>, defines: DefineSet = {}): ProjectPreprocess {
  const disabled: Record<string, [number, number][]> = {}
  const conditions: Record<string, FileCondition[]> = {}
  const macros = new Map<string, MacroInfo>()
  const errors: string[] = []
  let disabledLines = 0
  let conditionBlocks = 0

  const touch = (name: string): MacroInfo => {
    const cur = macros.get(name) ?? { name, definedAt: null, tests: 0, files: [] }
    macros.set(name, cur)
    return cur
  }

  for (const [file, src] of Object.entries(files)) {
    const r = applyDefines(src, defines)
    for (const e of r.errors) errors.push(`${file} ${e}`)
    if (r.disabled.length > 0) disabled[file] = r.disabled
    if (r.conditions.length > 0) conditions[file] = r.conditions
    disabledLines += r.disabled.reduce((n, [a, b]) => n + (b - a + 1), 0)
    conditionBlocks += r.conditions.filter(c => c.kind === 'ifdef' || c.kind === 'ifndef').length
    for (const u of r.uses) {
      const info = touch(u)
      // 只数**判断本身**（`ifdef/`ifndef/`elsif`）；`else 是同一判断的另一支，不能重复计数
      info.tests += r.conditions.filter(c =>
        c.name === u && (c.kind === 'ifdef' || c.kind === 'ifndef' || c.kind === 'elsif')).length
      if (!info.files.includes(file)) info.files.push(file)
    }
    // 工程里 `` `define `` 的位置（扫原文，不看生效性 —— 弹层要如实列出"哪儿定义的"）
    // ⚠ 这里**必须先 split 一次**：写进循环条件会变成 O(n²)（实测 70 文件要 2.9 秒）
    const srcLines = src.split('\n')
    for (let i = 0; i < srcLines.length; i++) {
      const m = DIR_RE.exec(stripLineComment(srcLines[i]))
      if (m?.[1] === 'define' && m[2].trim()) {
        const nm = m[2].trim().split(/\s+/)[0]
        const info = touch(nm)
        if (info.definedAt === null) info.definedAt = { file, line: i + 1, value: m[2].trim().slice(nm.length).trim() }
      }
    }
  }

  // 只有"被判断过"或"定义过"的才算候选（避免把上百个普通宏塞进弹层）
  const list = [...macros.values()].filter(m => m.tests > 0 || m.definedAt !== null)
  list.sort((a, b) => (b.tests - a.tests) || a.name.localeCompare(b.name))

  return {
    disabled,
    conditions,
    macros: list,
    totals: {
      disabledLines,
      affectedFiles: Object.keys(disabled).length,
      conditionBlocks,
    },
    errors,
  }
}

/**
 * 推断"工程默认宏集合"：把工程里 `` `define `` 且**没有**在 `` `ifdef `` 里被判断的宏视为默认开启？
 * 不做这种猜测 —— 默认集合一律**由调用方给定**（filelist 的 +define+ 或用户上次的选择）。
 * 这里只提供"工程里定义过哪些宏"，供弹层做预设与"按工程默认"的候选。
 */
export function projectDefinedMacros(files: Record<string, string>): { name: string; file: string; line: number; value: string }[] {
  const out: { name: string; file: string; line: number; value: string }[] = []
  for (const [file, src] of Object.entries(files)) {
    const lines = src.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const m = DIR_RE.exec(stripLineComment(lines[i]))
      if (m?.[1] === 'define' && m[2].trim()) {
        const nm = m[2].trim().split(/\s+/)[0]
        out.push({ name: nm, file, line: i + 1, value: m[2].trim().slice(nm.length).trim() })
      }
    }
  }
  return out
}
