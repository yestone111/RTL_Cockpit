// 进程内链路**实测**（RT-M13）：真打模型，验证 P1a-2/P1a-3 的端到端行为
//
// 为什么单独一个脚本、不进 P0 门禁：它**真的调模型**（花 token、受网络与限流影响）。
// 触发条件：改动 `plugin-host/entry.ts` 的模型调用路径、`core/vibeRequest.ts`、
// `core/chat.ts`，或发版前。成本约 2 轮小对话。
//
// 它验证的是**离线契约检查（P0-8）证明不了的部分**：
//   ① provider 是否真的接受我们的请求形状（离线桩永远说好）；
//   ② `usage` 是否真的带 inputTokens / cacheReadTokens（成本可度量的前提）；
//   ③ `finish.replayState` 是否真的回传（RT-K11 的往返前提）；
//   ④ 首字节延迟（进程内应无 3–4s 进程冷启动）；
//   ⑤ 中途取消是否真的停住（G2）。
//
// 用法：
//   node regression/inprocess-live-check.mjs            # 用 API 返回的当前模型
//   node regression/inprocess-live-check.mjs --rounds 3
// 退出码：0 全通过；1 有失败；3 环境不适用（服务未运行 / 无 Cookie / 无可用链路）

import { execFileSync } from 'node:child_process'

const HERE = new URL('.', import.meta.url).pathname.replace(/\/$/, '')
const BASE = process.env.RTL_REG_BASE ?? 'http://127.0.0.1:3080'

let pass = 0, fail = 0, skip = 0
const ok = (m) => { console.log(`  \x1b[32m✅\x1b[0m ${m}`); pass++ }
const bad = (m, extra) => { console.log(`  \x1b[31m❌\x1b[0m ${m}`); if (extra) console.log(`       ↳ ${extra}`); fail++ }
const sk = (m) => { console.log(`  \x1b[33m⚠ SKIP\x1b[0m ${m}`); skip++ }
const check = (m, cond, extra) => (cond ? ok(m) : bad(m, extra))

function cookieHeader () {
  try {
    const out = execFileSync('node', [`${HERE}/dsh-cookie.mjs`, '--json'],
      { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 })
    const j = JSON.parse(out)
    return `${j.name}=${j.value}`
  } catch {
    return null
  }
}

