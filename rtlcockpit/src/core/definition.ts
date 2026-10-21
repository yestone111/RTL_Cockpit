// 编辑器内"跳转到定义"（2026-10-01，R30）
//
// 用户问："编辑器内部关键字能否实现跳转？比如 include 后面的模块、例化的 module"。
//
// 只支持**两类**（都由本文件的纯函数解析，UI 只负责取词与跳转）：
//   ① **例化的模块名**：`child u_child (...)` 里的 `child`（或其实例名）→ 跳到 `child.v` 里
//      `module child` 那一行；
//   ② **`include 的文件名**：`` `include "ffn_params.svh" `` → 跳到已载入的那个文件。
//
//   ③ **声明在 `` `include `` 进来的文件里的信号**（2026-10-16 用户要求，见 R48/R49 之后的补充）：
//      典型场景是"端口表整个被 include"的工程（Certara/ioring 风格）——
//      顶层 `` `include "../ioring/xxx_user_design_port_list.svh" `` 里写着
//      `input wire [3:0] pci_express_x16_status_flr_pf_active,`，本文件里只是引用它。
//      这类信号给下划线 + 跳转（跳到那个 .svh 的声明行）。
//
// ⚠ **同文件声明的信号仍然不参与**（2026-10-01，R33）：用户明确要求"就 include 和例化的 module 带就可以了"。
// 当年把**所有**信号都纳入，结果 `ep_rt_dispatch.sv` 里满屏端口/变量都带下划线且可跳 —— 噪声太大。
// 所以这里只开"跨文件（include）声明"这一档：噪声上界 = 本文件里真正来自被包含文件的那些名字。
//
// 之所以自己做而不注册 Monaco 的 DefinitionProvider：Monaco 的"打开目标"走它的 model service，
// 而本仓的 model 是**按需创建**的（没打开的文件的 model 还不存在）—— 会跳到一个空编辑器。
// 这里返回"目标文件的哪一行"，交给 App 已有的跳转通路（openFile + reveal）执行，行为与框图跳转一致。

import type { Project } from './project'
import type { ModuleInfo } from './types'

export interface DefinitionTarget {
  /** 工程内文件路径 */
  file: string
  /** 1 基行号 */
  line: number
  /** 给用户看的说明（如 "module child" / "include ffn_params.svh" / "信号 w_x"） */
  label: string
}

export interface DefinitionQuery {
  project: Project | null
  files: Record<string, string>
  /** 光标所在文件（工程内路径） */
  file: string
  /** 光标所在行（1 基） */
  line: number
  /** 光标处的词（编辑器取词后传入；空串表示没取到词） */
  token: string
}

const INCLUDE_LINE_RE = /^\s*`include\s+"([^"]+)"|^\s*`include\s+<([^>]+)>/


