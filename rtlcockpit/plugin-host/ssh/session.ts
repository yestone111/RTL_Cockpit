// SSH 会话池 + SFTP 只读操作（宿主半）
//
// 设计要点：
//   · **只读**：只暴露 readdir / stat / readFile，没有 write/exec —— 远程浏览不需要写权限，
//     从根上不给"远程命令执行"留面（P2 的写回另开一条路，单独评审）。
//   · **主机指纹必须校验**：known_hosts 没有该主机就拒绝（首次连接请先手动 ssh 一次），
//     公钥不符直接拒绝 —— 不做"自动接受新指纹"，那是给中间人开门。
//   · **池化**：LAN 实测 connect ≈350ms、单次 readdir/readFile ≈205ms，延迟主导；
//     复用连接是体验的关键（镜像时 4 千文件不能每次握手）。
//   · 空闲 5 分钟回收，断线自动重建一次。

import { Client, type SFTPWrapper } from 'ssh2'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { matchKnownHost, sshPoolKey, type SshSpec } from '../../src/core/sshConnection'

/** 单文件读取上限（与本地 fs 层一致：RTL/文本远小于此值，超限明确报错） */
export const MAX_TEXT_FILE_BYTES = 32 * 1024 * 1024

const IDLE_MS = 5 * 60_000
const READY_TIMEOUT_MS = 15_000

export interface SshEntry {
  name: string
  dir: boolean
  size: number
  mtimeMs: number
  symlink: boolean
}

export interface SshSession {
  client: Client
  sftp: SFTPWrapper
  home: string
  fingerprint: string
}

interface Pooled {
  session: SshSession
  lastUsed: number
}

const pool = new Map<string, Pooled>()

/** OpenSSH 风格的指纹：SHA256:base64（去掉 padding） */
export function fingerprintOf(rawKey: Buffer): string {
  return `SHA256:${createHash('sha256').update(rawKey).digest('base64').replace(/=+$/, '')}`
}

function knownHostsPath(): string {
  return process.env.SSH_KNOWN_HOSTS ?? join(homedir(), '.ssh', 'known_hosts')
}

let knownHostsCache: { text: string; at: number } | null = null
function knownHostsText(): string {
  // 60 秒缓存：用户手动 ssh 一次后不必重启插件
  if (knownHostsCache && Date.now() - knownHostsCache.at < 60_000) return knownHostsCache.text
  try {
    const text = readFileSync(knownHostsPath(), 'utf-8')
    knownHostsCache = { text, at: Date.now() }
    return text
  } catch {
    knownHostsCache = { text: '', at: Date.now() }
    return ''
  }
}

/** 建立一条新连接（含指纹校验）；失败抛出**人话错误** */
function connect(spec: SshSpec): Promise<SshSession> {
  return new Promise((resolve, reject) => {
    const client = new Client()
    let presentedKey: Buffer | null = null
    let settled = false
    const fail = (err: Error): void => {
      if (settled) return
      settled = true
      try { client.end() } catch { /* 已断开 */ }
      reject(err)
    }

    const timer = setTimeout(() => fail(new Error(`连接 ${spec.host}:${spec.port} 超时（${READY_TIMEOUT_MS}ms）`)), READY_TIMEOUT_MS)

    client.on('ready', () => {
      client.sftp((err, sftp) => {
        if (err) { fail(new Error(`SFTP 子系统不可用：${err.message}`)); return }
        // realpath('.') 拿家目录：UI 的初始路径与"~"展开都靠它
        sftp.realpath('.', (rpErr, home) => {
          clearTimeout(timer)
          if (rpErr) { fail(new Error(`解析家目录失败：${rpErr.message}`)); return }
          if (settled) return
          settled = true
          resolve({ client, sftp, home: home || '/', fingerprint: presentedKey ? fingerprintOf(presentedKey) : '' })
        })
      })
    })

    client.on('error', (err) => {
      clearTimeout(timer)
      // 把"指纹不在 known_hosts"翻译成可操作的说明，而不是让用户看 ECONNRESET
      if (presentedKey && /handshake|verification|host/i.test(err.message)) {
        const verdict = matchKnownHost(knownHostsText(), spec.host, spec.port, presentedKey.toString('base64'))
        if (verdict !== 'match') {
          const fp = fingerprintOf(presentedKey)
          fail(new Error(verdict === 'unknown'
            ? `主机 ${spec.host} 不在 known_hosts 里（指纹 ${fp}）。请先在本机执行一次 ssh ${spec.user}@${spec.host} 确认指纹后再试`
            : `主机 ${spec.host} 的公钥与 known_hosts 记录不一致（指纹 ${fp}）。已拒绝连接：这可能是中间人攻击`))
          return
        }
      }
      fail(new Error(`SSH 连接失败：${err.message}`))
    })

    // 私钥读不出来时给明确提示（路径填错的概率最高）
    let privateKey: Buffer
    try {
      privateKey = readFileSync(spec.keyPath)
    } catch (e) {
      fail(new Error(`读不到私钥 ${spec.keyPath}：${e instanceof Error ? e.message : String(e)}`))
      return
    }

    client.connect({
      host: spec.host,
      port: spec.port,
      username: spec.user,
      privateKey,
      readyTimeout: READY_TIMEOUT_MS,
      keepaliveInterval: 15_000,
      // 指纹校验：拿到的公钥必须与 known_hosts 一致
      hostVerifier: (key: Buffer) => {
        presentedKey = key
        return matchKnownHost(knownHostsText(), spec.host, spec.port, key.toString('base64')) === 'match'
      },
    })
  })
}

