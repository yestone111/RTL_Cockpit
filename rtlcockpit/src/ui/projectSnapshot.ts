// 工程快照（IndexedDB）：把"读文件 + buildProject"的结果存下来，下次进入直接水合。
//
// 实测背景（2026-12-10，xsv_st 3,715 文件 / 55 MB）：
//   · 打开一次 ≈ 9–14 s：读文件 3.7 s + buildProject 2.6 s + 首帧布局若干秒；
//   · 之前想把 `moduleInsights` 也塞进 IndexedDB，直接 `Data cannot be cloned, out of memory`
//     —— 所以**只存这一层**（文件内容 + 工程模型），insights 已改成按需算。
//
// 存什么、为什么这么存：
//   · `project` 里有 4 个 Map（moduleIndex / nodeByPath / nodesByFile / parentOf）且节点互相引用；
//     直接 JSON 化会重复膨胀，所以**只存树根 `roots` + allModules + moduleIndex**，
//     其余三个 Map 在读取时由树结构重建（20 行，见 hydrateProject）。
//   · `files` 是 55 MB 的字符串表，JSON 化后作为**一个字符串**存 —— 分条存要几千次 put，反而更慢。
//
// 安全阀：版本号 + 内容摘要不匹配 → 一律当没有（宁可重算，也不要拿旧模型渲染错误结果）。
// 任何异常（配额、clone 失败、格式变了）都被吞掉并回退到正常解析流程。

import type { InstanceNode, ModuleInfo } from '../core/types'
import type { Project } from '../core/project'

const DB_NAME = 'rtlcockpit-snapshot'
const STORE = 'snapshots'
const DB_VERSION = 1
/** 结构变了就抬版本，旧快照自动失效 */
export const SNAPSHOT_SCHEMA = 'v2'
/** 超过这个体积就不存（避免把 100+ MB 写进 IndexedDB 拖慢一切） */
const MAX_SNAPSHOT_BYTES = 80 * 1024 * 1024

interface ProjectLike {
  allModules: ModuleInfo[]
  roots: InstanceNode[]
  moduleIndex: Map<string, ModuleInfo[]>
}

interface SnapshotRow {
  schema: string
  digest: string
  savedAt: number
  bytes: number
  treePaths: string[]
  filesJson: string
  projectJson: string
}

function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IndexedDB 打开失败'))
  })
}

function keyOf(projectRoot: string): string {
  return `${SNAPSHOT_SCHEMA}|${projectRoot}`
}

/**
 * 摘要只能用**路径集合**：要拿"内容摘要"就得先把几千个文件读完，那等于把优化抵消掉。
 *
 * 因此快照的失效判据是「文件列表变了」+「超过 TTL」+「应用内保存过」；
 * **不覆盖"外部改文件但路径没变"** —— 这个取舍写在这里，别再猜。
 */
export function digestOfPaths(list: readonly string[]): string {
  const keys = [...list].sort()
  let h = 0
  for (const k of keys) for (let i = 0; i < k.length; i++) h = (h * 31 + k.charCodeAt(i)) >>> 0
  return `${SNAPSHOT_SCHEMA}:${keys.length}:${h}`
}

/** 快照有效期：v2 起判据是工程签名（size+mtime），TTL 只是兜底 —— 一天足够 */
export const SNAPSHOT_TTL_MS = 24 * 60 * 60_000

/** 写快照（异步、失败静默；体积超限直接放弃） */
export async function saveSnapshot(
  projectRoot: string,
  digest: string,
  files: Record<string, string>,
  treePaths: string[],
  project: ProjectLike,
): Promise<void> {
  try {
    const filesJson = JSON.stringify(files)
    const projectJson = JSON.stringify({
      allModules: project.allModules,
      roots: project.roots,
      moduleIndex: [...project.moduleIndex],
    })
    const bytes = filesJson.length + projectJson.length
    if (bytes > MAX_SNAPSHOT_BYTES) {
      console.info(`[rtlcockpit][snapshot] 跳过：${(bytes / 1048576).toFixed(0)} MB 超过上限`)
      return
    }
    const db = await idb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).put({
        schema: SNAPSHOT_SCHEMA, digest, savedAt: Date.now(), bytes,
        treePaths, filesJson, projectJson,
      } as SnapshotRow, keyOf(projectRoot))
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    db.close()
    console.info(`[rtlcockpit][snapshot] 已保存 ${(bytes / 1048576).toFixed(1)} MB`)
  } catch (e) {
    console.warn('[rtlcockpit][snapshot] 保存失败：', e instanceof Error ? e.message : String(e))
  }
}

/** 由树结构重建三个派生 Map（不重复存节点，避免 JSON 膨胀）。导出供冒烟断言。 */
export function hydrateProject(
  roots: InstanceNode[], allModules: ModuleInfo[], moduleIndexEntries: [string, ModuleInfo[]][],
): Project {
  const nodeByPath = new Map<string, InstanceNode>()
  const nodesByFile = new Map<string, InstanceNode[]>()
  const parentOf = new Map<string, InstanceNode>()
  const walk = (n: InstanceNode, parent: InstanceNode | null): void => {
    nodeByPath.set(n.pathId, n)
    const arr = nodesByFile.get(n.file) ?? []
    arr.push(n)
    nodesByFile.set(n.file, arr)
    if (parent) parentOf.set(n.pathId, parent)
    for (const c of n.children ?? []) walk(c, n)
  }
  for (const r of roots) walk(r, null)
  return {
    allModules,
    roots,
    nodeByPath,
    nodesByFile,
    parentOf,
    moduleIndex: new Map(moduleIndexEntries),
  }
}

/** 读快照；摘要不匹配 / 版本不符 / 解析失败 → null（调用方走正常解析） */
export async function loadSnapshot(
  projectRoot: string, digest: string,
): Promise<{ files: Record<string, string>; treePaths: string[]; project: Project } | null> {
  try {
    const db = await idb()
    const row = await new Promise<SnapshotRow | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readonly')
      const req = tx.objectStore(STORE).get(keyOf(projectRoot))
      req.onsuccess = () => resolve(req.result as SnapshotRow | undefined)
      req.onerror = () => reject(req.error)
    })
    db.close()
    if (!row || row.schema !== SNAPSHOT_SCHEMA) return null
    if (Date.now() - row.savedAt > SNAPSHOT_TTL_MS) { console.info('[rtlcockpit][snapshot] 已过期，重新解析'); return null }
    if (row.digest !== digest) {
      console.info('[rtlcockpit][snapshot] 工程签名变了，重新解析')
      return null
    }
    const files = JSON.parse(row.filesJson) as Record<string, string>
    const proj = JSON.parse(row.projectJson) as {
      allModules: ModuleInfo[]; roots: InstanceNode[]; moduleIndex: [string, ModuleInfo[]][]
    }
    const project = hydrateProject(proj.roots, proj.allModules, proj.moduleIndex)
    console.info(`[rtlcockpit][snapshot] 命中快照（${(row.bytes / 1048576).toFixed(1)} MB，${Object.keys(files).length} 文件）`)
    return { files, treePaths: row.treePaths ?? [], project }
  } catch (e) {
    console.warn('[rtlcockpit][snapshot] 读取失败，回退正常解析：', e instanceof Error ? e.message : String(e))
    return null
  }
}

/** 清空所有快照 */
export async function clearSnapshots(): Promise<void> {
  try {
    const db = await idb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).clear()
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    db.close()
  } catch { /* 忽略 */ }
}
