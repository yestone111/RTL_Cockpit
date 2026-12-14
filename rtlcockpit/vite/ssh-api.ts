// dev 形态的 SSH 只读浏览中间件（红线 6：与插件形态的 API 必须等价）
//
// 实现方式：**直接复用** plugin-host/ssh/api.ts 的处理器，而不是再写一遍。
// 两份实现必然漂移 —— 这正是 RT-M02（两形态等价性回归）要防的事。

import type { Plugin } from 'vite'
import { handleSsh } from '../plugin-host/ssh/api'
import { closeAllSessions } from '../plugin-host/ssh/session'

export function sshApiPlugin(): Plugin {
  return {
    name: 'rtlcockpit-ssh-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const raw = req.url ?? ''
        // dev 形态下 API_BASE=/api，插件形态是 /api/rtlcockpit —— 这里统一映射到同一处理器
        if (!raw.startsWith('/api/ssh/')) { next(); return }
        try {
          const url = new URL(raw, 'http://localhost')
          url.pathname = url.pathname.replace(/^\/api\/ssh\//, '/api/rtlcockpit/ssh/')
          await handleSsh(req, res, url.pathname, url)
        } catch (e) {
          res.statusCode = 500
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) }))
        }
      })

      // dev server 关闭时回收 SSH 连接，避免残留 TCP
      const close = (): void => closeAllSessions()
      server.httpServer?.once('close', close)
    },
  }
}
