// 真实浏览器 UI 可见性/响应式回归（R2 回退的专属防线）
//
// 为什么必须用真实浏览器：R2（窄屏下信号双窗塌成 14px 缝隙）在 jsdom 里**测不出来** ——
// jsdom 没有排版引擎，getBoundingClientRect() 恒为 0，"DOM 里有"不等于"看得见"。
//
// 覆盖：回归清单.md RT-N01 … RT-N06、RT-P04，以及 RT-N07 的自动可测部分。
// 退出码：0=PASS  1=FAIL  3=SKIP（缺 Playwright 或服务未运行）
//
// 前置：bash regression/setup-ui.sh   （装 Playwright + Chromium 到 regression/.tools）

const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const HERE = __dirname
const BASE = process.env.RTL_REG_BASE ?? 'http://127.0.0.1:3080'
const URL_APP = `${BASE}/rtlcockpit/`
const PROJECT = process.env.RTL_REG_PROJECT ?? '/home/killzone/work/FFN/rtl_prj_0929_morning/rtl_prj/rtl'
const STRICT = process.env.RTL_REG_STRICT === '1'

// ---- 解析 Playwright（优先 regression/.tools） ----
function loadPlaywright () {
  const cands = [
    path.join(HERE, '.tools/node_modules/playwright'),
    'playwright',
  ]
  for (const c of cands) {
    try { return require(c) } catch (_) { /* 继续找 */ }
  }
  return null
}

/**
 * 取 DSH 浏览器会话 Cookie（0.2.0+ 的 API 认证）。
 * 复用 dsh-cookie.mjs（按 DSH 自己的算法从 credentials 派生签名 Cookie），
 * 拿不到就返回 null —— 调用方按"旧版 DSH"处理。
 */
function loadDshSessionCookie () {
  try {
    const out = execFileSync('node', [path.join(HERE, 'dsh-cookie.mjs'), '--json'],
      { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 })
    const j = JSON.parse(out)
    return j && j.name && j.value ? j : null
  } catch {
    return null
  }
}

const VIEWPORTS = [
  [810, 400],    // ≈ 1136×562 窗口 @140% 缩放（用户实际环境）
  [1280, 800],   // 窄/宽分支边界内侧
  [1281, 800],   // 边界外侧
  [1440, 900],
  [520, 320],    // 极窄
]
const MIN = { codeW: 120, codeH: 120, flowW: 200, flowH: 120 }

let pass = 0, fail = 0, skip = 0
const ok = m => { console.log(`  \x1b[32m✅\x1b[0m ${m}`); pass++ }
const bad = (m, extra) => { console.log(`  \x1b[31m❌\x1b[0m ${m}`); if (extra) console.log(`       ↳ ${extra}`); fail++ }
const sk = m => { console.log(`  \x1b[33m⚠ SKIP\x1b[0m ${m}`); skip++ }

