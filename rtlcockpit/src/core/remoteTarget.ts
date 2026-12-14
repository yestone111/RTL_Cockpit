// 远程（SSH）工程 —— 纯逻辑：目标标识 / 路径规范化 / 越界判定 / 镜像范围 / 增量比对
//
// 为什么单独一层：这几件事都是**纯字符串/集合运算**，没有网络也能断言。
// SSH 真正的坑不在"能不能连上"，而在这些边界：`/a` 不能匹配 `/ab`、`..` 不能逃出根、
// `contrib` 要按**路径段**排除而不是子串、增量不能把"大小没变但内容变了"误判成没变。
// 全部做成纯函数后，冒烟测试能把这些口径钉死（宿主端只负责取样）。
//
// IN-01：本文件不碰 Node、不碰 DOM、不碰宿主 API。

/** 远程工程标识：连接 + 远端绝对路径 */
export interface RemoteTarget {
  /** 连接 id（用户在连接列表里起的名字，形如 `buildhost`） */
  connectionId: string
  /** 远端绝对路径，已规范化（POSIX，无尾斜杠，根为 `/`） */
  remotePath: string
}

/** 工程根 URI 前缀。前端只认这两种根：本地绝对路径（POSIX/盘符/UNC）或 `ssh://` */
export const REMOTE_ROOT_SCHEME = 'ssh://'

/** 连接 id 的合法字符：不允许 `/`、`:`、空格，避免与路径分隔冲突 */
const CONN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/

/**
 * 解析 `ssh://<连接id>/<远端绝对路径>`。
 *
 * 严格性说明：路径**必须**是绝对路径（SFTP 的 readdir 要绝对路径；`~` 由 UI 层先用
 * `realpath('.')` 展开成绝对路径再传进来，避免这里出现"有时能有时不能"的模糊语义）。
 * 任何不合法都返回 null，由调用方按"不是远程工程"处理 —— 宁可退化成示例工程，
 * 也不要拼出一个半对的路径去访问服务器。
 */
export function parseRemoteTarget(spec: string | null | undefined): RemoteTarget | null {
  if (typeof spec !== 'string' || !spec.startsWith(REMOTE_ROOT_SCHEME)) return null
  const rest = spec.slice(REMOTE_ROOT_SCHEME.length)
  const slash = rest.indexOf('/')
  if (slash <= 0) return null
  const connectionId = rest.slice(0, slash)
  if (!CONN_ID_RE.test(connectionId)) return null
  const normalized = normalizeRemotePath(rest.slice(slash))
  if (normalized === null) return null
  return { connectionId, remotePath: normalized }
}

/** 反向拼回 URI（路径里含空格时做最小百分号编码，保证能被 `parseRemoteTarget` 还原） */
export function formatRemoteTarget(target: RemoteTarget): string {
  const path = target.remotePath.replace(/%(?=[0-9A-Fa-f]{2})/g, '%25').replace(/ /g, '%20')
  return `${REMOTE_ROOT_SCHEME}${target.connectionId}${path}`
}

/**
 * 远端路径规范化（POSIX 语义）：
 *   · 合并连续 `/`、去掉结尾 `/`（根 `/` 除外）
 *   · 去掉 `.` 段
 *   · 处理 `..`：弹栈；**弹到根之外返回 null**（越界一律拒绝，不做"钳制到根"的宽容处理）
 *   · 非绝对路径（不以 `/` 开头）返回 null
 */
export function normalizeRemotePath(input: string): string | null {
  if (typeof input !== 'string' || !input.startsWith('/')) return null
  const out: string[] = []
  for (const seg of input.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') {
      if (out.length === 0) return null
      out.pop()
      continue
    }
    out.push(seg)
  }
  return out.length === 0 ? '/' : `/${out.join('/')}`
}

/**
 * `target` 是否在 `root` 之内（含 root 自身）。
 *
 * 必须按**路径段**判定：`/a` 是 `/ab` 的前缀，但 `/ab` 不在 `/a` 里。
 * 只比字符串前缀会把整个工程目录之外的兄弟目录放进来 —— 这是最典型的越界漏洞。
 */
export function isInsideRemoteRoot(root: string, target: string): boolean {
  const r = normalizeRemotePath(root)
  const t = normalizeRemotePath(target)
  if (r === null || t === null) return false
  if (r === '/') return true
  return t === r || t.startsWith(`${r}/`)
}

