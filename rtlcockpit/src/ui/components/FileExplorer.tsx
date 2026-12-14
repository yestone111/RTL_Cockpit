// 文件结构树（最左侧，Vibe Coding 左边）
// 目录展开/折叠状态按工程持久化；默认仅显示 RTL 文件，可切换显示全部。

import { useEffect, useMemo, useRef, useState } from 'react'
import type { FileTreeNode } from '../../core/fileTree'
import { buildFileTree, filterTreePaths, walkTree } from '../../core/fileTree'

interface Props {
  paths: string[]
  live: boolean
  projectRoot: string
  activeFile: string
  onOpenFile: (path: string) => void
  /** 打开“选择工程文件夹”对话框 */
  onOpenFolderPicker: () => void
  /** 打开「远程 SSH」浏览面板（只读、不解析，R73） */
  onOpenRemote: () => void
  /** `include 跟随结果（2026-10-01）：载入了哪些工程外文件、哪些 include 没找到 */
  includeReport?: { loaded: string[]; unresolved: { from: string; target: string }[] }
  /** 首次文件树扫描尚未返回：显示"扫描中"而不是"未发现 RTL 文件" */
  scanning?: boolean
}

function expandedKey(projectRoot: string): string {
  return `rtlcockpit.explorer-expanded:${projectRoot}`
}

function loadExpanded(projectRoot: string, tree: FileTreeNode[]): Set<string> | null {
  try {
    const raw = localStorage.getItem(expandedKey(projectRoot))
    if (raw != null) return new Set(JSON.parse(raw) as string[])
  } catch { /* ignore */ }
  // 首次加载：默认展开全部目录
  const all = new Set<string>()
  walkTree(tree, n => { if (n.isDir) all.add(n.path) })
  return all
}

