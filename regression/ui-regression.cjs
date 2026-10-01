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

/**
 * 在框图里展开根节点、并打开某个**实例节点**（如 u_cdc_sync）的模块详情。
 * 必须在页面里跑：只有"直接子 text"才能区分外层容器 <g> 与真正的节点 <g>
 * （early 版本用 querySelectorAll('text').some(...) 命中了外层容器，点到的永远是根节点的 ⓘ）。
 * @returns 'opened' | 'expanded'（刚展开，需再调一次） | 'not-found' | 'no-info-button'
 */
const openInstanceDetail = (instanceLabel) => {
  const directTexts = g => Array.from(g.children)
    .filter(c => c.tagName.toLowerCase() === 'text').map(t => t.textContent.trim())
  const node = Array.from(document.querySelectorAll('.diagram-svg g'))
    .find(gg => directTexts(gg).some(t => t.startsWith(instanceLabel)))
  if (!node) {
    const plus = Array.from(document.querySelectorAll('.diagram-svg text'))
      .find(t => t.textContent.trim() === '+')
    if (!plus) return 'not-found'
    plus.closest('g')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    return 'expanded'
  }
  const iGroup = Array.from(node.children).find(c => c.tagName.toLowerCase() === 'g'
    && Array.from(c.children).some(t => t.textContent.trim() === 'i'))
  const i = iGroup && Array.from(iGroup.children).find(t => t.textContent.trim() === 'i')
  if (!i) return 'no-info-button'
  i.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
  return 'opened'
}

