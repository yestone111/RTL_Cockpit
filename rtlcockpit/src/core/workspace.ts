// Workspace 抽象（支持示例工程与用户自选的本地工程）

import { API_BASE } from './apiBase'
import { isIgnoredPath, isRtlFile } from './fileTree'

export interface WorkspaceProvider {
  /** 工程根标识（相对名或绝对路径） */
  readonly root: string
  /** 是否为用户磁盘上的真实工程（绝对路径，可写回） */
  readonly writable: boolean
  /** 工程内 RTL 文件的相对路径列表 */
  listFiles(): Promise<string[]>
  readFile(relPath: string): Promise<string>
  /**
   * 按**绝对路径**读（2026-10-01）：用于跟随 `include 读取工程根之外的文件
   * （真实工程的 `rtl_prj/include/*.svh` 就在工程根的兄弟目录里）。
   * 只读；不支持绝对路径的 provider（如内置示例）可以不实现。
   */
  readAbsolute?(absPath: string): Promise<string | null>
  /**
   * 列出某个**绝对路径目录**下的条目名（文件+目录，非递归）。
   * 2026-10-01：`include 跟随用它**先确认存在再读** —— 直接试读不存在的路径会
   * 让浏览器控制台刷满 400（实测真实工程 186 条），既污染日志也掩盖真问题。
   * 目录不存在时返回 null（调用方只在"已由父目录列举确认存在"的目录上调用）。
   */
  browseAbsolute?(absDir: string): Promise<{ dirs: string[]; files: string[] } | null>
  writeFile?(relPath: string, content: string): Promise<void>
}

/** 示例工程：从 public/sample-rtl/ 拉取（只读，存内存） */
export class FetchWorkspace implements WorkspaceProvider {
  readonly writable = false
  constructor(private base = 'sample-rtl/') {}

  get root() { return this.base.replace(/\/$/, '') }

  async listFiles(): Promise<string[]> {
    const res = await fetch(this.base + 'manifest.json')
    if (!res.ok) throw new Error(`无法加载工程清单 ${this.base}manifest.json`)
    return (await res.json()) as string[]
  }
  async readFile(relPath: string): Promise<string> {
    const res = await fetch(this.base + relPath)
    if (!res.ok) throw new Error(`无法读取文件 ${relPath}`)
    return res.text()
  }
}

async function jsonOk(res: Response): Promise<any> {
  const j = await res.json().catch(() => ({}))
  if (!res.ok || j.ok === false) throw new Error(j.error || `请求失败 ${res.status}`)
  return j
}

/**
 * 用户自选工程：经 Vite fs-api 中间件访问本地真实目录（绝对路径）。
 * 文件路径为相对工程根的 POSIX 路径；读写时由中间件拼回绝对路径。
 */
export class FsApiWorkspace implements WorkspaceProvider {
  readonly writable = true
  constructor(readonly root: string) {}

  async listFiles(): Promise<string[]> {
    const j = await jsonOk(
      await fetch(`${API_BASE}/fs/tree?root=${encodeURIComponent(this.root)}`),
    )
    const paths = (j.paths as string[]) ?? []
    // 中间件用 “dir/” 标记目录；只保留文件。
    // 必须再按 RTL 扩展名过滤：真实工程里常夹带数 GB 的工具链产物
    // （ACE/Vivado 的 .db/.log/.hex/.acxdb 等），全量预读会拖垮浏览器、
    // 且任一超大文件读取失败会让整工程加载（含框图）永远建不起来。
    // ⚠ 本仓适配（合入 rtl-cockpit 大工程修复时）：`.sdc` 也要保留 ——
    // 结构闸门的 R5「时钟未在 SDC 中约束」与配置页的 SDC 选用都依赖它进 files
    // （补丁原样是"只留 RTL 扩展名"，会把 .sdc 一起滤掉 → R5 永远显示"跳过"）
    return paths.filter(p => !p.endsWith('/')
      && (isRtlFile(p) || /\.sdc$/i.test(p)) && !isIgnoredPath(p))
  }

  /** 非递归列目录（include 跟随用） */
  async browseAbsolute(absDir: string): Promise<{ dirs: string[]; files: string[] } | null> {
    try {
      const j = await jsonOk(await fetch(`${API_BASE}/fs/browse?dir=${encodeURIComponent(absDir)}`))
      return { dirs: (j.dirs as string[]) ?? [], files: (j.files as string[]) ?? [] }
    } catch {
      return null
    }
  }

  /** 只读绝对路径；不存在/读不到返回 null（include 跟随用，缺失不报错） */
  async readAbsolute(absPath: string): Promise<string | null> {
    try {
      const j = await jsonOk(await fetch(`${API_BASE}/fs/file?path=${encodeURIComponent(absPath)}`))
      return typeof j.content === 'string' ? j.content : null
    } catch {
      return null
    }
  }

  async readFile(relPath: string): Promise<string> {
    const abs = `${stripTrailingSep(this.root)}/${relPath}`
    const j = await jsonOk(
      await fetch(`${API_BASE}/fs/file?path=${encodeURIComponent(abs)}`),
    )
    return j.content as string
  }

  async writeFile(relPath: string, content: string): Promise<void> {
    const abs = `${stripTrailingSep(this.root)}/${relPath}`
    await jsonOk(await fetch(`${API_BASE}/fs/file`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: abs, content }),
    }))
  }
}

