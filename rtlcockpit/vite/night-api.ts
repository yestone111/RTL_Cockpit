// 夜间任务只读接口的 **dev 形态**中间件
// GET /api/night/status
//
// 红线 6：两种形态的 API 必须等价。所以这里**不重写逻辑**，直接复用插件形态的
// `plugin-host/night-api.ts`（同一份纯 Node 实现），只有"前缀"与"怎么发响应"不同。
//
// 路径基：dev 形态下 vite root = `<repo>/rtlcockpit`，仓库根是它的上一级。

import path from 'node:path'
import type { Plugin } from 'vite'
import { handleNightStatus } from '../plugin-host/night-api'

export function nightApiPlugin(): Plugin {
  return {
    name: 'rtlcockpit-night-api',
    configureServer(server) {
      const repoRoot = path.resolve(server.config.root, '..')
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? ''
        if (!url.startsWith('/api/night/status')) { next(); return }
        if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
          res.statusCode = 404
          res.end(JSON.stringify({ ok: false, error: 'not found' }))
          return
        }
        const r = handleNightStatus(repoRoot)
        res.statusCode = r.code
        res.setHeader('Content-Type', 'application/json; charset=utf-8')
        res.end(JSON.stringify(r.body))
      })
    },
  }
}
