// 远程 SSH 连接规格 —— 纯逻辑：校验 / 池键 / 线格式（URI 查询） / 脱敏 / known_hosts 比对
//
// 为什么连接规格要单独建模：宿主端与前端必须用**同一套字段名与校验**，
// 否则前端填的 keyPath 到了宿主端变成另一个字段（这类"字段漂移"在插件里很难查）。
// 线格式只放这一处：`h/p/u/k` 四个查询参数。
//
// IN-01：不碰 Node、不碰 DOM（known_hosts 解析也是纯字符串）。

/** 一条 SSH 连接的全部参数（P1 只有密钥认证；密码认证留 P2） */
export interface SshSpec {
  /** 主机名或 IP（不允许带 `user@`、不允许带端口） */
  host: string
  port: number
  user: string
  /** 私钥文件的**绝对路径**（在宿主机上；不下发内容） */
  keyPath: string
}

/** 默认端口 */
export const DEFAULT_SSH_PORT = 22

/** 私钥路径长度上限（Windows 长路径 + 家目录都够） */
const MAX_PATH_LEN = 512

/**
 * 校验连接规格，返回**人话错误列表**（空数组 = 合法）。
 *
 * 只做"能连得出去"的必要校验：主机名不许带 shell 元字符（我们不用 shell，
 * 但这类字符几乎一定是用户填错了）、端口范围、用户名字符集、密钥路径是绝对路径。
 */
export function validateSshSpec(raw: Partial<SshSpec> | null | undefined): string[] {
  const errs: string[] = []
  const host = (raw?.host ?? '').trim()
  const user = (raw?.user ?? '').trim()
  const keyPath = (raw?.keyPath ?? '').trim()
  const port = Number(raw?.port ?? DEFAULT_SSH_PORT)

  if (!host) errs.push('主机不能为空')
  else if (host.includes('@')) errs.push('主机不要带 user@（用户名填在「用户」一栏）')
  else if (host.includes(':')) errs.push('主机不要带端口（端口填在「端口」一栏）')
  else if (!/^[A-Za-z0-9._-]+$/.test(host)) errs.push('主机名只允许字母/数字/点/下划线/短横线')

  if (!user) errs.push('用户名不能为空')
  else if (!/^[A-Za-z0-9._-]+$/.test(user)) errs.push('用户名只允许字母/数字/点/下划线/短横线')

  if (!Number.isInteger(port) || port < 1 || port > 65535) errs.push('端口必须是 1–65535 的整数')

  if (!keyPath) errs.push('私钥路径不能为空（P1 只支持密钥认证）')
  else if (keyPath.length > MAX_PATH_LEN) errs.push('私钥路径过长')
  else if (!/^(?:[A-Za-z]:[\\/]|\/)/.test(keyPath)) errs.push('私钥路径必须是绝对路径（C:\\… 或 /…）')

  return errs
}

/** 连接池键：同 host+port+user+key 复用同一条 TCP 连接 */
export function sshPoolKey(spec: SshSpec): string {
  return `${spec.user}@${spec.host}:${spec.port}#${spec.keyPath}`
}

/** 线格式：查询参数（GET 端点用；keyPath 里的 `\` 与 `:` 由调用方 encodeURIComponent） */
export function encodeSshSpecToQuery(spec: SshSpec): Record<string, string> {
  return { h: spec.host, p: String(spec.port), u: spec.user, k: spec.keyPath }
}

/** 从查询参数还原规格；缺字段返回 null（由调用方回 400） */
export function decodeSshSpecFromQuery(q: {
  get(name: string): string | null
}): SshSpec | null {
  const host = q.get('h')
  const user = q.get('u')
  const keyPath = q.get('k')
  if (!host || !user || !keyPath) return null
  const port = Number(q.get('p') ?? DEFAULT_SSH_PORT)
  const spec: SshSpec = { host, port, user, keyPath }
  return validateSshSpec(spec).length === 0 ? spec : null
}

