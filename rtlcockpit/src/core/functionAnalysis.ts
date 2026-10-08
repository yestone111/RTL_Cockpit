// 模块**功能**分析（由 DSH 当前模型生成，2026-10-01）
//
// 背景：详情面板的"功能描述"一直来自 `describe.ts` 的确定性模板（端口数/子实例数/逻辑分组），
// 用户反馈："只描述了接口情况，没有真正描述该模块的功能"。
// 本模块负责：把模块**喂给模型**、把模型回答**解析成可缓存的条目**并做失效判断。
//
// 三条设计约束：
//   · 纯逻辑（不碰 fetch / localStorage），便于冒烟断言；
//   · 一次请求分析**一批**模块（默认 8 个）—— 66 个模块若逐个调用既慢又贵；
//   · 严格 JSON 输出 + **容错解析**（模型偶尔会带 ```json 围栏或多余说明）。

import type { ModuleInfo } from './types'

/** 一个模块的功能分析结果 */
export interface ModuleFunctionEntry {
  /** 功能描述正文（中文，若干句） */
  text: string
  /** 生成时间（epoch ms），UI 显示"什么时候分析的" */
  at: number
  /** 产出它的模型（provider/model，便于溯源） */
  model?: string
  /** 生成时的模块源码指纹：变了就说明结果可能过时 */
  digest: string
}

/** key = `file::module`，与信号/详情的定位口径一致 */
export type ModuleFunctionMap = Record<string, ModuleFunctionEntry>

export function moduleKey(file: string, module: string): string {
  return `${file}::${module}`
}

/** 短哈希（FNV-1a）：模块源码指纹，用于"源码变了就重分析" */
export function digestOf(text: string): string {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** 取模块自身的源码文本（按行范围），并据此算指纹 */
export function moduleSourceText(source: string, mod: ModuleInfo): string {
  const lines = source.split('\n')
  const from = Math.max(0, mod.lineRange[0] - 1)
  const to = Math.min(lines.length, mod.lineRange[1])
  return lines.slice(from, to).join('\n')
}

export function moduleDigest(source: string, mod: ModuleInfo): string {
  return digestOf(moduleSourceText(source, mod))
}

/** 已有结果是否**过时**（模块源码变了，或没有 digest —— 老版本数据） */
export function isStale(entry: ModuleFunctionEntry | undefined, digest: string): boolean {
  if (!entry) return true
  return entry.digest !== digest
}

/* ------------------------------------------------------------------ */
/* 提示词与批处理                                                       */
/* ------------------------------------------------------------------ */

/** 一批分析多少个模块（一次模型调用） */
export const ANALYSIS_BATCH_SIZE = 8
/** 每个模块最多带多少行源码给模型（防止一批就把上下文吃光） */
export const ANALYSIS_EXCERPT_LINES = 140

export function chunkModules<T>(items: readonly T[], size: number = ANALYSIS_BATCH_SIZE): T[][] {
  const n = Math.max(1, Math.floor(size))
  const out: T[][] = []
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n))
  return out
}

/** 交给模型分析的单个模块素材 */
export interface AnalysisItem {
  mod: ModuleInfo
  /** 模块源码（内部会按 ANALYSIS_EXCERPT_LINES 截断） */
  source: string
  /** 已有的确定性描述（模板），作为"结构事实"的补充 */
  roughSummary?: string
  /** 内部逻辑分组摘要（如"🔁 时序逻辑 3 处"） */
  logicHints?: string[]
}

/** 渲染一个模块的素材块 */
export function renderAnalysisItem(it: AnalysisItem): string {
  const m = it.mod
  const ports = m.ports.map(p => `  ${p.dir}${p.width ? ` [${p.width}]` : ''} ${p.name}`).join('\n')
  const insts = m.instances.map(i => `  ${i.instanceName} : ${i.moduleName}`).join('\n')
  const body = moduleSourceText(it.source, m).split('\n')
  const excerpt = body.slice(0, ANALYSIS_EXCERPT_LINES).join('\n')
  const trunc = body.length > ANALYSIS_EXCERPT_LINES
    ? `\n…（源码共 ${body.length} 行，上面只给了前 ${ANALYSIS_EXCERPT_LINES} 行）`
    : ''
  return [
    `### 模块 ${m.moduleName}（文件 ${m.file}，第 ${m.lineRange[0]}–${m.lineRange[1]} 行）`,
    it.roughSummary ? `结构事实：${it.roughSummary}` : '',
    it.logicHints && it.logicHints.length > 0 ? `内部逻辑分组：${it.logicHints.join('、')}` : '',
    `端口（${m.ports.length}）：`, ports || '  (无)',
    `子实例（${m.instances.length}）：`, insts || '  (无)',
    '源码：', '```verilog', excerpt + trunc, '```',
  ].filter(Boolean).join('\n')
}

export interface AnalysisPrompt {
  /** 完整提问文本（分析指令 + 素材）。放进 user 消息，避免改动固定的 system 提示词。 */
  text: string
  /** 本批模块名（解析回答时用来对齐 key） */
  moduleNames: string[]
}

