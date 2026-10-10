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
    const abs = `${this.root.replace(/\/$/, '')}/${relPath}`
    const j = await jsonOk(
      await fetch(`${API_BASE}/fs/file?path=${encodeURIComponent(abs)}`),
    )
    return j.content as string
  }

  async writeFile(relPath: string, content: string): Promise<void> {
    const abs = `${this.root.replace(/\/$/, '')}/${relPath}`
    await jsonOk(await fetch(`${API_BASE}/fs/file`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: abs, content }),
    }))
  }
}

/** 按工程根标识创建对应 Workspace：绝对路径→真实工程，否则示例工程 */
export function createWorkspace(root: string): WorkspaceProvider {
  if (root.startsWith('/')) return new FsApiWorkspace(root)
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
