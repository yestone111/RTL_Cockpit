// 模块功能复杂度评估（纯 TS 启发式；诚实标注“粗略估计”）
//
// 评分基于可确定性计数的结构特征，不依赖 LLM：
// 行数 / 端口 / 子实例 / assign / always(process) / 嵌套深度 / 运算符 / TODO
// 后续可由 DSH 当前模型给出语义级难度说明（同一模型通道，不新增配置）。

import type { ModuleInfo } from './types'
import type { ModuleLogicAnalysis } from './logicAnalyzer'

export type ComplexityLevel = 'low' | 'medium' | 'high'

export interface ComplexityInfo {
  /** 粗略评分（0–~150） */
  score: number
  level: ComplexityLevel
  levelLabel: string
  factors: {
    lines: number
    ports: number
    instances: number
    assigns: number
    alwaysBlocks: number
    maxNesting: number
    operators: number
    todos: number
  }
  /** 主要贡献因素的人类可读说明（前 3 项） */
  notes: string[]
}

function maxNestingDepth(text: string): number {
  let depth = 0
  let max = 0
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (ch === '/' && text[i + 1] === '/') {
      const nl = text.indexOf('\n', i)
      i = nl < 0 ? text.length : nl
      continue
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      depth++
      max = Math.max(max, depth)
    }
    if (ch === ')' || ch === ']' || ch === '}') depth--
    i++
  }
  return max
}

function countOperators(text: string): number {
  const m = text.match(/[+\-*/%&|^<>]=?|<<|>>|&&|\|\||[?:]/g)
  return m ? m.length : 0
}

export function levelOfScore(score: number): { level: ComplexityLevel; label: string } {
  if (score < 35) return { level: 'low', label: '低' }
  if (score < 80) return { level: 'medium', label: '中' }
  return { level: 'high', label: '高' }
}

export function computeComplexity(
  mod: ModuleInfo,
  analysis: ModuleLogicAnalysis,
  source: string,
): ComplexityInfo {
  const lines = mod.lineRange[1] - mod.lineRange[0] + 1
  const body = source.split('\n').slice(mod.lineRange[0] - 1, mod.lineRange[1]).join('\n')

  const assigns = analysis.items.filter(i => i.kind === 'assign' || i.kind === 'concurrent').length
  const alwaysBlocks = analysis.items.filter(i =>
    i.kind === 'always' || i.kind === 'always_ff' || i.kind === 'always_comb' || i.kind === 'process').length
  const maxNesting = Math.max(0, ...analysis.items.map(i => maxNestingDepth(i.text)))
  const operators = analysis.items.reduce((a, i) => a + countOperators(i.text), 0)
  const todos = (body.match(/\bTODO\b/gi) ?? []).length

  // 权重：结构计数 → 粗略分数
  const contributions: { key: string; label: string; value: number }[] = [
    { key: 'lines', label: '代码行数', value: lines * 0.6 },
    { key: 'ports', label: '端口数量', value: mod.ports.length * 1.5 },
    { key: 'instances', label: '子模块实例', value: mod.instances.length * 2 },
    { key: 'assigns', label: '连续/并发赋值', value: assigns * 2 },
    { key: 'always', label: 'always/process 块', value: alwaysBlocks * 6 },
    { key: 'nesting', label: '嵌套深度', value: maxNesting * 4 },
    { key: 'operators', label: '运算符密度', value: operators * 0.4 },
    { key: 'todos', label: '未完成 TODO', value: todos * 4 },
  ]
  const score = Math.round(contributions.reduce((a, c) => a + c.value, 0))
  const { level, label } = levelOfScore(score)
  const notes = [...contributions]
    .filter(c => c.value > 0)
    .sort((a, b) => b.value - a.value)
    .slice(0, 3)
    .map(c => c.label)

  return {
    score,
    level,
    levelLabel: label,
    factors: {
      lines, ports: mod.ports.length, instances: mod.instances.length,
      assigns, alwaysBlocks, maxNesting, operators, todos,
    },
    notes,
  }
}
