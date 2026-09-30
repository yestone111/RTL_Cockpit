// 模块功能描述（确定性模板先行；后续可由 DSH 当前模型增强，不另配模型）
//
// 依据：端口、子实例、内部逻辑分组、时钟域信息，生成中文功能摘要。
// UI 需固定标注“基于结构的粗略描述”。

import type { ModuleInfo } from './types'
import type { DomainInfo } from './clock'
import type { ModuleLogicAnalysis, LogicGroup } from './logicAnalyzer'
import type { ComplexityInfo } from './complexity'

export interface ModuleDescription {
  /** 一两句话的功能概述 */
  summary: string
  /** 分条要点（逻辑组成） */
  points: string[]
  /** 时钟域摘要行 */
  clockLine: string
  /** 复杂度摘要行 */
  complexityLine: string
}

function certText(cert: DomainInfo['clockCert']): string {
  if (cert === 'certain') return '确定'
  if (cert === 'inferred') return '推断'
  return '未知'
}

function groupPhrase(g: LogicGroup): string {
  return `${g.icon} ${g.label} ${g.items.length} 处`
}

export function describeModule(
  mod: ModuleInfo,
  analysis: ModuleLogicAnalysis,
  domain: DomainInfo | null,
  complexity: ComplexityInfo,
): ModuleDescription {
  const inputs = mod.ports.filter(p => p.dir === 'input' || p.dir === 'inout')
  const outputs = mod.ports.filter(p => p.dir === 'output')

  const parts: string[] = [`模块 \`${mod.moduleName}\``]
  parts.push(`含 ${inputs.length} 个输入端口、${outputs.length} 个输出端口`)
  if (mod.instances.length > 0) parts.push(`例化 ${mod.instances.length} 个子模块`)
  if (analysis.items.length > 0) parts.push(`内部有 ${analysis.items.length} 处纯逻辑`)
  const summary = parts.join('，') + '。'

  const points: string[] = []
  for (const g of analysis.groups) points.push(groupPhrase(g))
  for (const inst of mod.instances) points.push(`📦 子模块：${inst.instanceName} (${inst.moduleName})`)
  if (points.length === 0) points.push('该模块无内部逻辑与子实例（可能是声明或空模块）')

  let clockLine: string
  if (domain && (domain.clockId || domain.resetId)) {
    const segs: string[] = []
    // 多时钟域实例（如 tc_quad 同时吃 nap/mlp/reg 三个时钟）列出全部时钟
    if (domain.clockIds.length > 1) {
      segs.push(`时钟 ${domain.clockIds.join(' / ')}（${certText(domain.clockCert)}）`)
    } else if (domain.clockId) {
      segs.push(`时钟 ${domain.clockId}（${certText(domain.clockCert)}）`)
    }
    if (domain.resetIds.length > 1) {
      segs.push(`复位 ${domain.resetIds.join(' / ')}（${certText(domain.resetCert)}）`)
    } else if (domain.resetId) {
      segs.push(`复位 ${domain.resetId}（${certText(domain.resetCert)}）`)
    }
    clockLine = segs.join(' · ')
  } else {
    clockLine = '时钟/复位域：未知'
  }

  const complexityLine = `复杂度：${complexity.levelLabel}（粗略评分 ${complexity.score}）` +
    (complexity.notes.length ? ` · 主要因素：${complexity.notes.join('、')}` : '')

  return { summary, points, clockLine, complexityLine }
}
