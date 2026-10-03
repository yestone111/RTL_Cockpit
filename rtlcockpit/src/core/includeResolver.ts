// `include 跟随（纯逻辑 + 注入式读取，便于离线测试）
//
// 背景（2026-10-01 用户报）："include 的文件的信号关系，代码框架和信号流向都体现不出来"。
//
// 实测真实工程：77 处 `include 里
//   · 44 处指向**工程根之外**（`rtl/` 的兄弟目录 `rtl_prj/include/*.svh`）——文件就在盘上，
//     但工程只扫描所选的根目录，于是这些文件**从未进过 files**；
//   · 19 处指向工程内（如 `default_nettype.v`）——本来就在 files 里；
//   · 12 处指向未安装的工具链（`speedster7t/...`）——盘上没有，只能如实报出来。
// 后果：`include/ethernet_utils.svh` 里定义的模块（如 `acx_byte_order_reverse`）不在工程模型里，
// 实例化它的文件就成了黑盒：代码框架看不到子结构、信号流向解析不出端口方向。
//
// 本模块负责：扫描 `include → 按约定候选路径解析 → 读出内容 →（递归）跟随，
// 并把**找不到的**如实汇总（不能假装它们不存在）。

export interface IncludeRef {
  /** 发出 include 的文件（工程内展示路径） */
  from: string
  /** include 的原始目标字符串 */
  target: string
}

export interface IncludeCandidate {
  /** 载入后在工程里的展示路径（相对工程根；工程外以 `../` 开头） */
  key: string
  /** 磁盘绝对路径（交给 reader 读取） */
  abs: string
}

const INCLUDE_RE = /^\s*`include\s+"([^"]+)"|^\s*`include\s+<([^>]+)>/gm

/** 扫描所有已载入文件里的 `include（保留发出者，便于报告） */
export function scanIncludes(files: Record<string, string>): IncludeRef[] {
  const out: IncludeRef[] = []
  for (const [from, src] of Object.entries(files)) {
    for (const m of src.matchAll(INCLUDE_RE)) {
      const target = (m[1] ?? m[2] ?? '').trim()
      if (target) out.push({ from, target })
    }
  }
  return out
}

/** POSIX 式规范化（只做词法处理：`.`/`..`/重复斜杠），并保留开头的 `../` */
export function normalizeRel(p: string): string {
  const parts = p.split('/')
  const out: string[] = []
  for (const part of parts) {
    if (part === '' || part === '.') continue
    if (part === '..') {
      if (out.length > 0 && out[out.length - 1] !== '..') out.pop()
      else out.push('..')
      continue
    }
    out.push(part)
  }
  return out.join('/')
}

function joinRel(a: string, b: string): string {
  if (!a) return normalizeRel(b)
  return normalizeRel(`${a}/${b}`)
}

function dirOf(p: string): string {
  const i = p.lastIndexOf('/')
  return i < 0 ? '' : p.slice(0, i)
}

function baseOf(p: string): string {
  const i = p.lastIndexOf('/')
  return i < 0 ? p : p.slice(i + 1)
}

