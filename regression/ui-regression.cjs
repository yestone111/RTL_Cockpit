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
const os = require('node:os')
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

/** 读取编辑器保存区的状态（RT-N12 用） */
const readSaveUi = () => {
  const btn = document.querySelector('.save-btn')
  const st = document.querySelector('.save-status')
  return {
    hasBtn: !!btn,
    disabled: btn ? btn.disabled : null,
    btnText: btn ? btn.textContent.trim() : '',
    status: st ? st.textContent.trim() : null,
    statusCls: st ? st.className : null,
    dots: document.querySelectorAll('.file-nav-current .dirty-dot').length,
    bootError: !!document.querySelector('.boot-error'),
    editorAlive: !!document.querySelector('.editor-host .monaco-editor'),
  }
}

/** 读取"本轮实际连带哪几行"的提示（RT-N18 用） */
const readAttachUi = () => {
  const scope = document.querySelector('.vibe-scope')
  const notice = document.querySelector('.vibe-ctx-notice')
  return {
    scope: scope ? scope.textContent.trim() : null,
    notice: notice ? notice.textContent.trim() : null,
    // 提示里写的区间（"连带第 A–B 行"）
    range: (() => {
      const m = /连带第 (\d+)–(\d+) 行/.exec(scope ? scope.textContent : '')
      return m ? [Number(m[1]), Number(m[2])] : null
    })(),
    dropped: /不带\*{0,2}文件内容/.test(scope ? scope.textContent : ''),
  }
}

/** 读取 `include 跟随相关的界面状态（RT-N17 用） */
const readIncludeUi = () => {
  const inc = document.querySelector('.explorer-include')
  return {
    notice: inc ? inc.textContent.trim() : null,
    tip: inc ? (inc.getAttribute('title') || '') : '',
    followed: Array.from(document.querySelectorAll('.explorer-include-file')).map(e => e.textContent.trim()),
    // 目录树里可见的文件行数（用于"首次默认展开全部目录"）
    visibleFiles: document.querySelectorAll('.explorer-row.file').length,
    // 多页签已去掉（R28）：这里改为读"当前文件"，语义仍是"点 include 文件后切过去了没有"
    tabs: [document.querySelector('[data-testid=file-current]')?.textContent?.trim() ?? ''].filter(Boolean),
  }
}

/** 读取框图里的节点文本（RT-N17 用：判定"黑盒"标记） */
const readDiagramNodes = () => Array.from(document.querySelectorAll('.diagram-svg text'))
  .map(t => t.textContent.trim())

/** 读取"默认针对哪个文件 + 全工程检索"的提示（RT-N16 用） */
const readSearchUi = () => {
  const sc = document.querySelector('.vibe-scope')
  const sr = document.querySelector('.vibe-scope-search')
  return {
    scope: sc ? sc.textContent.trim() : null,
    search: sr ? sr.textContent.trim() : null,
    activeTab: document.querySelector('[data-testid=file-current]')?.textContent?.trim() ?? null,
  }
}

/** 读取"默认针对哪个文件"的常驻提示（RT-N15 用） */
const readScopeUi = () => {
  const el = document.querySelector('.vibe-scope')
  return {
    present: !!el,
    text: el ? el.textContent.trim() : null,
    cls: el ? el.className : null,
    placeholder: document.querySelector('.vibe-input textarea')?.getAttribute('placeholder') ?? null,
    activeTab: document.querySelector('[data-testid=file-current]')?.textContent?.trim() ?? null,
  }
}

/** 读取 Vibe 对话的等待/生成状态（RT-N14 用） */
const readVibeUi = () => {
  // 注意：2026-10-01（R29）起生成中会在发送按钮**前面**多一个「停止」按钮，
  // 所以必须按 `.primary` 取发送按钮，不能取第一个 `.mini-btn`。
  const btn = document.querySelector('.vibe-input .mini-btn.primary')
  return {
    thinking: !!document.querySelector('.vibe-thinking'),
    role: document.querySelector('.vibe-thinking')?.getAttribute('role') ?? null,
    dots: document.querySelectorAll('.vibe-thinking .vibe-dots i').length,
    badge: document.querySelector('.vibe-pending-badge')?.textContent?.trim() ?? null,
    sendBtn: btn ? btn.textContent.trim() : null,
    sendDisabled: btn ? btn.disabled : null,
    lastAssistant: Array.from(document.querySelectorAll('.vibe-msg.assistant .vibe-content'))
      .pop()?.textContent?.trim() ?? null,
    backend: document.querySelector('.vibe-backend')?.textContent?.trim() ?? '',
  }
}

/** NDJSON 帧序列（RT-N14 的桩响应体） */
const ndjsonFrames = frames => frames.map(f => JSON.stringify(f)).join('\n') + '\n'

/**
 * 读取编辑区顶部的**文件导航**状态（RT-N13 用）。
 * 2026-10-01（R28）：多页签已去掉，改成「◀ 上一个 / 下一个 ▶」走浏览历史；
 * 这里保留 `tabs`/`closes` 两个计数，专门用来守住"页签不许回来"。
 */
const readTabsUi = () => {
  const prev = document.querySelector('[data-testid=file-prev]')
  const next = document.querySelector('[data-testid=file-next]')
  const curEl = document.querySelector('[data-testid=file-current]')
  return {
    tabs: Array.from(document.querySelectorAll('.file-tab')).map(b => b.textContent.trim()),
    closes: document.querySelectorAll('.file-tab-close').length,
    active: curEl ? curEl.textContent.trim() : null,
    pos: document.querySelector('.file-nav-pos')?.textContent?.trim() ?? null,
    prevDisabled: prev ? prev.disabled : null,
    nextDisabled: next ? next.disabled : null,
    dots: document.querySelectorAll('.file-nav-current .dirty-dot').length,
    empty: false,
    recentBtn: !!Array.from(document.querySelectorAll('.file-tabs-actions button'))
      .find(b => b.textContent.includes('最近')),
    hiddenDirty: Array.from(document.querySelectorAll('.save-status'))
      .map(e => e.textContent.trim()).find(t => t.includes('另有')) || null,
    hasTrace: Array.from(document.querySelectorAll('.view-lines'))
      .map(e => e.textContent).join('\n').includes('RT-N13'),
  }
}

