// 行级 diff（纯 TS，无 UI / 无宿主依赖）
//
// 用途：AI 提出代码修改后，计算原文→新文的行级差异，
// 供“同意修改 / 不同意修改”审核条显示新增/删除行数。
// 视图渲染由 Monaco DiffEditor 完成；本模块只负责确定性的行差异与统计，
// 便于冒烟测试与跨平台（不依赖浏览器）。

export type DiffOp = 'context' | 'add' | 'remove'

export interface DiffLine {
  op: DiffOp
  text: string
  /** 原文行号（context/remove） */
  oldLine?: number
  /** 新文行号（context/add） */
  newLine?: number
}

export interface DiffStats {
  added: number
  removed: number
  context: number
}

export interface LineDiff {
  lines: DiffLine[]
  stats: DiffStats
}

/** 规范化为行数组（保留空行） */
export function toLines(text: string): string[] {
  return text.split('\n')
}

/**
 * 经典 LCS 行级差异，回溯生成操作序列。
 * RTL 源文件规模小（几十行），O(n*m) 完全可接受且结果确定。
 */
export function diffLines(original: string, proposed: string): LineDiff {
  const a = toLines(original.replace(/\n$/, ''))
  const b = toLines(proposed.replace(/\n$/, ''))
  const n = a.length
  const m = b.length

  // LCS 长度表
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j]
        ? lcs[i + 1][j + 1] + 1
        : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
  }

  // 回溯：从开头生成 context/add/remove
  const lines: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      lines.push({ op: 'context', text: a[i], oldLine: i + 1, newLine: j + 1 })
      i++
      j++
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      lines.push({ op: 'remove', text: a[i], oldLine: i + 1 })
      i++
    } else {
      lines.push({ op: 'add', text: b[j], newLine: j + 1 })
      j++
    }
  }
  while (i < n) { lines.push({ op: 'remove', text: a[i], oldLine: i + 1 }); i++ }
  while (j < m) { lines.push({ op: 'add', text: b[j], newLine: j + 1 }); j++ }

  const stats: DiffStats = {
    added: lines.filter(l => l.op === 'add').length,
    removed: lines.filter(l => l.op === 'remove').length,
    context: lines.filter(l => l.op === 'context').length,
  }

  return { lines, stats }
}
