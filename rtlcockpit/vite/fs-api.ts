// 本地文件系统中间件：让用户“打开任意工程文件夹”
//
//   GET  /api/fs/browse?dir=<path>   列出某目录（用于目录选择对话框）
//   GET  /api/fs/tree?root=<path>    递归列出工程文件路径
//   GET  /api/fs/file?path=<path>    读取文件内容
//   POST /api/fs/file {path,content} 写入文件
//
// 仅在本地 dev server 使用（生产构建无此中间件）。路径为服务器本地真实路径，
// 默认相对路径基于 publicDir（示例工程）；绝对路径可指向用户任意目录。

import path from 'node:path'
import { readdir, readFile, writeFile, stat } from 'node:fs/promises'
import type { Plugin } from 'vite'
import { IGNORED_DIRS } from '../src/core/fileTree'
import { treeSignature } from '../plugin-host/tree-sig'

/** 把参数解析为真实绝对路径：绝对路径原样，相对路径基于 publicDir */
function resolveTarget(raw: string, publicDir: string): string {
  const p = (raw ?? '').trim()
  if (!p) return publicDir
  if (path.isAbsolute(p)) return path.normalize(p)
  return path.resolve(publicDir, p)
}

function isInside(parent: string, target: string): boolean {
  const rel = path.relative(parent, target)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

async function listDir(absDir: string) {
  let dirents: { name: string; isDirectory(): boolean; isFile(): boolean }[]
  try {
    dirents = await readdir(absDir, { withFileTypes: true })
  } catch (e) {
    return { error: errMsg(e) }
  }
  const dirs: string[] = []
  const files: string[] = []
  for (const d of dirents) {
    if (d.isDirectory()) {
      if (!IGNORED_DIRS.includes(d.name)) dirs.push(d.name)
    } else if (d.isFile()) {
      files.push(d.name)
    }
  }
  const cmp = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' })
  return { dirs: dirs.sort(cmp), files: files.sort(cmp) }
}

/** 递归收集文件相对路径（POSIX） */
async function collectTree(absDir: string, prefix: string, out: string[]): Promise<void> {
  const r = await listDir(absDir)
  if (r.error) return
  for (const name of r.dirs ?? []) {
    const rel = prefix ? `${prefix}/${name}` : name
    out.push(`${rel}/`)
    await collectTree(path.join(absDir, name), rel, out)
  }
  for (const name of r.files ?? []) {
    out.push(prefix ? `${prefix}/${name}` : name)
  }
}

function json(res: any, code: number, body: unknown) {
  res.statusCode = code
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(body))
}

async function readBody(req: any): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = ''
    req.on('data', (c: Buffer) => { data += c.toString() })
    req.on('end', () => resolve(data))
    req.on('error', reject)
  })
}


/** 统一的异常取文本：strict 下 catch 变量是 unknown，不能直接访问 .message */
function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
export function fsApiPlugin(): Plugin {
  return {
    name: 'rtlcockpit-fs-api',
    configureServer(server) {
      const publicDir = path.resolve(server.config.root, server.config.publicDir)

      server.middlewares.use(async (req, res, next) => {
        const url = req.url ?? ''
        if (!url.startsWith('/api/fs/')) { next(); return }

        try {
          const u = new URL(url, 'http://localhost')

          // 浏览目录
          if (u.pathname === '/api/fs/browse' && req.method === 'GET') {
            const dirParam = u.searchParams.get('dir') ?? process.env.HOME ?? publicDir
            const abs = resolveTarget(dirParam, publicDir)
            const r = await listDir(abs)
            json(res, r.error ? 400 : 200, {
              ok: !r.error,
              path: abs,
              parent: path.dirname(abs),
              dirs: r.dirs ?? [],
              files: r.files ?? [],
              error: r.error,
            })
            return
          }

          // 工程签名（与插件形态等价，红线 6）：只取 size+mtime，供工程快照严格失效
          if (u.pathname === '/api/fs/sig' && req.method === 'GET') {
            const rootParam = (u.searchParams.get('root') ?? '').trim()
            if (!path.isAbsolute(rootParam)) { json(res, 400, { ok: false, error: 'root 必须是绝对路径' }); return }
            try {
              json(res, 200, { ok: true, ...(await treeSignature(rootParam)) })
            } catch (e) {
              json(res, 400, { ok: false, error: errMsg(e) })
            }
            return
          }

          // 递归文件树（绝对/相对均可）
          if (u.pathname === '/api/fs/tree' && req.method === 'GET') {
            const rootParam = u.searchParams.get('root') ?? 'sample-rtl'
            const abs = resolveTarget(rootParam, publicDir)
            let exists = true
            try {
              if (!(await stat(abs)).isDirectory()) exists = false
            } catch { exists = false }
            if (!exists) { json(res, 400, { ok: false, error: `目录不存在：${abs}` }); return }
            const paths: string[] = []
            await collectTree(abs, '', paths)
            json(res, 200, { ok: true, root: abs, paths })
            return
          }

          // 读文件（与插件宿主一致：超大工具链产物不按文本读取）
          if (u.pathname === '/api/fs/file' && req.method === 'GET') {
            const fileParam = u.searchParams.get('path') ?? ''
            const abs = resolveTarget(fileParam, publicDir)
            try {
              const st = await stat(abs)
              if (!st.isFile()) { json(res, 400, { ok: false, error: `不是文件：${abs}` }); return }
              if (st.size > 32 * 1024 * 1024) {
                json(res, 400, {
                  ok: false,
                  error: `文件过大（${(st.size / 1048576).toFixed(1)} MB）：RTLCockpit 只读取 ≤32 MB 的文本文件，已跳过该工具链产物`,
                })
                return
              }
              const content = await readFile(abs, 'utf-8')
              json(res, 200, { ok: true, path: abs, content })
            } catch (e) {
              json(res, 400, { ok: false, error: errMsg(e) })
            }
            return
          }

          // 写文件（仅限绝对路径工程；拒绝写入 publicDir 示例）
          if (u.pathname === '/api/fs/file' && req.method === 'POST') {
            const parsed = JSON.parse(await readBody(req) || '{}') as { path?: string; content?: string }
            const abs = resolveTarget(parsed.path ?? '', publicDir)
            if (!path.isAbsolute(parsed.path ?? '')) {
              json(res, 400, { ok: false, error: '仅支持保存到所选工程的绝对路径' })
              return
            }
            if (isInside(publicDir, abs)) {
              json(res, 400, { ok: false, error: '不能写入示例目录' })
              return
            }
            try {
              await writeFile(abs, parsed.content ?? '', 'utf-8')
              json(res, 200, { ok: true, path: abs })
            } catch (e) {
              json(res, 400, { ok: false, error: errMsg(e) })
            }
            return
          }

          next()
        } catch (e) {
          json(res, 500, { ok: false, error: errMsg(e) })
        }
      })
    },
  }
}
