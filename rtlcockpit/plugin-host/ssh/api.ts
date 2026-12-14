// SSH 远程浏览的 HTTP 处理器（宿主半与 dev 中间件**共用**这一份）
//
// 端点（对应 core/pluginRoutes.ts 里的 ssh-* 行）：
//   GET  /api/rtlcockpit/ssh/config-hosts   ~/.ssh/config 里可导入的主机
//   POST /api/rtlcockpit/ssh/test           连接测试（含指纹校验），返回家目录
//   GET  /api/rtlcockpit/ssh/list           单层列目录（懒加载；offset/limit 分页）
//   GET  /api/rtlcockpit/ssh/file           读一个文本文件（≤32 MB）
//
// 安全边界：只读、无 exec、路径必须是绝对路径；认证由外层（webServer 的
// connection.requestRejection / isPluginApiPath）统一把关，这里不自己判 Cookie。

import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  decodeSshSpecFromQuery, parseSshConfigHosts, redactSshSpec, validateSshSpec, type SshSpec,
} from '../../src/core/sshConnection'
import { getSession, listDir, readTextFile } from './session'
import {
  PULL_MAX_BYTES, PULL_MAX_FILES, cancelPull, getPull, scanRemote, startPull,
} from './pull'

const MAX_PAGE = 500

