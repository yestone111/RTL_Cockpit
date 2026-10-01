// 生成 DSH 浏览器会话 Cookie（回归测试用）
//
// 为什么需要它：DSH 0.2.0 起给 `/api` 通道加了浏览器认证
// （进程启动 token 换签名 Cookie + Host/Origin 围栏）。回归脚本与 Playwright
// 都是"无人值守的第二个客户端"，拿不到 `dsh web` 打印的带 token 地址，
// 于是任何受保护的接口都只能看到 401。
//
// 做法：DSH 把签名密钥持久化在 `$DSH_HOME/.credentials.yaml` 的
// `client-connection/browser-session` 记录里（plaintext，权限 600），
// 本脚本按 DSH 自己的算法（dsh-client-connection/lib/index.js 的
// `encodeCookie`/`signature`/`cookieName`）复刻同一个 Cookie。
//
// ⚠ 这是**测试夹具**，不是产品代码：DSH 若改动 Cookie 格式，本脚本会失败，
// 表现为回归里认证类断言全红 —— 那是期望行为（宁可响亮失败，不要静默 401 变成"离线演示"）。
//
// 用法：
//   node regression/dsh-cookie.mjs                  # 打印 Cookie 头的值
//   node regression/dsh-cookie.mjs --json           # 打印 {name, value, authority, expiresAt}
// 环境变量：DSH_HOME（默认 ~/.dsh）、RTL_REG_BASE（默认 http://127.0.0.1:3080）
// 退出码：0 成功；3 环境不适用（无 credentials 文件 / 无密钥）→ 调用方按 SKIP 处理

import { createHash, createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const b64url = (buf) => Buffer.from(buf).toString('base64')
  .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')

function readSecret() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const file = join(home, '.credentials.yaml')
  let raw
  try {
    raw = readFileSync(file, 'utf-8')
  } catch {
    return { error: `未找到凭据文件 ${file}（该环境的会话密钥不由文件承载？）` }
  }
  // 只在 browser-session 记录块内找 secret：文件里还有别的 credentials，
  // 全局匹配可能命中无关的 secret 字段。
  const at = raw.indexOf('browser-session')
  if (at < 0) return { error: 'credentials 中没有 client-connection/browser-session 记录' }
  const tail = raw.slice(at)
  const m = /^\s*secret:\s*([A-Za-z0-9_-]+)\s*$/m.exec(tail)
  if (!m) return { error: 'browser-session 记录里没有 secret 字段' }
  const bytes = Buffer.from(m[1].replaceAll('-', '+').replaceAll('_', '/'), 'base64')
  if (bytes.byteLength !== 32) return { error: `会话密钥长度异常（${bytes.byteLength} 字节，期望 32）` }
  return { secret: bytes }
}

/** 与 DSH 一致：Cookie 名 = 前缀 + base64url(sha256(authority)) */
function cookieName(authority) {
  return 'dsh-auth-' + b64url(createHash('sha256').update(authority).digest())
}

/** 与 DSH 一致：`v1.<b64url(payload)>.<b64url(hmac_sha256(secret, body))>` */
function encodeCookie(payload, secret) {
  const body = b64url(Buffer.from(JSON.stringify(payload), 'utf8'))
  const sig = createHmac('sha256', secret).update(body).digest()
  return `v1.${body}.${b64url(sig)}`
}

const base = process.env.RTL_REG_BASE ?? 'http://127.0.0.1:3080'
const authority = new URL(base).host

const found = readSecret()
if (found.error) {
  console.error(`[dsh-cookie] ${found.error}`)
  process.exit(3)
}

// 有效期取 1 小时即可：远小于任何正的 cookieMaxAgeDays，且不需要知道它的配置值。
const issuedAt = Date.now()
const expiresAt = issuedAt + 60 * 60 * 1000
const name = cookieName(authority)
const value = encodeCookie({ version: 1, authority, issuedAt, expiresAt }, found.secret)
const cookie = `${name}=${value}`

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ name, value, cookie, authority, expiresAt }))
} else {
  console.log(cookie)
}
