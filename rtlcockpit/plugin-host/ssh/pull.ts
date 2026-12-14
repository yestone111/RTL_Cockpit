// 远程工程「拉回本地」：预检扫描 + 并发拉取 + 进度/取消 + 清单落盘
//
// 设计要点（都来自实测与用户口径）：
//   · 默认范围 = RTL + 头文件 + .sdc，默认排除 contrib / third_party（用户 2026-12-10 确认）；
//   · 扫描优先走 `git ls-tree -r -l`（xsv_st 实测 29,747 文件，一条命令毫秒级；
//     SFTP 逐目录 walk 要 3,918 次往返 ≈ 十几分钟），git 不可用时回退 SFTP 递归；
//   · 拉取并发默认 12：LAN 实测单文件 ~210ms、延迟主导，串行 4,111 个要 14 分钟；
//   · 目标目录由用户**手选**（调用方传入），落盘前做 jail 校验：任何相对路径都不许逃出该目录；
//   · 进度只在内存里（进程重启即丢），中断的半成品由调用方决定怎么处理；
//   · 结束后在目标目录写 `.rtlcockpit-mirror.json`（含 commit / 文件清单 / 时间），供增量与徽标使用。

import { exec } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize, relative, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import { dedupeCaseInsensitive, isExcludedPath, isMirrorScopeFile, type ManifestEntry } from '../../src/core/remoteTarget'
import type { SshSession } from './session'

/** 预检/拉取的硬上限：超过就要求缩小范围，而不是让用户等半小时 */
export const PULL_MAX_FILES = 20_000
export const PULL_MAX_BYTES = 2 * 1024 * 1024 * 1024
export const PULL_CONCURRENCY = 12
/** SFTP 回退扫描时最多下探的目录数（防止在病态目录树上打转） */
const WALK_MAX_DIRS = 8_000

export interface ScannedFile { path: string; size: number; mtimeMs: number }

export interface ScanResult {
  remoteRoot: string
  viaGit: boolean
  commit: string
  files: ScannedFile[]
  total: number
  bytes: number
  /** 命中上限被截断（true 时前端必须提示缩小范围） */
  truncated: boolean
  /** 被排除/被过滤掉的条目数，让用户知道"为什么少" */
  skipped: number
  elapsedMs: number
}

export type PullState = 'running' | 'done' | 'error' | 'cancelled'

export interface PullJob {
  id: string
  state: PullState
  remoteRoot: string
  localDir: string
  total: number
  bytesTotal: number
  done: number
  bytesDone: number
  failed: string[]
  /** 仅大小写不同、落到 Windows 会互相覆盖而被丢掉的路径（如实告知用户） */
  caseDropped: string[]
  error?: string
  startedAt: number
  finishedAt?: number
}

const jobs = new Map<string, PullJob>()
const cancelFlags = new Map<string, boolean>()
/** 最近一次扫描缓存：/ssh/pull 紧跟着 /ssh/scan 调用，没必要重扫一遍 */
const scanCache = new Map<string, { at: number; result: ScanResult }>()
const SCAN_TTL_MS = 10 * 60_000

function cacheKey(host: string, root: string): string {
  return `${host}#${root}`
}

