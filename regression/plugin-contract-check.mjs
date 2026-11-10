// 插件宿主半契约检查（离线，不需要 dsh web 在跑）
//
// 为什么需要它：2026-09-30 升级到 DSH 0.2.0-rc.2 后，插件把 `Config` 写成了
// JSON Schema 字面量，而 cordis 激活时执行 `Config['~standard'].validate(config)`
// → `TypeError: Cannot read properties of undefined (reading 'validate')`
// → fiberPhase=failed → **两条路由一个都没注册** → 线上 `/rtlcockpit/` 404、
// API 401。整个故障在"构建成功、冒烟全绿、类型检查通过"的情况下发生，
// 因为**没有任何检查打开过产物、更没调用过 apply()**。
//
// 本脚本因此做两件事：
//   ① 静态契约：导出齐全、`Config` 是原生 Schemastery schema、默认值可校验；
//   ② 运行时契约：用真实 `http` 服务器 + 桩 ctx 真的调 `apply()`，
//      断言两条前缀路由注册成功、路由分派正确、**认证边界真的拦得住**。
//
// 用法：node regression/plugin-contract-check.mjs [插件目录]
// 退出码：0 全通过；1 有失败；3 产物不存在（未构建）

import { createServer } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HERE = new URL('.', import.meta.url).pathname.replace(/\/$/, '')
const PLUGIN_DIR = process.argv[2]
  ?? process.env.RTL_REG_PLUGIN
  ?? `${HERE}/../rtlcockpit-plugin`
const ENTRY = `${PLUGIN_DIR}/lib/index.js`

const IS_NATIVE_SCHEMA = (v) => v !== null && (typeof v === 'object' || typeof v === 'function')
  && Reflect.get(v, Symbol.for('schemastery')) === true
  && typeof Reflect.get(v, 'type') === 'string'
  && Reflect.get(v, 'meta') !== null && typeof Reflect.get(v, 'meta') === 'object'

let pass = 0, fail = 0
const ok = (m) => { console.log(`  \x1b[32m✅\x1b[0m ${m}`); pass++ }
const bad = (m, extra) => { console.log(`  \x1b[31m❌\x1b[0m ${m}`); if (extra) console.log(`       ↳ ${extra}`); fail++ }
const check = (m, cond, extra) => (cond ? ok(m) : bad(m, extra))

let mod
try {
  mod = await import(ENTRY)
} catch (e) {
  console.log(`  \x1b[33m⚠ SKIP\x1b[0m 插件产物不可加载（${ENTRY}）—— 先跑 scripts/build-plugin.sh`)
  console.log(`       ↳ ${e.message}`)
  process.exit(3)
}

console.log('== 插件宿主半契约（RT-M11 静态部分） ==')
check('导出 name/inject/apply', mod.name === 'rtlcockpit'
  && Array.isArray(mod.inject) && mod.inject.includes('webServer')
  && typeof mod.apply === 'function',
  `name=${mod.name} inject=${JSON.stringify(mod.inject)} apply=${typeof mod.apply}`)

const C = mod.Config
check('声明了 Config', C !== undefined && C !== null)
// 这一条就是本次线上故障的根因判据：DSH 会检查 isNativeConfigSchema，
// 并在激活时调用 Config['~standard'].validate()
if (C) {
  check('Config 是原生 Schemastery schema（isNativeConfigSchema 的判据）',
    IS_NATIVE_SCHEMA(C),
    'JSON Schema 字面量会让插件激活失败（fiberPhase=failed，路由全部丢失）')
  check('Config 有 ~standard.validate（cordis resolveConfig 依赖）',
    typeof C['~standard']?.validate === 'function')
  try {
    const r = C['~standard'].validate(undefined)
    const v = r?.issues ? undefined : r?.value
    check('Config 对"行内不写 config"可校验并回填默认值',
      v !== undefined && typeof v.useInProcessLlm === 'boolean'
      && typeof v.chatTimeoutMs === 'number' && typeof v.rtlTools?.enabled === 'boolean',
      JSON.stringify(v ?? r?.issues))
    check('Config 默认 requireBrowserAuth=true（认证边界默认开启）', v?.requireBrowserAuth === true,
      String(v?.requireBrowserAuth))
    // 部署策略 vs 用户偏好：这两个属于浏览器 CockpitConfig，不该出现在宿主 Config 里
    check('Config 不含 includeFileMode（属浏览器用户偏好，避免双源）', v !== undefined && !('includeFileMode' in v))
    check('Config 不含 maxContextTokens（同上）', v !== undefined && !('maxContextTokens' in v))
  } catch (e) {
    bad('Config 校验抛异常', e.message)
  }
}