/** 取一条可用会话（命中池则复用） */
export async function getSession(spec: SshSpec): Promise<SshSession> {
  const key = sshPoolKey(spec)
  const hit = pool.get(key)
  if (hit && Date.now() - hit.lastUsed < IDLE_MS) {
    hit.lastUsed = Date.now()
    return hit.session
  }
  if (hit) {
    try { hit.session.client.end() } catch { /* 已断开 */ }
    pool.delete(key)
  }
  const session = await connect(spec)
  pool.set(key, { session, lastUsed: Date.now() })
  return session
}

/** 关掉全部连接（插件卸载时调用） */
export function closeAllSessions(): void {
  for (const { session } of pool.values()) {
    try { session.client.end() } catch { /* 已断开 */ }
  }
  pool.clear()
}

const readdirAsync = (sftp: SFTPWrapper, dir: string): Promise<any[]> =>
  new Promise((res, rej) => sftp.readdir(dir, (e, items) => (e ? rej(e) : res(items))))

/**
 * 列目录（单层，不递归）：这是"懒加载"的基础 —— 点开哪个目录才列哪个，
 * 因此几万个文件的工程也点得动（不会预先走全树）。
 */
export async function listDir(
  session: SshSession, dir: string, offset: number, limit: number,
): Promise<{ path: string; entries: SshEntry[]; total: number }> {
  const items = await readdirAsync(session.sftp, dir)
  const entries: SshEntry[] = items.map((it) => {
    const attrs = it.attrs ?? {}
    const longname: string = it.longname ?? ''
    const symlink = typeof attrs.isSymbolicLink === 'function' ? attrs.isSymbolicLink() : longname.startsWith('l')
    // 符号链接在 SFTP 里 isDirectory() 为 false；按 longname 的 `l` 标记出类型即可
    const dirFlag = typeof attrs.isDirectory === 'function' ? attrs.isDirectory() : longname.startsWith('d')
    return {
      name: it.filename,
      dir: dirFlag,
      size: Number(attrs.size ?? 0),
      mtimeMs: Number(attrs.mtime ?? 0) * 1000,
      symlink,
    }
  })
  // 目录优先、再按名字（与本地 FileExplorer 的排序一致）
  entries.sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1))
  return { path: dir, entries: entries.slice(offset, offset + limit), total: entries.length }
}

/** 读一个文本文件（先 stat 判大小，超限明确报错而不是把主进程撑爆） */
export async function readTextFile(
  session: SshSession, path: string,
): Promise<{ content: string; size: number }> {
  const attrs = await new Promise<any>((res, rej) =>
    session.sftp.stat(path, (e, a) => (e ? rej(e) : res(a))))
  const size = Number(attrs?.size ?? 0)
  if (size > MAX_TEXT_FILE_BYTES) {
    throw new Error(`文件过大（${(size / 1048576).toFixed(1)} MB）：远程浏览只读 ≤32 MB 的文本文件`)
  }
  const buf = await new Promise<Buffer>((res, rej) =>
    session.sftp.readFile(path, (e, b) => (e ? rej(e) : res(b))))
  return { content: buf.toString('utf-8'), size: buf.length }
}
