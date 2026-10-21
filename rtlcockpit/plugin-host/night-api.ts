// 夜间任务**只读**接口的宿主实现（Node；插件形态与 dev 形态共用同一份）
//
// 为什么是"只读"：夜间干活由 `scripts/night-run.sh` 在**本机**完成（它就是同一台机器上的
// 一个进程），浏览器只负责"看昨晚跑了什么"。所以这里不提供任何"启动夜间任务"的端点——
// 少一个能远程触发长任务的入口，就少一整类风险；也避免"agent 用 curl 调自己的 API"这种
// 认证死结（插件 API 需要 DSH 浏览器会话 Cookie，会话里的 agent 拿不到）。
//
// 数据来源就是磁盘上的 `.rtlcockpit/night/<日期>/{run.json,report.md}`：
// 接口只做"读 + 校验 + 截断（并如实标注被截断）"，不重算结论（结论由 core 的纯函数给）。

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  decodeNightRun, NIGHT_TEMPLATES, NIGHT_REPORT_MAX_CHARS,
  type NightRunRecord, type NightRunSummary, type NightStatusPayload,
} from '../src/core/night'
import { NIGHT_GUARDS, NIGHT_GUARD_DIRS } from '../src/core/nightGuard'
import { summarizeRun } from '../src/core/nightReport'

/** 一次 HTTP 响应的最小形状（宿主与 dev 中间件各自负责发出去） */
export interface NightHttpResult {
  code: number
  body: unknown
}

/** 面板最多显示多少条运行记录（再多对"昨晚"这件事没有帮助，只会撑大响应） */
export const NIGHT_STATUS_MAX_RUNS = 30

/** 夜间运行根目录（仓库根之下） */
export function nightRootDir(repoRoot: string): string {
  return join(repoRoot, '.rtlcockpit', 'night')
}

/**
 * 组装只读状态载荷。
 *
 * 三种"没有数据"要分清（面板据此说人话，不许含糊成一句"暂无"）：
 *   · 目录不存在        → runs 空 + problems 里说明"还没跑过夜间任务"
 *   · 目录在但某条坏了  → 该条进 problems（**不静默丢弃**：坏记录比没有记录更值得看）
 *   · 全部正常          → runs + latest（含报告正文，超长则截断并标注）
 */
export function buildNightStatus(repoRoot: string): NightStatusPayload {
  const dir = nightRootDir(repoRoot)
  const problems: string[] = []
  const runs: NightRunSummary[] = []
  const records: { run: NightRunRecord; dir: string }[] = []

  if (!existsSync(dir)) {
    problems.push(`还没有夜间运行记录（目录不存在：${dir}）`)
  } else {
    let days: string[] = []
    try { days = readdirSync(dir).sort().reverse() } catch (e) {
      problems.push(`夜间目录读不了：${e instanceof Error ? e.message : String(e)}`)
    }
    for (const d of days) {
      const runFile = join(dir, d, 'run.json')
      if (!existsSync(runFile)) continue
      let text: string
      try { text = readFileSync(runFile, 'utf-8') } catch (e) {
        problems.push(`${d}/run.json 读不了：${e instanceof Error ? e.message : String(e)}`)
        continue
      }
      const dec = decodeNightRun(text)
      if (!dec.ok) { problems.push(`${d}/run.json 解析失败：${dec.error}`); continue }
      records.push({ run: dec.run, dir: join(dir, d) })
    }
  }

  records.sort((a, b) => (a.run.startedAt < b.run.startedAt ? 1 : a.run.startedAt > b.run.startedAt ? -1 : 0))
  for (const r of records.slice(0, NIGHT_STATUS_MAX_RUNS)) runs.push(summarizeRun(r.run))

  let latest: NightStatusPayload['latest'] = null
  if (records.length > 0) {
    const { run, dir: runDir } = records[0]
    let report = ''
    let truncated = false
    const reportFile = join(runDir, 'report.md')
    if (existsSync(reportFile)) {
      try {
        const raw = readFileSync(reportFile, 'utf-8')
        if (raw.length > NIGHT_REPORT_MAX_CHARS) {
          report = `${raw.slice(0, NIGHT_REPORT_MAX_CHARS)}\n\n…（报告过长，已截断到 ${NIGHT_REPORT_MAX_CHARS} 字符；完整内容见 ${reportFile}）`
          truncated = true
        } else {
          report = raw
        }
      } catch (e) {
        problems.push(`报告读不了（${reportFile}）：${e instanceof Error ? e.message : String(e)}`)
      }
    } else {
      problems.push(`最新运行 ${run.runId} 没有 report.md（可能还在跑或异常中断）`)
    }
    latest = { run, report, reportTruncated: truncated }
  }

  const templates = NIGHT_TEMPLATES.map(t => ({
    id: t.id,
    name: t.name,
    goal: t.goal,
    automated: t.automated,
    needsLlm: t.needsLlm,
    wallClockMinutes: t.budget.wallClockMinutes,
    maxTokens: t.budget.maxTokens,
  }))

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    repoRoot,
    nightDir: dir,
    runs,
    latest,
    problems,
    templates,
    guards: NIGHT_GUARDS.map(g => ({ path: g.path, why: g.why })),
    guardDirs: NIGHT_GUARD_DIRS.map(g => ({ dir: g.dir, why: g.why })),
  }
}

/** 处理 `GET /night/status`（两种形态共用；只认 GET） */
export function handleNightStatus(repoRoot: string): NightHttpResult {
  try {
    return { code: 200, body: buildNightStatus(repoRoot) }
  } catch (e) {
    return { code: 500, body: { ok: false, error: e instanceof Error ? e.message : String(e) } }
  }
}
