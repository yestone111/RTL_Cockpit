// 夜间任务**报告**（纯 TS：无 Node / 无 DOM —— 只把运行记录渲染成 markdown）
//
// 为什么要纯函数：报告是夜里唯一的"人看的东西"，它的**诚实性**必须能被断言钉住：
//   · 有失败 / 有守护违规 / 熔断过 → 结论**不许**是 ✅（"为了让报告好看"是最坏的失败模式）；
//   · 每一段（预算、守护、步骤、失败、"没证明什么"）都要**恒在**，不能因为没数据就悄悄消失；
//   · 数字全部来自 run.json 的记录，不许在渲染时"顺手美化"。

import { getNightTemplate, nightRunDirRel, type NightRunRecord, type NightRunSummary } from './night'
import { evaluateNightBudget, formatBudgetSection } from './nightBudget'
import { formatGuardSection } from './nightGuard'

/** 结论（面板与报告共用同一判据；优先级：判据失真 > 熔断 > 失败） */
export interface NightVerdict {
  icon: string
  /** 一句话结论 */
  text: string
  /** 机器可读等级（面板着色用） */
  level: 'pass' | 'warn' | 'bad'
}

/**
 * 由运行记录推出结论。
 *
 * 优先级（越靠前越严重）：
 *   ① 守护违规 → bad（**判据**被破坏，绿也白绿）
 *   ② 熔断     → bad（没跑完，结论不完整）
 *   ③ 有失败   → bad
 *   ④ 状态非 done → warn
 *   ⑤ 否则     → pass
 */
export function nightVerdict(run: NightRunRecord): NightVerdict {
  if (run.guardViolations.length > 0) {
    return { icon: '❌', text: `守护清单被破坏（${run.guardViolations.length} 处）——本次结论不可信`, level: 'bad' }
  }
  if (run.stopReason !== '') {
    return { icon: '🛑', text: `预算熔断：${run.stopReason}`, level: 'bad' }
  }
  if (run.failures.length > 0) {
    return { icon: '❌', text: `有 ${run.failures.length} 项失败（见「失败与原因」）`, level: 'bad' }
  }
  const skipped = run.steps.filter(s => s.status === 'skip')
  if (skipped.length > 0) {
    // 跳过 ≠ 通过：整份报告的价值就在"说清哪一步没真跑"
    return {
      icon: '⚠️',
      text: `有 ${skipped.length} 步被跳过（${skipped.map(s => s.name).join('、')}）——不能当作"跑完了"`,
      level: 'warn',
    }
  }
  if (run.status !== 'done') {
    return { icon: '⚠️', text: `未正常收工（status=${run.status}）`, level: 'warn' }
  }
  return { icon: '✅', text: '按模板跑完，无失败、无守护违规、未熔断', level: 'pass' }
}

function ms(v: string | undefined): number | undefined {
  if (!v) return undefined
  const t = Date.parse(v)
  return Number.isFinite(t) ? t : undefined
}

function dur(msValue: number): string {
  if (!Number.isFinite(msValue) || msValue <= 0) return '0s'
  const s = msValue / 1000
  if (s < 60) return `${s.toFixed(1)}s`
  return `${Math.floor(s / 60)}m${String(Math.round(s % 60)).padStart(2, '0')}s`
}

/**
 * 渲染报告 markdown。
 *
 * 结构固定（缺数据时写"无/未跑"，**不删段落**）：
 *   标题 → 结论 → 运行信息 → 预算 → 守护清单 → 步骤 → 结构闸门 → 失败与原因 → 没证明什么 → 工件
 */
