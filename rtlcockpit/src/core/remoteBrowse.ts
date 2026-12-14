// 远程浏览的纯展示逻辑（R73）
//
// 为什么单独一层：分页上限、路径拼接、面包屑、"能不能解析"的**守卫**都在这里，
// 全是纯函数，冒烟就能断言 —— 尤其是 `REMOTE_PARSE_SUPPORTED`：P1 的硬约束是
// "远程只浏览、不解析"，这条必须由断言守着，不能只是界面上少画一个按钮。

/** 单页条目数（与宿主端 MAX_PAGE=500 一致；超过会被宿主夹回去） */
export const REMOTE_PAGE_SIZE = 200
export const REMOTE_MAX_PAGE = 500

/** 宿主端返回的一条目录项 */
export interface RemoteEntry {
  name: string
  dir: boolean
  size: number
  mtimeMs: number
  symlink: boolean
}

/**
 * P1 的硬约束：**远程模式不解析**。
 * 改成 true 之前必须先把"拉回本地"（P2）接上，否则用户会在远程工程上看到空框图。
 */
export const REMOTE_PARSE_SUPPORTED = false

/** 给用户看的解释（远程模式下所有分析入口都挂这句） */
export function remoteParseBlockedReason(): string {
  return REMOTE_PARSE_SUPPORTED
    ? ''
    : '远程浏览模式只读文件、不解析工程。要看框图/信号链路，请先把目录「拉回本地」再打开（下一版提供）。'
}

/** 把单页条数夹到宿主允许的区间 */
export function clampRemotePageSize(n: number): number {
  if (!Number.isFinite(n)) return REMOTE_PAGE_SIZE
  return Math.min(REMOTE_MAX_PAGE, Math.max(1, Math.floor(n)))
}

/** 拼接远端子路径（对齐 POSIX，不产生 `//`） */
export function joinRemotePath(dir: string, name: string): string {
  const base = dir.endsWith('/') ? dir.slice(0, -1) : dir
  return name.startsWith('/') ? name : `${base}/${name}`
}

/** 上一级；根 `/` 的上一级仍是 `/`（不返回 null，避免界面上出现"无处可去"） */
export function parentRemotePath(path: string): string {
  const p = path.endsWith('/') && path !== '/' ? path.slice(0, -1) : path
  if (p === '/' || p === '') return '/'
  const idx = p.lastIndexOf('/')
  return idx <= 0 ? '/' : p.slice(0, idx)
}

/** 面包屑：`/a/b/c` → [{name:'/',path:'/'},{name:'a',path:'/a'},…] */
export function remoteBreadcrumbs(path: string): { name: string; path: string }[] {
  const out = [{ name: '/', path: '/' }]
  let acc = ''
  for (const seg of path.split('/').filter(Boolean)) {
    acc += `/${seg}`
    out.push({ name: seg, path: acc })
  }
  return out
}

/** 体积展示（目录不给大小：SFTP 的目录 size 没有意义，显示成 `—`） */
export function formatRemoteSize(entry: RemoteEntry): string {
  if (entry.dir) return '—'
  const b = entry.size
  if (b < 1024) return `${b} B`
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`
  if (b < 1024 * 1024 * 1024) return `${(b / 1024 / 1024).toFixed(1)} MB`
  return `${(b / 1024 / 1024 / 1024).toFixed(2)} GB`
}

/** 时间展示：`YYYY-MM-DD HH:mm`（本地时区；0 表示未知） */
export function formatRemoteMtime(ms: number): string {
  if (!ms) return '—'
  const d = new Date(ms)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 一行元信息：`1.2 MB · 2026-11-13 10:22` */
export function entryMeta(entry: RemoteEntry): string {
  return `${formatRemoteSize(entry)} · ${formatRemoteMtime(entry.mtimeMs)}`
}

/**
 * 解析预算（P2 守卫，2026-12-10 实测）。
 *
 * 背景：用户把整个 `xsv_st`（3,715 文件 / 55.5 MB）拉回本地后点「打开本地镜像并解析」，
 * 应用直接卡死 —— 现有链路会把**所有** RTL 文件读进内存再建索引（`readFilesTolerant`
 * 没有文件数上限），几千文件就足以把渲染进程拖死。
 * 所以"切工程"之前必须先量一下：超了就要求缩小到子目录，而不是让用户等死。
 */
export const PARSE_BUDGET = { files: 3000, bytes: 200 * 1024 * 1024 } as const

/** 是否超出解析预算（文件数优先，其次总字节） */
export function exceedsParseBudget(
  counts: { files: number; bytes: number },
  budget: { files: number; bytes: number } = PARSE_BUDGET,
): boolean {
  return counts.files > budget.files || counts.bytes > budget.bytes
}

/** 给用户看的解释：超了多少、建议怎么做 */
export function parseBudgetMessage(
  counts: { files: number; bytes: number },
  budget: { files: number; bytes: number } = PARSE_BUDGET,
): string {
  const overFiles = counts.files > budget.files
  const overBytes = counts.bytes > budget.bytes
  const parts: string[] = []
  if (overFiles) parts.push(`文件数 ${counts.files} > 上限 ${budget.files}`)
  if (overBytes) parts.push(`体积 ${(counts.bytes / 1048576).toFixed(1)} MB > 上限 ${(budget.bytes / 1048576).toFixed(0)} MB`)
  return `这个目录超出解析预算（${parts.join('；')}），一次性加载会把界面卡死。建议先打开其中一个子目录。`
}
