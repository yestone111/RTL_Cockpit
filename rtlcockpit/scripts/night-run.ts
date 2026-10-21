// 夜间任务执行器（Node 脚本；被 `scripts/night-run.sh` 用 esbuild 打包后运行）
//
// 它负责"跑什么 + 护栏 + 记录"，**不负责"什么时候跑"**（那是 DSH 宿主级调度的事）：
//
//   night-run.sh --list                    看模板表
//   night-run.sh --prompt T1               打印给 DSH 调度的提示词（schedule_create 的 prompt）
//   night-run.sh run T1                    全自动跑完（T1 = 门禁 + 回归 + 结构闸门）并出报告
//   night-run.sh prepare T2                备好 worktree + tasks.md（剩下的交给会话里的 agent）
//   night-run.sh finish <runId> --tokens N  收工：守护校验 + 预算判定 + 出报告
//
// 硬性护栏（详见 src/core/nightGuard.ts）：
//   · 干活只在 `<runDir>/wt` 这个 git worktree 副本里；主 checkout 只被**读**；
//   · 门禁脚本与基线一律取**主 checkout** 的那份（`<repo>/regression/run-all.sh` +
//     `RTL_REG_DIR=<repo>/regression`），杜绝"改断言让门禁变绿"；
//   · 收工逐条比对守护快照，任何违规都写进报告（不是静默忽略）。

import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, symlinkSync, statSync } from 'node:fs'
import { join, resolve, relative } from 'node:path'
import {
  NIGHT_TEMPLATES, getNightTemplate, buildNightPrompt, nightDateKey, nightRunDirRel,
  encodeNightRun, decodeNightRun, isNightTemplateId,
  type NightRunRecord, type NightRunStep, type NightTemplateId,
} from '../src/core/night'
import { NIGHT_GUARDS, NIGHT_GUARD_DIRS, diffGuards, snapshotSize, type GuardSnapshot } from '../src/core/nightGuard'
import { evaluateNightBudget } from '../src/core/nightBudget'
import { buildNightReportMarkdown, nightRunExitCode } from '../src/core/nightReport'
import { evaluateGate } from '../src/core/gate'
import { IGNORED_DIRS } from '../src/core/fileTree'

// ---------- 参数 ----------

interface Opts {
  repo: string
  project: string
  date: string
  maxMin: number | undefined
  maxTokens: number | undefined
  keepWorktree: boolean
  dryRun: boolean
  noWorktree: boolean
  tokens: number
  finishStatus: 'done' | 'failed'
}

function parseArgs(argv: string[]): { cmd: string; id: string; runId: string; opts: Opts } {
  const opts: Opts = {
    repo: resolve(process.cwd(), '..'),
    project: process.env.RTL_REG_PROJECT ?? '',
    date: nightDateKey(new Date()),
    maxMin: undefined,
    maxTokens: undefined,
    keepWorktree: false,
    dryRun: false,
    noWorktree: false,
    tokens: 0,
    finishStatus: 'done',
  }
  const rest: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--repo') opts.repo = resolve(argv[++i] ?? '.')
    else if (a === '--project') opts.project = argv[++i] ?? ''
    else if (a === '--date') opts.date = argv[++i] ?? opts.date
    else if (a === '--max-min') opts.maxMin = Number(argv[++i])
    else if (a === '--max-tokens') opts.maxTokens = Number(argv[++i])
    else if (a === '--tokens') opts.tokens = Number(argv[++i])
    else if (a === '--keep-worktree') opts.keepWorktree = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a === '--no-worktree') opts.noWorktree = true
    else if (a === '--status') opts.finishStatus = (argv[++i] === 'failed' ? 'failed' : 'done')
    else rest.push(a)
  }
  return { cmd: rest[0] ?? '--list', id: rest[1] ?? '', runId: rest[1] ?? '', opts }
}

// ---------- 小工具 ----------

function log(msg: string): void { console.log(msg) }