// ---- 运行时契约：真起一个 http 服务器，用桩 ctx 调 apply() ----
console.log('\n== 插件宿主半契约（RT-M12 运行时部分） ==')

async function withServer ({ rejection, config, llm, selection } = {}) {
  const routes = new Map()
  const conn = rejection === undefined ? undefined : { requestRejection: () => rejection }
  const services = { connection: conn, llm, agentDefaultModel: selection }
  const ctx = {
    get: (k) => services[k],
    effect: (fn) => { fn(); return () => {} },
    webServer: {
      register: (route) => {
        if (routes.has(route.path)) throw new Error(`duplicate route ${route.path}`)
        routes.set(route.path, route)
        return () => routes.delete(route.path)
      },
    },
  }
  mod.apply(ctx, config ?? {})
  // 与 dsh-host-webserver 一致：最长前缀匹配
  const resolve = (pathname) => {
    let best
    for (const [prefix, route] of routes) {
      if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) continue
      if (!best || prefix.length > best.prefix.length) best = { prefix, route }
    }
    return best?.route
  }
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const route = resolve(url.pathname)
    if (!route) { res.statusCode = 404; res.end('no route'); return }
    Promise.resolve(route.handler(req, res)).catch((e) => { res.statusCode = 500; res.end(String(e)) })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}`
  return { base, routes, close: () => new Promise((r) => server.close(r)) }
}

// ① 无 connection 服务（非 web profile）：插件必须能加载，路由都注册，API 不被拦
{
  const s = await withServer()
  check('apply() 注册了两条前缀路由（/rtlcockpit 与 /api/rtlcockpit）',
    s.routes.has('/rtlcockpit') && s.routes.has('/api/rtlcockpit'),
    [...s.routes.keys()].join(','))
  const shell = await fetch(`${s.base}/rtlcockpit/`)
  check('静态站点可服务（无 Cookie 也开放）', shell.ok, `HTTP ${shell.status}`)
  const nope = await fetch(`${s.base}/api/rtlcockpit/nope`)
  check('未知 API 子路径 → 明确 404（不挂起）', nope.status === 404, `HTTP ${nope.status}`)
  const wrongMethod = await fetch(`${s.base}/api/rtlcockpit/sim/run`)
  check('方法不匹配 → 404（GET 不是 sim/run 的方法）', wrongMethod.status === 404, `HTTP ${wrongMethod.status}`)
  // 流式端点必须被分派到 handleVibe，而不是掉进"未知子路径"：
  // 空 task 且无 llm 时会走 headless 兜底并因缺 task 回 400，总之**不是 404**。
  const stream = await fetch(`${s.base}/api/rtlcockpit/vibe/chat/stream`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
  })
  check('POST /vibe/chat/stream 被分派（不是 404）', stream.status !== 404, `HTTP ${stream.status}`)
  // 夜间任务：只有**只读**状态端点。它读主 checkout 的 .rtlcockpit/night/**。
  // 为什么单独查：路由表里加了一行而忘了在 apply() 里接线时，这里会给出 404
  // （纯函数的路由表断言查不出这种"忘了接线"）。
  const night = await fetch(`${s.base}/api/rtlcockpit/night/status`)
  const nightBody = await night.json().catch(() => null)
  check('GET /night/status 被分派且返回只读载荷（ok/runs/templates/guards）',
    night.status === 200 && nightBody?.ok === true && Array.isArray(nightBody?.runs)
    && Array.isArray(nightBody?.templates) && Array.isArray(nightBody?.guards)
    && nightBody?.templates.length >= 1 && nightBody?.guards.length >= 1,
    `HTTP ${night.status} body=${JSON.stringify(nightBody)?.slice(0, 200)}`)
  const nightPost = await fetch(`${s.base}/api/rtlcockpit/night/status`, { method: 'POST' })
  check('夜间接口**故意没有**写入口（POST → 404，少一个能远程触发长任务的口子）',
    nightPost.status === 404, `HTTP ${nightPost.status}`)
  // 覆盖率只读状态（2026-10-21，R51）：**文件不存在也是 200 + exists:false** ——
  // 面板据此决定"要不要去读内容"，避免直接读不存在的文件让浏览器控制台刷 4xx。
  const cov = await fetch(`${s.base}/api/rtlcockpit/coverage/status?root=${encodeURIComponent(process.cwd())}`)
  const covBody = await cov.json().catch(() => null)
  check('GET /coverage/status 被分派且返回 200 + exists 标志（不是 4xx）',
    cov.status === 200 && covBody?.ok === true && typeof covBody?.exists === 'boolean',
    `HTTP ${cov.status} body=${JSON.stringify(covBody)?.slice(0, 160)}`)
  const covBad = await fetch(`${s.base}/api/rtlcockpit/coverage/status?root=${encodeURIComponent(process.cwd())}&file=../etc/passwd`)
  check('覆盖率状态端点拒绝路径穿越（file 含 .. → 400，不读任意文件）',
    covBad.status === 400, `HTTP ${covBad.status}`)
  // 自动仿真（P2b，R52）：生成 TB → verilator 编译运行 → 写 LCOV。
  // 这是"点一下就能仿真"的真实链路，**离线契约里真跑一次 verilator**（约 7 秒）。
  {
    const tmp = mkdtempSync(join(tmpdir(), 'rtl-simgen-'))
    writeFileSync(join(tmp, 'counter.sv'), [
      'module counter (input wire clk, input wire rst_n, input wire i_vld, input wire [7:0] i_d,',
      '                output wire o_vld, output wire [7:0] o_q, inout wire io_bus);',
      '  logic [7:0] acc; logic v;',
      '  always @(posedge clk) begin',
      '    if (!rst_n) begin acc <= 8\'h0; v <= 1\'b0; end',
      '    else if (i_vld) begin acc <= acc + i_d; v <= 1\'b1; end',
      '  end',
      '  assign o_q = acc; assign o_vld = v;',
      '  assign io_bus = 1\'bz;   // 双向口在冒烟 TB 里不被驱动（高阻）',
      'endmodule',
      '',
    ].join('\n'))
    const r = await fetch(`${s.base}/api/rtlcockpit/sim/gen-run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectRoot: tmp, module: 'counter', cycles: 12 }),
    })
    const body = await r.json().catch(() => null)
    check('POST /sim/gen-run 生成 TB 并跑通 verilator（ok=true、返回 stderr/仿真日志尾部）',
      r.status === 200 && body?.ok === true && typeof body?.tbPath === 'string' && typeof body?.runTail === 'string',
      `HTTP ${r.status} body=${JSON.stringify(body)?.slice(0, 300)}`)
    check('自动仿真产出的 LCOV 只含**被验模块**（自动 TB 自己已被过滤）',
      (() => {
        try {
          const p = join(tmp, body.lcovPath)
          if (!existsSync(p)) return false
          const txt = readFileSync(p, 'utf-8')
          const sf = txt.split('\n').filter(l => l.startsWith('SF:'))
          return sf.length === 1 && sf[0].includes('counter.sv') && txt.includes('DA:')
        } catch { return false }
      })(), (() => {
        try {
          const txt = readFileSync(join(tmp, body.lcovPath), 'utf-8')
          return 'SF=' + JSON.stringify(txt.split('\n').filter(l => l.startsWith('SF:'))) + ' DA=' + JSON.stringify(txt.split('\n').filter(l => l.startsWith('DA:')).slice(0, 3))
        } catch (e) { return String(e) }
      })())
    check('自动仿真在 LCOV 头写入元信息（工具版本/TB/采集时间/宏集合）',
      (() => {
        try {
          const txt = readFileSync(join(tmp, body.lcovPath), 'utf-8')
          return txt.startsWith('# rtlcockpit-meta:') && txt.includes('counter_auto_tb') && txt.includes('defines')
        } catch { return false }
      })())
    check('仿真**真的执行了被测模块**（DUT 有 DA 且至少一行 hits > 0，不是只编译通过）',
      (() => {
        try {
          const txt = readFileSync(join(tmp, body.lcovPath), 'utf-8')
          const da = txt.split('\n').filter(l => l.startsWith('DA:')).map(l => Number(l.split(',')[1]))
          return da.length >= 4 && da.some(n => n > 0)
        } catch { return false }
      })())
    check('自动仿真在 TB 里认出了时钟与复位（低有效）',
      Array.isArray(body?.clocks) && body.clocks.includes('clk')
      && Array.isArray(body?.resets) && body.resets.some(x => x.name === 'rst_n' && x.activeLow === true),
      JSON.stringify({ c: body?.clocks, r: body?.resets }))
    const bad = await fetch(`${s.base}/api/rtlcockpit/sim/gen-run`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectRoot: tmp, module: 'no_such_module' }),
    })
    const badBody = await bad.json().catch(() => null)
    check('找不到模块时明确报错并给"相近模块/模块总数"提示（不静默失败）',
      bad.status === 400 && badBody?.ok === false && typeof badBody?.error === 'string',
      `HTTP ${bad.status} body=${JSON.stringify(badBody)?.slice(0, 160)}`)
    rmSync(tmp, { recursive: true, force: true })
  }
  await s.close()
}

