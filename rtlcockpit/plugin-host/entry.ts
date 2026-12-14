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
import z from '@deepseek-ai/schemastery'
import { SIM_BACKENDS } from '../src/core/sim'
import { deriveModelInfo } from '../src/core/modelInfo'
import {
  chooseVibeMode, encodeVibeFrame, framesFromChunk,
  buildInProcessOptions, buildInProcessCallConfig, toRequestMessages,
  type VibeFrame, type VibeMode, type VibeRequestMessage,
} from '../src/core/vibeRequest'
import { isPluginApiPath, routePluginRequest } from '../src/core/pluginRoutes'
import { handleNightStatus } from './night-api'
import { handleSsh } from './ssh/api'
import { treeSignature } from './tree-sig'
import { handleCoverageStatus } from './coverage-api'
import { handleSimGen } from './sim-gen-api'
import type { SimBackendId, SimPlatform, SimRunRequest } from '../src/core/sim'
import { IGNORED_DIRS } from '../src/core/fileTree'

// ---------- 路径定位 ----------

const here = dirname(fileURLToPath(import.meta.url))          // <pkg>/lib
const PKG_ROOT = resolve(here, '..')
const STATIC_DIR = join(PKG_ROOT, 'static')
const SAMPLE_DIR = join(PKG_ROOT, 'sample-rtl')
/**
 * 仓库根：插件产物装在 `<repo>/rtlcockpit-plugin/`，所以往上一级即仓库根。
 * 夜间任务产物（`.rtlcockpit/night/**`）与回归体系都在它下面。
 */
const REPO_ROOT = resolve(PKG_ROOT, '..')
function repoRoot(): string { return REPO_ROOT }

// 本地免 root 安装的 Icarus（见环境配置步骤）
const LOCAL_ICARUS_BIN = join(process.env.HOME ?? '', '.local', 'iverilog', 'usr', 'bin')
const DSH_VIBE_PROFILE = process.env.DSH_VIBE_PROFILE ?? 'rtl'

// 文本文件读取上限：真实工程目录常夹带数百 MB 的工具链产物（.db/.hex/.log 等）。
// 无上限地 readFile(path,'utf-8') 会在主进程拼超长字符串（直接抛 "Invalid string
// length"）并瞬间吃掉大量内存。RTL/文本文件远小于此值；超限给出明确错误。
const MAX_TEXT_FILE_BYTES = 32 * 1024 * 1024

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

/**
 * 兜底链路：spawn 一个一次性 `dsh --profile rtl <task>`。
 *
 * `signal` 用于**客户端断开时杀掉子进程** —— 否则客户端早就走了，子进程还会继续
 * 跑到 180s 硬超时（白烧 token）。与进程内链路的取消语义保持一致（设计稿 G2）。
 */
function runHeadless(bin: string, task: string, signal?: AbortSignal)
  : Promise<{ ok: boolean; text: string; error?: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(bin, ['--profile', DSH_VIBE_PROFILE, task], {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (r: { ok: boolean; text: string; error?: string }): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener?.('abort', onAbort)
      resolvePromise(r)
    }
    const onAbort = (): void => {
      child.kill('SIGKILL')
      finish({ ok: false, text: '', error: '客户端已取消' })
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      finish({ ok: false, text: '', error: '模型调用超时' })
    }, 180_000)
    if (signal?.aborted) { onAbort(); return }
    signal?.addEventListener?.('abort', onAbort, { once: true })
    child.stdout.on('data', d => { stdout += d.toString() })
    child.stderr.on('data', d => { stderr += d.toString() })
    child.on('error', e => {
      finish({ ok: false, text: '', error: errMsg(e) })
    })
    child.on('close', code => {
      if (code === 0) finish({ ok: true, text: stdout.trim() })
      else {
        const tail = stderr.split('\n').filter(Boolean).slice(-3).join(' ')
        finish({ ok: false, text: '', error: tail || `exit ${code}` })
      }
    })
  })
}

/**
 * 能力探测（P1a-1）。
 *
 * 目的：在改 chat 路径**之前**先看清宿主到底提供了什么，避免"写完才发现服务不可用"。
 * 全部走 optional 访问（`ctx.get`），任何服务缺失都只让能力为 false，不影响插件加载。
 *
 * 返回**能力**（宿主提供了什么）；**实际生效链路**由调用方用核心纯函数
 * `chooseVibeMode()` 结合 `dshBin` 一次性算出，避免两处各算一遍导致口径不一致。
 */
