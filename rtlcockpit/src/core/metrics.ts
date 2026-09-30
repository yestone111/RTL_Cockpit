// 工程度量（v1.5 修 6：模块定义为单位，总量建议值需用户确认）

import type { Project } from './project'

export interface ModuleMetric {
  moduleName: string
  file: string
  lines: number
  ports: number
  instanceCount: number   // 该模块被实例化的次数（参考值）
  todos: number
  done: boolean           // v1 简化：无 TODO/FIXME 即视为完成
}

export interface ProjectMetrics {
  modules: ModuleMetric[]
  totalModules: number
  doneModules: number
  totalInstances: number
  totalLines: number
  /** 启发式总量建议值（须用户确认后才作分母，修 6） */
  suggestedTotalModules: number
}

export function computeMetrics(project: Project, files: Record<string, string>): ProjectMetrics {
  const instCount = new Map<string, number>()
  for (const m of project.allModules)
    for (const i of m.instances) instCount.set(i.moduleName, (instCount.get(i.moduleName) ?? 0) + 1)

  // 同名模块只按第一个定义统计（模块定义为单位，避免多实例重复计数）
  const seen = new Set<string>()
  const modules: ModuleMetric[] = []
  for (const m of project.allModules) {
    if (seen.has(m.moduleName)) continue
    seen.add(m.moduleName)
    const src = files[m.file] ?? ''
    const lines = src.split('\n').slice(m.lineRange[0] - 1, m.lineRange[1])
    const todos = lines.filter(l => /TODO|FIXME/i.test(l)).length
    modules.push({
      moduleName: m.moduleName,
      file: m.file,
      lines: m.lineRange[1] - m.lineRange[0] + 1,
      ports: m.ports.length,
      instanceCount: instCount.get(m.moduleName) ?? 0,
      todos,
      done: todos === 0,
    })
  }

  const doneModules = modules.filter(m => m.done).length
  return {
    modules,
    totalModules: modules.length,
    doneModules,
    totalInstances: project.allModules.reduce((s, m) => s + m.instances.length, 0),
    totalLines: modules.reduce((s, m) => s + m.lines, 0),
    suggestedTotalModules: Math.max(modules.length, Math.ceil(modules.length * 1.5)),
  }
}
