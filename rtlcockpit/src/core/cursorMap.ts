// 光标行号 → 模块映射（v1.0 §3.3：Verilog 找 module/endmodule，VHDL 找 entity/architecture）

import type { ModuleInfo } from './types'
import type { Project } from './project'

export function moduleAtLine(project: Project | null, file: string, line: number): ModuleInfo | null {
  if (!project) return null
  let best: ModuleInfo | null = null
  for (const m of project.allModules) {
    if (m.file !== file) continue
    if (line >= m.lineRange[0] && line <= m.lineRange[1]) {
      if (!best || (m.lineRange[1] - m.lineRange[0]) < (best.lineRange[1] - best.lineRange[0])) best = m
    }
  }
  return best
}

/** 文件中的第一个模块定义；用于点击文件/模块页签时的确定性兜底。 */
export function firstModuleInFile(project: Project | null, file: string): ModuleInfo | null {
  if (!project) return null
  return project.allModules.find(m => m.file === file) ?? null
}

/**
 * 选择当前文件对应模块：
 * - 有明确光标行且位于模块内：按光标位置精确匹配；
 * - 点击页签、行号未知、光标落在模块外注释/空白：回退到文件内第一个模块。
 */
export function moduleForFile(
  project: Project | null,
  file: string,
  line?: number,
): ModuleInfo | null {
  if (line != null) {
    const atLine = moduleAtLine(project, file, line)
    if (atLine) return atLine
  }
  return firstModuleInFile(project, file)
}
