// 仿真实跑客户端（v1.5 阶段 6b）：调用 /api/sim/run，把结果桥接成附录 A 的 SimReport

import type { CockpitConfig } from '../core/config'
import type { SimReport } from '../core/reports'
import { parsedToReport, resolveSimOutDir } from '../core/sim'
import type { ParsedSim } from '../core/sim'
import { API_BASE } from '../core/apiBase'

export interface LiveSimResponse {
  ok: boolean
  backend: string
  steps: { title: string; exitCode: number | null; stdout: string; stderr: string; timedOut?: boolean }[]
  parsed: ParsedSim
  durationMs: number
  error?: string
}

export interface LiveSimOutcome {
  report: SimReport
  backend: string
  durationMs: number
  /** 编译步骤是否通过（SpecLens 语法筛选用） */
  compileOk: boolean
  /** 失败时的可读原因（编译错误摘要 / 超时等） */
  failure?: string
}

export async function runLiveSim(
  cfg: CockpitConfig,
  extraSources: string[] = [],
  inlineFiles?: { path: string; content: string }[],
): Promise<LiveSimOutcome> {
  const backend = ['icarus', 'verilator', 'questa'].includes(cfg.sim.defaultBackend)
    ? cfg.sim.defaultBackend
    : 'icarus'
  const body = {
    backend,
    files: [...cfg.sim.sources, ...extraSources],
    testbench: cfg.sim.testbench,
    top: cfg.sim.top || undefined,
    timeoutSec: cfg.sim.processTimeout,
    msys2Root: cfg.sim.msys2Root,
    questaHome: cfg.sim.questaHome,
    projectRoot: cfg.paths.projectRoot.replace(/\/+$/, ''),
    // 中间产物落到配置的缓存目录（默认 .rtlcockpit/cache/sim），不堆在 RTL 工程里
    outDir: resolveSimOutDir(cfg.paths.cacheDir),
    inlineFiles,
  }
  let res: Response
  try {
    res = await fetch(`${API_BASE}/sim/run`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
  } catch (e) {
    throw new Error(`无法连接仿真实跑服务（dev 服务器中间件）：${String(e)}`)
  }
  const j = (await res.json()) as LiveSimResponse
  if (j.error) throw new Error(j.error)

  const failedStep = j.steps.find(s => s.exitCode !== 0)
  const failure = failedStep
    ? `${failedStep.title}失败${failedStep.timedOut ? '（超时）' : `（退出码 ${failedStep.exitCode ?? '?'}）`}：` +
      (failedStep.stderr || failedStep.stdout).split('\n').filter(l => /error|Error|失败/.test(l)).slice(0, 3).join(' ').slice(0, 300)
    : j.parsed.tests && j.parsed.tests.passed < j.parsed.tests.total
      ? `用例未全过：${j.parsed.tests.passed}/${j.parsed.tests.total}`
      : undefined

  const rawLog = j.steps.map(s => `${s.stdout}\n${s.stderr}`).join('\n')
  return {
    report: parsedToReport(j.backend as SimReport['tool'], j.parsed, rawLog),
    backend: j.backend,
    durationMs: j.durationMs,
    compileOk: j.steps[0]?.exitCode === 0,
    failure,
  }
}
