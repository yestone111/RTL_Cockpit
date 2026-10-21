// 夜间任务（"晚上 23 点自动开工"）——**模板表 + 提示词 + 运行记录**（纯 TS，无 Node / 无 DOM）
//
// 分工（2026-10-12 与用户确认）：
//   · **什么时候触发** = DSH 宿主级调度（`@deepseek-ai/dsh-experimental-schedule-bundle`
//     的 daily/cron 任务，投递 `buildNightPrompt()` 的文案到会话）。RTLCockpit **不造调度器**；
//   · **跑什么 + 护栏 + 记录 + 展示** = 本模块与它的兄弟：
//     `nightGuard.ts`（守护清单）、`nightBudget.ts`（预算熔断）、`nightReport.ts`（报告）、
//     `scripts/night-run.ts`（执行器）、`ui/components/NightPanel.tsx`（只读浮层面板）。
//
// 为什么模板要有**唯一实现**：面板要展示模板、调度要拿提示词、执行器要按模板跑步骤。
// 三处各写一份必然漂移（本项目 R13 就是"同一个渲染逻辑复制成两份"的教训）——
// 所以模板表只在这里定义，其余全部从这里取。

import type { GuardViolation } from './nightGuard'

/** 模板 id（稳定标识：run.json / report.md / 面板 / 调度提示词都用它） */
export type NightTemplateId = 'T1' | 'T2' | 'T3'

/** 模板的预算默认值（可在执行器命令行覆盖） */
export interface NightBudgetDefaults {
  /** 墙钟上限（分钟）：超时即**杀掉子进程**并停止后续步骤 */
  wallClockMinutes: number
  /** token 上限（粗估/上报值）：超限即判熔断，不再推进后续步骤 */
  maxTokens: number
}

/** 夜间任务模板 */
export interface NightTemplate {
  id: NightTemplateId
  name: string
  /** 一句话目标（面板与报告都用它） */
  goal: string
  /** 执行步骤（执行器按顺序跑；给人看的清单） */
  steps: readonly string[]
  /** 交付物 */
  deliverables: readonly string[]
  budget: NightBudgetDefaults
  /** 该模板特别要守的东西（写进报告） */
  guardedNotes: readonly string[]
  /** 是否需要模型参与（决定"提示词"是否要写清"你自己就是那个模型"） */
  needsLlm: boolean
  /** 是否由执行器**全自动**跑完（false = prepare 后交给会话里的 agent 做，再 finish） */
  automated: boolean
}

/**
 * 模板表（唯一实现）。
 *
 * T1 是**确定性**的：全是脚本（门禁 + 回归 + 结构闸门），不需要模型，执行器一次跑完。
 * T2/T3 需要模型：23:00 被唤醒的**会话 agent 本人**就是执行者，执行器只负责
 * "备好 worktree + 任务清单"（prepare）与"收工校验 + 出报告"（finish）。
 */
