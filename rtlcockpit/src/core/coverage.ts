// 覆盖率（P1：只读报告视图）—— 2026-10-21，R51
//
// 用户问："我们的 RTLCockpit 能增加覆盖率查看功能么？难度多大？" → 定 P1：**只读**覆盖率报告，
// 不在工具里跑仿真（P2 才做宿主端跑 verilator）。
//
// 格式选择（**只认 LCOV `.info`**，这是刻意的）：
//   · LCOV 是跨工具的事实标准（Verilator `verilator_coverage --write-info`、gcov/lcov、多数 EDA 都能导出）；
//   · Verilator 的 `--annotate` 输出前缀语义在不同版本间有差异（实测 `%000007` / `~000026` / ` 000026` 混杂），
//     在没有确定文档前**不猜**，宁可少支持一种格式，也不给用户错误的行级数据。
//
// 诚实边界（代码与 UI 都必须体现）：
//   · 覆盖率 ≠ 验证充分：未覆盖 ≠ 有 bug，100% 行覆盖 ≠ 功能正确；
//   · 数据是**某一次仿真**的快照：必须显示来源（工具/版本）、采集时间、TB 名；
//   · 与 `ifdef 宏集合强耦合：同一份源码在不同宏集合下行号/仪表化行都不同 → 载入时比对，
//     与当前宏集合不一致要**明确警告**（不硬套）；
//   · 没有数据就说"还没有覆盖率数据"，**不许显示 0%**（0% 是"跑了但一行没覆盖"，含义完全不同）。

/** LCOV `SF:` 里的单个文件统计 */
export interface CoverageFileStat {
  /** LCOV 里原样的路径（可能是相对/绝对） */
  sf: string
  /** 仪表化行：行号 → 命中次数（DA 条目） */
  lines: { line: number; hits: number }[]
  /** 仪表化行数（＝DA 条目数；LCOV 的 LF 常常缺失，自己算） */
  lf: number
  /** 命中行数（hits > 0） */
  lh: number
  /** 分支/翻转覆盖（BRDA：Verilator 用它写 toggle 覆盖） */
  branches: { line: number; block: string; branch: string; taken: number }[]
  branchTotal: number
  branchHit: number
}

/** 数据来源元信息（可选，写在 .info 的 `# rtlcockpit-meta: {...}` 注释里） */
export interface CoverageMeta {
  /** 采集时间（ISO 或人可读） */
  collectedAt?: string
  /** 工具与版本，如 "verilator 5.052" */
  tool?: string
  /** 测试平台，如 "tb.sv" */
  tb?: string
  /** 这份数据对应的宏集合（与 UI 当前宏集合比对） */
  defines?: Record<string, string>
  /** 自由备注 */
  note?: string
}

export interface CoverageReport {
  /** TN: 里的名字（多数工具写工具名） */
  testName: string
  files: CoverageFileStat[]
  totals: {
    lf: number
    lh: number
    /** 0-100 的百分比；**没有任何仪表化行时是 null**（不是 0） */
    percent: number | null
    branchTotal: number
    branchHit: number
    /** 未覆盖的仪表化行数 */
    missed: number
  }
  /** 未覆盖行清单（按文件、行号排序） */
  uncovered: { sf: string; line: number }[]
  meta: CoverageMeta | null
  /** 解析过程中的问题（如实收集，不静默丢弃） */
  warnings: string[]
}

const META_PREFIX = '# rtlcockpit-meta:'

/** 百分比（0 行仪表化时返回 null：**"没有数据" 与 "0%" 是两件事**） */
export function coveragePercent(hit: number, total: number): number | null {
  if (total <= 0) return null
  return Math.round((hit / total) * 1000) / 10
}

/**
 * 解析 LCOV `.info`。
 *
 * 支持：`TN:` / `SF:` / `DA:<line>,<hits>[,<checksum>]` / `BRDA:<line>,<block>,<branch>,<taken>` /
 * `LF:` / `LH:` / `end_of_record`；`#` 注释行（含 `# rtlcockpit-meta: {...}`）。
 * 不认识的行进 `warnings`（不静默丢弃）。
 */
