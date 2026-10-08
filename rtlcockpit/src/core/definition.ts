// 编辑器内"跳转到定义"（2026-10-01，R30）
//
// 用户问："编辑器内部关键字能否实现跳转？比如 include 后面的模块、例化的 module"。
//
// 支持三类（都由本文件的纯函数解析，UI 只负责取词与跳转）：
//   ① **例化的模块名**：`child u_child (...)` 里的 `child` → 跳到 `child.v` 里 `module child` 那一行；
//   ② **`include 的文件名**：`` `include "ffn_params.svh" `` → 跳到已载入的那个文件；
//   ③ **信号名**：跳到该信号在本模块内的声明行（`SignalDef.line`）。
//
// 之所以自己做而不注册 Monaco 的 DefinitionProvider：Monaco 的"打开目标"走它的 model service，
// 而本仓的 model 是**按需创建**的（没打开的文件的 model 还不存在）—— 会跳到一个空编辑器。
// 这里返回"目标文件的哪一行"，交给 App 已有的跳转通路（openFile + reveal）执行，行为与框图跳转一致。

import type { Project } from './project'
import type { ModuleInfo } from './types'
import { buildSignalIndex } from './signalIndex'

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

/** 一个文件里最多画多少条链接线索（超出则只留结构性线索，避免满屏下划线） */
export const MAX_LINKS = 200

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

  // ③ 信号名 → 声明行
  if (mod && src) {
    const sig = buildSignalIndex(mod, src).signals.find(s => s.name === token)
    if (sig) out.push({ file, line: sig.line, label: `信号 ${token}` })
  }
  return out
}

/** 一行提示（编辑器里告诉用户怎么用） */
export const DEFINITION_HINT = 'F12 或 Ctrl/Cmd+点击：跳到例化模块 / `include 文件 / 信号声明'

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
 * 含三类（与 `resolveDefinitionAt` 一致）：
 *   · 例化语句里的**模块名**与**实例名**；
 *   · `` `include `` 的目标文件名；
 *   · 信号的**声明处**（不在每个使用处都画下划线，避免整篇都是线）。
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

  /**
   * ③ 信号的**使用处**（2026-10-01，R32：**声明处不画线**）。
   *
   * 用户反馈："某些定义语句本身被加上了下划线。这个没必要" —— 声明行本身就是跳转目标，
   * 在那儿画线等于"点了原地不动"，纯噪声。所以只给使用处画线，工具提示写明声明在第几行。
   *
   * 两个护栏：同名出现在别的词里不算（整词匹配）；链接总数有上限 —— 超大文件里
   * 满屏下划线比没有线索更糟，超过上限就**只保留结构性线索**（例化 / include）。
   */
  const sigLinks: DefinitionLink[] = []
  const seen = new Set<string>()
  for (const mod of mods) {
    for (const s of buildSignalIndex(mod, src).signals) {
      const re = new RegExp(`\\b${s.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g')
      for (let i = 0; i < lines.length; i++) {
        if (i + 1 === s.line) continue                       // 声明行不画线
        re.lastIndex = 0
        let m: RegExpExecArray | null
        while ((m = re.exec(lines[i]))) {
          const key = `${i + 1}:${m.index + 1}`
          if (seen.has(key)) continue
          seen.add(key)
          sigLinks.push({
            startLine: i + 1, startColumn: m.index + 1, endLine: i + 1, endColumn: m.index + 1 + s.name.length,
            tooltip: `Ctrl+点击 / F12：${s.name} 的声明在第 ${s.line} 行`,
            file: q.file, line: s.line,
          })
        }
      }
    }
  }
  // 上限：结构性线索（例化/include）永远保留，信号使用处超量则整体不画
  if (out.length + sigLinks.length <= MAX_LINKS) out.push(...sigLinks)
  return out
}
