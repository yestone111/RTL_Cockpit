// 覆盖率**只读**接口的宿主实现（Node；插件形态与 dev 形态共用同一份）
//
// 为什么需要它：面板要在打开工程时"悄悄问一句有没有覆盖率数据"。
// 直接用 `GET /fs/file` 去读一个不存在的文件会让浏览器控制台刷 4xx 错误
// （实测：UI 回归里有"控制台错误必须为 0"的断言），所以这里单独给一个
// **200 + exists 标志**的状态端点；真正读内容仍走 `/fs/file`（存在时才读）。
//
// 只读、且只允许 `<root>/.rtlcockpit/coverage/<name>` 这一种形状（防路径穿越）。

import { existsSync, statSync } from 'node:fs'
import { resolve, sep } from 'node:path'

export interface CoverageHttpResult {
  code: number
  body: unknown
}

/** 覆盖率数据目录（工程根之下；与夜间任务同级别的"工具产物"目录） */
export function coverageDir(root: string): string {
  return resolve(root, '.rtlcockpit', 'coverage')
}

/** 面板默认读的文件名（P1 只认 LCOV） */
export const COVERAGE_DEFAULT_FILE = 'lcov.info'

/**
 * `GET /api/rtlcockpit/coverage/status?root=<工程根>&file=<文件名>`
 * → `{ ok:true, exists, path, size?, mtimeMs? }`；**不存在也返回 200**（不是错误，是"还没有数据"）
 */
export function handleCoverageStatus(root: string, file: string = COVERAGE_DEFAULT_FILE): CoverageHttpResult {
  if (!root) return { code: 400, body: { ok: false, error: '缺少 root 参数（工程根目录）' } }
  const base = resolve(root)
  if (!existsSync(base)) return { code: 400, body: { ok: false, error: `工程根不存在：${base}` } }
  // 文件名只允许单层、无反斜杠/点点（防穿越）
  if (file.includes('/') || file.includes('\\') || file.includes('..') || file === '') {
    return { code: 400, body: { ok: false, error: `非法的文件名：${file}` } }
  }
  const dir = coverageDir(base)
  const path = resolve(dir, file)
  if (!path.startsWith(dir + sep) && path !== dir) {
    return { code: 400, body: { ok: false, error: '路径越界' } }
  }
  try {
    const st = statSync(path)
    if (!st.isFile()) return { code: 200, body: { ok: true, exists: false, path } }
    return { code: 200, body: { ok: true, exists: true, path, size: st.size, mtimeMs: st.mtimeMs } }
  } catch {
    // 文件/目录不存在 → 200 + exists:false（这是正常状态，不是错误）
    return { code: 200, body: { ok: true, exists: false, path } }
  }
}
