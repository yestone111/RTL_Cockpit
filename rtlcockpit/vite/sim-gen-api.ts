// 自动仿真（P2b）的 **dev 形态**中间件：POST /api/sim/gen-run
// 红线 6：两种形态必须等价 → 复用插件形态的 handleSimGen（同一份 Node 实现）。

import type { Plugin } from 'vite'
import { handleSimGen } from '../plugin-host/sim-gen-api'

export function simGenApiPlugin(): Plugin {
  return {
    name: 'rtlcockpit-sim-gen-api',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? ''
        if (!url.startsWith('/api/sim/gen-run')) { next(); return }
        if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
          res.statusCode = 404
          res.end(JSON.stringify({ ok: false, error: 'not found' }))
          return
        }
        let raw = ''
        req.on('data', (c: Buffer) => { raw += c.toString('utf-8') })
        req.on('end', () => {
          void (async () => {
            try {
              const body = JSON.parse(raw || '{}')
              const r = await handleSimGen(body)
              res.statusCode = r.code
              res.setHeader('Content-Type', 'application/json; charset=utf-8')
              res.end(JSON.stringify(r.body))
            } catch (e) {
              res.statusCode = 400
              res.end(JSON.stringify({ ok: false, error: String(e) }))
            }
          })()
        })
      })
    },
  }
}
