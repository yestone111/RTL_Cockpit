// Vibe Coding 的**原生工具**（2026-10-01，用户明确要求"像正常 agent 那样工作"）
//
// 设计要点：
//   · 工具**按调用**下发（`GenerateOptions.tools`），不注册到宿主全局工具面 ——
//     其它 agent 看到的工具集不受影响（设计稿 D3 的顾虑就此绕开）；
//   · 工具**在客户端执行**：工程文件本来就在内存里（`files`），读/搜/列全是本地操作，
//     写操作走既有的 `/api/rtlcockpit/fs/file`（它已经有"示例工程只读"的红线）；
//   · 写权限按用户拍板的边界：**仅允许新建**（工程根内、不覆盖已有文件）。
//
// 返回给模型的文本都带"文件:行号"，便于它引用与继续追问。

import { searchProject, SEARCH_LIMITS, type ProjectSearchHit } from './projectSearch'
import type { Project } from './project'
import { buildSignalIndex } from './signalIndex'

/** 单个工具的声明（形状即 `GenerateOptions.tools` 的 `ToolSchema`） */
export interface AgentToolSchema {
  name: string
  description: string
  parameters: Record<string, unknown>
}

/** 工具执行所需的上下文（由 UI 注入；核心不碰 localStorage / fetch） */
export interface AgentToolCtx {
  /** 工程内全部文件（相对路径 → 内容） */
  files: Record<string, string>
  /** 已解析的工程（module_summary 用；没准备好可以不给） */
  project?: Project
  /** 当前打开的文件（read_file 缺省目标） */
  activeFile?: string
  /** 工程根绝对路径（写操作的安全围栏；没有则视为不可写） */
  root?: string
  /** 是否可写（示例工程 = false） */
  writable: boolean
  /** 写文件（由 UI 提供；实现里有"只读工程"与"不覆盖"两道闸） */
  createFile: (path: string, content: string) => Promise<void>
}

export interface AgentToolResult {
  /** 给模型看的结果文本 */
  text: string
  /** 是否失败（会以 isError 回给模型，让它自己纠正） */
  isError?: boolean
}

/** 单次 read_file 最多返回多少行（防止一口吃掉上下文预算） */
export const READ_FILE_MAX_LINES = 400
/** 单次 search_project 最多返回多少条命中 */
export const SEARCH_MAX_HITS = 30

/**
 * 工具清单。
 *
 * 描述遵循"说行为、不说实现"的原则（模型只看得到 name/description/parameters）：
 * 什么时候用、参数含义、边界条件写清楚，冗余的实现细节不写。
 */
export const AGENT_TOOL_SCHEMAS: AgentToolSchema[] = [
  {
    name: 'read_file',
    description:
      '读取工程内某个文件的内容（按行号返回）。用于查看当前文件之外的模块、' +
      '接口定义、参数文件等。一次最多返回 400 行，超出需用 start/end 分批读取。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '工程内相对路径，例如 ebl/ffn_seq.sv；省略则读当前打开的文件' },
        start: { type: 'number', description: '起始行（1 基，含）；省略则从第 1 行开始' },
        end: { type: 'number', description: '结束行（1 基，含）；省略则到文件末尾（但受 400 行上限约束）' },
      },
      required: [],
    },
  },
  {
    name: 'search_project',
    description:
      '在整个工程内做**整词**搜索（跨所有文件），返回 文件:行号 与命中行原文。' +
      '用于找"某个信号/模块/参数在哪些地方被定义或使用"。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '要搜索的标识符（整词匹配，例如 rtn_now）' },
        maxHits: { type: 'number', description: '最多返回多少条命中（默认 30）' },
      },
      required: ['query'],
    },
  },
  {
    name: 'list_files',
    description:
      '列出工程内的文件（相对路径 + 行数），可按子串过滤。用于先了解工程结构、' +
      '找到可能相关的文件再 read_file。',
    parameters: {
      type: 'object',
      properties: {
        filter: { type: 'string', description: '路径子串过滤，例如 ffn 或 .svh' },
      },
      required: [],
    },
  },
  {
    name: 'module_summary',
    description:
      '给出某个模块的结构摘要：所在文件与行范围、端口（方向/位宽/行号）、子实例、' +
      '信号数量。用于在不读全文的情况下了解一个模块的接口与组成。',
    parameters: {
      type: 'object',
      properties: {
        module: { type: 'string', description: '模块名（精确匹配）' },
      },
      required: ['module'],
    },
  },
  {
    name: 'create_file',
    description:
      '在**工程根目录内新建**一个文件（例如新模块 .sv、约束或说明文件）。' +
      '**不会覆盖任何已存在的文件**；若要修改已有文件，请把内容放在回复里让用户在 diff 界面确认。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '工程内相对路径，例如 ffn/ffn_new_stage.sv' },
        content: { type: 'string', description: '文件的完整内容' },
      },
      required: ['path', 'content'],
    },
  },
]

