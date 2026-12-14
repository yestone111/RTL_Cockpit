// 文件树路径加载：
//   绝对路径工程 → /api/fs/tree；
//   示例工程     → /api/workspace/tree，失败回退 manifest 扁平列表。

import { API_BASE } from '../core/apiBase'
import { isAbsoluteProjectRoot, stripTrailingSep } from '../core/workspace'

export interface TreePathsResult {
  paths: string[]
  /** 是否来自真实目录扫描 */
  live: boolean
  /** 服务器解析后的工程根（绝对路径时返回） */
  root?: string
}

export async function loadTreePaths(projectRoot: string): Promise<TreePathsResult> {
  // Windows 绝对路径（C:\… / D:/… / \\server\…）同样走 /fs/tree（R72）
  const root = stripTrailingSep(projectRoot)
  const isAbsolute = isAbsoluteProjectRoot(root)

  try {
    const endpoint = isAbsolute
      ? `${API_BASE}/fs/tree?root=${encodeURIComponent(root)}`
      : `${API_BASE}/workspace/tree?root=${encodeURIComponent(root)}`
    const res = await fetch(endpoint)
    if (res.ok) {
      const j = await res.json() as { ok: boolean; paths?: string[]; root?: string }
      if (j.ok && Array.isArray(j.paths)) {
        return {
          // “dir/” 为目录标记；文件树构建只需文件路径即可推导目录
          paths: j.paths.filter(p => !p.endsWith('/')),
          live: true,
          root: j.root,
        }
      }
    }
  } catch {
    // 中间件不可用，走回退
  }

  if (isAbsolute) return { paths: [], live: false }

  // 示例工程回退：manifest 中的工程文件（无层级）
  const res = await fetch(`${root}/manifest.json`)
  if (!res.ok) return { paths: [], live: false }
  return { paths: (await res.json()) as string[], live: false }
}

/**
 * 工程签名（size + mtime 摘要）：打开工程前问宿主"这份代码还是上次那份吗"。
 * 旧宿主没有这个端点 → 返回 null，调用方退回"文件数 + TTL"的弱判据。
 */
export async function loadTreeSignature(root: string): Promise<{ digest: string; files: number; bytes: number } | null> {
  try {
    const res = await fetch(`${API_BASE}/fs/sig?root=${encodeURIComponent(root)}`)
    if (!res.ok) return null
    const j = await res.json() as { ok?: boolean; digest?: string; files?: number; bytes?: number }
    if (j?.ok !== true || typeof j.digest !== 'string') return null
    return { digest: j.digest, files: j.files ?? 0, bytes: j.bytes ?? 0 }
  } catch {
    return null
  }
}