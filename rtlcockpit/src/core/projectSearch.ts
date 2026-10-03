// 全工程检索（纯 TS，无 UI / 无宿主依赖）
//
// 需求（2026-10-01 用户报）：默认针对**当前打开的文件**提问没问题，但
// "当需要全工程目录搜索的时候，就整个工程目录搜索"。
//
// 为什么不用"注册工具让模型自己搜"：方案 A 的安全前提是**零工具面**
// （见 P1 设计稿 §0/§5.2 与 RT-M08 断言）。所以检索放在**上下文装配**阶段：
//   1) 从提问里挑出「当前文件里没有出现的标识符」——这正是"要看别处"的信号；
//   2) 在整个工程内对这些标识符做**整词搜索**，把命中位置（文件:行）附给模型；
//   3) 提问里直接点名了工程内的某个文件时，把那个文件的内容也附上（有行数上限）。
//
// 这样模型不需要工具就能"看到整个工程"的相关位置，代价只有几百个 token。

export interface ProjectSearchHit {
  file: string
  line: number
  /** 命中行原文（已单行化、截断） */
  text: string
}

export interface ProjectSearchResult {
  /** 实际用于检索的标识符 */
  terms: string[]
  /** 提问里点名、且确实存在于工程内的文件 */
  mentionedFiles: string[]
  hits: ProjectSearchHit[]
  /** 命中的文件（按命中数降序） */
  files: string[]
  /** 命中总数（可能大于 hits.length：被上限截断） */
  total: number
  truncated: boolean
  /** 直接拼进请求的文本；空串表示"不需要附任何东西" */
  text: string
}

export const SEARCH_LIMITS = {
  /** 最多用几个检索词（每个词都会扫全工程，太多会拖慢且噪声大） */
  maxTerms: 4,
  /** 每个文件最多列几条命中 */
  maxHitsPerFile: 6,
  /** 命中总条数上限 */
  maxHits: 40,
  /** 最多列几个文件 */
  maxFiles: 6,
  /** 检索词最短长度（短标识符噪声太大） */
  minTermLen: 3,
  /** 点名的文件最多附几行（超出只给头部并标注） */
  mentionedFileLines: 160,
  /** 最多附几个点名文件 */
  maxMentionedFiles: 2,
}

/** HDL 关键字 / 常见噪声词：不作为检索词，也不用于判定"当前文件里有没有" */
const NOISE = new Set([
  'module', 'endmodule', 'input', 'output', 'inout', 'wire', 'reg', 'logic', 'bit', 'byte',
  'assign', 'always', 'always_ff', 'always_comb', 'always_latch', 'initial', 'begin', 'end',
  'if', 'else', 'case', 'casex', 'casez', 'endcase', 'default', 'for', 'while', 'generate',
  'endgenerate', 'parameter', 'localparam', 'genvar', 'function', 'endfunction', 'task',
  'endtask', 'posedge', 'negedge', 'signed', 'unsigned', 'integer', 'return', 'typedef',
  'entity', 'architecture', 'signal', 'process', 'port', 'map', 'component', 'downto', 'others',
  'when', 'then', 'library', 'std_logic', 'std_logic_vector', 'architecture', 'is', 'of',
  // 中文提问里常见的英文词，不该拿去搜代码
  'the', 'and', 'for', 'with', 'this', 'that', 'code', 'file', 'module', 'verilog', 'vhdl',
])

/** 单行化 + 截断（检索结果里的每行都要短，避免把预算吃光） */
function oneLine(s: string, max = 120): string {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** 判定标识符是否在文本里**整词**出现 */
function hasWholeWord(text: string, word: string): boolean {
  const re = new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)
  return re.test(text)
}

/**
 * 从提问里挑出"值得去全工程搜"的标识符。
 *
 * 判定规则：提问里的标识符（长度 ≥ 3、非关键字）**且当前文件里整词找不到**。
 * 理由：能在当前文件里找到的，说明就是当前文件的事，不必扫全工程（省 token 也少噪声）。
 */
export function extractSearchTerms(userText: string, currentFileText: string): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const m of userText.matchAll(/[A-Za-z_]\w*/g)) {
    const w = m[0]
    if (w.length < SEARCH_LIMITS.minTermLen) continue
    if (NOISE.has(w.toLowerCase()) || NOISE.has(w)) continue
    if (seen.has(w)) continue
    seen.add(w)
    if (hasWholeWord(currentFileText, w)) continue   // 当前文件里有 → 不必全工程搜
    out.push(w)
    if (out.length >= SEARCH_LIMITS.maxTerms) break
  }
  return out
}

/**
 * 提问里点名、且确实存在于工程文件表里的文件。
 * 支持 `ffn_seq.sv`、`ffn/ffn_seq.sv` 两种写法（大小写不敏感，按后缀匹配）。
 */
