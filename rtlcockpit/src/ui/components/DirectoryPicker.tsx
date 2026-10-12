// “打开工程文件夹”对话框：浏览本地目录、直接输入路径、确认选择。
// 数据来自中间件的 fs/browse（dev 形态）或宿主端的同名路由（插件形态）。
//
// 点击语义（2026-10-12 用户最终口径，判据在 core/dirPicker.ts）：
//   · **单击目录行 = 点选**（高亮，不跳入）；
//   · **双击目录行 = 跳入**该子目录（浏览，不选定）；
//   · 「上级 / 跳转」= 换地方看 → 清掉选中，提交目标落回当前目录；
//   · **选定只有一个入口**：右下角「选择此文件夹」按钮（提交 选中优先，否则当前目录）。

import { useEffect, useState } from 'react'
import { API_BASE } from '../../core/apiBase'
import { applyDirRowGesture, pickerCommitTarget } from '../../core/dirPicker'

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

/** 把 `dir/name` 拼成绝对路径（去掉重复斜杠；根目录不留下 `//`） */
function joinPath(dir: string, name: string): string {
  return `${dir.replace(/\/+$/, '')}/${name}`
}

export default function DirectoryPicker(p: Props) {
  // 当前所在目录与路径输入框
  const [current, setCurrent] = useState<string>(p.initialPath ?? '')
  const [manualPath, setManualPath] = useState<string>(p.initialPath ?? '')
  const [data, setData] = useState<BrowseResult | null>(null)
  const [loading, setLoading] = useState(false)
  /** 被**点选**的目录行（绝对路径）；只由单击设置，进入/上级/跳转/打开时清空 */
  const [selected, setSelected] = useState<string | null>(null)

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

  /** 换地方看（上级/跳转/首次打开）：清掉选中，避免"在别的目录里还高亮着某个行" */
  const goTo = (dir: string) => {
    setSelected(null)
    void browse(dir)
  }

  useEffect(() => { void browse(p.initialPath ?? '') }, [])

  /**
   * 目录行手势的唯一入口：单击点选、双击跳入（判据在 core/dirPicker.ts）。
   *
   * 为什么不再需要"连点护栏"：单击不再换列表，双击的事件序列（click→click→dblclick）
   * 只是"选中 → 再选中 → 进入一次"，本身就没有穿透/误入的可能。
   */
  const onRowGesture = (gesture: 'click' | 'dblclick', name: string) => {
    const abs = joinPath(current, name)
    const out = applyDirRowGesture({ selected }, gesture, abs)
    setSelected(out.selected)
    if (out.enter !== null) void browse(out.enter)
  }

  const goManual = () => {
    if (manualPath.trim()) goTo(manualPath.trim())
  }

  const target = pickerCommitTarget(selected, current)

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
                  onClick={() => data && goTo(data.parent)}>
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
            <button key={d} data-testid="dirpicker-row"
                    data-selected={selected === joinPath(current, d) ? 'true' : 'false'}
                    className={'dirpicker-row' + (selected === joinPath(current, d) ? ' selected' : '')}
                    /* 单击＝点选（不跳入）；双击＝跳入；**选定只走右下角按钮**（用户口径 2026-10-12） */
                    onClick={() => onRowGesture('click', d)}
                    onDoubleClick={() => onRowGesture('dblclick', d)}>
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
          {/* 把"按钮会提交哪个目录"明写出来：选中优先，否则当前目录（不许让用户猜） */}
          <span className="dirpicker-target" data-testid="dirpicker-target" title={target}>
            将选择：{target || '（未选）'}
          </span>
          <button className="mini-btn" onClick={p.onCancel}>取消</button>
          <button className="mini-btn primary" data-testid="dirpicker-commit" disabled={!target}
                  onClick={() => { if (target) p.onPick(target) }}>
            选择此文件夹
          </button>
        </div>
      </div>
    </div>
  )
}