export function parseLcov(text: string): CoverageReport {
  const warnings: string[] = []
  const files: CoverageFileStat[] = []
  let testName = ''
  let meta: CoverageMeta | null = null
  let cur: CoverageFileStat | null = null
  let lcovLf: number | null = null
  let lcovLh: number | null = null

  const finish = (): void => {
    if (!cur) return
    // 工具给了 LF/LH 就用工具的（可能有差异），否则自己算
    if (lcovLf !== null && lcovLf !== cur.lf) {
      warnings.push(`${cur.sf}：LF 声明 ${lcovLf} 与 DA 条目 ${cur.lf} 不一致（按 DA 计算）`)
    }
    files.push(cur)
    cur = null
    lcovLf = null
    lcovLh = null
  }

  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const t = raw.trim()
    if (t === '') continue
    if (t.startsWith('#')) {
      if (t.startsWith(META_PREFIX)) {
        try {
          meta = JSON.parse(t.slice(META_PREFIX.length).trim()) as CoverageMeta
        } catch {
          warnings.push(`第 ${i + 1} 行：rtlcockpit-meta 不是合法 JSON，已忽略`)
        }
      }
      continue
    }
    if (t.startsWith('TN:')) { testName = t.slice(3); continue }
    if (t.startsWith('SF:')) {
      finish()
      cur = { sf: t.slice(3), lines: [], lf: 0, lh: 0, branches: [], branchTotal: 0, branchHit: 0 }
      continue
    }
    if (t === 'end_of_record') { finish(); continue }
    if (t.startsWith('DA:')) {
      if (!cur) { warnings.push(`第 ${i + 1} 行：DA 出现在 SF 之前，已跳过`); continue }
      const parts = t.slice(3).split(',')
      const line = Number(parts[0])
      const hits = Number(parts[1])
      if (!Number.isFinite(line) || !Number.isFinite(hits)) {
        warnings.push(`第 ${i + 1} 行：DA 数值不合法，已跳过（${t.slice(0, 40)}）`)
        continue
      }
      cur.lines.push({ line, hits })
      continue
    }
    if (t.startsWith('BRDA:')) {
      if (!cur) { warnings.push(`第 ${i + 1} 行：BRDA 出现在 SF 之前，已跳过`); continue }
      const [lineS, block = '', branch = '', takenS = ''] = t.slice(5).split(',')
      const taken = takenS === '-' ? 0 : Number(takenS)
      const line = Number(lineS)
      if (!Number.isFinite(line) || !Number.isFinite(taken)) {
        warnings.push(`第 ${i + 1} 行：BRDA 数值不合法，已跳过`)
        continue
      }
      cur.branches.push({ line, block, branch, taken })
      continue
    }
    if (t.startsWith('LF:')) { lcovLf = Number(t.slice(3)); continue }
    if (t.startsWith('LH:')) { lcovLh = Number(t.slice(3)); continue }
    if (t.startsWith('FNF:') || t.startsWith('FNH:') || t.startsWith('FN:') || t.startsWith('FNDA:')) continue
    warnings.push(`第 ${i + 1} 行：不认识的记录，已跳过（${t.slice(0, 40)}）`)
  }
  finish()

  // 每个文件：算 lf/lh 与分支统计（**按实际 DA 条目算**，不信 LF/LH 声明）
  for (const f of files) {
    f.lines.sort((a, b) => a.line - b.line)
    f.lf = f.lines.length
    f.lh = f.lines.filter(x => x.hits > 0).length
    f.branchTotal = f.branches.length
    f.branchHit = f.branches.filter(b => b.taken > 0).length
  }

  const lf = files.reduce((n, f) => n + f.lf, 0)
  const lh = files.reduce((n, f) => n + f.lh, 0)
  const branchTotal = files.reduce((n, f) => n + f.branchTotal, 0)
  const branchHit = files.reduce((n, f) => n + f.branchHit, 0)
  const uncovered: { sf: string; line: number }[] = []
  for (const f of files) {
    for (const l of f.lines) if (l.hits === 0) uncovered.push({ sf: f.sf, line: l.line })
  }
  uncovered.sort((a, b) => (a.sf === b.sf ? a.line - b.line : a.sf.localeCompare(b.sf)))

  return {
    testName,
    files,
    totals: { lf, lh, percent: coveragePercent(lh, lf), branchTotal, branchHit, missed: lf - lh },
    uncovered,
    meta,
    warnings,
  }
}