/** 脱敏：日志与界面只显示主机/用户/密钥文件名，不暴露完整路径 */
export function redactSshSpec(spec: SshSpec): { host: string; port: number; user: string; keyFileName: string } {
  const parts = spec.keyPath.split(/[\\/]/)
  return { host: spec.host, port: spec.port, user: spec.user, keyFileName: parts[parts.length - 1] || '（未指定）' }
}

/** known_hosts 比对结果 */
export type KnownHostVerdict = 'match' | 'unknown' | 'mismatch'

/**
 * 在 known_hosts 文本里比对**被出示的主机公钥**（base64）。
 *
 * 三种结果必须区分开：
 *   · match    —— 有该主机记录且公钥一致 → 放行；
 *   · unknown  —— 该主机一条记录都没有（首次连接）→ **拒绝**并让人先手动 ssh 一次确认；
 *   · mismatch —— 有记录但公钥不同 → **拒绝**（中间人攻击的典型信号，绝不能"自动接受新指纹"）。
 *
 * 端口不是 22 时，OpenSSH 的写法是 `[host]:port`，两种都要试。
 * 允许 `Host` 位置出现逗号分隔的多主机名（`a,b ssh-ed25519 …`）。
 */
export function matchKnownHost(
  knownHostsText: string,
  host: string,
  port: number,
  presentedKeyBase64: string,
): KnownHostVerdict {
  const wanted = new Set<string>([host, `${host}:${port}`])
  if (port !== 22) wanted.add(`[${host}]:${port}`)
  let sawHostRecord = false
  for (const rawLine of knownHostsText.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const parts = line.split(/\s+/)
    if (parts.length < 3) continue
    const [hostField, , keyBase64] = parts
    const hosts = hostField.split(',').map((h) => h.trim())
    if (!hosts.some((h) => wanted.has(h))) continue
    sawHostRecord = true
    if (keyBase64 === presentedKeyBase64) return 'match'
  }
  return sawHostRecord ? 'mismatch' : 'unknown'
}

/** 从 `~/.ssh/config` 里挑出来的一个可导入主机 */
export interface SshConfigHost {
  alias: string
  host: string
  port: number
  user: string
  keyPath: string
}

/**
 * 解析 `~/.ssh/config`，返回**可直接导入**的主机列表（纯函数：家目录由调用方传入）。
 *
 * 只收"能直接连"的块：`Host` 里必须是一个具体名字（含 `*`/`?` 的统统跳过，那种是模板），
 * 且解析后 host 不能为空。`IdentityFile` 里的 `~` 会展开成传入的 homeDir。
 * 你机器上有 8 个现成 Host 块（buildhost、open08…），点一下就能填进连接表单。
 */
export function parseSshConfigHosts(text: string, homeDir: string): SshConfigHost[] {
  const out: SshConfigHost[] = []
  let cur: { alias?: string; host?: string; port?: number; user?: string; keyPath?: string } | null = null
  const flush = (): void => {
    // Host 段里没写 HostName 的，`Host` 本身就是地址（OpenSSH 的默认行为）
    if (cur?.alias && !/[*?]/.test(cur.alias)) {
      out.push({
        alias: cur.alias,
        host: cur.host ?? cur.alias,
        port: cur.port ?? DEFAULT_SSH_PORT,
        user: cur.user ?? '',
        keyPath: cur.keyPath ?? '',
      })
    }
    cur = null
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim()
    if (!line) continue
    const m = /^([A-Za-z][A-Za-z0-9]*)\s+(.*)$/.exec(line)
    if (!m) continue
    const key = m[1].toLowerCase()
    const value = m[2].trim()
    if (key === 'host') { flush(); cur = { alias: value.split(/\s+/)[0] }; continue }
    if (!cur) continue
    if (key === 'hostname') cur.host = value
    else if (key === 'port') cur.port = Number(value) || DEFAULT_SSH_PORT
    else if (key === 'user') cur.user = value
    else if (key === 'identityfile') cur.keyPath = value.replace(/^~(?=[\\/]|$)/, homeDir)
  }
  flush()
  return out
}