/** 目标文件名 → 已载入文件里的匹配（先精确/后缀匹配，再退化到同名不同目录） */
function findIncludedFile(target: string, files: Record<string, string>): string[] {
  const norm = target.replace(/\\/g, '/').replace(/^\.\//, '')
  const keys = Object.keys(files)
  const exact: string[] = []
  const suffix: string[] = []
  const byBase: string[] = []
  const base = norm.slice(norm.lastIndexOf('/') + 1)
  for (const k of keys) {
    if (k === norm) exact.push(k)
    else if (k.endsWith(`/${norm}`)) suffix.push(k)
    else if (k.slice(k.lastIndexOf('/') + 1) === base) byBase.push(k)
  }
  return [...exact, ...suffix, ...byBase]
}

/** 找到包含该行的模块定义（同一文件里可能有多个 module） */
function moduleAt(project: Project, file: string, line: number): ModuleInfo | null {
  const inFile = project.allModules.filter(m => m.file === file)
  for (const m of inFile) {
    if (line >= m.lineRange[0] && line <= m.lineRange[1]) return m
  }
  return inFile[0] ?? null
}

/**
 * 解析"光标处的词跳到哪"。返回空数组表示没有可跳的目标（调用方保持原地不动）。
 *
 * 顺序：include（行内特征最明确）→ 例化模块 → 信号。
 */
export function resolveDefinitionAt(q: DefinitionQuery): DefinitionTarget[] {
  const { project, files, file, line, token } = q
  if (!token || token.length < 1) return []
  const out: DefinitionTarget[] = []
  const src = files[file] ?? ''
  const lineText = src.split('\n')[line - 1] ?? ''

  // ① `include "xxx"`：光标在这一行上就认（token 可能是文件名的一部分）
  const inc = INCLUDE_LINE_RE.exec(lineText)
  if (inc) {
    const target = (inc[1] ?? inc[2] ?? '').trim()
    if (target && (token === target || target.includes(token) || token.includes(target.replace(/\.[^.]+$/, '')))) {
      for (const f of findIncludedFile(target, files)) {
        out.push({ file: f, line: 1, label: `include ${target}` })
      }
      if (out.length > 0) return out
    }
  }

  if (!project) return out

  // ② 例化的模块名：先看本行/本模块里有没有同名例化
  const mod = moduleAt(project, file, line)
  if (mod) {
    const hit = mod.instances.find(i =>
      i.moduleName === token
      && (line >= i.lineRange[0] && line <= i.lineRange[1] || lineText.includes(token)))
      ?? mod.instances.find(i => i.moduleName === token)
      ?? mod.instances.find(i => i.instanceName === token
        && line >= i.lineRange[0] && line <= i.lineRange[1])
    if (hit) {
      const defs = project.moduleIndex.get(hit.moduleName) ?? []
      // 同文件定义优先（RTL 里同名模块跨文件重复定义并不罕见）
      const ordered = [...defs].sort((a, b) =>
        (a.file === file ? 0 : 1) - (b.file === file ? 0 : 1) || a.lineRange[0] - b.lineRange[0])
      for (const d of ordered) {
        out.push({ file: d.file, line: d.lineRange[0], label: `module ${d.moduleName}` })
      }
      if (out.length > 0) return out
    }
  }

  // ③ 声明在 `include 进来的文件里的信号（2026-10-16）
  //    同文件声明的信号**仍然不参与**（R33 保持）；只有"声明在别的被包含文件里"才给跳转。
  if (!declaresLocally(file, files, token)) {
    const { decls } = includeDeclarations(file, files)
    const hits = decls.get(token) ?? []
    for (const h of hits) {
      out.push({
        file: h.file, line: h.line,
        label: `信号 ${token}（声明在 include 的 ${h.file}:${h.line}）`,
      })
    }
  }
  return out
}

/** 一行提示（编辑器里告诉用户怎么用） */
export const DEFINITION_HINT =
  'F12 或 Ctrl/Cmd+点击：跳到例化的 module / `include 的文件 / 声明在 include 文件里的信号'

/* ------------------------------------------------------------------ */
/* 视觉线索：本文件里"哪些位置可以跳"                                     */
/* ------------------------------------------------------------------ */

export interface DefinitionLink {
  /** 1 基行列（Monaco 的 Range 口径） */
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
  /** 悬停提示文案 */
  tooltip: string
  /** 目标（点击时用；与 resolveDefinitionAt 同口径） */
  file: string
  line: number
}

/** 在某一行的 `from` 之后找 word 的列号（1 基）；找不到返回 -1 */
function colOf(lineText: string, word: string, from = 0): number {
  if (!lineText || !word) return -1
  const re = new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g')
  re.lastIndex = from
  const m = re.exec(lineText)
  return m ? m.index + 1 : -1
}

/**
 * 列出**本文件里所有可以跳的位置**（给 Monaco 的 LinkProvider 用，只做视觉线索：
 * 悬停时显示下划线 + "Ctrl+点击/F12 跳到 X" 的提示；实际跳转由 F12 / Ctrl+点击执行）。
 *
 * **只含两类**（与 `resolveDefinitionAt` 一致，R33）：
 *   · 例化语句里的**模块名**与**实例名**；
 *   · `` `include `` 的目标文件名。
 * 信号一律不画线、不跳转 —— 否则大模块里满屏端口/变量都带下划线，噪声太大。
 */
export function listDefinitionLinks(q: {
  project: Project | null
  files: Record<string, string>
  file: string
}): DefinitionLink[] {
  const out: DefinitionLink[] = []
  const src = q.files[q.file] ?? ''
  if (!src) return out
  const lines = src.split('\n')

  // ① `include "..."
  for (let i = 0; i < lines.length; i++) {
    const m = INCLUDE_LINE_RE.exec(lines[i])
    if (!m) continue
    const target = (m[1] ?? m[2] ?? '').trim()
    if (!target) continue
    const start = lines[i].indexOf(target)
    if (start < 0) continue
    const hit = findIncludedFile(target, q.files)[0]
    out.push({
      startLine: i + 1, startColumn: start + 1, endLine: i + 1, endColumn: start + 1 + target.length,
      tooltip: hit ? `Ctrl+点击 / F12：跳到被包含文件 ${hit}` : `被包含文件 ${target} 未载入`,
      file: hit ?? q.file, line: 1,
    })
  }

  if (!q.project) return out
  const mods = q.project.allModules.filter(m => m.file === q.file)

  // ② 例化语句里的模块名 / 实例名
  for (const mod of mods) {
    for (const inst of mod.instances) {
      const ln = inst.lineRange[0]
      const text = lines[ln - 1] ?? ''
      if (!text) continue
      const defs = q.project.moduleIndex.get(inst.moduleName) ?? []
      const def = [...defs].sort((a, b) =>
        (a.file === q.file ? 0 : 1) - (b.file === q.file ? 0 : 1) || a.lineRange[0] - b.lineRange[0])[0]
      const modCol = colOf(text, inst.moduleName)
      if (modCol > 0) {
        out.push({
          startLine: ln, startColumn: modCol, endLine: ln, endColumn: modCol + inst.moduleName.length,
          tooltip: def ? `Ctrl+点击 / F12：跳到 module ${inst.moduleName}（${def.file}:${def.lineRange[0]}）`
            : `module ${inst.moduleName} 没有定义（黑盒）`,
          file: def?.file ?? q.file, line: def?.lineRange[0] ?? ln,
        })
      }
      const instCol = colOf(text, inst.instanceName)
      if (instCol > 0) {
        out.push({
          startLine: ln, startColumn: instCol, endLine: ln, endColumn: instCol + inst.instanceName.length,
          tooltip: def ? `Ctrl+点击 / F12：实例 ${inst.instanceName} → module ${inst.moduleName}（${def.file}:${def.lineRange[0]}）`
            : `实例 ${inst.instanceName}：module ${inst.moduleName} 没有定义`,
          file: def?.file ?? q.file, line: def?.lineRange[0] ?? ln,
        })
      }
    }
  }

  // ③ 声明在 `include 进来的文件里的信号：给下划线 + 悬停提示（2026-10-16）
  //    同文件声明的信号仍然不画线（R33 保持）；这里只画"跨文件声明"的那一档。
  const { closure, decls } = includeDeclarations(q.file, q.files)
  if (closure.length > 0 && decls.size > 0) {
    const locally = new Set(scanDeclarations(src).map(d => d.name))
    const taken = new Set(out.map(l => `${l.startLine}:${l.startColumn}`))
    const LIMIT = 3000                       // 病态工程护栏：不让界面被上万条线索拖死
    let added = 0
    const plain = blankCommentsForLinks(src).split('\n')
    for (let i = 0; i < plain.length && added < LIMIT; i++) {
      const lineText = plain[i]
      if (!lineText.trim()) continue
      if (INCLUDE_LINE_RE.test(lineText)) continue          // include 行已由 ① 处理
      for (const m of lineText.matchAll(/[A-Za-z_][A-Za-z0-9_$]*/g)) {
        const word = m[0]
        if (locally.has(word)) continue                     // 同文件声明：不画（R33）
        const hits = decls.get(word)
        if (hits === undefined || hits.length === 0) continue
        const col = m.index + 1
        if (taken.has(`${i + 1}:${col}`)) continue           // 已被例化/include 线索占用
        const first = hits[0]
        const others = hits.slice(1).map(h => `${h.file}:${h.line}`)
        out.push({
          startLine: i + 1, startColumn: col, endLine: i + 1, endColumn: col + word.length,
          tooltip: `Ctrl+点击 / F12：信号 ${word} ← 声明在 ${first.file}:${first.line}`
            + (others.length > 0 ? `（另有 ${others.length} 处：${others.slice(0, 2).join('、')}）` : ''),
          file: first.file, line: first.line,
        })
        taken.add(`${i + 1}:${col}`)
        added++
        if (added >= LIMIT) break
      }
    }
  }
  return out
}

/* ------------------------------------------------------------------ */
/* ③ 声明在 `include 进来的文件里的信号（2026-10-16）                      */
/* ------------------------------------------------------------------ */

/** 声明行的种类：方向声明 / 网表声明 / 逗号续行（端口表常常一个方向带一长串） */
export type DeclKind = 'dir' | 'net' | 'cont' | null

const DECL_DIR_RE = /\b(input|output|inout)\b/
const DECL_NET_RE = /\b(wire|reg|logic|bit|byte|shortint|int|longint|integer|time|genvar|var)\b/
const SV_KEYWORDS = new Set([
  'input', 'output', 'inout', 'wire', 'reg', 'logic', 'bit', 'byte', 'shortint', 'int', 'longint',
  'integer', 'time', 'genvar', 'var', 'signed', 'unsigned', 'parameter', 'localparam', 'typedef',
  'struct', 'packed', 'enum', 'begin', 'end', 'module', 'endmodule', 'assign', 'always', 'if', 'else',
  'case', 'endcase', 'default', 'for', 'while', 'generate', 'endgenerate', 'function', 'endfunction',
  'task', 'endtask', 'return', 'initial', 'posedge', 'negedge', 'or', 'and', 'not', 'xor', 'nand',
])

/** 一行的声明种类（注释已抹掉再判断） */
export function declKindOf(lineText: string): DeclKind {
  const t = lineText.trim()
  if (!t) return null
  if (DECL_DIR_RE.test(t)) return 'dir'
  // `wire x = a & b;` 这类"声明即赋值"也算声明行（等号右边不参与取名）
  if (DECL_NET_RE.test(t) && !/^\s*assign\b/.test(t)) return 'net'
  if (/,\s*(\/\/.*)?$/.test(t)) return 'cont'
  return null
}

/** 从一行声明里取"被声明的名字"（去掉位宽、类型、关键字、等号右边） */
function declaredNamesOn(lineText: string, kind: DeclKind): string[] {
  if (kind === null || kind === 'cont') return []
  let t = lineText
  const eq = t.indexOf('=')
  if (eq >= 0) t = t.slice(0, eq)                    // 声明即赋值：右边不是被声明的名字
  t = t.replace(/\[[^\]]*\]/g, ' ')                  // 丢掉位宽/维度
  const out: string[] = []
  for (const m of t.matchAll(/[A-Za-z_][A-Za-z0-9_$]*/g)) {
    const w = m[0]
    if (SV_KEYWORDS.has(w)) continue
    // 逗号/分号/括号之间的才算名字；这里宽松收集，调用方会再用整词匹配校验
    out.push(w)
  }
  return out
}

