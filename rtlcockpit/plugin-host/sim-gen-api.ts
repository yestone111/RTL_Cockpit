// 自动仿真（P2b）：**生成 wrapper TB → verilator 编译运行 → 写 LCOV 覆盖率**（2026-10-21，R52）
//
// 用户需求："rtlcockpit 中好像没有点击就能仿真的按钮" → 选方案 3：先把"没有 TB 也能点"做出来。
//
// 为什么在宿主端做：浏览器不能 spawn 进程；verilator 只能在本机跑。
// 中间产物一律落 `<工程根>/.rtlcockpit/cache/sim/`（不往 RTL 工程里堆文件），
// 覆盖率写 `<工程根>/.rtlcockpit/coverage/lcov.info`（与 P1 面板同一条约定路径）。
//
// 诚实边界：
//   · 生成的 TB 是**冒烟/激励级**（端口级驱动，没有协议级握手时序）→ 结果里如实带上 `level: 'smoke'`；
//   · 编译/运行失败**把编译器与仿真的输出尾部原样返回**（不吞、不美化）；
//   · 找不到模块 / 工程里没有可编译文件 / verilator 不存在 → 明确报错并给出下一步建议；
//   · 只支持 **verilator**（本机有 5.052；iverilog 不支持 --coverage-line 这套 LCOV 导出）。

import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { buildProject } from '../src/core/project'
import { generateWrapperTb } from '../src/core/tbGen'
import { metaComment } from '../src/core/coverage'

const execFileP = promisify(execFile)

export interface SimGenRequest {
  projectRoot: string
  module: string
  defines?: Record<string, string>
  cycles?: number
  clkPeriodNs?: number
  resetCycles?: number
  timeoutSec?: number
}

export interface SimGenResult {
  ok: boolean
  /** 生成的 TB 路径（相对工程根） */
  tbPath?: string
  /** 覆盖率文件路径（相对工程根） */
  lcovPath?: string
  /** verilator 版本 / 编译日志尾部 / 运行日志尾部（失败时一定有） */
  compileTail?: string
  runTail?: string
  durationMs?: number
  /** 生成器给出的警告（位宽兜底、inout 不驱动等）——**要显示给用户** */
  tbWarnings?: string[]
  clocks?: string[]
  resets?: { name: string; activeLow: boolean }[]
  level?: 'smoke'
  error?: string
  hint?: string
}

const RTL_EXT = new Set(['.v', '.sv', '.svh', '.vh'])
const SKIP_DIRS = new Set(['.git', '.rtlcockpit', 'syn', 'doc', 'obj_dir', 'tb', 'sim', 'node_modules'])

/** 收集工程里的 RTL 文件（相对路径）与 include 目录 */
function collectRtl(root: string): { files: string[]; incDirs: string[] } {
  const files: string[] = []
  const incDirs = new Set<string>()
  const walk = (dir: string, depth: number): void => {
    if (depth > 8) return
    let entries: string[]
    try { entries = readdirSync(dir) } catch { return }
    for (const e of entries) {
      const p = join(dir, e)
      let st
      try { st = statSync(p) } catch { continue }
      if (st.isDirectory()) {
        if (SKIP_DIRS.has(e)) continue
        walk(p, depth + 1)
        continue
      }
      const ext = extname(e).toLowerCase()
      if (!RTL_EXT.has(ext)) continue
      const rel = relative(root, p).split(sep).join('/')
      files.push(rel)
      if (ext === '.svh' || ext === '.vh') {
        const d = relative(root, dirname(p)).split(sep).join('/')
        incDirs.add(d === '' ? '.' : d)
      }
    }
  }
  walk(root, 0)
  return { files, incDirs: [...incDirs].sort() }
}

const tail = (s: string, n = 4000): string => (s.length > n ? `…（前 ${s.length - n} 字符已省略）\n${s.slice(-n)}` : s)

/**
 * 跑一次"自动 TB + verilator + 覆盖率"。
 *
 * 流程：找模块 → 生成 TB → 写盘 → 编译（--binary --timing --coverage-line --coverage-toggle）
 *      → 运行（超时）→ `verilator_coverage --write-info` → 在 lcov 头部写元信息注释。
 */