/** 把 `arguments`（JSON 字符串）解析成对象；解析失败给出可读错误 */
function parseArgs(raw: string): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  const t = (raw ?? '').trim()
  if (!t) return { ok: true, args: {} }
  try {
    const v = JSON.parse(t)
    if (v === null || typeof v !== 'object' || Array.isArray(v)) {
      return { ok: false, error: `参数必须是 JSON 对象，收到：${t.slice(0, 80)}` }
    }
    return { ok: true, args: v as Record<string, unknown> }
  } catch (e) {
    return { ok: false, error: `参数不是合法 JSON：${e instanceof Error ? e.message : String(e)}` }
  }
}

/** 路径规范化 + 安全校验：只允许工程内相对路径 */
/**
 * 工具调用的"指纹"（2026-10-01，R29）：同名 + 同参数视为**重复调用**。
 *
 * 背景：agent 循环里模型有时会重复要同一份内容（尤其在上限附近），白烧一步。
 * 参数按 **键排序** 后序列化 —— 模型偶尔会换个键序发同样的参数。
 */
export function toolCallKey(name: string, rawArgs: string | undefined | null): string {
  let normalized = (rawArgs ?? '').trim()
  try {
    const parsed = JSON.parse(normalized) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const kv = Object.entries(parsed as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, v] as const)
      normalized = JSON.stringify(Object.fromEntries(kv))
    }
  } catch {
    // 参数不是合法 JSON（模型偶发）：退化成原文比较
  }
  return `${name}::${normalized}`
}

/** 重复调用时给模型的提示（而不是再执行一次） */
export function duplicateCallNotice(name: string): string {
  return `（本次 ${name} 的调用与此前完全相同，已跳过重复执行；结果同上。`
    + '如果信息已足够，请直接给出结论。）'
}

export function normalizeProjectPath(raw: unknown): { ok: true; path: string } | { ok: false; error: string } {
  const p = typeof raw === 'string' ? raw.trim().replace(/^\.\//, '') : ''
  if (!p) return { ok: false, error: '缺少 path 参数' }
  if (p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p)) return { ok: false, error: `只允许工程内相对路径，不接受绝对路径：${p}` }
  const segs = p.split('/')
  if (segs.some(s => s === '..' || s === '')) return { ok: false, error: `路径里不允许出现 ".." 或空段：${p}` }
  return { ok: true, path: segs.join('/') }
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : undefined
}

/** 渲染命中行（给模型的紧凑格式） */
function renderHits(hits: ProjectSearchHit[]): string {
  let last = ''
  const out: string[] = []
  for (const h of hits) {
    if (h.file !== last) { out.push(h.file); last = h.file }
    out.push(`  L${h.line}  ${h.text}`)
  }
  return out.join('\n')
}

/**
 * 执行一次工具调用。
 *
 * 约定：**任何失败都返回 `isError: true` + 可读原因**（而不是抛异常）——
 * 模型据此自我纠正（例如路径写错、文件不存在、试图覆盖已有文件）。
 */