/** 消费 NDJSON 流，收集帧，并记录首字节/首 delta 时间 */
async function streamOnce ({ cookie, system, messages, abortAfterMs }) {
  const t0 = Date.now()
  const ac = new AbortController()
  let timer
  if (abortAfterMs) timer = setTimeout(() => ac.abort(), abortAfterMs)
  let res
  try {
    res = await fetch(`${BASE}/api/rtlcockpit/vibe/chat/stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ system, messages }),
      signal: ac.signal,
    })
  } catch (e) {
    if (timer) clearTimeout(timer)
    return { aborted: ac.signal.aborted, error: e.name, frames: [], headers: {}, t0 }
  }
  const headers = {
    mode: res.headers.get('X-RTLCockpit-Mode'),
    status: res.status,
    contentType: res.headers.get('Content-Type'),
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    if (timer) clearTimeout(timer)
    return { headers, frames: [], bodyText: body.slice(0, 200), t0 }
  }
  const frames = []
  let firstDeltaMs = null
  let buf = ''
  try {
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      let nl
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (!line) continue
        try {
          const f = JSON.parse(line)
          frames.push(f)
          if (f.type === 'delta' && firstDeltaMs === null) firstDeltaMs = Date.now() - t0
        } catch { /* 半行忽略 */ }
      }
    }
  } catch (e) {
    // 主动 abort 会让 reader 抛错，这是预期路径
    frames.push({ type: '__stream_aborted__', error: e.name })
  } finally {
    if (timer) clearTimeout(timer)
  }
  return { headers, frames, firstDeltaMs, totalMs: Date.now() - t0, aborted: ac.signal.aborted, t0 }
}

const framesOf = (r, type) => r.frames.filter((f) => f.type === type)
const textOf = (r) => framesOf(r, 'delta').map((f) => f.text).join('')

console.log('== RT-M13 进程内链路实测（真调模型） ==')

// 先拿会话 Cookie：0.2.0+ 下连 health 都要认证（认证边界对 API 面一视同仁）
const cookie = cookieHeader()
if (!cookie) { sk('无法生成 DSH 会话 Cookie（旧版 DSH 或非文件凭据）'); process.exit(3) }

let health
try {
  const r = await fetch(`${BASE}/api/rtlcockpit/vibe/health`, {
    headers: { Cookie: cookie }, signal: AbortSignal.timeout(5000),
  })
  if (!r.ok) { sk(`health 非 200（HTTP ${r.status}）→ 服务或认证不可用`); process.exit(3) }
  health = await r.json()
} catch {
  sk(`dsh web 未在 ${BASE} 运行`)
  process.exit(3)
}
console.log(`  模型：${health.provider}/${health.model}　链路：${health.mode}`)
if (health.mode !== 'in-process') {
  sk(`当前链路是 ${health.mode}，不是 in-process（本次实测只针对进程内链路）`)
  process.exit(3)
}

const SYS = '你是 RTLCockpit 的 RTL 协同助手。回答务必简短，不超过一句话。'
const q1 = '用一句话说明 Verilog 里 assign 和 always 的区别。'

// ---- 第 1 轮：全新对话 ----
console.log('\n-- 第 1 轮（全新对话）--')
const r1 = await streamOnce({ cookie, system: SYS, messages: [{ role: 'user', content: q1 }] })
check('响应头标记 in-process', r1.headers.mode === 'in-process', String(r1.headers.mode))
check('没有 error 帧（尤其不得是 INVALID_PREPARED_CALL）',
  framesOf(r1, 'error').length === 0,
  JSON.stringify(framesOf(r1, 'error')))
check('确实收到了正文增量', textOf(r1).length > 0, `收到 ${textOf(r1).length} 字`)
const u1 = framesOf(r1, 'usage')[0]?.usage
check('收到真实 usage（inputTokens > 0）', !!u1 && u1.inputTokens > 0, JSON.stringify(u1))
check('usage 形状含 outputTokens', !!u1 && typeof u1.outputTokens === 'number', JSON.stringify(u1))
const done1 = framesOf(r1, 'done')[0]
check('收到 done 帧', !!done1, JSON.stringify(done1))
check('done.meta 带 provider/model（assistant 消息必须能带上 source）',
  done1?.meta?.provider === health.provider && done1?.meta?.model === health.model,
  JSON.stringify(done1?.meta))
const hasReplay = done1?.meta !== undefined && 'replayState' in (done1.meta)
if (hasReplay) ok('done.meta 带 replayState（下一轮原样回传的前提，RT-K11）')
else sk('provider 未返回 replayState（该 provider 可能不支持续跑状态，不阻塞）')
check('首字节延迟在合理范围（进程内无 3–4s 进程冷启动）',
  r1.firstDeltaMs !== null && r1.firstDeltaMs < 15_000, `首 delta ${r1.firstDeltaMs}ms`)
console.log(`  正文：${textOf(r1).slice(0, 120)}`)
console.log(`  usage：${JSON.stringify(u1)}`)
console.log(`  首 delta ${r1.firstDeltaMs}ms / 全程 ${r1.totalMs}ms`)

// ---- 第 2 轮：回传历史 + 上一轮 assistant 的 source（前缀稳定 + replayState 往返） ----
console.log('\n-- 第 2 轮（回传历史与 replayState）--')
const assistant1 = { role: 'assistant', content: textOf(r1), ...(done1?.meta ? { source: done1.meta } : {}) }
const r2 = await streamOnce({
  cookie, system: SYS,
  messages: [
    { role: 'user', content: q1 },
    assistant1,
    { role: 'user', content: '那 always 里能不能写 assign？一句话。' },
  ],
})
check('第 2 轮无 error 帧（replayState 回传被接受）',
  framesOf(r2, 'error').length === 0, JSON.stringify(framesOf(r2, 'error')))
const u2 = framesOf(r2, 'usage')[0]?.usage
check('第 2 轮收到真实 usage', !!u2 && u2.inputTokens > 0, JSON.stringify(u2))
check('第 2 轮上下文确实变大（历史进了请求）',
  !!u2 && !!u1 && u2.inputTokens > u1.inputTokens,
  `第1轮 ${u1?.inputTokens} → 第2轮 ${u2?.inputTokens}`)
if (u2 && typeof u2.cacheReadTokens === 'number') {
  const rate = u2.inputTokens ? (u2.cacheReadTokens / u2.inputTokens) : 0
  console.log(`  cacheReadTokens=${u2.cacheReadTokens} → 命中率 ${(rate * 100).toFixed(1)}%`)
  if (u2.cacheReadTokens > 0) ok('前缀缓存命中（cacheReadTokens > 0，RT-K12 的成本指标可量化）')
  else sk('本轮 cacheReadTokens = 0（provider 可能不报前缀缓存，或前缀尚未命中；不阻塞）')
} else {
  sk('provider 未返回 cacheReadTokens（无法量化前缀缓存命中率）')
}

// ---- 第 3 轮：中途取消（G2） ----
console.log('\n-- 第 3 轮（中途取消）--')
const r3 = await streamOnce({
  cookie, system: SYS, abortAfterMs: 1200,
  messages: [{ role: 'user', content: '请分十点详细讲解 Verilog 的时序建模，每点不少于三行。' }],
})
check('客户端 1.2s 后主动断开，请求确实被中断',
  r3.aborted === true, `aborted=${r3.aborted}`)
check('断开后未收到 done 帧（说明流被切断而不是跑完）',
  framesOf(r3, 'done').length === 0,
  JSON.stringify(r3.frames.slice(-2)))
// 取消后服务必须仍然健康（不能把宿主搞崩）
try {
  const h2 = await fetch(`${BASE}/api/rtlcockpit/vibe/health`, {
    headers: { Cookie: cookie }, signal: AbortSignal.timeout(5000),
  })
  check('取消之后服务仍健康（health 200）', h2.ok, `HTTP ${h2.status}`)
} catch (e) {
  bad('取消之后服务不可用', e.message)
}

console.log()
console.log(`进程内链路实测：\x1b[32m${pass} 通过\x1b[0m / \x1b[31m${fail} 失败\x1b[0m / \x1b[33m${skip} 跳过\x1b[0m`)
process.exit(fail > 0 ? 1 : (skip > 0 ? 0 : 0))
