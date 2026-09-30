// RTLCockpit DSH 插件 —— 宿主半（Cordis 插件）
//
// 职责：
//   1. /rtlcockpit 前缀同源提供生产构建静态资源（含示例工程）；
//   2. /api/rtlcockpit/* 提供运行时 API：
//      - vibe/chat + vibe/health：spawn `dsh --profile rtl`，复用 DSH 当前模型；
//      - sim/run：core/sim.ts 规划 + /bin/bash 执行（Icarus/Verilator/QuestaSim）；
//      - fs/*：真实目录浏览/读写；
//      - workspace/tree：真实目录递归树。
//
// 模型策略：不自建任何模型端点 / key。

import { spawn } from 'node:child_process'
import { createReadStream, existsSync } from 'node:fs'
import { stat, readdir, readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, join, normalize, relative, resolve, isAbsolute, sep, posix } from 'node:path'
import { fileURLToPath } from 'node:url'
import { SIM_BACKENDS } from '../src/core/sim'
import { deriveModelInfo } from '../src/core/modelInfo'
import {
  chooseVibeMode, encodeVibeFrame, framesFromChunk,
  type VibeFrame, type VibeMode, type VibeRequestMessage,
} from '../src/core/vibeRequest'
import type { SimBackendId, SimPlatform, SimRunRequest } from '../src/core/sim'
import { IGNORED_DIRS } from '../src/core/fileTree'

// ---------- 路径定位 ----------

const here = dirname(fileURLToPath(import.meta.url))          // <pkg>/lib
const PKG_ROOT = resolve(here, '..')
const STATIC_DIR = join(PKG_ROOT, 'static')
const SAMPLE_DIR = join(PKG_ROOT, 'sample-rtl')

// 本地免 root 安装的 Icarus（见环境配置步骤）
const LOCAL_ICARUS_BIN = join(process.env.HOME ?? '', '.local', 'iverilog', 'usr', 'bin')
const DSH_VIBE_PROFILE = process.env.DSH_VIBE_PROFILE ?? 'rtl'

// ---------- 通用工具 ----------


/** 统一的异常取文本：strict 下 catch 变量是 unknown，不能直接访问 .message */
function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
function sendJson(res: any, code: number, body: unknown): void {
  res.statusCode = code
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}

function readBody(req: any, limitBytes = 8 * 1024 * 1024): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    let data = ''
    req.on('data', (c: Buffer) => {
      data += c.toString()
      if (data.length > limitBytes) rejectBody(new Error('请求体过大'))
    })
    req.on('end', () => resolveBody(data))
    req.on('error', rejectBody)
  })
}

