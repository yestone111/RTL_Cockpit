// 工期倒推面板（v1.3 §四：折叠一行 / 展开详细；修 7：诚实标注；修 16：任务状态持久化）

import type { ScheduleResult, DailyTask } from '../../core/schedule'
import type { CockpitConfig } from '../../core/config'

const VERDICT_CLASS: Record<string, string> = {
  ok: 'v-ok', tight: 'v-tight', impossible: 'v-bad', 'no-data': 'v-nodata',
}

interface Props {
  result: ScheduleResult | null
  cfg: CockpitConfig['schedule']
  expanded: boolean
  onToggleExpanded: () => void
  taskStatus: Record<string, 'done' | 'skipped'>
  onSetTaskStatus: (id: string, s: 'done' | 'skipped' | 'pending') => void
  milestoneProgress: Record<string, number>
  onOpenConfig: () => void
}

export default function SchedulePanel(p: Props) {
  const r = p.result

  if (!r) {
    return (
      <div className="schedule-panel">
        <span className="sched-line">
          工期: 未设置里程碑日期
          <button className="mini-btn" onClick={p.onOpenConfig}>去配置</button>
        </span>
      </div>
    )
  }

  const renderTask = (t: DailyTask) => {
    const status = p.taskStatus[t.id] ?? t.status
    return (
      <div key={t.id} className={`task-row task-${status}`}>
        <span className="task-check">{status === 'done' ? '☑' : '□'}</span>
        <span className="task-date">{t.date}</span>
        <span className="task-title">{t.title}</span>
        <button className="mini-btn" onClick={() => p.onSetTaskStatus(t.id, status === 'done' ? 'pending' : 'done')}>✓</button>
        <button className="mini-btn" onClick={() => p.onSetTaskStatus(t.id, status === 'skipped' ? 'pending' : 'skipped')}>跳过</button>
      </div>
    )
  }

  return (
    <div className="schedule-panel">
      <span className={`sched-line ${VERDICT_CLASS[r.verdict]}`}>
        工期: 截止 {r.deadline} · 剩 {r.workdaysLeft} 个工作日（有效 {r.effectiveDays}）·
        每日 {r.dailyRequired} 模块 · {r.verdictText}
        <button className="mini-btn" onClick={p.onToggleExpanded}>{p.expanded ? '收起' : '展开'}</button>
      </span>
      {p.expanded && (
        <div className="sched-detail">
          <div className="sched-section">
            <b>里程碑：</b>
            {p.cfg.milestones.map(ms => {
              const prog = p.milestoneProgress[ms.id] ?? 0
              return (
                <div key={ms.id} className="milestone-row">
                  <span className="ms-name">{ms.name}</span>
                  <span className="ms-date">{ms.date || '未定'}</span>
                  <span className="pbar-track"><span className="pbar-fill" style={{ width: `${prog * 100}%` }} /></span>
                  <span>{Math.round(prog * 100)}%<span className="est-mark">估计</span></span>
                </div>
              )
            })}
          </div>
          <div className="sched-section">
            <b>参数：</b>风险缓冲 {Math.round(p.cfg.riskBuffer * 100)}% ·
            排除周末 {p.cfg.excludeWeekends ? '是' : '否'} ·
            节假日 {p.cfg.holidays.length > 0 ? p.cfg.holidays.join(', ') : '无'} ·
            速率基准 {p.cfg.rateSource === 'manual'
              ? (p.cfg.manualRate != null ? `手动 ${p.cfg.manualRate} 模块/天` : '无历史数据（修 7）')
              : 'LLM 估算（DSH 接入后生效）'}
          </div>
          <div className="sched-section">
            <b>每日任务清单：</b>
            <div className="task-list">
              {r.tasks.length > 0 ? r.tasks.map(renderTask) : <div className="task-row">无剩余任务 🎉</div>}
            </div>
          </div>
          <div className="sched-section">
            <button className="mini-btn" onClick={() => {
              const text = r.tasks.map(t => `${t.date}  ${t.title}`).join('\n')
              const blob = new Blob([text], { type: 'text/plain;charset=utf-8' })
              const a = document.createElement('a')
              a.href = URL.createObjectURL(blob); a.download = 'daily-tasks.txt'; a.click()
              URL.revokeObjectURL(a.href)
            }}>导出清单</button>
            <button className="mini-btn" onClick={p.onOpenConfig}>调整里程碑</button>
            <button className="mini-btn" onClick={p.onToggleExpanded}>收起</button>
          </div>
        </div>
      )}
    </div>
  )
}