/** 把工程根的绝对路径与相对 key 拼成绝对路径（`..` 按词法回退） */
export function absOf(root: string, key: string): string {
  const r = root.replace(/\/+$/, '')
  const parts = r.split('/')
  for (const seg of normalizeRel(key).split('/')) {
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return parts.join('/')
}

/**
 * 候选路径（按优先级）。
 *
 * 约定来自真实工程的实测分布，顺序即"先近后远"：
 *   1. 相对**发出 include 的文件所在目录**（最常见）；
 *   2. 相对**工程根**；
 *   3. 相对**工程根的上一级**（工程根常是 `rtl/`，头文件放在同级 `include/`）；
 *   4. `<上一级>/include/`（本工程实际形态：`rtl_prj/include/*.svh`）；
 *   5. `<工程根>/include/`；
 *   6. 已载入文件里按**路径后缀/文件名**匹配（工具链 `-I` 之外的最后兜底）。
 */
export function candidatePaths(
  target: string,
  fromFile: string,
  root: string,
  loadedKeys: readonly string[] = [],
): IncludeCandidate[] {
  const t = target.replace(/^\.\//, '')
  const keys: string[] = []
  const push = (k: string): void => {
    const nk = normalizeRel(k)
    if (nk && !keys.includes(nk)) keys.push(nk)
  }
  push(joinRel(dirOf(fromFile), t))
  push(t)
  push(joinRel('..', t))
  push(joinRel('..', joinRel('include', t)))
  push(joinRel('include', t))
  // 兜底：已载入文件里按后缀匹配（target 可能带工具链前缀，而实际文件在别处）
  const suffix = `/${normalizeRel(t)}`
  for (const k of loadedKeys) {
    if (k === t || k.endsWith(suffix) || baseOf(k) === baseOf(t)) push(k)
  }
  return keys.map(key => ({ key, abs: absOf(root, key) }))
}

export interface IncludeClosureResult {
  /** 新载入的文件（展示路径 → 内容）；不含入参里已有的 */
  added: Record<string, string>
  /** include 了、但候选路径全都读不到的目标 */
  unresolved: IncludeRef[]
  /** 尝试过的绝对路径（便于排查"为什么没找到"） */
  tried: number
}

/**
 * 跟随 include 需要的**只读文件系统**能力。
 *
 * 关键设计（2026-10-01 修）：**先列目录确认存在、再读文件**。
 * 早期实现是"把候选路径逐个试读，读失败就算不存在"——但试读不存在的路径会让
 * 浏览器控制台刷满 400（实测真实工程 186 条），污染日志、掩盖真问题，也会拖慢加载
 * （每个候选一次 HTTP 往返）。列目录则只需很少几次请求，且**不会产生失败请求**。
 */
export interface IncludeFs {
  /** 列出目录下的条目名；目录不存在/读不到返回 null */
  list: (absDir: string) => Promise<{ dirs: string[]; files: string[] } | null>
  /** 读文件内容（只在已确认存在时调用） */
  read: (absFile: string) => Promise<string | null>
}

export interface IncludeClosureOptions {
  files: Record<string, string>
  /** 工程根（绝对路径）；空表示不支持（如内置示例工程），直接返回空结果 */
  root: string
  /** 只读文件系统能力（见 IncludeFs） */
  fs: IncludeFs
  /**
   * 工程根目录下**已知存在**的路径（来自工程扫描，如 fs/tree 的结果）。
   * 用来避免对不存在的目录发起列目录请求（同样是为了不产生 400）。
   */
  knownRootPaths?: readonly string[]
  /** 最多新增多少个文件（防止 include 扇出失控） */
  maxFiles?: number
  /** 最多跟随几层（防止环形 include） */
  maxRounds?: number
}

/**
 * 跟随 include 闭包：把能读到的被包含文件读进 `added`，读不到的进 `unresolved`。
 * 递归：新载入的文件自身也可能有 `include`。
 */
export async function loadIncludeClosure(opts: IncludeClosureOptions): Promise<IncludeClosureResult> {
  const empty: IncludeClosureResult = { added: {}, unresolved: [], tried: 0 }
  if (!opts.root) return empty
  const maxFiles = opts.maxFiles ?? 200
  const maxRounds = opts.maxRounds ?? 8

  const known: Record<string, string> = { ...opts.files }
  const added: Record<string, string> = {}
  const unresolved: IncludeRef[] = []
  const seen = new Set<string>()          // from::target 去重
  let tried = 0

  // ---- 目录列举缓存：只对"已确认存在"的目录发起请求 ----
  const listingCache = new Map<string, { dirs: string[]; files: string[] } | null>()
  const knownDirs = new Set<string>([opts.root, parentDir(opts.root)])
  // 工程扫描结果里出现过的目录都算已知存在
  for (const p of opts.knownRootPaths ?? []) {
    knownDirs.add(absOf(opts.root, p))
    knownDirs.add(absOf(opts.root, dirOf(p)))
  }
  const list = async (absDir: string): Promise<{ dirs: string[]; files: string[] } | null> => {
    if (listingCache.has(absDir)) return listingCache.get(absDir) ?? null
    if (!knownDirs.has(absDir)) { listingCache.set(absDir, null); return null }
    const r = await opts.fs.list(absDir)
    listingCache.set(absDir, r)
    if (r) for (const d of r.dirs) knownDirs.add(`${absDir === '/' ? '' : absDir}/${d}`)
    return r
  }

  /** 某个绝对路径是不是存在的文件（靠父目录列举判断，绝不试读） */
  const exists = async (absFile: string): Promise<boolean> => {
    const dir = parentDir(absFile)
    const r = await list(dir)
    if (!r) return false
    return r.files.includes(baseOf(absFile))
  }

  let queue = scanIncludes(opts.files)
  for (let round = 0; round < maxRounds && queue.length > 0; round++) {
    const batch = queue
    queue = []
    for (const ref of batch) {
      const id = `${ref.from}::${ref.target}`
      if (seen.has(id)) continue
      seen.add(id)
      const cands = candidatePaths(ref.target, ref.from, opts.root, Object.keys(known))
      let hitKey: string | null = null
      for (const c of cands) {
        if (known[c.key] !== undefined) { hitKey = c.key; break }
        tried++
        if (!(await exists(c.abs))) continue
        const content = await opts.fs.read(c.abs)
        if (content === null) continue
        known[c.key] = content
        added[c.key] = content
        hitKey = c.key
        break
      }
      if (!hitKey) { unresolved.push(ref); continue }
      if (Object.keys(added).length >= maxFiles) break
      queue.push(...scanIncludes({ [hitKey]: known[hitKey] }))
    }
  }
  return { added, unresolved, tried }
}

function parentDir(abs: string): string {
  const norm = abs.replace(/\/+$/, '')
  const i = norm.lastIndexOf('/')
  return i <= 0 ? '/' : norm.slice(0, i)
}