;(async () => {
  const playwright = loadPlaywright()
  if (!playwright) {
    sk('未安装 Playwright')
    console.log('     安装：bash regression/setup-ui.sh')
    return finish()
  }
  if (!process.env.PLAYWRIGHT_BROWSERS_PATH) {
    process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(HERE, '.tools/browsers')
  }

  // 服务可用性
  try {
    const r = await fetch(URL_APP, { signal: AbortSignal.timeout(5000) })
    if (!r.ok) throw new Error(String(r.status))
  } catch (e) {
    sk(`应用不可达 ${URL_APP}（先启动 dsh web）`)
    return finish()
  }

  const d = new Date()
  const pad = n => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  const outDir = path.join(HERE, 'artifacts', stamp)
  fs.mkdirSync(outDir, { recursive: true })
  console.log(`产物目录：${path.relative(process.cwd(), outDir)}`)

  const browser = await playwright.chromium.launch()
  const context = await browser.newContext({ viewport: { width: 810, height: 400 } })

  // DSH 0.2.0+ 给 API 加了浏览器会话（签名 Cookie）。Playwright 是"第二个客户端"，
  // 没有 `dsh web` 打印的带 token 地址，必须自己带上会话 Cookie，
  // 否则插件 API 一律 401 → 应用退化成"离线演示"、框图为空，UI 回归全红。
  const session = loadDshSessionCookie()
  if (session) {
    await context.addCookies([{
      name: session.name, value: session.value, url: BASE,
      httpOnly: true, sameSite: 'Strict',
    }])
    console.log(`  已注入 DSH 会话 Cookie（authority=${session.authority}）`)
  } else {
    console.log('  ⚠ 未能生成 DSH 会话 Cookie（旧版 DSH 或非文件凭据）—— 若插件 API 返回 401，本次 UI 回归会失败')
  }

  const page = await context.newPage()

  const consoleErrors = []
  page.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message))
  page.on('console', m => { if (m.type() === 'error') consoleErrors.push('console.error: ' + m.text()) })

  console.log('\n== RT-N01 加载与构建号 ==')
  await page.goto(URL_APP, { waitUntil: 'domcontentloaded' })
  // 优先真实工程（R1/R2 的场景都在它上面），否则退回示例工程
  const useProject = fs.existsSync(PROJECT)
  await page.evaluate(root => localStorage.setItem('rtlcockpit.projectRoot', root), useProject ? PROJECT : 'sample-rtl')
  await page.reload({ waitUntil: 'domcontentloaded' })
  console.log(`  回归工程：${useProject ? PROJECT : 'sample-rtl（内置示例）'}`)

  const title = await page.title()
  if (/^RTLCockpit · \d{9,}/.test(title)) ok(`标题带构建号：${title}（RT-P04：证明测的是本次构建）`)
  else bad(`标题缺少构建号：${title}`, '说明页面跑的可能不是最新构建；检查 main.tsx 的 __RTLCOCKPIT_BUILD__ 注入')

  await page.waitForSelector('.diagram-svg', { timeout: 30000 })
  await page.waitForTimeout(2500)
  ok('框图 SVG 渲染完成（应用加载成功）')

  console.log('\n== RT-N02 详情面板与信号双窗 ==')
  const infoClicked = await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('.diagram-svg text'))
      .find(t => t.textContent.trim() === 'i')?.closest('g')
    if (!btn) return false
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    return true
  })
  infoClicked ? ok('点击模块 ⓘ 按钮成功') : bad('框图里找不到 ⓘ 按钮')
  await page.waitForTimeout(500)
  ;(await page.$('.module-detail-panel')) ? ok('详情抽屉已打开') : bad('详情抽屉未打开')

  const chipCount = (await page.$$('.signal-list .signal-chip')).length
  chipCount > 0 ? ok(`信号清单渲染出 ${chipCount} 个可点信号`) : bad('信号清单为空')

  const chip = await page.$('.signal-list .signal-chip')
  if (chip) {
    await chip.scrollIntoViewIfNeeded()
    await chip.click()
    await page.waitForTimeout(400)
    const popup = await page.evaluate(() => {
      const mask = document.querySelector('.signal-popup-mask')
      if (!mask) return { present: false }
      return {
        present: true,
        parent: mask.parentElement?.tagName,
        counts: Array.from(mask.querySelectorAll('.signal-popup-count')).map(e => e.textContent),
        emptyLeft: mask.textContent.includes('没有可摘选的语句'),
        hasFlowSvg: !!mask.querySelector('.fl-svg'),
        badges: Array.from(mask.querySelectorAll('.fl-badge')).map(e => e.textContent),
      }
    })
    popup.present ? ok('点信号后弹窗出现（不再"点了没反应"）') : bad('点信号后没有弹窗', '这是 R2 的典型表现')
    if (popup.present) {
      popup.parent === 'BODY' ? ok('弹窗挂在 document.body（portal，不受抽屉动画/裁剪影响）') : bad(`弹窗挂在 ${popup.parent}，不是 BODY`)
      const n = Number((popup.counts[0] || '').match(/(\d+)\s*处/)?.[1] ?? 0)
      n >= 1 ? ok(`左窗有相关语句（${popup.counts[0]}）`) : bad(`左窗语句数为 0（${popup.counts[0]}）`)
      !popup.emptyLeft ? ok('左窗未出现"没有可摘选的语句"') : bad('左窗显示"没有可摘选的语句"')
      popup.hasFlowSvg ? ok(`右窗有流向图（${popup.badges.join(' / ')}）`) : bad('右窗没有流向图')
    }
  }

  console.log('\n== RT-N03/N04/N05 多视口：左右并排 + 两窗尺寸 + 不出视野 ==')
  for (const [w, h] of VIEWPORTS) {
    await page.setViewportSize({ width: w, height: h })
    await page.waitForTimeout(300)
    // 关掉上一轮弹窗，重新点开（走真实交互路径）
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)
    const c2 = await page.$('.signal-list .signal-chip')
    if (!c2) { bad(`${w}×${h}：找不到信号 chip`); continue }
    await c2.scrollIntoViewIfNeeded()
    await c2.click()
    await page.waitForTimeout(350)

    const m = await page.evaluate(() => {
      const q = s => document.querySelector(s)?.getBoundingClientRect()
      const code = q('.signal-duo > .signal-popup-code')
      const flow = q('.signal-duo > .signal-popup-flow')
      const duo = q('.signal-duo')
      const svg = document.querySelector('.fl-svg')
      const vb = svg?.getAttribute('viewBox')
      return {
        present: !!q('.signal-popup-mask'),
        code: code && { l: Math.round(code.left), t: Math.round(code.top), w: Math.round(code.width), h: Math.round(code.height) },
        flow: flow && { l: Math.round(flow.left), t: Math.round(flow.top), w: Math.round(flow.width), h: Math.round(flow.height) },
        duo: duo && { l: Math.round(duo.left), t: Math.round(duo.top), r: Math.round(duo.right), b: Math.round(duo.bottom) },
        scale: svg && vb ? +(svg.getBoundingClientRect().width / Number(vb.split(' ')[2])).toFixed(2) : null,
        vw: innerWidth, vh: innerHeight,
      }
    })
    const tag = `${w}×${h}`
    if (!m.present || !m.code || !m.flow) { bad(`${tag}：弹窗或双窗缺失`); continue }
    const sideBySide = Math.abs(m.code.t - m.flow.t) <= 2 && m.flow.l > m.code.l
    const sized = m.code.w >= MIN.codeW && m.code.h >= MIN.codeH && m.flow.w >= MIN.flowW && m.flow.h >= MIN.flowH
    const fits = m.duo.r <= m.vw + 1 && m.duo.b <= m.vh + 1 && m.duo.l >= -1 && m.duo.t >= -1
    const line = `左窗 ${m.code.w}×${m.code.h} / 右窗 ${m.flow.w}×${m.flow.h} / 流向图缩放 ${m.scale}`
    if (sideBySide && sized && fits) ok(`${tag} 左右并排且可见 — ${line}`)
    else bad(`${tag} 布局异常（并排=${sideBySide} 尺寸=${sized} 视野内=${fits}）`, line)
    await page.screenshot({ path: path.join(outDir, `popup-${w}x${h}.png`) })
  }

  console.log('\n== RT-N07（自动可测部分）弹层可关闭 ==')
  await page.setViewportSize({ width: 810, height: 400 })
  await page.waitForTimeout(200)
  await page.evaluate(() => document.querySelector('.signal-popup-mask')?.click())
  await page.waitForTimeout(300)
  ;(await page.$('.signal-popup-mask')) ? bad('点遮罩没能关闭弹窗') : ok('点遮罩可关闭弹窗')
  const c3 = await page.$('.signal-list .signal-chip')
  if (c3) {
    await c3.scrollIntoViewIfNeeded(); await c3.click(); await page.waitForTimeout(300)
    ;(await page.$('.signal-popup-mask')) ? ok('弹窗可再次打开') : bad('弹窗无法再次打开')
    await page.keyboard.press('Escape'); await page.waitForTimeout(300)
    ;(await page.$('.signal-popup-mask')) ? bad('Esc 没能关闭弹窗') : ok('Esc 可关闭弹窗')
  }

  console.log('\n== 控制台错误 ==')
  consoleErrors.length === 0 ? ok('无 console 报错 / 未捕获异常') : bad(`有 ${consoleErrors.length} 条错误`, consoleErrors.slice(0, 3).join(' | '))

  await page.screenshot({ path: path.join(outDir, 'final-state.png') })
  await browser.close()
  console.log(`\n截图已存：${path.relative(process.cwd(), outDir)}/`)
  finish()
})().catch(e => { console.error('FATAL', e); process.exit(1) })

function finish () {
  console.log()
  console.log(`UI 回归：\x1b[32m${pass} 通过\x1b[0m / \x1b[31m${fail} 失败\x1b[0m / \x1b[33m${skip} 跳过\x1b[0m`)
  if (fail > 0) process.exit(1)
  if (skip > 0 && STRICT) process.exit(1)
  process.exit(skip > 0 ? 3 : 0)
}