export const NIGHT_TEMPLATES: readonly NightTemplate[] = [
  {
    id: 'T1',
    name: '全工程闸门 + 回归',
    goal: '在 worktree 副本上跑一遍全工程 P0 门禁与结构闸门，回答"昨晚有没有把东西改坏"',
    steps: [
      '校验主 checkout 状态并记录 HEAD',
      '为守护清单拍快照（门禁脚本 / 基线 / 断言文件）',
      '在 .rtlcockpit/night/<日期>/wt 建 git worktree 副本',
      '用**主 checkout 的** regression/run-all.sh（主基线）跑 P0 门禁，产物落在 worktree',
      '对真实工程跑 15 条结构闸门（evaluateGate）',
      '再次拍守护清单快照并与快照比对',
      '判定预算（墙钟 / token）并写 report.md',
    ],
    deliverables: ['report.md（结论 + 门禁汇总 + 守护校验 + 预算）', 'run.json（机器可读的运行记录）', 'artifacts 门禁日志路径'],
    budget: { wallClockMinutes: 45, maxTokens: 200_000 },
    guardedNotes: [
      '门禁脚本与基线一律取主 checkout 的那份（改断言让门禁变绿 = 自己发绿灯）',
      'worktree 之外的文件一个都不许改（守护校验会逐条比对）',
    ],
    needsLlm: false,
    automated: true,
  },
  {
    id: 'T2',
    name: '模块功能分析（N 个）',
    goal: '对指定的 N 个模块逐个做功能分析，产出结论写回工程（只新增分析结果，不改 RTL 源码）',
    steps: [
      '为守护清单拍快照',
      '建 worktree 副本并写出本次要分析的模块清单 tasks.md',
      '（会话 agent）在 worktree 内逐模块分析并落盘结果',
      '（会话 agent）中途查预算：超限即停并如实记录',
      '收工：守护校验 + 预算判定 + 写 report.md',
    ],
    deliverables: ['report.md', 'tasks.md（本次清单）', 'worktree 内的分析结果文件'],
    budget: { wallClockMinutes: 90, maxTokens: 600_000 },
    guardedNotes: [
      '不修改任何已有 RTL 源码（只新增分析结果文件）',
      '结果只落在 worktree 副本里，白天由人 review 后再合',
    ],
    needsLlm: true,
    automated: false,
  },
  {
    id: 'T3',
    name: '按论文清单推进增强模块',
    goal: '按论文清单挑一个增强方向，产出「只含报告与补丁」的推进结果，不改主 checkout',
    steps: [
      '为守护清单拍快照',
      '建 worktree 副本并写出本次选定的论文方向 prompt.md',
      '（会话 agent）在 worktree 内做实现草案 / 补丁（只出报告与补丁）',
      '（会话 agent）中途查预算：超限即停并如实记录',
      '收工：守护校验 + 预算判定 + 写 report.md',
    ],
    deliverables: ['report.md', 'prompt.md（本次方向）', 'worktree 内的补丁草案'],
    budget: { wallClockMinutes: 120, maxTokens: 800_000 },
    guardedNotes: [
      '只出报告与补丁：不得直接改主 checkout 的任何文件',
      '补丁必须能让白天的人一眼看懂改了什么、为什么',
    ],
    needsLlm: true,
    automated: false,
  },
]

/** 默认模板（调度提示词用它） */
export const DEFAULT_NIGHT_TEMPLATE: NightTemplateId = 'T1'

/** 按 id 取模板；未知 id 返回 undefined（调用方必须报错，不允许静默回落） */
export function getNightTemplate(id: string): NightTemplate | undefined {
  return NIGHT_TEMPLATES.find(t => t.id === id)
}

/** 面板用的精简视图 */
export function listNightTemplates(): { id: NightTemplateId; name: string; goal: string; budget: NightBudgetDefaults }[] {
  return NIGHT_TEMPLATES.map(t => ({ id: t.id, name: t.name, goal: t.goal, budget: t.budget }))
}

/** 模板 id 是否合法 */
export function isNightTemplateId(id: string): id is NightTemplateId {
  return getNightTemplate(id) !== undefined
}

/** 运行目录键：UTC 日期（与构建号同口径，避免"本地 23:00 跨两天"的歧义） */
export function nightDateKey(d: Date): string {
  return d.toISOString().slice(0, 10)
}

/** 运行目录（仓库根之下的相对路径，POSIX 分隔符） */
export function nightRunDirRel(dateKey: string): string {
  return `.rtlcockpit/night/${dateKey}`
}

/** 夜间运行记录（run.json 的形状；面板与报告都读它） */
export type NightRunStatus = 'running' | 'done' | 'failed' | 'stopped'

export interface NightRunStep {
  name: string
  status: 'ok' | 'fail' | 'skip' | 'stopped'
  durationMs: number
  /** 一行结论（人看的；失败时必须写清原因） */
  detail: string
  /** 日志/产物的相对路径（可选） */
  logPath?: string
}