function sh(cmd: string, args: string[], cwd: string, opts: { timeoutMs?: number; env?: NodeJS.ProcessEnv } = {}):
  { code: number; out: string; timedOut: boolean } {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    timeout: opts.timeoutMs && opts.timeoutMs > 0 ? opts.timeoutMs : undefined,
    killSignal: 'SIGKILL',
    env: opts.env ?? process.env,
  })
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`
  const timedOut = r.error !== undefined && (r.error as NodeJS.ErrnoException).code === 'ETIMEDOUT'
  return { code: timedOut ? 124 : (r.status ?? 1), out, timedOut }
}

function git(repo: string, args: string[]): { code: number; out: string } {
  const r = sh('git', ['-C', repo, ...args], repo)
  return { code: r.code, out: r.out.trim() }
}

function sha256File(p: string): string {
  return createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 16)
}

/** 目录级守护：递归收集文件（跳过生成目录） */
const GUARD_SKIP_DIRS = ['.tools', 'artifacts', 'node_modules', '.git', 'dist']
function walkFiles(dir: string, out: string[]): void {
  let entries: { name: string; isDir: boolean }[]
  try {
    entries = readdirSync(dir, { withFileTypes: true }).map(d => ({ name: d.name, isDir: d.isDirectory() }))
  } catch { return }
  for (const e of entries) {
    if (e.isDir) {
      if (GUARD_SKIP_DIRS.includes(e.name)) continue
      walkFiles(join(dir, e.name), out)
    } else {
      out.push(join(dir, e.name))
    }
  }
}

/** 拍守护快照：清单文件 + 清单目录整棵树 → {相对路径: 内容哈希} */
function snapshotGuards(repo: string): GuardSnapshot {
  const snap: GuardSnapshot = {}
  const add = (abs: string): void => {
    try {
      if (!statSync(abs).isFile()) return
      snap[relative(repo, abs).split('\\').join('/')] = sha256File(abs)
    } catch { /* 不存在 = 不记录（diff 会看成 created） */ }
  }
  for (const g of NIGHT_GUARDS) add(join(repo, g.path))
  for (const g of NIGHT_GUARD_DIRS) {
    const files: string[] = []
    walkFiles(join(repo, g.dir), files)
    for (const f of files) add(f)
  }
  return snap
}

/** 收集工程内 RTL 文本（结构闸门用） */
function collectRtl(dir: string): Record<string, string> {
  const files: string[] = []
  const walk = (d: string, prefix: string): void => {
    let entries: { name: string; isDir: boolean }[]
    try {
      entries = readdirSync(d, { withFileTypes: true }).map(x => ({ name: x.name, isDir: x.isDirectory() }))
    } catch { return }
    for (const e of entries) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name
      if (e.isDir) {
        if (IGNORED_DIRS.includes(e.name) || GUARD_SKIP_DIRS.includes(e.name)) continue
        walk(join(d, e.name), rel)
      } else if (/\.(v|sv|svh|vh)$/i.test(e.name)) {
        files.push(rel)
      }
    }
  }
  walk(dir, '')
  const out: Record<string, string> = {}
  for (const f of files) {
    const abs = join(dir, f)
    try {
      if (statSync(abs).size > 8 * 1024 * 1024) continue
      out[f] = readFileSync(abs, 'utf-8')
    } catch { /* 读不了就跳过（报告中 files 数会少，不谎报） */ }
  }
  return out
}

// ---------- 运行记录 ----------

function runDirOf(repo: string, dateKey: string): string {
  return join(repo, nightRunDirRel(dateKey))
}

/** 开工快照落盘：prepare 与 finish 是**两次进程**，快照必须持久化才能比对 */
function snapshotPath(runDir: string): string {
  return join(runDir, 'guards-before.json')
}

function writeSnapshot(runDir: string, snap: GuardSnapshot): void {
  writeFileSync(snapshotPath(runDir), JSON.stringify(snap, null, 2) + '\n', 'utf-8')
}

function readSnapshot(runDir: string): GuardSnapshot | null {
  const f = snapshotPath(runDir)
  if (!existsSync(f)) return null
  try {
    const raw = JSON.parse(readFileSync(f, 'utf-8')) as unknown
    return raw !== null && typeof raw === 'object' ? raw as GuardSnapshot : null
  } catch { return null }
}

/** 每份报告都要写清的诚实局限（run 与 prepare 都填） */
function addStandardLimits(run: NightRunRecord, dirtyMain: number): string[] {
  const limits: string[] = []
  if (dirtyMain > 0) {
    limits.push(`主 checkout 开工时有 ${dirtyMain} 处未提交改动；worktree 从 HEAD(${run.head.slice(0, 12)}) 建，**不含**这些改动（夜间验的是提交版，不是工作区）。`
      + '注意：此时"主 checkout 的门禁脚本"可能比 worktree 里的代码**新**，worktree 步的失败可能是版本错位而不是缺陷 —— 报告里要按这条读')
  }
  limits.push(`P0-6/P0-7（真实浏览器 / 插件 HTTP）在夜间按 **SKIP** 处理（RTL_REG_SKIP_LIVE=1）：它们面向**线上实例**（${process.env.RTL_REG_BASE ?? 'http://127.0.0.1:3080'}），不是本 worktree 的构建 —— 线上那份由白天的门禁覆盖`)
  limits.push('worktree 从 HEAD 建：夜间验的是**提交版**（未提交改动不在里面，开工时若脏会在上一条里写明处数）')
  limits.push('token 预算为**事后判定**：拦得住后续步骤，拦不住已经发生的模型调用')
  limits.push('结构闸门只记录**绝对数**，未与上一夜对比（增量对比是下一步）')
  return limits
}

function writeRun(run: NightRunRecord, runDir: string): void {
  writeFileSync(join(runDir, 'run.json'), encodeNightRun(run), 'utf-8')
}

function findRun(repo: string, runId: string): { run: NightRunRecord; dir: string } | undefined {
  const base = join(repo, '.rtlcockpit', 'night')
  let days: string[]
  try { days = readdirSync(base) } catch { return undefined }
  for (const d of days.sort().reverse()) {
    const dir = join(base, d)
    const f = join(dir, 'run.json')
    if (!existsSync(f)) continue
    const dec = decodeNightRun(readFileSync(f, 'utf-8'))
    if (dec.ok && dec.run.runId === runId) return { run: dec.run, dir }
  }
  return undefined
}

function newRun(tpl: NightTemplateId, dateKey: string, repo: string, worktree: string, head: string,
  budget: { wallClockMinutes: number; maxTokens: number }): NightRunRecord {
  return {
    version: 1,
    runId: `${dateKey}-${tpl}-${Date.now().toString(36)}`,
    templateId: tpl,
    dateKey,
    startedAt: new Date().toISOString(),
    status: 'running',
    repoRoot: repo,
    worktree,
    head,
    budget,
    tokensUsed: 0,
    steps: [],
    guardViolations: [],
    guardSnapshotSize: 0,
    gate: null,
    failures: [],
    stopReason: '',
    limits: [],
  }
}

/** 跑一步并记录（抛出的异常也变成一步失败，不让脚本静默死掉） */
function step(run: NightRunRecord, name: string, fn: () => { status: NightRunStep['status']; detail: string; logPath?: string }): void {
  const t0 = Date.now()
  log(`\n──── ${name} ────`)
  try {
    const r = fn()
    log(`  ${r.status === 'ok' ? '✅' : r.status === 'skip' ? '⚠️' : r.status === 'stopped' ? '🛑' : '❌'} ${r.detail}`)
    run.steps.push({ name, status: r.status, durationMs: Date.now() - t0, detail: r.detail, logPath: r.logPath })
    if (r.status === 'fail') run.failures.push(`${name}：${r.detail}`)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    log(`  ❌ ${msg}`)
    run.steps.push({ name, status: 'fail', durationMs: Date.now() - t0, detail: msg })
    run.failures.push(`${name}：${msg}`)
  }
}

// ---------- 步骤实现 ----------

function prepareWorktree(repo: string, run: NightRunRecord, noWorktree: boolean, dryRun: boolean): { status: NightRunStep['status']; detail: string } {
  if (noWorktree) return { status: 'skip', detail: '跳过了 worktree（--no-worktree）：本次不隔离，仅用于自检' }
  const wt = run.worktree
  if (dryRun) return { status: 'skip', detail: `dry-run：本会执行 git worktree add --detach ${wt} ${run.head.slice(0, 12)}` }
  if (existsSync(wt)) {
    git(repo, ['worktree', 'remove', '--force', wt])
    rmSync(wt, { recursive: true, force: true })
  }
  const r = git(repo, ['worktree', 'add', '--detach', wt, run.head])
  if (r.code !== 0) return { status: 'fail', detail: `git worktree add 失败：${r.out.split('\n')[0]}` }
  // worktree 是干净检出：node_modules 不会跟过来（gitignore），没有它跑不了类型检查/构建。
  // 用**符号链接**指向主 checkout 的依赖 —— 只读依赖，不改它。
  const srcNm = join(repo, 'rtlcockpit', 'node_modules')
  const dstNm = join(wt, 'rtlcockpit', 'node_modules')
  let linked = '未链接（主 checkout 没有 node_modules）'
  if (existsSync(srcNm) && !existsSync(dstNm)) {
    try { symlinkSync(srcNm, dstNm, 'dir'); linked = '已符号链接 node_modules' } catch (e) {
      linked = `符号链接失败：${e instanceof Error ? e.message : String(e)}`
    }
  } else if (existsSync(dstNm)) linked = 'node_modules 已存在'
  return { status: 'ok', detail: `worktree 建好（HEAD ${run.head.slice(0, 12)}）· ${linked}` }
}

function runRegression(repo: string, run: NightRunRecord, opts: Opts, remainingMs: number): { status: NightRunStep['status']; detail: string; logPath?: string; artifactDir?: string } {
  const wt = run.worktree
  const app = join(wt, 'rtlcockpit')
  const script = join(repo, 'regression', 'run-all.sh')
  const logPath = join(runDirOf(repo, run.dateKey), 'regression.log')
  // ⚠ **不要**在这里设 RTL_REG_PLUGIN：`api-regression.sh` 用它定位"示例工程只读"红线的
  // 目标目录，而线上宿主服务的是**主 checkout** 的插件包 —— 指到 worktree 会让红线判据错位
  // （2026-10-12 实测：探针文件被写进了 worktree 的 sample-rtl，报"红线 8 失效"）。
  // worktree 自己的构建另用一步单独校验（见 runWorktreeContract）。
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    RTL_REG_APP: app,
    RTL_REG_DIR: join(repo, 'regression'),
    RTL_REG_TAIL: '40',
    // P0-6/P0-7 面向线上实例（浏览器 + 正在跑的 dsh web），测的不是 worktree 这版代码：
    // 标成 SKIP 并写明原因，而不是拿一个跟本次改动无关的结果去充数。
    RTL_REG_SKIP_LIVE: '1',
  }
  delete env.RTL_REG_PLUGIN
  if (opts.project) env.RTL_REG_PROJECT = opts.project
  if (opts.dryRun) {
    return { status: 'skip', detail: `dry-run：本会以 cwd=${wt} 跑 ${script}（RTL_REG_APP=${app}）` }
  }
  if (remainingMs <= 5_000) {
    return { status: 'stopped', detail: '剩余预算不足 5s，未启动门禁（熔断）' }
  }
  const r = sh('bash', [script], wt, { timeoutMs: remainingMs, env })
  writeFileSync(logPath, r.out, 'utf-8')
  const rel = relative(repo, logPath)
  const m = (re: RegExp): number | undefined => {
    const x = re.exec(r.out)
    return x ? Number(x[1]) : undefined
  }
  const pass = m(/PASS (\d+)：/) ?? 0
  const skip = m(/SKIP (\d+)：/) ?? 0
  const fail = m(/FAIL (\d+)：/) ?? 0
  const artifact = /日志与截图：(.+)/.exec(r.out)?.[1]?.trim()
  const summary = `PASS ${pass} / SKIP ${skip} / FAIL ${fail}`
  if (r.timedOut) {
    run.stopReason = `门禁超过预算（${Math.round(remainingMs / 60000)} 分钟）被 SIGKILL`
    return { status: 'stopped', detail: `门禁超时被杀（${summary}）`, logPath: rel }
  }
  if (r.code === 0 && fail === 0) return { status: 'ok', detail: `门禁通过（${summary}）`, logPath: rel, artifactDir: artifact }
  return { status: 'fail', detail: `门禁未通过（${summary}）`, logPath: rel, artifactDir: artifact }
}

/**
 * 单独校验 **worktree 自己的**插件产物（用主 checkout 的离线契约脚本 + argv 指定产物目录）。
 *
 * 为什么单独一步：run-all.sh 的 P0-8 默认查**主 checkout** 的 `rtlcockpit-plugin`（= 线上那份），
 * 夜里真正要证明的是"worktree 这版代码构建出来的产物也过契约"。契约脚本支持
 * `node plugin-contract-check.mjs <插件目录>`，这里就按那个接口调用，**不**污染 run-all 的环境变量。
 */
function runWorktreeContract(repo: string, run: NightRunRecord): { status: NightRunStep['status']; detail: string; logPath?: string } {
  const pkg = join(run.worktree, 'rtlcockpit-plugin')
  if (!existsSync(join(pkg, 'lib', 'index.js'))) {
    return { status: 'skip', detail: `worktree 没有插件产物（${pkg}/lib/index.js 不存在）——门禁的构建步可能被跳过` }
  }
  const script = join(repo, 'regression', 'plugin-contract-check.mjs')
  const r = sh('node', [script, pkg], repo)
  const logPath = join(runDirOf(repo, run.dateKey), 'contract-worktree.log')
  writeFileSync(logPath, r.out, 'utf-8')
  const rel = relative(repo, logPath)
  const tail = /(\d+) 通过[^/]*\/[^\d]*(\d+) 失败/.exec(r.out.replace(/\u001b\[[0-9;]*m/g, ''))
  const summary = tail ? `${tail[1]} 通过 / ${tail[2]} 失败` : `退出码 ${r.code}`
  if (r.code === 0) return { status: 'ok', detail: `worktree 产物过离线契约（${summary}）`, logPath: rel }
  if (r.code === 3) return { status: 'skip', detail: `契约检查跳过：产物不可加载（${summary}）`, logPath: rel }
  return { status: 'fail', detail: `worktree 产物未过离线契约（${summary}）`, logPath: rel }
}

/**
 * 清掉 worktree（默认：**全自动模板**跑完就清，因为门禁不产出可 review 的东西；
 * 需要人看的模板（T2/T3）默认保留，否则"夜里干出来的活"会被自己删掉）。
 */
function cleanupWorktree(repo: string, run: NightRunRecord, opts: Opts, keepByDefault: boolean): { status: NightRunStep['status']; detail: string } {
  if (opts.noWorktree || opts.dryRun) return { status: 'skip', detail: 'dry-run / --no-worktree：不清理' }
  if (opts.keepWorktree || keepByDefault) {
    // 保留 ≠ 跳过检查：这是一个**已完成的动作**（故意留下证据供人 review），
    // 记成 ok 而不是 skip —— 否则"保留 worktree"会把结论降级成 ⚠️，报告就开始误导人。
    return { status: 'ok', detail: `保留 worktree 供 review：${run.worktree}` }
  }
  const rm = git(repo, ['worktree', 'remove', '--force', run.worktree])
  rmSync(run.worktree, { recursive: true, force: true })
  git(repo, ['worktree', 'prune'])
  return rm.code === 0
    ? { status: 'ok', detail: 'worktree 已清理（门禁产物留在 regression/artifacts 与报告里）' }
    : { status: 'skip', detail: `worktree 清理失败（${rm.out.split('\n')[0]}）——已尝试 prune` }
}

function runStructuralGate(repo: string, run: NightRunRecord, opts: Opts): { status: NightRunStep['status']; detail: string } {
  if (!opts.project || !existsSync(opts.project)) {
    return { status: 'skip', detail: `未给工程路径（--project / RTL_REG_PROJECT）或路径不存在：${opts.project || '(空)'}` }
  }
  const files = collectRtl(opts.project)
  if (Object.keys(files).length === 0) return { status: 'skip', detail: `工程目录下没读到 RTL 文件：${opts.project}` }
  const report = evaluateGate({ files })
  run.gate = { errors: report.errors, warns: report.warns, files: Object.keys(files).length }
  const detail = `结构闸门：错误 ${report.errors} · 告警 ${report.warns} · 文件 ${Object.keys(files).length}`
  // 闸门命中是**工程现状**，不等于"夜间把东西改坏了"，因此不计入 failures（报告里单列）；
  // 但没有读出任何文件时是真失败（判据缺失），上面已经 skip 明说。
  return { status: 'ok', detail }
}

function guardCheckStep(repo: string, run: NightRunRecord, before: GuardSnapshot): { status: NightRunStep['status']; detail: string } {
  const after = snapshotGuards(repo)
  const violations = diffGuards(before, after)
  run.guardViolations = violations.map(v => ({ path: v.path, kind: v.kind, why: v.why }))
  run.guardSnapshotSize = snapshotSize(before)
  if (violations.length === 0) return { status: 'ok', detail: `守护清单守住（${snapshotSize(before)} 个条目哈希一致）` }
  return { status: 'fail', detail: `守护清单被破坏 ${violations.length} 处：${violations.slice(0, 3).map(v => `${v.path}(${v.kind})`).join('、')}` }
}

function finishRun(repo: string, run: NightRunRecord, runDir: string, opts: Opts, alreadyCheckedGuards: boolean, before: GuardSnapshot | null): void {
  if (!alreadyCheckedGuards && before) guardCheckStep(repo, run, before)
  const finishedAt = new Date()
  run.finishedAt = finishedAt.toISOString()
  run.tokensUsed = opts.tokens
  const budget = evaluateNightBudget({
    startedAtMs: Date.parse(run.startedAt),
    nowMs: finishedAt.getTime(),
    budget: run.budget,
    tokensUsed: run.tokensUsed,
  })
  if (budget.stop && run.stopReason === '') run.stopReason = budget.reason
  if (run.status === 'running') {
    run.status = run.stopReason !== '' ? 'stopped' : (run.failures.length > 0 ? 'failed' : 'done')
  }
  const md = buildNightReportMarkdown(run)
  writeFileSync(join(runDir, 'report.md'), md, 'utf-8')
  writeRun(run, runDir)
  log(`\n报告已写入：${join(runDir, 'report.md')}`)
  log(`运行记录：${join(runDir, 'run.json')}`)
}

// ---------- 主流程 ----------

function cmdList(): void {
  log('夜间任务模板：')
  for (const t of NIGHT_TEMPLATES) {
    log(`  ${t.id}  ${t.name}${t.automated ? '（全自动）' : '（需模型：prepare → agent → finish）'}`)
    log(`      ${t.goal}`)
    log(`      预算：墙钟 ${t.budget.wallClockMinutes} 分钟 · token ${t.budget.maxTokens}`)
  }
}

function main(): void {
  const { cmd, id, runId, opts } = parseArgs(process.argv.slice(2))

  if (cmd === '--list' || cmd === 'list') { cmdList(); return }

  if (cmd === '--prompt') {
    const tplId = id || 'T1'
    if (!isNightTemplateId(tplId)) { console.error(`未知模板：${tplId}（可用：${NIGHT_TEMPLATES.map(t => t.id).join('、')}）`); process.exit(2) }
    console.log(buildNightPrompt(tplId, { repoRoot: opts.repo }))
    return
  }

  if (cmd === 'run' || cmd === 'prepare') {
    if (!isNightTemplateId(id)) { console.error(`未知模板：${id}（可用：${NIGHT_TEMPLATES.map(t => t.id).join('、')}）`); process.exit(2) }
    const tpl = getNightTemplate(id)!
    const tplId = id as NightTemplateId
    if (cmd === 'run' && !tpl.automated) {
      console.error(`模板 ${tplId} 需要模型参与：请用 \`prepare ${tplId}\`（备好 worktree 与任务清单）→ 做完 → \`finish <runId>\``)
      process.exit(2)
    }
    const budget = {
      wallClockMinutes: opts.maxMin !== undefined && Number.isFinite(opts.maxMin) ? opts.maxMin : tpl.budget.wallClockMinutes,
      maxTokens: opts.maxTokens !== undefined && Number.isFinite(opts.maxTokens) ? opts.maxTokens : tpl.budget.maxTokens,
    }
    const runDir = runDirOf(opts.repo, opts.date)
    mkdirSync(runDir, { recursive: true })
    const worktree = join(runDir, 'wt')

    const head = git(opts.repo, ['rev-parse', 'HEAD']).out
    if (!/^[0-9a-f]{7,40}$/.test(head)) {
      console.error(`不是 git 仓库（读不到 HEAD）：${opts.repo}`)
      process.exit(2)
    }
    const run = newRun(tplId, opts.date, opts.repo, worktree, head, budget)
    writeRun(run, runDir)

    log(`夜间任务 ${tplId} ${tpl.name}`)
    log(`工程根：${opts.repo}`)
    log(`运行目录：${runDir}`)
    log(`预算：墙钟 ${budget.wallClockMinutes} 分钟 · token ${budget.maxTokens}${opts.dryRun ? '（dry-run）' : ''}`)

    let before: GuardSnapshot | null = null
    step(run, 'preflight', () => {
      const dirty = git(opts.repo, ['status', '--porcelain']).out.split('\n').filter(Boolean)
      run.limits = addStandardLimits(run, dirty.length)
      return { status: 'ok', detail: `HEAD ${head.slice(0, 12)} · 未提交改动 ${dirty.length} 处` }
    })

    step(run, 'guards-before', () => {
      before = snapshotGuards(opts.repo)
      writeSnapshot(runDir, before)
      return { status: 'ok', detail: `守护快照 ${snapshotSize(before)} 个条目（已落盘 guards-before.json）` }
    })

    step(run, 'worktree', () => prepareWorktree(opts.repo, run, opts.noWorktree, opts.dryRun))

    if (cmd === 'run') {
      const elapsed = Date.now() - Date.parse(run.startedAt)
      step(run, 'regression', () => runRegression(opts.repo, run, opts, budget.wallClockMinutes * 60_000 - elapsed))
      step(run, 'worktree-contract', () => runWorktreeContract(opts.repo, run))
      step(run, 'structural-gate', () => runStructuralGate(opts.repo, run, opts))
    } else {
      // prepare：写任务清单，等会话里的 agent 干完再 finish
      const t = tplId
      const tasksPath = join(runDir, t === 'T2' ? 'tasks.md' : 'prompt.md')
      const lines = [
        `# 夜间任务 ${t} ${tpl.name}`,
        '',
        `目标：${tpl.goal}`,
        '',
        '## 步骤',
        ...tpl.steps.map((s, i) => `${i + 1}. ${s}`),
        '',
        '## 护栏',
        ...tpl.guardedNotes.map(s => `- ${s}`),
        '',
        `## 预算`,
        `墙钟 ${budget.wallClockMinutes} 分钟 · token ${budget.maxTokens}`,
        '越界即停手，把原因如实写进报告。',
        '',
        `## 收工`,
        '```bash',
        `bash rtlcockpit/scripts/night-run.sh finish ${run.runId} --tokens <本次实际 token>`,
        '```',
        '',
      ]
      writeFileSync(tasksPath, lines.join('\n'), 'utf-8')
      run.steps.push({ name: 'prepare', status: 'ok', durationMs: 0, detail: `任务清单：${relative(opts.repo, tasksPath)}` })
      writeRun(run, runDir)
      log(`\n任务清单已写入：${tasksPath}`)
      log(`runId：${run.runId}（做完后 finish 收工）`)
      // prepare 不写报告（还没干完）；finish 时才出报告
      return
    }

    step(run, 'guards-after', () => guardCheckStep(opts.repo, run, before as GuardSnapshot))
    step(run, 'worktree-cleanup', () => cleanupWorktree(opts.repo, run, opts, !!tpl.automated ? false : true))
    finishRun(opts.repo, run, runDir, opts, true, before)
    // 退出码判据收敛到 core 的纯函数（曾被 T2 实测抓到"熔断却 exit 0"）
    process.exit(nightRunExitCode(run))
  }

    if (cmd === 'finish') {
      const found = findRun(opts.repo, runId)
      if (!found) { console.error(`找不到 runId：${runId}`); process.exit(2) }
      const { run, dir } = found
      run.tokensUsed = opts.tokens
      if (opts.finishStatus === 'failed' && run.failures.length === 0) run.failures.push('会话方标记本次为失败（--status failed）')
      const before = readSnapshot(dir)
      step(run, 'guards-after', () => {
        if (before === null) {
          // 没有开工快照就不能声称"守住了"——只能如实说"没证据"，并记成失败
          return { status: 'fail', detail: '找不到 prepare 时的守护快照（guards-before.json），无法证明守护清单未被改动' }
        }
        return guardCheckStep(opts.repo, run, before)
      })
      // T2/T3 的产物在 worktree 里，默认保留（--keep-worktree 是默认行为的显式写法）
      step(run, 'worktree-cleanup', () => cleanupWorktree(opts.repo, run, opts, true))
      finishRun(opts.repo, run, dir, opts, true, null)
      process.exit(nightRunExitCode(run))
    }

  console.error(`未知子命令：${cmd}`)
  console.error('用法：night-run.sh [--list | --prompt <id> | run <id> | prepare <id> | finish <runId>]')
  process.exit(2)
}

main()
