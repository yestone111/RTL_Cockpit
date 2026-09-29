// 文件结构树（最左侧，Vibe Coding 左边）
// 目录展开/折叠状态按工程持久化；默认仅显示 RTL 文件，可切换显示全部。

import { useEffect, useMemo, useState } from 'react'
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

  const [expanded, setExpanded] = useState<Set<string> | null>(
    () => loadExpanded(p.projectRoot, tree),
  )

  // 路径变化（目录扫描完成）且尚未初始化时，默认展开全部目录
  useEffect(() => {
    setExpanded(prev => prev ?? loadExpanded(p.projectRoot, tree))
  }, [tree, p.projectRoot])

  // 持久化展开状态
  useEffect(() => {
    if (expanded) {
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
        <span className={p.live ? 'explorer-live' : 'explorer-live offline'}
              title={p.live ? '真实目录扫描' : '中间件不可用，使用 manifest 回退'}>
          {p.live ? '🟢' : '⚪'}
        </span>
      </div>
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
          ? <div className="explorer-empty">未发现 RTL 文件</div>
          : renderNodes(tree, 0)}
      </div>
    </div>
  )
}