function isInside(parent: string, target: string): boolean {
  const rel = relative(parent, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function isSafeRelativePath(p: string): boolean {
  return !p.includes('..') && !isAbsolute(p)
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.v': 'text/plain; charset=utf-8',
  '.sv': 'text/plain; charset=utf-8',
  '.vhd': 'text/plain; charset=utf-8',
}

function mimeOf(p: string): string {
  const ext = p.slice(p.lastIndexOf('.')).toLowerCase()
  return MIME[ext] ?? 'application/octet-stream'
}

function serveFile(res: any, abs: string, cacheImmutable = false): void {
  if (!existsSync(abs)) { sendJson(res, 404, { ok: false, error: 'not found' }); return }
  res.statusCode = 200
  res.setHeader('Content-Type', mimeOf(abs))
  if (cacheImmutable) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
  else res.setHeader('Cache-Control', 'no-cache')
  createReadStream(abs).pipe(res)
}

// ---------- 静态站点 ----------

async function handleStatic(req: any, res: any, pathname: string): Promise<void> {
  // strip '/rtlcockpit'
  let rest = decodeURIComponent(pathname.replace(/^\/rtlcockpit\/?/, ''))

  // 示例工程文件（manifest 回退路径 /rtlcockpit/sample-rtl/...）
  if (rest.startsWith('sample-rtl/')) {
    const rel2 = rest.slice('sample-rtl/'.length)
    if (!isSafeRelativePath(rel2)) { sendJson(res, 400, { ok: false, error: 'bad path' }); return }
    serveFile(res, join(SAMPLE_DIR, normalize(rel2)))
    return
  }

  if (rest === '') { serveFile(res, join(STATIC_DIR, 'index.html')); return }
  if (!isSafeRelativePath(rest)) { sendJson(res, 400, { ok: false, error: 'bad path' }); return }

  const candidate = join(STATIC_DIR, normalize(rest))
  if (isInside(STATIC_DIR, candidate) && existsSync(candidate) && (await stat(candidate)).isFile()) {
    // /assets/* 带内容哈希，永久缓存
    serveFile(res, candidate, posix.dirname(rest) === 'assets')
    return
  }
  // SPA 回退
  serveFile(res, join(STATIC_DIR, 'index.html'))
}

// ---------- Vibe（真实模型） ----------

/**
 * 兜底：从指定 profile 的 cordis.patch.yml 正则提取模型。
 *
 * 注意这里**只用于 chat profile（默认 rtl）**——它是另一个 profile 的配置文件，
 * 没有进程内服务可读。本 profile（插件所在 profile）的模型一律走
 * `ctx.agentDefaultModel.currentSelection()`，不再解析 YAML。
 */
async function readPatchModel(profile: string = DSH_VIBE_PROFILE): Promise<{ provider?: string; model?: string }> {
  const home = process.env.DSH_HOME ?? join(process.env.HOME ?? '', '.dsh')
  try {
    const raw = await readFile(join(home, 'profiles', profile, 'cordis.patch.yml'), 'utf-8')
    const lines = raw.split('\n')
    let inBlock = false
    let inConfig = false
    let provider: string | undefined
    let model: string | undefined
    for (const line of lines) {
      if (/^-\s+id:\s*agent-default-model\b/.test(line)) { inBlock = true; inConfig = false; continue }
      if (inBlock && /^-\s+id:/.test(line)) break
      if (inBlock && /^\s{0,4}config:\s*$/.test(line)) { inConfig = true; continue }
      if (inBlock && inConfig) {
        const pm = /^\s+provider:\s*(\S+)/.exec(line)
        const mm = /^\s+model:\s*(\S+)/.exec(line)
        if (pm) provider = pm[1]
        if (mm) model = mm[1]
      }
    }
    return { provider, model }
  } catch {
    return {}
  }
}

/** 兜底链：profile patch → settings.yaml[.imported]（进程内服务不可用时才走） */
async function readFallbackModel(): Promise<{ provider?: string; model?: string; source: 'profile-patch' | 'settings' }> {
  const explicit = await readPatchModel()
  if (explicit.provider || explicit.model) return { ...explicit, source: 'profile-patch' as const }

  const home = process.env.DSH_HOME ?? join(process.env.HOME ?? '', '.dsh')
  // settings.yaml 不存在时回退 settings.yaml.imported
  for (const name of ['settings.yaml', 'settings.yaml.imported']) {
    try {
      const raw = await readFile(join(home, name), 'utf-8')
      let provider: string | undefined
      let model: string | undefined
      for (const line of raw.split('\n')) {
        const pm = /^\s*provider:\s*(\S+)/.exec(line)
        const mm = /^\s*model:\s*(\S+)/.exec(line)
        if (pm) provider = pm[1]
        if (mm) model = mm[1]
      }
      if (provider || model) return { provider, model, source: 'settings' }
    } catch {
      /* try next */
    }
  }
  return { provider: undefined, model: undefined, source: 'settings' as const }
}

/** 进程内读取本 profile 的当前模型；服务缺失时返回 null（不抛） */
function readSelection(ctx: any): { provider?: string; model?: string; reasoningEffort?: string } | null {
  try {
    const svc = ctx?.get?.('agentDefaultModel')
    const sel = svc?.currentSelection?.()
    if (sel && (sel.provider || sel.model)) return sel
    return null
  } catch {
    return null
  }
}

/** 汇总模型信息（进程内优先 + 与 chat profile 比对漂移） */
async function resolveModelInfo(ctx: any) {
  const selection = readSelection(ctx)
  const fallback = selection ? undefined : await readFallbackModel()
  // chat profile 的模型只能读它的配置文件（另一个 profile，无进程内服务）
  const chat = await readPatchModel(DSH_VIBE_PROFILE)
  const report = deriveModelInfo(
    selection,
    chat.provider || chat.model ? chat : fallback,
    DSH_VIBE_PROFILE,
    fallback?.source === 'settings' ? 'settings' : 'profile-patch',
  )
  if (report.drift) {
    console.warn(`[rtlcockpit] ${report.message}`)
  }
  return report
}

function resolveDshBin(): Promise<string> {
  if (process.env.DSH_BIN) return Promise.resolve(process.env.DSH_BIN)
  return new Promise((resolvePromise) => {
    const r = spawn('bash', ['-lc', 'command -v dsh'])
    let out = ''
    r.stdout.on('data', d => { out += d.toString() })
    r.on('close', code => resolvePromise(code === 0 ? out.trim() : ''))
  })
}

function runHeadless(bin: string, task: string)
  : Promise<{ ok: boolean; text: string; error?: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(bin, ['--profile', DSH_VIBE_PROFILE, task], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolvePromise({ ok: false, text: '', error: '模型调用超时' })
    }, 180_000)
    child.stdout.on('data', d => { stdout += d.toString() })
    child.stderr.on('data', d => { stderr += d.toString() })
    child.on('error', e => {
      clearTimeout(timer)
      resolvePromise({ ok: false, text: '', error: errMsg(e) })
    })
    child.on('close', code => {
      clearTimeout(timer)
      if (code === 0) resolvePromise({ ok: true, text: stdout.trim() })
      else {
        const tail = stderr.split('\n').filter(Boolean).slice(-3).join(' ')
        resolvePromise({ ok: false, text: '', error: tail || `exit ${code}` })
      }
    })
  })
}