/**
 * 工程根是否为**绝对路径**（= 用户磁盘上的真实工程），而不是"示例工程名"。
 *
 * 2026-12-10（Windows 验收，R72）：原实现只认 `root.startsWith('/')`。
 * 于是 `C:\Users\…` / `D:\work\rtl_prj` 这类 Windows 绝对路径被判成相对名，
 * 交给 FetchWorkspace → `fetch('C:\\Users\\…/manifest.json')` 被浏览器解析成
 * `file:///C:/…` → "URL scheme file is not supported" → **整个工程加载失败**
 * （错误页只显示"工程加载失败 / Failed to fetch"，看不出根因）。
 * Linux 开发期用的是 POSIX 绝对路径，所以这个平台差异一直没暴露。
 *
 * 判据（三种都必须认，且都不能误伤相对名）：
 *   · POSIX 绝对路径：`/home/x/proj`
 *   · Windows 盘符：`C:\proj`、`D:/proj`（正反斜杠都认）
 *   · Windows UNC：`\\server\share\proj`
 */
export function isAbsoluteProjectRoot(root: string): boolean {
  if (!root) return false
  if (root.startsWith('/')) return true                 // POSIX
  if (/^[A-Za-z]:[\\/]/.test(root)) return true         // 盘符 + 分隔符（裸 `C:` 不算）
  if (/^\\\\[^\\]/.test(root)) return true              // UNC：\\server\share
  return false
}

/**
 * 去掉工程根结尾的路径分隔符，`/` 与 `\` 都认（Windows 根常以 `\` 结尾）。
 * 保底：`/` 与 `C:\` 这种"根本身"不能被削成空串或 `C:`。
 */
export function stripTrailingSep(root: string): string {
  const s = root.replace(/[\\/]+$/, '')
  if (!s || /^[A-Za-z]:$/.test(s)) return root
  return s
}

/** 按工程根标识创建对应 Workspace：绝对路径（POSIX / 盘符 / UNC）→ 真实工程，否则示例工程 */
export function createWorkspace(root: string): WorkspaceProvider {
  if (isAbsoluteProjectRoot(root)) return new FsApiWorkspace(root)
  return new FetchWorkspace(root.endsWith('/') ? root : `${root}/`)
}

/**
 * 并发受限、容错地批量读取工程文件：
 * - 单个文件读失败（权限、超大文件触发宿主大小护栏、二进制误判等）只跳过，
 *   绝不让整个工程（含结构框图）因为一个坏文件而永远加载不出来；
 * - 限制并发，避免一次打出成百上千个请求把浏览器同域连接池占满。
 */
export async function readFilesTolerant(
  ws: WorkspaceProvider,
  list: string[],
  concurrency = 8,
): Promise<{ map: Record<string, string>; failed: string[] }> {
  const map: Record<string, string> = {}
  const failed: string[] = []
  let idx = 0
  async function worker(): Promise<void> {
    while (idx < list.length) {
      const f = list[idx++]
      try {
        map[f] = await ws.readFile(f)
      } catch {
        failed.push(f)
      }
    }
  }
  const n = Math.max(1, Math.min(concurrency, list.length))
  await Promise.all(Array.from({ length: n }, worker))
  return { map, failed }
}

/**
 * 分批读工程文件：**让出事件循环**，界面不会被一次性读几千文件锁死。
 *
 * 与 `readFilesTolerant` 的区别（2026-12-10 实测）：
 *   · 后者并发 8 但**一口气不间断**跑完 —— 3,715 个文件时主线程被占满，用户看到的是"死机"；
 *   · 这里每批之间 `setTimeout(0)` 让浏览器有机会重绘（进度条、取消按钮才点得动）；
 *   · 提供 `onProgress` 与 `shouldStop`，把"加载中/已取消"变成可见状态。
 *
 * 注意：这只是**加载阶段**的让步，解析（建索引/建模型）仍是同步的。
 * 真正的"只解析打开的文件"是架构级改动（框图/信号链路天然需要全工程模型），不在本次范围。
 */
export async function readFilesBatched(
  ws: WorkspaceProvider,
  list: string[],
  opts: {
    batchSize?: number
    concurrency?: number
    onProgress?: (done: number, total: number) => void
    shouldStop?: () => boolean
  } = {},
): Promise<{ map: Record<string, string>; failed: string[]; stopped: boolean }> {
  const batchSize = Math.max(1, opts.batchSize ?? 120)
  const concurrency = Math.max(1, opts.concurrency ?? 8)
  const map: Record<string, string> = {}
  const failed: string[] = []
  let stopped = false
  let done = 0

  for (let start = 0; start < list.length; start += batchSize) {
    if (opts.shouldStop?.()) { stopped = true; break }
    const batch = list.slice(start, start + batchSize)
    let idx = 0
    const worker = async (): Promise<void> => {
      while (idx < batch.length) {
        const f = batch[idx++]
        try { map[f] = await ws.readFile(f) } catch { failed.push(f) }
        done++
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, batch.length) }, worker))
    opts.onProgress?.(done, list.length)
    // 让出主线程：没有这一步，进度条与"取消"按钮都渲染不出来
    await new Promise((r) => setTimeout(r, 0))
  }
  return { map, failed, stopped }
}
