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
      resolve({ ok: false, text: '', error: errMsg(e) })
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


/** 统一的异常取文本：strict 下 catch 变量是 unknown，不能直接访问 .message */
function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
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
            // 与插件形态（plugin-host/entry.ts）保持同一份响应形状（红线 6：两形态 API 等价）。
            // dev 形态拿不到宿主进程内的 agentDefaultModel —— 它自己就是被 spawn 的那个 profile，
            // 所以按定义不存在“漂移”，只如实标注来源。
            res.end(JSON.stringify({
              available: !!bin,
              profile: PROFILE,
              provider: model.provider,
              model: model.model,
              source: 'settings',
              message: model.provider || model.model
                ? `DSH 当前模型：${[model.provider, model.model].filter(Boolean).join('/')}（来源：${PROFILE} profile 配置）`
                : '未能读取模型配置',
              drift: false,
              chatProfile: PROFILE,
              chatProvider: model.provider,
              chatModel: model.model,
              // dev 形态跑在 Vite 进程里，**没有**宿主 ctx → 进程内能力一律不可用。
              // 形状与插件形态保持一致（红线 6），差异只用能力字段如实表达。
              mode: 'headless',
              capabilities: {
                inProcessLlm: false,
                agentDefaultModel: false,
                tools: false,
                plannedMode: 'headless',
              },
              config: { note: 'dev 形态无插件 Config；宿主策略项在 .dsh/profiles/*/cordis.patch.yml 里配' },
            }))
            return
          }

          // 与插件形态同协议的流式端点（dev 无宿主 ctx.llm → 一律 headless，
          // 能力字段如实标注；前端因此只有一套消费逻辑）
          if (url.startsWith('/api/vibe/chat/stream') && req.method === 'POST') {
            const body = await new Promise<string>((resolveBody, rejectBody) => {
              let data = ''
              req.on('data', c => { data += c })
              req.on('end', () => resolveBody(data))
              req.on('error', rejectBody)
            })
            let parsed: { task?: string } = {}
            try { parsed = JSON.parse(body || '{}') as { task?: string } } catch { /* 非法 JSON 走下面的缺 task 分支 */ }
            const task = (parsed.task ?? '').toString()
            res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
            res.setHeader('Cache-Control', 'no-store')
            res.setHeader('X-RTLCockpit-Mode', 'headless')
            const frame = (o: unknown): string => JSON.stringify(o) + '\n'
            if (!task.trim()) {
              res.end(frame({ type: 'error', message: '缺少 task', code: 'BAD_REQUEST' }) + frame({ type: 'done' }))
              return
            }
            const bin = await dshBin()
            if (!bin) {
              res.end(frame({ type: 'error', message: '未找到 dsh 可执行文件（设置 DSH_BIN）', code: 'NO_DSH' }) + frame({ type: 'done' }))
              return
            }
            const result = await runHeadless(bin, task)
            if (result.ok && result.text) res.write(frame({ type: 'delta', text: result.text }))
            else res.write(frame({ type: 'error', message: result.error ?? '模型调用失败' }))
            res.end(frame({ type: 'done' }))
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
          res.end(JSON.stringify({ ok: false, error: errMsg(e) }))
        }
      })
    },
  }
}
