// 工程索引 + 实例化树构建（含递归/循环截断）

import type { InstanceNode, ModuleInfo } from './types'
import { detectLanguage } from './types'
import { parseVerilog } from './parser/verilog'
import { parseVhdl } from './parser/vhdl'

export interface Project {
  /** moduleName → 定义列表（同名模块可能在多文件定义） */
  moduleIndex: Map<string, ModuleInfo[]>
  /** 顶层实例树根（顶层模块包装为伪实例节点） */
  roots: InstanceNode[]
  /** 所有模块定义平铺 */
  allModules: ModuleInfo[]
  /** pathId → 节点 */
  nodeByPath: Map<string, InstanceNode>
  /** file → 该文件定义模块对应的所有实例节点 */
  nodesByFile: Map<string, InstanceNode[]>
  /** 子节点 pathId → 父节点 */
  parentOf: Map<string, InstanceNode>
}

export function parseProject(files: Record<string, string>): ModuleInfo[] {
  const all: ModuleInfo[] = []
  for (const [file, src] of Object.entries(files)) {
    const lang = detectLanguage(file)
    if (!lang) continue
    const mods = lang === 'vhdl' ? parseVhdl(src, file) : parseVerilog(src, file, lang)
    for (const m of mods) for (const inst of m.instances) inst.parentModule = m.moduleName
    all.push(...mods)
  }
  return all
}

export function buildProject(files: Record<string, string>): Project {
  const allModules = parseProject(files)
  const moduleIndex = new Map<string, ModuleInfo[]>()
  for (const m of allModules) {
    const list = moduleIndex.get(m.moduleName) ?? []
    list.push(m)
    moduleIndex.set(m.moduleName, list)
  }

  // 被实例化过的模块（moduleName 级；同名多定义时取第一个有实例匹配的）
  const instantiated = new Set<string>()
  for (const m of allModules) for (const i of m.instances) instantiated.add(i.moduleName)
  const tops = allModules.filter(m => !instantiated.has(m.moduleName))

  const nodeByPath = new Map<string, InstanceNode>()
  const nodesByFile = new Map<string, InstanceNode[]>()
  const parentOf = new Map<string, InstanceNode>()

  const lookup = (moduleName: string, refFile?: string): ModuleInfo | undefined => {
    const defs = moduleIndex.get(moduleName)
    if (!defs || defs.length === 0) return undefined
    // 优先同文件定义
    return defs.find(d => d.file === refFile) ?? defs[0]
  }

  const registerNode = (node: InstanceNode, parent?: InstanceNode) => {
    nodeByPath.set(node.pathId, node)
    if (parent) parentOf.set(node.pathId, parent)
    const list = nodesByFile.get(node.file) ?? []
    list.push(node)
    nodesByFile.set(node.file, list)
  }

  const buildNode = (
    instanceName: string,
    moduleName: string,
    file: string,
    lineRange: [number, number],
    parentPath: string,
    ancestors: string[],
    portConnections: InstanceNode['portConnections'],
    parent?: InstanceNode,
    generatePath?: InstanceNode['generatePath'],
  ): InstanceNode => {
    // pathId 必须在整棵树内唯一：同名实例很常见——generate 互斥分支里重复例化
    // （如 `if (A) engine … i_matrix_mult_fp (…); else ACX_… i_matrix_mult_fp (…);`）、
    // 参数化陷阱模块的 `dummy` 等。若直接拼接同样名字，多个节点会共用同一 pathId，
    // 导致 nodeByPath/parentOf 互相覆盖、展开集合串味，跟随视图里会把别的分支的
    // 节点也“拎”出来（表现为节点悬在框外）。
    const basePath = parentPath ? `${parentPath}/${instanceName}` : instanceName
    let pathId = basePath
    if (nodeByPath.has(pathId)) {
      let n = 2
      while (nodeByPath.has(`${basePath}~${n}`)) n++
      pathId = `${basePath}~${n}`
    }
    const node: InstanceNode = {
      pathId, instanceName, moduleName, file, lineRange,
      children: [], portConnections, generatePath,
    }
    registerNode(node, parent)

    if (ancestors.includes(moduleName)) {
      node.recursive = true
      return node
    }
    const def = lookup(moduleName, file)
    if (!def) {
      node.blackbox = true
      return node
    }
    // 节点显示信息以真实定义为准（顶层伪实例尤其需要）
    node.file = def.file
    node.lineRange = def.lineRange
    const nextAncestors = [...ancestors, moduleName]
    for (const inst of def.instances) {
      node.children.push(
        buildNode(inst.instanceName, inst.moduleName, def.file, inst.lineRange,
          pathId, nextAncestors, inst.portConnections, node,
          inst.generatePath && inst.generatePath.length > 0 ? inst.generatePath : undefined)
      )
    }
    return node
  }

  const roots: InstanceNode[] = []
  for (const top of tops) {
    roots.push(buildNode(top.moduleName, top.moduleName, top.file, top.lineRange, '', [], [], undefined))
  }

  return { moduleIndex, roots, allModules, nodeByPath, nodesByFile, parentOf }
}

/** 合并语义的"展开到路径"（修 17：只追加，不重置用户已有状态） */
export function expandPathTo(expanded: Set<string>, pathId: string): Set<string> {
  const next = new Set(expanded)
  const parts = pathId.split('/')
  for (let i = 1; i < parts.length; i++) next.add(parts.slice(0, i).join('/'))
  return next
}