export interface NightRunRecord {
  version: 1
  runId: string
  templateId: NightTemplateId
  dateKey: string
  startedAt: string
  finishedAt?: string
  status: NightRunStatus
  repoRoot: string
  worktree: string
  /** 开工时的主 checkout HEAD（证据：跑的是哪一版） */
  head: string
  budget: NightBudgetDefaults
  /** 已用 token（粗估或上报值） */
  tokensUsed: number
  steps: NightRunStep[]
  /** 守护清单违规（空数组 = 守住了） */
  guardViolations: GuardViolation[]
  /** 开工时守护快照的条目数（报告里当"守了多少个文件"的证据） */
  guardSnapshotSize: number
  /** 结构闸门汇总（T1；未跑为 null） */
  gate: { errors: number; warns: number; files: number } | null
  /** 失败原因（一句话，逐条） */
  failures: string[]
  /** 熔断原因（没熔断则为空） */
  stopReason: string
  /** 诚实局限（每次都写清"这次证明了什么、没证明什么"） */
  limits: string[]
}

/** 序列化（稳定键序：便于 diff 与断言） */
export function encodeNightRun(rec: NightRunRecord): string {
  return JSON.stringify(rec, null, 2) + '\n'
}

/** 面板用的运行摘要（由 `nightReport.summarizeRun()` 生成） */
export interface NightRunSummary {
  runId: string
  dateKey: string
  templateId: NightTemplateId
  templateName: string
  status: NightRunStatus
  verdict: { icon: string; text: string; level: 'pass' | 'warn' | 'bad' }
  startedAt: string
  finishedAt: string
  tokensUsed: number
  budget: NightBudgetDefaults
  failures: number
  guardViolations: number
  stopReason: string
  stepCount: number
}

/**
 * 只读接口 / 面板的完整载荷。
 *
 * 宿主半的 `night/status` 只读端点与 UI 用**同一个形状**：形状写在 core 里，
 * 两边就不会各自漂移（本项目"同一个东西两处实现"的教训见回归清单 R13）。
 */
export interface NightStatusPayload {
  ok: true
  generatedAt: string
  repoRoot: string
  nightDir: string
  runs: NightRunSummary[]
  latest: { run: NightRunRecord; report: string; reportTruncated: boolean } | null
  /** 读不到 / 解析不了的记录（**不静默丢弃**：坏记录比没有记录更值得看） */
  problems: string[]
  templates: (NightBudgetDefaults & {
    id: NightTemplateId; name: string; goal: string; automated: boolean; needsLlm: boolean
  })[]
  guards: { path: string; why: string }[]
  guardDirs: { dir: string; why: string }[]
}

/** 报告正文经接口下发时的截断上限（超出就明说被截断，不静默丢） */
export const NIGHT_REPORT_MAX_CHARS = 60_000

/**
 * 解析 run.json。
 *
 * 为什么要手写校验而不是 `JSON.parse` 了事：面板会把损坏的运行记录显示给用户，
 * "解析失败却显示成一条空白记录"比报错更坏（本项目"提示在撒谎"那类回退）。
 * 所以字段缺失/类型不对一律返回 ok:false + 明确原因。
 */