// ② connection 判定未认证：API 必须被拦，静态站点不受影响
{
  const s = await withServer({ rejection: 401 })
  const api = await fetch(`${s.base}/api/rtlcockpit/vibe/health`)
  const body = await api.text()
  check('未认证时 API → 401', api.status === 401, `HTTP ${api.status}`)
  check('401 响应体是本插件的 UNAUTHENTICATED（可与 DSH 自身 /api 的 401 区分）',
    body.includes('UNAUTHENTICATED'), body.slice(0, 120))
  const shell = await fetch(`${s.base}/rtlcockpit/`)
  check('未认证不影响静态站点（页面仍可打开）', shell.ok, `HTTP ${shell.status}`)
  for (const p of ['/api/rtlcockpit/fs/file', '/api/rtlcockpit/fs/tree', '/api/rtlcockpit/sim/run',
    '/api/rtlcockpit/workspace/tree', '/api/rtlcockpit/vibe/chat', '/api/rtlcockpit/night/status']) {
    const r = await fetch(`${s.base}${p}`)
    check(`未认证时 ${p} 被拦（读/写/执行面都覆盖）`, r.status === 401, `HTTP ${r.status}`)
  }
  await s.close()
}

// ③ requireBrowserAuth=false（本地自动化/无 web 载体的 profile）：显式放行
{
  const s = await withServer({ rejection: 401, config: { requireBrowserAuth: false } })
  const nope = await fetch(`${s.base}/api/rtlcockpit/nope`)
  check('requireBrowserAuth=false 时不拦（放行到路由层 → 404）', nope.status === 404, `HTTP ${nope.status}`)
  await s.close()
}

