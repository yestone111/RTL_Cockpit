// Vibe Coding 真实模型桥接中间件
//
// 模型策略：不自己配 endpoint / key，而是调用本地 DSH 的一次性 profile `rtl`
// （dsh-base + dsh-headless + 当前 provider 插件），从而使用 DSH 当前配置的模型。
//
//   GET  /api/vibe/health        → { available, model }
//   POST /api/vibe/chat { task } → { ok, text } | { ok:false, error }
//
// DSH 路径解析：优先环境变量 DSH_BIN；否则用 PATH 上的 `dsh`（spawn 时直接
// 解析绝对路径，避免 shell 依赖）。

import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Plugin } from 'vite'

const PROFILE = process.env.DSH_VIBE_PROFILE ?? 'rtl'
const TIMEOUT_MS = 180_000

let cachedBin: string | null = null

/** 解析 dsh 可执行文件：DSH_BIN 优先，否则用 shell 的 command -v dsh */
function resolveDshBin(): Promise<string> {
  if (process.env.DSH_BIN) return Promise.resolve(process.env.DSH_BIN)
  return new Promise<string>(resolvePromise => {
    const res = spawn('bash', ['-lc', 'command -v dsh'])
    let out = ''
    res.stdout.on('data', d => { out += d.toString() })
    res.on('close', code => resolvePromise(code === 0 ? out.trim() : ''))
  })
}

async function dshBin(): Promise<string> {
  if (cachedBin !== null) return cachedBin
  cachedBin = await resolveDshBin()
  return cachedBin
}

async function readCurrentModel(): Promise<{ provider?: string; model?: string }> {
  try {
    const home = process.env.DSH_HOME ?? join(process.env.HOME ?? '', '.dsh')
    const raw = await readFile(join(home, 'settings.yaml'), 'utf-8')
    // 按行匹配，避免 provider 行里出现 model: 时被误匹配
    let provider: string | undefined
    let model: string | undefined
    for (const line of raw.split('\n')) {
      const pm = /^\s*provider:\s*(\S+)/.exec(line)
      const mm = /^\s*model:\s*(\S+)/.exec(line)
      if (pm) provider = pm[1]
      if (mm) model = mm[1]
    }
    return { provider, model }
  } catch {
    return {}
  }
}

/** 调用 dsh --profile <rtl> "<task>"，收集 stdout 作为最终回复 */
function runHeadless(bin: string, task: string): Promise<{ ok: boolean; text: string; error?: string }> {
  return new Promise(resolve => {
    const child = spawn(bin, ['--profile', PROFILE, task], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolve({ ok: false, text: '', error: '模型调用超时' })
    }, TIMEOUT_MS)

    child.stdout.on('data', d => { stdout += d.toString() })
    child.stderr.on('data', d => { stderr += d.toString() })
    child.on('error', e => {
      clearTimeout(timer)
      resolve({ ok: false, text: '', error: String(e?.message ?? e) })
    })
    child.on('close', code => {
      clearTimeout(timer)
      if (code === 0) resolve({ ok: true, text: stdout.trim() })
      else {
        const tail = stderr.split('\n').filter(Boolean).slice(-3).join(' ')
        resolve({ ok: false, text: '', error: tail || `exit ${code}` })
      }
    })
  })
}

export function vibeApiPlugin(): Plugin {
  return {
    name: 'rtlcockpit-vibe-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url ?? ''
        if (!url.startsWith('/api/vibe/')) { next(); return }

        try {
          if (url.startsWith('/api/vibe/health') && req.method === 'GET') {
            const bin = await dshBin()
            const model = await readCurrentModel()
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            res.end(JSON.stringify({
              available: !!bin,
              profile: PROFILE,
              ...model,
            }))
            return
          }

          if (url.startsWith('/api/vibe/chat') && req.method === 'POST') {
            const body = await new Promise<string>((resolveBody, rejectBody) => {
              let data = ''
              req.on('data', c => { data += c })
              req.on('end', () => resolveBody(data))
              req.on('error', rejectBody)
            })
            const parsed = JSON.parse(body || '{}') as { task?: string }
            const task = (parsed.task ?? '').toString()
            if (!task.trim()) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, error: '缺少 task' }))
              return
            }
            const bin = await dshBin()
            if (!bin) {
              res.statusCode = 503
              res.end(JSON.stringify({ ok: false, error: '未找到 dsh 可执行文件（设置 DSH_BIN）' }))
              return
            }
            const result = await runHeadless(bin, task)
            res.setHeader('Content-Type', 'application/json; charset=utf-8')
            res.end(JSON.stringify(result))
            return
          }

          next()
        } catch (e) {
          res.statusCode = 500
          res.end(JSON.stringify({ ok: false, error: String(e?.message ?? e) }))
        }
      })
    },
  }
}