/**
 * 读取信号双窗的可切换状态（RT-N10 用）
 */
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
    detailLists: mask.querySelectorAll('.fl-list').length,   // R57：来源/去向明细清单（默认应=0）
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

  // ---------------------------------------------------------------------------
  // RT-N43（2026-12-10）：DSH 桌面窗口（Electron）顶部让出 40px 原生按钮条。
  //
  // 缺陷：DSH 桌面端主窗口是 titleBarStyle:'hidden' + titleBarOverlay{height:40}，
  // 最小化/最大化/关闭三个原生按钮直接浮在页面右上角 40px 条内，压住 `.right-tabs`
  // （找到我 / 全局功能分析）与弹幕栏折叠按钮。Linux 开发期是浏览器标签页形态，没暴露。
  //
  // 判据分两半，缺一半这个缺陷就会悄悄回来：
  //   ① 负向：**普通浏览器**不许渲染这条（否则非桌面用户白丢 40px）；
  //   ② 正向：Electron UA 下真有一条 40px、贴顶、铺满、可拖动，并把内容推到 ≥40px。
  // 用独立 context 伪装 UA，避免污染后续区段的 page。
  // ---------------------------------------------------------------------------
  console.log('\n== RT-N43 DSH 桌面窗口（Electron）顶部让出 40px 原生按钮条 ==')
  {
    const ELECTRON_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) '
      + 'DeepSeek Harness/0.3.0 Chrome/138.0.7204.251 Electron/38.2.0 Safari/537.36'

    // ① 负向：当前 context 没有 Electron 标记，必须保持原布局
    const plainBar = await page.$('[data-testid=dsh-titlebar]')
    if (!plainBar) ok('普通浏览器（UA 无 Electron 标记）不渲染 .dsh-titlebar —— 布局与改动前一致')
    else bad('普通浏览器也渲染了 .dsh-titlebar', '判定把 Electron 与非 Electron 混同了：非桌面形态白占 40px 高度')

    // ② 正向：独立 context 伪装成 Electron
    const ectx = await browser.newContext({ viewport: { width: 1280, height: 800 }, userAgent: ELECTRON_UA })
    if (session) {
      await ectx.addCookies([{
        name: session.name, value: session.value, url: BASE, httpOnly: true, sameSite: 'Strict',
      }])
    }
    try {
      const epage = await ectx.newPage()
      await epage.goto(URL_APP, { waitUntil: 'domcontentloaded' })
      let barFound = true
      try {
        await epage.waitForSelector('[data-testid=dsh-titlebar]', { timeout: 20000 })
      } catch { barFound = false }
      await epage.waitForTimeout(1200)

      if (!barFound) {
        bad('Electron 环境下没有渲染 .dsh-titlebar',
          '原生按钮条仍会压住右上角内容（.right-tabs / 弹幕折叠按钮）—— 判定或接线断了')
      } else {
        const g = await epage.evaluate(() => {
          const q = s => document.querySelector(s)
          const bar = q('[data-testid=dsh-titlebar]')
          const r = bar.getBoundingClientRect()
          const app = q('.app')
          const next = app ? Array.from(app.children).find(c => c !== bar) : null
          const rt = q('.right-tabs')
          // -webkit-app-region 在部分 Chromium 构建里读不回计算值，退化为查 CSSOM 规则原文
          let dragFromCss = false
          for (const sheet of Array.from(document.styleSheets)) {
            let rules = []
            try { rules = Array.from(sheet.cssRules || []) } catch { continue }
            for (const rule of rules) {
              if (rule.selectorText && rule.selectorText.includes('.dsh-titlebar')) {
                if (/-webkit-app-region:\s*drag/.test(rule.cssText)) dragFromCss = true
              }
            }
          }
          return {
            h: Math.round(r.height), top: Math.round(r.top), w: Math.round(r.width),
            vw: innerWidth, vh: innerHeight,
            appH: app ? Math.round(app.getBoundingClientRect().height) : null,
            nextTop: next ? Math.round(next.getBoundingClientRect().top) : null,
            rightTabsTop: rt ? Math.round(rt.getBoundingClientRect().top) : null,
            computedDrag: (getComputedStyle(bar).getPropertyValue('-webkit-app-region') || '').trim(),
            dragFromCss,
          }
        })

        if (g.h === 40 && g.top === 0) ok(`Electron 下 titlebar 条 40px 且贴顶（视口 ${g.vw}×${g.vh}）`)
        else bad(`titlebar 条几何不对（高 ${g.h}px / top ${g.top}px，要求高 40px 且 top=0）`,
          '高度必须与 DSH 的 titleBarOverlay.height 一致，否则按钮仍旧压内容或白多出空白')

        if (g.w >= g.vw - 1) ok('titlebar 条横向铺满（右侧不留缝，原生按钮区被整条让开）')
        else bad(`titlebar 条没铺满（${g.w} < 视口 ${g.vw}）`)

        // 右上角内容的下沿：弹幕栏在最上，.right-tabs 紧随其后，两者都必须落在按钮条下方
        const below = Math.min(
          g.rightTabsTop === null ? 1e9 : g.rightTabsTop,
          g.nextTop === null ? 1e9 : g.nextTop,
        )
        if (below >= 40) ok(`右上角内容被推到原生按钮条下方（top=${below}px ≥ 40px）`)
        else bad(`右上角内容仍与原生按钮同区（top=${below}px < 40px）`,
          '这正是用户看到"最大化/最小化/叉压在画面上"的判据')

        if (g.computedDrag === 'drag' || g.dragFromCss) ok('titlebar 条是窗口拖动区（-webkit-app-region: drag）')
        else bad(`titlebar 条不是拖动区（computed=${g.computedDrag || '（空）'} / CSSOM=${g.dragFromCss}）`,
          '无边框窗口没有系统拖动条，用户将无法移动窗口')

        if (g.appH === null || g.appH <= g.vh + 1) ok(`让位没有撑出滚动条（.app 高 ${g.appH}px ≤ 视口 ${g.vh}px）`)
        else bad(`让位撑出了纵向滚动（.app 高 ${g.appH}px > 视口 ${g.vh}px）`)

        await epage.screenshot({ path: path.join(outDir, 'dsh-titlebar-electron.png') })
      }
    } finally {
      await ectx.close()
    }
  }

  // ---------------------------------------------------------------------------
  // RT-N44（2026-12-10，R73/P1）：远程 SSH 只读浏览面板
  // 守两件事：
  //   ① **远程不解析**的守卫真的在界面上生效（徽标 + 禁用的"拉回本地解析"）+ 没有保存/上传入口；
  //   ② 连接表单能打开、能导入 ~/.ssh/config；宿主端未重启（端点 404）时**如实说明**而不是空白。
  // 真正的 SSH 联网读取不在门禁里做（依赖外部服务器），由测试记录第 100 条的实测覆盖。
  // ---------------------------------------------------------------------------
  console.log('\n== RT-N44 远程 SSH 只读浏览面板 ==')
  {
    await page.click('[data-testid=open-remote]')
    let opened = true
    try { await page.waitForSelector('[data-testid=remote-panel]', { timeout: 8000 }) } catch { opened = false }
    if (!opened) {
      bad('点「🖥 远程」没打开面板', '检查 FileExplorer 的 onOpenRemote 接线')
    } else {
      ok('「🖥 远程」能打开只读浏览面板')
      const guard = await page.evaluate(() => {
        const banner = document.querySelector('[data-testid=remote-parse-blocked]')
        const pull = document.querySelector('[data-testid=remote-pull-disabled]')
        const badge = document.querySelector('[data-testid=remote-no-parse]')
        const buttons = Array.from(document.querySelectorAll('[data-testid=remote-panel] button'))
          .map((b) => (b.textContent || '').trim())
        return {
          bannerText: (banner?.textContent || '').trim(),
          pullDisabled: pull instanceof HTMLButtonElement ? pull.disabled : null,
          badgeText: (badge?.textContent || '').trim(),
          hasSaveLike: buttons.some((t) => /保存|上传|写入|推送/.test(t) && !/拉回本地/.test(t)),
        }
      })
      guard.badgeText.includes('不解析') ? ok(`常驻徽标写明「${guard.badgeText}」`)
        : bad(`徽标缺失或文案不对（${guard.badgeText}）`, '远程模式必须一眼看出不解析')
      guard.pullDisabled === true ? ok('「拉回本地解析」按钮存在但**禁用**（P2 才接）')
        : bad(`「拉回本地解析」不是禁用状态（disabled=${guard.pullDisabled}）`, 'P1 不允许在远程工程上解析')
      if (/拉回本地/.test(guard.bannerText)) ok('右侧说明指向「拉回本地」的下一步（不只是"不支持"）')
      else bad(`说明文案没有指路（${guard.bannerText.slice(0, 60)}）`)
      !guard.hasSaveLike ? ok('面板里**没有**保存/上传/写回入口（只读边界）')
        : bad('面板出现了写远端类按钮', 'P1 必须只读')

      // 自动预填（2026-12-10 实机踩坑）：用户会把灰色 placeholder 当成已填值，点测试直接吃 400。
      // 打开面板时必须替用户填好（上次连成功的 > 第一个像 IP 的主机）。
      const prefilled = await page.evaluate(() => ({
        host: document.querySelector('[data-testid=remote-host]')?.value || '',
        user: document.querySelector('[data-testid=remote-user]')?.value || '',
        key: document.querySelector('[data-testid=remote-key]')?.value || '',
        optionCount: document.querySelectorAll('[data-testid=remote-import] option').length,
      }))
      if (prefilled.optionCount <= 1) sk('没有可导入的 ~/.ssh/config 主机，跳过自动预填断言')
      else if (prefilled.host && prefilled.user && prefilled.key) ok(`打开面板即自动预填连接（${prefilled.user}@${prefilled.host}）`)
      else bad(`打开面板没有自动预填（host=${prefilled.host || '空'}）`, '灰色 placeholder 会被误当成已填值')

      const form = await page.evaluate(() => ({
        host: !!document.querySelector('[data-testid=remote-host]'),
        user: !!document.querySelector('[data-testid=remote-user]'),
        key: !!document.querySelector('[data-testid=remote-key]'),
        importSel: !!document.querySelector('[data-testid=remote-import]'),
        options: document.querySelectorAll('[data-testid=remote-import] option').length,
      }))
      form.host && form.user && form.key ? ok('连接表单三要素齐全（主机/用户/私钥）')
        : bad('连接表单缺字段', JSON.stringify(form))
      if (form.importSel && form.options > 1) ok(`「从 ~/.ssh/config 导入」列出了 ${form.options - 1} 个现成主机`)
      else sk('未发现可导入的 ~/.ssh/config 主机（或宿主端未加载 SSH 端点）')

      // 宿主端是否已加载 SSH 端点：404 说明插件宿主改动还没重启
      const probe = await page.evaluate(async () => {
        const r = await fetch('/api/rtlcockpit/ssh/config-hosts')
        return r.status
      })
      probe === 404
        ? sk('宿主端仍是旧 bundle（/ssh/config-hosts 返回 404）：插件宿主改动需**完全退出并重启** DSH')
        : probe === 200 ? ok('宿主端 SSH 端点已上线（/ssh/config-hosts 200）')
        : bad(`/ssh/config-hosts 返回 ${probe}（期望 200 或 404）`)
    }
    await page.evaluate(() => document.querySelector('[data-testid=remote-close]')?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    await page.waitForTimeout(300)
  }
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
      // R57（2026-11-18，用户要求）：来源/去向明细清单已去掉（左侧语句窗已能看代码，
      // 而且它占着状态机图要用的竖向空间）→ 这里改成守住"已移除"+"图上仍可点"
      before.detailLists === 0
        ? ok('来源/去向明细清单已移除（把空间让给状态机；R57）')
        : bad(`明细清单还在（${before.detailLists} 块）——R57 要求去掉`)
      (before.pickNodes ?? []).includes('sync1') && before.detailLists === 0
        ? ok('去掉清单后，流向图上的可点节点仍在（切换信号能力没丢）')
        : bad(`可点节点丢了（可点=${JSON.stringify(before.pickNodes)}）`)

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
  // 注意：这一项必须排在 RT-N12 **之前** —— 那一段会故意制造一次写盘失败，
  // 浏览器必然打出 "Failed to load resource: 400"，那是被测行为的预期产物，不该算作噪声。
  consoleErrors.length === 0 ? ok('无 console 报错 / 未捕获异常') : bad(`有 ${consoleErrors.length} 条错误`, consoleErrors.slice(0, 3).join(' | '))

  console.log('\n== RT-N12 显式保存：按钮 / 未保存标记 / 失败不炸应用（2026-10-01 新增） ==')
  // 真实落盘必须在**临时工程**上验证：往用户的真实工程里写文件是不可接受的
  // （门禁跑一次就改坏别人的代码）。可写/只读/写失败三种情形都在这里覆盖。
  const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-save-'))
  const tmpFile = path.join(tmpProj, 't.v')
  fs.writeFileSync(tmpFile, 'module t (input wire a, output wire b);\n  assign b = a;\nendmodule\n')
  const loadProject = async (root, waitMs) => {
    await page.evaluate(r => localStorage.setItem('rtlcockpit.projectRoot', r), root)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.editor-host', { timeout: 30000 })
    await page.waitForTimeout(waitMs)
  }
  const typeMarker = async (marker) => {
    await page.click('.editor-host')
    await page.keyboard.press('Control+End')
    await page.keyboard.type(marker)
    await page.waitForTimeout(400)
  }
  try {
    await page.setViewportSize({ width: 1400, height: 900 })
    await loadProject(tmpProj, 2500)
    const s0 = await page.evaluate(readSaveUi)
    s0.hasBtn ? ok('编辑器有「💾 保存」按钮') : bad('编辑器没有保存按钮')
    s0.disabled === true && s0.dots === 0
      ? ok('没有改动时保存按钮禁用、页签无未保存标记')
      : bad(`初始保存态不对（禁用=${s0.disabled} 未保存标记=${s0.dots}）`)

    await typeMarker('\n// RT-N12 保存验证')
    const s1 = await page.evaluate(readSaveUi)
    s1.disabled === false && (s1.status || '').includes('未保存') && s1.dots === 1
      ? ok(`改动后立即标记未保存（状态「${s1.status}」+ 页签 ●）`)
      : bad(`改动后未标记未保存（禁用=${s1.disabled} 状态=${s1.status} 标记=${s1.dots}）`)

    await page.click('.save-btn')
    await page.waitForTimeout(1000)
    const s2 = await page.evaluate(readSaveUi)
    s2.disabled === true && (s2.status || '').includes('已保存') && s2.dots === 0
      ? ok(`点保存后状态变「${s2.status}」、未保存标记清除`)
      : bad(`保存后状态不对（禁用=${s2.disabled} 状态=${s2.status} 标记=${s2.dots}）`)
    fs.readFileSync(tmpFile, 'utf-8').includes('RT-N12 保存验证')
      ? ok('内容真的落盘（磁盘文件已更新）')
      : bad('磁盘文件没有更新 —— 保存按钮只是改了内存状态')

    // 只读的内置示例工程：按钮禁用 + 写明原因（旧实现是静默不保存）
    await loadProject('sample-rtl', 2300)
    const s3 = await page.evaluate(readSaveUi)
    s3.hasBtn && s3.disabled === true && (s3.status || '').includes('只读')
      ? ok(`示例工程只读：按钮禁用且写明原因（「${s3.status}」）`)
      : bad(`只读工程表现不对（禁用=${s3.disabled} 状态=${s3.status}）`)

    // 写盘失败：只报内联错误，**不能**把整个应用换成启动失败页（旧实现走 setLoadError）
    fs.chmodSync(tmpFile, 0o444)
    await loadProject(tmpProj, 2500)
    await typeMarker('\n// 这次应该保存失败')
    await page.click('.save-btn')
    await page.waitForTimeout(1200)
    const s4 = await page.evaluate(readSaveUi)
    // 行首的 ';' 不能省：上一行以 ')' 结尾、这一行以 '(' 开头时，JS 不会自动插分号，
    // 会被解析成 `page.evaluate(readSaveUi)(s4.status…)` → 在 s4 初始化前访问它（TDZ）。
    ;(s4.status || '').includes('保存失败') && !s4.bootError && s4.editorAlive
      ? ok(`写盘失败只报内联错误、应用仍在（「${String(s4.status).slice(0, 40)}…」）`)
      : bad(`写盘失败处理不对（状态=${s4.status} 启动失败页=${s4.bootError} 编辑器在=${s4.editorAlive}）`)
    s4.dots === 1 && s4.disabled === false
      ? ok('失败后仍标记未保存、按钮可重试')
      : bad(`失败后未保留可重试状态（标记=${s4.dots} 禁用=${s4.disabled}）`)
    fs.readFileSync(tmpFile, 'utf-8').includes('应该保存失败')
      ? bad('只读文件竟然被写入了')
      : ok('只读文件确实没被写入')
  } catch (e) {
    bad(`RT-N12 执行异常：${e.message}`, '检查编辑器/保存区的 DOM 是否改名')
  } finally {
    try { fs.chmodSync(tmpFile, 0o644) } catch { /* 忽略 */ }
    fs.rmSync(tmpProj, { recursive: true, force: true })
  }

  console.log('\n== RT-N13 文件导航：多页签已去掉 → 浏览历史前后切换（2026-10-01 改；原"页签可关闭"） ==')
  // 历史：用户报"页签太多，像快速点到最近点开的代码，找不到" → 先做"可关闭的页签"，
  // 再按新要求（R28）**去掉多页签**，改成「◀ 上一个 / 下一个 ▶」在浏览历史里前后走。
  // 本组断言：① 页签不许回来；② 打开多个文件后能一路回退到最早的；
  // ③ 未保存标记与"另有未保存"提示仍在；④ 「🕘 最近」仍能把文件找回来。
  const tmpTabs = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-tabs-'))
  const tabFiles = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(n => `${n}.v`)
  for (const f of tabFiles) {
    fs.writeFileSync(path.join(tmpTabs, f),
      `module ${f.replace('.v', '')} (input wire i, output wire o);\n  assign o = i;\nendmodule\n`)
  }
  const openTreeFile = async (idx) => {
    await page.evaluate(i => {
      const rows = document.querySelectorAll('.explorer-row.file')
      rows[i]?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    }, idx)
    await page.waitForTimeout(400)
  }
  const clickNav = async (id) => { await page.click(`[data-testid=${id}]`); await page.waitForTimeout(500) }
  try {
    await loadProject(tmpTabs, 2500)
    const t0 = await page.evaluate(readTabsUi)
    t0.tabs.length === 0 && t0.closes === 0 && !!t0.active
      ? ok(`载入后**没有页签**（也不会列出工程全部 ${tabFiles.length} 个文件），只显示当前文件「${t0.active}」`)
      : bad(`页签没有被去掉（页签=${t0.tabs.length} 关闭按钮=${t0.closes}）`, JSON.stringify(t0.tabs))

    // 依次打开 8 个文件 → 历史变长；「上一个」可用、「下一个」在末端禁用
    for (let i = 0; i < tabFiles.length; i++) await openTreeFile(i)
    const t1 = await page.evaluate(readTabsUi)
    t1.tabs.length === 0 && t1.closes === 0
      ? ok('打开多个文件后仍然是单文件视图（页签与关闭按钮都没回来）')
      : bad(`又出现页签了（页签=${t1.tabs.length} 关闭按钮=${t1.closes}）`)
    // 初始自动打开的那个文件（通常是 a.v）再被点一次是"同一文件"，按设计**不入**历史，
    // 所以历史条数 = 1 + 点开的**不同**文件数
    const distinct = tabFiles.filter(f => f !== (t0.active || '').replace('●', '').trim()).length + 1
    t1.pos === `${distinct}/${distinct}` && t1.prevDisabled === false && t1.nextDisabled === true
      ? ok(`打开 ${tabFiles.length} 个文件后历史共 ${t1.pos}（初始文件 + 点开的不同文件；「下一个」在末端禁用）`)
      : bad(`历史位置不对（pos=${t1.pos} 期望 ${distinct}/${distinct} prev=${t1.prevDisabled} next=${t1.nextDisabled}）`)

    // 编辑当前文件 → 当前文件名旁出现未保存标记
    await page.click('.editor-host')
    await page.keyboard.press('Control+End')
    await page.keyboard.type('\n// RT-N13 未保存痕迹')
    await page.waitForTimeout(400)
    const t2 = await page.evaluate(readTabsUi)
    t2.dots === 1 ? ok('编辑后当前文件名旁出现未保存标记 ●') : bad(`未保存标记数=${t2.dots}（期望 1）`)

    // 带着未保存改动切走 → 必须给全局提示（改动不能悄悄丢）
    const editedFile = (t2.active || '').replace(/●/g, '').trim()
    await clickNav('file-prev')
    const t3 = await page.evaluate(readTabsUi)
    ;(t3.hiddenDirty || '').includes('另有')
      ? ok(`带着未保存改动切到别的文件：给出全局提示「${t3.hiddenDirty}」（改动仍在内存里）`)
      : bad(`切走后没有"另有未保存"提示（提示=${t3.hiddenDirty}）`)

    // 从「🕘 最近」把它找回来：内容与未保存标记都在
    await page.click('.recent-menu button')
    await page.waitForTimeout(250)
    await page.evaluate(() => {
      const item = Array.from(document.querySelectorAll('.recent-item'))
        .find(b => b.textContent.includes('RT-N13') || true)
      item?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(700)
    const t4 = await page.evaluate(readTabsUi)
    const clean = (t) => (t || '').replace(/●/g, '').trim()
    clean(t4.active) === clean(editedFile) && t4.dots === 1 && t4.hasTrace
      ? ok(`从「🕘 最近」找回：文件切回来了、未保存标记与内容都还在（${editedFile}）`)
      : bad(`从最近找回失败（当前=${t4.active} 标记=${t4.dots} 内容还在=${t4.hasTrace} 期望=${editedFile}）`)
    // 一路回退到最早那个文件 → 「上一个」变禁用（历史边界）
    // 注意：不能用 page.click —— 按钮一旦禁用，Playwright 会一直等它可用（超时）
    for (let i = 0; i < tabFiles.length + 3; i++) {
      const more = await page.evaluate(() => {
        const b = document.querySelector('[data-testid=file-prev]')
        if (!b || b.disabled) return false
        b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        return true
      })
      if (!more) break
      await page.waitForTimeout(300)
    }
    const t5 = await page.evaluate(readTabsUi)
    t5.prevDisabled === true && t5.nextDisabled === false && t5.recentBtn
      ? ok('一路回退到最早的文件后「上一个」禁用、「下一个」可用，且「🕘 最近」仍可用')
      : bad(`历史边界不对（prev=${t5.prevDisabled} next=${t5.nextDisabled} 最近=${t5.recentBtn}）`)
  } finally {
    fs.rmSync(tmpTabs, { recursive: true, force: true })
  }

  console.log('\n== RT-N14 Vibe 对话等待指示 + 失败不再留空气泡（2026-10-01 新增） ==')
  // 用户报："发出一句话，AI 侧没有动画指示，不太清楚是死了还是正在回复。"
  // 用 page.route **拦掉模型流**（延迟 1.8s 再返回固定帧）——既不消耗 token，也不受模型快慢影响。
  const streamPattern = '**/api/rtlcockpit/vibe/chat/stream'
  let vibeMode = 'normal'
  await page.route(streamPattern, async route => {
    if (vibeMode === 'error') {
      await route.fulfill({
        status: 200, headers: { 'Content-Type': 'application/x-ndjson', 'X-RTLCockpit-Mode': 'in-process' },
        body: ndjsonFrames([{ type: 'error', message: '模拟的链路错误' }, { type: 'done' }]),
      })
      return
    }
    if (vibeMode === 'empty') {
      await route.fulfill({
        status: 200, headers: { 'Content-Type': 'application/x-ndjson', 'X-RTLCockpit-Mode': 'in-process' },
        body: ndjsonFrames([{ type: 'done' }]),
      })
      return
    }
    if (vibeMode === 'abort') { await route.abort('failed'); return }
    await new Promise(r => setTimeout(r, 1800))
    await route.fulfill({
      status: 200, headers: { 'Content-Type': 'application/x-ndjson', 'X-RTLCockpit-Mode': 'in-process' },
      body: ndjsonFrames([{ type: 'delta', text: '收到，正在处理。' }, { type: 'done' }]),
    })
  })
  const askVibe = async (text, waitMs) => {
    await page.fill('.vibe-input textarea', text)
    await page.keyboard.press('Enter')
    await page.waitForTimeout(waitMs)
    return page.evaluate(readVibeUi)
  }
  try {
    await loadProject('sample-rtl', 2500)
    const backend = (await page.evaluate(readVibeUi)).backend
    if (!backend.includes('🟢')) {
      bad(`Vibe 后端不是 live（当前「${backend}」）`,
          'RT-N14 需要真实后端（宿主 health 正常）；离线演示下等待极短，测不出等待指示')
    } else {
      // ① 等待中：必须有可见且会动的指示
      const w = await askVibe('RT-N14 等待指示', 600)
      w.thinking && w.role === 'status' && w.dots === 3
        ? ok(`等待中显示三点脉冲指示（role=status，${w.dots} 个点）`)
        : bad(`等待中没有可动指示（thinking=${w.thinking} role=${w.role} dots=${w.dots}）`)
      ;(w.badge || '').includes('等待') && (w.sendBtn || '').includes('生成中') && w.sendDisabled === true
        ? ok(`等待中同时给出计时徽标「${w.badge}」并把发送按钮置为「${w.sendBtn}」`)
        : bad(`等待中的辅助指示不完整（徽标=${w.badge} 按钮=${w.sendBtn} 禁用=${w.sendDisabled}）`)
      // R29：等待期间还必须能「停止」（长工具循环以前只能干等）
      const stopBtn = await page.evaluate(() =>
        document.querySelector('[data-testid=vibe-stop]')?.textContent?.trim() ?? null)
      stopBtn === '停止'
        ? ok('等待期间提供「停止」按钮（长循环可随时中断）')
        : bad(`等待期间没有「停止」按钮（${stopBtn}）`)

      // ② 收到回复：指示消失、正文上屏、按钮回到「发送」
      //    注意不能用"按钮是否禁用"判断回合结束——发送后输入框被清空，按钮本就该禁用
      await page.waitForTimeout(1900)
      const done = await page.evaluate(readVibeUi)
      !done.thinking && (done.lastAssistant || '').includes('收到，正在处理') && done.sendBtn === '发送'
        ? ok('回复到达后等待指示消失、正文上屏、按钮恢复「发送」')
        : bad(`回复到达后状态不对（指示=${done.thinking} 正文=${String(done.lastAssistant).slice(0, 24)} 按钮=${done.sendBtn}）`)

      // ③ 错误帧 / 请求失败 / 空回复：都不允许留一个没有解释的空气泡
      vibeMode = 'error'
      const e1 = await askVibe('RT-N14 错误帧', 900)
      ;(e1.lastAssistant || '').includes('模拟的链路错误')
        ? ok('错误帧写进气泡（不再静默）')
        : bad(`错误帧没有呈现（气泡=${String(e1.lastAssistant).slice(0, 30)}）`)

      // route.abort 的失败会经 provider 的 error 帧报出来（浏览器侧文案是 Failed to fetch），
      // 所以这里只要求"气泡里有明确告警"，不绑定具体措辞
      vibeMode = 'abort'
      const e2 = await askVibe('RT-N14 请求失败', 1200)
      // ⚠ 2026-10-01（R34）：气泡里现在还有"复制"按钮的文字，不能再用 startsWith('⚠️') 判定
      ;(e2.lastAssistant || '').includes('⚠️')
        ? ok(`请求失败时给出明确告警（「${String(e2.lastAssistant).replace(/^复制/, '').slice(0, 28)}…」）`)
        : bad(`请求失败没有说明（气泡=${String(e2.lastAssistant).slice(0, 40)}）`)

      vibeMode = 'empty'
      const e3 = await askVibe('RT-N14 空回复', 1200)
      ;(e3.lastAssistant || '').includes('模型没有返回内容')
        ? ok('空回复也有解释（不留空气泡）')
        : bad(`空回复没有解释（气泡=${String(e3.lastAssistant).slice(0, 30)}）`)
    }
  } catch (e) {
    bad(`RT-N14 执行异常：${e.message}`, '检查 Vibe 对话区/等待指示的 DOM 是否改名')
  } finally {
    await page.unroute(streamPattern)
  }


  console.log('\n== RT-N15 默认针对当前打开的文件、用户不必报文件名（2026-10-01 新增） ==')
  // 用户报："最好是默认针对当前打开的文件提问，不用专门告诉它看哪个文件了。"
  // 做法：既让界面写明"默认针对：<file>（哪几行）"，又让**请求体**自带文件上下文。
  // 这里直接抓请求体来证明——提问内容里**不出现文件名**，请求里也必须带着它。
  const scopePattern = '**/api/rtlcockpit/vibe/chat/stream'
  let scopeBody = null
  await page.route(scopePattern, async route => {
    try { scopeBody = route.request().postDataJSON() } catch { scopeBody = null }
    await route.fulfill({
      status: 200, headers: { 'Content-Type': 'application/x-ndjson', 'X-RTLCockpit-Mode': 'in-process' },
      body: ndjsonFrames([{ type: 'delta', text: '好的' }, { type: 'done' }]),
    })
  })
  try {
    await loadProject('sample-rtl', 2500)
    const scope = await page.evaluate(readScopeUi)
    const file = scope.activeTab
    scope.present && file && (scope.text || '').includes(file)
      ? ok(`界面常驻提示写明默认针对哪个文件（「${(scope.text || '').slice(0, 40)}…」）`)
      : bad(`没有"默认针对"提示或没写文件名（提示=${scope.text} 当前页签=${file}）`)
    ;(scope.text || '').includes('不用说明是哪个文件')
      ? ok('提示里明确告诉用户"不用说明是哪个文件"')
      : bad(`提示没有说明可以省略文件名（${scope.text}）`)
    ;(scope.placeholder || '').includes(file || '\u0000')
      ? ok(`输入框占位符带上当前文件名（「${scope.placeholder}」）`)
      : bad(`占位符没有体现当前文件（${scope.placeholder}）`)

    // 提问里**故意不提文件名**
    await page.fill('.vibe-input textarea', '这个模块有哪些时钟？')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(1500)
    const msgs = scopeBody && Array.isArray(scopeBody.messages) ? scopeBody.messages : []
    const lastUser = msgs.filter(m => m.role === 'user').pop()
    const text = typeof lastUser?.content === 'string' ? lastUser.content : ''
    text.includes(file || '\u0000') && text.includes('【本轮默认上下文】')
      ? ok(`提问里没写文件名，请求体仍自带当前文件并标成默认上下文（${file}）`)
      : bad(`请求体缺少文件上下文（抓到的 user 文本=${JSON.stringify(text.slice(0, 120))}）`)
    // 行首不能直接放正则字面量：上一行以 ')' 结尾时会被解析成除法（ASI 陷阱）
    const hasRange = /已附带第 \d+–\d+ 行|内容已按上下文预算裁剪/.test(text)
    hasRange
      ? ok('请求体写清了附带的行区间/裁剪情况（模型知道看到的是哪一段）')
      : bad(`请求体没写行区间（${JSON.stringify(text.slice(-120))}）`)
    ;(typeof scopeBody?.system === 'string' && scopeBody.system.includes('不要反问'))
      ? ok('system 里带"不要反问是哪个文件"的规则')
      : bad('system 缺少"默认针对当前文件"的规则')
  } catch (e) {
    bad(`RT-N15 执行异常：${e.message}`, '检查 vibe-scope 提示或请求体形状')
  } finally {
    await page.unroute(scopePattern)
  }


  console.log('\n== RT-N16 默认整文件 + 需要时全工程检索（2026-10-01 新增） ==')
  // 用户报："默认指向打开的文件后，搜索范围特别窄，只有当前文件的某些行"；
  // 本意是"不指定文件时针对当前文件问；需要全工程搜索时就搜整个工程"。
  // 这条**抓真实请求体**：默认必须是整文件；提问里出现"当前文件没有的标识符"时，
  // 请求体里必须出现【全工程检索】块并带 文件:行号。
  const searchPattern = '**/api/rtlcockpit/vibe/chat/stream'
  let searchBody = null
  await page.route(searchPattern, async route => {
    try { searchBody = route.request().postDataJSON() } catch { searchBody = null }
    await route.fulfill({
      status: 200, headers: { 'Content-Type': 'application/x-ndjson', 'X-RTLCockpit-Mode': 'in-process' },
      body: ndjsonFrames([{ type: 'delta', text: '好的' }, { type: 'done' }]),
    })
  })
  try {
    const tmpSearch = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-search-'))
    fs.writeFileSync(path.join(tmpSearch, 'cur.v'),
      'module cur (input wire clk, output wire y);\n  wire here_only = clk;\n  assign y = here_only;\nendmodule\n')
    fs.writeFileSync(path.join(tmpSearch, 'other.v'),
      'module other (input wire clk);\n  wire elsewhere_sig = clk;\nendmodule\n')
    await loadProject(tmpSearch, 2500)
    const ui0 = await page.evaluate(readSearchUi)
    const curLines = fs.readFileSync(path.join(tmpSearch, 'cur.v'), 'utf-8').split('\n').length
    ;(ui0.scope || '').includes(`连带第 1–${curLines} 行`)
      ? ok(`默认附带**整文件**（提示写明全文 1–${curLines} 行，不再是光标窗口）`)
      : bad(`默认不是整文件（提示=${ui0.scope}，期望 1–${curLines} 行）`)

    // 问当前文件里没有的标识符 → 应自动全工程检索
    await page.fill('.vibe-input textarea', 'elsewhere_sig 在哪儿定义？')
    await page.waitForTimeout(400)
    const ui1 = await page.evaluate(readSearchUi)
    ;(ui1.scope || '').includes('将全工程检索')
      ? ok(`输入时预览会提示将做全工程检索（「${(ui1.scope || '').slice(-28)}」）`)
      : bad(`输入时没有检索预览（${ui1.scope}）`)

    await page.keyboard.press('Enter')
    await page.waitForTimeout(1500)
    const msgs = searchBody && Array.isArray(searchBody.messages) ? searchBody.messages : []
    const lastUser = msgs.filter(m => m.role === 'user').pop()
    const text = typeof lastUser?.content === 'string' ? lastUser.content : ''
    text.includes('【全工程检索】') && text.includes('other.v') && /L2\b/.test(text)
      ? ok('请求体里带上全工程检索结果（文件 + 行号）')
      : bad(`请求体缺少全工程检索块（${JSON.stringify(text.slice(-140))}）`)
    text.includes('elsewhere_sig')
      ? ok('检索词来自用户的提问（模型知道在找什么）')
      : bad('检索块里没有检索词')
    const ui2 = await page.evaluate(readSearchUi)
    ;(ui2.search || '').includes('命中')
      ? ok(`界面如实显示上一轮检索结果（「${ui2.search}」）`)
      : bad(`界面没有显示检索结果（${ui2.search}）`)

    // 只问当前文件里有的东西 → 不该触发全工程检索（省 token）
    searchBody = null
    await page.fill('.vibe-input textarea', 'here_only 是怎么用的？')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(1500)
    const msgs2 = searchBody && Array.isArray(searchBody.messages) ? searchBody.messages : []
    const t2 = msgs2.filter(m => m.role === 'user').pop()
    const text2 = typeof t2?.content === 'string' ? t2.content : ''
    !text2.includes('【全工程检索】')
      ? ok('问当前文件里已有的标识符时**不触发**全工程检索（不浪费预算）')
      : bad('不该检索却检索了（请求体里出现了全工程检索块）')
    fs.rmSync(tmpSearch, { recursive: true, force: true })
  } catch (e) {
    bad(`RT-N16 执行异常：${e.message}`, '检查 vibe-scope-search 提示或请求体形状')
  } finally {
    await page.unroute(searchPattern)
  }


  console.log('\n== RT-N17 `include 跟随 + 头文件解析（2026-10-01 新增） ==')
  // 用户报："include 的文件的信号关系，代码框架和信号流向都体现不出来。"
  // 用一个"include 在工程根之外"的临时工程复现真实工程形态（rtl/ 与 include/ 是兄弟目录）：
  //   ① 被 include 的文件必须被跟随载入（并在界面上看得见、点得开）；
  //   ② 头文件里的模块必须进工程模型 → 框图节点**不得标"黑盒"**。
  const tmpInc = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-inc-'))
  try {
    fs.mkdirSync(path.join(tmpInc, 'rtl'), { recursive: true })
    fs.mkdirSync(path.join(tmpInc, 'include'), { recursive: true })
    fs.writeFileSync(path.join(tmpInc, 'rtl', 'top.v'), [
      '`include "child.svh"',
      'module top (input wire clk, input wire [7:0] din, output wire [7:0] dout);',
      '  wire [7:0] mid;',
      // 参数覆盖里带宏：宏行若被整行吞掉，这个实例会被静默丢弃（R18）→ 链断在这里
      '  child #(.W(`WIDTH)) u_child (.in(din), .rev(mid));',
      '  assign dout = mid;',
      'endmodule',
      '',
    ].join('\n'))
    // 头文件：缩进 + 条件编译块内的模块（真实 .svh 常见形态）
    // 一个子目录里的文件：用于断言"目录默认展开"（折叠时它的行不可见）
    fs.mkdirSync(path.join(tmpInc, 'rtl', 'sub'), { recursive: true })
    fs.writeFileSync(path.join(tmpInc, 'rtl', 'sub', 'leaf.v'),
      'module leaf (input wire a, output wire b);\n  assign b = a;\nendmodule\n')
    fs.writeFileSync(path.join(tmpInc, 'include', 'child.svh'), [
      '`ifndef CHILD_INCLUDED',
      '`define CHILD_INCLUDED',
      '  module child (input wire [7:0] in, output wire [7:0] rev);',
      '    assign rev = in;',
      '  endmodule',
      '`endif',
      '',
    ].join('\n'))
    await loadProject(path.join(tmpInc, 'rtl'), 3000)
    const ui = await page.evaluate(readIncludeUi)
    ;(ui.notice || '').includes('已载入 1')
      ? ok(`界面报出 include 跟随结果（「${ui.notice}」）`)
      : bad(`没有 include 跟随提示（${ui.notice}）`)
    ui.followed.some(f => f.includes('child.svh'))
      ? ok(`被 include 的工程外文件列在树上（${ui.followed.join(' / ')}）`)
      : bad(`跟随列表里没有 child.svh（${ui.followed.join(',')}）`)

    // 点一下跟随文件：应能打开（说明内容真的加载进来了）
    await page.evaluate(() => {
      Array.from(document.querySelectorAll('.explorer-include-file'))
        .find(b => b.textContent.includes('child.svh'))
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(600)
    const opened = await page.evaluate(readIncludeUi)
    opened.tabs.some(t => t.includes('child.svh'))
      ? ok('点击跟随文件能打开（内容确已载入 files）')
      : bad(`点击后页签没有它（${opened.tabs.join(',')}）`)

    // 关键：头文件里定义的模块要进工程模型 → 框图节点不带"黑盒"
    // （展开 top 的子节点）
    await page.evaluate(() => {
      const g = Array.from(document.querySelectorAll('.diagram-svg g'))
        .find(x => Array.from(x.children).some(c => c.tagName.toLowerCase() === 'text' && c.textContent.trim() === 'top'))
      const pg = g && Array.from(g.children).find(c => c.tagName.toLowerCase() === 'g'
        && Array.from(c.children).some(t => t.textContent.trim() === '+'))
      const pl = pg && Array.from(pg.children).find(t => t.textContent.trim() === '+')
      pl?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(1200)
    const nodes = await page.evaluate(readDiagramNodes)
    const childNode = nodes.find(t => t.includes('child'))
    childNode !== undefined && !nodes.some(t => t.includes('child') && t.includes('黑盒'))
      ? ok(`include 里定义的子模块出现在框图且**不是黑盒**（「${childNode}」）`)
      : bad(`框图里 child 节点缺失或仍标黑盒（节点: ${nodes.join(' | ')}）`)
    // 该实例的参数覆盖里带宏：宏行被整行吞掉时实例会被丢弃 → 父节点下就没有 child
    nodes.some(t => t.includes('u_child'))
      ? ok('参数覆盖里带宏时实例仍挂在父节点下（层级链不断，R18）')
      : bad(`父节点下没有 u_child（节点: ${nodes.join(' | ')}）`)

    // 顺手守住"首次默认展开全部目录"（真实工程 13 个目录曾经全折叠，
    // 根因是挂载时树还是空的 → loadExpanded 返回空集合 → "默认展开"永不生效）。
    // 判据：子目录里的文件行必须可见（折叠时只剩根目录那 1 行）。
    ui.visibleFiles >= 2
      ? ok(`首次加载默认展开目录（子目录里的文件可见：${ui.visibleFiles} 行）`)
      : bad(`目录默认折叠，子目录文件看不见（可见 ${ui.visibleFiles} 行，期望 ≥ 2）`)
  } catch (e) {
    bad(`RT-N17 执行异常：${e.message}`, '检查 explorer-include 提示或框图节点渲染')
  } finally {
    fs.rmSync(tmpInc, { recursive: true, force: true })
  }


  console.log('\n== RT-N18 附带范围提示必须与实际发出的一致（2026-10-01 新增） ==')
  // 用户报："vibe coding 界面，无法看到代码"；模型回复"第 1–41 行到了我这里，42 行以后一个字节都没到"。
  // 根因：1217 行的文件超预算被裁成 41 行，而界面提示仍写着"附带第 1–1217 行"（提示在撒谎），
  // 且裁剪说明只出现在"没有消息"的空状态里，对话一开始就看不见。
  const tmpBig = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-attach-'))
  const bigLines = 1500
  try {
    // 每行约 40 字符 → 全文件 ≈ 13k tokens，6000 预算必然放不下，必须收缩
    fs.writeFileSync(path.join(tmpBig, 'big.v'),
      'module big (\n  input wire clk,\n  output wire q\n);\n' +
      Array.from({ length: bigLines }, (_, i) => `  assign w${i} = clk;  // 这是第 ${i + 5} 行的填充注释`).join('\n') +
      '\n  assign q = clk;\nendmodule\n')
    // 新工程必须是**空对话**：VibeChat 的历史 key 用的是工程根，
    // 之前传的是配置里的存档值（cfg.paths.projectRoot）→ 切换工程后读到**上一个工程的历史**
    // （实测：临时工程继承了 sample-rtl 的 10 条历史，把上下文预算吃光 → 文件被整段丢掉）。
    const priorMsgs = await page.evaluate(() => document.querySelectorAll('.vibe-msg').length)
    priorMsgs === 0
      ? ok('切换工程后对话历史不串台（新工程从空对话开始）')
      : bad(`新工程里出现了 ${priorMsgs} 条历史消息（历史 key 用错了工程根）`)
    let body = null
    const attachPattern = '**/api/rtlcockpit/vibe/chat/stream'
    await page.route(attachPattern, async route => {
      try { body = route.request().postDataJSON() } catch { body = null }
      await route.fulfill({
        status: 200, headers: { 'Content-Type': 'application/x-ndjson', 'X-RTLCockpit-Mode': 'in-process' },
        body: ndjsonFrames([{ type: 'delta', text: '好的' }, { type: 'done' }]),
      })
    })
    // 预算必须在**页面加载前**写进 localStorage（配置只在启动时读一次）
    await page.evaluate(() => {
      const cfg = JSON.parse(localStorage.getItem('rtlcockpit.config') || '{}')
      cfg.version = '1.7.1'
      cfg.vibeChat = { ...(cfg.vibeChat || {}), maxContextTokens: 6000 }
      localStorage.setItem('rtlcockpit.config', JSON.stringify(cfg))
    })
    await loadProject(tmpBig, 3000)
    // 光标放到文件中部（约 500 行）
    await page.click('.editor-host')
    await page.keyboard.press('Control+Home')
    for (let i = 0; i < 500; i++) await page.keyboard.press('ArrowDown')
    await page.waitForTimeout(900)
    const ui1 = await page.evaluate(readAttachUi)
    const cursorLine = await page.evaluate(() => {
      const m = /光标第 (\d+) 行/.exec(document.querySelector('.vibe-scope')?.textContent || '')
      return m ? Number(m[1]) : null
    })
    ui1.range && ui1.range[0] > 1 && cursorLine && ui1.range[0] <= cursorLine && ui1.range[1] >= cursorLine
      ? ok(`预算不够时提示写明**围绕光标**的实际区间（第 ${ui1.range[0]}–${ui1.range[1]} 行，光标 ${cursorLine}）`)
      : bad(`超预算时提示区间不对（${JSON.stringify(ui1.range)}，光标 ${cursorLine}）`)
    ;(ui1.notice || '').includes('预算')
      ? ok(`裁剪说明**常驻可见**（「${(ui1.notice || '').slice(0, 40)}…」）`)
      : bad(`裁剪说明没有常驻显示（${ui1.notice}）`)

    await page.fill('.vibe-input textarea', '这个模块做什么？')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(1500)
    const msgs = body && Array.isArray(body.messages) ? body.messages : []
    const userText = (msgs.filter(m => m.role === 'user').pop() || {}).content
    const sent = typeof userText === 'string' ? userText : ''
    const m = /已附带第 (\d+)–(\d+) 行/.exec(sent)
    const sentRange = m ? [Number(m[1]), Number(m[2])] : null
    const codeLines = (sent.split('```')[1] || '').split('\n').length
    sentRange && ui1.range && sentRange[0] === ui1.range[0] && sentRange[1] === ui1.range[1]
      ? ok(`提示与**实际发出**的区间一致（都是 ${sentRange[0]}–${sentRange[1]}）`)
      : bad(`提示与实发不一致：提示=${JSON.stringify(ui1.range)} 实发=${JSON.stringify(sentRange)}`)
    // 注意：切片文本两端会加"省略"标记行，所以代码块行数会比区间跨度多 1–2 行
    const span = sentRange ? sentRange[1] - sentRange[0] + 1 : 0
    sentRange && Math.abs(span - codeLines) <= 4
      ? ok(`请求体里真的带了这么多行（实发 ${codeLines} 行 ≈ 声明的 ${span} 行 + 省略标记）`)
      : bad(`请求体行数与声明的区间不符（声明 ${span} 行，实发 ${codeLines} 行）`)
    sentRange && sentRange[0] > 1 && sent.includes('省略前')
      ? ok('被裁掉的部分有**显式缺口标记**（模型知道这不是全文，不会假装看完了）')
      : bad(`被裁剪但没有显式缺口标记（sentRange=${JSON.stringify(sentRange)}）`)

    // 预算够大（默认 64000）时：整份文件、且**不该**出现裁剪提示
    await page.evaluate(() => {
      const cfg = JSON.parse(localStorage.getItem('rtlcockpit.config') || '{}')
      cfg.vibeChat = { ...(cfg.vibeChat || {}), maxContextTokens: 64000 }
      localStorage.setItem('rtlcockpit.config', JSON.stringify(cfg))
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.editor-host', { timeout: 30000 })
    await page.waitForTimeout(2500)
    const ui2 = await page.evaluate(readAttachUi)
    const total = bigLines + 7
    ui2.range && ui2.range[0] === 1 && ui2.range[1] === total && !ui2.notice
      ? ok(`预算足够时提示写明**整份文件**（第 1–${total} 行）且无裁剪提示`)
      : bad(`预算足够时提示不对（${JSON.stringify(ui2.range)} 共 ${total} 行，提示=${ui2.notice}）`)
    await page.unroute(attachPattern)
    fs.rmSync(tmpBig, { recursive: true, force: true })
  } catch (e) {
    bad(`RT-N18 执行异常：${e.message}`, '检查 vibe-scope 提示或请求体形状')
  }


  console.log('\n== RT-N19 原生工具 + agent 循环（2026-10-01 新增） ==')
  // 用户要求："像正常 ai agent 那样工作……应该有权限创建文本，搜索工具之类的"。
  // 这条用**桩流**验证客户端驱动的循环（不消耗 token、不依赖宿主重启）：
  //   第 1 次请求 → 模型只要工具（tool-call 帧）→ 客户端**本地执行** read_file
  //   → 把结果以原生 tool-role 消息**再问一次** → 第 2 次请求里必须带上工具结果 → 模型给出最终回答。
  const tmpTool = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-tool-'))
  try {
    fs.writeFileSync(path.join(tmpTool, 'a.v'), 'module a (input wire clk, output wire q);\n  assign q = clk;\nendmodule\n')
    fs.writeFileSync(path.join(tmpTool, 'b.v'), 'module b (input wire x, output wire y);\n  assign y = x;  // B_MARKER\nendmodule\n')
    const bodies = []
    const toolPattern = '**/api/rtlcockpit/vibe/chat/stream'
    await page.route(toolPattern, async route => {
      let body = null
      try { body = route.request().postDataJSON() } catch { body = null }
      bodies.push(body)
      const n = bodies.length
      const frames = n === 1
        ? [
          { type: 'delta', text: '我先读一下 b.v。' },
          { type: 'tool-call', id: 'c1', name: 'read_file', arguments: JSON.stringify({ path: 'b.v' }) },
          { type: 'done' },
        ]
        : [{ type: 'delta', text: 'b.v 里 y 由 x 直接驱动。' }, { type: 'done' }]
      await route.fulfill({
        status: 200, headers: { 'Content-Type': 'application/x-ndjson', 'X-RTLCockpit-Mode': 'in-process' },
        body: ndjsonFrames(frames),
      })
    })
    await loadProject(tmpTool, 2500)
    await page.fill('.vibe-input textarea', 'b.v 里 y 是怎么来的？')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(2500)

    const b1 = bodies[0] ?? {}
    Array.isArray(b1.tools) && b1.tools.length >= 5 && b1.tools.some(t => t.name === 'read_file')
      ? ok(`第 1 次请求带上工具声明（${(b1.tools || []).length} 个，含 read_file）`)
      : bad(`第 1 次请求没有带工具声明（${JSON.stringify((b1.tools || []).map(t => t && t.name))}）`)
    const msgs2 = (bodies[1] ?? {}).messages ?? []
    const toolMsg = msgs2.find(m => m && m.role === 'tool')
    toolMsg && String(toolMsg.toolCallId) === 'c1'
      ? ok('第 2 次请求带回了**原生 tool-role 结果**（toolCallId 与调用对上）')
      : bad(`第 2 次请求缺少工具结果（role=tool 的消息：${JSON.stringify(toolMsg)}）`)
    const toolText = JSON.stringify(toolMsg && toolMsg.content)
    toolText.includes('B_MARKER')
      ? ok('工具结果里是**真实的文件内容**（客户端本地读取，模型据此作答）')
      : bad(`工具结果里没有文件内容：${toolText.slice(0, 120)}`)
    // 注意边界：客户端→宿主这一段用的是 `toolCalls` 字段（成对的 toolCallId 才能对上）；
    // 转成 dsh 原生 `tool-call` 内容块是宿主的事，那条由冒烟断言覆盖。
    const asst2 = msgs2.find(m => m && m.role === 'assistant'
      && Array.isArray(m.toolCalls) && m.toolCalls.some(c => c && c.id === 'c1'))
    asst2
      ? ok('第 2 次请求带回了 assistant 的工具调用（toolCalls 里是对得上的 c1）')
      : bad(`第 2 次请求缺少 assistant 的工具调用（${JSON.stringify(msgs2.map(m => ({ r: m && m.role, tc: m && m.toolCalls })))}）`)
    const rows = await page.evaluate(() => Array.from(document.querySelectorAll('.vibe-tool-row')).map(r => r.textContent.trim()))
    rows.some(r => r.includes('read_file'))
      ? ok(`界面上看得到工具活动（「${(rows[0] || '').slice(0, 48)}…」）`)
      : bad(`界面没有显示工具活动（rows=${JSON.stringify(rows)}）`)
    const finalText = await page.evaluate(() => Array.from(document.querySelectorAll('.vibe-msg.assistant .vibe-content')).pop()?.textContent ?? '')
    finalText.includes('y 由 x 直接驱动')
      ? ok('循环结束后把模型的最终回答显示出来')
      : bad(`最终回答缺失（${finalText.slice(0, 80)}）`)
    // 关掉开关 → 不该再下发工具（退化为旧行为）
    await page.evaluate(() => {
      const cfg = JSON.parse(localStorage.getItem('rtlcockpit.config') || '{}')
      cfg.version = '1.7.1'
      cfg.vibeChat = { ...(cfg.vibeChat || {}), agentTools: false }
      localStorage.setItem('rtlcockpit.config', JSON.stringify(cfg))
    })
    bodies.length = 0
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.editor-host', { timeout: 30000 })
    await page.waitForTimeout(2500)
    await page.fill('.vibe-input textarea', '再看一次')
    await page.keyboard.press('Enter')
    await page.waitForTimeout(1500)
    const off = bodies[0] ?? {}
    !('tools' in off)
      ? ok('配置里关掉「原生工具」后不再下发工具声明（可退化为旧行为）')
      : bad('关掉开关后仍然下发了工具声明')
    await page.unroute(toolPattern)
    fs.rmSync(tmpTool, { recursive: true, force: true })
  } catch (e) {
    bad(`RT-N19 执行异常：${e.message}`, '检查工具帧形状或客户端循环')
    try { fs.rmSync(tmpTool, { recursive: true, force: true }) } catch { /* ignore */ }
  }


  console.log('\n== RT-N20 模块功能分析：全局按钮按批分析 + 详情按钮只分析本模块（2026-10-01 新增） ==')
  // 用户要求："详情中的功能描述只描述了接口情况……在「找到我」旁边增加「全局功能分析」按钮，
  // 按一次分析整个 RTL 代码的各个模块功能；详情页面中也要有功能分析按钮，只更新当前 module。"
  const tmpFn = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-func-'))
  try {
    // 10 个模块 → 默认每批 8 个 → 应是 2 批（顺便证明"批量"而不是逐个调）
    for (let i = 0; i < 10; i++) {
      fs.writeFileSync(path.join(tmpFn, `m${i}.v`),
        `module mod_${i} (input wire clk, output reg [3:0] q);\n  always @(posedge clk) q <= q + 4'd1;\nendmodule\n`)
    }
    const batches = []
    const fnPattern = '**/api/rtlcockpit/vibe/chat/stream'
    await page.route(fnPattern, async route => {
      let msg = ''
      try {
        const body = route.request().postDataJSON()
        msg = (body && body.messages || []).map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n')
      } catch { /* ignore */ }
      const names = [...msg.matchAll(/### 模块 (\w+)/g)].map(m => m[1])
      batches.push(names)
      const obj = {}
      for (const n of names) obj[n] = `AI 描述：${n} 是四位循环计数器（桩）。`
      await route.fulfill({
        status: 200, headers: { 'Content-Type': 'application/x-ndjson', 'X-RTLCockpit-Mode': 'in-process' },
        body: ndjsonFrames([{ type: 'delta', text: '```json\n' + JSON.stringify(obj) + '\n```' }, { type: 'done' }]),
      })
    })
    await loadProject(tmpFn, 2500)
    // 分析前：详情里应是"粗略"模板 + 明确提示
    await page.evaluate(() => {
      const g = Array.from(document.querySelectorAll('.diagram-svg g.node')).find(x => (x.querySelector('text')?.textContent.trim() ?? '') === 'mod_0')
      Array.from(g?.querySelectorAll('text') ?? []).find(t => t.textContent.trim() === 'i')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(900)
    const before = await page.evaluate(() => ({
      rough: !!document.querySelector('[data-testid=func-rough]'),
      ai: !!document.querySelector('[data-testid=func-ai]'),
      btn: document.querySelector('[data-testid=analyze-module]')?.textContent?.trim() ?? null,
    }))
    before.rough && !before.ai && (before.btn || '').includes('功能分析')
      ? ok('未分析时显示结构模板，并提供「🧠 功能分析」按钮')
      : bad(`未分析时的功能描述区不对（${JSON.stringify(before)}）`)

    // 详情面板会盖住工具条 → 点详情头部的 ✕ 关掉（Esc 只对信号弹窗生效）
    await page.evaluate(() => {
      const panel = document.querySelector('.detail-panel, .module-detail-panel')
      const btn = panel && Array.from(panel.querySelectorAll('button')).find(b => b.textContent.trim() === '✕')
      btn?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(400)
    if (await page.evaluate(() => !!document.querySelector('[data-testid=func-rough]'))) {
      throw new Error('详情面板没有关掉，会挡住工具条')
    }
    // 全局分析
    await page.click('[data-testid=analyze-all]')
    await page.waitForFunction(() => {
      const b = document.querySelector('[data-testid=analyze-all]')
      return b && b.textContent.includes('全局功能分析')
    }, null, { timeout: 30000 })
    const totalAnalyzed = batches.reduce((a, x) => a + x.length, 0)
    batches.length === 2 && batches[0].length === 8 && totalAnalyzed === 10
      ? ok(`全局分析按**批**调用模型（${batches.map(x => x.length).join('+')}，覆盖 ${totalAnalyzed} 个模块）`)
      : bad(`批次不对（${JSON.stringify(batches.map(x => x.length))}，覆盖 ${totalAnalyzed}）`)
    // 重新打开同一个模块的详情（分析结果应已写入）
    await page.evaluate(() => {
      const g = Array.from(document.querySelectorAll('.diagram-svg g.node')).find(x => (x.querySelector('text')?.textContent.trim() ?? '') === 'mod_0')
      Array.from(g?.querySelectorAll('text') ?? []).find(t => t.textContent.trim() === 'i')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(900)
    const after = await page.evaluate(() => ({
      ai: document.querySelector('[data-testid=func-ai]')?.textContent?.trim() ?? null,
      mark: document.querySelector('.ai-mark')?.textContent?.trim() ?? null,
      meta: document.querySelector('.detail-func-meta')?.textContent?.trim() ?? null,
      roughOpen: !!document.querySelector('[data-testid=func-rough]'),
    }))
    after.ai && after.ai.includes('AI 描述') && after.mark === 'AI 分析'
      ? ok(`详情里的功能描述被 AI 结果替换（「${after.ai.slice(0, 30)}…」+「${after.mark}」）`)
      : bad(`详情没有显示 AI 描述（${JSON.stringify(after)}）`)
    ;(after.meta || '').includes('分析于')
      ? ok('AI 描述带生成时间/模型（可溯源）')
      : bad(`AI 描述缺少时间/模型（${after.meta}）`)

    // 刷新后仍在（本地持久化）
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.diagram-svg', { timeout: 30000 })
    await page.waitForTimeout(2500)
    await page.evaluate(() => {
      const g = Array.from(document.querySelectorAll('.diagram-svg g.node')).find(x => (x.querySelector('text')?.textContent.trim() ?? '') === 'mod_0')
      Array.from(g?.querySelectorAll('text') ?? []).find(t => t.textContent.trim() === 'i')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(900)
    const persisted = await page.evaluate(() => document.querySelector('[data-testid=func-ai]')?.textContent ?? '')
    persisted.includes('AI 描述')
      ? ok('分析结果刷新后仍在（按工程持久化在本地）')
      : bad('刷新后 AI 描述丢了')

    // 详情页按钮：只分析当前模块
    batches.length = 0
    await page.click('[data-testid=analyze-module]')
    await page.waitForTimeout(2000)
    batches.length === 1 && batches[0].length === 1 && batches[0][0] === 'mod_0'
      ? ok(`详情按钮**只分析当前模块**（本次请求只含 ${batches[0][0]}）`)
      : bad(`详情按钮的请求范围不对（${JSON.stringify(batches)}）`)
    await page.unroute(fnPattern)
    fs.rmSync(tmpFn, { recursive: true, force: true })
  } catch (e) {
    bad(`RT-N20 执行异常：${e.message}`, '检查功能分析按钮或桩流')
    try { fs.rmSync(tmpFn, { recursive: true, force: true }) } catch { /* ignore */ }
  }



  console.log('\n== RT-N23 信号流向：模块清单列全部模块 + 信号按主线分组（2026-10-01 新增） ==')
  // 用户报："信号流向中的 module 数量发现不是很足。没有找到 ep_msg_demux 和 ep_act_ingress。"
  // 旧口径只列"实例间有 data 连线的模块"，叶子模块（0 子实例）永远进不来。
  const tmpFlow = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-flowmods-'))
  try {
    fs.writeFileSync(path.join(tmpFlow, 'top.v'), [
      'module top (input wire clk, output wire q);',
      '  wire [7:0] a_data;',
      '  stage_a u_a (.o_data(a_data), .i_clk(clk));',
      '  stage_b u_b (.i_data(a_data), .i_clk(clk));',
      '  assign q = a_data[0];',
      'endmodule',
      '',
    ].join('\n'))
    const stage = (n, extra) => `module ${n} (input wire i_clk, output wire q${extra});\n  assign q = 1'b0;\nendmodule\n`
    fs.writeFileSync(path.join(tmpFlow, 'a.v'), stage('stage_a', ', output wire [7:0] o_data'))
    fs.writeFileSync(path.join(tmpFlow, 'b.v'), stage('stage_b', ', input wire [7:0] i_data'))
    // 叶子模块：没有任何子实例 → 旧口径的模块清单里永远不会出现
    fs.writeFileSync(path.join(tmpFlow, 'leaf.v'), [
      'module leaf_mux (input wire i_clk, input wire [7:0] i_act_data,',
      "               input wire i_cfg_mode, output wire [7:0] o_x_wr_data);",
      '  assign o_x_wr_data = i_act_data;',
      'endmodule',
      '',
    ].join('\n'))
    await loadProject(tmpFlow, 2500)
    // 结构视图应已完全回退：不再画实例间连线
    const structBack = await page.evaluate(() => ({
      conns: document.querySelectorAll('g.struct-conn').length,
      toggle: !!document.querySelector('[data-testid=toggle-conns]'),
    }))
    structBack.conns === 0 && !structBack.toggle
      ? ok('代码框架已回退到纯层次树（实例间连线与连线开关都不再存在）')
      : bad(`代码框架没有回退干净（${JSON.stringify(structBack)}）`)

    // 切到信号流向
    await page.evaluate(() => {
      Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === '信号流向')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(800)
    const modText = () => page.evaluate(() =>
      document.querySelector('[data-testid=flow-module]')?.textContent?.trim() ?? null)
    const openTree = async (name) => {
      await page.evaluate(n => {
        const row = Array.from(document.querySelectorAll('.explorer-row.file'))
          .find(r => (r.querySelector('.explorer-name')?.textContent.trim() ?? '') === n)
        row?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      }, name)
      await page.waitForTimeout(900)
    }
    ;!(await page.evaluate(() => !!document.querySelector('.flow-toolbar select')))
      ? ok('「选择模块」下拉已去掉（模块改为跟随左侧）')
      : bad('信号流向里仍然存在选模块下拉')
    // 逐个点左侧文件树 → 右侧模块应依次跟随（含叶子模块）
    const followed = []
    for (const [file, mod] of [['a.v', 'stage_a'], ['b.v', 'stage_b'], ['leaf.v', 'leaf_mux'], ['top.v', 'top']]) {
      await openTree(file)
      followed.push(((await modText()) || '').includes(mod))
    }
    followed.every(Boolean)
      ? ok('点左侧文件树，右侧模块**依次跟随**（stage_a → stage_b → leaf_mux → top）')
      : bad(`跟随不完整（${JSON.stringify(followed)}）`)
    await openTree('leaf.v')
    const leafText = await modText()
    ;(leafText || '').includes('leaf_mux') && (leafText || '').includes('主线信号 2')
      ? ok(`叶子模块（0 子实例）也能跟随并给出统计（「${leafText}」）`)
      : bad(`叶子模块的跟随指示不对（${leafText}）`)
    await openTree('top.v')
    const topText = await modText()
    ;(topText || '').includes('top') && (topText || '').includes('1 条连接')
      ? ok(`有内部连线的模块跟随时会标出连接数（「${topText}」）`)
      : bad(`有连接模块的指示不对（${topText}）`)
    await openTree('leaf.v')
    await page.waitForTimeout(600)
    const sig = await page.evaluate(() => {
      const main = document.querySelector('[data-testid=sig-group-mainline]')?.textContent?.trim() ?? null
      const others = document.querySelector('[data-testid=sig-group-others]')?.textContent?.trim() ?? null
      const chips = Array.from(document.querySelectorAll('.flow-sig-list .signal-chip'))
      return {
        main, others,
        names: chips.map(c => c.textContent.trim()),
        mainNames: chips.filter(c => c.classList.contains('mainline')).map(c => c.textContent.trim()),
        roles: chips.filter(c => c.classList.contains('mainline')).map(c => c.getAttribute('data-role')),
      }
    })
    sig.main === '数据主线（2）' && sig.others !== null
      ? ok(`信号列表分成「${sig.main}」与「${sig.others}」两组`)
      : bad(`信号分组不对（${JSON.stringify({ main: sig.main, others: sig.others })}）`)
    sig.mainNames.join(',') === 'i_act_data,o_x_wr_data'
      ? ok(`主线信号排在**最前**（${sig.mainNames.join('、')}）`)
      : bad(`主线信号没有排在最前（${JSON.stringify(sig.mainNames)}）`)
    // R41 起分组变多（时钟/复位/捆/主线/其它）：这里只要求**主线在其它之前**渲染，
    // 不再假设"主线排在整个列表最前"（时钟/复位组会排在它前面）
    (() => {
      const iMain = sig.names.indexOf('i_act_data')
      const iOther = sig.names.indexOf('o_x_wr_data')
      return iMain >= 0 && iOther > iMain
    })()
      ? ok('主线分组确实在其它信号之前渲染（不是只加了个标题）')
      : bad(`分组顺序不对（${JSON.stringify(sig.names.slice(0, 6))}）`)
    sig.roles.every(r => r === 'data')
      ? ok('主线 chip 带 `data-role=data` 标记（可被样式与测试区分）')
      : bad(`主线 chip 的角色标记不对（${JSON.stringify(sig.roles)}）`)
    sig.names.includes('i_cfg_mode') && !sig.mainNames.includes('i_cfg_mode')
      ? ok('配置信号不会混进主线（i_cfg_mode 在「其它信号」里）')
      : bad(`配置信号混进了主线（${JSON.stringify(sig.names)}）`)

    // 筛选框对两组都生效；选信号进入链路模式
    await page.fill('input[placeholder*="筛选信号"]', 'data')
    await page.waitForTimeout(600)
    const filtered = await page.evaluate(() => Array.from(document.querySelectorAll('.flow-sig-list .signal-chip')).map(c => c.textContent.trim()))
    filtered.join(',') === 'i_act_data,o_x_wr_data'
      ? ok(`筛选对分组后的列表生效（筛 "data" → ${filtered.join('、')}）`)
      : bad(`筛选结果不对（${JSON.stringify(filtered)}）`)
    await page.fill('input[placeholder*="筛选信号"]', '')
    await page.waitForTimeout(400)
    await page.click('[data-testid=signal-chip-i_act_data]')
    await page.waitForTimeout(800)
    const picked = await page.evaluate(() => ({
      active: document.querySelector('[data-testid=signal-chip-i_act_data]')?.classList.contains('active') ?? false,
      back: !!Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('返回模块总览')),
    }))
    picked.active && picked.back
      ? ok('点主线信号进入链路模式（chip 高亮 + 出现「返回模块总览」）')
      : bad(`选信号后状态不对（${JSON.stringify(picked)}）`)
    // 换模块（点左侧文件树）→ 信号列表跟着换
    await openTree('top.v')
    await page.waitForTimeout(600)
    const after = await page.evaluate(() => Array.from(document.querySelectorAll('.flow-sig-list .signal-chip')).map(c => c.textContent.trim()))
    !after.includes('i_act_data') && after.length > 0
      ? ok(`换模块后信号列表随之更新（不再出现上个模块的信号）`)
      : bad(`换模块后信号列表没更新（${JSON.stringify(after)}）`)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.diagram-svg', { timeout: 30000 })
    await page.waitForTimeout(1500)
    fs.rmSync(tmpFlow, { recursive: true, force: true })
  } catch (e) {
    bad(`RT-N23 执行异常：${e.message}`, '检查信号流向的模块清单或信号分组')
    try { fs.rmSync(tmpFlow, { recursive: true, force: true }) } catch { /* ignore */ }
  }


  console.log('\n== RT-N24 信号流向：模块跟随左侧 + 「固定信号」冻结（2026-10-01 新增） ==')
  // 用户要求："信号流向中，选择模块就不需要了，直接左侧点选哪个 module，右侧跟随变动；
  // 选择模块可以替换成一个固定信号的按钮，点选之后，左侧点选 module，右侧就不跟着改变 module 了。"
  const tmpPin = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-pin-'))
  try {
    fs.writeFileSync(path.join(tmpPin, 'alpha.v'),
      'module alpha (input wire i_clk, input wire [7:0] i_act_data, output wire [7:0] o_x_wr_data);\n'
      + '  assign o_x_wr_data = i_act_data;\nendmodule\n')
    fs.writeFileSync(path.join(tmpPin, 'beta.v'),
      'module beta (input wire i_clk, input wire [7:0] i_pay_data, output wire [7:0] o_rd_data);\n'
      + '  assign o_rd_data = i_pay_data;\nendmodule\n')
    fs.writeFileSync(path.join(tmpPin, 'gamma.v'),
      'module gamma (input wire i_clk, output wire o_ok);\n  assign o_ok = i_clk;\nendmodule\n')
    await loadProject(tmpPin, 2500)
    await page.evaluate(() => {
      Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === '信号流向')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(900)
    const modText = () => page.evaluate(() =>
      document.querySelector('[data-testid=flow-module]')?.textContent?.trim() ?? null)
    const pinText = () => page.evaluate(() =>
      document.querySelector('[data-testid=pin-flow]')?.textContent?.trim() ?? null)
    const openTree = async (name) => {
      await page.evaluate(n => {
        const row = Array.from(document.querySelectorAll('.explorer-row.file'))
          .find(r => (r.querySelector('.explorer-name')?.textContent.trim() ?? '') === n)
        row?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      }, name)
      await page.waitForTimeout(900)
    }
    const isFollowing = (t) => (t || '').startsWith('跟随左侧：')
    const isPinned = (t) => (t || '').startsWith('📌')

    // 未固定 → 跟随
    await openTree('alpha.v')
    const a1 = await modText()
    isFollowing(a1) && a1.includes('alpha')
      ? ok(`未固定时跟随左侧（「${a1}」）`)
      : bad(`未固定时没有跟随（${a1}）`)
    await openTree('beta.v')
    const b1 = await modText()
    isFollowing(b1) && b1.includes('beta')
      ? ok(`左侧换文件，右侧立刻跟着换（alpha → beta）`)
      : bad(`换文件后右侧没跟随（${b1}）`)
    ;(await pinText()) === '📌 固定信号'
      ? ok('工具条上有「📌 固定信号」按钮（替代原来的选模块下拉）')
      : bad(`固定按钮文案不对（${await pinText()}）`)

    // 固定 → 左侧怎么点都不变
    await page.click('[data-testid=pin-flow]')
    await page.waitForTimeout(500)
    ;(await pinText()).includes('已固定')
      ? ok('点一下按钮进入固定状态（按钮变为「📌 已固定」）')
      : bad(`按钮没有进入固定状态（${await pinText()}）`)
    await openTree('alpha.v')
    const pinned1 = await modText()
    isPinned(pinned1) && pinned1.includes('beta')
      ? ok(`固定后左侧换文件，右侧**仍然是固定时的模块**（${pinned1.replace('📌 ', '')}）`)
      : bad(`固定后右侧被左侧改变了（${pinned1}）`)
    await openTree('gamma.v')
    const pinned2 = await modText()
    pinned2.includes('beta') && !pinned2.includes('gamma')
      ? ok('固定期间连续切多个文件，右侧都不动（module 冻结）')
      : bad(`固定期间右侧变了（${pinned2}）`)
    // 固定期间信号仍可自由切换（只冻结 module）
    const sigBefore = await page.evaluate(() => Array.from(document.querySelectorAll('.flow-sig-list .signal-chip')).map(c => c.textContent.trim()))
    sigBefore.length > 0 && await page.click(`[data-testid=signal-chip-${sigBefore[0]}]`)
    const sigAfter = await page.evaluate(() => ({
      active: document.querySelector('.flow-sig-list .signal-chip.active')?.textContent?.trim() ?? null,
      mod: document.querySelector('[data-testid=flow-module]')?.textContent?.trim() ?? '',
    }))
    sigAfter.active === sigBefore[0] && sigAfter.mod.includes('beta')
      ? ok(`固定期间信号仍可自由切换（选中「${sigAfter.active}」，模块保持 beta）`)
      : bad(`固定期间信号切换异常（${JSON.stringify(sigAfter)}）`)

    // 解除 → 重新跟随
    await page.click('[data-testid=pin-flow]')
    await page.waitForTimeout(800)
    const afterUnpin = await modText()
    isFollowing(afterUnpin) && afterUnpin.includes('gamma')
      ? ok(`再点一次解除固定，立刻回到跟随（「${afterUnpin}」）`)
      : bad(`解除后没有恢复跟随（${afterUnpin}）`)
    ;(await pinText()) === '📌 固定信号'
      ? ok('解除后按钮恢复为「📌 固定信号」')
      : bad(`解除后按钮文案不对（${await pinText()}）`)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.diagram-svg', { timeout: 30000 })
    await page.waitForTimeout(1500)
    fs.rmSync(tmpPin, { recursive: true, force: true })
  } catch (e) {
    bad(`RT-N24 执行异常：${e.message}`, '检查模块跟随或固定按钮')
    try { fs.rmSync(tmpPin, { recursive: true, force: true }) } catch { /* ignore */ }
  }


  console.log('\n== RT-N25 信号流向：点信号后框内显示该信号 + 前后一级可引出（2026-10-01 新增） ==')
  // 用户报："信号流向中，点击任何一个信号，没有前一级和后一级的显示了……只显示一个 module。
  // 我希望的是，不点击信号的时候，显示 module，点击信号后，显示该信号，该信号位于这个 module 框内。"
  // 根因：buildProject 先按"例化所在文件"登记节点、之后才把 node.file 改成"定义所在文件"，
  // 于是 nodesByFile 成了陈旧索引 → 信号流向查不到作用域 → 只画一个模块框。
  const tmpChain = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-chain-'))
  try {
    fs.writeFileSync(path.join(tmpChain, 'top.v'), [
      'module top (input wire clk, output wire q);',
      '  wire [7:0] mid_data;',
      '  wire [7:0] seed_data;',
      '  seed_src u_src (.i_clk(clk), .o_seed(seed_data));',
      '  child u_child (.i_clk(clk), .i_seed(seed_data), .o_data(mid_data));',
      '  leaf u_leaf (.i_clk(clk), .i_data(mid_data));',
      '  assign q = mid_data[0];',
      'endmodule',
      '',
    ].join('\n'))
    fs.writeFileSync(path.join(tmpChain, 'src.v'),
      'module seed_src (input wire i_clk, output reg [7:0] o_seed);\n'
      + '  always @(posedge i_clk) o_seed <= 8\'h5a;\nendmodule\n')
    fs.writeFileSync(path.join(tmpChain, 'child.v'), [
      'module child (input wire i_clk, input wire [7:0] i_seed, output reg [7:0] o_data);',
      '  reg [7:0] r_tmp;',
      '  always @(posedge i_clk) begin',
      '    r_tmp <= i_seed;',
      '    o_data <= r_tmp;',
      '  end',
      'endmodule',
      '',
    ].join('\n'))
    fs.writeFileSync(path.join(tmpChain, 'leaf.v'),
      'module leaf (input wire i_clk, input wire [7:0] i_data);\n  wire [7:0] w_buf;\n  assign w_buf = i_data;\nendmodule\n')
    await loadProject(tmpChain, 2500)
    await page.evaluate(() => {
      Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === '信号流向')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(800)
    const openTree = async (name) => {
      await page.evaluate(n => {
        const row = Array.from(document.querySelectorAll('.explorer-row.file'))
          .find(r => (r.querySelector('.explorer-name')?.textContent.trim() ?? '') === n)
        row?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      }, name)
      await page.waitForTimeout(900)
    }
    const view = () => page.evaluate(() => {
      const svg = document.querySelector('.diagram-svg')
      const boxes = Array.from(svg.querySelectorAll('g.flow-box-node'))
      // stage 行是"字形 + 名字"两个 text，必须都收（只取首个会漏掉信号名）
      const rows = boxes.flatMap(b => Array.from(b.querySelectorAll('g'))
        .filter(g => g.querySelector('rect'))   // 只认 stage 行（含小矩形），排除 +/- 与箭头按钮
        .map(g => Array.from(g.querySelectorAll('text')).map(t => t.textContent.trim()).join(' ')))
      const roots = Array.from(svg.querySelectorAll('g.flow-node'))
        .filter(g => !g.classList.contains('flow-box-node'))
      return {
        stat: document.querySelector('.flow-stat')?.textContent?.trim() ?? '',
        nodes: svg.querySelectorAll('g.flow-node').length,
        edges: svg.querySelectorAll('g.flow-edge').length,
        boxLabels: boxes.map(b => b.querySelector('text')?.textContent?.trim() ?? ''),
        rootLabels: roots.map(g => g.querySelector('text')?.textContent?.trim() ?? ''),
        boxRows: rows,
        arrows: Array.from(svg.querySelectorAll('.flow-arrow-btn text')).map(t => t.textContent.trim()),
      }
    })
    // 跟随到被**跨文件例化**的模块（child 定义在 child.v、例化在 top.v —— 正是陈旧索引会踩空的情形）
    await openTree('child.v')
    const before = await view()
    before.nodes === 1 && before.edges === 0 && before.boxRows.length === 0
      && (before.rootLabels.some(l => l.includes('u_child')) || before.rootLabels.some(l => l.includes('child')))
      ? ok(`不点信号时只显示模块框（「${before.rootLabels.join('/')}」，无内部逻辑行）`)
      : bad(`未选信号时的画面不对（${JSON.stringify({ nodes: before.nodes, labels: before.rootLabels, rows: before.boxRows })}）`)

    // 点**输入**信号（与真实工程里点 i_act_data 的情形一致：上游有生产者、下游有内部逻辑）
    await page.click('[data-testid=signal-chip-i_seed]')
    await page.waitForTimeout(1500)
    const after = await view()
    // 框内第一行必须是**被点选的信号本身**
    const firstRow = after.boxRows[0] ?? ''
    firstRow.includes('i_seed')
      ? ok(`点信号后，框内第一行是**被点选的信号本身**（「${firstRow}」位于模块框内）`)
      : bad(`框内没有显示被点选的信号（rows=${JSON.stringify(after.boxRows.slice(0, 4))}）`)
    after.boxRows.length >= 2 && after.boxRows.some(r => r.includes('r_tmp'))
      ? ok(`框内还画出了该信号在模块内经过的逻辑（${JSON.stringify(after.boxRows.slice(0, 4))}）`)
      : bad(`框内没有内部逻辑（rows=${JSON.stringify(after.boxRows)}）`)
    after.boxLabels.some(l => l.includes('child')) && /逻辑 \d+ 级/.test(after.stat) === false
      ? ok('模块框仍标出模块名（与信号行同框）')
      : bad(`模块框标签不对（${JSON.stringify(after.boxLabels)}）`)
    after.arrows.includes('→')
      ? ok(`框右侧出现「→」箭头（表示还有下一级没引出；arrows=${JSON.stringify(after.arrows)}）`)
      : bad(`没有引出下一级的箭头（arrows=${JSON.stringify(after.arrows)}）`)
    after.arrows.includes('←')
      ? ok('框左侧出现「←」箭头（该信号在这里还有上游驱动）')
      : bad(`没有引出上一级的箭头（arrows=${JSON.stringify(after.arrows)}）`)

    // 点 → 引出下游（top 模块），点 ← 引出上游
    await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll('.flow-arrow-btn'))
        .find(g => g.querySelector('text')?.textContent.trim() === '→')
      b?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(1500)
    const down = await view()
    down.nodes > after.nodes && down.edges > 0 && down.boxLabels.some(l => l.includes('top'))
      ? ok(`点「→」引出下一级：出现下游模块框（${down.boxLabels.join(' / ')}，${down.nodes} 节点 ${down.edges} 连线）`)
      : bad(`点「→」没有引出下一级（${JSON.stringify({ nodes: down.nodes, edges: down.edges, labels: down.boxLabels })}）`)
    down => 0
    await page.evaluate(() => {
      const b = Array.from(document.querySelectorAll('.flow-arrow-btn'))
        .find(g => g.querySelector('text')?.textContent.trim() === '←')
      b?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(1500)
    const up = await view()
    const upLabels = [...up.boxLabels, ...up.rootLabels].join(' / ')
    up.nodes > down.nodes && upLabels.includes('u_src')
      ? ok(`点「←」引出上一级：出现上游实例框（${upLabels}，${up.nodes} 节点 ${up.edges} 连线）`)
      : bad(`点「←」没有引出上游（${JSON.stringify({ nodes: up.nodes, labels: upLabels })}）`)
    up.stat && !up.stat.startsWith('1 节点 · 0 连线')
      ? ok(`全链路统计已更新（「${up.stat}」）`)
      : bad(`全链路统计没有变化（${up.stat}）`)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.diagram-svg', { timeout: 30000 })
    await page.waitForTimeout(1500)
    fs.rmSync(tmpChain, { recursive: true, force: true })
  } catch (e) {
    bad(`RT-N25 执行异常：${e.message}`, '检查信号流向的作用域查找或框内渲染')
    try { fs.rmSync(tmpChain, { recursive: true, force: true }) } catch { /* ignore */ }
  }


  console.log('\n== RT-N26 编辑区：多页签 → 上一个/下一个文件（浏览历史 + 位置保留）（2026-10-01 新增） ==')
  // 用户要求："去掉多个页签显示的功能，变成前一个文件和后一个文件两个按钮，切换历史浏览记录的几个文件，
  // 最好切换的时候还保留上一个文件浏览的行位置。"
  const tmpNav = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-nav-'))
  try {
    // 一个**长文件**（要能滚动才有"行位置"可保留）+ 三个短文件
    const longLines = []
    for (let i = 1; i <= 220; i++) longLines.push(`  // line ${i} of long_a ${'x'.repeat(i % 7)}`)
    fs.writeFileSync(path.join(tmpNav, 'long_a.v'),
      'module long_a (input wire i_clk, output wire o_ok);\n' + longLines.join('\n')
      + '\n  assign o_ok = i_clk;\nendmodule\n')
    for (const n of ['b', 'c', 'd']) {
      fs.writeFileSync(path.join(tmpNav, `${n}.v`),
        `module ${n} (input wire i_clk, output wire o_ok);\n  assign o_ok = i_clk;\nendmodule\n`)
    }
    await loadProject(tmpNav, 2500)
    const navState = () => page.evaluate(() => {
      const nums = Array.from(document.querySelectorAll('.monaco-editor .line-numbers'))
        .map(e => Number(e.textContent)).filter(n => !isNaN(n) && n > 0)
      return {
        cur: document.querySelector('[data-testid=file-current]')?.textContent?.trim() ?? null,
        pos: document.querySelector('.file-nav-pos')?.textContent?.trim() ?? null,
        prevDisabled: document.querySelector('[data-testid=file-prev]')?.disabled ?? null,
        nextDisabled: document.querySelector('[data-testid=file-next]')?.disabled ?? null,
        tabCount: document.querySelectorAll('.file-tab').length,
        topLine: nums.length ? Math.min(...nums) : null,
      }
    })
    const openTree = async (name) => {
      await page.evaluate(n => {
        const row = Array.from(document.querySelectorAll('.explorer-row.file'))
          .find(r => (r.querySelector('.explorer-name')?.textContent.trim() ?? '') === n)
        row?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      }, name)
      await page.waitForTimeout(900)
    }
    const clickNav = async (id) => { await page.click(`[data-testid=${id}]`); await page.waitForTimeout(800) }

    const s0 = await navState()
    s0.tabCount === 0
      ? ok('多页签行已去掉（编辑区顶部不再有页签）')
      : bad(`仍然存在 ${s0.tabCount} 个页签`)
    s0.prevDisabled === true && s0.nextDisabled === true
      ? ok(`刚打开工程（历史只有 1 个文件）时「◀ 上一个 / 下一个 ▶」都禁用`)
      : bad(`边界按钮状态不对（prev=${s0.prevDisabled} next=${s0.nextDisabled}）`)
    ;(s0.cur || '').length > 0
      ? ok(`当前文件名显示在按钮旁（「${s0.cur}」）`)
      : bad('没有显示当前文件名')

    // 依次打开 3 个**与初始文件不同**的文件（初始文件通常是 b.v，同一文件按设计不入历史）
    const base = s0.cur
    const seq = []
    for (const f of ['c.v', 'd.v', 'long_a.v']) {
      if (f === base) continue
      await openTree(f)
      seq.push(f)
    }
    const total = seq.length + 1
    const s1 = await navState()
    s1.pos === `${total}/${total}` && s1.prevDisabled === false && s1.nextDisabled === true
      ? ok(`显式打开文件会入历史（位置 ${s1.pos}，「下一个」在末端禁用）`)
      : bad(`历史位置不对（pos=${s1.pos} prev=${s1.prevDisabled} next=${s1.nextDisabled} seq=${JSON.stringify(seq)}）`)
    const prevTarget = seq.length >= 2 ? seq[seq.length - 2] : base
    await clickNav('file-prev'); const s2 = await navState()
    ;(s2.cur || '').includes(prevTarget) && s2.pos === `${total - 1}/${total}`
      ? ok(`点「◀ 上一个」回到上一个浏览过的文件（${s2.cur}，${s2.pos}）`)
      : bad(`「上一个」没有正确回退（${JSON.stringify(s2)}，期望 ${prevTarget}）`)
    await clickNav('file-next'); const s3 = await navState()
    ;(s3.cur || '').includes(seq[seq.length - 1]) && s3.pos === `${total}/${total}`
      ? ok('点「下一个 ▶」能再前进（不是只能在历史里后退）')
      : bad(`「下一个」没有正确前进（${JSON.stringify(s3)}）`)

    // 浏览器语义：在历史中间打开新文件 → 截断"前进"分支
    await clickNav('file-prev'); await clickNav('file-prev')
    const mid = await navState()
    await openTree('b.v')
    const branched = await navState()
    mid.pos === `${total - 2}/${total}` && branched.nextDisabled === true
      && branched.pos === `${total - 1}/${total - 1}`
      ? ok(`在历史中间打开新文件会截断"前进"分支（${mid.pos} → ${branched.pos}，「下一个」变禁用）`)
      : bad(`历史分支截断不对（mid=${mid.pos} 之后=${branched.pos} next=${branched.nextDisabled}）`)

    // 位置保留：长文件滚到下面 → 切走 → 切回
    await openTree('long_a.v')
    const editorBox = await page.evaluate(() => {
      const r = document.querySelector('.monaco-editor')?.getBoundingClientRect()
      return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null
    })
    await page.mouse.move(editorBox.x, editorBox.y)
    await page.mouse.wheel(0, 1500)
    await page.waitForTimeout(1000)
    const scrolled = await navState()
    scrolled.topLine !== null && scrolled.topLine > 1
      ? ok(`长文件已滚动（当前顶部行 ${scrolled.topLine}）`)
      : bad(`没能让长文件滚动起来（topLine=${scrolled.topLine}）`)
    await openTree('c.v')
    const away = await navState()
    away.topLine === 1
      ? ok('切到另一个文件时，它从自己的位置（第 1 行）开始，不受上一个文件影响')
      : bad(`切过去的文件位置不对（topLine=${away.topLine}）`)
    await clickNav('file-prev')
    const back = await navState()
    ;(back.cur || '').includes('long_a.v') && back.topLine === scrolled.topLine
      ? ok(`切回来保留原来看的行位置（顶部行 ${scrolled.topLine} → ${back.topLine}）`)
      : bad(`切回来位置没保留（${scrolled.topLine} → ${back.topLine}，cur=${back.cur}）`)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.diagram-svg', { timeout: 30000 })
    await page.waitForTimeout(1500)
    fs.rmSync(tmpNav, { recursive: true, force: true })
  } catch (e) {
    bad(`RT-N26 执行异常：${e.message}`, '检查浏览历史前后切换或视图状态保存')
    try { fs.rmSync(tmpNav, { recursive: true, force: true }) } catch { /* ignore */ }
  }


  console.log('\n== RT-N27 工具循环：到顶强制收尾作答 + 重复调用短路 + 停止（2026-10-01 新增） ==')
  // 用户报："vibe coding 问问题，弹出 ⚠️ 已达工具步数上限（6 步），如需继续请再问一句。"
  // 实测：真实模型面对稍宽的问题会连续 6–8 步只调工具、0 字输出；到顶后只是提示 → 用户拿不到答复。
  // 修法：默认 12 步 + **到顶强制收尾**（不下发工具 + 明确要求作答）+ 重复调用短路 + 停止按钮。
  const tmpCap = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-cap-'))
  try {
    fs.writeFileSync(path.join(tmpCap, 'only.v'),
      'module only (input wire i_clk, output wire o_ok);\n  wire w_x;\n  assign w_x = i_clk;\n  assign o_ok = w_x;\nendmodule\n')
    // 步数上限压到 2，快速逼近上限；打开原生工具
    await loadProject(tmpCap, 2000)
    const cfgKey = Object.keys(await page.evaluate(() => Object.keys(localStorage)))
      .find(k => k.includes('rtlcockpit') && k.includes('config')) || 'rtlcockpit.config'
    await page.evaluate(([k]) => {
      const raw = localStorage.getItem(k)
      const v = raw ? JSON.parse(raw) : {}
      v.vibeChat = { ...(v.vibeChat || {}), agentTools: true, agentMaxSteps: 2, projectSearch: false }
      localStorage.setItem(k, JSON.stringify(v))
    }, [cfgKey])
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.diagram-svg', { timeout: 30000 })
    await page.waitForTimeout(2500)

    const bodies = []
    let slowMs = 0
    const fnPattern = '**/api/rtlcockpit/vibe/chat/stream'
    await page.route(fnPattern, async route => {
      let body = null
      try { body = route.request().postDataJSON() } catch { /* ignore */ }
      bodies.push(body)
      if (slowMs > 0) await new Promise(r => setTimeout(r, slowMs))
      const hasTools = !!body && Array.isArray(body.tools) && body.tools.length > 0
      if (hasTools) {
        // 有工具面 → **永远只回工具调用**（模拟"只调工具不输出文本"的真实行为）
        const frames = [{
          type: 'tool-call', id: `c${bodies.length}`, name: 'read_file',
          arguments: JSON.stringify({ path: 'only.v', start: 1, end: 5 }),
        }, { type: 'done' }]
        await route.fulfill({
          status: 200, headers: { 'Content-Type': 'application/x-ndjson', 'X-RTLCockpit-Mode': 'in-process' },
          body: ndjsonFrames(frames),
        })
        return
      }
      // 收尾请求（不下发工具）→ 给正文
      await route.fulfill({
        status: 200, headers: { 'Content-Type': 'application/x-ndjson', 'X-RTLCockpit-Mode': 'in-process' },
        body: ndjsonFrames([{ type: 'delta', text: '结论：这是收发一体的最小模块（桩收尾答复）。' }, { type: 'done' }]),
      })
    })
    const ask = async (q) => {
      await page.fill('.vibe-input textarea', q)
      await page.click('.vibe-input .mini-btn.primary')
      await page.waitForFunction(() => {
        const b = document.querySelector('.vibe-input .mini-btn.primary')
        return b && b.textContent.includes('发送')
      }, null, { timeout: 60000 })
      await page.waitForTimeout(600)
    }
    const bubble = () => page.evaluate(() => {
      const nodes = Array.from(document.querySelectorAll('.vibe-msg'))
      const last = nodes[nodes.length - 1]
      return {
        text: last ? last.textContent : '',
        toolRows: document.querySelectorAll('.vibe-tool-row').length,
      }
    })

    await ask('这个模块干什么？')
    const withTools = bodies.filter(b => b && Array.isArray(b.tools) && b.tools.length > 0)
    const noTools = bodies.filter(b => b && (!b.tools || b.tools.length === 0))
    withTools.length === 2
      ? ok(`按配置的上限跑满工具步数（${withTools.length} 步，每步都申请工具）`)
      : bad(`工具步数不对（${withTools.length}，期望 2）`)
    noTools.length === 1
      ? ok(`到顶后**自动追加一次不带工具的收尾请求**（bodies=${bodies.length}：${withTools.length} 带工具 + 1 收尾）`)
      : bad(`没有发出收尾请求（不带工具的请求数=${noTools.length}，总请求=${bodies.length}）`)
    const wrapMsgs = JSON.stringify(noTools[0]?.messages ?? [])
    wrapMsgs.includes('不要再调用任何工具')
      ? ok('收尾请求里明确写了"不要再调用任何工具，直接作答"')
      : bad('收尾请求缺少"直接作答"的指示')
    const b1 = await bubble()
    b1.text.includes('桩收尾答复')
      ? ok('收尾作答的正文进了气泡（用户拿到的是答复，不是干巴巴的上限警告）')
      : bad(`气泡里没有收尾答复（${b1.text.slice(-120)}）`)
    b1.text.includes('本轮已用 2 步工具')
      ? ok('气泡尾部如实说明用了多少步工具、并指向配置项')
      : bad(`气泡尾部没有步数说明（${b1.text.slice(-160)}）`)
    b1.text.includes('已跳过重复执行')
      ? ok('同一步骤里的重复调用被短路（工具结果里带"已跳过重复执行"提示，不白烧一步）')
      : bad(`重复调用没有被短路（${b1.text.slice(-200)}）`)

    // ---- 停止按钮：慢桩流下点「停止」，循环应立刻收手 ----
    bodies.length = 0
    slowMs = 800
    await page.fill('.vibe-input textarea', '再问一次（测停止）')
    await page.click('.vibe-input .mini-btn.primary')
    await page.waitForSelector('[data-testid=vibe-stop]', { timeout: 10000 })
    await page.waitForTimeout(1200)
    const stopVisible = await page.evaluate(() => !!document.querySelector('[data-testid=vibe-stop]'))
    stopVisible ? ok('生成期间出现「停止」按钮') : bad('生成期间没有「停止」按钮')
    await page.click('[data-testid=vibe-stop]')
    await page.waitForTimeout(2500)
    const afterStop = bodies.length
    await page.waitForTimeout(2500)
    const stillGrowing = bodies.length > afterStop
    const b2 = await bubble()
    !stillGrowing && b2.text.includes('已按你的要求停止本轮')
      ? ok('点「停止」后循环立刻收手（不再发新请求，气泡写明已停止）')
      : bad(`停止没有生效（请求 ${afterStop} → ${bodies.length}，气泡=${b2.text.slice(-120)}）`)
    await page.unroute(fnPattern)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.diagram-svg', { timeout: 30000 })
    await page.waitForTimeout(1500)
    fs.rmSync(tmpCap, { recursive: true, force: true })
  } catch (e) {
    bad(`RT-N27 执行异常：${e.message}`, '检查工具循环收尾/短路/停止')
    try { fs.rmSync(tmpCap, { recursive: true, force: true }) } catch { /* ignore */ }
  }


  console.log('\n== RT-N28 编辑器内跳转到定义：例化模块 / `include / 信号（2026-10-01 新增） ==')
  // 用户问："编辑器内部关键字能否实现跳转？比如 include 后面的模块、例化的 module"。
  const tmpDef = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-def-'))
  try {
    fs.writeFileSync(path.join(tmpDef, 'top.v'), [
      '`include "inc_defs.vh"',
      'module top (input wire i_clk, output wire o_q);',
      '  wire [7:0] w_mid;',
      '  child u_child (.i_clk(i_clk), .o_data(w_mid));',
      '  assign o_q = w_mid[0];',
      'endmodule',
      '',
    ].join('\n'))
    fs.writeFileSync(path.join(tmpDef, 'child.v'),
      'module child (input wire i_clk, input wire [7:0] i_data, output wire o_data);\n'
      + '  assign o_data = i_data;\nendmodule\n')
    fs.writeFileSync(path.join(tmpDef, 'inc_defs.vh'), '`define RT_N28_W 8\n')
    await loadProject(tmpDef, 2500)
    const where = () => page.evaluate(() => ({
      file: document.querySelector('[data-testid=file-current]')?.textContent?.trim() ?? null,
      line: document.querySelector('.monaco-editor .active-line-number')?.textContent ?? null,
    }))
    const hint = await page.evaluate(() =>
      document.querySelector('[data-testid=def-hint]')?.textContent?.trim() ?? null)
    hint === 'F12 跳定义'
      ? ok(`编辑区标出跳转用法（「${hint}」）`)
      : bad(`没有跳转提示（${hint}）`)

    // 用 Ctrl+F 把光标放到指定词的第 N 处（Monaco 的查找会移动光标），Escape 回到编辑器
    const gotoToken = async (word, nth = 1) => {
      await page.click('.editor-host')
      await page.keyboard.press('Control+Home')
      await page.waitForTimeout(150)
      await page.keyboard.press('Control+f')
      await page.waitForTimeout(250)
      await page.keyboard.type(word)
      await page.waitForTimeout(250)
      for (let i = 0; i < nth; i++) { await page.keyboard.press('Enter'); await page.waitForTimeout(200) }
      await page.keyboard.press('Escape')
      await page.waitForTimeout(300)
    }
    const f12 = async () => { await page.keyboard.press('F12'); await page.waitForTimeout(900) }

    // ① 例化模块名 → child.v 的 module 行（**必须在 top.v 里点**，否则"原地不动"会假通过）
    const openTree = async (name) => {
      await page.evaluate(n => {
        const row = Array.from(document.querySelectorAll('.explorer-row.file'))
          .find(r => (r.querySelector('.explorer-name')?.textContent.trim() ?? '') === n)
        row?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      }, name)
      await page.waitForTimeout(800)
    }
    await openTree('top.v')
    await gotoToken('child')
    const before1 = await where()
    await f12()
    const after1 = await where()
    before1.file === 'top.v' && after1.file === 'child.v' && after1.line === '1'
      ? ok(`F12 点例化模块名 → 跳到定义（${before1.file}:${before1.line} → ${after1.file}:${after1.line}）`)
      : bad(`例化模块名没有跳对（${JSON.stringify({ before1, after1 })}）`)

    // ② `include 文件名 → 被包含文件
    await page.evaluate(() => {
      const row = Array.from(document.querySelectorAll('.explorer-row.file'))
        .find(r => (r.querySelector('.explorer-name')?.textContent.trim() ?? '') === 'top.v')
      row?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(800)
    await gotoToken('inc_defs')
    await f12()
    const after2 = await where()
    after2.file === 'inc_defs.vh' && after2.line === '1'
      ? ok(`F12 点 \`include 的文件名 → 跳到被包含文件（${after2.file}:${after2.line}）`)
      : bad(`include 没有跳对（${JSON.stringify(after2)}）`)

    // ③ 信号**不跳**（R33：用户要求"就 include 和例化的 module 带就可以了"；
    //    之前把信号也纳入，`ep_rt_dispatch.sv` 里满屏端口/变量都带下划线）
    await page.evaluate(() => {
      const row = Array.from(document.querySelectorAll('.explorer-row.file'))
        .find(r => (r.querySelector('.explorer-name')?.textContent.trim() ?? '') === 'top.v')
      row?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(800)
    await gotoToken('w_mid[0]')          // 唯一串：只出现在信号的使用行
    const before3 = await where()
    await f12()
    const after3 = await where()
    before3.line === '5' && after3.file === 'top.v' && after3.line === '5'
      ? ok(`F12 点信号（第 ${before3.line} 行）→ **原地不动**（信号不再参与跳转）`)
      : bad(`信号仍然发生了跳转（${JSON.stringify({ before3, after3 })}）`)

    // ④ 无关词不跳
    await gotoToken('endmodule')
    const before4 = await where()
    await f12()
    const after4 = await where()
    after4.file === before4.file && after4.line === before4.line
      ? ok('无关词按 F12 不跳（保持原地）')
      : bad(`无关词发生了跳转（${JSON.stringify({ before4, after4 })}）`)

    // ⑤ Ctrl+点击等价（把鼠标放到 `child` 这个词的 span 上）
    await gotoToken('child')
    const spot = await page.evaluate(() => {
      // ⚠ Monaco 行内的空格是不换行空格（&nbsp;），字符串匹配前必须归一化
      const norm = (t) => t.replace(/\u00a0/g, ' ')
      const lineEl = Array.from(document.querySelectorAll('.monaco-editor .view-line'))
        .find(l => norm(l.textContent).includes('child u_child'))
      if (!lineEl) return null
      const spans = Array.from(lineEl.querySelectorAll('span'))
      // Monaco 的 token span 可能把空白/相邻 token 并进来，这里按"最贴近 child 的最小 span"兜底
      const span = spans.find(sp => norm(sp.textContent).trim() === 'child')
        ?? spans.filter(sp => norm(sp.textContent).includes('child'))
          .sort((a, b) => a.textContent.length - b.textContent.length)[0]
      const el = span ?? lineEl
      const r = el.getBoundingClientRect()
      // ⚠ span 可能带前导空格（实测拿到的是 "  child "）；必须把点落在**词本身**上，
      // 否则 Monaco 取到的是空白处的列 → 取不到词 → 不跳转。
      const raw = el.textContent
      const lead = raw.length - raw.replace(/^[\s\u00a0]+/, '').length
      const charW = r.width / Math.max(1, raw.length)
      return { x: r.x + (lead + 1) * charW, y: r.y + r.height / 2, text: norm(raw) }
    })
    if (!spot) {
      bad('找不到 `child` 词的 DOM 位置（Ctrl+点击用例）')
    } else {
      await page.keyboard.down('Control')
      await page.mouse.click(spot.x, spot.y)
      await page.keyboard.up('Control')
      await page.waitForTimeout(900)
      const after5 = await where()
      after5.file === 'child.v'
        ? ok(`Ctrl+点击例化模块名同样跳转（→ ${after5.file}:${after5.line}）`)
        : bad(`Ctrl+点击没有跳转（${JSON.stringify(after5)}）`)
    }
    // ⑦ 视觉线索（用户反馈"没有视觉反馈，使用者不知道能跳"）：可跳的词**常显下划线**，
    //    不可跳的词没有；悬停时还有"跳到哪"的提示。
    await page.evaluate(() => {
      const row = Array.from(document.querySelectorAll('.explorer-row.file'))
        .find(r => (r.querySelector('.explorer-name')?.textContent.trim() ?? '') === 'top.v')
      row?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(800)
    const afford = await page.evaluate(() => {
      const norm = (t) => t.replace(/\u00a0/g, ' ')
      const spans = Array.from(document.querySelectorAll('.monaco-editor .view-line span'))
      const probe = (w) => {
        const el = spans.find(sp => norm(sp.textContent).trim() === w)
        return el
          ? { cls: el.className, deco: getComputedStyle(el).textDecorationLine }
          : null
      }
      // 取某一"行号"上的词（同一词可能多处出现：声明处与使用处要分别看）
      const probeAt = (w, lineNo) => {
        const lineEl = Array.from(document.querySelectorAll('.monaco-editor .view-line'))
          .find(l => (l.parentElement?.getAttribute('style') ?? '').includes('top:')
            ? false : false)
        void lineEl
        const all = Array.from(document.querySelectorAll('.monaco-editor .view-line'))
        // 通过 Monaco 的行号 gutter 对齐：第 N 行 = 该 view-line 的 top 与 line-number 匹配的最近一行
        const target = all.find(l => {
          const r = l.getBoundingClientRect()
          const gutters = Array.from(document.querySelectorAll('.monaco-editor .line-numbers'))
          const g = gutters.find(x => Math.abs(x.getBoundingClientRect().top - r.top) < 3)
          return g && Number(g.textContent) === lineNo
        })
        const els = Array.from(target?.querySelectorAll('span') ?? [])
        const el = els.find(sp => norm(sp.textContent).trim() === w)
          ?? els.filter(sp => norm(sp.textContent).includes(w))
            .sort((a, b) => a.textContent.length - b.textContent.length)[0]
        return el ? { cls: el.className, deco: getComputedStyle(el).textDecorationLine } : null
      }
      return {
        jumpable: probe('child'),
        plain: probe('endmodule'),
        declLine: probeAt('w_mid', 3),      // 声明行（不该有下划线）
        useLine: probeAt('w_mid', 5),       // 使用行（该有）
        totalLinks: spans.filter(sp => sp.className.includes('detected-link')).length,
      }
    })
    afford.jumpable && afford.jumpable.cls.includes('detected-link') && afford.jumpable.deco === 'underline'
      ? ok(`可跳的词常显下划线线索（\`child\` → detected-link + underline；共 ${afford.totalLinks} 处）`)
      : bad(`可跳的词没有下划线线索（${JSON.stringify(afford.jumpable)}）`)
    afford.plain && !afford.plain.cls.includes('detected-link') && afford.plain.deco === 'none'
      ? ok('不可跳的词没有下划线（线索只在能跳的位置上）')
      : bad(`不可跳的词也画了下划线（${JSON.stringify(afford.plain)}）`)
    // R33：信号一律不画线（用户："好多端口和变量还是带有下划线，可跳转……其他的不必要带下划线，不必要可跳转"）
    afford.useLine && !afford.useLine.cls.includes('detected-link') && afford.useLine.deco === 'none'
      ? ok('信号**使用处**没有下划线（只有 include 与例化模块带线索）')
      : bad(`信号使用处仍被画了下划线（${JSON.stringify(afford.useLine)}）`)
    afford.declLine && !afford.declLine.cls.includes('detected-link') && afford.declLine.deco === 'none'
      ? ok('信号**声明行**没有下划线')
      : bad(`声明行仍被画了下划线（${JSON.stringify(afford.declLine)}）`)
    afford.totalLinks <= 3
      ? ok(`线索总数只来自 include 与例化（共 ${afford.totalLinks} 条，不再随信号数量膨胀）`)
      : bad(`线索里有非结构性条目（共 ${afford.totalLinks} 条）`)
    // 悬停提示：Monaco 的 hover 容器是预建后复用的，必须读 textContent（innerText 会因隐藏态漏掉）
    const spotTip = await page.evaluate(() => {
      const norm = (t) => t.replace(/\u00a0/g, ' ')
      const lineEl = Array.from(document.querySelectorAll('.monaco-editor .view-line'))
        .find(l => norm(l.textContent).includes('child u_child'))
      const spans = Array.from(lineEl?.querySelectorAll('span') ?? [])
      const span = spans.find(sp => norm(sp.textContent).trim() === 'child')
        ?? spans.filter(sp => norm(sp.textContent).includes('child'))
          .sort((a, b) => a.textContent.length - b.textContent.length)[0]
      if (!span) return null
      const raw = span.textContent
      const lead = raw.length - raw.replace(/^[\s\u00a0]+/, '').length
      const r = span.getBoundingClientRect()
      return { x: r.x + (lead + 1) * (r.width / Math.max(1, raw.length)), y: r.y + r.height / 2 }
    })
    if (spotTip) {
      await page.mouse.move(spotTip.x, spotTip.y)
      await page.waitForTimeout(1200)
    }
    const tipRaw = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.monaco-hover')).map(e => e.textContent).join(' '))
    // Monaco 的 hover 文本里同样是不换行空格，比较前归一化
    const tipText = tipRaw.replace(/\u00a0/g, ' ')
    tipText.includes('跳到 module child')
      ? ok(`悬停显示"会跳到哪"的提示（「${tipText.slice(tipText.indexOf('跳到'), tipText.indexOf('跳到') + 40)}…」）`)
      : bad(`悬停没有跳到哪的提示（${JSON.stringify(tipText.slice(0, 120))}）`)

    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.diagram-svg', { timeout: 30000 })
    await page.waitForTimeout(1500)
    fs.rmSync(tmpDef, { recursive: true, force: true })
  } catch (e) {
    bad(`RT-N28 执行异常：${e.message}`, '检查 F12 动作注册或 definition 解析')
    try { fs.rmSync(tmpDef, { recursive: true, force: true }) } catch { /* ignore */ }
  }


  console.log('\n== RT-N29 Vibe 对话：每条消息一键复制（2026-10-01 新增） ==')
  // 用户要求："vibe coding 中最好在每组对话后面增加一个复制按钮，能够一键复制内容"。
  const tmpCopy = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-copy-'))
  try {
    fs.writeFileSync(path.join(tmpCopy, 'only.v'),
      'module only (input wire i_clk, output wire o_ok);\n  assign o_ok = i_clk;\nendmodule\n')
    await loadProject(tmpCopy, 2000)
    // 剪贴板读取需要显式授权（用 page.context() 保证授权在那个 page 所属的上下文上）
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: BASE })
    const REPLY = '好的，这是**答复正文**。\n\n```verilog\nmodule demo;\nendmodule\n```\n'
    const fnPattern = '**/api/rtlcockpit/vibe/chat/stream'
    await page.route(fnPattern, async route => {
      await route.fulfill({
        status: 200, headers: { 'Content-Type': 'application/x-ndjson', 'X-RTLCockpit-Mode': 'in-process' },
        body: ndjsonFrames([{ type: 'delta', text: REPLY }, { type: 'done' }]),
      })
    })
    await page.fill('.vibe-input textarea', 'RT-N29 复制用这句话')
    await page.click('.vibe-input .mini-btn.primary')
    await page.waitForFunction(() => {
      const b = document.querySelector('.vibe-input .mini-btn.primary')
      return b && b.textContent.includes('发送')
    }, null, { timeout: 60000 })
    await page.waitForTimeout(600)

    const copyBtns = await page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid^=copy-msg-]'))
        .map(b => b.getAttribute('data-testid')))
    copyBtns.includes('copy-msg-user') && copyBtns.includes('copy-msg-assistant')
      ? ok(`每条消息后面都有复制按钮（${copyBtns.join('、')}）`)
      : bad(`复制按钮缺失（${JSON.stringify(copyBtns)}）`)
    // R35：用户要求"复制按钮放在一段话的下方" —— 用**几何位置**判定（不是 DOM 顺序）
    const copyPos = await page.evaluate(() => {
      const btn = document.querySelector('[data-testid=copy-msg-assistant]')
      const content = btn?.closest('.vibe-content')
      const code = content?.querySelector('.vibe-codeblock')
      const last = code ?? content?.lastElementChild
      if (!btn || !last) return null
      const b = btn.getBoundingClientRect()
      const l = last.getBoundingClientRect()
      return { btnTop: b.top, lastBottom: l.bottom, below: b.top >= l.bottom - 2 }
    })
    copyPos && copyPos.below
      ? ok(`复制按钮在**正文下方**（按钮 top ${Math.round(copyPos.btnTop)} ≥ 正文底 ${Math.round(copyPos.lastBottom)}）`)
      : bad(`复制按钮位置不对（${JSON.stringify(copyPos)}）`)

    const readClip = () => page.evaluate(() => navigator.clipboard.readText().catch(() => ''))
    // ⚠ 剪贴板是**跨运行共享**的（OS 级）：断言前先写一个哨兵值，
    // 否则"复制没生效"也可能读到上一次运行残留的内容而假通过。
    await page.evaluate(() => navigator.clipboard.writeText('__RTL_SENTINEL__'))
    await page.click('[data-testid=copy-msg-assistant]')
    await page.waitForTimeout(400)
    const afterClick = await page.evaluate(() =>
      document.querySelector('[data-testid=copy-msg-assistant]')?.textContent?.trim() ?? null)
    const clipA = await readClip()
    clipA.includes('答复正文') && clipA.includes('module demo;')
      ? ok('点助手消息的复制按钮 → 剪贴板拿到**完整回复原文**（含代码块）')
      : bad(`剪贴板内容不对（${JSON.stringify(clipA.slice(0, 80))}）`)
    ;(afterClick || '').includes('已复制')
      ? ok(`复制成功给出可见反馈（「${afterClick}」）`)
      : bad(`复制没有反馈（${afterClick}）`)
    await page.waitForTimeout(1800)
    const restored = await page.evaluate(() =>
      document.querySelector('[data-testid=copy-msg-assistant]')?.textContent?.trim() ?? null)
    restored === '复制'
      ? ok('反馈约 1.6 秒后自动复位（不长期占位）')
      : bad(`反馈没有复位（${restored}）`)

    // 用户消息也能复制
    await page.click('[data-testid=copy-msg-user]')
    await page.waitForTimeout(400)
    const clipU = await readClip()
    clipU.includes('RT-N29 复制用这句话')
      ? ok('点我自己的消息也能复制（内容一致）')
      : bad(`用户消息复制不对（${JSON.stringify(clipU.slice(0, 60))}）`)

    // 代码块也有复制按钮
    // 注意：代码块按钮的 testid 用的是**段落下标**（正文段是 0、代码块可能是 1），
    // 所以这里取"第一个代码块复制按钮"，而不是写死下标。
    const codeBtnId = await page.evaluate(() =>
      document.querySelector('[data-testid^=copy-code-]')?.getAttribute('data-testid') ?? null)
    if (codeBtnId) {
      await page.click(`[data-testid=${codeBtnId}]`)
      await page.waitForTimeout(400)
      const clipC = await readClip()
      clipC.includes('module demo;') && !clipC.includes('答复正文')
        ? ok('代码块自己的复制按钮只复制代码（不含正文）')
        : bad(`代码块复制内容不对（${JSON.stringify(clipC.slice(0, 60))}）`)
    } else {
      bad('代码块没有复制按钮')
    }

    // 失败路径必须看得见（不静默）
    await page.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.reject(new Error('denied'))
      document.execCommand = () => false
    })
    await page.click('[data-testid=copy-msg-assistant]')
    await page.waitForTimeout(400)
    const failText = await page.evaluate(() =>
      document.querySelector('[data-testid=copy-msg-assistant]')?.textContent?.trim() ?? null)
    ;(failText || '').includes('复制失败')
      ? ok(`两条路径都失败时如实显示「${failText}」（不静默假装成功）`)
      : bad(`复制失败没有提示（${failText}）`)
    await page.unroute(fnPattern)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.diagram-svg', { timeout: 30000 })
    await page.waitForTimeout(1500)
    fs.rmSync(tmpCopy, { recursive: true, force: true })
  } catch (e) {
    bad(`RT-N29 执行异常：${e.message}`, '检查复制按钮或剪贴板授权')
    try { fs.rmSync(tmpCopy, { recursive: true, force: true }) } catch { /* ignore */ }
  }


  console.log('\n== RT-N30 闸门 = AI 输出前的约束（审核面板内嵌 + 全工程体检浮层） ==')
  // 用户口径：闸门是"vibe coding 过程中输出前增加的一个约束"，**不占右侧框图位置**；
  // 严格模式下要**真的拦住**「同意修改」；检查范围＝这份改动（含它 include 的头文件）。
  const tmpGate = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-gate-'))
  try {
    fs.writeFileSync(path.join(tmpGate, 'inc_defs.vh'), '`define RT_N30_W 8\n')
    fs.writeFileSync(path.join(tmpGate, 'bad_all.sv'), [
      'module bad_all_wrong_name (input logic clk_a, input logic en, output logic gated);',
      '  assign gated = clk_a & en;',
      'endmodule',
      '',
    ].join('\n'))
    const VIOLATING = [
      '`include "inc_defs.vh"',
      'module ai_new (input logic clk, input logic en, input logic [7:0] d8, output logic gated);',
      '  assign gated = clk & en;',
      '  assign y = d8[0] + d8[1] + d8[2] + d8[3] + d8[4] + d8[5];',
      'endmodule',
      '',
    ].join('\n')
    const fnPattern = '**/api/rtlcockpit/vibe/chat/stream'
    await page.route(fnPattern, async route => {
      await route.fulfill({
        status: 200, headers: { 'Content-Type': 'application/x-ndjson', 'X-RTLCockpit-Mode': 'in-process' },
        body: ndjsonFrames([{ type: 'delta', text: '```verilog\n' + VIOLATING + '```\n' }, { type: 'done' }]),
      })
    })
    await loadProject(tmpGate, 2000)
    const tabCount = () => page.evaluate(() => document.querySelectorAll('[data-testid=gate-tab]').length)
    const diagramShown = () => page.evaluate(() => !!document.querySelector('.diagram-svg'))
    const setGate = (on) => page.evaluate((want) => {
      const key = Object.keys(localStorage).find(k => k.includes('rtlcockpit') && k.includes('config'))
      const cfg = key ? JSON.parse(localStorage.getItem(key) || '{}') : {}
      cfg.enhancements = cfg.enhancements || {}
      cfg.enhancements.gate = { ...(cfg.enhancements.gate || {}), enabled: want, strict: want }
      localStorage.setItem(key || 'rtlcockpit.config', JSON.stringify(cfg))
    }, on)
    const proposeChange = async () => {
      await page.fill('.vibe-input textarea', 'RT-N30 给我一份新代码')
      await page.click('.vibe-input .mini-btn.primary')
      await page.waitForFunction(() => {
        const b = document.querySelector('.vibe-input .mini-btn.primary')
        return b && b.textContent.includes('发送')
      }, null, { timeout: 60000 })
      await page.waitForTimeout(500)
      await page.evaluate(() => {
        Array.from(document.querySelectorAll('.code-mini'))
          .find(b => (b.textContent || '').includes('替换当前文件'))
          ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      })
      await page.waitForTimeout(900)
    }
    const dismissReview = async (label) => {
      await page.evaluate((txt) => {
        Array.from(document.querySelectorAll('.review-header button'))
          .find(b => (b.textContent || '').includes(txt))
          ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      }, label)
      await page.waitForTimeout(500)
    }

    // ① 闸门关闭：审核面板里没有闸门块（零占用），右侧始终是框图
    await proposeChange()
    const offBlock = await page.evaluate(() => !!document.querySelector('[data-testid=review-gate]'))
    !offBlock && (await diagramShown()) && (await tabCount()) === 0
      ? ok('未开启闸门：审核面板无闸门块，右侧就是框图（零占用）')
      : bad(`未开启闸门却出现闸门痕迹（block=${offBlock}）`)
    await dismissReview('不同意')

    // ② 开启闸门（同时开严格模式）：AI 改动被闸门拦下 → 列出具体规则
    await setGate(true)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.diagram-svg', { timeout: 30000 })
    await page.waitForTimeout(2000)
    await proposeChange()
    const onBlock = await page.evaluate(() => {
      const el = document.querySelector('[data-testid=review-gate]')
      return {
        present: !!el,
        head: document.querySelector('[data-testid=gate-compact-head]')?.textContent?.trim() ?? null,
        rules: Array.from(document.querySelectorAll('[data-testid^=gate-rule-]')).map(e => e.getAttribute('data-testid')),
        approveDisabled: document.querySelector('[data-testid=review-approve]')?.disabled ?? null,
      }
    })
    onBlock.present && /错误级/.test(onBlock.head || '')
      ? ok(`AI 改动先过闸门并说明问题（「${onBlock.head}」）`)
      : bad(`审核面板里没有闸门结果（${JSON.stringify(onBlock)}）`)
    onBlock.rules.includes('gate-rule-R14') && onBlock.rules.includes('gate-rule-R1')
      ? ok(`闸门指出具体规则（${onBlock.rules.length} 条，含 R14 门控时钟与 R1 长表达式）`)
      : bad(`闸门没有列出具体规则（${JSON.stringify(onBlock.rules)}）`)
    onBlock.approveDisabled === true
      ? ok('严格模式下闸门**真的拦住**：有 error 级问题时「同意修改」被禁用')
      : bad(`严格模式下没有拦住采纳（disabled=${onBlock.approveDisabled}）`)
    ;(await tabCount()) === 0 && (await diagramShown())
      ? ok('闸门检查期间右侧**仍是框图**（不占页签、不影响框图）')
      : bad('闸门占用了右侧位置')
    // 关掉严格模式 → 只提示、不拦（同一份改动）
    await page.evaluate(() => {
      const key = Object.keys(localStorage).find(k => k.includes('rtlcockpit') && k.includes('config'))
      const cfg = JSON.parse(localStorage.getItem(key) || '{}')
      cfg.enhancements.gate.strict = false
      localStorage.setItem(key, JSON.stringify(cfg))
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.diagram-svg', { timeout: 30000 })
    await page.waitForTimeout(2000)
    await proposeChange()
    const looseBlock = await page.evaluate(() => ({
      present: !!document.querySelector('[data-testid=review-gate]'),
      approveDisabled: document.querySelector('[data-testid=review-approve]')?.disabled ?? null,
    }))
    looseBlock.present && looseBlock.approveDisabled === false
      ? ok('关掉严格模式后：仍然提示问题，但**不再拦住**采纳（判断权留给用户）')
      : bad(`非严格模式下表现不对（${JSON.stringify(looseBlock)}）`)
    await dismissReview('不同意')

    // ③ 全工程体检是**浮层**：能开、能关，关掉后框图还在
    //    入口在**状态栏**（R39：不放在右侧页签行 —— 那行会因 SpecLens 开关而走不同分支）
    // ⚠ 状态栏在 Vibe 面板**内部**：前面的用例可能把面板折叠了（折叠后状态栏不渲染），
    //   这里先把面板恢复成展开（uiState 是持久化的，改完刷新即可）。
    const collapsed = await page.evaluate(() => !document.querySelector('.status-bar'))
    if (collapsed) {
      await page.evaluate(() => {
        const key = Object.keys(localStorage).find(k => k.includes('rtlcockpit') && k.includes('ui'))
        const st = key ? JSON.parse(localStorage.getItem(key) || '{}') : {}
        st.vibeCollapsed = false
        if (key) localStorage.setItem(key, JSON.stringify(st))
      })
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.waitForSelector('.diagram-svg', { timeout: 30000 })
      await page.waitForTimeout(1800)
    }
    const gateState = await page.evaluate(() => {
      const ind = Array.from(document.querySelectorAll('.status-bar .indicator'))
        .find(b => (b.textContent || '').includes('闸门'))
      return {
        text: ind?.textContent?.trim() ?? null,
        hasOpen: !!document.querySelector('[data-testid=gate-open]'),
      }
    })
    if (!gateState.hasOpen && (gateState.text || '').includes('已关闭')) {
      await page.evaluate(() => {
        Array.from(document.querySelectorAll('.status-bar .indicator'))
          .find(b => (b.textContent || '').includes('闸门'))
          ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      })
      await page.waitForTimeout(700)
    }
    const entryOk = await page.evaluate(() => !!document.querySelector('[data-testid=gate-open]'))
    entryOk
      ? ok('闸门开启后状态栏出现「体检」入口（不依赖右侧页签行）')
      : bad(`状态栏没有体检入口（${JSON.stringify(gateState)}）`)
    await page.evaluate(() => {
      document.querySelector('[data-testid=gate-open]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(1800)
    const overlay = await page.evaluate(() => ({
      open: !!document.querySelector('[data-testid=gate-overlay]'),
      verdict: document.querySelector('[data-testid=gate-verdict]')?.textContent?.trim() ?? null,
      counts: document.querySelector('[data-testid=gate-counts]')?.textContent?.trim() ?? null,
    }))
    overlay.open && overlay.verdict
      ? ok(`「🧱 闸门体检」打开浮层并给出全工程结论（${overlay.verdict}｜${overlay.counts}）`)
      : bad(`闸门体检浮层没有打开（${JSON.stringify(overlay)}）`)
    await page.evaluate(() => {
      Array.from(document.querySelectorAll('.gate-overlay-head button'))
        .find(b => (b.textContent || '').includes('关闭'))
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(600)
    const closed = await page.evaluate(() => ({
      overlay: !!document.querySelector('[data-testid=gate-overlay]'),
      diagram: !!document.querySelector('.diagram-svg'),
    }))
    !closed.overlay && closed.diagram
      ? ok('浮层关闭后右侧回到框图（体检结果不常驻、不抢位置）')
      : bad(`浮层关闭后表现不对（${JSON.stringify(closed)}）`)
    await page.unroute(fnPattern)
    fs.rmSync(tmpGate, { recursive: true, force: true })
  } catch (e) {
    bad(`RT-N30 执行异常：${e.message}`, '检查闸门审核面板/浮层/严格拦截')
    try { fs.rmSync(tmpGate, { recursive: true, force: true }) } catch { /* ignore */ }
  }

  console.log('\n== RT-N31 闸门增强模块的设置页（论文编号 / 严格模式 / 15 条规则 / SDC） ==')
  const tmpGateCfg = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-gatecfg-'))
  try {
    // 自带工程（RT-N30 结束时会删掉它自己的临时工程，这里不能复用）
    fs.writeFileSync(path.join(tmpGateCfg, 'dut.sv'),
      'module dut (input logic clk, output logic q);\n  always @(posedge clk) q <= 1\'b0;\nendmodule\n')
    fs.writeFileSync(path.join(tmpGateCfg, 'timing.sdc'),
      'create_clock -name clk -period 10.000 [get_ports clk]\n')
    await loadProject(tmpGateCfg, 2000)
    // 先把闸门关掉并刷新，保证从"未勾选"的干净状态开始
    await page.evaluate(() => {
      const key = Object.keys(localStorage).find(k => k.includes('rtlcockpit') && k.includes('config'))
      const cfg = key ? JSON.parse(localStorage.getItem(key) || '{}') : {}
      cfg.enhancements = cfg.enhancements || {}
      cfg.enhancements.gate = { ...(cfg.enhancements.gate || {}), enabled: false, strict: false }
      localStorage.setItem(key || 'rtlcockpit.config', JSON.stringify(cfg))
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.diagram-svg', { timeout: 30000 })
    await page.waitForTimeout(1800)
    const openCfg = async () => {
      await page.evaluate(() => {
        document.querySelector('.status-bar .gear')
          ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      })
      await page.waitForTimeout(700)
      await page.evaluate(() => {
        Array.from(document.querySelectorAll('.config-page button, .config-page [role=tab], .config-page .tab'))
          .find(b => (b.textContent || '').includes('增强模块'))
          ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      })
      await page.waitForTimeout(500)
      return page.evaluate(() => !!document.querySelector('.config-page'))
    }
    const closeCfg = async () => {
      await page.evaluate(() => {
        Array.from(document.querySelectorAll('.config-page button'))
          .find(b => (b.textContent || '').trim() === '关闭')
          ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      })
      await page.waitForTimeout(500)
    }
    const gateRow = () => page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.cfg-row'))
      const row = rows.find(r => (r.querySelector('.cfg-label')?.textContent ?? '').includes('2610.11030'))
      if (!row) return null
      const boxes = Array.from(row.querySelectorAll('input[type=checkbox]'))
      const er = boxes[0]?.getBoundingClientRect()
      const sr = boxes[1]?.getBoundingClientRect()
      return {
        label: row.querySelector('.cfg-label')?.textContent?.trim() ?? null,
        boxes: boxes.length,
        inline: !!row.querySelector('[data-testid=gate-strict-inline]'),
        sameRow: !!(er && sr) && Math.abs(er.top - sr.top) < 12,
        strictRight: !!(er && sr) && sr.left > er.left,
      }
    })
    const clickGate = () => page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.cfg-row'))
      const row = rows.find(r => (r.querySelector('.cfg-label')?.textContent ?? '').includes('2610.11030'))
      row?.querySelector('input[type=checkbox]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    const opened = await openCfg()
    opened ? ok('配置页能打开（增强模块分页签）') : bad('配置页没有打开')
    const r0 = await gateRow()
    r0 && (r0.label || '').includes('2610.11030')
      ? ok(`功能名后带论文编号（「${r0.label}」）`)
      : bad(`功能名没标论文编号（${JSON.stringify(r0)}）`)
    r0 && r0.boxes === 1 && !r0.inline
      ? ok('未勾选时只有主开关（「严格模式」还没出现）')
      : bad(`未勾选时形态不对（${JSON.stringify(r0)}）`)
    await clickGate()
    await page.waitForTimeout(500)
    const r1 = await gateRow()
    r1 && r1.inline && r1.sameRow && r1.strictRight && r1.boxes === 2
      ? ok('勾选后「严格模式」在开关**右侧同一行**展开')
      : bad(`严格模式位置不对（${JSON.stringify(r1)}）`)
    const list = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll('.cfg-row'))
      return {
        ruleIds: rows.map(r => (r.querySelector('.cfg-label')?.textContent ?? '').trim())
          .filter(t => /^R\d+ /.test(t)).map(t => t.split(' ')[0]),
        sdcSel: !!document.querySelector('.cfg-row select'),
        params: Array.from(document.querySelectorAll('[data-testid^=gate-param-]')).map(e => e.getAttribute('data-testid')),
        head: document.querySelector('[data-testid=gate-rules-head]')?.textContent?.trim() ?? null,
      }
    })
    list.ruleIds.length === 15
      ? ok(`列出全部 15 条规则（${list.ruleIds[0]}…${list.ruleIds[14]}）`)
      : bad(`规则列表不完整（${JSON.stringify(list.ruleIds)}）`)
    list.sdcSel && (list.head || '').includes('闸门规则')
      ? ok('同一处提供 SDC 选用下拉与规则小节标题（R5 的数据来源可见）')
      : bad(`缺 SDC 选用或小节标题（${JSON.stringify(list)}）`)
    // R45：加载侧加了"只留 RTL"过滤后，**`.sdc` 必须保留**（否则 R5 永远跳过）
    const sdcOpts = await page.evaluate(() => {
      const sel = document.querySelector('.cfg-row select')
      return sel ? Array.from(sel.querySelectorAll('option')).map(o => o.textContent.trim()) : []
    })
    sdcOpts.some(o => o.includes('timing.sdc'))
      ? ok(`加载过滤后 .sdc 仍在工程里（下拉里能看到 timing.sdc）`)
      : bad(`.sdc 被过滤掉了，R5 会永远跳过（options=${JSON.stringify(sdcOpts)}）`)
    list.params.length >= 3
      ? ok(`带阈值的规则给出可编辑输入框（${list.params.join('、')}）`)
      : bad(`没有阈值输入框（${JSON.stringify(list.params)}）`)
    await page.evaluate(() => {
      const inp = document.querySelector('[data-testid=gate-param-R1-max_ops]')
      if (!inp) return
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
      setter?.call(inp, '9')
      inp.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await page.waitForTimeout(400)
    const saved = await page.evaluate(() => {
      const key = Object.keys(localStorage).find(k => k.includes('rtlcockpit') && k.includes('config'))
      const cfg = key ? JSON.parse(localStorage.getItem(key) || '{}') : {}
      return cfg?.enhancements?.gate?.rules?.R1?.params?.max_ops ?? null
    })
    saved === 9 ? ok(`阈值改动落进配置（R1 max_ops = ${saved}）`) : bad(`阈值没有落进配置（${saved}）`)
    await closeCfg()
    const after = await page.evaluate(() => ({
      cfgOpen: !!document.querySelector('.config-page'),
      vibe: !!document.querySelector('.vibe-input textarea'),
    }))
    !after.cfgOpen && after.vibe
      ? ok('关闭配置页后回到主界面（浮层不残留）')
      : bad(`配置页没有关掉（${JSON.stringify(after)}）`)
    // 闸门仍开着 → 恢复"关掉"，避免影响后续用例
    await page.evaluate(() => {
      const key = Object.keys(localStorage).find(k => k.includes('rtlcockpit') && k.includes('config'))
      const cfg = JSON.parse(localStorage.getItem(key) || '{}')
      cfg.enhancements.gate.enabled = false
      localStorage.setItem(key, JSON.stringify(cfg))
    })
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.diagram-svg', { timeout: 30000 })
    await page.waitForTimeout(1200)
  } catch (e) {
    bad(`RT-N31 执行异常：${e.message}`, '检查增强模块设置页（论文编号/规则列表/SDC）')
    try { fs.rmSync(tmpGateCfg, { recursive: true, force: true }) } catch { /* ignore */ }
  }

  console.log('\n== RT-N32 信号流向：只画"该信号经过的级" + 下一级模块自动展开（2026-10-01 新增） ==')
  // 用户报："查看 ep_act_ingress 中的 i_act_data，信号流向图没有显示 shreg 这个下一级变量"。
  // 实地核对后 shreg 本来就在（MUX shreg），但框里把该模块**所有**内部信号都排了进去
  // （真实工程里 1 个信号排出 16 行，重点被淹）；链路里后面的模块还要手点 + 才展开。
  // 两条一起改：① 只排"经过的级"（分叉即停）；② 被已展示模块直接喂到的模块自动展开。
  const tmpFlow2 = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-flowpath-'))
  try {
    // 与用户代码同构：i_act_data 经拼接进入 shreg；shreg 再进 busy（唯一后继）
    fs.writeFileSync(path.join(tmpFlow2, 'ing.sv'), [
      'module ing (input wire clk, input wire [7:0] i_act_data, output wire [7:0] o_x);',
      '  reg [255:0] shreg;',
      '  reg [9:0] fill;',
      '  wire busy;',
      // shreg **扇出**到 8 个内部寄存器：真实工程里"16 行"的成因就是这种扇出 ——
      // 旧行为会沿后继一路走下去把它们全倒进框里（>6 行 → 断言变红）；
      // 新行为"遇到分叉就停" → 框里只有 i_act_data → shreg 两级。
      '  reg [7:0] f1, f2, f3, f4, f5, f6, f7, f8;',
      '  always @(posedge clk) begin',
      '    f1 <= shreg[7:0]; f2 <= shreg[7:0]; f3 <= shreg[7:0]; f4 <= shreg[7:0];',
      '    f5 <= shreg[7:0]; f6 <= shreg[7:0]; f7 <= shreg[7:0]; f8 <= shreg[7:0];',
      '  end',
      '  always @(posedge clk) begin',
      '    shreg <= {shreg[247:0], i_act_data};',
      '    fill  <= fill + 1\'b1;',
      '  end',
      '  assign busy = |shreg;',
      '  assign o_x  = shreg[7:0];',
      'endmodule',
      '',
    ].join('\n'))
    // 第二个模块：把信号继续往下传（用来验证"下一级模块自动展开"）
    fs.writeFileSync(path.join(tmpFlow2, 'sink.sv'), [
      'module sink (input wire clk, input wire [7:0] i_d, output wire [7:0] o_d);',
      '  reg [7:0] r_d;',
      '  always @(posedge clk) r_d <= i_d;',
      '  assign o_d = r_d;',
      'endmodule',
      '',
    ].join('\n'))
    fs.writeFileSync(path.join(tmpFlow2, 'top.sv'), [
      'module top (input wire clk, input wire [7:0] i_data, output wire [7:0] o_data);',
      '  wire [7:0] w_mid;',
      '  ing u_ing (.clk(clk), .i_act_data(i_data), .o_x(w_mid));',
      '  sink u_sink (.clk(clk), .i_d(w_mid), .o_d(o_data));',
      'endmodule',
      '',
    ].join('\n'))
    await loadProject(tmpFlow2, 2500)
    await page.evaluate(() => {
      Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === '信号流向')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(1200)
    const boxes = () => page.evaluate(() => {
      const out = []
      for (const bx of document.querySelectorAll('.diagram-svg g.flow-box-node')) {
        const rows = Array.from(bx.querySelectorAll('g'))
          .filter(g => g.querySelector('rect') && g.querySelector('text'))
          .map(g => Array.from(g.querySelectorAll('text')).map(t => t.textContent.trim()).join(' '))
        const head = Array.from(bx.querySelectorAll('text')).map(t => t.textContent.trim()).slice(0, 2)
        out.push({ head, rows })
      }
      return out
    })
    // 打开 ing.sv（当前模块 = ing）→ 点它的输出 o_x（会经 top 流进 sink）
    await page.evaluate(() => {
      const row = Array.from(document.querySelectorAll('.explorer-row.file'))
        .find(r => (r.querySelector('.explorer-name')?.textContent || '').includes('ing.sv'))
      row?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(1600)
    const chipId = await page.evaluate(() => {
      const c = document.querySelector('[data-testid^=signal-chip-]')
      const names = Array.from(document.querySelectorAll('[data-testid^=signal-chip-]'))
        .map(e => e.getAttribute('data-testid'))
      const pick = names.find(n => n.endsWith('-i_act_data')) ?? names[0] ?? null
      return { pick, count: names.length, first: c?.getAttribute('data-testid') ?? null }
    })
    const sig = (chipId.pick || '').replace('signal-chip-', '')
    chipId.pick
      ? ok(`信号清单可点（共 ${chipId.count} 个，选「${sig}」）`)
      : bad(`信号清单是空的（${JSON.stringify(chipId)}）`)
    await page.click(`[data-testid=${chipId.pick}]`)
    await page.waitForTimeout(2200)
    const after = await boxes()
    // ① 只排"经过的级"：行数收敛（改前真实工程里一个信号排 16 行）
    const maxRows = Math.max(0, ...after.map(b => b.rows.length))
    maxRows <= 6 && after.some(b => b.rows.length > 0)
      ? ok(`框内只排"该信号经过的级"（最多 ${maxRows} 行）`)
      : bad(`框内行数没有收敛（maxRows=${maxRows}）`)
    // ② 起点框第一行 = 被点信号本身
    const originBox = after.find(b => b.rows.some(r => r.includes(sig)))
    originBox && (originBox.rows[0] || '').includes(sig)
      ? ok(`起点框第一行是被点信号本身（「${originBox.rows[0]}」）`)
      : bad(`起点框没有以被点信号开头（${JSON.stringify(originBox)}）`)
    // ③ 下一级模块"自动展开"：点「→」把下一个模块引出来之后，它的内部行**直接就在**
    //    （以前要再手点框上的 +，用户很容易以为"没有下一级"）
    const arrow = await page.evaluate(() => {
      const b = document.querySelector('.flow-arrow-btn')
      if (!b) return false
      b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      return true
    })
    await page.waitForTimeout(1800)
    const revealed = await boxes()
    const nonOriginWithRows = revealed.filter(b => b.rows.length > 0
      && !b.rows.some(r => r.includes(sig)))
    arrow && nonOriginWithRows.length > 0
      ? ok(`引出下一级后该模块**自动展开**并列出内部级（${JSON.stringify(nonOriginWithRows[0].rows.slice(0, 3))}）`)
      : bad(`下一级模块没有自动展开（arrow=${arrow}，boxes=${JSON.stringify(revealed).slice(0, 240)}）`)
    fs.rmSync(tmpFlow2, { recursive: true, force: true })
  } catch (e) {
    bad(`RT-N32 执行异常：${e.message}`, '检查流向图的行筛选/自动展开')
    try { fs.rmSync(tmpFlow2, { recursive: true, force: true }) } catch { /* ignore */ }
  }


  console.log('\n== RT-N33 信号流向：时钟/复位单独成组（2026-10-01 新增） ==')
  // 用户要求："信号流向中，时钟复位应该也单独分一组。"
  const tmpGrp = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-siggrp-'))
  try {
    fs.writeFileSync(path.join(tmpGrp, 'dut.sv'), [
      'typedef struct packed { logic [7:0] token_id; logic [3:0] expert_cnt; } t_ffn_pl_route;',
      'module dut (input wire i_clk, input wire i_rstn, input wire clk_div2,',
      '            input wire [7:0] i_act_data, input t_ffn_pl_route i_rt_pl,',
      '            output wire o_q);',
      '  reg [7:0] r_q;',
      '  always @(posedge i_clk or negedge i_rstn) begin',
      '    if (!i_rstn) r_q <= 8\'h0;',
      '    else         r_q <= i_act_data;',
      '  end',
      '  assign o_q = r_q[0];',
      'endmodule',
      '',
    ].join('\n'))
    await loadProject(tmpGrp, 2200)
    await page.evaluate(() => {
      const row = Array.from(document.querySelectorAll('.explorer-row.file'))
        .find(r => (r.querySelector('.explorer-name')?.textContent || '').includes('dut.sv'))
      row?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(1500)
    await page.evaluate(() => {
      Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === '信号流向')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(1500)
    // ⚠ 必须限定在**流向列表**里：模块详情面板也有 sig-group-* 标记（同名信号会被重复匹配）
    const groups = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.flow-sig-list [data-testid^=sig-group-]')).map(g => ({
        key: g.getAttribute('data-testid'),
        label: g.textContent.trim(),
        chips: Array.from(g.parentElement.querySelectorAll('button')).map(b => b.textContent.trim()),
      })))
    const clock = groups.find(g => g.key === 'sig-group-clock')
    const reset = groups.find(g => g.key === 'sig-group-reset')
    clock && clock.chips.join(',') === 'i_clk,clk_div2'
      ? ok(`时钟单独成一组（${clock.label}：${clock.chips.join('、')}）`)
      : bad(`时钟没有单独成组（${JSON.stringify(groups.map(g => g.label))}）`)
    reset && reset.chips.join(',') === 'i_rstn'
      ? ok(`复位单独成一组（${reset.label}：${reset.chips.join('、')}）`)
      : bad(`复位没有单独成组（${JSON.stringify(groups.map(g => g.label))}）`)
    const mainline = groups.find(g => g.key === 'sig-group-mainline')
    mainline && mainline.chips.includes('i_act_data')
      ? ok(`数据主线仍然单独成组（${mainline.label}）`)
      : bad(`数据主线没有成组（${JSON.stringify(groups.map(g => g.label))}）`)
    // R42：用户自定义类型端口（一捆信号）要单独成组，且**宽向量不算捆**
    const bundle = groups.find(g => g.key === 'sig-group-bundle')
    bundle && bundle.chips.includes('i_rt_pl')
      ? ok(`"一捆信号"（自定义类型 i_rt_pl）单独成组（${bundle.label}：${bundle.chips.join('、')}）`)
      : bad(`自定义类型端口没有进"捆"组（${JSON.stringify(groups.map(g => g.label))}）`)
    bundle && !bundle.chips.includes('i_act_data') && mainline && mainline.chips.includes('i_act_data')
      ? ok('宽向量（i_act_data[7:0]）不算"捆"，仍在数据主线组')
      : bad(`宽向量被误归到"捆"（bundle=${JSON.stringify(bundle?.chips)}）`)
    // 顺序用**组标题文本**判断（比取 testid 稳）：时钟在复位前、复位在主线前
    const idx = (key) => groups.findIndex(g => (g.label || '').startsWith(key))
    idx('时钟') === 0 && idx('复位') === 1 && idx('复位') < idx('数据主线')
      ? ok(`分组顺序固定：时钟 → 复位 → （捆）→ 数据主线 → 其它（${groups.map(g => g.label).join(' | ')}）`)
      : bad(`分组顺序不对（${JSON.stringify(groups.map(g => g.label))}）`)
    fs.rmSync(tmpGrp, { recursive: true, force: true })
  } catch (e) {
    bad(`RT-N33 执行异常：${e.message}`, '检查信号流向的分组')
    try { fs.rmSync(tmpGrp, { recursive: true, force: true }) } catch { /* ignore */ }
  }


  console.log('\n== RT-N34 证据与验收：AI 的结论必须对得上独立证据（2026-10-01 新增） ==')
  // 论文 2609.30266（证据独立采集）+ 2609.20812（验收不许自述）。
  const tmpEv = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-evidence-'))
  try {
    fs.writeFileSync(path.join(tmpEv, 'dut.sv'),
      'module dut (input wire clk, output wire q);\n  assign q = clk;\nendmodule\n')
    await loadProject(tmpEv, 2000)
    const fnPat = '**/api/rtlcockpit/vibe/chat/stream'
    await page.route(fnPat, async route => {
      await route.fulfill({
        status: 200, headers: { 'Content-Type': 'application/x-ndjson', 'X-RTLCockpit-Mode': 'in-process' },
        body: ndjsonFrames([{ type: 'delta', text: '仿真已通过，功能验证通过。' }, { type: 'done' }]),
      })
    })
    const setEvidence = async (on) => {
      await page.evaluate((want) => {
        const key = Object.keys(localStorage).find(k => k.includes('rtlcockpit') && k.includes('config'))
        const cfg = key ? JSON.parse(localStorage.getItem(key) || '{}') : {}
        cfg.enhancements = cfg.enhancements || {}
        cfg.enhancements.evidence = { enabled: want }
        localStorage.setItem(key || 'rtlcockpit.config', JSON.stringify(cfg))
      }, on)
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.waitForSelector('.vibe-input textarea', { timeout: 30000 })
      await page.waitForTimeout(1500)
    }
    const ask = async () => {
      await page.fill('.vibe-input textarea', 'RT-N34 请给结论')
      await page.click('.vibe-input .mini-btn.primary')
      await page.waitForFunction(() => {
        const b = document.querySelector('.vibe-input .mini-btn.primary')
        return b && b.textContent.includes('发送')
      }, null, { timeout: 60000 })
      await page.waitForTimeout(600)
      return page.evaluate(() => {
        const el = document.querySelector('[data-testid=vibe-evidence]')
        return el ? { text: el.textContent.trim(), cls: el.className } : null
      })
    }
    // ① 模块关闭：徽标不出现（零占用）
    await setEvidence(false)
    const off = await ask()
    !off ? ok('模块关闭时不打扰（没有证据徽标）') : bad(`关了还显示徽标（${JSON.stringify(off)}）`)
    // ② 模块开启：同一句"仿真已通过" → 标为"自述，未验证"
    await setEvidence(true)
    const on = await ask()
    on && on.text.includes('没有独立证据') && on.cls.includes('warn')
      ? ok(`开启后把"仿真已通过"标为自述（「${on.text}」）`)
      : bad(`开启后没有标出未验证的结论（${JSON.stringify(on)}）`)
    await setEvidence(false)
    await page.unroute(fnPat)
    fs.rmSync(tmpEv, { recursive: true, force: true })
  } catch (e) {
    bad(`RT-N34 执行异常：${e.message}`, '检查证据与验收增强模块')
    try { fs.rmSync(tmpEv, { recursive: true, force: true }) } catch { /* ignore */ }
  }

  console.log('\n== RT-N37 接口时序（示意）：详情入口（默认开启）+ 上下两窗 + 诚实边界 + 多视口不溢出 ==')
  // 这一项守三件事：① 模块开启后入口**真的出现**在模块详情里；② 浮层里画出来的东西是"图"而不是一片空白
  // （clk + 至少一个出口轨道 + 结论表）；③ **"不是仿真"的诚实边界必须可见**（推导图最危险的误用就是被当成仿真）。
  // 关闭开关时零占用，也一并验证（不许常驻）。
  {
    const openDetail = async () => {
      const clicked = await page.evaluate(() => {
        const btn = Array.from(document.querySelectorAll('.diagram-svg text'))
          .find(t => (t.textContent || '').trim() === 'i')?.closest('g')
        if (!btn) return false
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        return true
      })
      await page.waitForTimeout(700)
      return clicked && !!(await page.$('.module-detail-panel'))
    }
    try {
      await page.setViewportSize({ width: 1400, height: 900 })
      // 起点必须是**能渲染出来**的工程：上一个用例可能把临时工程删了、localStorage 里还留着它，
      // 直接 reload 会落到 `.boot-error`（没有 .diagram-svg）→ 后面全是超时（2026-10-12 实测踩过）
      await loadProject(PROJECT, 2000)
      // ① 默认开启：不动任何配置，详情里就该有入口（用户口径 2026-10-12：默认开启、不进增强模块）
      const opened = await openDetail()
      opened ? ok('打开模块详情（框图 ⓘ）') : bad('框图里点不开模块详情')
      const btnOn = await page.$('[data-testid=port-timing-open]')
      btnOn ? ok('未动配置就有「📈 接口时序」入口（默认开启，不需要开关）') : bad('没有「📈 接口时序」入口（默认开启没生效）')

      // ①b 增强模块列表里**不该**出现它（用户明确要求不占增强模块位）
      let cfgHasIt = '（没打开配置页）'
      try {
        await page.click('.gear')
        await page.waitForSelector('.config-page', { timeout: 8000 })
        await page.waitForTimeout(500)
        cfgHasIt = await page.evaluate(() => (document.querySelector('.config-page')?.textContent || ''))
        // 关闭按钮的文字是「关闭」（不是 ✕）；关不掉会让后面的点击被 config-overlay 挡住
        await page.evaluate(() => {
          Array.from(document.querySelectorAll('.config-header button'))
            .find(b => (b.textContent || '').trim() === '关闭')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
        })
        await page.waitForFunction(() => !document.querySelector('.config-overlay'), null, { timeout: 8000 })
      } catch { /* 打不开配置页就跳过这条（下面断言会体现） */ }
      const cfgLists = typeof cfgHasIt === 'string' && (cfgHasIt.includes('接口时序') || cfgHasIt.includes('2408.08927'))
      !cfgLists ? ok('配置页的增强模块列表里没有「接口时序」（不占增强模块位、不挂论文编号）')
                : bad('配置页里仍然列出了「接口时序」（用户要求去掉）')

      if (btnOn) await page.click('[data-testid=port-timing-open]')
      await page.waitForSelector('[data-testid=port-timing-panel]', { timeout: 10000 })
      ok('点入口弹出端口时序浮层')
      const shape = await page.evaluate(() => {
        const txt = (s) => (document.querySelector(s)?.textContent || '').trim()
        const tracks = Array.from(document.querySelectorAll('[data-testid^=port-timing-track-]'))
        const rectOf = (sel) => {
          const el = document.querySelector(sel)
          if (!el) return null
          const b = el.getBoundingClientRect()
          return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, w: b.width, h: b.height }
        }
        return {
          hasSvgIn: !!document.querySelector('[data-testid=port-timing-svg-in]'),
          hasSvgOut: !!document.querySelector('[data-testid=port-timing-svg-out]'),
          inRect: rectOf('[data-testid=port-timing-in-window]'),
          outRect: rectOf('[data-testid=port-timing-out-window]'),
          inRoles: tracks.filter(t => t.closest('[data-testid=port-timing-in-window]') !== null).map(t => t.getAttribute('data-role')),
          outRoles: tracks.filter(t => t.closest('[data-testid=port-timing-out-window]') !== null).map(t => t.getAttribute('data-role')),
          trackCount: tracks.length,
          roles: tracks.map(t => t.getAttribute('data-role') + ':' + (t.getAttribute('data-kind') || '')),
          clockTracks: tracks.filter(t => t.getAttribute('data-role') === 'clock').length,
          outTracks: tracks.filter(t => t.getAttribute('data-role') === 'output').length,
          rows: document.querySelectorAll('[data-testid^=port-timing-row-]').length,
          kinds: Array.from(document.querySelectorAll('[data-testid^=port-timing-row-]')).map(r => r.getAttribute('data-kind')),
          notes: Array.from(document.querySelectorAll('[data-testid^=port-timing-row-]'))
            .map(r => (r.getAttribute('data-note') || '').trim()),
          disclaimer: txt('[data-testid=port-timing-disclaimer]'),
          matrix: txt('[data-testid=port-timing-matrix]').length,
        }
      })
      shape.hasSvgIn && shape.hasSvgOut && shape.trackCount >= 2
        ? ok(`浮层里真的画了波形（${shape.trackCount} 条轨道：${shape.roles.join(' ')}）`)
        : bad(`浮层里没有波形（inSvg=${shape.hasSvgIn} outSvg=${shape.hasSvgOut} tracks=${shape.trackCount}）`)
      shape.clockTracks >= 1 && shape.outTracks >= 1
        ? ok('至少一条时钟轨道 + 至少一条出口轨道（不是只有空轴）')
        : bad(`轨道类型不完整（clock=${shape.clockTracks} output=${shape.outTracks}）`)
      // 用户口径：**上下两个窗口**，入口一窗、出口一窗，且出口窗里不许混进时钟/入口轨道
      shape.inRoles.length >= 1 && shape.inRoles.every(r => r !== 'output')
        ? ok(`上窗只放入口侧（${shape.inRoles.join('/')}）`)
        : bad(`上窗内容不对：${JSON.stringify(shape.inRoles)}`)
      shape.outRoles.length >= 1 && shape.outRoles.every(r => r === 'output')
        ? ok(`下窗只放出口（${shape.outRoles.join('/')}）`)
        : bad(`下窗混进了入口侧：${JSON.stringify(shape.outRoles)}`)
      shape.inRect && shape.outRect && shape.outRect.top >= shape.inRect.bottom - 1
        ? ok('两窗一上一下（下窗顶边在上窗底边之下）')
        : bad(`两窗不是上下排列：in=${JSON.stringify(shape.inRect)} out=${JSON.stringify(shape.outRect)}`)
      shape.inRect && shape.outRect && Math.abs(shape.inRect.w - shape.outRect.w) <= 2
        ? ok('两窗等宽（同一条时间轴才能上下对齐着量拍数）')
        : bad(`两窗宽度不一致：${shape.inRect?.w} vs ${shape.outRect?.w}`)
      shape.rows >= 1 && shape.kinds.every(k => !!k)
        ? ok(`出口结论表逐口一行（${shape.rows} 行：${shape.kinds.join('/')}）`)
        : bad(`出口结论表不对（rows=${shape.rows} kinds=${JSON.stringify(shape.kinds)}）`)
      // 顶层模块常常"只有例化"：这时全判 unknown 是**对的**，但必须给出明确原因
      // （"由子模块 u_xxx 驱动"），不许只剩一句含糊的"没找到驱动"。
      const explained = shape.notes.length > 0 && shape.notes.every(n => n.includes('子模块') || n.includes('未支持的写法') || n.includes('黑盒'))
      shape.kinds.some(k => k === 'comb' || k === 'reg' || k === 'cdc' || k === 'const') || explained
        ? ok(`出口结论要么能定性、要么给出了明确原因（${shape.kinds.join('/')}；原因示例：${(shape.notes[0] || '').slice(0, 46)}）`)
        : bad(`出口全判未知且没有明确原因：${JSON.stringify(shape.notes).slice(0, 160)}`)
      shape.disclaimer.includes('不是仿真') && shape.disclaimer.includes('静态推导')
        ? ok('浮层顶部有诚实边界：「静态推导…不是仿真」')
        : bad(`诚实边界文案缺失/不完整（${shape.disclaimer.slice(0, 80)}）`)
      shape.matrix > 0 ? ok('「入口 → 出口 级数」矩阵有内容') : bad('级数矩阵是空的')

      // ③ 多视口：不溢出、宽度夹在视口内、关闭后不留残影
      const vps = [[810, 400], [520, 320], [1440, 900]]
      const problems = []
      for (const [w, h] of vps) {
        await page.setViewportSize({ width: w, height: h })
        await page.waitForTimeout(300)
        const r = await page.evaluate(() => {
          const el = document.querySelector('[data-testid=port-timing-panel]')
          if (!el) return null
          const b = el.getBoundingClientRect()
          return { x: b.x, y: b.y, w: b.width, h: b.height, right: b.right, bottom: b.bottom, vw: window.innerWidth, vh: window.innerHeight }
        })
        if (!r) { problems.push(`${w}×${h}: 浮层不在 DOM`); continue }
        if (r.w < 240 || r.h < 120) problems.push(`${w}×${h}: 尺寸塌陷 ${Math.round(r.w)}×${Math.round(r.h)}`)
        else if (r.x < -1 || r.y < -1 || r.right > r.vw + 1 || r.bottom > r.vh + 1) {
          problems.push(`${w}×${h}: 溢出视野 ${JSON.stringify(r)}`)
        }
      }
      problems.length === 0
        ? ok(`浮层在 ${vps.map(v => v.join('×')).join('、')} 都不塌陷、不出视野、不横向撑破`)
        : bad(`浮层在多视口下有问题：${problems.join('；')}`)
      await page.setViewportSize({ width: 1400, height: 900 })
      await page.waitForTimeout(200)
      await page.click('[data-testid=port-timing-close]')
      await page.waitForTimeout(400)
      !(await page.$('[data-testid=port-timing-panel]'))
        ? ok('点「关闭」浮层消失（不留残影）')
        : bad('关闭后浮层还在')
    } catch (e) {
      bad(`RT-N37 执行异常：${e.message}`, '检查端口时序浮层')
    }
  }

  console.log('\n== RT-N37b 接口时序：valid 拉高=数据有效 / valid 拉低=数据无效（两个时刻都要在图上） ==')
  // 用一个**专门的夹具工程**（有 i_valid / i_data / o_valid / o_data）保证确定性：
  // 真实工程的顶层不一定有 valid，而这条是用户明确要求的语义，必须有断言钉住。
  {
    const tmpHs = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-handshake-'))
    try {
      // 夹具照抄真机 ep_act_ingress 的写法：**同步复位** + `if (~i_rstn)`（波浪号）+ 后面一段
      // 只有 $error 的 `if (i_rstn)` 守护块（旧实现会被它覆盖成"高有效" → 画成由高到低）
      fs.writeFileSync(path.join(tmpHs, 'dut.sv'), [
        'module dut (input wire clk, input wire i_rstn, input wire i_valid, input wire [7:0] i_data,',
        '            output wire o_valid, output wire [7:0] o_data);',
        '  reg v1, v2; reg [7:0] d1;',
        '  always @(posedge clk) begin',
        '    if (~i_rstn) begin v1 <= 1\'b0; d1 <= 8\'h0; end',
        '    else         begin v1 <= i_valid; d1 <= i_data; end',
        '  end',
        '  always @(posedge clk) v2 <= v1;',
        '  assign o_valid = v2;',
        '  assign o_data = d1;',
        '`ifndef SYNTHESIS',
        '  always @(posedge clk) begin',
        '    if (i_rstn) begin',
        '      if (i_valid && i_data == 8\'hFF) $error("dut: bad");',
        '    end',
        '  end',
        '`endif',
        'endmodule',
        '',
      ].join('\n'))
      await loadProject(tmpHs, 2200)
      const opened = await (async () => {
        const clicked = await page.evaluate(() => {
          const btn = Array.from(document.querySelectorAll('.diagram-svg text'))
            .find(t => (t.textContent || '').trim() === 'i')?.closest('g')
          if (!btn) return false
          btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
          return true
        })
        await page.waitForTimeout(700)
        return clicked && !!(await page.$('.module-detail-panel'))
      })()
      opened ? ok('夹具工程打开模块详情') : bad('夹具工程点不开模块详情')
      await page.click('[data-testid=port-timing-open]')
      await page.waitForSelector('[data-testid=port-timing-panel]', { timeout: 10000 })
      await page.waitForTimeout(600)
      const hs = await page.evaluate(() => {
        const g = (id, port) => {
          const sel = port ? `[data-testid=${id}][data-port=${port}]` : `[data-testid=${id}]`
          const el = document.querySelector(sel)
          return el ? { cycle: Number(el.getAttribute('data-cycle')) } : null
        }
        const track = (n) => {
          const el = document.querySelector(`[data-testid=port-timing-track-${n}]`)
          return el ? { changes: el.getAttribute('data-changes'), window: el.getAttribute('data-window') } : null
        }
        return {
          riseIn: g('port-timing-marker-valid-rise-input'),
          fallIn: g('port-timing-marker-valid-fall-input'),
          riseOut: g('port-timing-marker-valid-rise-output', 'o_valid'),
          fallOut: g('port-timing-marker-valid-fall-output', 'o_valid'),
          riseOutData: g('port-timing-marker-valid-rise-output', 'o_data'),
          fallOutData: g('port-timing-marker-valid-fall-output', 'o_data'),
          vIn: track('i_valid'), dIn: track('i_data'),
          vOut: track('o_valid'), dOut: track('o_data'),
          legend: (document.querySelector('[data-testid=port-timing-valid-legend]')?.textContent || '').trim(),
          outWindowText: (document.querySelector('[data-testid=port-timing-out-window]')?.textContent || ''),
        }
      })
      // 用户口径的列布局：1 列空闲 → 拉高 → 3 列 → 「……」→ 3 列 → 拉低 → 1 列空闲
      const RISE = 1, FALL = 9          // 夹具最慢出口 2 拍 → 前段自动取 max(3, 2+1)=3 列；gapCol=5、fallCol=9
      hs.vIn?.changes === `${RISE},${FALL}`
        ? ok(`入口 valid 画成高电平窗口（拉高第 ${RISE} 列 → 拉低第 ${FALL} 列；含省略号段）`)
        : bad(`入口 valid 的窗口不对：${JSON.stringify(hs.vIn)}`)
      hs.dIn?.window === `${RISE},${FALL}`
        ? ok('入口 data 用同一个有效窗口（窗口内=有效数据）')
        : bad(`入口 data 窗口不对：${JSON.stringify(hs.dIn)}`)
      hs.vOut?.changes === `${RISE + 2},${FALL + 2}`
        ? ok(`出口 valid 的两个沿各后移 2 列（拉高第 3 列 → 拉低第 11 列）`)
        : bad(`出口 valid 的窗口不对：${JSON.stringify(hs.vOut)}`)
      hs.dOut?.changes === `${RISE + 1},${FALL + 1}`
        ? ok('出口 data 的两沿后移它自己的 1 列（2 → 10）')
        : bad(`出口 data 的窗口不对：${JSON.stringify(hs.dOut)}`)
      hs.riseIn && hs.fallIn && hs.riseIn.cycle === RISE && hs.fallIn.cycle === FALL
        ? ok(`入口侧有"valid 拉高→数据有效"（第 ${RISE} 列）与"valid 拉低→数据无效"（第 ${FALL} 列）两个时刻`)
        : bad(`入口侧两个时刻不全：${JSON.stringify([hs.riseIn, hs.fallIn])}`)
      hs.riseOut && hs.fallOut && hs.riseOut.cycle === RISE + 2 && hs.fallOut.cycle === FALL + 2
        ? ok('出口侧同样有两个时刻（o_valid：3 列拉高、11 列拉低），且都晚于入口')
        : bad(`出口侧两个时刻不全：${JSON.stringify([hs.riseOut, hs.fallOut])}`)
      hs.riseOutData && hs.fallOutData && hs.riseOutData.cycle === RISE + 1 && hs.fallOutData.cycle === FALL + 1
        ? ok('不同出口各按自己的列数后移（o_data 1 列 → 2/10 列，与 o_valid 的 3/11 列错开）')
        : bad(`出口标记没有按端口区分：${JSON.stringify([hs.riseOutData, hs.fallOutData])}`)
      // 用户报的遮挡问题：① 左侧信号名不许压到波形上；② 轴标签与标记标签不许互相压住
      const geo = await page.evaluate(() => {
        const svg = document.querySelector('[data-testid=port-timing-svg-in]')
        if (!svg) return null
        const x0 = Number(svg.getAttribute('data-wave-x0'))
        const labelRight = Math.max(...Array.from(svg.querySelectorAll('text'))
          .filter(t => Number(t.getAttribute('x')) === 10)
          .map(t => t.getBoundingClientRect().right))
        const axis = Array.from(svg.querySelectorAll('text')).filter(t => Number(t.getAttribute('y')) === 14)
        const marks = Array.from(svg.querySelectorAll('[data-testid^=port-timing-marker-] text'))
        const svgLeft = svg.getBoundingClientRect().left
        return {
          x0,
          labelRight: Math.round(labelRight - svgLeft),
          axisBottom: axis.length ? Math.max(...axis.map(t => t.getBoundingClientRect().bottom)) : 0,
          markTop: marks.length ? Math.min(...marks.map(t => t.getBoundingClientRect().top)) : 0,
          gaps: document.querySelectorAll('[data-testid=port-timing-gap]').length,
        }
      })
      geo && geo.labelRight <= geo.x0 - 2
        ? ok(`左侧信号名不压波形（名字右边界 ${geo.labelRight} ≤ 波形起点 ${geo.x0} - 2）`)
        : bad(`左侧信号名压到了波形上：${JSON.stringify(geo)}`)
      geo && geo.markTop >= geo.axisBottom - 0.5
        ? ok(`轴标签与标记标签不重叠（轴底 ${Math.round(geo.axisBottom)} ≤ 标记顶 ${Math.round(geo.markTop)}）`)
        : bad(`轴标签与标记标签重叠：${JSON.stringify(geo)}`)
      geo && geo.gaps === 2
        ? ok('上下两窗各画了一列省略号（断线 + 「……」），两窗位置一致')
        : bad(`省略号列数量不对（两窗应各一列）：${JSON.stringify(geo)}`)

      // 复位画错（用户报的"过了一拍又低又高"）：根因是同一个轨道画了两条线。
      // 这里直接查 DOM：每条轨道组里最多一条 <path>，复位恰好一条且是"一沿到底"（3 段 L）。
      const lines = await page.evaluate(() => {
        const win = document.querySelector('[data-testid=port-timing-in-window]')
        const groups = Array.from(win?.querySelectorAll('[data-testid^=port-timing-track-]') ?? [])
        const info = groups.map(g => ({
          name: (g.getAttribute('data-testid') || '').replace('port-timing-track-', ''),
          shape: g.getAttribute('data-shape'),
          activeLow: g.getAttribute('data-active-low'),
          changes: g.getAttribute('data-changes'),
          paths: g.querySelectorAll('path').length,
          segments: Array.from(g.querySelectorAll('path')).map(p => (p.getAttribute('d') || '').split('L').length - 1),
        }))
        return info
      })
      const multi = lines.filter(l => l.paths > 1)
      multi.length === 0
        ? ok(`每条轨道最多画一条线（${lines.length} 条轨道都没出现"同一时刻又低又高"）`)
        : bad(`有轨道被画了多条线：${JSON.stringify(multi)}`)
      const rst = lines.find(l => l.name === 'i_rstn')
      rst && rst.shape === 'level' && rst.activeLow === 'true' && rst.paths === 1 && rst.changes.split(',').length === 1
        ? ok(`复位 i_rstn：电平形状 + **低有效** + 只有一个释放沿（changes=${rst.changes}），释放后一直保持高`)
        : bad(`复位轨道不对（i_rstn 应判低有效）：${JSON.stringify(rst)}`)
      rst && rst.segments[0] === 3
        ? ok('复位的线是"起点电平 → 一个沿 → 之后一直保持"（3 段），没有多余的回落段')
        : bad(`复位的线段数不对：${JSON.stringify(rst?.segments)}`)
      // 用户 2026-10-12 的原话：n 结尾 = 低有效，**应该是由低到高**
      const rstGeom = await page.evaluate(() => {
        const g = document.querySelector('[data-testid=port-timing-track-i_rstn]')
        const d = g?.querySelector('path')?.getAttribute('d') || ''
        const nums = d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) || []
        return { d, startY: nums[1], endY: nums[nums.length - 1] }
      })
      rstGeom.startY > rstGeom.endY
        ? ok(`复位是**由低到高**（起点 y=${rstGeom.startY} 在下、终点 y=${rstGeom.endY} 在上），与"n 结尾 = 低有效"一致`)
        : bad(`复位画反了（起点 y=${rstGeom.startY}、终点 y=${rstGeom.endY}；应为起点更低）`)
      hs.legend.includes('数据有效') && hs.legend.includes('数据无效')
        && hs.legend.includes('省略号') && hs.legend.includes('T-3')
        ? ok('图例写清 valid/数据有效语义 + 省略号含义（含 T-3 相对计数口径）')
        : bad(`图例不对（缺 数据有效/数据无效/省略号/T-3 之一）：${hs.legend.slice(0, 160)}`)
      hs.outWindowText.includes('无效')
        ? ok('出口窗里画出了"无效（x）"时刻（数据无效段有标注）')
        : bad('出口窗里没有"无效"标注（数据无效时刻没体现）')
      await page.click('[data-testid=port-timing-close]')
      await page.waitForTimeout(300)
    } catch (e) {
      bad(`RT-N37b 执行异常：${e.message}`, '检查 valid/数据有效语义')
    }
    try { fs.rmSync(tmpHs, { recursive: true, force: true }) } catch { /* ignore */ }
    try { await loadProject(PROJECT, 2000) } catch { /* ignore */ }
  }

  console.log('\n== RT-N40 覆盖率（P1 只读 LCOV）：自动载入 / 汇总 / 按文件与模块 / 未覆盖行跳转 / 热图 / 无数据如实说 ==')
  {
    const tmpCov = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-cov-'))
    const tmpCovEmpty = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-covnone-'))
    try {
      // 夹具：dut.sv（10 行）+ 真机 verilator 输出形态的 LCOV（含未覆盖行、含宏集合元信息）
      fs.writeFileSync(path.join(tmpCov, 'dut.sv'), [
        'module dut (input wire clk, input wire rst_n, input wire i_vld,',
        '            input wire [7:0] i_d, output wire o_vld, output wire [7:0] o_d);',
        '  reg [7:0] acc;',
        '  always @(posedge clk) begin',
        '    if (!rst_n) acc <= 8\'h0;',
        '    else if (i_vld) acc <= acc + i_d;',
        '  end',
        '  assign o_d = acc;',
        '  assign o_vld = i_vld;',
        'endmodule',
        '',
      ].join('\n'))
      fs.mkdirSync(path.join(tmpCov, '.rtlcockpit', 'coverage'), { recursive: true })
      fs.writeFileSync(path.join(tmpCov, '.rtlcockpit', 'coverage', 'lcov.info'), [
        'TN:verilator_coverage',
        '# rtlcockpit-meta: {"tool":"verilator 5.052","tb":"tb.sv","collectedAt":"2026-10-21T08:10","defines":{"SYNTHESIS":"1"}}',
        'SF:dut.sv',
        'DA:1,26', 'DA:2,26', 'DA:3,7', 'DA:4,26', 'DA:5,3',
        'DA:6,20', 'DA:7,19', 'DA:8,20', 'DA:9,0', 'DA:10,0',
        'BRDA:1,0,o_vld:0->1,1', 'BRDA:1,0,o_vld:1->0,0',
        'end_of_record',
        '',
      ].join('\n'))
      // 另一个工程：没有覆盖率数据
      fs.writeFileSync(path.join(tmpCovEmpty, 'dut.sv'), 'module dut (input wire a, output wire y);\n  assign y = a;\nendmodule\n')

      await page.setViewportSize({ width: 1400, height: 900 })
      await loadProject(tmpCov, 2600)
      // 打开 dut.sv（覆盖率热图要在活动文件上才看得到）
      await page.evaluate(() => {
        const row = Array.from(document.querySelectorAll('.explorer-row.file'))
          .find(r => (r.querySelector('.explorer-name')?.textContent || '').includes('dut.sv'))
        row?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      })
      await page.waitForTimeout(1500)

      // ① 懒加载：**打开面板之前**按钮上是"—"（还没查过数据，不假装知道）
      const btnBefore = await page.evaluate(() => (document.querySelector('[data-testid=coverage-open]')?.textContent || '').trim())
      btnBefore.includes('覆盖率') && btnBefore.includes('—')
        ? ok(`打开面板前按钮显示"—"（还没查数据，不假装知道）：「${btnBefore}」`)
        : bad(`打开前的按钮状态不对：${btnBefore}`)

      // ③ 面板：打开时才去查 → 汇总 / 元信息 / 宏集合警告 / 按文件
      await page.click('[data-testid=coverage-open]')
      await page.waitForSelector('[data-testid=coverage-panel]', { timeout: 5000 })
      // 面板打开时才去查数据（懒加载）→ 必须**等数据到位**再断言（固定 sleep 会偶发抢跑）
      await page.waitForSelector('[data-testid=coverage-totals]', { timeout: 10000 })
      const panel = await page.evaluate(() => ({
        totals: (document.querySelector('[data-testid=coverage-totals]')?.textContent || '').replace(/\s+/g, ' ').trim(),
        meta: (document.querySelector('[data-testid=coverage-meta]')?.textContent || '').trim(),
        warn: (document.querySelector('[data-testid=coverage-defines-warn]')?.textContent || '').trim(),
        source: (document.querySelector('[data-testid=coverage-source]')?.textContent || '').trim(),
        files: document.querySelectorAll('[data-testid^="coverage-file-"]').length,
      }))
      panel.totals.includes('8/10') && panel.totals.includes('80%') && panel.totals.includes('2 行')
        ? ok(`汇总正确（「${panel.totals}」）`)
        : bad(`汇总不对：${JSON.stringify(panel)}`)
      panel.meta.includes('verilator 5.052') && panel.meta.includes('tb.sv')
        ? ok(`显示数据来源（工具/版本/TB/采集时间：「${panel.meta}」）`)
        : bad(`没有显示来源信息：${panel.meta}`)
      panel.warn.includes('宏集合不一致') && panel.warn.includes('SYNTHESIS')
        ? ok(`宏集合不一致时明确警告（不硬套行号：「${panel.warn.slice(0, 60)}」）`)
        : bad(`宏集合警告不对：${panel.warn}`)
      panel.files >= 1 && panel.source.includes('lcov.info')
        ? ok(`按文件列表有内容、并写明来源路径（${panel.source}）`)
        : bad(`按文件列表或来源不对：${JSON.stringify(panel)}`)
      const btnAfter = await page.evaluate(() => (document.querySelector('[data-testid=coverage-open]')?.textContent || '').trim())
      btnAfter.includes('80%')
        ? ok(`载入成功后按钮显示覆盖率（「${btnAfter}」）`)
        : bad(`按钮上的覆盖率没更新：${btnAfter}`)
      // 关闭面板，回到编辑器验热图（必须真点 + 等遮罩消失，否则后面点按钮会被遮罩挡住）
      await page.click('[data-testid=coverage-close]')
      await page.waitForSelector('[data-testid=coverage-panel]', { state: 'detached', timeout: 5000 })
      await page.waitForTimeout(300)
      await page.evaluate(() => {
        const ed = document.querySelector('.editor-host')
        ed?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      })
      await page.keyboard.press('Control+g'); await page.waitForTimeout(300)
      await page.keyboard.type('9'); await page.keyboard.press('Enter'); await page.keyboard.press('Escape')
      await page.waitForTimeout(900)
      const heat2 = await page.evaluate(() => ({
        hit: document.querySelectorAll('.rtl-cov-hit').length,
        miss: document.querySelectorAll('.rtl-cov-miss').length,
      }))
      heat2.hit > 0 && heat2.miss > 0
        ? ok(`编辑器热图（载入后）：命中 ${heat2.hit} 行绿、未命中 ${heat2.miss} 行红`)
        : bad(`载入后热图仍没画出来：${JSON.stringify(heat2)}`)
      await page.click('[data-testid=coverage-open]')
      await page.waitForSelector('[data-testid=coverage-panel]', { timeout: 5000 })
      await page.waitForSelector('[data-testid=coverage-totals]', { timeout: 10000 })

      // ④ 按模块：应出现 dut（用模块行范围聚合）
      await page.click('[data-testid=coverage-tab-modules]')
      await page.waitForTimeout(400)
      const mods = await page.evaluate(() => Array.from(
        document.querySelectorAll('[data-testid^="coverage-module-"]')).map(e => (e.textContent || '').replace(/\s+/g, ' ').trim()))
      mods.some(t => t.startsWith('dut'))
        ? ok(`按模块汇总有 dut（「${mods[0]}」）`)
        : bad(`按模块汇总没有 dut：${JSON.stringify(mods)}`)

      // ⑤ 未覆盖行：点一行 → 编辑器跳到该文件该行
      await page.click('[data-testid=coverage-tab-missed]')
      await page.waitForTimeout(400)
      const missedRows = await page.evaluate(() => Array.from(
        document.querySelectorAll('[data-testid^="coverage-missed-"]')).map(e => e.getAttribute('data-testid')))
      const rowClicked = await page.evaluate(() => {
        const r = document.querySelector('[data-testid^="coverage-missed-"]')
        r?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        return (r?.getAttribute('data-testid') || '')
      })
      await page.waitForTimeout(1200)
      const afterJump = await page.evaluate(() => ({
        file: (document.querySelector('[data-testid=file-current]')?.textContent || '').trim(),
        lines: Array.from(document.querySelectorAll('.view-lines .view-line'))
          .map(l => (l.textContent || '').replace(/\u00a0/g, ' ').trim()),
      }))
      missedRows.length >= 2 && afterJump.file.includes('dut.sv')
        ? ok(`未覆盖行清单 ${missedRows.length} 条，点一条回到 dut.sv（${rowClicked}）`)
        : bad(`未覆盖行跳转不对：${JSON.stringify({ missedRows, afterJump: afterJump.file })}`)
      afterJump.lines.some(l => l.includes('assign o_vld = i_vld'))
        ? ok('跳转后定位到未覆盖行附近（视野里能看到该行）')
        : bad(`跳转落点不在未覆盖行：${JSON.stringify(afterJump.lines.slice(0, 5))}`)

      // ⑥ 路径输入：预填约定路径 + 按路径读取（**这是"系统对话框隐藏 .rtlcockpit 目录"的绕道**）
      //    注意：输入框在面板里，必须在面板**打开时**读取
      const pathUi = await page.evaluate(() => {
        const inp = document.querySelector('[data-testid=coverage-path-input]')
        return {
          hasInput: !!inp,
          prefilled: (inp && 'value' in inp) ? String(inp.value) : '',
          hasLoadBtn: !!document.querySelector('[data-testid=coverage-path-load]'),
          hasFileInput: !!document.querySelector('[data-testid=coverage-file-input]'),
        }
      })
      pathUi.hasInput && pathUi.hasLoadBtn && pathUi.hasFileInput
        && pathUi.prefilled.includes('.rtlcockpit/coverage/lcov.info')
        ? ok(`路径框已预填约定路径（${pathUi.prefilled}）并可一键「读取」；「选文件」保留为兜底`)
        : bad(`路径输入不对：${JSON.stringify(pathUi)}`)
      // 用"任意绝对路径"读取（模拟用户把覆盖率放在别处）：改成另一个工程的 .info 再点读取
      await page.click('[data-testid=coverage-close]')
      await page.waitForSelector('[data-testid=coverage-panel]', { state: 'detached', timeout: 5000 })
      await loadProject(tmpCovEmpty, 2200)
      await page.click('[data-testid=coverage-open]')
      await page.waitForSelector('[data-testid=coverage-empty]', { timeout: 8000 })
      const otherPath = path.join(tmpCov, '.rtlcockpit', 'coverage', 'lcov.info')
      await page.fill('[data-testid=coverage-path-input]', otherPath)
      await page.click('[data-testid=coverage-path-load]')
      await page.waitForSelector('[data-testid=coverage-totals]', { timeout: 10000 })
      const byPath = await page.evaluate(() => ({
        totals: (document.querySelector('[data-testid=coverage-totals]')?.textContent || '').replace(/\s+/g, ' ').trim(),
        src: (document.querySelector('[data-testid=coverage-source]')?.textContent || '').trim(),
      }))
      byPath.totals.includes('8/10') && byPath.src.includes('lcov.info')
        ? ok(`按**路径**直接读取成功（不用文件对话框，也就不会被隐藏目录挡住：「${byPath.src}」）`)
        : bad(`按路径读取失败：${JSON.stringify(byPath)}`)
      await page.click('[data-testid=coverage-close]')
      await page.waitForSelector('[data-testid=coverage-panel]', { state: 'detached', timeout: 5000 })

      // ⑦ 无数据工程：如实说"还没有"，**不显示 0%**
      await page.evaluate(() => document.querySelector('[data-testid=coverage-close]')?.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true })))
      await loadProject(tmpCovEmpty, 2200)
      const btn2 = await page.evaluate(() => (document.querySelector('[data-testid=coverage-open]')?.textContent || '').trim())
      await page.click('[data-testid=coverage-open]')
      await page.waitForTimeout(600)
      const emptyUi = await page.evaluate(() => ({
        empty: !!document.querySelector('[data-testid=coverage-empty]'),
        text: (document.querySelector('[data-testid=coverage-empty]')?.textContent || '').replace(/\s+/g, ' ').trim(),
        totals: !!document.querySelector('[data-testid=coverage-totals]'),
      }))
      emptyUi.empty && !emptyUi.totals && !btn2.includes('0%')
        ? ok(`没有数据时如实说"还没有覆盖率数据"，按钮显示「${btn2}」而不是 0%（并按说明提示怎么生成）`)
        : bad(`无数据状态不对：${JSON.stringify({ btn2, emptyUi }).slice(0, 240)}`)
      await page.click('[data-testid=coverage-close]')
      await page.waitForSelector('[data-testid=coverage-panel]', { state: 'detached', timeout: 5000 }).catch(() => {})
    } catch (e) {
      bad(`RT-N40 执行异常：${e.message}`, '检查覆盖率自动载入/解析/热图/跳转/无数据态')
    }
    try { fs.rmSync(tmpCov, { recursive: true, force: true }) } catch { /* ignore */ }
    try { fs.rmSync(tmpCovEmpty, { recursive: true, force: true }) } catch { /* ignore */ }
    try { await loadProject(PROJECT, 2000) } catch { /* ignore */ }
  }

  console.log('\n== RT-N42 状态机：按钮→大窗口；左图右表；点状态闪光 / 点列表高亮（R54/R59/R60） ==')
  {
    const tmpFsm = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-fsm-'))
    try {
      fs.writeFileSync(path.join(tmpFsm, 'fsm_dut.sv'), [
        'module fsm_dut (input wire clk, input wire rst_n, input wire i_go, input wire i_done,',
        '               input wire [7:0] i_d, output wire o_busy);',
        '  typedef enum {', '    S_IDLE,', '    S_REQ,', '    S_WAIT,', '    S_DONE,', '    S_ERR,',
        '  } t_state;',
        '  t_state state;', '  logic busy;',
        '  always @(posedge clk) begin',
        "    if (!rst_n) begin state <= S_IDLE; busy <= 1'b0; end",
        '    else case (state)',
        '      S_IDLE: begin', '        if (i_go) state <= S_REQ;', '      end',
        '      S_REQ: begin', "        busy <= 1'b1;", '        state <= S_WAIT;', '      end',
        '      S_WAIT: begin', '        if (i_done) state <= S_DONE;', '        else if (i_d[0]) state <= S_ERR;', '      end',
        '      S_DONE: begin', "        busy <= 1'b0;", '        state <= S_IDLE;', '      end',
        '    endcase', '  end', '  assign o_busy = busy;', 'endmodule', '',
      ].join('\n'))
      fs.writeFileSync(path.join(tmpFsm, 'top.sv'), [
        'module top (input wire clk, input wire rst_n, input wire i_go, input wire i_done,',
        '            input wire [7:0] i_d, output wire o_busy);',
        '  fsm_dut u_fsm (.clk(clk), .rst_n(rst_n), .i_go(i_go), .i_done(i_done), .i_d(i_d), .o_busy(o_busy));',
        'endmodule', '',
      ].join('\n'))
      await page.setViewportSize({ width: 1500, height: 940 })
      await loadProject(tmpFsm, 2400)
      let opened = await page.evaluate(openInstanceDetail, 'u_fsm')
      if (opened === 'expanded') { await page.waitForTimeout(700); opened = await page.evaluate(openInstanceDetail, 'u_fsm') }
      await page.waitForTimeout(800)
      const hasPanel = await page.evaluate(() => !!document.querySelector('.module-detail-panel'))
      hasPanel ? ok(`打开了 fsm_dut 的模块详情（${opened}）`) : bad(`模块详情没打开：${opened}`)

      const pickBusy = async () => {
        const has = await page.evaluate(() => !!document.querySelector('[data-testid=fsm-open]'))
        if (has) return
        await page.evaluate(() => {
          const chip = Array.from(document.querySelectorAll('.signal-chip')).find(c => (c.textContent || '').trim() === 'busy')
          chip?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        })
        await page.waitForTimeout(700)
      }
      await pickBusy()

      // ① 流向窗里只有按钮
      const entry = await page.evaluate(() => ({
        hasBtn: !!document.querySelector('[data-testid=fsm-open]'),
        label: (document.querySelector('[data-testid=fsm-open]')?.textContent || '').trim(),
        inline: !!document.querySelector('.signal-flow-body [data-testid=fsm-diagram]'),
      }))
      entry.hasBtn && entry.label.includes('状态') && !entry.inline
        ? ok(`流向窗里是按钮（「${entry.label}」），不内嵌图（R59）`)
        : bad(`入口不对：${JSON.stringify(entry)}`)

      // ② 打开大窗口
      await page.click('[data-testid=fsm-open]')
      await page.waitForSelector('[data-testid=fsm-overlay]', { timeout: 5000 })
      await page.waitForTimeout(500)
      const modal = await page.evaluate(() => {
        const ov = document.querySelector('[data-testid=fsm-overlay]')
        const box = document.querySelector('.fsm-modal')?.getBoundingClientRect()
        if (!ov || !box) return { ok: false }
        return {
          ok: true,
          coversW: ov.getBoundingClientRect().width >= window.innerWidth - 1,
          coversH: ov.getBoundingClientRect().height >= window.innerHeight - 1,
          w: Math.round(box.width), h: Math.round(box.height),
        }
      })
      modal.ok && modal.coversW && modal.coversH
        ? ok(`大窗口铺满视口（${modal.w}×${modal.h}）并置顶`)
        : bad(`大窗口没有铺满：${JSON.stringify(modal)}`)

      // ③ 左图右表：图里无虚线、无条件文字；右侧 6 行
      const split = await page.evaluate(() => {
        const ov = document.querySelector('[data-testid=fsm-overlay]')
        const svg = ov?.querySelector('[data-testid=fsm-diagram]')
        if (!ov || !svg) return { ok: false }
        const paths = Array.from(svg.querySelectorAll('.fsm-path'))
        const rows = Array.from(ov.querySelectorAll('[data-testid^=fsm-row-]'))
        return {
          ok: true,
          states: svg.querySelectorAll('.fsm-state rect').length,
          paths: paths.length, rows: rows.length,
          leads: svg.querySelectorAll('.fsm-lead').length,
          arrows: Array.from(svg.querySelectorAll('text')).map(t => (t.textContent || '').trim()).filter(t => t.includes('→')).length,
          oneArrow: paths.every(p => !!p.getAttribute('marker-end')),
        }
      })
      split.ok && split.states === 5 && split.paths === 5 && split.rows === 5
        ? ok(`左图右表：${split.states} 状态 / ${split.paths} 条边 / ${split.rows} 行跳转列表`)
        : bad(`结构不对：${JSON.stringify(split).slice(0, 200)}`)
      split.ok && split.leads === 0
        ? ok('图与右侧列表之间**没有虚线**（要求 ①）')
        : bad(`还有 ${split.leads} 条虚线`)
      split.ok && split.arrows === 0
        ? ok('条件文字都在右侧列表里（图上只剩状态名）')
        : bad(`图上还有条件文字：${split.arrows}`)
      split.ok && split.oneArrow
        ? ok('每条边只有一个方向（每个 path 一个箭头）')
        : bad('有边没有箭头')

      // ④ 点状态 → 出边闪光（要求 ②）
      await page.evaluate(() => {
        document.querySelector('[data-testid=fsm-overlay] [data-testid=fsm-state-S_WAIT]')
          ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      })
      await page.waitForTimeout(350)
      const flashed = await page.evaluate(() => {
        const svg = document.querySelector('[data-testid=fsm-overlay] [data-testid=fsm-diagram]')
        const flash = Array.from(svg.querySelectorAll('.fsm-path.flash'))
        return {
          count: flash.length,
          allFromWait: flash.every(p => (p.getAttribute('data-testid') || '').startsWith('fsm-edge-S_WAIT-')),
          anim: flash[0] ? getComputedStyle(flash[0]).animationName : '',
          origin: svg.querySelector('.fsm-state.flash-origin')?.getAttribute('data-testid'),
          rowFlash: document.querySelectorAll('[data-testid=fsm-overlay] .fsm-row.flash').length,
        }
      })
      flashed.count === 2 && flashed.allFromWait
        ? ok(`点 S_WAIT → 它的 2 条出边闪光（且都从 S_WAIT 出发）`)
        : bad(`闪光不对：${JSON.stringify(flashed)}`)
      flashed.anim && flashed.anim !== 'none'
        ? ok(`闪光有动画（${flashed.anim}）`)
        : bad(`没有动画：${flashed.anim}`)
      flashed.origin === 'fsm-state-S_WAIT' && flashed.rowFlash === 2
        ? ok('起点状态与右侧对应两行也一起高亮（同步）')
        : bad(`同步高亮不对：${JSON.stringify(flashed)}`)

      // ⑤ 点右侧列表 → 左侧状态与连线亮起（要求 ③）
      await page.click('[data-testid=fsm-row-1]')
      await page.waitForTimeout(350)
      const lit = await page.evaluate(() => {
        const ov = document.querySelector('[data-testid=fsm-overlay]')
        const svg = ov.querySelector('[data-testid=fsm-diagram]')
        const litPaths = Array.from(svg.querySelectorAll('.fsm-path.lit'))
        const flashPaths = Array.from(svg.querySelectorAll('.fsm-path.flash'))
        const litPath = litPaths[0]
        return {
          rowLit: ov.querySelector('[data-testid=fsm-row-1]')?.classList.contains('lit'),
          edgeCount: litPaths.length,
          edgeIndex: litPath?.getAttribute('data-edge-index'),
          states: Array.from(svg.querySelectorAll('.fsm-state.lit-orange')).map(g => g.getAttribute('data-testid')).sort(),
          orangeStates: svg.querySelectorAll('.fsm-state.lit-orange').length,
          flashCount: flashPaths.length,
          flashIsSame: !!litPath && !!flashPaths[0] && flashPaths[0] === litPath,
          flashAnim: flashPaths[0] ? getComputedStyle(flashPaths[0]).animationName : '',
        }
      })
      // R61：点列表 → 该边**橙色闪烁**（与点状态一致），只有这一条闪
      lit.rowLit && lit.edgeCount === 1 && lit.edgeIndex === '1'
        ? ok(`点列表第 2 行 → 左侧对应边亮起（0 基 #${lit.edgeIndex}，只亮一条）`)
        : bad(`边高亮不对：${JSON.stringify(lit)}`)
      lit.flashCount === 1 && lit.flashIsSame === true
        ? ok('该边同时**橙色闪烁**（与点状态同一种闪光，且只有它一条）')
        : bad(`闪烁不对：${JSON.stringify({ n: lit.flashCount, same: lit.flashIsSame })}`)
      lit.flashAnim && lit.flashAnim !== 'none'
        ? ok(`闪烁有动画（${lit.flashAnim}）`)
        : bad(`没有动画：${lit.flashAnim}`)
      lit.states.length === 2
        ? ok(`该行两端状态也橙色亮起（${lit.states.map(x => String(x).replace('fsm-state-', '')).join(' / ')}）`)
        : bad(`状态高亮不对：${JSON.stringify(lit.states)}`)
      lit.orangeStates === 2
        ? ok('两端状态用的是橙色高亮（与走线闪光同色）')
        : bad(`状态高亮颜色不对：${lit.orangeStates}`)

      // ④b 分层布局（R62）：状态单列排布；横向段 y 两两不同
      const layered = await page.evaluate(() => {
        const svg = document.querySelector('[data-testid=fsm-overlay] [data-testid=fsm-diagram]')
        const boxes = Array.from(svg.querySelectorAll('.fsm-state rect')).map(r => r.getBoundingClientRect())
        const xs = boxes.map(b => Math.round(b.left))
        const ys = boxes.map(b => Math.round(b.top))
        const paths = Array.from(svg.querySelectorAll('.fsm-path'))
        const horiz = []
        for (const p of paths) {
          const n = (p.getAttribute('d') || '').match(/-?\d+(\.\d+)?/g)?.map(Number) ?? []
          // d = "M x1 y1 L x1 y2 L x2 y2 L x2 y3"：第 3、4 个点是横向段
          if (n.length >= 8 && Math.round(n[3]) === Math.round(n[5]) && Math.abs(n[2] - n[4]) > 2) {
            horiz.push(Math.round(n[3]))
          }
        }
        return { cols: new Set(xs).size, rows: new Set(ys).size, boxes: boxes.length, horiz }
      })
      layered.cols === 1 && layered.rows === layered.boxes
        ? ok(`分层摆放：${layered.boxes} 个状态各占一行、单列（不同状态的横线不会挤在一起）`)
        : bad(`不是分层布局：${JSON.stringify(layered)}`)
      new Set(layered.horiz).size === layered.horiz.length
        ? ok(`横向段也切分开了（${layered.horiz.length} 根横线 y 两两不同）`)
        : bad(`横向段仍有重合：${JSON.stringify(layered.horiz)}`)

      // ④c R63：横向段 y 全局唯一 + 每条线起点贴住源框
      const strokes = await page.evaluate(() => {
        const svg = document.querySelector('[data-testid=fsm-overlay] [data-testid=fsm-diagram]')
        const boxes = Array.from(svg.querySelectorAll('.fsm-state')).map(g => {
          const r = g.querySelector('rect').getBoundingClientRect()
          return { name: (g.getAttribute('data-testid') || '').replace('fsm-state-', ''), ...r.toJSON() }
        })
        const paths = Array.from(svg.querySelectorAll('.fsm-path'))
        const ctm = svg.getScreenCTM()
        const pt = (x, y) => new DOMPoint(x, y).matrixTransform(ctm)
        const horizontals = []
        const farStarts = []
        const startOf = new Map()
        for (const p of paths) {
          const nums = (p.getAttribute('d') || '').match(/-?\d+(\.\d+)?/g)?.map(Number) ?? []
          const pts = []
          for (let i = 0; i + 1 < nums.length; i += 2) pts.push(pt(nums[i], nums[i + 1]))
          if (pts.length < 2) continue
          startOf.set(p, pts[0])
          for (let i = 0; i < pts.length - 1; i++) {
            if (Math.abs(pts[i].y - pts[i + 1].y) < 0.6 && Math.abs(pts[i].x - pts[i + 1].x) > 2) {
              horizontals.push({ y: Math.round(pts[i].y), x1: Math.min(pts[i].x, pts[i + 1].x), x2: Math.max(pts[i].x, pts[i + 1].x) })
            }
          }
        }
        // 起点贴框：离最近的状态框边线不超过 3px
        for (const [p, s] of startOf) {
          const near = boxes.some(b => {
            const onVert = Math.abs(s.x - b.left) <= 3 || Math.abs(s.x - b.right) <= 3
            const onHorz = Math.abs(s.y - b.top) <= 3 || Math.abs(s.y - b.bottom) <= 3
            const insideY = s.y >= b.top - 12 && s.y <= b.bottom + 12
            const insideX = s.x >= b.left - 12 && s.x <= b.right + 12
            return (onHorz && insideX) || (onVert && insideY)
          })
          if (!near) farStarts.push(`${p.getAttribute('data-testid')} @${Math.round(s.x)},${Math.round(s.y)}`)
        }
        return { horizontals, farStarts, paths: paths.length }
      })
      ;(() => {
        const h = strokes.horizontals
        for (let i = 0; i < h.length; i++) {
          for (let j = i + 1; j < h.length; j++) {
            if (h[i].y === h[j].y && Math.min(h[i].x2, h[j].x2) - Math.max(h[i].x1, h[j].x1) > 2) return false
          }
        }
        return true
      })()
        ? ok(`横向箭头线不重叠（${strokes.horizontals.length} 段横线：同 y 的都不在 x 上交叠）`)
        : bad(`横向线仍有重合：${JSON.stringify(strokes.horizontals)}`)
      strokes.farStarts.length === 0
        ? ok(`每条线的起点都贴住状态框边缘（${strokes.paths} 条线，无悬空）`)
        : bad(`有 ${strokes.farStarts.length} 条线起点离框远：${JSON.stringify(strokes.farStarts.slice(0, 3))}`)

      // ④d R65：自环（状态→自己）不能退化成单点箭头
      const selfLoop = await page.evaluate(() => {
        const svg = document.querySelector('[data-testid=fsm-overlay] [data-testid=fsm-diagram]')
        const paths = Array.from(svg.querySelectorAll('.fsm-path'))
        const loops = paths.filter(p => {
          const id = p.getAttribute('data-testid') || ''
          const m = id.match(/^fsm-edge-(.+)-(.+)$/)
          return m && m[1] === m[2]
        })
        return loops.map(p => {
          const n = (p.getAttribute('d') || '').match(/-?\d+(\.\d+)?/g)?.map(Number) ?? []
          const pts = []
          for (let i = 0; i + 1 < n.length; i += 2) pts.push([n[i], n[i + 1]])
          return { testid: p.getAttribute('data-testid'), n: pts.length, first: pts[0], last: pts[pts.length - 1] }
        })
      })
      selfLoop.every(l => l.n >= 5 && Math.hypot(l.first[0] - l.last[0], l.first[1] - l.last[1]) > 20)
        ? ok(`自环都有完整绕行（${selfLoop.length} 条自环，每条 ≥5 个点且首尾分离）`)
        : bad(`自环仍是退化箭头：${JSON.stringify(selfLoop)}`)

      // ④e R69：**全局**重合审计（上下左右一起查，与冒烟同判据）
      const audit = await page.evaluate(() => {
        const svg = document.querySelector('[data-testid=fsm-overlay] [data-testid=fsm-diagram]')
        const paths = Array.from(svg.querySelectorAll('.fsm-path'))
        const segs = []
        paths.forEach((p, ei) => {
          const n = (p.getAttribute('d') || '').match(/-?\d+(\.\d+)?/g)?.map(Number) ?? []
          for (let i = 0; i + 3 < n.length; i += 2) {
            const x1 = n[i], y1 = n[i + 1], x2 = n[i + 2], y2 = n[i + 3]
            if (Math.abs(x1 - x2) < 0.5) segs.push({ e: ei, axis: 'v', at: Math.round(x1), lo: Math.min(y1, y2), hi: Math.max(y1, y2) })
            else if (Math.abs(y1 - y2) < 0.5) segs.push({ e: ei, axis: 'h', at: Math.round(y1), lo: Math.min(x1, x2), hi: Math.max(x1, x2) })
          }
        })
        let bad = 0
        let sample = ''
        for (let i = 0; i < segs.length; i++) {
          for (let j = i + 1; j < segs.length; j++) {
            const A = segs[i], B = segs[j]
            if (A.e === B.e || A.axis !== B.axis) continue
            if (Math.abs(A.at - B.at) >= 2) continue
            const ov = Math.min(A.hi, B.hi) - Math.max(A.lo, B.lo)
            if (ov > 2) { bad++; if (!sample) sample = `${A.axis}=${A.at} ${A.e}×${B.e} ${Math.round(ov)}px` }
          }
        }
        return { segs: segs.length, bad, sample }
      })
      audit.bad === 0
        ? ok(`全局线段审计：上下左右无重合（${audit.segs} 段线，0 对重叠）`)
        : bad(`仍有 ${audit.bad} 对线段重合：${audit.sample}`)

      // ⑤a 走线不重合（R61）：两条边的竖线 x 不许完全相同
      const noOverlap = await page.evaluate(() => {
        const svg = document.querySelector('[data-testid=fsm-overlay] [data-testid=fsm-diagram]')
        const xsOf = (p) => {
          const nums = (p.getAttribute('d') || '').match(/-?\d+(\.\d+)?/g)?.map(Number) ?? []
          // d = "M x1 y1 L x1 y2 L x2 y2 L x2 y3" → 竖向段的 x 是第 1、3、5、7 个数
          return [nums[0], nums[2], nums[4], nums[6]].filter(n => typeof n === 'number').map(n => Math.round(n))
        }
        // 判定"重合"要用**完整路径**：反向边 x 集合可能相同但方向相反，那不是重合
        const ds = Array.from(svg.querySelectorAll('.fsm-path')).map(p => (p.getAttribute('d') || '').trim())
        let dup = null
        for (let i = 0; i < ds.length; i++) {
          for (let j = i + 1; j < ds.length; j++) if (ds[i] === ds[j]) dup = `${i}×${j}`
        }
        // 再查"竖线段完全相同"（同一根竖线被画两遍）
        const verts = Array.from(svg.querySelectorAll('.fsm-path')).map(p => {
          const xs = xsOf(p)
          return xs.join(',')
        })
        return { paths: ds.length, dup, dupVert: new Set(verts).size < verts.length }
      })
      noOverlap.paths >= 5 && noOverlap.dup === null
        ? ok(`走线不重合：${noOverlap.paths} 条边的路径两两不同（没有两条完全贴合）`)
        : bad(`走线仍有完全重合：${JSON.stringify(noOverlap)}`)

      // ⑤b 结构与标记的补充判据（补齐 IN-12 的断言增量）
      const extra = await page.evaluate(() => {
        const ov = document.querySelector('[data-testid=fsm-overlay]')
        const svg = ov.querySelector('[data-testid=fsm-diagram]')
        const list = ov.querySelector('[data-testid=fsm-transitions]')
        const sb = svg.getBoundingClientRect(), lb = list.getBoundingClientRect()
        const rows = Array.from(ov.querySelectorAll('[data-testid^=fsm-row-]'))
        const boxes = Array.from(svg.querySelectorAll('.fsm-state rect')).map(r => r.getBoundingClientRect())
        return {
          leftOfRight: sb.right <= lb.left + 1,
          head: (ov.querySelector('.fsm-modal-head')?.textContent || '').trim(),
          reset: !!ov.querySelector('.fsm-reset-tag'),
          badge: (ov.querySelector('.fsm-badge')?.textContent || '').trim(),
          rowsHaveIdx: rows.every(r => /#\d+/.test(r.textContent || '')),
          rowsHaveArrow: rows.every(r => (r.textContent || '').includes('→')),
          rowsHaveLine: rows.every(r => /L\d+/.test(r.textContent || '')),
          rowsHaveCond: rows.every(r => (r.textContent || '').replace(/\s/g, '').length > 6),
          edgesIndexed: Array.from(svg.querySelectorAll('.fsm-path')).every(p => p.getAttribute('data-edge-index') !== null),
          boxesInsideSvg: boxes.every(b => b.left >= sb.left - 1 && b.right <= sb.right + 1),
        }
      })
      extra.leftOfRight ? ok('图在左、跳转列表在右（左图右表布局）') : bad('左右布局不对')
      extra.head.includes('状态机') ? ok(`大窗口标题含"状态机"（${extra.head.slice(0, 30)}）`) : bad('标题不对')
      extra.reset ? ok('复位状态有"复位"标记') : bad('没有复位标记')
      extra.badge.includes('非仿真') ? ok('仍标注"静态推导 · 非仿真"') : bad('缺少非仿真标注')
      extra.rowsHaveIdx && extra.rowsHaveArrow && extra.rowsHaveLine && extra.rowsHaveCond
        ? ok('每行列表都有 #序号 / → / 条件 / L行号')
        : bad(`列表行信息不全：${JSON.stringify(extra)}`)
      extra.edgesIndexed ? ok('每条边都带 data-edge-index（供列表反查）') : bad('边缺少索引属性')
      extra.boxesInsideSvg ? ok('状态框都在图内（不溢出）') : bad('状态框溢出')

      // 点同一状态两次 → 先亮后灭（toggle；前面点过列表，此时闪光应是空的）
      await page.evaluate(() => {
        const g = document.querySelector('[data-testid=fsm-overlay] [data-testid=fsm-state-S_WAIT]')
        g?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      })
      await page.waitForTimeout(250)
      const firstClick = await page.evaluate(() =>
        document.querySelectorAll('[data-testid=fsm-overlay] .fsm-path.flash').length)
      await page.evaluate(() => {
        const g = document.querySelector('[data-testid=fsm-overlay] [data-testid=fsm-state-S_WAIT]')
        g?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      })
      await page.waitForTimeout(250)
      const toggled = await page.evaluate(() =>
        document.querySelectorAll('[data-testid=fsm-overlay] .fsm-path.flash').length)
      toggled === 0 && firstClick === 2
        ? ok('同一状态连点两次：先闪光（2 条）再取消（可逆）')
        : bad(`toggle 不对：first=${firstClick} second=${toggled}`)
      toggled === 0 ? ok('再点同一状态 → 闪光取消（可逆）') : bad(`闪光没取消：${toggled}`)

      // ⑥ 关闭：Esc + 点遮罩 + 按钮；再打开幂等
      await page.keyboard.press('Escape')
      await page.waitForTimeout(350)
      const escClosed = await page.evaluate(() => !document.querySelector('[data-testid=fsm-overlay]'))
      escClosed ? ok('Esc 能关闭大窗口') : bad('Esc 关不掉')
      await pickBusy()
      await page.click('[data-testid=fsm-open]')
      await page.waitForSelector('[data-testid=fsm-overlay]', { timeout: 4000 })
      const again = await page.evaluate(() => ({
        states: document.querySelectorAll('[data-testid=fsm-overlay] .fsm-state').length,
        rows: document.querySelectorAll('[data-testid=fsm-overlay] [data-testid^=fsm-row-]').length,
      }))
      again.states === 5 && again.rows === 5
        ? ok(`再次打开内容一致（幂等：${again.states} 状态 / ${again.rows} 行）`)
        : bad(`幂等失败：${JSON.stringify(again)}`)
      await page.evaluate(() => document.querySelector('[data-testid=fsm-overlay]')
        ?.dispatchEvent(new MouseEvent('click', { bubbles: true })))
      await page.waitForTimeout(350)
      const backdropClosed = await page.evaluate(() => !document.querySelector('[data-testid=fsm-overlay]'))
      backdropClosed ? ok('点遮罩空白处也能关闭') : bad('点遮罩关不掉')
      await pickBusy()
      const stillBtn = await page.evaluate(() => !!document.querySelector('[data-testid=fsm-open]'))
      stillBtn ? ok('关闭后入口按钮仍在（可反复打开）') : bad('入口按钮消失了')
    } catch (e) {
      bad(`RT-N42 执行异常：${e.message}`, '检查按钮/大窗口/左图右表/两组交互')
    }
    try { fs.rmSync(tmpFsm, { recursive: true, force: true }) } catch { /* ignore */ }
    try { await loadProject(PROJECT, 2000) } catch { /* ignore */ }
  }

  console.log('\n== RT-N41 一键自动仿真（P2b）：生成 TB → verilator → 覆盖率回写（需宿主重启；未重启则明确 SKIP） ==')
  {
    const tmpSim = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-simgen-'))
    try {
      fs.writeFileSync(path.join(tmpSim, 'counter.sv'), [
        'module counter (input wire clk, input wire rst_n, input wire i_vld, input wire [7:0] i_d,',
        '                output wire o_vld, output wire [7:0] o_q);',
        '  logic [7:0] acc; logic v;',
        '  always @(posedge clk) begin',
        '    if (!rst_n) begin acc <= 8\'h0; v <= 1\'b0; end',
        '    else if (i_vld) begin acc <= acc + i_d; v <= 1\'b1; end',
        '  end',
        '  assign o_q = acc; assign o_vld = v;',
        'endmodule',
        '',
      ].join('\n'))
      await page.setViewportSize({ width: 1400, height: 900 })
      await loadProject(tmpSim, 2200)
      // 光标放进模块（current 才会是 counter）→ 打开模块详情再点仿真最稳
      await page.evaluate(() => {
        const row = Array.from(document.querySelectorAll('.explorer-row.file'))
          .find(r => (r.querySelector('.explorer-name')?.textContent || '').includes('counter.sv'))
        row?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      })
      await page.waitForTimeout(1200)
      await page.click('[data-testid=coverage-open]')
      await page.waitForSelector('[data-testid=coverage-panel]', { timeout: 8000 })
      // 前置探测：宿主未重启时 /sim/gen-run 是 404 → 明确 SKIP（不假装通过、也不假装失败）
      const probe = await page.evaluate(async () => {
        const r = await fetch('/api/rtlcockpit/sim/gen-run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
        return r.status
      })
      if (probe === 404) {
        ok('⚠ SKIP：线上宿主还没有 /sim/gen-run（plugin-host 改动需重启 dsh web）——重启后本项会自动执行')
      } else {
        const btn = await page.evaluate(() => (document.querySelector('[data-testid=coverage-simulate]')?.textContent || '').trim())
        btn.includes('仿真')
          ? ok(`覆盖率面板里有「${btn}」按钮（对当前模块自动仿真）`)
          : bad(`没有仿真按钮：${btn}`)
        await page.click('[data-testid=coverage-simulate]')
        // verilator 编译+运行通常 5～20 秒
        await page.waitForFunction(() => {
          const el = document.querySelector('[data-testid=coverage-sim-state]')
          const t = el ? (el.textContent || '') : ''
          return t.includes('✅') || t.includes('❌')
        }, { timeout: 120000 })
        const st = await page.evaluate(() => (document.querySelector('[data-testid=coverage-sim-state]')?.textContent || '').trim())
        st.includes('✅') && st.includes('counter_auto_tb')
          ? ok(`一键仿真成功（「${st.slice(0, 90)}…」）`)
          : bad(`一键仿真失败：${st.slice(0, 200)}`)
        // 仿真完覆盖率面板应自动重载出数字（9 行左右）
        await page.waitForSelector('[data-testid=coverage-totals]', { timeout: 10000 })
        const totals = await page.evaluate(() => (document.querySelector('[data-testid=coverage-totals]')?.textContent || '').replace(/\s+/g, ' ').trim())
        const hasRatio = /\d+\/\d+/.test(totals)
        hasRatio
          ? ok(`仿真后覆盖率面板自动刷新（「${totals.slice(0, 80)}」）`)
          : bad(`覆盖率没有自动刷新：${totals}`)
        await page.click('[data-testid=coverage-close]')
        await page.waitForSelector('[data-testid=coverage-panel]', { state: 'detached', timeout: 5000 }).catch(() => {})
      }
    } catch (e) {
      bad(`RT-N41 执行异常：${e.message}`, '检查自动仿真按钮/宿主端点/覆盖率回写')
    }
    try { fs.rmSync(tmpSim, { recursive: true, force: true }) } catch { /* ignore */ }
    try { await loadProject(PROJECT, 2000) } catch { /* ignore */ }
  }

  console.log('\n== RT-N39 define 筛选：按钮位置 / 条件编译求值 / 框图随宏变化 / 被排除代码变灰（2026-10-16） ==')
  {
    const tmpDef2 = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-defines-'))
    try {
      fs.writeFileSync(path.join(tmpDef2, 'dut.sv'), [
        'module dut (input wire i_clk, input wire i_a, output wire o_q);',
        '`ifdef EXTRA',
        '  child u_extra (.i_clk(i_clk), .i_a(i_a), .o_q(o_q));',   // L3：EXTRA 关时被排除（要变灰）
        '`else',
        '  assign o_q = i_a;',                                        // L5：EXTRA 开时被排除
        '`endif',
        'endmodule',
        '',
      ].join('\n'))
      fs.writeFileSync(path.join(tmpDef2, 'child.sv'), [
        'module child (input wire i_clk, input wire i_a, output wire o_q);',
        '  assign o_q = i_a;',
        'endmodule',
        '',
      ].join('\n'))

      await page.setViewportSize({ width: 1400, height: 900 })
      await loadProject(tmpDef2, 2200)
      // 应用默认打开的不一定是 dut.sv（树里第一个文件）—— 灰色断言必须先把 dut.sv 打开
      await page.evaluate(() => {
        const row = Array.from(document.querySelectorAll('.explorer-row.file'))
          .find(r => (r.querySelector('.explorer-name')?.textContent || '').includes('dut.sv'))
        row?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      })
      await page.waitForTimeout(1500)

      // ① 位置：define 筛选在「找到我」左边、同一行（.right-tabs）
      const order = await page.evaluate(() => {
        const row = document.querySelector('.right-tabs')
        const btns = Array.from(row?.querySelectorAll('button') ?? [])
        return {
          di: btns.findIndex(b => b.getAttribute('data-testid') === 'defines-open'),
          fi: btns.findIndex(b => (b.textContent || '').includes('找到我')),
          labels: btns.map(b => (b.textContent || '').trim().slice(0, 14)),
        }
      })
      order.di >= 0 && order.fi >= 0 && order.di < order.fi
        ? ok(`「🔧 define 筛选」在「找到我」左边同一行（${order.labels.join(' | ')}）`)
        : bad(`define 按钮位置不对：${JSON.stringify(order)}`)

      // ② 默认（无宏）：被排除的代码行变灰，且灰的是**被排除的那一行**
      const readGray = () => page.evaluate(() => ({
        lines: document.querySelectorAll('.rtl-def-disabled-line').length,
        // Monaco 行内空格是 \u00a0：断言前必须归一化
        texts: Array.from(document.querySelectorAll('.rtl-def-disabled-text'))
          .map(e => (e.textContent || '').replace(/\u00a0/g, ' ').trim()),
      }))
      const gray0 = await readGray()
      gray0.lines > 0 && gray0.texts.some(t => t.includes('u_extra'))
        ? ok(`无宏时被排除的代码变灰，且正是被排除那行（灰行 ${gray0.lines}：「${(gray0.texts.find(t => t.includes('u_extra')) || '').slice(0, 40)}」）`)
        : bad(`被排除的代码没有变灰或灰错行：${JSON.stringify(gray0).slice(0, 200)}`)
      !gray0.texts.some(t => t.includes('o_q = i_a'))
        ? ok('生效分支（`else` 里的 assign）没有被画灰')
        : bad(`生效分支也被画灰了：${JSON.stringify(gray0.texts)}`)

      // 展开框图根框（折叠时实例框根本不画，"看不到"会是假通过）
      const expandDiagram = async () => {
        await page.evaluate(() => {
          const plus = Array.from(document.querySelectorAll('.diagram-svg text'))
            .find(t => (t.textContent || '').trim() === '+')
          plus?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        })
        await page.waitForTimeout(900)
      }
      await expandDiagram()

      // ③ 无宏时框图里**没有** u_extra（框架图按真正会编译的代码算）
      const dia0 = await page.evaluate(readDiagramNodes)
      !dia0.some(t => t.includes('u_extra'))
        ? ok('无宏时框图里没有 u_extra（被排除的分支不进模型）')
        : bad(`无宏时框图仍出现被排除的例化：${JSON.stringify(dia0.slice(0, 6))}`)

      // ④ 打开面板：上栏有宏清单、下栏有按文件的条件与"走哪一支"
      await page.click('[data-testid=defines-open]')
      await page.waitForSelector('[data-testid=defines-panel]', { timeout: 5000 })
      const countsBefore = await page.evaluate(() =>
        (document.querySelector('[data-testid=defines-counts]')?.textContent || '').trim())
      const panel = await page.evaluate(() => ({
        macro: !!document.querySelector('[data-testid=defines-macro-EXTRA]'),
        impact: (document.querySelector('[data-testid=defines-impact]')?.textContent || '').trim(),
        counts: (document.querySelector('[data-testid=defines-counts]')?.textContent || '').trim(),
      }))
      panel.macro
        ? ok('弹层上栏列出工程里的宏（EXTRA）')
        : bad(`弹层没有列出宏：${JSON.stringify(panel)}`)
      // ⚠ 这里必须先赋值：上一行以 `)` 结尾，直接以正则字面量开头会被 ASI 当成**除法**
      const impactOk = /将排除 \d+ 行/.test(panel.impact)
      impactOk
        ? ok(`弹层给出影响面（「${panel.impact}」）`)
        : bad(`影响面没算出来：${panel.impact}`)
      await page.click('[data-testid="defines-file-dut.sv"]')
      await page.waitForTimeout(300)
      const cond = await page.evaluate(() => {
        const row = document.querySelector('[data-testid^="defines-cond-dut.sv-"]')
        return row ? (row.textContent || '').replace(/\s+/g, ' ').trim() : ''
      })
      cond.includes('被排除') && cond.includes('EXTRA')
        ? ok(`下栏按文件列出条件与当前走哪一支（「${cond.slice(0, 60)}」）`)
        : bad(`下栏没有条件信息：${JSON.stringify(cond)}`)

      // ⑤ 打开 EXTRA：框图**实时**出现 u_extra、灰行消失
      await page.click('[data-testid=defines-macro-EXTRA] input')
      await page.waitForTimeout(1500)
      await expandDiagram()
      const dia1 = await page.evaluate(readDiagramNodes)
      const counts1 = await page.evaluate(() =>
        (document.querySelector('[data-testid=defines-counts]')?.textContent || '').trim())
      const gray1 = await readGray()
      dia1.some(t => t.includes('u_extra'))
        ? ok('打开 EXTRA 后框图上出现 u_extra（框架图随宏实时重算）')
        : bad(`打开 EXTRA 后框图没变：${JSON.stringify(dia1.slice(0, 6))}`)
      // 更硬的一条：喂给框图/信号流的**工程模型本身**变了（instances 数变化）
      // 同样避开"语句以正则开头"的 ASI 坑
      const instOf = (t) => (/(?:^|· )instances (\d+)/.exec(t) ?? [])[1]
      const countsOk = instOf(counts1) !== undefined && instOf(counts1) !== instOf(countsBefore)
      countsOk
        ? ok(`工程模型随宏重算（弹层计数：${countsBefore} → ${counts1}）`)
        : bad(`工程模型没有随宏变化：${countsBefore} → ${counts1}`)
      !gray1.texts.some(t => t.includes('u_extra')) && gray1.texts.some(t => t.includes('o_q = i_a'))
        ? ok('灰色跟着翻面：原被排除的行恢复、另一支被排除')
        : bad(`灰色没有跟着宏翻面：${JSON.stringify(gray1.texts).slice(0, 200)}`)

      // ⑥ 按钮上显示当前集合（不然用户会忘了开着什么）
      const btnText = await page.evaluate(() => (document.querySelector('[data-testid=defines-open]')?.textContent || '').trim())
      btnText.includes('EXTRA')
        ? ok(`按钮上显示当前宏集合（「${btnText}」）`)
        : bad(`按钮没显示当前集合：${btnText}`)

      // ⑦ 设置按工程持久化：reload 后宏集合还在（按工程根分开存，不能串台）
      await page.reload({ waitUntil: 'domcontentloaded' })
      await page.waitForSelector('.editor-host', { timeout: 30000 })
      await page.waitForTimeout(2000)
      const afterReload = await page.evaluate(() => ({
        btn: (document.querySelector('[data-testid=defines-open]')?.textContent || '').trim(),
        dia: Array.from(document.querySelectorAll('.diagram-svg text'))
          .map(t => (t.textContent || '').replace(/\u00a0/g, ' ').trim()),
      }))
      afterReload.btn.includes('EXTRA') && afterReload.dia.some(t => t.includes('u_extra'))
        ? ok('宏设置按工程持久化：刷新后仍生效（按钮与框图都还对）')
        : bad(`刷新后宏设置丢了：${JSON.stringify(afterReload).slice(0, 200)}`)

      // reload 后应用打开的是树里第一个文件（child.sv）—— 灰色断言前必须重新打开 dut.sv
      await page.evaluate(() => {
        const row = Array.from(document.querySelectorAll('.explorer-row.file'))
          .find(r => (r.querySelector('.explorer-name')?.textContent || '').includes('dut.sv'))
        row?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      })
      await page.waitForTimeout(1200)

      // ⑧ 「按工程默认」：一键回到空集合（灰行回来、框图回到 else 支）
      await page.click('[data-testid=defines-open]')
      await page.waitForSelector('[data-testid=defines-panel]', { timeout: 5000 })
      await page.click('[data-testid=defines-default]')
      await page.waitForTimeout(1500)
      await expandDiagram()
      const afterDefault = await page.evaluate(() => ({
        btn: (document.querySelector('[data-testid=defines-open]')?.textContent || '').trim(),
        dia: Array.from(document.querySelectorAll('.diagram-svg text')).map(t => (t.textContent || '').trim()),
        gray: Array.from(document.querySelectorAll('.rtl-def-disabled-text'))
          .map(e => (e.textContent || '').replace(/\u00a0/g, ' ').trim()),
      }))
      !afterDefault.btn.includes('EXTRA') && !afterDefault.dia.some(t => t.includes('u_extra'))
        && afterDefault.gray.some(t => t.includes('u_extra'))
        ? ok('「按工程默认」复位生效（宏清空、框图回 else 支、灰行回来）')
        : bad(`复位没生效：${JSON.stringify(afterDefault).slice(0, 220)}`)
      await page.click('[data-testid=defines-close]')
      await page.waitForTimeout(300)
      const closed = await page.evaluate(() => !document.querySelector('[data-testid=defines-panel]'))
      closed ? ok('弹层能关闭（不留残影）') : bad('弹层关不掉')
    } catch (e) {
      bad(`RT-N39 执行异常：${e.message}`, '检查 define 筛选的求值/渲染/持久化')
    }
    try { fs.rmSync(tmpDef2, { recursive: true, force: true }) } catch { /* ignore */ }
    try { await loadProject(PROJECT, 2000) } catch { /* ignore */ }
  }

  console.log('\n== RT-N38 跨文件（include）信号的下划线与跳转（2026-10-16 用户要求） ==')
  // 用户场景：**端口表整个被 `include 进来**（Certara/ioring 风格），顶层只引用信号。
  // 这里用夹具工程在真实浏览器里验证：① 悬停出现指向 .svh 的链接提示；② Ctrl+点击真的切到 .svh 的声明行；
  // ③ **同文件声明**的信号保持不带下划线（R33 的收窄不能被这次改动放回来）。
  {
  const tmpDefInc = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-definc-'))
  try {
    fs.writeFileSync(path.join(tmpDefInc, 'user_port_list.svh'), [
      '// 用户设计端口表（被顶层 include）',
      '    input wire  [3:0] pci_express_x16_status_flr_pf_active,',
      '    output wire       o_jtag_out',
      '',
    ].join('\n'))
    fs.writeFileSync(path.join(tmpDefInc, 'dut.sv'), [
      'module dut (',
      '  input wire i_clk,',
      '`include "user_port_list.svh"',
      ');',
      '  logic [3:0] local_sig;',                       // 同文件声明的信号（R33：不带下划线）
      '  always @(posedge i_clk) local_sig <= pci_express_x16_status_flr_pf_active;',
      '  assign o_jtag_out = local_sig[0];',
      'endmodule',
      '',
    ].join('\n'))
    await page.setViewportSize({ width: 1400, height: 900 })
    await loadProject(tmpDefInc, 2200)
    // 打开 dut.sv
    await page.evaluate(() => {
      const row = Array.from(document.querySelectorAll('.explorer-row.file'))
        .find(r => (r.querySelector('.explorer-name')?.textContent || '').includes('dut.sv'))
      row?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(1500)
    const cur = await page.evaluate(() => {
      const el = document.querySelector('[data-testid=file-current]')
      return el ? el.textContent.trim() : ''
    })
    cur.includes('dut.sv') ? ok('夹具工程里打开了 dut.sv') : bad(`打开的文件不对：${cur}`)

    // 定位 Monaco 里某个词的位置：**按文本范围取坐标**，不依赖它怎么切 span
    // （实测 Monaco 会把 ` local_sig <= pci_xxx` 整段放进一个 span，按 span 精确匹配取不到）
    const tokenBox = async (word, lineContains) => page.evaluate(([w, lc]) => {
      const norm = (x) => (x || '').replace(/\u00a0/g, ' ')
      const lines = Array.from(document.querySelectorAll('.view-lines .view-line'))
      for (const ln of lines) {
        if (lc && !norm(ln.textContent).includes(lc)) continue
        const walker = document.createTreeWalker(ln, NodeFilter.SHOW_TEXT)
        let node
        while ((node = walker.nextNode())) {
          const idx = norm(node.textContent).indexOf(w)
          if (idx < 0) continue
          const r = document.createRange()
          try { r.setStart(node, idx); r.setEnd(node, idx + w.length) } catch { continue }
          const b = r.getBoundingClientRect()
          if (b.width === 0) continue
          return { x: b.x + b.width / 2, y: b.y + b.height / 2 }
        }
      }
      return null
    }, [word, lineContains])

    // Monaco 会把隐藏的悬停框**留在 DOM 里**（旧提示不消失、只是不可见）→ 只能读"可见"的那个
    const hoverText = () => page.evaluate(() => Array.from(
      document.querySelectorAll('.monaco-hover, .monaco-editor-hover'))
      .filter(h => { const b = h.getBoundingClientRect(); return b.width > 2 && b.height > 2 })
      .map(h => (h.textContent || '').trim()).filter(Boolean).join(' | '))

    // ① 悬停引用处 → 出现指向 .svh 的链接提示
    const boxUse = await tokenBox('pci_express_x16_status_flr_pf_active', 'local_sig <=')
    boxUse ? ok('在编辑器里定位到引用处的信号 token') : bad('找不到引用处的 token（编辑器没渲染或取词失败）')
    if (boxUse) {
      // 实测：单次"跳到词上"不触发 Monaco 的链接提示，必须**先靠近再进入**（鼠标在词内移动一次）
      await page.mouse.move(boxUse.x - 60, boxUse.y)
      await page.waitForTimeout(250)
      await page.mouse.move(boxUse.x, boxUse.y)
      await page.waitForTimeout(1100)
    }
    const tip = await hoverText()
    tip.includes('user_port_list.svh') && tip.includes('Ctrl+点击')
      ? ok(`悬停出现链接提示并指向被包含文件（「${tip.slice(0, 60)}」）`)
      : bad(`悬停没有出现指向 .svh 的链接提示：${JSON.stringify(tip.slice(0, 120))}`)

    // ② Ctrl+点击 → 切到 .svh 并把声明行reveal出来
    const curFile = () => page.evaluate(() =>
      (document.querySelector('[data-testid=file-current]')?.textContent || '').trim())
    let via = ''
    if (boxUse) {
      // 先试 Ctrl+点击（实测序列：先按住 Control，再移动、按下、松开）
      await page.keyboard.down('Control')
      await page.mouse.move(boxUse.x, boxUse.y)
      await page.mouse.down()
      await page.waitForTimeout(60)
      await page.mouse.up()
      await page.keyboard.up('Control')
      await page.waitForTimeout(1200)
      if ((await curFile()).includes('user_port_list.svh')) via = 'Ctrl+点击'
      else {
        // 兜底：把光标放到词上按 F12
        await page.mouse.click(boxUse.x, boxUse.y)
        await page.waitForTimeout(400)
        await page.keyboard.press('F12')
        await page.waitForTimeout(1200)
        if ((await curFile()).includes('user_port_list.svh')) via = 'F12'
      }
    }
    const after = await page.evaluate(() => ({
      file: (document.querySelector('[data-testid=file-current]')?.textContent || '').trim(),
      lines: Array.from(document.querySelectorAll('.view-lines .view-line')).map(l => (l.textContent || '').trim()),
    }))
    after.file.includes('user_port_list.svh')
      ? ok(`跳转生效（${via || '未知方式'}）：当前文件＝${after.file}`)
      : bad(`Ctrl+点击与 F12 都没有跳转：当前文件＝${after.file}`)
    const norm = (x) => (x || '').replace(/\u00a0/g, ' ')
    const sawDecl = after.lines.some(l => norm(l).includes('input wire') && norm(l).includes('pci_express_x16_status_flr_pf_active'))
    const sawDut = after.lines.some(l => norm(l).includes('always @(posedge i_clk) local_sig'))
    sawDecl && !sawDut
      ? ok('跳过去后看到的是**被包含文件里的声明行**（不是原文件里的引用行）')
      : bad(`跳转落点不对：sawDecl=${sawDecl} sawDut=${sawDut} lines=${JSON.stringify(after.lines.slice(0, 4))}`)

    // ③ R33 保持：同文件声明的 local_sig 不带链接（悬停不出现提示）
    await page.evaluate(() => {
      const row = Array.from(document.querySelectorAll('.explorer-row.file'))
        .find(r => (r.querySelector('.explorer-name')?.textContent || '').includes('dut.sv'))
      row?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await page.waitForTimeout(1200)
    const boxLocal = await tokenBox('local_sig', 'local_sig <=' )
    if (boxLocal) {
      // 先把鼠标挪开并**确认悬停框已消失**：否则会读到上一次（pci）的陈旧提示 → 假失败/假通过
      await page.mouse.move(5, 5)
      await page.waitForTimeout(500)
      const cleared = (await hoverText()) === ''
      cleared
        ? ok('悬停框能被移开清掉（下面"无提示"的判定才可信）')
        : bad('悬停框没被清掉 → 下面"无提示"的断言不可信')
      // 再真的触发一次悬停：同文件声明的 local_sig 不该有链接
      await page.mouse.move(boxLocal.x - 60, boxLocal.y)
      await page.waitForTimeout(250)
      await page.mouse.move(boxLocal.x, boxLocal.y)
      await page.waitForTimeout(1000)
      const tip2 = await hoverText()
      !tip2.includes('Ctrl+点击')
        ? ok('同文件声明的信号**没有**链接提示（R33 的收窄没有被放回来）')
        : bad(`同文件信号也出现了链接提示：${JSON.stringify(tip2.slice(0, 100))}`)
    } else {
      bad('找不到同文件信号 local_sig 的 token（无法验证 R33 保持）')
    }
  } catch (e) {
    bad(`RT-N38 执行异常：${e.message}`, '检查跨文件信号的下划线与跳转')
  }
  try { fs.rmSync(tmpDefInc, { recursive: true, force: true }) } catch { /* ignore */ }
  try { await loadProject(PROJECT, 2000) } catch { /* ignore */ }
  }

  console.log('\n== RT-N36 「打开工程文件夹」的点击语义（2026-10-12 用户口径：单击点选 / 双击跳入 / 按钮才选定） ==')
  // 用户口径三句话：**单击＝点选（不跳入）**、**双击＝跳入（不选定）**、**选定只由右下角按钮做**。
  // 事件用**显式派发**（对行元素 dispatchEvent click/dblclick），时序完全可控：
  // 真实 page.dblclick() 的两次 mouse 事件之间会插一次异步 browse，行元素在"加载中"阶段被卸载，
  // dblclick 有时根本不派发 —— 用它会得到"假绿"（2026-10-12 实测踩过，见 测试记录 第 57 条）。
  const tmpPick = fs.mkdtempSync(path.join(os.tmpdir(), 'rtl-picker-'))
  try {
    fs.mkdirSync(path.join(tmpPick, 'alpha', 'inner'), { recursive: true })
    fs.mkdirSync(path.join(tmpPick, 'beta'), { recursive: true })
    fs.writeFileSync(path.join(tmpPick, 'alpha', 'inner', 'pickmark.sv'),
      'module pickmark (input wire clk, output wire q);\n  assign q = clk;\nendmodule\n')
    await page.setViewportSize({ width: 1280, height: 800 })
    await loadProject(PROJECT, 2000)   // 已知良好起点（RT-N34 把它的临时工程删了）
    if (!(await page.$('.open-folder-btn'))) {
      await page.evaluate(() => {
        Array.from(document.querySelectorAll('.explorer-collapsed button'))[0]
          ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      })
      await page.waitForTimeout(600)
    }
    await page.click('.open-folder-btn')
    await page.waitForSelector('.dirpicker', { timeout: 10000 })
    ok('点「📂 打开」弹出「打开工程文件夹」对话框')

    const curOf = () => page.evaluate(() => (document.querySelector('.dirpicker-current')?.textContent || '').trim())
    const targetOf = () => page.evaluate(() =>
      (document.querySelector('[data-testid=dirpicker-target]')?.textContent || '').replace(/^将选择：/, '').trim())
    const selectedRows = () => page.evaluate(() =>
      Array.from(document.querySelectorAll('[data-testid=dirpicker-row]'))
        .filter(r => r.getAttribute('data-selected') === 'true')
        .map(r => (r.textContent || '').trim()))
    const fire = async (name, type) => {
      const h = await page.evaluateHandle((n) => Array.from(document.querySelectorAll('[data-testid=dirpicker-row]'))
        .find(r => (r.textContent || '').includes(n)), name)
      await page.evaluate(([el, t]) => {
        if (!el) throw new Error(`目录行不存在：${t}`)
        el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true }))
      }, [h, type])
      await page.waitForTimeout(type === 'dblclick' ? 900 : 250)
    }
    const jump = async (dir) => {
      await page.fill('.dirpicker-pathrow input', dir)
      await page.evaluate(() => Array.from(document.querySelectorAll('.dirpicker-pathrow button'))
        .find(b => (b.textContent || '').trim() === '跳转')?.click())
      await page.waitForFunction((d) => (document.querySelector('.dirpicker-current')?.textContent || '').trim() === d,
        dir, { timeout: 15000 })
    }
    await jump(tmpPick)

    // ① 单击 = 点选，**不跳入**
    await fire('alpha', 'click')
    const curAfterClick = await curOf()
    curAfterClick === tmpPick
      ? ok('单击目录行**不跳入**（当前目录仍是上一层）')
      : bad(`单击就跳进去了：${curAfterClick}（期望 ${tmpPick}）`)
    const selAfterClick = await selectedRows()
    selAfterClick.length === 1 && selAfterClick[0].includes('alpha')
      ? ok('单击把该行**点选**（高亮；旧版没有"选中"这个概念）')
      : bad(`单击后选中态不对：${JSON.stringify(selAfterClick)}`)
    const tAfterClick = await targetOf()
    tAfterClick === path.join(tmpPick, 'alpha')
      ? ok('「将选择」＝点选的那一行（提交目标可见且正确）')
      : bad(`「将选择」不对：${tAfterClick}`)

    // ② 双击 = 跳入，**不选定**
    await fire('alpha', 'dblclick')
    const stillOpen = await page.evaluate(() => !!document.querySelector('.dirpicker'))
    stillOpen
      ? ok('双击目录行**不选定**（对话框仍开着 —— 旧实现会直接选定并关闭）')
      : bad('双击把对话框关掉了（＝又变成"双击选定"）')
    const curAfterDbl = await curOf()
    curAfterDbl === path.join(tmpPick, 'alpha')
      ? ok(`双击**跳入**了该目录（${curAfterDbl}）`)
      : bad(`双击后的当前目录不对：${curAfterDbl}（期望 ${path.join(tmpPick, 'alpha')}）`)
    const selAfterDbl = await selectedRows()
    selAfterDbl.length === 0
      ? ok('双击进入后不留陈旧选中（列表换成子目录，选中已清空）')
      : bad(`双击后还有选中：${JSON.stringify(selAfterDbl)}`)

    // ③ 进入之后再点选子目录 → 按钮提交的是**子目录**（选中优先真的生效）
    await fire('inner', 'click')
    const curAfterInner = await curOf()
    curAfterInner === path.join(tmpPick, 'alpha')
      ? ok('在新目录里单击子行也不跳入（单击语义一致）')
      : bad(`单击子行跳进去了：${curAfterInner}`)
    const tAfterInner = await targetOf()
    tAfterInner === path.join(tmpPick, 'alpha', 'inner')
      ? ok('「将选择」跟着点选走（＝选中优先的那个子目录）')
      : bad(`「将选择」没跟着点选走：${tAfterInner}`)

    // ④ 选定只有按钮一个入口：点它 → 提交点选的子目录 + 工程真的切过去
    const willPick = await targetOf()
    await page.click('[data-testid=dirpicker-commit]')
    await page.waitForFunction(() => !document.querySelector('.dirpicker'), null, { timeout: 10000 })
    const stored = await page.evaluate(() => localStorage.getItem('rtlcockpit.projectRoot'))
    stored === willPick && willPick === path.join(tmpPick, 'alpha', 'inner')
      ? ok(`「选择此文件夹」唯一入口：提交的正是**只单击点选过**的那个子目录（${stored}）`)
      : bad(`提交的目录不对：${stored}（期望 ${willPick}）`)
    let sawMark = true
    try {
      await page.waitForFunction(() => Array.from(document.querySelectorAll('.explorer-row.file'))
        .some(r => (r.textContent || '').includes('pickmark.sv')), null, { timeout: 20000 })
    } catch { sawMark = false }
    sawMark
      ? ok('选定后工程真的切到那个目录（树里出现它的 pickmark.sv）')
      : bad('选定后树里没有 pickmark.sv（工程没真的切过去）')
  } catch (e) {
    bad(`RT-N36 执行异常：${e.message}`, '检查「打开工程文件夹」的点击语义')
  }
  try { fs.rmSync(tmpPick, { recursive: true, force: true }) } catch { /* ignore */ }
  try { await loadProject(PROJECT, 2000) } catch { /* 恢复失败不影响后续（RT-N35 会自救） */ }

  console.log('\n== RT-N35 夜间任务：常驻入口 + 只读浮层可见性（2026-10-12 新增） ==')
  // 本项守两件事：
  //   ① **入口常驻**（R39 的教训：别把入口放在"当前分支不渲染"的位置）——三个视口都要点得到；
  //   ② 浮层**看得见且不溢出**（R2/R7：jsdom 证明不了"看得见"）。
  // 端点载荷的严格断言在 P0-8（plugin-contract-check.mjs：离线、真起 http、真调 apply()）；
  // 宿主半改动**必须重启 dsh web** 才生效，所以这里不把"数据已渲染"当唯一判据，
  // 但**不允许**静默空白：要么有报告，要么明确说"读取失败"。
  try {
    // 起点必须是一个**能渲染出来**的应用：RT-N34 结束时删掉了临时工程目录，
    // 直接 reload 会落到 `.boot-error`（工程加载失败）而**不是**应用本体 ——
    // 那样就变成"拿别的用例的残留状态当基线"（本项目踩过跨用例串台）。这里显式复位。
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => !!document.querySelector('.vibe-chat') || !!document.querySelector('.boot-error'),
      null, { timeout: 30000 })
    if (await page.evaluate(() => !!document.querySelector('.boot-error'))) {
      await page.evaluate(() => {
        Array.from(document.querySelectorAll('.boot-error-actions button'))
          .find(b => (b.textContent || '').includes('恢复示例工程'))
          ?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      })
      await page.waitForFunction(() => !!document.querySelector('.vibe-chat'), null, { timeout: 30000 })
    }
    await page.waitForSelector('.vibe-input textarea', { timeout: 30000 })
    await page.waitForTimeout(1200)

    // 状态栏只在 Vibe Coding 窗口展开时渲染：必要时先展开（入口常驻的前提是它被渲染出来）
    const ensureBar = async () => {
      const has = await page.evaluate(() => !!document.querySelector('[data-testid=night-open]'))
      if (has) return true
      await page.evaluate(() => {
        const b = document.querySelector('.vibe-collapse')
        if (b && (b.textContent || '').includes('▶')) {
          b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
        }
      })
      await page.waitForTimeout(600)
      return page.evaluate(() => !!document.querySelector('[data-testid=night-open]'))
    }
    const rectOf = (sel) => page.evaluate((s) => {
      const el = document.querySelector(s)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom,
        vw: window.innerWidth, vh: window.innerHeight }
    }, sel)
    const clickTestId = (id) => page.evaluate((i) => {
      document.querySelector(`[data-testid=${i}]`)?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    }, id)

    const NIGHT_VPS = [[810, 400], [520, 320], [1440, 900]]
    const entryProblems = []
    const scrolledVps = []
    for (const [w, h] of NIGHT_VPS) {
      await page.setViewportSize({ width: w, height: h })
      await page.waitForTimeout(250)
      const shown = await ensureBar()
      if (!shown) {
        // 诊断信息：入口不在时，到底是"状态栏没渲染"还是"按钮没进构建"
        const diag = await page.evaluate(() => ({
          title: document.title,
          chat: !!document.querySelector('.vibe-chat'),
          bar: !!document.querySelector('.status-bar'),
          input: !!document.querySelector('.vibe-input textarea'),
          collapse: document.querySelector('.vibe-collapse')?.textContent || '',
          barLen: (document.querySelector('.status-bar')?.innerHTML || '').length,
          testids: Array.from(document.querySelectorAll('.status-bar [data-testid]')).map(e => e.getAttribute('data-testid')),
        }))
        entryProblems.push(`${w}×${h}: 状态栏里没有夜间入口 ${JSON.stringify(diag)}`)
        continue
      }
      const r = await rectOf('[data-testid=night-open]')
      if (!r) { entryProblems.push(`${w}×${h}: 入口不在 DOM`); continue }
      if (r.w < 20 || r.h < 8) { entryProblems.push(`${w}×${h}: 入口尺寸 ${Math.round(r.w)}×${Math.round(r.h)}`); continue }
      // 状态栏在极窄视口下**本来就是横向滚动条**（overflow-x:auto，齿轮也一样在视野外），
      // 所以判据是"可达"：先 scrollIntoView，再看它是否真的进了视口。
      // 不允许的是"滚了也点不到"（那才是 R39 那类"控制台里点不到的按钮"）。
      const needScroll = r.x < -1 || r.right > r.vw + 1
      await page.evaluate(() => {
        document.querySelector('[data-testid=night-open]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      })
      await page.waitForTimeout(200)
      const after = await rectOf('[data-testid=night-open]')
      const inside = after && after.x >= -1 && after.y >= -1 && after.right <= after.vw + 1 && after.bottom <= after.vh + 1
      if (!inside) entryProblems.push(`${w}×${h}: 滚动后仍在视口外 ${JSON.stringify(after)}`)
      else if (needScroll) scrolledVps.push(`${w}×${h}`)
    }
    entryProblems.length === 0
      ? ok(`夜间入口常驻且可达（${NIGHT_VPS.map(v => v.join('×')).join('、')}`
        + `${scrolledVps.length > 0 ? `；${scrolledVps.join('、')} 需横向滚动状态栏（该宽度下状态栏本来就是滚动条）` : ''}）`)
      : bad(`夜间入口在部分视口不可用：${entryProblems.join('；')}`)

    // 用最窄视口验"浮层不溢出"（最容易被撑破的那种）
    await page.setViewportSize({ width: 520, height: 320 })
    await page.waitForTimeout(250)
    await ensureBar()
    await clickTestId('night-open')
    await page.waitForTimeout(1200)
    const box = await rectOf('[data-testid=night-panel]')
    box ? ok('点「🌙 夜间」弹出只读浮层') : bad('点了夜间入口没有浮层（按钮没接上或渲染分支不对）')
    if (box) {
      // 高度门槛按**内容状态**给：报错/空态本来就短（内容驱动高度），
      // 但无论哪种都必须容得下标题栏 + 一段正文，不能是一条缝。
      const headBox = await rectOf('[data-testid=night-panel] .night-head')
      const hasAnyBody = await page.evaluate(() => !!document.querySelector(
        '[data-testid=night-report], [data-testid=night-empty], [data-testid=night-error]'))
      const minH = hasAnyBody ? 80 : 60
      box.w > 240 && box.h >= minH && (headBox?.h ?? 0) >= 18
        ? ok(`浮层尺寸可用（${Math.round(box.w)}×${Math.round(box.h)}；标题栏 ${Math.round(headBox?.h ?? 0)}px）`)
        : bad(`浮层塌了（${Math.round(box.w)}×${Math.round(box.h)}，标题栏 ${Math.round(headBox?.h ?? 0)}px，门槛 ${minH}）`)
      box.x >= -1 && box.y >= -1 && box.right <= box.vw + 1 && box.bottom <= box.vh + 1
        ? ok(`浮层不出视野（视口 ${box.vw}×${box.vh}）`)
        : bad(`浮层溢出视野：${JSON.stringify(box)}`)
      box.w <= box.vw + 1
        ? ok('浮层宽度夹在视口内（窄屏不会横向撑破）')
        : bad(`浮层比视口还宽：${Math.round(box.w)} > ${box.vw}`)
    }

    const content = await page.evaluate(() => {
      const q = (s) => document.querySelector(s)
      const txt = (s) => (q(s)?.textContent || '').trim()
      return {
        hasReport: !!q('[data-testid=night-report]'),
        hasEmpty: !!q('[data-testid=night-empty]'),
        hasError: !!q('[data-testid=night-error]'),
        report: txt('[data-testid=night-report]'),
        empty: txt('[data-testid=night-empty]'),
        error: txt('[data-testid=night-error]'),
        templates: txt('[data-testid=night-templates]'),
        guards: txt('[data-testid=night-guards]'),
        verdict: txt('[data-testid=night-verdict-text]'),
      }
    })
    ;(content.hasReport || content.hasEmpty || content.hasError)
      ? ok('浮层不静默空白（报告 / 空态 / 明确报错 三者其一）')
      : bad('浮层空白：既没报告也没说明（"点了没反应"那类缺陷）')

    if (content.hasReport) {
      content.report.includes('## 结论') && content.report.includes('守护清单校验')
        ? ok(`报告结构完整（结论 + 守护校验；判定「${content.verdict || '—'}」）`)
        : bad(`报告缺段落（${content.report.slice(0, 120)}）`)
      content.templates.includes('T1') && content.guards.includes('regression/baseline.json')
        ? ok('模板表与守护清单都从接口取到（不是前端写死的假表）')
        : bad(`模板/守护清单不完整（templates=${content.templates.slice(0, 60)} / guards=${content.guards.slice(0, 60)}）`)
    } else if (content.hasEmpty) {
      content.empty.includes('night-run.sh')
        ? ok('无记录时给出可操作命令（不编数据）')
        : bad(`空态没给出怎么跑（${content.empty.slice(0, 120)}）`)
    } else {
      content.error.includes('读取失败') && content.error.includes('dsh web')
        ? ok('读取失败时如实报错并给出可操作提示（宿主半改动需重启 dsh web；载荷断言由 P0-8 离线覆盖）')
        : bad(`报错文案不含排查提示（${content.error.slice(0, 160)}）`)
    }

    await clickTestId('night-close')
    await page.waitForTimeout(400)
    const still = await page.evaluate(() => !!document.querySelector('[data-testid=night-panel]'))
    !still ? ok('点「关闭」浮层消失（不留残影）') : bad('关闭后面板还在')
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.waitForTimeout(200)
  } catch (e) {
    bad(`RT-N35 执行异常：${e.message}`, '检查夜间任务浮层与入口')
  }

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
