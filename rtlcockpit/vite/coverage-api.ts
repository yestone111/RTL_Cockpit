// 覆盖率只读接口的 **dev 形态**中间件（GET /api/coverage/status）
// 红线 6：两种形态必须等价 → 不重写逻辑，直接复用插件形态的 handleCoverageStatus。

import path from 'node:path'
import type { Plugin } from 'vite'
import { handleCoverageStatus } from '../plugin-host/coverage-api'

export function coverageApiPlugin(): Plugin {
  return {
    name: 'rtlcockpit-coverage-api',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? ''
        if (!url.startsWith('/api/coverage/status')) { next(); return }
        if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
          res.statusCode = 404
          res.end(JSON.stringify({ ok: false, error: 'not found' }))
          return
        }
        const q = new URL(url, 'http://localhost').searchParams
        const root = q.get('root') ?? path.resolve(server.config.root, '..')
        const file = q.get('file') ?? undefined
        const r = handleCoverageStatus(root, file)
        res.statusCode = r.code
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.end(JSON.stringify(r.body))
      })
    },
  }
}