/**
 * 能力探测（P1a-1）。
 *
 * 目的：在改 chat 路径**之前**先看清宿主到底提供了什么，避免"写完才发现服务不可用"。
 * 全部走 optional 访问（`ctx.get`），任何服务缺失都只让能力为 false，不影响插件加载。
 */
function probeCapabilities(ctx: any, config: any): {
  inProcessLlm: boolean
  agentDefaultModel: boolean
  tools: boolean
  plannedMode: VibeMode
  config: Record<string, unknown>
} {
  const llm = ctx?.get?.('llm')
  const adm = ctx?.get?.('agentDefaultModel')
  const tools = ctx?.get?.('tools')
  const selection = adm?.currentSelection?.()

  const inProcessLlm = typeof llm?.stream === 'function'
  const useInProcessLlm = config?.useInProcessLlm !== false
  return {
    inProcessLlm,
    agentDefaultModel: !!(selection && (selection.provider || selection.model)),
    tools: typeof tools?.register === 'function',
    // 注意：P1a-1 **尚未**切换 chat 路径，这只是"若切换将会走的链路"，不是当前生效链路。
    plannedMode: chooseVibeMode({
      llm: inProcessLlm,
      selection: !!(selection && (selection.provider || selection.model)),
      useInProcess: useInProcessLlm,
      dshBin: true, // 由调用方按实际探测覆盖
    }),
    config: {
      useInProcessLlm,
      chatTimeoutMs: config?.chatTimeoutMs ?? 0,
      maxContextTokens: config?.maxContextTokens ?? 12000,
      includeFileMode: config?.includeFileMode ?? 'cursor',
      rtlToolsEnabled: !!config?.rtlTools?.enabled,
    },
  }
}


/**
 * 进程内流式对话（P1a-2）。
 *
 * 与 spawn 路径的区别：
 *   · 不再每轮起进程（省 3–4s 冷启动）；
 *   · 真实 `usage`（含 cacheReadTokens）随帧下发 —— 成本第一次可度量；
 *   · 客户端断开即 `abort()` 模型调用，替代 180s 硬超时 + SIGKILL；
 *   · **不传 `tools`** ⇒ 模型零工具面（方案 A 的安全前提，见设计稿 §0/§5.2）；
 *   · **不传 `purpose`**（契约只允许 compaction/session-title）。
 *
 * provider/model 一律由宿主从 `agentDefaultModel` 取，**不接受客户端传入**
 * （否则前端就能把请求路由到任意 provider）。
 */