export default function FileExplorer(p: Props) {
  const [showAll, setShowAll] = useState(false)
  const filtered = useMemo(
    () => filterTreePaths(p.paths, showAll),
    [p.paths, showAll],
  )
  const tree = useMemo(() => buildFileTree(filtered), [filtered])

  /**
   * 展开状态（2026-10-01 修）：以前挂载时 `loadExpanded(projectRoot, tree)` 里的 tree **还是空的**，
   * 于是拿到的是一个**非 null 的空集合** → 下面那个"prev ?? …"的初始化 effect 永远不生效
   * → "首次默认展开全部目录"在真实工程上从未生效（13 个目录全折叠，只看得见根目录的 13 个文件）。
   * 更糟的是持久化会把空集合写进 localStorage，**下次也不再展开**。
   *
   * 现在用"有没有**存过**展开状态"作为判据：没存过 → 等非空树到位后展开全部，并只在初始化完成后才落盘。
   */
  const hasSaved = (): boolean => localStorage.getItem(expandedKey(p.projectRoot)) != null
  const expandInitRef = useRef(hasSaved())
  const [expanded, setExpanded] = useState<Set<string> | null>(
    () => (hasSaved() ? loadExpanded(p.projectRoot, tree) : new Set()),
  )

  // 工程根变化：重置（存过就用存的；没存过先空着，等树到位再展开）
  useEffect(() => {
    expandInitRef.current = hasSaved()
    setExpanded(expandInitRef.current ? loadExpanded(p.projectRoot, tree) : new Set())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.projectRoot])

  // 首次拿到非空树、且没有存过展开状态 → 默认展开全部目录
  useEffect(() => {
    if (expandInitRef.current || tree.length === 0) return
    expandInitRef.current = true
    const all = new Set<string>()
    walkTree(tree, n => { if (n.isDir) all.add(n.path) })
    setExpanded(all)
  }, [tree])

  // 持久化展开状态（初始化未完成不落盘，避免把"空"当成用户偏好存下来）
  useEffect(() => {
    if (expanded && expandInitRef.current) {
      localStorage.setItem(expandedKey(p.projectRoot), JSON.stringify([...expanded]))
    }
  }, [expanded, p.projectRoot])

  const toggleDir = (path: string) => {
    setExpanded(prev => {
      const next = new Set(prev ?? [])
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const collapseAll = () => setExpanded(new Set())

  const renderNodes = (nodes: FileTreeNode[], depth: number): React.ReactNode => {
    return nodes.map(n => {
      const pad = 8 + depth * 14
      if (n.isDir) {
        const open = expanded?.has(n.path) ?? false
        return (
          <div key={n.path}>
            <div className="explorer-row dir" style={{ paddingLeft: pad }}
                 onClick={() => toggleDir(n.path)}>
              <span className="explorer-chevron">{open ? '▼' : '▶'}</span>
              <span className="explorer-icon">{open ? '📂' : '📁'}</span>
              <span className="explorer-name">{n.name}</span>
            </div>
            {open && n.children && renderNodes(n.children, depth + 1)}
          </div>
        )
      }
      const active = n.path === p.activeFile
      return (
        <div key={n.path}
             className={`explorer-row file${active ? ' active' : ''}`}
             style={{ paddingLeft: pad + 16 }}
             onClick={() => p.onOpenFile(n.path)}
             title={n.path}>
          <span className="explorer-icon">📄</span>
          <span className="explorer-name">{n.name}</span>
        </div>
      )
    })
  }

  return (
    <div className="file-explorer">
      <div className="explorer-header">
        <button className="open-folder-btn" title="打开/切换工程文件夹"
                onClick={p.onOpenFolderPicker}>
          📂 打开
        </button>
        <button className="mini-btn" data-testid="open-remote" onClick={p.onOpenRemote}
                title="浏览远程服务器上的代码（SSH 只读；不解析 —— 要看框图/信号链路需先把目录拉回本地）">
          🖥 远程
        </button>
        <span className={p.live ? 'explorer-live' : 'explorer-live offline'}
              title={p.live ? '真实目录扫描' : '中间件不可用，使用 manifest 回退'}>
          {p.live ? '🟢' : '⚪'}
        </span>
      </div>
      {p.includeReport && (p.includeReport.loaded.length > 0 || p.includeReport.unresolved.length > 0) && (
        <div className="explorer-include"
             title={[
               p.includeReport.loaded.length > 0
                 ? `已跟随 \`include 载入 ${p.includeReport.loaded.length} 个工程外文件：\n` +
                   p.includeReport.loaded.slice(0, 12).join('\n') +
                   (p.includeReport.loaded.length > 12 ? `\n…还有 ${p.includeReport.loaded.length - 12} 个` : '')
                 : '未跟随任何 include 载入文件',
               p.includeReport.unresolved.length > 0
                 ? `\n\n以下 ${p.includeReport.unresolved.length} 个 \`include 在磁盘上找不到` +
                   '（通常来自未安装的工具链），其中定义的模块只能显示为黑盒：\n' +
                   [...new Set(p.includeReport.unresolved.map(u => u.target))].slice(0, 12).join('\n')
                 : '',
             ].filter(Boolean).join('')}>
          🔗 include
          {p.includeReport.loaded.length > 0 && <b> 已载入 {p.includeReport.loaded.length}</b>}
          {p.includeReport.unresolved.length > 0 && (
            <span className="explorer-include-miss"> 未找到 {p.includeReport.unresolved.length}</span>
          )}
        </div>
      )}
      {p.includeReport && p.includeReport.loaded.length > 0 && (
        <div className="explorer-include-files"
             title="这些文件在工程根之外，是靠 `include 跟随进来的；点一下即可打开查看">
          {p.includeReport.loaded.map(f => (
            <button key={f} className={`explorer-include-file${f === p.activeFile ? ' active' : ''}`}
                    onClick={() => p.onOpenFile(f)}>
              <span className="explorer-icon">🔗</span>
              <span className="explorer-name">{f}</span>
            </button>
          ))}
        </div>
      )}
      <div className="explorer-toolbar">
        <label title="显示全部文件（默认仅 RTL）">
          <input type="checkbox" checked={showAll}
                 onChange={e => setShowAll(e.target.checked)} />
          全部
        </label>
        <span className="spacer" />
        <button className="code-mini" onClick={collapseAll}>全折叠</button>
      </div>
      <div className="explorer-tree">
        {tree.length === 0
          ? <div className="explorer-empty">{p.scanning ? '正在扫描工程文件…' : '未发现 RTL 文件'}</div>
          : renderNodes(tree, 0)}
      </div>
    </div>
  )
}
