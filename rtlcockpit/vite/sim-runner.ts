// 仿真实跑中间件：POST /api/sim/run
// Windows 使用 MSYS2 bash；Linux/macOS 使用 /bin/bash。
// 由 core/sim.ts 的后端规划步骤，这里负责启动 shell 逐步执行；DSH 形态可替换为 host 等价物。

import { spawn } from 'node:child_process'
import path from 'node:path'
import type { Connect, Plugin } from 'vite'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { SIM_BACKENDS } from '../src/core/sim'
import type { SimBackendId, SimPlatform, SimRunRequest } from '../src/core/sim'

interface RunBody {
  backend: SimBackendId
  files: string[]
  testbench: string
  top?: string
  timeoutSec?: number
  msys2Root?: string
  questaHome?: string
  projectRoot?: string
  outDir?: string
  inlineFiles?: { path: string; content: string }[]
}

interface StepResult {
  title: string
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut?: boolean
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = ''
    req.on('data', (c: Buffer) => {
      data += c.toString()
      if (data.length > 4 * 1024 * 1024) reject(new Error('请求体过大'))
    })
    req.on('end', () => resolve(data))
    req.on('error', reject)
  })
}

function runStep(
  shellExe: string,
  shellArgs: string[],
  script: string,
  timeoutSec: number,
): Promise<Omit<StepResult, 'title'>> {
  return new Promise(resolve => {
    const child = spawn(shellExe, [...shellArgs, script], { windowsHide: true })
    let stdout = ''
    let stderr = ''
    let done = false
    const finish = (exitCode: number | null, timedOut = false) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve({ exitCode, stdout: stdout.slice(-64 * 1024), stderr: stderr.slice(-64 * 1024), timedOut })
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish(null, true)
    }, timeoutSec * 1000)
    child.stdout.on('data', (c: Buffer) => { stdout += c.toString() })
    child.stderr.on('data', (c: Buffer) => { stderr += c.toString() })
    child.on('error', e => { stderr += String(e); finish(null) })
    child.on('close', code => finish(code))
  })
}

function currentPlatform(): SimPlatform {
  if (process.platform === 'win32' || process.platform === 'darwin') return process.platform
  if (process.platform === 'linux') return 'linux'
  return 'linux'
}

function isInside(parent: string, target: string): boolean {
  const rel = path.relative(parent, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function isSafeRelative(p: string): boolean {
  return !p.includes('..') && !path.isAbsolute(p)
}

async function handleRun(req: IncomingMessage, res: ServerResponse, publicDir: string) {
  const send = (code: number, body: unknown) => {
    res.statusCode = code
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.end(JSON.stringify(body))
  }
  let body: RunBody
  try {
    body = JSON.parse(await readBody(req)) as RunBody
  } catch {
    return send(400, { ok: false, error: '请求体不是合法 JSON' })
  }
  const backend = SIM_BACKENDS[body.backend]
  if (!backend) return send(400, { ok: false, error: `未知后端 ${String(body.backend)}` })
  if (!Array.isArray(body.files) || !body.testbench)
    return send(400, { ok: false, error: '缺少 files / testbench' })

  // 路径安全：工程根必须落在 publicDir 之内；输入文件必须是安全相对路径。
  const fsRoot = path.resolve(publicDir, body.projectRoot ?? 'sample-rtl')
  if (!isInside(path.resolve(publicDir), fsRoot))
    return send(400, { ok: false, error: 'projectRoot 越界' })
  for (const f of [...body.files, body.testbench])
    if (!isSafeRelative(f)) return send(400, { ok: false, error: `非法文件路径 ${f}` })
  for (const f of body.inlineFiles ?? [])
    if (!isSafeRelative(f.path)) return send(400, { ok: false, error: `非法内联文件路径 ${f.path}` })

  const platform = currentPlatform()
  let shellExe: string
  let shellArgs: string[]
  if (platform === 'win32') {
    const msys2Root = (body.msys2Root ?? 'G:/msys64').replace(/\\/g, '/').replace(/\/+$/, '')
    shellExe = `${msys2Root}/usr/bin/bash.exe`
    shellArgs = ['-lc']
  } else {
    shellExe = '/bin/bash'
    shellArgs = ['-c']
  }

  const timeoutSec = Math.min(Math.max(body.timeoutSec ?? 60, 5), 600)
  // 仿真输出目录：只接受宿主自己算出来的相对路径（cacheDir/sim）。
  // 防御性校验：相对、无 ..、且解析后仍在工程根内 —— 否则回落默认目录。
  const rawOut = (body.outDir ?? '').trim()
  const outDir = rawOut && isSafeRelative(rawOut) && isInside(fsRoot, path.resolve(fsRoot, rawOut))
    ? rawOut : undefined

  const simReq: SimRunRequest = {
    fsRoot,
    platform,
    files: body.files,
    testbench: body.testbench,
    top: body.top,
    toolHome: body.backend === 'questa' ? body.questaHome : undefined,
    inlineFiles: body.inlineFiles,
    outDir,
  }
  const steps = backend.plan(simReq)
  const results: StepResult[] = []
  const t0 = Date.now()
  for (const step of steps) {
    const r = await runStep(shellExe, shellArgs, step.script, timeoutSec)
    results.push({ title: step.title, ...r })
    if (r.exitCode !== 0) break // 编译失败不再运行
  }
  const compileOk = results[0]?.exitCode === 0
  const allOutput = results.map(r => `${r.stdout}\n${r.stderr}`).join('\n')
  const parsed = backend.parse(allOutput, compileOk)
  send(200, { ok: parsed.ok, backend: backend.id, steps: results, parsed, durationMs: Date.now() - t0 })
}

/** Vite 插件：开发服务器挂 /api/sim/run */
export function simRunnerPlugin(): Plugin {
  return {
    name: 'rtlcockpit-sim-runner',
    configureServer(server) {
      const publicDir = path.resolve(server.config.root, server.config.publicDir)
      const handler = (req: Connect.IncomingMessage, res: ServerResponse, next: () => void) => {
        if (req.url?.startsWith('/api/sim/run') && req.method === 'POST') {
          handleRun(req, res, publicDir).catch(e => {
            res.statusCode = 500
            res.end(JSON.stringify({ ok: false, error: String(e) }))
          })
        } else next()
      }
      server.middlewares.use(handler)
    },
  }
}