/**
 * 构造一批模块的分析提问。
 *
 * 要点：
 *   · **只依据给出的材料**（明确禁止臆造），信息不足要直说；
 *   · 输出严格 JSON（模块名 → 描述），描述长度有界（40–200 字），便于缓存与展示；
 *   · 描述要覆盖"做什么/数据通路/关键控制/与相邻模块关系"，而不是复述端口表。
 */
export function buildAnalysisPrompt(items: AnalysisItem[]): AnalysisPrompt {
  const names = items.map(it => it.mod.moduleName)
  const head = [
    '请为下面每个 RTL 模块写一段**功能描述**，并严格按 JSON 返回。',
    '',
    '要求：',
    '1. 说明这个模块**做什么**：在系统里承担什么职责、处理什么数据；',
    '2. 概括**主要数据通路**（输入怎么被加工成输出）与**关键控制/状态**（状态机、计数器、握手、使能）；',
    '3. 若能与相邻模块的关系说清楚（被谁驱动、驱动谁），用一句话点出；',
    '4. **只依据下面给出的端口表、子实例与源码**，不要臆造；信息不足就写"无法从代码判断……"；',
    '5. 每个模块 **40–200 字**，中文，不要复述端口清单，不要 Markdown 标题；',
    '6. 输出**严格 JSON**（不要代码围栏、不要多余解释）：',
    '   {"模块名": "功能描述", ...} —— 键必须是下面出现的模块名。',
    '',
    ...items.map(renderAnalysisItem),
  ].join('\n')
  return { text: head, moduleNames: names }
}

/** 从 markdown 文本里提取全部三引号代码块（去尾部空行） */
function extractFences(text: string): string[] {
  const out: string[] = []
  const re = /```[^\n`]*\n([\s\S]*?)```/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) out.push(m[1])
  return out
}

/** 从可能在正文里的 JSON 对象中挑出**最大的**那个（模型常爱加解释） */
function largestJsonObject(text: string): Record<string, unknown> | null {
  const candidates: string[] = []
  let depth = 0
  let start = -1
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') { if (depth === 0) start = i; depth++ }
    else if (text[i] === '}') {
      depth--
      if (depth === 0 && start >= 0) candidates.push(text.slice(start, i + 1))
      if (depth < 0) depth = 0
    }
  }
  let best: Record<string, unknown> | null = null
  let bestLen = -1
  for (const c of candidates) {
    try {
      const v = JSON.parse(c) as Record<string, unknown>
      if (v && typeof v === 'object' && !Array.isArray(v) && c.length > bestLen) { best = v; bestLen = c.length }
    } catch { /* 跳过非法片段 */ }
  }
  return best
}

/**
 * 解析模型的回答 → 模块名 → 描述。
 *
 * 容错：优先找 ```json 围栏里的对象，其次全文找 JSON，再不行按"模块名: 描述"逐行兜底。
 * 只保留 `expectNames` 里出现的模块（防止模型凭空多写模块名）。
 */
export function parseAnalysisResponse(text: string, expectNames: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {}
  const want = new Set(expectNames)
  const take = (obj: Record<string, unknown> | null): boolean => {
    if (!obj) return false
    let hit = 0
    for (const [k, v] of Object.entries(obj)) {
      if (!want.has(k)) continue
      if (typeof v === 'string' && v.trim()) { out[k] = v.trim(); hit++ }
    }
    return hit > 0
  }
  for (const fence of extractFences(text)) {
    if (take(largestJsonObject(fence))) return out
  }
  if (take(largestJsonObject(text))) return out
  // 兜底：逐行 "模块名: 描述" / "模块名：描述"
  for (const line of text.split('\n')) {
    const m = /^\s*[-*]?\s*"?([A-Za-z_]\w*)"?\s*[:：]\s*(.+?)\s*$/.exec(line)
    if (m && want.has(m[1]) && m[2].length > 8 && !out[m[1]]) out[m[1]] = m[2]
  }
  return out
}

/* ------------------------------------------------------------------ */
/* 存储                                                                */
/* ------------------------------------------------------------------ */

export function funcStorageKey(projectRoot: string): string {
  return `rtlcockpit.modulefunc:${projectRoot}`
}

/** 宽松读取（坏数据不能把界面打挂） */
export function parseStoredFunctions(raw: string | null): ModuleFunctionMap {
  if (!raw) return {}
  try {
    const v = JSON.parse(raw) as ModuleFunctionMap
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    const out: ModuleFunctionMap = {}
    for (const [k, e] of Object.entries(v)) {
      const entry = e as Partial<ModuleFunctionEntry>
      if (typeof entry?.text === 'string' && entry.text.trim()) {
        out[k] = {
          text: entry.text,
          at: typeof entry.at === 'number' ? entry.at : 0,
          model: typeof entry.model === 'string' ? entry.model : undefined,
          digest: typeof entry.digest === 'string' ? entry.digest : '',
        }
      }
    }
    return out
  } catch {
    return {}
  }
}