/** 取某文件在某行上的命中次数（null = 这一行没被仪表化） */
export function hitsAt(report: CoverageReport, sf: string, line: number): number | null {
  const f = report.files.find(x => x.sf === sf)
  if (!f) return null
  const hit = f.lines.find(x => x.line === line)
  return hit ? hit.hits : null
}

/**
 * LCOV 里的路径 → 工程内文件键。
 * 顺序：精确 → 后缀 → 同名（唯一时）；有歧义时返回 null 并给出警告（**不猜**）。
 */
export function resolveCoveragePath(
  sf: string,
  fileKeys: readonly string[],
): { key: string | null; warning?: string } {
  const norm = sf.replace(/\\/g, '/').replace(/^\.\//, '')
  const exact = fileKeys.find(k => k === norm)
  if (exact) return { key: exact }
  const suffix = fileKeys.filter(k => k.endsWith(`/${norm}`) || norm.endsWith(`/${k}`))
  if (suffix.length === 1) return { key: suffix[0] }
  if (suffix.length > 1) {
    return { key: null, warning: `覆盖率路径 ${sf} 匹配到多个工程文件（${suffix.slice(0, 3).join('、')}），未归属` }
  }
  const base = norm.slice(norm.lastIndexOf('/') + 1)
  const byBase = fileKeys.filter(k => k.slice(k.lastIndexOf('/') + 1) === base)
  if (byBase.length === 1) return { key: byBase[0] }
  if (byBase.length > 1) {
    return { key: null, warning: `覆盖率路径 ${sf} 与多个同名文件（${byBase.slice(0, 3).join('、')}）无法区分，未归属` }
  }
  return { key: null, warning: `覆盖率路径 ${sf} 在工程里找不到对应文件（可能是生成文件或路径前缀不同）` }
}

/** 按模块汇总（模块行范围内、且被仪表化的行） */
export interface ModuleCoverage {
  moduleName: string
  file: string
  lf: number
  lh: number
  percent: number | null
  missed: number
}

export function aggregateByModule(
  report: CoverageReport,
  modules: readonly { moduleName: string; file: string; lineRange: readonly [number, number] }[],
  fileKeys: readonly string[],
): ModuleCoverage[] {
  const byKey = new Map<string, CoverageFileStat>()
  for (const f of report.files) {
    const r = resolveCoveragePath(f.sf, fileKeys)
    if (r.key) byKey.set(r.key, f)
  }
  const out: ModuleCoverage[] = []
  for (const m of modules) {
    const f = byKey.get(m.file)
    if (!f) continue
    const [a, b] = m.lineRange
    const inRange = f.lines.filter(l => l.line >= a && l.line <= b)
    if (inRange.length === 0) continue
    const lf = inRange.length
    const lh = inRange.filter(l => l.hits > 0).length
    out.push({
      moduleName: m.moduleName, file: m.file, lf, lh,
      percent: coveragePercent(lh, lf), missed: lf - lh,
    })
  }
  out.sort((x, y) => (x.percent ?? 101) - (y.percent ?? 101) || y.missed - x.missed)
  return out
}

/** 与当前宏集合的比对结果（数据是旧宏集合跑的就必须警告） */
export function defineSetMismatch(
  report: CoverageReport,
  current: Record<string, string>,
): { ok: boolean; message: string } {
  const dataDefines = report.meta?.defines
  if (dataDefines === undefined) {
    return {
      ok: true,
      message: '这份数据没有记录宏集合（旧格式）——若源码含 `ifdef，行号可能对不上，请以文件内容为准',
    }
  }
  const a = Object.keys(dataDefines).sort().map(k => `${k}=${dataDefines[k]}`)
  const b = Object.keys(current).sort().map(k => `${k}=${current[k]}`)
  if (a.join('&') === b.join('&')) return { ok: true, message: '宏集合与当前一致' }
  return {
    ok: false,
    message: `宏集合不一致：数据用的是 [${a.join(', ') || '空'}]，当前是 [${b.join(', ') || '空'}]`
      + ' —— 含 `ifdef 的文件行号/仪表化行可能对不上，先切到同一套宏再看',
  }
}

/** 给 .info 追加一行元信息（写回工具用；P1 只读，但提供格式以便 P2 复用） */
export function metaComment(meta: CoverageMeta): string {
  return `${META_PREFIX} ${JSON.stringify(meta)}`
}