async function streamInProcess(
  ctx: any, req: any, res: any,
  body: { system?: string; messages?: VibeRequestMessage[] },
): Promise<boolean> {
  const llm = ctx?.get?.('llm')
  if (typeof llm?.stream !== 'function') return false
  const sel = ctx.get('agentDefaultModel')?.currentSelection?.()
  if (!sel?.provider || !sel?.model) return false

  res.statusCode = 200
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-RTLCockpit-Mode', 'in-process')

  const ac = new AbortController()
  // 客户端断开/点“停止” → 立刻取消模型调用（不再等超时）
  const onClose = (): void => ac.abort()
  req.on('close', onClose)

  const write = (f: VibeFrame): void => {
    try { res.write(encodeVibeFrame(f)) } catch { /* 连接已断，忽略 */ }
  }

  try {
    const prepared = await llm.prepareCall({ provider: sel.provider, model: sel.model })
    const options: Record<string, unknown> = {
      provider: sel.provider,
      model: sel.model,
      messages: body.messages ?? [],
      signal: ac.signal,
    }
    if (body.system) options.system = body.system
    if (sel.reasoningEffort) options.reasoningEffort = sel.reasoningEffort

    for await (const chunk of prepared.stream(options)) {
      for (const f of framesFromChunk(chunk, sel.provider, sel.model)) write(f)
    }
    write({ type: 'done' })
  } catch (e) {
    const msg = errMsg(e)
    // NO_ADAPTER 之类要给出可操作的解释（替代手册 FAQ Q4 的旧说明）
    const code = /no adapter|NO_ADAPTER/i.test(msg) ? 'NO_ADAPTER' : 'LLM_ERROR'
    write({ type: 'error', message: msg, code })
    write({ type: 'done' })
  } finally {
    req.off?.('close', onClose)
    try { res.end() } catch { /* 已结束 */ }
  }
  return true
}

/** 兜底：把 spawn 路径的结果也按同一 NDJSON 协议下发（前端只需一套消费逻辑） */
async function streamViaHeadless(req: any, res: any, task: string): Promise<void> {
  res.statusCode = 200
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-RTLCockpit-Mode', 'headless')
  const bin = await resolveDshBin()
  if (!bin) {
    res.write(encodeVibeFrame({ type: 'error', message: '找不到 dsh 可执行文件（设置 DSH_BIN 或加入 PATH）', code: 'NO_DSH' }))
    res.write(encodeVibeFrame({ type: 'done' }))
    res.end()
    return
  }
  const r = await runHeadless(bin, task)
  if (r.ok && r.text) res.write(encodeVibeFrame({ type: 'delta', text: r.text }))
  else res.write(encodeVibeFrame({ type: 'error', message: r.error ?? '模型调用失败' }))
  res.write(encodeVibeFrame({ type: 'done' }))
  res.end()
}