export function buildNightReportMarkdown(run: NightRunRecord): string {
  const tpl = getNightTemplate(run.templateId)
  const v = nightVerdict(run)
  const startedMs = ms(run.startedAt) ?? 0
  const finishedMs = ms(run.finishedAt) ?? Date.now()
  const budget = evaluateNightBudget({
    startedAtMs: startedMs,
    nowMs: finishedMs,
    budget: run.budget,
    tokensUsed: run.tokensUsed,
  })

  const L: string[] = []
  L.push(`# 夜间任务报告 · ${run.templateId} ${tpl ? tpl.name : '(未知模板)'} · ${run.dateKey}`)
  L.push('')
  L.push(`## 结论`)
  L.push('')
  L.push(`${v.icon} **${v.text}**`)
  if (tpl) L.push('', `目标：${tpl.goal}`)
  L.push('')

  L.push(`## 运行信息`)
  L.push('')
  L.push('| 项 | 值 |')
  L.push('| --- | --- |')
  L.push(`| runId | \`${run.runId}\` |`)
  L.push(`| 模板 | ${run.templateId}（${tpl ? tpl.name : '未知'}） |`)
  L.push(`| 开始 | ${run.startedAt} |`)
  L.push(`| 结束 | ${run.finishedAt ?? '（未收工）'} |`)
  L.push(`| 总用时 | ${dur(budget.timeUsedMs)} |`)
  L.push(`| 工程根 | \`${run.repoRoot}\` |`)
  L.push(`| worktree | \`${run.worktree}\` |`)
  L.push(`| 开工 HEAD | \`${run.head}\` |`)
  L.push(`| 状态 | ${run.status} |`)
  L.push('')

  L.push(`## 预算熔断`)
  L.push('')
  L.push(formatBudgetSection(budget, run.stopReason))
  L.push('')

  L.push(`## 守护清单校验`)
  L.push('')
  L.push(formatGuardSection(run.guardViolations, run.guardSnapshotSize))
  L.push('')

  L.push(`## 步骤`)
  L.push('')
  if (run.steps.length === 0) {
    L.push('（无步骤记录）')
  } else {
    L.push('| 步骤 | 结果 | 用时 | 说明 |')
    L.push('| --- | --- | --- | --- |')
    for (const s of run.steps) {
      const mark = s.status === 'ok' ? '✅' : s.status === 'skip' ? '⚠️' : s.status === 'stopped' ? '🛑' : '❌'
      const detail = s.logPath ? `${s.detail}（日志 \`${s.logPath}\`）` : s.detail
      L.push(`| ${s.name} | ${mark} ${s.status} | ${dur(s.durationMs)} | ${detail} |`)
    }
  }
  L.push('')

  L.push(`## 结构闸门（rtl-gate 15 条）`)
  L.push('')
  if (run.gate === null) {
    L.push('未跑（模板不含该步，或工程路径缺失）')
  } else {
    L.push(`错误 ${run.gate.errors} · 告警 ${run.gate.warns} · 文件 ${run.gate.files}`)
  }
  L.push('')

  L.push(`## 失败与原因`)
  L.push('')
  if (run.failures.length === 0) {
    L.push('无')
  } else {
    for (const f of run.failures) L.push(`- ${f}`)
  }
  L.push('')

  L.push(`## 本次没证明什么（诚实局限）`)
  L.push('')
  if (run.limits.length === 0) {
    L.push('- （执行器没有填局限说明 —— 这本身是个缺陷，请勿把本报告当作完整结论）')
  } else {
    for (const s of run.limits) L.push(`- ${s}`)
  }
  L.push('')

  L.push(`## 工件`)
  L.push('')
  L.push(`- 本报告：\`${nightRunDirRel(run.dateKey)}/report.md\``)
  L.push(`- 运行记录：\`${nightRunDirRel(run.dateKey)}/run.json\``)
  L.push(`- worktree：\`${run.worktree}\``)
  L.push('')
  L.push('> 本报告由执行器按命令退出码与哈希比对自动生成，不含模型自述。')
  L.push('')
  return L.join('\n')
}

/**
 * 夜间运行的**退出码**（执行器与调用方共用的唯一判据）。
 *
 * 为什么单独抽出来：`finish`（会话 agent 收工）时预算熔断以前**返回 0**，
 * 于是"熔断了"在调用方看起来像成功 —— 2026-10-12 实跑 T2 时抓到（token 700000 ≥ 600000
 * 却 exit 0）。退出码是脚本世界里唯一被真正读取的信号，所以它必须是纯函数 + 有断言。
 *
 * 0 = 干净收工；1 = 有守护违规 / 熔断 / 失败 / 没跑完（四者任一）。
 */
export function nightRunExitCode(run: NightRunRecord): 0 | 1 {
  if (run.guardViolations.length > 0) return 1
  if (run.stopReason !== '') return 1
  if (run.failures.length > 0) return 1
  return run.status === 'done' ? 0 : 1
}

/**
 * 由运行记录生成面板摘要（**同一份判据**：面板与报告不可能得出不同结论）。
 */
export function summarizeRun(run: NightRunRecord): NightRunSummary {
  const tpl = getNightTemplate(run.templateId)
  return {
    runId: run.runId,
    dateKey: run.dateKey,
    templateId: run.templateId,
    templateName: tpl ? tpl.name : '(未知模板)',
    status: run.status,
    verdict: nightVerdict(run),
    startedAt: run.startedAt,
    finishedAt: run.finishedAt ?? '',
    tokensUsed: run.tokensUsed,
    budget: run.budget,
    failures: run.failures.length,
    guardViolations: run.guardViolations.length,
    stopReason: run.stopReason,
    stepCount: run.steps.length,
  }
}
