// 工程签名端点（宿主半与 dev 中间件共用）
//
//   GET /api/rtlcockpit/fs/sig?root=<绝对路径>
//     → { ok, root, files, bytes, newestMtimeMs, digest }
//
// 用途：给"工程快照"做**严格**的失效判据。
// 只遍历目录取 size+mtime（3,714 文件实测 ~100ms），**不读文件内容**，
// 所以它比"读 55 MB 做哈希"便宜两个数量级，却能抓住"文件数没变但内容改了"。
//
// 只统计与工程加载同一套过滤规则（RTL 扩展名 + .sdc，跳过 IGNORED_DIRS），
// 否则签名会因为无关文件（.db/.log/.vcd）抖动，导致快照永远不命中。

import { readdir, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { computeTreeDigest, summarizeTree, type TreeSigEntry } from '../src/core/treeSignature'
import { IGNORED_DIRS, isRtlFile } from '../src/core/fileTree'

const MAX_FILES = 200_000

function toPosix(p: string): string {
  return sep === '\\' ? p.replace(/\\/g, '/') : p
}

/** 递归收集 (path,size,mtime)；跳过忽略目录与非 RTL 文件 */
async function collect(root: string, dir: string, out: TreeSigEntry[]): Promise<void> {
  if (out.length >= MAX_FILES) return
  let dirents: { name: string; isDirectory(): boolean; isFile(): boolean }[]
  try {
    dirents = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const d of dirents) {
    if (out.length >= MAX_FILES) return
    const abs = join(dir, d.name)
    if (d.isDirectory()) {
      if (IGNORED_DIRS.includes(d.name)) continue
      await collect(root, abs, out)
      continue
    }
    if (!d.isFile()) continue
    const rel = toPosix(relative(root, abs))
    if (!isRtlFile(rel) && !/\.sdc$/i.test(rel)) continue
    try {
      const st = await stat(abs)
      out.push({ path: rel, size: st.size, mtimeMs: st.mtimeMs })
    } catch {
      /* 单个文件 stat 失败就跳过：签名是"尽力而为"的判据，不该让整个请求失败 */
    }
  }
}

export interface TreeSignature {
  root: string
  files: number
  bytes: number
  newestMtimeMs: number
  digest: string
}

/** 计算某个目录的工程签名（root 必须是绝对路径） */
export async function treeSignature(root: string): Promise<TreeSignature> {
  const entries: TreeSigEntry[] = []
  await collect(root, root, entries)
  const sum = summarizeTree(entries)
  return { root, ...sum, digest: computeTreeDigest(entries) }
}

export function sendJson(res: any, code: number, body: unknown): void {
  res.statusCode = code
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}