async function handleVibe(ctx: any, config: any, req: any, res: any, pathname: string): Promise<void> {
  if (req.method === 'GET' && pathname === '/api/rtlcockpit/vibe/health') {
    const bin = await resolveDshBin()
    const info = await resolveModelInfo(ctx)
    const cap = probeCapabilities(ctx, config)
    const planned = chooseVibeMode({
      llm: cap.inProcessLlm,
      selection: cap.agentDefaultModel,
      useInProcess: cap.config.useInProcessLlm === true,
      dshBin: !!bin,
    })
    sendJson(res, 200, {
      available: !!bin,
      profile: DSH_VIBE_PROFILE,
      provider: info.provider,
      model: info.model,
      source: info.source,
      message: info.message,
      drift: info.drift,
      chatProfile: info.chatProfile,
      chatProvider: info.chatProvider,
      chatModel: info.chatModel,
      /** 当前**实际生效**的链路（P1a-1 仍是 headless，P1a-2 切换后才变 in-process） */
      mode: 'headless' as VibeMode,
      capabilities: {
        inProcessLlm: cap.inProcessLlm,
        agentDefaultModel: cap.agentDefaultModel,
        tools: cap.tools,
        plannedMode: planned,
      },
      config: cap.config,
    })
    return
  }
  if (req.method === 'POST' && pathname === '/api/rtlcockpit/vibe/chat/stream') {
    const parsed = JSON.parse((await readBody(req)) || '{}') as {
      task?: string; system?: string; messages?: VibeRequestMessage[]
    }
    // 优先进程内；关闭或不可用时回落 spawn（同一协议，前端无感）
    if (config?.useInProcessLlm !== false) {
      const done = await streamInProcess(ctx, req, res, parsed)
      if (done) return
    }
    const task = (parsed.task ?? '').toString()
    if (!task.trim()) {
      sendJson(res, 400, { ok: false, error: '缺少 task（headless 兜底需要）' })
      return
    }
    await streamViaHeadless(req, res, task)
    return
  }
  if (req.method === 'POST' && pathname === '/api/rtlcockpit/vibe/chat') {
    const parsed = JSON.parse((await readBody(req)) || '{}') as { task?: string }
    const task = (parsed.task ?? '').toString()
    if (!task.trim()) { sendJson(res, 400, { ok: false, error: '缺少 task' }); return }
    const bin = await resolveDshBin()
    if (!bin) { sendJson(res, 503, { ok: false, error: '未找到 dsh 可执行文件（设置 DSH_BIN）' }); return }
    const result = await runHeadless(bin, task)
    sendJson(res, result.ok ? 200 : 502, result)
    return
  }
  sendJson(res, 404, { ok: false, error: 'not found' })
}

// ---------- Sim ----------

interface SimRunBody {
  backend: SimBackendId
  files: string[]
  testbench: string
  top?: string
  timeoutSec?: number
  msys2Root?: string
  questaHome?: string
  projectRoot?: string
  inlineFiles?: { path: string; content: string }[]
  outDir?: string
}

interface StepResult {
  title: string
  exitCode: number | null
  stdout: string
  stderr: string
  timedOut?: boolean
}