export async function runAgentTool(
  name: string,
  rawArgs: string,
  ctx: AgentToolCtx,
): Promise<AgentToolResult> {
  const parsed = parseArgs(rawArgs)
  if (!parsed.ok) return { text: parsed.error, isError: true }
  const a = parsed.args

  switch (name) {
    case 'read_file': {
      const want = typeof a.path === 'string' && a.path.trim() ? a.path : ctx.activeFile
      if (!want) return { text: '没有指定 path，且当前没有打开的文件', isError: true }
      const norm = normalizeProjectPath(want)
      if (!norm.ok) return { text: norm.error, isError: true }
      const src = ctx.files[norm.path]
      if (src === undefined) {
        // 相近建议：同目录优先、其次同名文件（对"路径写错一点"最有用）
        const keys = Object.keys(ctx.files)
        const dir = norm.path.includes('/') ? norm.path.slice(0, norm.path.lastIndexOf('/')) : ''
        const base = norm.path.split('/').pop() ?? norm.path
        const sameDir = dir ? keys.filter(f => f.startsWith(`${dir}/`)) : []
        const sameBase = keys.filter(f => (f.split('/').pop() ?? '') === base)
        const near = [...new Set([...sameBase, ...sameDir])].slice(0, 5)
        return {
          text: `工程内没有 ${norm.path}。`
            + (near.length ? `同目录/同名的有：${near.join('、')}` : '可用 list_files 查看全部文件。'),
          isError: true,
        }
      }
      const lines = src.split('\n')
      const start = Math.max(1, num(a.start) ?? 1)
      const end = Math.min(lines.length, num(a.end) ?? lines.length)
      if (start > lines.length) {
        return { text: `${norm.path} 只有 ${lines.length} 行，start=${start} 超出范围`, isError: true }
      }
      const capped = Math.min(end, start + READ_FILE_MAX_LINES - 1)
      const body = lines.slice(start - 1, capped).map((l, i) => `${start + i}\t${l}`).join('\n')
      const tail = capped < end || capped < lines.length
        ? `\n…（本次只返回第 ${start}–${capped} 行，共 ${lines.length} 行；可再用 start/end 继续读）`
        : ''
      return { text: `${norm.path}（第 ${start}–${capped} 行 / 共 ${lines.length} 行）\n${body}${tail}` }
    }

    case 'search_project': {
      const q = typeof a.query === 'string' ? a.query.trim() : ''
      if (!q) return { text: '缺少 query 参数', isError: true }
      const maxHits = Math.max(1, Math.min(num(a.maxHits) ?? SEARCH_MAX_HITS, 100))
      const r = searchProject(ctx.files, [q], ctx.activeFile, { ...SEARCH_LIMITS, maxHits, maxTerms: 1 })
      if (r.total === 0) return { text: `全工程搜索「${q}」：没有任何命中（确认下拼写，或用 list_files 看看工程结构）` }
      return {
        text: `全工程搜索「${q}」：命中 ${r.total} 处，来自 ${r.files.length} 个文件` +
          `${r.truncated ? `（只列前 ${r.hits.length} 条）` : ''}\n${renderHits(r.hits)}`,
      }
    }

    case 'list_files': {
      const filter = typeof a.filter === 'string' ? a.filter.trim().toLowerCase() : ''
      const all = Object.keys(ctx.files).sort()
      const hit = filter ? all.filter(f => f.toLowerCase().includes(filter)) : all
      if (hit.length === 0) return { text: `没有匹配「${filter}」的文件（工程内共 ${all.length} 个文件）` }
      const shown = hit.slice(0, 200)
      const lines = shown.map(f => `${f}\t${(ctx.files[f] ?? '').split('\n').length} 行`)
      return {
        text: `工程内共 ${all.length} 个文件${filter ? `，匹配「${filter}」的有 ${hit.length} 个` : ''}：\n${lines.join('\n')}` +
          (hit.length > shown.length ? `\n…（只列前 ${shown.length} 个）` : ''),
      }
    }

    case 'module_summary': {
      const mod = typeof a.module === 'string' ? a.module.trim() : ''
      if (!mod) return { text: '缺少 module 参数', isError: true }
      if (!ctx.project) return { text: '工程还没解析完成，暂时无法给出模块摘要', isError: true }
      const defs = ctx.project.moduleIndex.get(mod) ?? []
      if (defs.length === 0) {
        const names = ctx.project.allModules.map(m => m.moduleName)
        const near = names.filter(n => n.toLowerCase().includes(mod.toLowerCase())).slice(0, 5)
        return { text: `工程里没有模块 ${mod}。` + (near.length ? `相近的：${near.join('、')}` : ''), isError: true }
      }
      const m = defs[0]
      const src = ctx.files[m.file] ?? ''
      const idx = src ? buildSignalIndex(m, src) : null
      const ports = m.ports.map(p => `  ${p.dir}${p.width ? ` [${p.width}]` : ''} ${p.name}`).join('\n')
      const insts = m.instances.map(i => `  ${i.instanceName} : ${i.moduleName}`).join('\n')
      return {
        text: [
          `模块 ${m.moduleName}（${m.file} 第 ${m.lineRange[0]}–${m.lineRange[1]} 行）`,
          `端口 ${m.ports.length} 个：`, ports || '  (无)',
          `子实例 ${m.instances.length} 个：`, insts || '  (无)',
          idx ? `内部信号 ${idx.signals.length} 个` : '',
        ].filter(Boolean).join('\n'),
      }
    }

    case 'create_file': {
      const norm = normalizeProjectPath(a.path)
      if (!norm.ok) return { text: norm.error, isError: true }
      const content = typeof a.content === 'string' ? a.content : ''
      if (!content.trim()) return { text: 'content 为空，不创建空文件', isError: true }
      if (!ctx.writable || !ctx.root) {
        return { text: '当前工程是只读的（内置示例工程），不能新建文件', isError: true }
      }
      if (ctx.files[norm.path] !== undefined) {
        return {
          text: `工程内已存在 ${norm.path}，**不会覆盖**。请换个路径，或把修改内容放在回复里让用户在 diff 界面确认。`,
          isError: true,
        }
      }
      try {
        await ctx.createFile(norm.path, content)
      } catch (e) {
        return { text: `新建失败：${e instanceof Error ? e.message : String(e)}`, isError: true }
      }
      const n = content.split('\n').length
      return { text: `已新建 ${norm.path}（${n} 行 / ${content.length} 字节）。` }
    }

    default:
      return { text: `未知工具：${name}（可用：${AGENT_TOOL_SCHEMAS.map(t => t.name).join('、')}）`, isError: true }
  }
}
