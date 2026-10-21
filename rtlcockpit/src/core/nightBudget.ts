// 夜间任务的**预算熔断**（纯 TS：无 Node / 无 DOM、无副作用、只看数字）
//
// 为什么是纯函数：熔断判据必须能被断言直接钉住。夜里没人看着，
// "预算超了却继续跑"和"预算没超却提前退出"都是事故，所以判据要**可复现**：
// 同样的 (开始时间, 现在, 预算, 已用 token) 永远得到同一个结论。
//
// 口径（诚实标注，不夸大）：
//   · 墙钟：从 run 开始算，超 `wallClockMinutes` → 判 `exceeded-time`，执行器**杀子进程**并停止后续步骤；
//   · token：用"粗估或会话上报值"，超 `maxTokens` → 判 `exceeded-tokens`；
//   · 两者任一达到 80% → `warn`（提醒，但不拦）。
//
// ⚠ 局限（写进报告，不许省略）：token 是**事后判定** —— 它拦得住"后续步骤"，
// 拦不住"已经发生的模型调用"（客户端无法取消宿主里已提交的调用）。

/** 预算（模板里给默认值，命令行可覆盖） */
export interface NightBudget {
  wallClockMinutes: number
  maxTokens: number
}

export type NightBudgetVerdict = 'ok' | 'warn' | 'exceeded-time' | 'exceeded-tokens' | 'exceeded-all'

export interface NightBudgetInput {
  /** run 开始的墙钟毫秒 */
  startedAtMs: number
  /** 判定的墙钟毫秒（执行器传 Date.now()，断言传固定值） */
  nowMs: number
  budget: NightBudget
  /** 已用 token（粗估或上报值） */
  tokensUsed: number
}

export interface NightBudgetResult {
  verdict: NightBudgetVerdict
  /** true = 必须停手（执行器据此停止后续步骤并杀子进程） */
  stop: boolean
  timeUsedMs: number
  timeLimitMs: number
  /** 0..1+（超了会 >1；保留两位小数便于报告与断言） */
  timeRatio: number
  tokenRatio: number
  reason: string
  /** 报告里的一行（含分子分母，不写"接近上限"这种含糊话） */
  line: string
}

/** 到达这个比例就告警（不拦） */
export const NIGHT_BUDGET_WARN_RATIO = 0.8

function ratio(used: number, limit: number): number {
  if (!Number.isFinite(limit) || limit <= 0) return 0
  const r = used / limit
  return Math.round(r * 100) / 100
}

function mmss(ms: number): string {
  const safe = Math.max(0, Math.round(ms / 1000))
  const m = Math.floor(safe / 60)
  const s = safe % 60
  return `${m}m${String(s).padStart(2, '0')}s`
}

/**
 * 判定预算。
 *
 * 优先级：先看 token（模型调用一旦超了就收不回来），再看墙钟；
 * 两者都超 → `exceeded-all`（报告里要写清是哪两条一起超的）。
 */
export function evaluateNightBudget(input: NightBudgetInput): NightBudgetResult {
  const timeLimitMs = Math.max(0, input.budget.wallClockMinutes) * 60_000
  const timeUsedMs = Math.max(0, input.nowMs - input.startedAtMs)
  const tokensUsed = Math.max(0, input.tokensUsed)
  const timeRatio = ratio(timeUsedMs, timeLimitMs)
  const tokenRatio = ratio(tokensUsed, input.budget.maxTokens)

  const timeOver = timeLimitMs > 0 && timeUsedMs >= timeLimitMs
  const tokenOver = input.budget.maxTokens > 0 && tokensUsed >= input.budget.maxTokens

  let verdict: NightBudgetVerdict
  let reason: string
  if (timeOver && tokenOver) {
    verdict = 'exceeded-all'
    reason = `墙钟 ${mmss(timeUsedMs)} ≥ ${mmss(timeLimitMs)} 且 token ${tokensUsed} ≥ ${input.budget.maxTokens}`
  } else if (tokenOver) {
    verdict = 'exceeded-tokens'
    reason = `token ${tokensUsed} ≥ 上限 ${input.budget.maxTokens}`
  } else if (timeOver) {
    verdict = 'exceeded-time'
    reason = `墙钟 ${mmss(timeUsedMs)} ≥ 上限 ${mmss(timeLimitMs)}`
  } else if (timeRatio >= NIGHT_BUDGET_WARN_RATIO || tokenRatio >= NIGHT_BUDGET_WARN_RATIO) {
    verdict = 'warn'
    reason = `接近上限（墙钟 ${Math.round(timeRatio * 100)}% · token ${Math.round(tokenRatio * 100)}%）`
  } else {
    verdict = 'ok'
    reason = '在预算内'
  }

  const stop = verdict === 'exceeded-time' || verdict === 'exceeded-tokens' || verdict === 'exceeded-all'
  const mark = stop ? '🛑' : verdict === 'warn' ? '⚠️' : '✅'
  const line = `${mark} 预算：墙钟 ${mmss(timeUsedMs)} / ${mmss(timeLimitMs)}（${Math.round(timeRatio * 100)}%）· `
    + `token ${tokensUsed} / ${input.budget.maxTokens}（${Math.round(tokenRatio * 100)}%）— ${reason}`

  return { verdict, stop, timeUsedMs, timeLimitMs, timeRatio, tokenRatio, reason, line }
}

/** 报告用的预算片段（含熔断时"为什么停"的整句） */
export function formatBudgetSection(result: NightBudgetResult, stopReason?: string): string {
  const lines = [result.line]
  if (result.stop) {
    lines.push('', `熔断原因：${stopReason && stopReason !== '' ? stopReason : result.reason}`)
    lines.push('（熔断 = 停止后续步骤并杀掉超时的子进程；已经发生的模型调用收不回来，见报告「本次没证明什么」）')
  }
  return lines.join('\n')
}