function runStep(
  shellExe: string, shellArgs: string[], script: string,
  timeoutSec: number, envExtra: NodeJS.ProcessEnv,
): Promise<Omit<StepResult, 'title'>> {
  return new Promise((resolvePromise) => {
    const child = spawn(shellExe, [...shellArgs, script], {
      windowsHide: true,
      env: { ...process.env, ...envExtra },
    })
    let stdout = ''
    let stderr = ''
    let done = false
    const finish = (exitCode: number | null, timedOut = false) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolvePromise({ exitCode, stdout: stdout.slice(-64 * 1024), stderr: stderr.slice(-64 * 1024), timedOut })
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
  return 'linux'
}

async function handleSim(req: any, res: any, pathname: string): Promise<void> {
  if (req.method !== 'POST' || pathname !== '/api/rtlcockpit/sim/run') {
    sendJson(res, 404, { ok: false, error: 'not found' }); return
  }
  let body: SimRunBody
  try {
    body = JSON.parse(await readBody(req)) as SimRunBody
  } catch {
    sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }); return
  }
  const backend = SIM_BACKENDS[body.backend]
  if (!backend) { sendJson(res, 400, { ok: false, error: `未知后端 ${String(body.backend)}` }); return }
  if (!Array.isArray(body.files) || !body.testbench) {
    sendJson(res, 400, { ok: false, error: '缺少 files / testbench' }); return
  }

  // 工程根：绝对路径=用户工程；相对路径=包内示例工程
  const rawRoot = (body.projectRoot ?? 'sample-rtl').trim()
  let fsRoot: string
  if (isAbsolute(rawRoot)) {
    fsRoot = resolve(rawRoot)
  } else {
    if (!isSafeRelativePath(rawRoot)) { sendJson(res, 400, { ok: false, error: 'projectRoot 非法' }); return }
    fsRoot = resolve(PKG_ROOT, rawRoot === 'sample-rtl' ? 'sample-rtl' : rawRoot)
    if (!isInside(PKG_ROOT, fsRoot)) { sendJson(res, 400, { ok: false, error: 'projectRoot 越界' }); return }
  }

  for (const f of [...body.files, body.testbench]) {
    if (!isSafeRelativePath(f)) { sendJson(res, 400, { ok: false, error: `非法文件路径 ${f}` }); return }
  }
  for (const f of body.inlineFiles ?? []) {
    if (!isSafeRelativePath(f.path)) { sendJson(res, 400, { ok: false, error: `非法内联文件路径 ${f.path}` }); return }
  }

  const platform = currentPlatform()
  let shellExe: string
  let shellArgs: string[]
  const envExtra: NodeJS.ProcessEnv = {}
  if (platform === 'win32') {
    const msys2Root = (body.msys2Root ?? 'G:/msys64').replace(/\\/g, '/').replace(/\/+$/, '')
    shellExe = `${msys2Root}/usr/bin/bash.exe`
    shellArgs = ['-lc']
  } else {
    shellExe = '/bin/bash'
    shellArgs = ['-c']
    // 非交互 bash 不读 .bashrc；直接把本地 Icarus 注入 PATH
    if (existsSync(join(LOCAL_ICARUS_BIN, 'iverilog'))) {
      envExtra.PATH = `${LOCAL_ICARUS_BIN}:${process.env.PATH ?? ''}`
    }
  }

  const timeoutSec = Math.min(Math.max(body.timeoutSec ?? 60, 5), 600)
  // 仿真输出目录：只接受宿主自己算出来的相对路径（cacheDir/sim）。
  // 防御性校验：相对、无 ..、且解析后仍在工程根内 —— 否则回落默认目录。
  const rawOut = (body.outDir ?? '').trim()
  const outDir = rawOut && isSafeRelativePath(rawOut) && isInside(fsRoot, resolve(fsRoot, rawOut))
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
    const r = await runStep(shellExe, shellArgs, step.script, timeoutSec, envExtra)
    results.push({ title: step.title, ...r })
    if (r.exitCode !== 0) break
  }
  const compileOk = results[0]?.exitCode === 0
  const allOutput = results.map(r => `${r.stdout}\n${r.stderr}`).join('\n')
  const parsed = backend.parse(allOutput, compileOk)
  sendJson(res, 200, { ok: parsed.ok, backend: backend.id, steps: results, parsed, durationMs: Date.now() - t0 })
}

// ---------- FS ----------

/**
 * 解析路径：
 * - 绝对路径：原样（用户真实工程）；
 * - 相对路径：基准就是包内示例工程 SAMPLE_DIR，前导 'sample-rtl[/]' 段先剥掉
 *   （客户端默认 root='sample-rtl'，SAMPLE_DIR 已指向该目录本身）。
 */
function resolveTarget(raw: string): string {
  const p = (raw ?? '').trim()
  if (!p) return SAMPLE_DIR
  if (isAbsolute(p)) return resolve(normalize(p))
  const stripped = p.replace(/^sample-rtl\/?/, '')
  if (!stripped) return SAMPLE_DIR
  return resolve(SAMPLE_DIR, stripped)
}

async function listDir(absDir: string): Promise<
  { error: string } | { dirs: string[]; files: string[] }
> {
  // 不用 Awaited<ReturnType<typeof readdir>>：readdir 是重载函数，
  // ReturnType 取到的是最后一个重载（Buffer 变体），与 withFileTypes 的返回值不兼容。
  let dirents: { name: string; isDirectory(): boolean; isFile(): boolean }[]
  try {
    dirents = await readdir(absDir, { withFileTypes: true })
  } catch (e) {
    return { error: errMsg(e) }
  }
  const dirs: string[] = []
  const files: string[] = []
  for (const d of dirents) {
    if (d.isDirectory()) {
      if (!IGNORED_DIRS.includes(d.name)) dirs.push(d.name)
    } else if (d.isFile()) {
      files.push(d.name)
    }
  }
  const cmp = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' })
  return { dirs: dirs.sort(cmp), files: files.sort(cmp) }
}