/** 读取信号双窗的可切换状态（RT-N10 用） */
const readFlowPopup = () => {
  const mask = document.querySelector('.signal-popup-mask')
  if (!mask) return null
  const heads = mask.querySelectorAll('.signal-popup-header b')
  const labelOf = g => g.querySelector('.fl-label')?.textContent ?? ''
  return {
    name: heads[0]?.textContent ?? '',
    flowTitle: heads[1]?.textContent ?? '',
    snippetLines: Array.from(mask.querySelectorAll('.signal-snippet-head .detail-line-no')).map(e => e.textContent),
    pickNodes: Array.from(mask.querySelectorAll('.fl-node-pick')).map(labelOf),
    pickRows: Array.from(mask.querySelectorAll('.fl-list-row-pick .fl-list-label')).map(e => e.textContent),
    staticNodes: Array.from(mask.querySelectorAll('.fl-node:not(.fl-node-pick)')).map(labelOf),
    // 常驻箭头 + 非可点节点不得带 role=button（不能"看起来能点"）
    arrows: mask.querySelectorAll('.fl-node-pick .fl-pick-mark').length,
    staticWithRole: Array.from(mask.querySelectorAll('.fl-node:not(.fl-node-pick)'))
      .filter(g => g.getAttribute('role') === 'button').length,
  }
}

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

  // RT-N11 详情面板的区块清单（2026-10-01：按用户反馈移除「内部逻辑」——
  // 它把纯逻辑逐条铺在抽屉里，与框图"内部"视图的平行四边形逻辑节点重复，实际没人用）。
  // 这条断言双向锁住：该有的区块还在，且已被移除的区块没有被悄悄改回来。
  const sections = await page.$$eval('.module-detail-panel .detail-section h4',
    els => els.map(e => e.textContent.trim()))
  const mustHave = ['功能描述', '时钟域信息', '功能复杂度', '信号清单']
  const missing = mustHave.filter(m => !sections.some(s => s.startsWith(m)))
  missing.length === 0
    ? ok(`详情面板区块齐全（${sections.map(s => s.replace(/（.*$/, '')).join(' / ')}）`)
    : bad(`详情面板缺少区块：${missing.join('、')}`, `实际区块：${sections.join('、') || '(一个都没有)'}`)
  const logicSection = sections.filter(s => s.startsWith('内部逻辑'))
  logicSection.length === 0
    ? ok('详情面板不再有「内部逻辑」区块（已按用户要求移除，且未被改回）')
    : bad(`详情面板又出现「内部逻辑」区块：${logicSection.join('、')}`,
        '若确要加回，请同步更新 产品手册 §5.7 与 回归清单 RT-N11 的说明')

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
      // 列标题「来源 / 本模块信号 / 去向」必须与节点圆角矩形保持净空：
      // 2026-10-01 修复前 SVG 顶部没有列标题带，最上一行矩形顶边正好落在标题基线上，
      // 实测重叠 2px（矩形压住字）。这里用真实排版几何断言，jsdom 抓不到。
      const titles = Array.from(mask.querySelectorAll('.fl-col-title'))
      const rects = Array.from(mask.querySelectorAll('.fl-node rect'))
      const clash = []
      let minClearance = Infinity
      for (const t of titles) {
        const tb = t.getBoundingClientRect()
        let topMost = Infinity
        for (const r of rects) {
          const rb = r.getBoundingClientRect()
          const xOverlap = Math.min(tb.right, rb.right) - Math.max(tb.left, rb.left)
          if (xOverlap <= 0.5) continue
          const yOverlap = Math.min(tb.bottom, rb.bottom) - Math.max(tb.top, rb.top)
          if (yOverlap > 0) clash.push(`${t.textContent}×[${Math.round(rb.left)}]`)
          if (rb.top < topMost) topMost = rb.top
        }
        if (topMost !== Infinity) minClearance = Math.min(minClearance, topMost - tb.bottom)
      }
      return {
        present: true,
        parent: mask.parentElement?.tagName,
        counts: Array.from(mask.querySelectorAll('.signal-popup-count')).map(e => e.textContent),
        emptyLeft: mask.textContent.includes('没有可摘选的语句'),
        hasFlowSvg: !!mask.querySelector('.fl-svg'),
        badges: Array.from(mask.querySelectorAll('.fl-badge')).map(e => e.textContent),
        colTitles: titles.length,
        titleClash: clash,
        titleClearance: Number.isFinite(minClearance) ? +minClearance.toFixed(1) : null,
      }
    })
    popup.present ? ok('点信号后弹窗出现（不再"点了没反应"）') : bad('点信号后没有弹窗', '这是 R2 的典型表现')
    if (popup.present) {
      popup.parent === 'BODY' ? ok('弹窗挂在 document.body（portal，不受抽屉动画/裁剪影响）') : bad(`弹窗挂在 ${popup.parent}，不是 BODY`)
      const n = Number((popup.counts[0] || '').match(/(\d+)\s*处/)?.[1] ?? 0)
      n >= 1 ? ok(`左窗有相关语句（${popup.counts[0]}）`) : bad(`左窗语句数为 0（${popup.counts[0]}）`)
      !popup.emptyLeft ? ok('左窗未出现"没有可摘选的语句"') : bad('左窗显示"没有可摘选的语句"')
      popup.hasFlowSvg ? ok(`右窗有流向图（${popup.badges.join(' / ')}）`) : bad('右窗没有流向图')
      if (popup.colTitles > 0) {
        popup.titleClash.length === 0
          ? ok(`流向图列标题未被圆角矩形遮挡（净空 ${popup.titleClearance}px）`)
          : bad(`流向图列标题被圆角矩形压住：${popup.titleClash.join('、')}`,
              '列标题带（TITLE_H）被改小或 yOf 又按整图高度居中')
        popup.titleClash.length === 0 && popup.titleClearance !== null && popup.titleClearance >= 2
          ? ok('列标题与最近节点保持 ≥2px 净空（可读，不贴边）')
          : bad(`列标题净空不足（${popup.titleClearance}px，要求 ≥2px）`)
      }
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
        duo: duo && { l: Math.round(duo.left), t: Math.round(duo.top), r: Math.round(duo.right), b: Math.round(duo.bottom), w: Math.round(duo.width), h: Math.round(duo.height) },
        scale: svg && vb ? +(svg.getBoundingClientRect().width / Number(vb.split(' ')[2])).toFixed(2) : null,
        vw: innerWidth, vh: innerHeight,
      }
    })
    const tag = `${w}×${h}`
    if (!m.present || !m.code || !m.flow) { bad(`${tag}：弹窗或双窗缺失`); continue }
    const sideBySide = Math.abs(m.code.t - m.flow.t) <= 2 && m.flow.l > m.code.l
    const sized = m.code.w >= MIN.codeW && m.code.h >= MIN.codeH && m.flow.w >= MIN.flowW && m.flow.h >= MIN.flowH
    const fits = m.duo.r <= m.vw + 1 && m.duo.b <= m.vh + 1 && m.duo.l >= -1 && m.duo.t >= -1
    // 2026-10-01 修复：`.signal-duo` 原先只有 max-width，宽度按内容收缩到 ~624px，
    // 1440 视口下左窗只有 223px（占 36%）。这两条断言锁住"必须铺开 + 左窗不得被挤窄"。
    const intendedDuo = Math.min(1780, 0.97 * m.vw)
    const fillsViewport = m.duo.w >= intendedDuo * 0.9
    const codeShare = m.code.w / (m.code.w + m.flow.w)
    const codeWide = codeShare >= 0.45
    const line = `左窗 ${m.code.w}×${m.code.h}（占 ${(codeShare * 100).toFixed(0)}%）/ 右窗 ${m.flow.w}×${m.flow.h} / 双窗 ${m.duo.w}（视口 ${m.vw}）/ 流向图缩放 ${m.scale}`
    if (sideBySide && sized && fits && fillsViewport && codeWide) ok(`${tag} 左右并排且可见 — ${line}`)
    else bad(`${tag} 布局异常（并排=${sideBySide} 尺寸=${sized} 视野内=${fits} 铺满视口=${fillsViewport} 左窗占比≥45%=${codeWide}）`, line)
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

  console.log('\n== RT-N10 流向图节点可点击切换信号（2026-10-01 新增） ==')
  await page.setViewportSize({ width: 1440, height: 900 })
  // 本项**固定用内置示例工程**：RTL_REG_PROJECT 可能是任意真实工程，
  // 而这一项需要一个"流向里确定存在另一个本模块信号"的靶子（示例的 cdc_sync：
  // `assign dout = sync2;` + `sync2 <= sync1;`）。不固定的话，在真实工程上跑门禁
  // 会因找不到 u_cdc_sync 而假红——那是测试自己的问题，不是产品缺陷。
  await page.evaluate(() => localStorage.setItem('rtlcockpit.projectRoot', 'sample-rtl'))
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.diagram-svg', { timeout: 30000 })
  await page.waitForTimeout(2200)
  let openState = await page.evaluate(openInstanceDetail, 'u_cdc_sync')
  if (openState === 'expanded') { await page.waitForTimeout(800); openState = await page.evaluate(openInstanceDetail, 'u_cdc_sync') }
  await page.waitForTimeout(600)
  const detailMod = await page.textContent('.detail-header b').catch(() => '')
  if (openState === 'opened' && detailMod === 'cdc_sync') {
    ok('已打开 cdc_sync 模块详情（流向图里存在可切换信号）')
    const chipOk = await page.evaluate(() => {
      const c = Array.from(document.querySelectorAll('.signal-list .signal-chip'))
        .find(e => e.textContent.trim() === 'din')
      if (!c) return false
      c.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      return true
    })
    await page.waitForTimeout(450)
    const before = chipOk ? await page.evaluate(readFlowPopup) : null
    if (!before) {
      bad('打不开信号 din 的双窗', 'RT-N10 依赖信号清单里的 din')
    } else {
      before.pickNodes.includes('sync1')
        ? ok(`来源/去向里的"另一个信号"可点（din → ${before.pickNodes.join('/')}）`)
        : bad(`din 的去向里没有可点节点（可点=${JSON.stringify(before.pickNodes)} 全部=${JSON.stringify(before.staticNodes.concat(before.pickNodes))}）`,
            '流向图节点变为不可点，或 canPick 判定被改坏')
      before.arrows === before.pickNodes.length && before.arrows > 0
        ? ok(`可点节点都有常驻箭头标记（${before.arrows} 个，静态下也看得出来）`)
        : bad(`可点标记数量对不上（箭头 ${before.arrows} / 可点 ${before.pickNodes.length}）`)
      before.staticWithRole === 0
        ? ok('不可点的节点（常量/实例端口）没有 role=button，不假装能点')
        : bad(`有 ${before.staticWithRole} 个不可点节点带了 role=button`)
      before.pickRows.includes('sync1')
        ? ok('明细清单里同一条也能点（与圆角矩形等价）')
        : bad(`明细清单没有可点行（可点行=${JSON.stringify(before.pickRows)}）`)

      // 点流向图里的 sync1 节点 → 两窗应整体切到 sync1
      await page.evaluate(() => {
        const g = Array.from(document.querySelectorAll('.signal-popup-mask .fl-node-pick'))
          .find(x => x.querySelector('.fl-label')?.textContent === 'sync1')
        g?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      })
      await page.waitForTimeout(450)
      const after = await page.evaluate(readFlowPopup)
      after && after.name === 'sync1' && after.flowTitle === 'sync1'
        ? ok('点节点后两窗整体切到 sync1（标题/流向都以新信号为基准）')
        : bad(`点击后没切到 sync1（左窗=${after?.name} 右窗=${after?.flowTitle}）`)
      after && JSON.stringify(after.snippetLines) !== JSON.stringify(before.snippetLines)
        ? ok(`左窗语句确实换了一茬（${before.snippetLines.join(',')} → ${after.snippetLines.join(',')}）`)
        : bad(`左窗语句没变（${before.snippetLines.join(',')} → ${after?.snippetLines.join(',')}）`)
      after && after.pickNodes.includes('din')
        ? ok(`新信号的流向里能再点回 din（可点=${after.pickNodes.join('/')}，支持链路往返）`)
        : bad(`切到 sync1 后找不回来路（可点=${JSON.stringify(after?.pickNodes)}）`)
      // 往返：点回 din
      await page.evaluate(() => {
        const g = Array.from(document.querySelectorAll('.signal-popup-mask .fl-node-pick'))
          .find(x => x.querySelector('.fl-label')?.textContent === 'din')
        g?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      })
      await page.waitForTimeout(400)
      const back = await page.evaluate(readFlowPopup)
      back && back.name === 'din'
        ? ok('可以点回上一个信号（往返切换正常）')
        : bad(`往返切换失败（当前=${back?.name}）`)
      const scrolled = await page.evaluate(() => {
        const b = document.querySelector('.signal-popup-mask .signal-popup-code .signal-popup-body')
        return b ? Math.round(b.scrollTop) : -1
      })
      scrolled === 0 ? ok('切信号后左窗回到顶部（不继承上一个信号的滚动位置）') : bad(`切信号后左窗滚动位置=${scrolled}`)
      await page.screenshot({ path: path.join(outDir, 'pick-signal.png') })
    }
    await page.keyboard.press('Escape')
    await page.waitForTimeout(250)
  } else {
    bad(`打不开 cdc_sync 详情（${openState} / 详情面板=${detailMod}）`, 'RT-N10 依赖示例工程的 cdc_sync 模块')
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