/** 远端路径做 shell 安全校验后加单引号（只用于固定命令模板，不接受任意命令） */
function shellQuotePath(p: string): string | null {
  if (!p.startsWith('/')) return null
  // 拒绝控制字符与引号：这些路径本来就非法，直接让它走 SFTP 回退
  if (/[\u0000-\u001f'"]/.test(p)) return null
  return `'${p.replace(/'/g, `'\\''`)}'`
}

function execText(session: SshSession, cmd: string): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    session.client.exec(cmd, (err, stream) => {
      if (err) { resolve({ ok: false, out: '' }); return }
      let out = ''
      stream.on('data', (d: Buffer) => { out += d.toString() })
      stream.stderr.on('data', () => { /* 忽略 stderr，只看退出码 */ })
      stream.on('close', (code: number) => resolve({ ok: code === 0, out }))
    })
  })
}

/** git 快通道：`ls-tree -r -l` 一次拿到 path + size（毫秒级），commit 用于徽标 */
async function scanViaGit(session: SshSession, root: string): Promise<ScanResult | null> {
  const q = shellQuotePath(root)
  if (!q) return null
  const head = await execText(session, `git -C ${q} rev-parse --short HEAD`)
  if (!head.ok) return null
  const tree = await execText(session, `git -C ${q} ls-tree -r -l -z HEAD`)
  if (!tree.ok) return null

  const files: ScannedFile[] = []
  let bytes = 0
  let skipped = 0
  for (const rec of tree.out.split('\u0000')) {
    if (!rec) continue
    // 格式：`<mode> <type> <sha> <size>\t<path>`
    const tab = rec.indexOf('\t')
    if (tab < 0) continue
    const meta = rec.slice(0, tab).split(/\s+/)
    const path = rec.slice(tab + 1)
    if (meta[1] !== 'blob') continue
    const size = Number(meta[3])
    if (!isMirrorScopeFile(path) || !Number.isFinite(size)) { skipped++; continue }
    files.push({ path, size, mtimeMs: 0 })
    bytes += size
    if (files.length > PULL_MAX_FILES) break
  }
  files.sort((a, b) => a.path.localeCompare(b.path))
  return {
    remoteRoot: root,
    viaGit: true,
    commit: head.out.trim(),
    files,
    total: files.length,
    bytes,
    truncated: files.length > PULL_MAX_FILES,
    skipped,
    elapsedMs: 0,
  }
}

/** SFTP 回退：递归遍历（有目录数与文件数上限，避免在病态树上打转） */
async function scanViaSftp(session: SshSession, root: string): Promise<ScanResult> {
  const files: ScannedFile[] = []
  let bytes = 0
  let skipped = 0
  let dirs = 0
  const queue: { dir: string; rel: string }[] = [{ dir: root, rel: '' }]

  const readdirAsync = (dir: string): Promise<any[]> =>
    new Promise((res, rej) => session.sftp.readdir(dir, (e, items) => (e ? rej(e) : res(items))))

  while (queue.length && dirs < WALK_MAX_DIRS && files.length <= PULL_MAX_FILES) {
    const { dir, rel } = queue.shift()!
    dirs++
    let items: any[]
    try { items = await readdirAsync(dir) } catch { continue }
    for (const it of items) {
      const childRel = rel ? `${rel}/${it.filename}` : it.filename
      const attrs = it.attrs ?? {}
      const isDir = typeof attrs.isDirectory === 'function' ? attrs.isDirectory() : false
      if (isDir) {
        if (isExcludedPath(`${childRel}/x`)) { skipped++; continue }
        queue.push({ dir: `${dir}/${it.filename}`, rel: childRel })
        continue
      }
      if (!isMirrorScopeFile(childRel)) { skipped++; continue }
      const size = Number(attrs.size ?? 0)
      files.push({ path: childRel, size, mtimeMs: Number(attrs.mtime ?? 0) * 1000 })
      bytes += size
      if (files.length > PULL_MAX_FILES) break
    }
  }
  files.sort((a, b) => a.path.localeCompare(b.path))
  return {
    remoteRoot: root,
    viaGit: false,
    commit: '',
    files,
    total: files.length,
    bytes,
    truncated: files.length > PULL_MAX_FILES,
    skipped,
    elapsedMs: 0,
  }
}

/** 扫描远端工程（优先 git，失败回退 SFTP），结果缓存 10 分钟供 /ssh/pull 复用 */
export async function scanRemote(session: SshSession, remoteRoot: string): Promise<ScanResult> {
  const t0 = Date.now()
  const viaGit = await scanViaGit(session, remoteRoot)
  const result = viaGit ?? await scanViaSftp(session, remoteRoot)
  result.elapsedMs = Date.now() - t0
  scanCache.set(cacheKey(session.home, remoteRoot), { at: Date.now(), result })
  return result
}

export function cachedScan(host: string, remoteRoot: string): ScanResult | null {
  const hit = scanCache.get(cacheKey(host, remoteRoot))
  if (!hit) return null
  if (Date.now() - hit.at > SCAN_TTL_MS) { scanCache.delete(cacheKey(host, remoteRoot)); return null }
  return hit.result
}

/**
 * 本地落点安全：相对路径必须是"干净的相对路径"，规范化后仍要落在 localDir 内。
 * 远端文件名是**外部输入**，这一步不能省（`../` 或绝对路径都会写到工程目录之外）。
 */
export function safeLocalPath(localDir: string, relPath: string): string | null {
  if (!isAbsolute(localDir)) return null
  if (!relPath || relPath.startsWith('/') || /^[A-Za-z]:/.test(relPath)) return null
  if (relPath.split('/').some((seg) => seg === '..')) return null
  const target = normalize(join(localDir, relPath))
  const rel = relative(localDir, target)
  if (rel.startsWith('..') || isAbsolute(rel)) return null
  return target
}

/** 启动一个拉取任务（立即返回，进度靠 /ssh/pull/status 轮询） */
export function startPull(
  spec: { host: string },
  session: SshSession,
  remoteRoot: string,
  localDir: string,
  files: ScannedFile[],
): PullJob {
  const id = randomUUID()
  const job: PullJob = {
    id, state: 'running', remoteRoot, localDir,
    total: files.length,
    bytesTotal: files.reduce((n, f) => n + f.size, 0),
    done: 0, bytesDone: 0, failed: [], caseDropped: [], startedAt: Date.now(),
  }
  jobs.set(id, job)
  cancelFlags.set(id, false)

  void (async () => {
    // Windows / macOS 是大小写不敏感文件系统：`a.sv` 与 `A.sv` 落盘会互相覆盖，
    // 清单也会出现"同键不同值"（2026-12-10 实测 xsv_st 里真有一对 bpu_ftq/BPU_FTQ）。
    // 先按大小写去重，把被丢的如实记进 job，别让用户以为文件都拉全了。
    const uniq = dedupeCaseInsensitive(files.map((f) => f.path))
    job.caseDropped = uniq.dropped
    const toPull = files.filter((f) => uniq.kept.includes(f.path))

    let idx = 0
    const readFile = (p: string): Promise<Buffer> =>
      new Promise((res, rej) => session.sftp.readFile(p, (e, b) => (e ? rej(e) : res(b))))

    const worker = async (): Promise<void> => {
      while (idx < toPull.length) {
        if (cancelFlags.get(id)) return
        const f = toPull[idx++]
        const target = safeLocalPath(localDir, f.path)
        if (!target) { job.failed.push(`${f.path}（非法落点，已跳过）`); continue }
        try {
          const buf = await readFile(`${remoteRoot}/${f.path}`)
          await mkdir(dirname(target), { recursive: true })
          await writeFile(target, buf)
          job.done++
          job.bytesDone += buf.length
        } catch (e) {
          job.failed.push(`${f.path}：${e instanceof Error ? e.message : String(e)}`)
          job.done++
        }
      }
    }

    try {
      const n = Math.max(1, Math.min(PULL_CONCURRENCY, files.length))
      await Promise.all(Array.from({ length: n }, worker))
      if (cancelFlags.get(id)) {
        job.state = 'cancelled'
      } else {
        job.state = 'done'
        // 清单：供增量与"镜像 @时间/commit"徽标（写入目标目录根，名字带点号，不会进 RTL 过滤）
        const manifest: Record<string, ManifestEntry> = {}
        for (const f of toPull) manifest[f.path] = { size: f.size, mtimeMs: f.mtimeMs }
        const meta = {
          remoteRoot, host: spec.host, files: manifest,
          pulledAt: new Date().toISOString(), failed: job.failed.length,
          caseDropped: job.caseDropped,
        }
        await writeFile(join(localDir, '.rtlcockpit-mirror.json'), JSON.stringify(meta, null, 2), 'utf-8')
      }
    } catch (e) {
      job.state = 'error'
      job.error = e instanceof Error ? e.message : String(e)
    } finally {
      job.finishedAt = Date.now()
      cancelFlags.delete(id)
    }
  })()

  return job
}

export function getPull(id: string): PullJob | undefined {
  return jobs.get(id)
}

export function cancelPull(id: string): boolean {
  if (!jobs.has(id)) return false
  cancelFlags.set(id, true)
  return true
}

/** 目标目录里已有的镜像清单（UI 用它显示"上次同步于…"） */
export async function readMirrorManifest(localDir: string): Promise<Record<string, unknown> | null> {
  try {
    const { readFile } = await import('node:fs/promises')
    const raw = await readFile(join(localDir, '.rtlcockpit-mirror.json'), 'utf-8')
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return null
  }
}

/** 供测试/日志用：把路径分隔符统一成 `/`（Windows 下对比远端路径时必须） */
export function toPosix(p: string): string {
  return sep === '\\' ? p.replace(/\\/g, '/') : p
}