async function collectTree(absDir: string, prefix: string, out: string[]): Promise<void> {
  const r = await listDir(absDir)
  if ('error' in r) return
  for (const name of r.dirs) {
    const rel = prefix ? `${prefix}/${name}` : name
    out.push(`${rel}/`)
    await collectTree(join(absDir, name), rel, out)
  }
  for (const name of r.files) {
    out.push(prefix ? `${prefix}/${name}` : name)
  }
}

async function handleFs(req: any, res: any, pathname: string, url: URL): Promise<void> {
  if (req.method === 'GET' && pathname === '/api/rtlcockpit/fs/browse') {
    const dirParam = url.searchParams.get('dir') ?? process.env.HOME ?? SAMPLE_DIR
    const abs = resolveTarget(dirParam)
    const r = await listDir(abs)
    if ('error' in r) {
      sendJson(res, 400, { ok: false, path: abs, parent: dirname(abs), dirs: [], files: [], error: r.error })
    } else {
      sendJson(res, 200, { ok: true, path: abs, parent: dirname(abs), dirs: r.dirs, files: r.files })
    }
    return
  }

  if (req.method === 'GET' && pathname === '/api/rtlcockpit/fs/tree') {
    const rootParam = url.searchParams.get('root') ?? 'sample-rtl'
    const abs = resolveTarget(rootParam)
    let exists = true
    try {
      if (!(await stat(abs)).isDirectory()) exists = false
    } catch { exists = false }
    if (!exists) { sendJson(res, 400, { ok: false, error: `目录不存在：${abs}` }); return }
    const paths: string[] = []
    await collectTree(abs, '', paths)
    sendJson(res, 200, { ok: true, root: abs, paths })
    return
  }

  if (req.method === 'GET' && pathname === '/api/rtlcockpit/fs/file') {
    const fileParam = url.searchParams.get('path') ?? ''
    const abs = resolveTarget(fileParam)
    try {
      const content = await readFile(abs, 'utf-8')
      sendJson(res, 200, { ok: true, path: abs, content })
    } catch (e) {
      sendJson(res, 400, { ok: false, error: errMsg(e) })
    }
    return
  }

  if (req.method === 'POST' && pathname === '/api/rtlcockpit/fs/file') {
    const parsed = JSON.parse((await readBody(req)) || '{}') as { path?: string; content?: string }
    if (!parsed.path || !isAbsolute(parsed.path)) {
      sendJson(res, 400, { ok: false, error: '仅支持保存到所选工程的绝对路径' }); return
    }
    const abs = resolve(parsed.path)
    try {
      await mkdir(dirname(abs), { recursive: true })
      await writeFile(abs, parsed.content ?? '', 'utf-8')
      sendJson(res, 200, { ok: true, path: abs })
    } catch (e) {
      sendJson(res, 400, { ok: false, error: errMsg(e) })
    }
    return
  }

  sendJson(res, 404, { ok: false, error: 'not found' })
}

// ---------- Workspace ----------

