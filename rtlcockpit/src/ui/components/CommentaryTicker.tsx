// 吐槽弹幕区（v1.3 §二：4-5 行滚动、悬停暂停、左边框分级、可收起，修 18；
// [展开历史]：搜索/筛选/导出）
// 2026-09-26 布局调整：由顶部通栏改为停靠右侧列上部（右上方），不再占用整行横向空间。

import { useMemo, useState } from 'react'
import type { CommentaryRecord, TriggerType } from '../../core/commentary'
import type { CockpitConfig } from '../../core/config'

const TONE_CLASS: Record<string, string> = {
  green: 'tone-green', yellow: 'tone-yellow', red: 'tone-red', gray: 'tone-gray',
}
const TRIGGER_NAME: Record<TriggerType, string> = {
  timer: '定时', milestone: '里程碑', progress: '进展', behind: '落后', manual: '手动',
}

interface Props {
  records: CommentaryRecord[]
  cfg: CockpitConfig['commentary']
  collapsed: boolean
  onToggleCollapsed: () => void
  onManual: () => void
}

export default function CommentaryTicker(p: Props) {
  const [showHistory, setShowHistory] = useState(false)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<TriggerType | 'all'>('all')

  const visible = useMemo(() => p.records.slice(-p.cfg.tickerLines), [p.records, p.cfg.tickerLines])

  const historyFiltered = useMemo(() => {
    return [...p.records].reverse().filter(r => {
      if (filter !== 'all' && r.trigger !== filter) return false
      if (search && !r.text.includes(search)) return false
      return true
    })
  }, [p.records, search, filter])

  const exportHistory = () => {
    const text = historyFiltered
      .map(r => `[${new Date(r.at).toLocaleString()}][${TRIGGER_NAME[r.trigger]}] ${r.text}`)
      .join('\n')
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = 'rtlcockpit-commentary.txt'
    a.click()
    URL.revokeObjectURL(a.href)
  }

  if (p.collapsed) {
    const last = p.records[p.records.length - 1]
    return (
      <div className="ticker collapsed">
        <span className={last ? `ticker-line ${TONE_CLASS[last.tone]}` : 'ticker-line'}>
          {last ? last.text : '💬 吐槽区（已收起）'}
        </span>
        <span className="spacer" />
        <button className="mini-btn" onClick={p.onManual}>来一句</button>
        <button className="mini-btn" onClick={p.onToggleCollapsed}>展开弹幕</button>
      </div>
    )
  }

  return (
    <div className="ticker">
      <div className="ticker-lines" style={{ height: p.cfg.tickerLines * 22 + 8 }}
           data-hover-pause={p.cfg.hoverPause}>
        {visible.length === 0 && <div className="ticker-line tone-gray">💬 吐槽弹幕区 —— 等本 AI 酝酿一下……</div>}
        {visible.map(r => (
          <div key={r.id} className={`ticker-line ${TONE_CLASS[r.tone]}`}
               title={`${TRIGGER_NAME[r.trigger]} · ${new Date(r.at).toLocaleString()}`}
               onClick={() => navigator.clipboard?.writeText(r.text).catch(() => {})}>
            {r.text}
          </div>
        ))}
      </div>
      <div className="ticker-actions">
        <button className="mini-btn" onClick={p.onManual}>来一句</button>
        <button className="mini-btn" onClick={() => setShowHistory(v => !v)}>
          {showHistory ? '收起' : '展开历史'}
        </button>
        <button className="mini-btn" onClick={p.onToggleCollapsed}>收起弹幕</button>
      </div>
      {showHistory && (
        <div className="ticker-history">
          <div className="history-toolbar">
            <input placeholder="搜索关键字…" value={search} onChange={e => setSearch(e.target.value)} />
            <select value={filter} onChange={e => setFilter(e.target.value as TriggerType | 'all')}>
              <option value="all">全部类型</option>
              {Object.entries(TRIGGER_NAME).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
            <button className="mini-btn" onClick={exportHistory}>导出</button>
          </div>
          <div className="history-list">
            {historyFiltered.map(r => (
              <div key={r.id} className={`ticker-line ${TONE_CLASS[r.tone]}`}>
                <span className="history-meta">
                  [{new Date(r.at).toLocaleString()}][{TRIGGER_NAME[r.trigger]}]
                </span>
                {r.text}
              </div>
            ))}
            {historyFiltered.length === 0 && <div className="ticker-line tone-gray">无匹配记录</div>}
          </div>
        </div>
      )}
    </div>
  )
}
