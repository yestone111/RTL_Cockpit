// RTLCockpit DSH 插件 —— 客户端半（ModuleLoader 格式）
//
// 在 DSH 界面右下角注入一个 Shadow DOM 隔离的浮动启动按钮，
// 点击在当前标签打开同源 /rtlcockpit/（Ctrl/Cmd/中键新标签）。
// 不依赖任何宿主内部 API，样式与主文档完全隔离。
//
// 注意：factory 必须返回合法的 cordis 插件形态（函数或带 apply 方法的对象）。
// 客户端 Loader 会把 factory 的返回值交给 ctx.registry.plugin() 校验，
// 返回 undefined 会报 "invalid plugin, expect function or object with an
// "apply" method, received undefined" 并导致整个前端引导失败。

window.__ModuleLoader__.load({
  id: 'rtlcockpit',
  factory: function () {
    var exports = { name: 'rtlcockpit' }

    exports.apply = function apply(ctx) {
      // 幂等：HMR 重放或重复 apply 时不重复挂按钮
      if (document.getElementById('rtlcockpit-launcher-host')) return

      var host = document.createElement('div')
      host.id = 'rtlcockpit-launcher-host'
      var shadow = host.attachShadow ? host.attachShadow({ mode: 'closed' }) : host

      var style = document.createElement('style')
      style.textContent = [
        '.fab {',
        '  position: fixed; right: 18px; bottom: 18px; z-index: 2147483647;',
        '  display: inline-flex; align-items: center; gap: 7px;',
        '  height: 38px; padding: 0 15px 0 12px;',
        '  border-radius: 20px; border: 1px solid rgba(255,255,255,.18);',
        '  background: linear-gradient(135deg,#3b6fe0,#5a43d6);',
        '  color: #fff; font-size: 13px; font-weight: 600;',
        '  font-family: -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;',
        '  text-decoration: none; cursor: pointer; user-select: none;',
        '  box-shadow: 0 4px 16px rgba(40,60,120,.35);',
        '  transition: transform .12s ease, box-shadow .12s ease, opacity .12s ease;',
        '  opacity: .92;',
        '}',
        '.fab:hover { transform: translateY(-1px); opacity: 1;',
        '  box-shadow: 0 7px 22px rgba(40,60,120,.45); }',
        '.fab:active { transform: translateY(0); }',
        '.ico { font-size: 16px; line-height: 1; }',
      ].join('\n')

      var link = document.createElement('a')
      link.className = 'fab'
      link.href = '/rtlcockpit/'
      link.title = '打开 RTLCockpit（RTL 协同编程驾驶舱）'
      link.innerHTML = '<span class="ico">🧭</span><span>RTLCockpit</span>'
      // 默认 <a> 即支持 Ctrl/Cmd/中键新标签；普通点击整页跳转
      // 2026-12-10：默认**新开标签**（原先是当前页跳转）。
      // 原因：当前页跳转 = 整页导航 = 每次从 DSH 点回来都重新解析工程（大工程 9-14 秒）；
      // 新标签让工作台常驻，切回 DSH 再切回来是 0 秒。想覆盖当前页就按住 Alt 点。
      link.addEventListener('click', function (e) {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
        e.preventDefault()
        var url = '/rtlcockpit/'
        // DSH 桌面端（Electron）只放行同源导航：window.open 打开 http://127.0.0.1 会被
        // setWindowOpenHandler 拒绝，点了没反应。桌面端（或被浏览器拦了弹窗）改成当前窗口打开，
        // 页面里有「← 返回 DSH」；普通浏览器仍然开新标签。
        if (e.altKey || /Electron/i.test(navigator.userAgent)) { window.location.assign(url); return }
        var win = null
        try { win = window.open(url, '_blank') } catch (err) { win = null }
        if (win) { try { win.opener = null } catch (err) { /* 只读 */ } return }
        window.location.assign(url)
      })

      shadow.appendChild(style)
      shadow.appendChild(link)

      function mount() {
        if (!host.parentNode) document.body.appendChild(host)
      }
      if (document.body) mount()
      else document.addEventListener('DOMContentLoaded', mount, { once: true })

      // HMR 卸载本插件时移除按钮，避免重载后重复
      if (ctx && typeof ctx.on === 'function') {
        ctx.on('dispose', function () {
          if (host.parentNode) host.parentNode.removeChild(host)
        })
      }
    }

    return exports
  },
})