export async function handleSimGen(req: SimGenRequest): Promise<{ code: number; body: SimGenResult }> {
  const t0 = Date.now()
  const root = resolve(req.projectRoot ?? '')
  if (!req.projectRoot) return { code: 400, body: { ok: false, error: '缺少 projectRoot' } }
  if (!existsSync(root)) return { code: 400, body: { ok: false, error: `工程根不存在：${root}` } }
  if (!req.module) return { code: 400, body: { ok: false, error: '缺少 module' } }

  // ① 读工程文件 + 找模块（用与 UI 完全相同的解析器，避免"两套语义"）
  const { files, incDirs } = collectRtl(root)
  if (files.length === 0) {
    return { code: 400, body: { ok: false, error: `工程里没找到 RTL 文件（.v/.sv/.svh/.vh）：${root}` } }
  }
  const content: Record<string, string> = {}
  for (const f of files) {
    if (f.endsWith('.svh') || f.endsWith('.vh')) continue      // 头文件只作为 include 源
    try { content[f] = readFileSync(join(root, f), 'utf-8') } catch { /* 读不到就跳过 */ }
  }
  const proj = buildProject(content, { defines: req.defines ?? {} })
  const mod = proj.allModules.find(m => m.moduleName === req.module)
  if (!mod) {
    const near = proj.allModules.map(m => m.moduleName).filter(n => n.includes(req.module)).slice(0, 5)
    return {
      code: 400,
      body: {
        ok: false,
        error: `工程里找不到模块 ${req.module}`,
        hint: near.length > 0 ? `相近的模块名：${near.join('、')}` : `工程里共 ${proj.allModules.length} 个模块`,
      },
    }
  }
  const modSrc = content[mod.file]
  if (modSrc === undefined) {
    return { code: 400, body: { ok: false, error: `模块 ${req.module} 的文件读不到：${mod.file}` } }
  }

  // ② 生成 TB
  const gen = generateWrapperTb(mod, {
    source: modSrc,
    cycles: req.cycles ?? 32,
    clkPeriodNs: req.clkPeriodNs ?? 10,
    resetCycles: req.resetCycles ?? 4,
    dumpVcd: false,
  })
  const cacheDir = join(root, '.rtlcockpit', 'cache', 'sim')
  mkdirSync(cacheDir, { recursive: true })
  const tbAbs = join(cacheDir, `${gen.tbName}.sv`)
  writeFileSync(tbAbs, gen.code)

  // ③ verilator 编译
  const sources = files.filter(f => !f.endsWith('.svh') && !f.endsWith('.vh'))
  const defArgs = Object.entries(req.defines ?? {}).map(([k, v]) => `-D${k}${v === '' ? '' : `=${v}`}`)
  const incArgs = incDirs.map(d => (d === '.' ? `-I${cacheDir}` : `-I${join(root, d)}`))
  const args = [
    '--binary', '--timing', '--coverage-line', '--coverage-toggle', '-Wno-fatal',
    '--top-module', gen.tbName, '-o', 'sim_auto',
    ...defArgs, ...incArgs,
    tbAbs, ...sources.map(f => join(root, f)),
  ]
  let compileTail = ''
  try {
    const { stdout, stderr } = await execFileP('verilator', args, {
      cwd: cacheDir, timeout: Math.max(30, (req.timeoutSec ?? 180)) * 1000, maxBuffer: 32 * 1024 * 1024,
    })
    compileTail = tail(`${stdout}\n${stderr}`)
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string }
    return {
      code: 200,
      body: {
        ok: false,
        tbPath: relative(root, tbAbs).split(sep).join('/'),
        tbWarnings: gen.warnings,
        clocks: gen.clocks,
        resets: gen.resets.map(r => ({ name: r.name, activeLow: r.activeLow })),
        compileTail: tail(`${err.stdout ?? ''}\n${err.stderr ?? ''}\n${err.message ?? ''}`),
        durationMs: Date.now() - t0,
        error: 'verilator 编译失败',
        hint: '看 compileTail 的第一条错误；常见原因：缺 include 目录、位宽参数没传、用了 verilator 不支持的语法',
      },
    }
  }

  // ④ 运行仿真（--binary 产物在 <cacheDir>/obj_dir/sim_auto）
  const exe = join(cacheDir, 'obj_dir', 'sim_auto')
  if (!existsSync(exe)) {
    return { code: 200, body: { ok: false, error: `编译产物不存在：${exe}`, compileTail, durationMs: Date.now() - t0 } }
  }
  let runTail = ''
  try {
    const { stdout, stderr } = await execFileP(exe, [], {
      cwd: cacheDir, timeout: Math.max(10, (req.timeoutSec ?? 180)) * 1000, maxBuffer: 32 * 1024 * 1024,
    })
    runTail = tail(`${stdout}\n${stderr}`)
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string; message?: string }
    return {
      code: 200,
      body: {
        ok: false, tbPath: relative(root, tbAbs).split(sep).join('/'), compileTail, runTail: tail(`${err.stdout ?? ''}\n${err.stderr ?? ''}`),
        durationMs: Date.now() - t0, error: '仿真运行失败（或超时）',
        hint: '看 runTail；如果是 $finish 没到就超时，调大 timeoutSec 或减少 cycles',
      },
    }
  }

  // ⑤ 覆盖率导出（元信息写在文件头，供面板做"宏集合一致性"检查）
  const covDir = join(root, '.rtlcockpit', 'coverage')
  mkdirSync(covDir, { recursive: true })
  const lcovAbs = join(covDir, 'lcov.info')
  const datPath = join(cacheDir, 'coverage.dat')
  if (!existsSync(datPath)) {
    writeFileSync(lcovAbs, `# rtlcockpit-meta: ${JSON.stringify({ tool: 'verilator', tb: gen.tbName, collectedAt: new Date().toISOString(), defines: req.defines ?? {}, note: '自动 TB 冒烟级' })}\n`)
    return {
      code: 200,
      body: {
        ok: false, tbPath: relative(root, tbAbs).split(sep).join('/'), compileTail, runTail,
        durationMs: Date.now() - t0,
        error: '仿真跑完了但没有生成 coverage.dat（verilator 覆盖率未启用？）',
        hint: '确认 verilator 支持 --coverage-line；也可以先手动跑一遍看 obj_dir 里有没有 coverage.dat',
      },
    }
  }
  const infoTmp = join(cacheDir, 'lcov.raw.info')
  try {
    await execFileP('verilator_coverage', ['--write-info', infoTmp, datPath], {
      cwd: cacheDir, timeout: 60_000, maxBuffer: 32 * 1024 * 1024,
    })
  } catch (e) {
    const err = e as { stdout?: string; stderr?: string }
    return {
      code: 200,
      body: {
        ok: false, tbPath: relative(root, tbAbs).split(sep).join('/'), compileTail, runTail,
        durationMs: Date.now() - t0,
        error: 'verilator_coverage --write-info 失败',
        hint: tail(`${err.stdout ?? ''}\n${err.stderr ?? ''}`),
      },
    }
  }
  const ver = await execFileP('verilator', ['--version'], { timeout: 15_000 }).then(r => r.stdout.trim()).catch(() => 'verilator')
  const meta = metaComment({
    tool: ver, tb: gen.tbName, collectedAt: new Date().toISOString(),
    defines: req.defines ?? {}, note: '自动 wrapper TB（冒烟级，端口级激励）',
  })
  // 丢掉"我们自己生成的 TB"那一段（它也在 .rtlcockpit/cache 下）：
  // 面板应该显示被验模块的覆盖率，而不是把自动 TB 当成工程文件列出来
  const raw = readFileSync(infoTmp, 'utf-8')
  const kept: string[] = []
  let block: string[] = []
  const flush = (): void => {
    if (block.length === 0) return
    const sf = block.find(l => l.startsWith('SF:'))?.slice(3) ?? ''
    const isGenerated = sf.includes('/.rtlcockpit/') || sf.includes('\\\.rtlcockpit\\')
    if (!isGenerated) kept.push(...block)
    block = []
  }
  for (const line of raw.split('\n')) {
    if (line.startsWith('SF:')) { flush(); block = [line]; continue }
    if (block.length > 0) block.push(line)
  }
  flush()
  writeFileSync(lcovAbs, `${meta}\n${kept.join('\n')}\n`)

  return {
    code: 200,
    body: {
      ok: true,
      tbPath: relative(root, tbAbs).split(sep).join('/'),
      lcovPath: relative(root, lcovAbs).split(sep).join('/'),
      compileTail, runTail,
      durationMs: Date.now() - t0,
      tbWarnings: gen.warnings,
      clocks: gen.clocks,
      resets: gen.resets.map(r => ({ name: r.name, activeLow: r.activeLow })),
      level: 'smoke',
    },
  }
}