/**
 * 扫一个文件里**所有**被声明的信号名 → 行号（行号按调用方给的行序）。
 *
 * 只认"方向声明 / 网表声明 / 逗号续行"这三类行；`typedef struct {…}` 里的成员**不认**
 * （那属于结构体成员，跨文件引用时语义不同）—— 这条限制写在注释里，也写进测试记录。
 */
export function scanDeclarations(text: string): { name: string; line: number }[] {
  const lines = blankCommentsForLinks(text).split('\n')
  const out: { name: string; line: number }[] = []
  let blockKind: DeclKind = null
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const kind = declKindOf(raw)
    if (kind === 'dir' || kind === 'net') {
      blockKind = kind
      for (const n of declaredNamesOn(raw, kind)) out.push({ name: n, line: i + 1 })
      continue
    }
    if (blockKind !== null && (kind === 'cont' || /^[A-Za-z_][A-Za-z0-9_$]*(\s*\[[^\]]*\])?\s*,?$/.test(raw.trim()))) {
      // 端口表续行：`b, c,`，以及**最后一项**（`c` 后面没有逗号、也没有关键字）
      for (const n of declaredNamesOn(raw.replace(/,\s*$/, ''), blockKind)) out.push({ name: n, line: i + 1 })
      continue
    }
    if (raw.trim() !== '') blockKind = null     // 空行保留块，其它非声明行结束块
  }
  return out
}

