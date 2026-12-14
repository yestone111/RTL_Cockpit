// 工程签名（"这次的文件和上次一样吗？"）—— 纯函数，供快照失效判据使用
//
// 为什么需要它（2026-12-10 实测）：上一版快照只看"文件数 + TTL"，
// 于是"改了某个文件但文件数没变"在 TTL 内会被当成没变 → 拿旧的工程模型渲染。
// 正确的判据必须把 **size + mtime** 也算进去，而算这个不需要读文件内容
// （宿主端一次目录遍历，3,714 个文件实测 ~100ms），比"读 55 MB 内容做哈希"便宜两个数量级。
//
// 摘要算法选 FNV-1a 32 位：够用（不是密码学场景，只用来判"变没变"）、快、实现短。
// 输入按 path 排序后再算，保证目录遍历顺序不同也得到同一个值。

/** 宿主端扫出来的一条文件指纹（不含内容） */
export interface TreeSigEntry {
  /** 相对工程根的 POSIX 路径 */
  path: string
  size: number
  mtimeMs: number
}

/** 32 位 FNV-1a */
function fnv1a(input: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/**
 * 工程签名：`v1:<文件数>:<总字节>:<hash(path|size|mtime 排序后)>`
 *
 * 带上文件数与总字节是为了"hash 撞了也能一眼看出规模变了"（调试友好），
 * 真正判等仍以 hash 为准。
 */
export function computeTreeDigest(entries: readonly TreeSigEntry[]): string {
  const sorted = [...entries].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
  let bytes = 0
  const parts: string[] = []
  for (const e of sorted) {
    const size = Number.isFinite(e.size) ? e.size : 0
    const mtime = Number.isFinite(e.mtimeMs) ? Math.floor(e.mtimeMs) : 0
    bytes += size
    parts.push(`${e.path}\u0001${size}\u0001${mtime}`)
  }
  return `v1:${sorted.length}:${bytes}:${fnv1a(parts.join('\u0002'))}`
}

/** 汇总信息（界面/日志用：文件数、总字节、最新修改时间） */
export function summarizeTree(entries: readonly TreeSigEntry[]): {
  files: number
  bytes: number
  newestMtimeMs: number
} {
  let bytes = 0
  let newest = 0
  for (const e of entries) {
    bytes += Number.isFinite(e.size) ? e.size : 0
    const m = Number.isFinite(e.mtimeMs) ? e.mtimeMs : 0
    if (m > newest) newest = m
  }
  return { files: entries.length, bytes, newestMtimeMs: newest }
}

/**
 * 两份签名是否可认定为"同一现场"。
 * 语义上就是字符串相等 —— 但把判断收在一处，将来换算法只改这里。
 */
export function isSameTree(prevDigest: string | null | undefined, nextDigest: string): boolean {
  return typeof prevDigest === 'string' && prevDigest.length > 0 && prevDigest === nextDigest
}
