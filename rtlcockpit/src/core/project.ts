// 工程索引 + 实例化树构建（含递归/循环截断）

import type { GenerateFrame, InstanceNode, ModuleInfo } from './types'
import { detectLanguage } from './types'
import { parseVerilog } from './parser/verilog'
import { parseVhdl } from './parser/vhdl'
import { evalExpr } from './exprEval'
import { bindParams, type BoundParams } from './params'
import { applyDefines, type DefineSet } from './preprocess'

/** 构建工程时的选项（2026-10-16 新增 define 筛选） */
export interface BuildOptions {
  /** 条件编译宏集合：`` `ifdef `` 按它求值，被禁用的分支不进模型 */
  defines?: DefineSet
}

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

export function parseProject(files: Record<string, string>, opts: BuildOptions = {}): ModuleInfo[] {
  const all: ModuleInfo[] = []
  const defines = opts.defines ?? {}
  for (const [file, src] of Object.entries(files)) {
    const lang = detectLanguage(file)
    if (!lang) continue
    // 条件编译：先把被禁用分支置空（**行数不变**，行号/写回定位不受影响）。
    // ⚠ 空宏集合也要走预处理 —— "一个宏都不定义"是最常用的配置（所有 `ifdef 都关），
    //    早期版本在这里加了 `keys.length > 0` 的捷径，导致空集合退化成"两边都算"的旧口径（已修）。
    const text = applyDefines(src, defines).text
    const mods = lang === 'vhdl' ? parseVhdl(text, file) : parseVerilog(text, file, lang)
    for (const m of mods) for (const inst of m.instances) inst.parentModule = m.moduleName
    all.push(...mods)
  }
  return all
}

export function buildProject(files: Record<string, string>, opts: BuildOptions = {}): Project {
  const allModules = parseProject(files, opts)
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

  /**
   * 求 generate 帧的有效循环组数：bound 表达式在**当前模块实例**的参数作用域求值。
   * 帧对象必须按节点克隆——同一模块定义被多个实例复用时不能共享帧（否则串值）。
   */
  const resolveFrames = (
    frames: GenerateFrame[] | undefined,
    scope: BoundParams,
  ): GenerateFrame[] | undefined => {
    if (!frames || frames.length === 0) return undefined
    return frames.map(f => f.bound === undefined ? f : {
      ...f,
      count: evalExpr(f.bound, scope),
    })
  }

  const buildNode = (
    instanceName: string,
    moduleName: string,
    file: string,
    lineRange: [number, number],
    parentPath: string,
    ancestors: string[],
    portConnections: InstanceNode['portConnections'],
    scope: BoundParams,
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
    /**
     * ⚠ 登记（nodesByFile）必须发生在 `node.file` **定稿之后**（2026-10-01，R27）。
     *
     * 原来是在这里先登记（此时 file 还是"例化所在文件"），随后下面才 `node.file = def.file`
     * 改成"定义所在文件" —— 于是 `nodesByFile` 变成**陈旧索引**：
     * `i_ep_act_ingress` 被登记在 `ep/ep_fpga_top.sv` 下，而它的 `file` 是 `ep/ep_act_ingress.sv`。
     * 信号流向按 `flowMod.file` 查不到作用域 → 点信号退化成"只画一个模块框、不显示全链路"。
     * 两个消费方（`App` 的时钟域查找、`DiagramPanel` 的作用域查找）要的都是**定义文件**语义。
     */
    if (ancestors.includes(moduleName)) {
      node.recursive = true
      registerNode(node, parent)
      return node
    }
    const def = lookup(moduleName, file)
    if (!def) {
      node.blackbox = true
      registerNode(node, parent)
      return node
    }
    // 节点显示信息以真实定义为准（顶层伪实例尤其需要）
    node.file = def.file
    node.lineRange = def.lineRange
    registerNode(node, parent)
    const nextAncestors = [...ancestors, moduleName]
    for (const inst of def.instances) {
      const childDef = lookup(inst.moduleName, def.file)
      // 子模块参数在"父作用域 + 本实例 #() 覆盖"下绑定；黑盒无子定义时给空作用域
      const childScope = childDef ? bindParams(childDef, inst, scope) : new Map<string, number>()
      node.children.push(
        buildNode(inst.instanceName, inst.moduleName, def.file, inst.lineRange,
          pathId, nextAncestors, inst.portConnections, childScope, node,
          resolveFrames(inst.generatePath, scope))
      )
    }
    return node
  }

  const roots: InstanceNode[] = []
  for (const top of tops) {
    // 顶层：默认参数即实际值（无父、无覆盖）
    const rootScope = bindParams(top, undefined, new Map<string, number>())
    roots.push(buildNode(top.moduleName, top.moduleName, top.file, top.lineRange,
      '', [], [], rootScope, undefined, undefined))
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