/** 抹掉注释（与 core/signalIndex 的 blankComments 同口径，这里本地实现避免跨模块依赖循环） */
function blankCommentsForLinks(src: string): string {
  let out = ''
  let i = 0
  while (i < src.length) {
    if (src[i] === '/' && src[i + 1] === '/') {
      const nl = src.indexOf('\n', i)
      const end = nl < 0 ? src.length : nl
      out += ' '.repeat(end - i)
      i = end
    } else if (src[i] === '/' && src[i + 1] === '*') {
      const close = src.indexOf('*/', i + 2)
      const end = close < 0 ? src.length : close + 2
      out += src.slice(i, end).replace(/[^\n]/g, ' ')
      i = end
    } else {
      out += src[i]
      i++
    }
  }
  return out
}

/**
 * 本文件（`` `include `` 闭包）里被声明的名字 → 首个声明位置。
 *
 * 顺序 = **include 出现顺序**（用户口径：多处声明时跳最早被包含的那处），
 * 同一文件内按行号；闭包带上限（深度 8 / 文件 40）防病态工程把界面拖死。
 */
export function includeDeclarations(file: string, files: Record<string, string>):
{ closure: string[]; decls: Map<string, { file: string; line: number }[]> } {
  const closure = includeClosureOf(file, files)
  const decls = new Map<string, { file: string; line: number }[]>()
  for (const f of closure) {
    const src = files[f]
    if (src === undefined) continue
    for (const d of scanDeclarations(src)) {
      const arr = decls.get(d.name) ?? []
      if (!arr.some(x => x.file === f && x.line === d.line)) arr.push({ file: f, line: d.line })
      decls.set(d.name, arr)
    }
  }
  return { closure, decls }
}