/** 镜像范围里的文件扩展名（默认只拉这些 —— RTL + 头文件 + 约束文件） */
export const MIRROR_SCOPE_EXTS: readonly string[] = ['.v', '.sv', '.svh', '.vh', '.vhd', '.sdc']

/** 默认排除的路径段（2026-12-10 与用户确认：contrib 默认排除；third_party 同理） */
export const DEFAULT_EXCLUDED_SEGMENTS: readonly string[] = [
  'contrib',      // 用户明确要求默认排除（外部 IP + qemu 生成代码，体积大）
  'third_party',  // 同上，通常嵌在 contrib 里，单独再挡一次
  '.git',
  'node_modules',
  'vobj',
  'simv.daidir',
]

/** 路径里是否含有被排除的**段**（子串匹配会把 `contrib_utils/` 误杀，必须按段） */
export function isExcludedPath(path: string, excluded: readonly string[] = DEFAULT_EXCLUDED_SEGMENTS): boolean {
  const segments = path.split('/').filter(Boolean)
  // 最后一段是文件名，不参与"目录名"排除（但 `.git` 这类目录段仍会被前面的段命中）
  const dirSegments = segments.slice(0, -1)
  return dirSegments.some((s) => excluded.includes(s))
}

/** 是否属于镜像默认范围：扩展名命中 且 不在排除目录里 */
export function isMirrorScopeFile(
  path: string,
  excluded: readonly string[] = DEFAULT_EXCLUDED_SEGMENTS,
): boolean {
  const lower = path.toLowerCase()
  const dot = lower.lastIndexOf('.')
  if (dot < 0) return false
  if (!MIRROR_SCOPE_EXTS.includes(lower.slice(dot))) return false
  return !isExcludedPath(path, excluded)
}

/** 镜像清单条目：只用 size + mtime 做增量判据（与 rsync 同口径，不做全量哈希） */
export interface ManifestEntry {
  size: number
  mtimeMs: number
}

/** 两次清单的差异；`removed` 表示远端已不存在的文件 */
export interface ManifestDiff {
  added: string[]
  changed: string[]
  removed: string[]
}

/**
 * 比对两份清单（键为**相对工程根**的 POSIX 路径）。
 *
 * 判据：路径不存在 → added；size 或 mtime 变了 → changed；本地有远端没有 → removed。
 * 只比 size 会漏掉"等长改写"（RTL 里很常见：改一个字母），所以 mtime 必须一起看。
 */
export function diffManifest(
  prev: Record<string, ManifestEntry>,
  next: Record<string, ManifestEntry>,
): ManifestDiff {
  const added: string[] = []
  const changed: string[] = []
  const removed: string[] = []
  for (const [path, entry] of Object.entries(next)) {
    const old = prev[path]
    if (!old) added.push(path)
    else if (old.size !== entry.size || old.mtimeMs !== entry.mtimeMs) changed.push(path)
  }
  for (const path of Object.keys(prev)) {
    if (!(path in next)) removed.push(path)
  }
  added.sort()
  changed.sort()
  removed.sort()
  return { added, changed, removed }
}

/** 拉取预估：把清单汇总成"文件数 / 总字节"，供确认框显示 */
export function summarizeManifest(entries: Record<string, ManifestEntry>): { files: number; bytes: number } {
  let files = 0
  let bytes = 0
  for (const e of Object.values(entries)) {
    files++
    bytes += Number.isFinite(e.size) ? e.size : 0
  }
  return { files, bytes }
}

/** 省流：人类可读的体积（确认框里显示） */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '?'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`
}

/**
 * 按**大小写不敏感**去重（Windows/macOS 落盘必做）。
 *
 * 2026-12-10 实测：xsv_st 里同时有 `bpu_ftq_connect.sv` 与 `BPU_FTQ_connect.sv`，
 * 拉到 Windows 同一目录会互相覆盖（丢一个文件），清单里也会出现"同键不同值"。
 * 规则：按出现顺序保留第一个，后面仅大小写不同的全部丢弃（由调用方如实报给用户）。
 */
export function dedupeCaseInsensitive(paths: readonly string[]): { kept: string[]; dropped: string[] } {
  const seen = new Set<string>()
  const kept: string[] = []
  const dropped: string[] = []
  for (const p of paths) {
    const key = p.toLowerCase()
    if (seen.has(key)) { dropped.push(p); continue }
    seen.add(key)
    kept.push(p)
  }
  return { kept, dropped }
}
