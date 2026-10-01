// 工作区目录列表中间件（文件树数据源）
// GET /api/workspace/tree?root=sample-rtl
// 返回工程根下全部相对路径（递归，POSIX 分隔符），跳过生成目录。
// DSH 形态（6c）下由宿主文件系统服务等价提供，UI 组件不变。

import path from 'node:path'
import { readdir } from 'node:fs/promises'
import type { Plugin } from 'vite'
import { IGNORED_DIRS } from '../src/core/fileTree'

interface Entry {
  name: string
  isDir: boolean
}

async function readEntries(absDir: string): Promise<Entry[]> {
  const out: Entry[] = []
  let dirents: { name: string; isDirectory(): boolean; isFile(): boolean }[]
  try {
    dirents = await readdir(absDir, { withFileTypes: true })
  } catch {
    return []
  }
  for (const d of dirents) {
    out.push({ name: d.name, isDir: d.isDirectory() })
  }
  return out
}

/** 递归收集相对路径 */
async function collect(absDir: string, prefix: string, out: string[]): Promise<void> {
  const entries = await readEntries(absDir)
  for (const e of entries) {
    if (e.isDir && IGNORED_DIRS.includes(e.name)) continue
    const rel = prefix ? `${prefix}/${e.name}` : e.name
    if (e.isDir) {
      out.push(`${rel}/`)
      await collect(path.join(absDir, e.name), rel, out)
    } else {
      out.push(rel)
    }
  }
}


/** 统一的异常取文本：strict 下 catch 变量是 unknown，不能直接访问 .message */
function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
export function workspaceApiPlugin(): Plugin {
  return {
    name: 'rtlcockpit-workspace-api',
    configureServer(server) {
      const publicDir = path.resolve(server.config.root, server.config.publicDir)
      server.middlewares.use(async (req, res, next) => {
        if (!req.url?.startsWith('/api/workspace/tree') || req.method !== 'GET') {
          next()
          return
        }
        try {
          const url = new URL(req.url, 'http://localhost')
          const rootParam = (url.searchParams.get('root') ?? 'sample-rtl').replace(/^\/+|\/+$/g, '')
          const absRoot = path.resolve(publicDir, rootParam)
          const relCheck = path.relative(publicDir, absRoot)
          if (relCheck.startsWith('..') || path.isAbsolute(relCheck)) {
            res.statusCode = 400
            res.end(JSON.stringify({ ok: false, error: 'root 越界' }))
            return
          }
          const paths: string[] = []
          await collect(absRoot, '', paths)
          res.setHeader('Content-Type', 'application/json; charset=utf-8')
          res.end(JSON.stringify({ ok: true, root: rootParam, paths }))
        } catch (e) {
          res.statusCode = 500
          res.end(JSON.stringify({ ok: false, error: String(e) }))
        }
      })
    },
  }
}