async function collectWorkspace(absDir: string, prefix: string, out: string[]): Promise<void> {
  // 不用 Awaited<ReturnType<typeof readdir>>：readdir 是重载函数，
  // ReturnType 取到的是最后一个重载（Buffer 变体），与 withFileTypes 的返回值不兼容。
  let dirents: { name: string; isDirectory(): boolean; isFile(): boolean }[]
  try {
    dirents = await readdir(absDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const d of dirents) {
    if (d.isDirectory() && IGNORED_DIRS.includes(d.name)) continue
    const rel = prefix ? `${prefix}/${d.name}` : d.name
    if (d.isDirectory()) {
      out.push(`${rel}/`)
      await collectWorkspace(join(absDir, d.name), rel, out)
    } else {
      out.push(rel)
    }
  }
}

async function handleWorkspace(req: any, res: any, pathname: string, url: URL): Promise<void> {
  if (req.method !== 'GET' || pathname !== '/api/rtlcockpit/workspace/tree') {
    sendJson(res, 404, { ok: false, error: 'not found' }); return
  }
  const rootParam = (url.searchParams.get('root') ?? 'sample-rtl').replace(/^\/+|\/+$/g, '')
  const absRoot = isAbsolute(rootParam) ? resolve(rootParam) : resolveTarget(rootParam)
  if (!isAbsolute(rootParam) && !isInside(SAMPLE_DIR, absRoot)) {
    sendJson(res, 400, { ok: false, error: 'root 越界' }); return
  }
  const paths: string[] = []
  await collectWorkspace(absRoot, '', paths)
  sendJson(res, 200, { ok: true, root: rootParam, paths })
}

// ---------- Cordis 插件声明 ----------

export const name = 'rtlcockpit'
export const inject = ['webServer']

/**
 * 插件配置（用户可在 `cordis.patch.yml` 覆盖并跨升级保留 —— 设计稿 §3 C3）。
 * 全部可选且带默认值：行内不写 `config` 时按默认生效，不会导致激活失败。
 */
export const Config = {
  type: 'object',
  properties: {
    useInProcessLlm: {
      type: 'boolean', default: true,
      description: '优先用宿主进程内 ctx.llm 调用当前模型；关闭则回落到 spawn dsh --profile rtl',
    },
    chatTimeoutMs: {
      type: 'integer', default: 0, minimum: 0,
      description: '单轮对话兜底超时（毫秒）。0 = 不设硬超时，改用客户端取消',
    },
    maxContextTokens: {
      type: 'integer', default: 12000, minimum: 1000,
      description: '单轮请求的上下文预算（本地粗估口径）；超限时按设计稿 §6 顺序裁剪',
    },
    includeFileMode: {
      type: 'string', enum: ['off', 'cursor', 'full'], default: 'cursor',
      description: '当前文件注入方式：不注入 / 光标附近 / 整文件',
    },
    rtlTools: {
      type: 'object',
      default: { enabled: false },
      properties: {
        enabled: {
          type: 'boolean', default: false,
          description: '把 RTL 只读分析注册为 DSH 工具（默认关闭：会影响所有 agent 看到的工具面）',
        },
      },
    },
  },
}

export function apply(ctx: any, pluginConfig?: any): void {
  const config = pluginConfig ?? {}
  const handler = async (nodeReq: any, nodeRes: any) => {
    try {
      const url = new URL(nodeReq.url ?? '/', 'http://localhost')
      const p = url.pathname
      if (p === '/rtlcockpit' || p.startsWith('/rtlcockpit/')) {
        await handleStatic(nodeReq, nodeRes, p); return
      }
      if (p === '/api/rtlcockpit/vibe/health' || p === '/api/rtlcockpit/vibe/chat') {
        await handleVibe(ctx, pluginConfig, nodeReq, nodeRes, p); return
      }
      if (p === '/api/rtlcockpit/sim/run') {
        await handleSim(nodeReq, nodeRes, p); return
      }
      if (p.startsWith('/api/rtlcockpit/fs/')) {
        await handleFs(nodeReq, nodeRes, p, url); return
      }
      if (p === '/api/rtlcockpit/workspace/tree') {
        await handleWorkspace(nodeReq, nodeRes, p, url); return
      }

      // 已在本插件前缀下但无对应子路由：明确 404，避免挂起
      if (p.startsWith('/api/rtlcockpit/')) {
        sendJson(nodeRes, 404, { ok: false, error: 'not found' }); return
      }
    } catch (e) {
      sendJson(nodeRes, 500, { ok: false, error: errMsg(e) })
    }
  }

  ctx.effect(() =>
    ctx.webServer.register({ kind: 'prefix', path: '/rtlcockpit', handler }),
  )
  ctx.effect(() =>
    ctx.webServer.register({ kind: 'prefix', path: '/api/rtlcockpit', handler }),
  )
}