// ④ 认证判定抛异常时必须按"未认证"处理，绝不静默放行
{
  const routes = new Map()
  const ctx = {
    get: (k) => (k === 'connection' ? { requestRejection: () => { throw new Error('boom') } } : undefined),
    effect: (fn) => { fn(); return () => {} },
    webServer: { register: (r) => { routes.set(r.path, r); return () => {} } },
  }
  mod.apply(ctx, {})
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    let best
    for (const [prefix, route] of routes) {
      if (url.pathname === prefix || url.pathname.startsWith(`${prefix}/`)) {
        if (!best || prefix.length > best[0].length) best = [prefix, route]
      }
    }
    if (!best) { res.statusCode = 404; res.end(); return }
    Promise.resolve(best[1].handler(req, res)).catch(() => { res.statusCode = 500; res.end() })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}`
  const api = await fetch(`${base}/api/rtlcockpit/nope`)
  check('认证判定异常时按未认证处理（fail-closed，不静默放行）', api.status === 401, `HTTP ${api.status}`)
  await new Promise((r) => server.close(r))
}

// ⑤ 进程内模型链路（**不真调模型**：注入桩 ctx.llm）
//
// 这一段是为了锁住 2026-09-30 实测抓到的缺陷：宿主曾从零拼 stream 选项
// （只给 provider/model），而 prepareCall 会**补齐默认值**（maxTokens ← 模型 defaultMaxTokens、
// reasoningEffort ← 模型默认档），prepared.stream() 派发前用 callConfigEquals 校验
// → 直接抛 INVALID_PREPARED_CALL，对话报错。端点此前不可达，所以从未暴露。
{
  const captured = { options: undefined, callConfig: undefined, aborts: 0 }
  const llm = {
    stream: () => { throw new Error('服务级 stream 不应被直接调用') },
    prepareCall: async (cfg, signal) => {
      captured.callConfig = cfg
      // 模拟 DSH：prepareCall 返回**已解析**配置（补齐 maxTokens / reasoningEffort）
      const resolved = { provider: cfg.provider, model: cfg.model, maxTokens: 4096, reasoningEffort: 'high' }
      return {
        config: Object.freeze(resolved),
        stream: (options) => {
          captured.options = options
          return (async function* () {
            yield { type: 'text-delta', text: '你好' }
            yield { type: 'usage', usage: { inputTokens: 120, outputTokens: 3, cacheReadTokens: 100 } }
            yield { type: 'finish', reason: { kind: 'stop' }, replayState: { r: 1 } }
          })()
        },
      }
    },
  }
  const selection = { currentSelection: () => ({ provider: 'stub-provider', model: 'stub-model', reasoningEffort: 'high' }) }
  const s = await withServer({ llm, selection })

  const res = await fetch(`${s.base}/api/rtlcockpit/vibe/chat/stream`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      system: 'SYS',
      messages: [{ role: 'user', content: '你好' }],
    }),
  })
  const frames = (await res.text()).trim().split('\n').map((l) => JSON.parse(l))
  check('进程内链路：响应头标记 in-process', res.headers.get('X-RTLCockpit-Mode') === 'in-process',
    String(res.headers.get('X-RTLCockpit-Mode')))
  check('进程内链路：下发 delta / usage / done 三类帧',
    frames.some((f) => f.type === 'delta' && f.text === '你好') &&
    frames.some((f) => f.type === 'usage' && f.usage?.inputTokens === 120) &&
    frames.some((f) => f.type === 'done'),
    JSON.stringify(frames))
  check('进程内链路：done 帧带 replayState（下一轮原样回传，RT-K11）',
    frames.some((f) => f.type === 'done' && f.meta?.replayState?.r === 1),
    JSON.stringify(frames.find((f) => f.type === 'done')))
  check('进程内链路：没有 error 帧（尤其不得出现 INVALID_PREPARED_CALL）',
    !frames.some((f) => f.type === 'error'),
    JSON.stringify(frames.find((f) => f.type === 'error')))

  // 核心断言：stream 选项必须**继承 prepareCall 补齐的配置**
  const o = captured.options
  check('stream 选项继承 prepared.config（maxTokens/reasoningEffort 不得丢）',
    o?.provider === 'stub-provider' && o?.model === 'stub-model' &&
    o?.maxTokens === 4096 && o?.reasoningEffort === 'high',
    JSON.stringify(o))
  check('stream 选项零工具面：不含 tools / purpose',
    o !== undefined && !('tools' in o) && !('purpose' in o), JSON.stringify(Object.keys(o ?? {})))
  check('stream 选项带 messages 与 system',
    Array.isArray(o?.messages) && o.messages.length === 1 && o.system === 'SYS')
  // 消息必须是 ctx.llm 要求的形状 —— 2026-09-30 实测：写成 { role, content:'字符串' }
  // 时 provider 直接失败（TRANSPORT，11ms 本地即失败），而离线桩若只看"有没有 messages"
  // 是抓不到的。这里按真实契约逐项校验。
  check('消息 content 是 ContentBlock 数组（不是裸字符串）',
    Array.isArray(o?.messages?.[0]?.content) && o.messages[0].content[0]?.type === 'text',
    JSON.stringify(o?.messages?.[0]))
  check('user 消息不带 id / source（RequestUserInput 契约）',
    o?.messages?.[0]?.id === undefined && o?.messages?.[0]?.source === undefined,
    JSON.stringify(o?.messages?.[0]))
  check('reasoningEffort 在 prepareCall 阶段提交（request controls 不留到 stream 阶段）',
    captured.callConfig?.reasoningEffort === 'high', JSON.stringify(captured.callConfig))
  await s.close()
}

// ⑤b 带历史（含 assistant）时的消息形状：assistant 必须带 id + source.kind=model
{
  let opts
  const llm = {
    stream: () => { throw new Error('unused') },
    prepareCall: async (cfg) => ({
      config: Object.freeze({ provider: cfg.provider, model: cfg.model }),
      stream: (o) => { opts = o; return (async function* () { yield { type: 'finish', reason: { kind: 'stop' } } })() },
    }),
  }
  const selection = { currentSelection: () => ({ provider: 'sp', model: 'sm' }) }
  const s = await withServer({ llm, selection })
  await (await fetch(`${s.base}/api/rtlcockpit/vibe/chat/stream`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: [
        { role: 'user', content: '第一问' },
        { role: 'assistant', content: '第一答', source: { provider: 'sp', model: 'sm', replayState: { t: 9 } } },
        { role: 'user', content: '第二问' },
      ],
    }),
  })).text()
  const a = opts?.messages?.[1]
  check('assistant 消息带 id 与 source.kind=model / provider / model',
    typeof a?.id === 'string' && a?.source?.kind === 'model' && a?.source?.provider === 'sp' && a?.source?.model === 'sm',
    JSON.stringify(a))
  check('assistant 的 replayState 原样回传（RT-K11 的载体）',
    a?.source?.replayState?.t === 9, JSON.stringify(a?.source))
  check('assistant 的 content 同样是 ContentBlock 数组',
    Array.isArray(a?.content) && a.content[0]?.type === 'text' && a.content[0].text === '第一答',
    JSON.stringify(a?.content))
  await s.close()
}

// ⑥ 取消链路：客户端断开 → AbortSignal 触发（G2 可取消，替代 180s 硬超时）
{
  let aborted = false
  const llm = {
    stream: () => { throw new Error('服务级 stream 不应被直接调用') },
    prepareCall: async (cfg) => ({
      config: Object.freeze({ provider: cfg.provider, model: cfg.model }),
      stream: (options) => (async function* () {
        options.signal?.addEventListener?.('abort', () => { aborted = true })
        yield { type: 'text-delta', text: '第一段' }
        await new Promise((r) => setTimeout(r, 1500))
        yield { type: 'text-delta', text: '第二段' }
      })(),
    }),
  }
  const selection = { currentSelection: () => ({ provider: 'p', model: 'm' }) }
  const s = await withServer({ llm, selection })
  const ac = new AbortController()
  const req = fetch(`${s.base}/api/rtlcockpit/vibe/chat/stream`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'x' }] }),
    signal: ac.signal,
  }).catch(() => undefined)
  await new Promise((r) => setTimeout(r, 250))
  ac.abort()          // 客户端断开
  await req
  await new Promise((r) => setTimeout(r, 200))
  check('客户端断开 → 模型调用的 AbortSignal 被触发（不再靠硬超时）', aborted === true)
  await s.close()
}

// ⑦ 没有 messages 时不发起模型调用（避免探测/空请求白烧 token）
{
  let called = 0
  const llm = {
    stream: () => { throw new Error('服务级 stream 不应被直接调用') },
    prepareCall: async (cfg) => {
      called++
      return { config: Object.freeze({ provider: cfg.provider, model: cfg.model }), stream: () => (async function* () {})() }
    },
  }
  const selection = { currentSelection: () => ({ provider: 'p', model: 'm' }) }
  const s = await withServer({ llm, selection })
  const r = await fetch(`${s.base}/api/rtlcockpit/vibe/chat/stream`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ task: '' }),
  })
  check('空 messages 不触发模型调用（回落 headless / 400，而不是真打模型）', called === 0, `prepareCall 被调用 ${called} 次`)
  check('空 messages + 空 task → 400（明确报缺参数）', r.status === 400, `HTTP ${r.status}`)
  await s.close()
}

console.log()
console.log(`插件宿主半契约：\x1b[32m${pass} 通过\x1b[0m / \x1b[31m${fail} 失败\x1b[0m`)
process.exit(fail > 0 ? 1 : 0)
