// 仿真 / 时序报告导入（v1.5 修 8 + 附录 A 格式）

export interface SimReport {
  tool: 'icarus' | 'verilator' | 'questa'
  timestamp: number
  totalTests: number
  passedTests: number
  coverage?: { line?: number; branch?: number }
  log?: string
}

export interface TimingReport {
  tool: string
  timestamp: number
  wns: number
  tns: number
  violatingPaths: number
  targetWns?: number
}

export function parseSimReport(text: string): { ok: true; value: SimReport } | { ok: false; error: string } {
  let j: unknown
  try { j = JSON.parse(text) } catch { return { ok: false, error: '不是合法 JSON' } }
  const r = j as Partial<SimReport>
  if (typeof r.totalTests !== 'number' || typeof r.passedTests !== 'number')
    return { ok: false, error: '缺少 totalTests / passedTests 数值字段' }
  if (r.passedTests > r.totalTests)
    return { ok: false, error: `passedTests(${r.passedTests}) 不能大于 totalTests(${r.totalTests})` }
  if (!r.tool || !['icarus', 'verilator', 'questa'].includes(r.tool))
    return { ok: false, error: 'tool 必须是 icarus | verilator | questa' }
  return { ok: true, value: { timestamp: Date.now(), ...r } as SimReport }
}

export function parseTimingReport(text: string): { ok: true; value: TimingReport } | { ok: false; error: string } {
  let j: unknown
  try { j = JSON.parse(text) } catch { return { ok: false, error: '不是合法 JSON' } }
  const r = j as Partial<TimingReport>
  for (const k of ['wns', 'tns', 'violatingPaths'] as const)
    if (typeof r[k] !== 'number') return { ok: false, error: `缺少数值字段 ${k}` }
  if (!r.tool) return { ok: false, error: '缺少 tool 字段' }
  return { ok: true, value: { timestamp: Date.now(), ...r } as TimingReport }
}

/** 仿真进度：通过率与覆盖率取平均（无覆盖率则只看通过率） */
export function simProgress(r: SimReport | null): number | null {
  if (!r || r.totalTests === 0) return null
  const pass = r.passedTests / r.totalTests
  const covs = [r.coverage?.line, r.coverage?.branch].filter((x): x is number => typeof x === 'number')
  if (covs.length === 0) return pass
  return (pass + covs.reduce((a, b) => a + b, 0) / covs.length) / 2
}

/** 时序进度：WNS 达标=100%，否则按违例路径数粗略折算 */
export function timingProgress(r: TimingReport | null): number | null {
  if (!r) return null
  const target = r.targetWns ?? 0
  if (r.wns >= target && r.violatingPaths === 0) return 1
  return Math.max(0, 1 - r.violatingPaths / 20)
}