export function extractFileMentions(userText: string, files: Record<string, string>): string[] {
  const paths = Object.keys(files)
  const out: string[] = []
  for (const m of userText.matchAll(/[A-Za-z0-9_./-]+\.(?:v|sv|svh|vh|vhd|vhdl)\b/gi)) {
    const raw = m[0].replace(/^\.\//, '')
    const hit = paths.find(p => p === raw)
      ?? paths.find(p => p.toLowerCase() === raw.toLowerCase())
      ?? paths.find(p => p.toLowerCase().endsWith(`/${raw.toLowerCase()}`))
    if (hit && !out.includes(hit)) out.push(hit)
    if (out.length >= SEARCH_LIMITS.maxMentionedFiles) break
  }
  return out
}

/**
 * 在整个工程里整词搜索这些标识符。
 * @param currentFile 当前文件（内容已经在请求里了，不必重复搜它）
 */
export function searchProject(
  files: Record<string, string>,
  terms: string[],
  currentFile?: string,
  limits: typeof SEARCH_LIMITS = SEARCH_LIMITS,
): ProjectSearchResult {
  const empty: ProjectSearchResult = {
    terms: [], mentionedFiles: [], hits: [], files: [], total: 0, truncated: false, text: '',
  }
  if (terms.length === 0) return empty

  const byFile = new Map<string, ProjectSearchHit[]>()
  let total = 0
  const res = terms.map(t => new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`))

  for (const [file, src] of Object.entries(files)) {
    if (currentFile && file === currentFile) continue
    const lines = src.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (!res.some(re => re.test(line))) continue
      total++
      const bucket = byFile.get(file) ?? []
      if (bucket.length < limits.maxHitsPerFile) {
        bucket.push({ file, line: i + 1, text: oneLine(line) })
      }
      byFile.set(file, bucket)
    }
  }

  // 命中最多的文件排前面（更可能是用户要找的）
  const filesSorted = [...byFile.entries()]
    .sort((a, b) => b[1].length - a[1].length)
    .map(([f]) => f)
  const limited = filesSorted.slice(0, limits.maxFiles)
  const hits: ProjectSearchHit[] = []
  for (const f of limited) {
    for (const h of byFile.get(f) ?? []) {
      if (hits.length >= limits.maxHits) break
      hits.push(h)
    }
    if (hits.length >= limits.maxHits) break
  }
  const truncated = total > hits.length

  const result: ProjectSearchResult = {
    terms, mentionedFiles: [], hits, files: limited, total, truncated, text: '',
  }
  result.text = renderProjectSearch(result)
  return result
}

/** 把检索结果渲染成请求里的文本（模型看到的就是这个） */
export function renderProjectSearch(r: ProjectSearchResult, files?: Record<string, string>): string {
  const parts: string[] = []

  if (r.terms.length > 0 && r.hits.length > 0) {
    parts.push(`【全工程检索】以下标识符在当前文件里没有出现，已在整个工程内整词搜索：${r.terms.join('、')}`)
    let last = ''
    for (const h of r.hits) {
      if (h.file !== last) {
        parts.push(`${h.file}`)
        last = h.file
      }
      parts.push(`  L${h.line}  ${h.text}`)
    }
    parts.push(`（共命中 ${r.total} 处，来自 ${r.files.length} 个文件${r.truncated ? '，已按上限截断' : ''}）`)
  } else if (r.terms.length > 0) {
    parts.push(`【全工程检索】已在整个工程内搜索 ${r.terms.join('、')}：**没有任何命中**`
      + '（说明这些名字在工程里不存在，请勿臆造；可以让用户确认拼写或换个名字）')
  }

  // 提问里点名的文件：把内容也带上（有行数上限）
  if (files && r.mentionedFiles.length > 0) {
    for (const f of r.mentionedFiles) {
      const src = files[f]
      if (src === undefined) continue
      const lines = src.split('\n')
      const head = lines.slice(0, SEARCH_LIMITS.mentionedFileLines)
      parts.push(`【点名文件】${f}${lines.length > head.length
        ? `（只附前 ${head.length} 行，共 ${lines.length} 行）` : '（全文）'}`)
      parts.push('```\n' + head.join('\n') + '\n```')
    }
  }

  return parts.length > 0 ? `\n\n${parts.join('\n')}` : ''
}

/**
 * 一步到位：从提问里挑词 → 全工程搜 → 渲染成可直接拼进请求的文本。
 * 返回空串表示"本轮不需要工程检索"。
 */
export function buildProjectSearchContext(
  userText: string,
  files: Record<string, string>,
  currentFile: string | undefined,
  currentFileText: string,
): { text: string; result: ProjectSearchResult } {
  const terms = extractSearchTerms(userText, currentFileText)
  const mentioned = extractFileMentions(userText, files)
  const result = searchProject(files, terms, currentFile)
  result.mentionedFiles = mentioned
  result.text = renderProjectSearch(result, files)
  return { text: result.text, result }
}
