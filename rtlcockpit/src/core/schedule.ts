// 工期倒推（v1.5 修 7：第一版只做算术呈现 + 诚实标注；修 16：任务状态持久化）

export interface Milestone {
  id: string
  name: string
  date: string        // YYYY-MM-DD
  progress: number    // 0..1，由进度度量填入
}

export interface DailyTask {
  id: string          // `${date}#${seq}`
  date: string
  title: string
  status: 'pending' | 'done' | 'skipped'
}

export interface ScheduleInput {
  milestones: Milestone[]
  riskBuffer: number        // 0.25 = 25%
  excludeWeekends: boolean
  holidays: string[]        // YYYY-MM-DD
  /** 剩余工作量（模块数），来自进度度量 */
  remainingWork: number
  /** 历史速率（模块/天）；null = 无数据 → "数据不足"（修 7） */
  historicalRate: number | null
}

export interface ScheduleResult {
  deadline: string
  workdaysLeft: number
  effectiveDays: number     // 扣除风险缓冲后
  dailyRequired: number
  verdict: 'ok' | 'tight' | 'impossible' | 'no-data'
  verdictText: string
  tasks: DailyTask[]
}

export function isWorkday(date: Date, holidays: Set<string>, excludeWeekends: boolean): boolean {
  const key = date.toISOString().slice(0, 10)
  if (holidays.has(key)) return false
  if (excludeWeekends) {
    const d = date.getDay()
    if (d === 0 || d === 6) return false
  }
  return true
}

export function workdaysBetween(from: Date, to: Date, holidays: Set<string>, excludeWeekends: boolean): Date[] {
  const days: Date[] = []
  const cur = new Date(from)
  cur.setDate(cur.getDate() + 1) // 今天不算
  while (cur <= to) {
    if (isWorkday(cur, holidays, excludeWeekends)) days.push(new Date(cur))
    cur.setDate(cur.getDate() + 1)
  }
  return days
}

export function computeSchedule(input: ScheduleInput, today = new Date()): ScheduleResult | null {
  if (input.milestones.length === 0) return null
  const sorted = [...input.milestones].sort((a, b) => a.date.localeCompare(b.date))
  const deadline = sorted[sorted.length - 1].date
  const end = new Date(deadline + 'T23:59:59')
  const holidays = new Set(input.holidays)
  const days = workdaysBetween(today, end, holidays, input.excludeWeekends)
  const effectiveDays = Math.max(0, Math.floor(days.length * (1 - input.riskBuffer)))
  const dailyRequired = effectiveDays > 0 ? input.remainingWork / effectiveDays : Infinity

  let verdict: ScheduleResult['verdict']
  let verdictText: string
  if (input.historicalRate == null) {
    verdict = 'no-data'
    verdictText = '数据不足（基于粗略估计）'   // 修 7：无历史速率不给红绿判断
  } else if (dailyRequired <= input.historicalRate * 0.8) {
    verdict = 'ok'; verdictText = '✅ 合理（基于粗略估计）'
  } else if (dailyRequired <= input.historicalRate * 1.2) {
    verdict = 'tight'; verdictText = '⚠️ 偏紧（基于粗略估计）'
  } else {
    verdict = 'impossible'; verdictText = '❌ 不合理（基于粗略估计）'
  }

  // 每日任务清单：把剩余工作均匀铺到有效工作日
  const tasks: DailyTask[] = []
  const workDays = days.slice(0, effectiveDays)
  if (workDays.length > 0 && input.remainingWork > 0) {
    const perDay = input.remainingWork / workDays.length
    let acc = 0
    workDays.forEach((d, i) => {
      const prev = Math.floor(acc)
      acc += perDay
      const count = Math.floor(acc) - prev
      if (count > 0) {
        const date = d.toISOString().slice(0, 10)
        tasks.push({
          id: `${date}#${tasks.length}`,
          date,
          title: `完成 ${count} 个模块（第 ${i + 1} 天）`,
          status: 'pending',
        })
      }
    })
  }

  return {
    deadline,
    workdaysLeft: days.length,
    effectiveDays,
    dailyRequired: Number.isFinite(dailyRequired) ? Math.round(dailyRequired * 10) / 10 : 0,
    verdict,
    verdictText,
    tasks,
  }
}
