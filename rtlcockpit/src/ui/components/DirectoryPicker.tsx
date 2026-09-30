// “打开工程文件夹”对话框：浏览本地目录、直接输入路径、确认选择。
// 数据来自 Vite fs-api 的 /api/fs/browse（仅本地 dev）。

import { useEffect, useState } from 'react'
import { API_BASE } from '../../core/apiBase'

interface BrowseResult {
  ok: boolean
  path: string
  parent: string
  dirs: string[]
  files: string[]
  error?: string
}

interface Props {
  initialPath?: string
  onCancel: () => void
  onPick: (absPath: string) => void
}

export default function DirectoryPicker(p: Props) {
  // 当前所在目录与路径输入框
  const [current, setCurrent] = useState<string>(p.initialPath ?? '')
  const [manualPath, setManualPath] = useState<string>(p.initialPath ?? '')
  const [data, setData] = useState<BrowseResult | null>(null)
  const [loading, setLoading] = useState(false)

  const browse = async (dir: string) => {
    setLoading(true)
    try {
      const q = dir ? `&dir=${encodeURIComponent(dir)}` : ''
      const res = await fetch(`${API_BASE}/fs/browse?${q.slice(1)}`)
      const j = await res.json() as BrowseResult
      setData(j)
      setCurrent(j.path)
      setManualPath(j.path)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void browse(p.initialPath ?? '') }, [])

  const enterDir = (name: string) => {
    void browse(`${current.replace(/\/$/, '')}/${name}`)
  }

  const goManual = () => {
    if (manualPath.trim()) void browse(manualPath.trim())
  }

  const chooseCurrent = () => {
    if (current) p.onPick(current)
  }

  return (
    <div className="dirpicker-mask" onClick={p.onCancel}>
      <div className="dirpicker" onClick={e => e.stopPropagation()}>
        <div className="dirpicker-header">
          <b>打开工程文件夹</b>
          <span className="spacer" />
          <button className="mini-btn" onClick={p.onCancel}>✕</button>
        </div>

        <div className="dirpicker-pathrow">
          <button className="mini-btn" title="上一级"
                  disabled={!data || data.path === data.parent}
                  onClick={() => data && void browse(data.parent)}>
            ⤴ 上级
          </button>
          <input
            value={manualPath}
            placeholder="粘贴或输入绝对路径，回车跳转"
            onChange={e => setManualPath(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') goManual() }}
            spellCheck={false}
          />
          <button className="mini-btn" onClick={goManual}>跳转</button>
        </div>

        <div className="dirpicker-list">
          {loading && <div className="dirpicker-hint">加载中…</div>}
          {!loading && data?.error && <div className="dirpicker-hint error">{data.error}</div>}
          {!loading && data && !data.error && data.dirs.length === 0 && (
            <div className="dirpicker-hint">该目录下没有子文件夹（仍可选择此目录）</div>
          )}
          {data?.dirs.map(d => (
            <button key={d} className="dirpicker-row" onClick={() => enterDir(d)}
                    onDoubleClick={chooseCurrent}>
              <span>📁</span>
              <span className="dirpicker-name">{d}</span>
            </button>
          ))}
        </div>

        <div className="dirpicker-footer">
          <span className="dirpicker-current" title={current}>
            {current}
          </span>
          <span className="spacer" />
          <button className="mini-btn" onClick={p.onCancel}>取消</button>
          <button className="mini-btn primary" disabled={!current}
                  onClick={chooseCurrent}>
            选择此文件夹
          </button>
        </div>
      </div>
    </div>
  )
}
