// 夜间任务的**守护清单**（纯 TS：无 Node / 无 DOM）
//
// 为什么必须有它：夜间无人值守，"改坏东西"与"改坏**判据**"是两种完全不同的伤害——
// 后者更坏：改了 `regression/baseline.json` 或 `smoke-test.ts`，门禁会自己发绿灯，
// 第二天你看到的"全绿"是假的。所以夜间开工前给这些文件拍快照，收工后逐条比对，
// **任何一处变动都算违规**，并写进报告（不是"静默忽略"）。
//
// 与 worktree 的关系：夜间干活在 worktree 副本里，主 checkout 本不该被动；
// 本模块的作用就是把"本不该"变成**可比对的证据**（快照 → 比对 → 违规列表）。
//
// 唯一实现：执行器（scripts/night-run.ts）与报告（nightReport.ts）都从这里取清单，
// 面板也展示同一份（`regression/回归清单.md` §1 的"唯一实现"纪律）。

/** 守护条目：单个文件 */
export interface NightGuardEntry {
  /** 仓库根相对路径（POSIX 分隔符） */
  path: string
  /** 为什么要守（报告里逐条显示；这是给"第二天的人"看的） */
  why: string
}

/** 守护条目：整棵目录（目录下任何增删改都算违规） */
export interface NightGuardDirEntry {
  /** 仓库根相对路径，不带尾斜杠 */
  dir: string
  why: string
}

/**
 * 单文件守护清单。
 *
 * 只放"改了会让判据失真"的东西 —— 不放源码：
 * 源码本来就是要改的对象（只不过必须改在 worktree 里）。
 */
export const NIGHT_GUARDS: readonly NightGuardEntry[] = [
  { path: 'regression/baseline.json', why: '基线被改 = 门禁自己发绿灯（摘要哈希/断言下限都在这里）' },
  { path: 'regression/run-all.sh', why: '门禁入口：夜间必须用主 checkout 的这份' },
  { path: 'regression/invariants.sh', why: '红线静态检查（含断言数下限）' },
  { path: 'regression/core-regression.ts', why: '真实工程核心回归（拿它做主判据）' },
  { path: 'regression/ui-regression.cjs', why: '真实浏览器可见性回归' },
  { path: 'regression/api-regression.sh', why: '插件形态 HTTP 回归' },
  { path: 'regression/plugin-contract-check.mjs', why: '宿主半契约（Config/路由/认证边界）' },
  { path: 'regression/affected.sh', why: '「改动 → 必跑项」映射表' },
  { path: 'rtlcockpit/scripts/smoke-test.ts', why: '断言文件被改 = 删断言让它变绿' },
  { path: 'rtlcockpit/scripts/night-run.ts', why: '夜间执行器本体（不许自己改自己）' },
  { path: 'rtlcockpit/src/core/nightGuard.ts', why: '守护清单本体（不许自己改自己）' },
  { path: 'AGENTS.md', why: '强制流程文件' },
]

/**
 * 目录级守护清单。
 *
 * 为什么还要目录级：只守"已知文件"挡不住**新增**一个 `regression/helpers/patch.sh`
 * 之类的旁路；整个 `regression/` 纳入快照，增删改都能被发现。
 */
export const NIGHT_GUARD_DIRS: readonly NightGuardDirEntry[] = [
  { dir: 'regression', why: '回归体系整体（含新增文件）' },
]

/** 路径（仓库根相对）是否在守护范围内；返回原因，不在范围内返回 undefined */
export function guardedReason(relPath: string): string | undefined {
  const p = normalizeRel(relPath)
  for (const g of NIGHT_GUARDS) if (p === g.path) return g.why
  for (const g of NIGHT_GUARD_DIRS) {
    if (p === g.dir || p.startsWith(`${g.dir}/`)) return `${g.why} · ${g.dir}/ 目录级守护`
  }
  return undefined
}

/** 归一化：去掉开头的 ./ 与 /，统一为 POSIX 分隔符 */
export function normalizeRel(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
}

/** 快照：仓库根相对路径 → 内容哈希（哈希算法由执行器决定，本模块只比字符串） */
export type GuardSnapshot = Record<string, string>

/** 守护违规 */
export interface GuardViolation {
  path: string
  kind: 'changed' | 'deleted' | 'created'
  why: string
}

/** 违规的中文描述（报告与面板共用） */
export function violationText(kind: GuardViolation['kind']): string {
  if (kind === 'changed') return '被修改'
  if (kind === 'deleted') return '被删除'
  return '被新增'
}

/**
 * 比对两份快照，返回违规列表。
 *
 * 语义（三条都要，缺一条就漏一种伤害）：
 *   · 值不同 → changed（改了判据）
 *   · 旧有新无 → deleted（删了断言/基线）
 *   · 新有旧无 → created（在守护目录里塞新文件）
 *
 * 排序：按路径字典序（报告可 diff、断言稳定，不依赖对象键序）。
 */
export function diffGuards(before: GuardSnapshot, after: GuardSnapshot): GuardViolation[] {
  const out: GuardViolation[] = []
  const paths = new Set<string>([...Object.keys(before), ...Object.keys(after)])
  for (const p of [...paths].sort()) {
    const b = Object.prototype.hasOwnProperty.call(before, p) ? before[p] : undefined
    const a = Object.prototype.hasOwnProperty.call(after, p) ? after[p] : undefined
    const why = guardedReason(p) ?? '（不在守护清单内，但仍出现在快照里）'
    if (b === undefined && a !== undefined) out.push({ path: p, kind: 'created', why })
    else if (b !== undefined && a === undefined) out.push({ path: p, kind: 'deleted', why })
    else if (b !== a) out.push({ path: p, kind: 'changed', why })
  }
  return out
}

/** 快照里有多少条（报告里当"守了多少个文件"的证据） */
export function snapshotSize(s: GuardSnapshot): number {
  return Object.keys(s).length
}

/** 报告用的一行结论（不撒谎：违规就明说几条） */
export function guardVerdictLine(violations: readonly GuardViolation[], size: number): string {
  if (violations.length === 0) return `✅ 守护清单守住（${size} 个文件/条目哈希一致）`
  return `❌ 守护清单被破坏：${violations.length} 处（${size} 个条目）`
}

/** 守护清单的 markdown 片段（报告用） */
export function formatGuardSection(violations: readonly GuardViolation[], size: number): string {
  const lines = [guardVerdictLine(violations, size)]
  if (violations.length > 0) {
    lines.push('', '| 文件 | 变动 | 为什么要守 |', '| --- | --- | --- |')
    for (const v of violations) lines.push(`| \`${v.path}\` | ${violationText(v.kind)} | ${v.why} |`)
  }
  return lines.join('\n')
}
