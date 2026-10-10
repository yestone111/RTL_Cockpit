// 文件树核心（纯 TS，无 UI / 无宿主依赖）
//
// 数据来源：
//   - 独立 Web 形态：Vite 中间件 /api/workspace/tree 列出真实目录结构（2026-09-26）
//   - DSH 形态（6c）：宿主按真实 workspace 目录列出，同一组件无需改动
// 点击树中文件：打开到 Monaco 编辑器；初始工程文件仍以 manifest.json 为准构建框图，
// 树只是导航入口（打开未加载的文件时按需读入）。

export interface FileTreeNode {
  /** 显示名（单级名称） */
  name: string
  /** 相对工程根的 POSIX 路径，如 rtl/adder.v */
  path: string
  /** 是否目录 */
  isDir: boolean
  children?: FileTreeNode[]
}

/** RTL 相关扩展名（文件树默认仅显示这些） */
export const RTL_EXTENSIONS = ['.v', '.sv', '.svh', '.vh', '.vhd', '.vhdl', '.vho']

/** 默认不展示的生成/无关目录名（中间件也会跳过，这里做双保险） */
export const IGNORED_DIRS = [
  'node_modules', '.git', 'dist', '.rtlcockpit-out', 'vobj', '.rtlcockpit',
  // EDA 工具链综合临时目录：Achronix ACE 的 syntmp 里会残留几十个
  // vhdlsyn*_top_wrapper.vhd（同名 wrapper_for_top，甚至来自别的旧设计），
  // 既污染模块层次概览又会把用户真实顶层挤成"非根节点"。
  'syntmp',
]

export function isRtlFile(path: string): boolean {
  const lower = path.toLowerCase()
  return RTL_EXTENSIONS.some(ext => lower.endsWith(ext))
}

/** 是否为应忽略路径中的文件 */
export function isIgnoredPath(path: string): boolean {
  const parts = path.split('/')
  return parts.some(p => IGNORED_DIRS.includes(p))
}

/**
 * 从相对路径列表构建目录树。
 * 同名目录自动合并，空目录保留。
 */
export function buildFileTree(paths: string[]): FileTreeNode[] {
  interface MutableNode extends FileTreeNode { childrenMap: Map<string, MutableNode> }

  const root: MutableNode = {
    name: '', path: '', isDir: true, children: [], childrenMap: new Map(),
  }

  for (const rawPath of paths) {
    const p = rawPath.replace(/^\.\//, '').replace(/\/+$/, '')
    if (!p) continue
    const parts = p.split('/').filter(Boolean)
    let cur = root
    const acc: string[] = []
    parts.forEach((part, idx) => {
      acc.push(part)
      const isLast = idx === parts.length - 1
      let next = cur.childrenMap.get(part)
      if (!next) {
        next = {
          name: part,
          path: acc.join('/'),
          isDir: !isLast,
          children: [],
          childrenMap: new Map(),
        }
        cur.childrenMap.set(part, next)
        cur.children!.push(next)
      } else if (isLast) {
        next.isDir = false
      }
      cur = next
    })
  }

  return sortTree(root.children ?? [])
}

/** 目录在前、文件在后，各自按名称不区分大小写排序 */
export function sortTree(nodes: FileTreeNode[]): FileTreeNode[] {
  nodes.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  })
  for (const n of nodes) if (n.children) sortTree(n.children)
  return nodes
}

/** 按当前过滤条件筛选路径（默认仅 RTL 文件且忽略生成目录） */
export function filterTreePaths(paths: string[], showAll: boolean): string[] {
  return paths.filter(p => {
    if (isIgnoredPath(p)) return false
    if (showAll) return true
    return isRtlFile(p)
  })
}

/** 遍历树节点（深度优先） */
export function walkTree(nodes: FileTreeNode[], fn: (n: FileTreeNode) => void): void {
  for (const n of nodes) {
    fn(n)
    if (n.children) walkTree(n.children, fn)
  }
}