function sendJson(res: any, code: number, body: unknown): void {
  res.statusCode = code
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

function readBody(req: any, limitBytes = 64 * 1024): Promise<string> {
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

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/** 从查询里取连接规格；不合法就回 400 并返回 null */
function specFromQuery(url: URL, res: any): SshSpec | null {
  const spec = decodeSshSpecFromQuery(url.searchParams)
  if (!spec) {
    sendJson(res, 400, { ok: false, error: '连接参数不完整或不合法（需要 h/p/u/k 四个参数）' })
    return null
  }
  return spec
}

/** 读 `~/.ssh/config`（读不到就当没有，返回空列表而不是报错） */
function sshConfigHosts(): ReturnType<typeof parseSshConfigHosts> {
  try {
    const text = readFileSync(join(homedir(), '.ssh', 'config'), 'utf-8')
    return parseSshConfigHosts(text, homedir())
  } catch {
    return []
  }
}

/**
 * 统一入口：返回 true 表示已处理（调用方不要再往下走）。
 * 与 entry.ts 的 switch、vite 中间件的用法保持同一形状。
 */
export async function handleSsh(req: any, res: any, pathname: string, url: URL): Promise<boolean> {
  const method = (req.method ?? 'GET').toUpperCase()

  if (method === 'GET' && pathname === '/api/rtlcockpit/ssh/config-hosts') {
    sendJson(res, 200, { ok: true, hosts: sshConfigHosts() })
    return true
  }

  if (method === 'POST' && pathname === '/api/rtlcockpit/ssh/test') {
    let spec: Partial<SshSpec>
    try {
      spec = JSON.parse((await readBody(req)) || '{}') as Partial<SshSpec>
    } catch {
      sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' })
      return true
    }
    const errs = validateSshSpec(spec)
    if (errs.length) {
      sendJson(res, 400, { ok: false, error: errs.join('；'), errors: errs })
      return true
    }
    const t0 = Date.now()
    try {
      const session = await getSession(spec as SshSpec)
      sendJson(res, 200, {
        ok: true,
        latencyMs: Date.now() - t0,
        home: session.home,
        fingerprint: session.fingerprint,
        target: redactSshSpec(spec as SshSpec),
      })
    } catch (e) {
      sendJson(res, 502, { ok: false, error: errMsg(e), latencyMs: Date.now() - t0 })
    }
    return true
  }

  if (method === 'GET' && pathname === '/api/rtlcockpit/ssh/list') {
    const spec = specFromQuery(url, res)
    if (!spec) return true
    const dir = url.searchParams.get('path') ?? ''
    if (!dir.startsWith('/')) { sendJson(res, 400, { ok: false, error: 'path 必须是远端绝对路径' }); return true }
    const offset = Math.max(0, Number(url.searchParams.get('offset') ?? 0) || 0)
    const limit = Math.min(MAX_PAGE, Math.max(1, Number(url.searchParams.get('limit') ?? 200) || 200))
    try {
      const session = await getSession(spec)
      const r = await listDir(session, dir, offset, limit)
      sendJson(res, 200, {
        ok: true,
        path: r.path,
        home: session.home,
        total: r.total,
        offset,
        limit,
        entries: r.entries,
        hasMore: offset + r.entries.length < r.total,
      })
    } catch (e) {
      sendJson(res, 400, { ok: false, error: errMsg(e) })
    }
    return true
  }

  if (method === 'GET' && pathname === '/api/rtlcockpit/ssh/file') {
    const spec = specFromQuery(url, res)
    if (!spec) return true
    const file = url.searchParams.get('path') ?? ''
    if (!file.startsWith('/')) { sendJson(res, 400, { ok: false, error: 'path 必须是远端绝对路径' }); return true }
    try {
      const session = await getSession(spec)
      const r = await readTextFile(session, file)
      sendJson(res, 200, { ok: true, path: file, size: r.size, content: r.content })
    } catch (e) {
      sendJson(res, 400, { ok: false, error: errMsg(e) })
    }
    return true
  }

  if (method === 'POST' && pathname === '/api/rtlcockpit/ssh/scan') {
    let body: { spec?: SshSpec; remoteRoot?: string }
    try { body = JSON.parse((await readBody(req)) || '{}') } catch { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }); return true }
    const errs = validateSshSpec(body.spec ?? {})
    if (errs.length) { sendJson(res, 400, { ok: false, error: errs.join('；'), errors: errs }); return true }
    if (!body.remoteRoot?.startsWith('/')) { sendJson(res, 400, { ok: false, error: 'remoteRoot 必须是远端绝对路径' }); return true }
    try {
      const session = await getSession(body.spec as SshSpec)
      const result = await scanRemote(session, body.remoteRoot)
      sendJson(res, 200, {
        ok: true,
        ...result,
        // 上限随结果一起下发：前端据此提示「超出范围，请缩小目录」而不是自己硬编码
        limits: { maxFiles: PULL_MAX_FILES, maxBytes: PULL_MAX_BYTES },
      })
    } catch (e) {
      sendJson(res, 400, { ok: false, error: errMsg(e) })
    }
    return true
  }

  if (method === 'POST' && pathname === '/api/rtlcockpit/ssh/pull') {
    let body: { spec?: SshSpec; remoteRoot?: string; localDir?: string; files?: { path: string; size: number; mtimeMs: number }[] }
    try { body = JSON.parse((await readBody(req)) || '{}') } catch { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }); return true }
    const errs = validateSshSpec(body.spec ?? {})
    if (errs.length) { sendJson(res, 400, { ok: false, error: errs.join('；'), errors: errs }); return true }
    if (!body.remoteRoot?.startsWith('/')) { sendJson(res, 400, { ok: false, error: 'remoteRoot 必须是远端绝对路径' }); return true }
    if (!body.localDir || !/^(?:[A-Za-z]:[\\/]|\/)/.test(body.localDir)) {
      sendJson(res, 400, { ok: false, error: 'localDir 必须是本地绝对路径（镜像目标目录要手选）' })
      return true
    }
    try {
      const session = await getSession(body.spec as SshSpec)
      const files = body.files ?? (await scanRemote(session, body.remoteRoot)).files
      if (files.length > PULL_MAX_FILES) {
        sendJson(res, 413, { ok: false, error: `命中 ${files.length} 个文件，超过单次上限 ${PULL_MAX_FILES}，请缩小目录范围` })
        return true
      }
      const job = startPull(body.spec as SshSpec, session, body.remoteRoot, body.localDir, files)
      sendJson(res, 200, { ok: true, id: job.id, total: job.total, bytesTotal: job.bytesTotal, localDir: body.localDir })
    } catch (e) {
      sendJson(res, 400, { ok: false, error: errMsg(e) })
    }
    return true
  }

  if (method === 'GET' && pathname === '/api/rtlcockpit/ssh/pull/status') {
    const id = url.searchParams.get('id') ?? ''
    const job = getPull(id)
    if (!job) { sendJson(res, 404, { ok: false, error: '任务不存在（进程重启会丢任务表）' }); return true }
    sendJson(res, 200, { ok: true, ...job })
    return true
  }

  if (method === 'POST' && pathname === '/api/rtlcockpit/ssh/pull/cancel') {
    let body: { id?: string }
    try { body = JSON.parse((await readBody(req)) || '{}') } catch { sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }); return true }
    const okCancel = cancelPull(body.id ?? '')
    sendJson(res, okCancel ? 200 : 404, { ok: okCancel, error: okCancel ? undefined : '任务不存在' })
    return true
  }

  sendJson(res, 404, { ok: false, error: 'not found' })
  return true
}