function probeCapabilities(ctx: any, config: any): {
  inProcessLlm: boolean
  agentDefaultModel: boolean
  tools: boolean
  config: Record<string, unknown>
} {
  const llm = ctx?.get?.('llm')
  const adm = ctx?.get?.('agentDefaultModel')
  const tools = ctx?.get?.('tools')
  const selection = adm?.currentSelection?.()

  return {
    inProcessLlm: typeof llm?.stream === 'function',
    agentDefaultModel: !!(selection && (selection.provider || selection.model)),
    tools: typeof tools?.register === 'function',
    config: {
      useInProcessLlm: config?.useInProcessLlm !== false,
      chatTimeoutMs: config?.chatTimeoutMs ?? 0,
      requireBrowserAuth: config?.requireBrowserAuth !== false,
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
 *   · **默认不传 `tools`** ⇒ 默认零工具面（方案 A 的安全前提，见设计稿 §0/§5.2）。
 *     2026-10-01：客户端可显式带 `tools`（**按调用**下发，不注册全局工具面），
 *     用于 Vibe Coding 的"原生工具 + agent 循环"；形状与数量在 `sanitizeTools` 里校验；
 *   · **不传 `purpose`**（契约只允许 compaction/session-title）。
 *
 * provider/model 一律由宿主从 `agentDefaultModel` 取，**不接受客户端传入**
 * （否则前端就能把请求路由到任意 provider）。
 */
/**
 * 校验客户端传来的工具声明（2026-10-01，原生工具）。
 *
 * 为什么在这里校验：工具声明会被原样送进 `GenerateOptions.tools`，
 * 形状不对会让派发直接失败；同时它也是客户端可控的输入，
 * 必须有**数量与长度上限**（防止一次塞进上百个工具或超长描述把请求撑爆）。
 */
const TOOL_LIMITS = { maxTools: 16, maxName: 64, maxDesc: 2000 }

function sanitizeTools(raw: unknown): { name: string; description: string; parameters: Record<string, unknown> }[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: { name: string; description: string; parameters: Record<string, unknown> }[] = []
  for (const t of raw.slice(0, TOOL_LIMITS.maxTools)) {
    const o = t as { name?: unknown; description?: unknown; parameters?: unknown }
    const name = typeof o?.name === 'string' ? o.name.trim().slice(0, TOOL_LIMITS.maxName) : ''
    if (!name) continue
    const description = typeof o?.description === 'string' ? o.description.slice(0, TOOL_LIMITS.maxDesc) : ''
    const parameters = (o?.parameters && typeof o.parameters === 'object' && !Array.isArray(o.parameters))
      ? o.parameters as Record<string, unknown>
      : { type: 'object', properties: {} }
    out.push({ name, description, parameters })
  }
  return out.length > 0 ? out : undefined
}

async function streamInProcess(
  ctx: any, req: any, res: any,
  body: { system?: string; messages?: VibeRequestMessage[]; tools?: unknown },
): Promise<boolean> {
  const llm = ctx?.get?.('llm')
  if (typeof llm?.stream !== 'function') return false
  const sel = ctx.get('agentDefaultModel')?.currentSelection?.()
  if (!sel?.provider || !sel?.model) return false
  // 没有 messages 就**不要**发起模型调用：否则每次探测（如 RT-M09 的空 task 探针）
  // 都会真打一次模型，既费钱又没意义。交给调用方回落 headless（用 task）或回 400。
  if (!body.messages?.length) return false

  res.statusCode = 200
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-RTLCockpit-Mode', 'in-process')

  const ac = new AbortController()
  /**
   * 客户端断开/点“停止” → 立刻取消模型调用（不再等超时）。
   *
   * ⚠ **不能用 `req.on('close')`**：实测（Node 24）它在**请求体读完**时就触发（+19ms），
   * 而那时模型调用还没开始 —— 等于每一轮都把 signal 提前 abort 掉，对话直接失败。
   * 正确判据是**响应**的 close 且 `!res.writableEnded`：
   *   · 正常读完 → `res.end()` 后 close 时 writableEnded=true → **不取消**；
   *   · 客户端中途断开 → writableEnded=false → 取消。
   */
  const onResClose = (): void => { if (!res.writableEnded) ac.abort() }
  res.on('close', onResClose)

  /** 记录是否已经下发过 done，避免"模型失败"时出现 done + 兜底 done 两个结束帧 */
  let sawDone = false
  const write = (f: VibeFrame): void => {
    if (f.type === 'done') sawDone = true
    try { res.write(encodeVibeFrame(f)) } catch { /* 连接已断，忽略 */ }
  }

  try {
    // request controls 必须在 prepareCall 阶段定：它会补齐默认值并校验档位能力
    const prepared = await llm.prepareCall(
      buildInProcessCallConfig(sel.provider, sel.model, sel.reasoningEffort),
      ac.signal,
    )
    // 选项由 core 纯函数构造：**以 prepared.config 为基**（否则派发前会被 callConfigEquals 拒），
    // 且 **不含 `tools`、不含 `purpose`**（RT-M08 断言锁住）。
    // 消息转成宿主契约形状（ContentBlock[]；assistant 带 id + source）—— 见 toRequestMessages 的说明。
    const options = buildInProcessOptions({
      callConfig: prepared.config as Record<string, unknown>,
      messages: toRequestMessages(body.messages, { provider: sel.provider, model: sel.model }),
      system: body.system,
      // 原生工具（2026-10-01）：**按调用**下发，不注册全局工具面。
      // 客户端没给就不下发 → 默认仍是零工具面（RT-M08 锁住这个默认）。
      tools: sanitizeTools(body.tools),
      signal: ac.signal,
    })

    for await (const chunk of prepared.stream(options)) {
      for (const f of framesFromChunk(chunk, sel.provider, sel.model)) write(f)
    }
    if (!sawDone) write({ type: 'done' })
  } catch (e) {
    const msg = errMsg(e)
    // NO_ADAPTER 之类要给出可操作的解释（替代手册 FAQ Q4 的旧说明）
    const code = /no adapter|NO_ADAPTER/i.test(msg) ? 'NO_ADAPTER' : 'LLM_ERROR'
    write({ type: 'error', message: msg, code })
    if (!sawDone) write({ type: 'done' })
  } finally {
    res.off?.('close', onResClose)
    try { res.end() } catch { /* 已结束 */ }
  }
  return true
}

/** 兜底：把 spawn 路径的结果也按同一 NDJSON 协议下发（前端只需一套消费逻辑） */
async function streamViaHeadless(res: any, task: string): Promise<void> {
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
  // 与进程内链路同一套取消语义：客户端断开就杀掉子进程（否则它会白跑到 180s 超时）
  const ac = new AbortController()
  const onResClose = (): void => { if (!res.writableEnded) ac.abort() }
  res.on('close', onResClose)
  try {
    const r = await runHeadless(bin, task, ac.signal)
    if (r.ok && r.text) res.write(encodeVibeFrame({ type: 'delta', text: r.text }))
    else res.write(encodeVibeFrame({ type: 'error', message: r.error ?? '模型调用失败' }))
    res.write(encodeVibeFrame({ type: 'done' }))
  } finally {
    res.off?.('close', onResClose)
    try { res.end() } catch { /* 已结束 */ }
  }
}

async function handleVibe(ctx: any, config: any, req: any, res: any, pathname: string): Promise<void> {
  if (req.method === 'GET' && pathname === '/api/rtlcockpit/vibe/health') {
    const bin = await resolveDshBin()
    const info = await resolveModelInfo(ctx)
    const cap = probeCapabilities(ctx, config)
    /**
     * 实际生效链路（P1a-2 之后 chat 走的**就是**这条，不再是"计划"）。
     * 与 `streamInProcess`/`streamViaHeadless` 的分支条件保持同一口径：
     * 进程内可用 → in-process；否则有 dsh → headless；都没有 → offline。
     */
    const mode: VibeMode = chooseVibeMode({
      llm: cap.inProcessLlm,
      selection: cap.agentDefaultModel,
      useInProcess: cap.config.useInProcessLlm === true,
      dshBin: !!bin,
    })
    sendJson(res, 200, {
      // available 的判据是"有可用链路"，不是"找得到 dsh"：
      // 进程内可用时即便 PATH 里没有 dsh，对话依然可用。
      available: mode !== 'offline',
      profile: DSH_VIBE_PROFILE,
      provider: info.provider,
      model: info.model,
      source: info.source,
      message: info.message,
      drift: info.drift,
      chatProfile: info.chatProfile,
      chatProvider: info.chatProvider,
      chatModel: info.chatModel,
      /** 当前**实际生效**的链路：in-process | headless | offline */
      mode,
      capabilities: {
        inProcessLlm: cap.inProcessLlm,
        agentDefaultModel: cap.agentDefaultModel,
        tools: cap.tools,
      },
      config: cap.config,
    })
    return
  }
  if (req.method === 'POST' && pathname === '/api/rtlcockpit/vibe/chat/stream') {
    const parsed = JSON.parse((await readBody(req)) || '{}') as {
      task?: string; system?: string; messages?: VibeRequestMessage[]; tools?: unknown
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
    await streamViaHeadless(res, task)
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
      const st = await stat(abs)
      if (!st.isFile()) { sendJson(res, 400, { ok: false, error: `不是文件：${abs}` }); return }
      if (st.size > MAX_TEXT_FILE_BYTES) {
        sendJson(res, 400, {
          ok: false,
          error: `文件过大（${(st.size / 1048576).toFixed(1)} MB）：RTLCockpit 只读取 ≤32 MB 的文本文件，已跳过该工具链产物`,
        })
        return
      }
      const content = await readFile(abs, 'utf-8')
      sendJson(res, 200, { ok:true, path: abs, content })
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
    // 红线 8：示例工程只读。dev 中间件（vite/fs-api.ts）一直是这么做的，
    // 但宿主端此前只挡了"相对路径"，绝对路径指向包内 sample-rtl 时**照样写进去** ——
    // 两形态不等价，且红线 8 在插件形态下形同虚设。这里补齐（并加回归 RT-M05 的真路径用例）。
    if (isInside(SAMPLE_DIR, abs)) {
      sendJson(res, 400, { ok: false, error: '示例工程为只读，不能写入' }); return
    }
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
 * 插件配置（**部署策略**；用户可在 `cordis.patch.yml` 覆盖并跨升级保留 —— 设计稿 §3 C3）。
 *
 * ⚠ 必须是**原生 Schemastery schema**，不能写 JSON Schema 字面量。
 * DSH 激活插件时执行 `runtime.Config['~standard'].validate(config)`
 * （cordis `resolveConfig`），并在配置投影里检查 `isNativeConfigSchema`
 * （要求 `Symbol.for('schemastery')` + `type` 字符串 + `meta` 对象）。
 * 写成 JSON Schema 会让插件**直接激活失败**（fiberPhase=failed，路由一个都不注册），
 * 线上表现是所有 `/rtlcockpit/*` 与 `/api/rtlcockpit/*` 变 401/404 ——
 * 这正是 2026-09-30 升级到 DSH 0.2.0-rc.2 后的实际故障，改回后恢复。
 *
 * 分层（设计稿 §5.5 修正）：这里只放**影响宿主行为/全局工具面**的部署策略；
 * `includeFileMode` / `maxContextTokens` 是用户即时偏好（裁剪在客户端做），
 * 归浏览器 `CockpitConfig.vibeChat`，**不在这里** —— 避免"两处都能配同一个开关"。
 */
export const Config = z.object({
  useInProcessLlm: z.boolean().default(true).description(
    '优先用宿主进程内 ctx.llm 调用当前模型；关闭则回落到 spawn dsh --profile rtl',
  ),
  chatTimeoutMs: z.natural().default(0).description(
    '单轮对话兜底超时（毫秒）。0 = 不设硬超时，改用客户端取消',
  ),
  requireBrowserAuth: z.boolean().default(true).description(
    '要求 /api/rtlcockpit/* 通过 DSH 浏览器会话认证（Host/Origin 围栏 + 签名 Cookie）。默认开启；仅在无 connection 服务的 profile 或本地自动化里才应关闭',
  ),
  rtlTools: z.object({
    enabled: z.boolean().default(false).description(
      '把 RTL 只读分析注册为 DSH 工具（默认关闭：会影响所有 agent 看到的工具面）',
    ),
  }).default({ enabled: false }),
})

/**
 * 认证边界（DSH 0.2.0+）。
 *
 * 背景：0.2.0 给 DSH 自己的 `/api` 通道加了 `admit()`（Host/Origin 围栏 + 签名 Cookie）。
 * 但插件是用 `ctx.webServer.register({kind:'prefix'})` **自己**挂路由的，
 * webServer 按**最长前缀**匹配，所以 `/api/rtlcockpit/*` 会盖过 `/api`，
 * 于是插件的 API 完全绕过 DSH 的认证 —— 包括能读写任意绝对路径的 `fs/file`。
 *
 * 处理：把 `/api/rtlcockpit/*` 交给官方暴露的 `connection.requestRejection()`
 * （文档原文：Apply Connection's Host/Origin checks and browser authentication to another Web route），
 * 与 DSH 自身口径一致，不自己实现 Cookie 校验。
 *
 * 降级：`connection` 服务缺失（无 web 载体的 profile）或 `requireBrowserAuth` 显式关闭时**放行**，
 * 保持插件在任意 profile 都能用的既定性质（设计稿 §3 C2）。
 */
function trustRejection(ctx: any, config: any, req: any): 401 | 403 | undefined {
  if (config?.requireBrowserAuth === false) return undefined
  const conn = ctx?.get?.('connection')
  if (typeof conn?.requestRejection !== 'function') return undefined
  try {
    return conn.requestRejection({ headers: req.headers })
  } catch {
    // 服务存在但调用异常：宁可当成**未认证**，也不静默放行
    return 401
  }
}

export function apply(ctx: any, pluginConfig?: any): void {
  const config = pluginConfig ?? {}
  const handler = async (nodeReq: any, nodeRes: any) => {
    try {
      const url = new URL(nodeReq.url ?? '/', 'http://localhost')
      const p = url.pathname

      // ① 认证边界：只保护 API 面；静态站点不是数据面，保持开放
      if (isPluginApiPath(p)) {
        const rejection = trustRejection(ctx, config, nodeReq)
        if (rejection !== undefined) {
          sendJson(nodeRes, rejection, {
            ok: false,
            code: 'UNAUTHENTICATED',
            error: '需要 DSH 浏览器会话：请先在浏览器打开 dsh web 打印的地址完成一次登录，再刷新本页',
          })
          return
        }
      }

      // ② 分派：路由表在 core/pluginRoutes.ts（纯函数、有断言），避免"加了端点忘了接线"
      const route = routePluginRequest(nodeReq.method ?? 'GET', p)
      switch (route) {
        case 'static':
          await handleStatic(nodeReq, nodeRes, p); return
        case 'vibe-health':
        case 'vibe-chat-stream':
        case 'vibe-chat':
          await handleVibe(ctx, pluginConfig, nodeReq, nodeRes, p); return
        case 'sim-run':
          await handleSim(nodeReq, nodeRes, p); return
        case 'fs-browse':
        case 'fs-tree':
        case 'fs-file-read':
        case 'fs-file-write':
          await handleFs(nodeReq, nodeRes, p, url); return
        case 'workspace-tree':
          await handleWorkspace(nodeReq, nodeRes, p, url); return
        case 'sim-gen-run': {
          // 自动 TB + verilator + 覆盖率：**会长任务**（秒级~分钟级），前端要显示进度
          try {
            const body = JSON.parse((await readBody(nodeReq)) || '{}') as Record<string, unknown>
            const r = await handleSimGen(body as never)
            sendJson(nodeRes, r.code, r.body); return
          } catch (e) {
            sendJson(nodeRes, 400, { ok: false, error: errMsg(e) }); return
          }
        }
        case 'coverage-status': {
          // 覆盖率只读状态：工程根 + 默认文件名 → 200/400（**文件不存在也是 200**）
          const root = url.searchParams.get('root') ?? ''
          const file = url.searchParams.get('file') ?? undefined
          const covRes = handleCoverageStatus(root, file)
          sendJson(nodeRes, covRes.code, covRes.body); return
        }
        case 'night-status': {
          // 只读：直接读主 checkout 的 .rtlcockpit/night/**（夜间任务的产物目录）
          const r = handleNightStatus(repoRoot())
          sendJson(nodeRes, r.code, r.body); return
        }
        case 'fs-sig': {
          // 工程签名：只遍历目录取 size+mtime（不读内容），给快照做严格失效判据
          const rootParam = (url.searchParams.get('root') ?? '').trim()
          if (!isAbsolute(rootParam)) { sendJson(nodeRes, 400, { ok: false, error: 'root 必须是绝对路径' }); return }
          try {
            const sig = await treeSignature(rootParam)
            sendJson(nodeRes, 200, { ok: true, ...sig })
          } catch (e) {
            sendJson(nodeRes, 400, { ok: false, error: errMsg(e) })
          }
          return
        }
        case 'ssh-config-hosts':
        case 'ssh-test':
        case 'ssh-list':
        case 'ssh-file':
        case 'ssh-scan':
        case 'ssh-pull':
        case 'ssh-pull-status':
        case 'ssh-pull-cancel': {
          // 远程 SSH 只读浏览（R73）：处理器与 dev 中间件共用 plugin-host/ssh/api.ts，
          // 保证两种形态的 API 等价（红线 6）。
          await handleSsh(nodeReq, nodeRes, p, url); return
        }
        default:
          // 已在本插件前缀下但无对应子路由：明确 404，避免挂起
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