/**
 * `` `include `` 闭包（按包含顺序，去重，不含本文件）。
 * 解析目标用已有的 `findIncludedFile`（精确 / 后缀 / 同名兜底），因此不需要工程绝对根。
 */
export function includeClosureOf(file: string, files: Record<string, string>,
  opts: { maxDepth?: number; maxFiles?: number } = {}): string[] {
  const maxDepth = opts.maxDepth ?? 8
  const maxFiles = opts.maxFiles ?? 40
  const seen = new Set<string>([file])
  const ordered: string[] = []
  const walk = (from: string, depth: number): void => {
    if (depth > maxDepth || ordered.length >= maxFiles) return
    const src = files[from]
    if (src === undefined) return
    const lines = blankCommentsForLinks(src).split('\n')
    for (const line of lines) {
      const m = INCLUDE_LINE_RE.exec(line)
      if (!m) continue
      const target = (m[1] ?? m[2] ?? '').trim()
      if (!target) continue
      const hit = findIncludedFile(target, files)[0]
      if (hit === undefined || seen.has(hit)) continue
      seen.add(hit)
      ordered.push(hit)
      walk(hit, depth + 1)
    }
  }
  walk(file, 1)
  return ordered
}

/** 本文件里是否**自己**声明了这个名字（是的话就不给 include 链接：同文件信号保持不带下划线） */
export function declaresLocally(file: string, files: Record<string, string>, token: string): boolean {
  const src = files[file]
  if (src === undefined) return false
  return scanDeclarations(src).some(d => d.name === token)
}