export function decodeNightRun(text: string): { ok: true; run: NightRunRecord } | { ok: false; error: string } {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (e) {
    return { ok: false, error: `不是合法 JSON：${e instanceof Error ? e.message : String(e)}` }
  }
  if (raw === null || typeof raw !== 'object') return { ok: false, error: '不是对象' }
  const r = raw as Record<string, unknown>
  if (r.version !== 1) return { ok: false, error: `version 不是 1（实际 ${String(r.version)}）` }
  for (const k of ['runId', 'templateId', 'dateKey', 'startedAt', 'status', 'repoRoot', 'worktree', 'head']) {
    if (typeof r[k] !== 'string' || (r[k] as string) === '') return { ok: false, error: `字段 ${k} 缺失或不是非空字符串` }
  }
  if (!isNightTemplateId(r.templateId as string)) return { ok: false, error: `未知模板 ${String(r.templateId)}` }
  if (!Array.isArray(r.steps)) return { ok: false, error: 'steps 不是数组' }
  if (!Array.isArray(r.guardViolations)) return { ok: false, error: 'guardViolations 不是数组' }
  if (!Array.isArray(r.failures)) return { ok: false, error: 'failures 不是数组' }
  if (typeof r.tokensUsed !== 'number' || !Number.isFinite(r.tokensUsed)) return { ok: false, error: 'tokensUsed 不是数字' }
  if (typeof r.guardSnapshotSize !== 'number' || !Number.isFinite(r.guardSnapshotSize)) {
    return { ok: false, error: 'guardSnapshotSize 不是数字' }
  }
  const budget = r.budget as Record<string, unknown> | undefined
  if (!budget || typeof budget.wallClockMinutes !== 'number' || typeof budget.maxTokens !== 'number') {
    return { ok: false, error: 'budget 缺 wallClockMinutes / maxTokens' }
  }
  return { ok: true, run: raw as NightRunRecord }
}

/**
 * 生成给 DSH 调度器用的提示词（"跑什么"的唯一文案）。
 *
 * 这份文案同时是：① `schedule_create` 的 prompt；② 人在终端 `--prompt` 看到的 runbook；
 * ③ 报告里"本次是按哪句话跑的"的证据。所以它必须**自包含**：说清跑哪条命令、
 * 目录在哪、产物在哪、预算多少、越界怎么办。
 */
export function buildNightPrompt(id: NightTemplateId, opts: { repoRoot?: string } = {}): string {
  const t = getNightTemplate(id)
  if (!t) throw new Error(`未知夜间模板：${id}`)
  const repo = opts.repoRoot ?? '<工程根>'
  const runner = `bash ${repo}/rtlcockpit/scripts/night-run.sh`
  const head = `【夜间任务 ${t.id}】${t.name}`
  const lines: string[] = [
    head,
    `目标：${t.goal}`,
    '',
    `执行方式：在工程根 ${repo} 运行`,
    `  ${runner} run ${t.id}`,
  ]
  if (t.automated) {
    // 真实工程回归要显式给路径，否则门禁里的 P0-5（核心回归）会 SKIP ——
    // "跳过"在夜里等于"这项没验"，所以提示词必须把这一条写在命令旁边。
    lines.push('若要让门禁跑真实工程回归（否则 P0-5 会 SKIP），把工程 rtl 目录显式给它：')
    lines.push(`  RTL_REG_PROJECT=<真实工程 rtl 目录> ${runner} run ${t.id}`)
  }
  if (!t.automated) {
    lines[lines.length - 1] = `  ${runner} prepare ${t.id}`
    lines.push(`（本条需要模型参与：prepare 之后，**你本人**就是那个模型——按 tasks.md/prompt.md 在 worktree 里做，`)
    lines.push(` 做完再运行 ${runner} finish <runId> 收工出报告）`)
  }
  lines.push(
    '',
    `预算：墙钟 ${t.budget.wallClockMinutes} 分钟 · token ${t.budget.maxTokens}`,
    '越界处理：立刻停手，把"为什么停"如实写进报告——**不允许**为了让报告好看而继续跑。',
    '',
    `护栏（硬性）：${t.guardedNotes.join('；')}`,
    '门禁脚本与基线一律用主 checkout 的那份；改动只允许落在 worktree 副本里。',
    '',
    '交付：' + t.deliverables.join(' / '),
    `报告路径：${nightRunDirRel(nightDateKey(new Date()))}/report.md（执行器写；你只管把事实说清楚）`,
  )
  return lines.join('\n')
}
