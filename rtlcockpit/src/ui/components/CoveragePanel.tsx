// 覆盖率面板（P1：只读报告，2026-10-21，R51）
//
// 定位与诚实边界（用户已确认 P1 范围）：
//   · **只读**：不在工具里跑仿真（P2 做宿主端 verilator）；这里读 LCOV `.info`；
//   · 数据是**某一次仿真的快照** → 必须显示来源/采集时间/TB；没有数据就说"还没有"，**绝不显示 0%**；
//   · 与 `ifdef 宏集合强耦合 → 与当前宏集合不一致时明确警告，不硬套行号；
//   · 覆盖率 ≠ 验证充分（面板顶部常驻这句）。

import { useMemo, useState } from 'react'
import type { CoverageReport, CoverageMeta } from '../../core/coverage'
import { defineSetMismatch } from '../../core/coverage'

export interface ModuleCoverageRow {
  moduleName: string
  file: string
  lf: number
  lh: number
  percent: number | null
  missed: number
}

export interface CoveragePanelProps {
  report: CoverageReport | null
  /** 数据来源（自动扫到的路径 / 用户选的文件名） */
  source: string
  error: string
  loading: boolean
  /** 与当前宏集合的比对（由 App 用当前 defines 算好传入，避免面板自己猜） */
  currentDefines: Record<string, string>
  modules: ModuleCoverageRow[]
  /** 点未覆盖行 → 跳到源码（复用 App 的 reveal 通路） */
  onReveal: (file: string, line: number) => void
  /** 用户手动载入一份 .info（文件对话框；**注意**：原生对话框默认隐藏 `.xxx` 目录） */
  onLoadText: (text: string, name: string) => void
  /** 按**路径**读取（推荐：直接读 `.rtlcockpit/coverage/lcov.info`，不用翻隐藏目录） */
  onLoadPath: (path: string) => void
  /** 默认路径（面板打开时预填：`<工程根>/.rtlcockpit/coverage/lcov.info`） */
  defaultPath: string
  /** 当前光标所在模块（自动仿真用它生成 TB） */
  currentModule: string
  /** 点"对当前模块仿真"：宿主端生成 TB → verilator → 回写覆盖率 */
  onSimulate: () => void
  /** 仿真状态（运行中 / 成功摘要 / 失败原因——失败要显示编译输出尾部） */
  simState: { running: boolean; message: string }
  /** 重新尝试自动载入 */
  onReload: () => void
}

const fmtMeta = (m: CoverageMeta | null): string => {
  if (!m) return '数据未附来源信息（旧格式）'
  const bits: string[] = []
  if (m.tool) bits.push(m.tool)
  if (m.tb) bits.push(`TB: ${m.tb}`)
  if (m.collectedAt) bits.push(`采集: ${m.collectedAt}`)
  if (m.note) bits.push(m.note)
  return bits.length > 0 ? bits.join(' · ') : '数据未附来源信息'
}

export function CoveragePanel(props: CoveragePanelProps) {
  const { report, source, error, loading, currentDefines, modules, onReveal, onLoadText, onLoadPath,
    defaultPath, currentModule, onSimulate, simState, onReload } = props
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<'files' | 'modules' | 'missed'>('files')
  const [pathDraft, setPathDraft] = useState('')
  const effectivePath = pathDraft || defaultPath

  const mismatch = useMemo(
    () => (report ? defineSetMismatch(report, currentDefines) : { ok: true, message: '' }),
    [report, currentDefines],
  )

  /** 每条未覆盖行的工程内文件（用后缀匹配；找不到就显示 LCOV 原路径） */
  const uncoveredRows = useMemo(() => {
    if (!report) return []
    return report.uncovered.slice(0, 2000).map(u => ({ sf: u.sf, line: u.line }))
  }, [report])

  const badge = report?.totals.percent === null || report === null
    ? '—'
    : `${report.totals.percent}%`

  return (
    <>
      <button className={`mini-btn coverage-open${report ? ' active' : ''}`}
              data-testid="coverage-open"
              onClick={() => {
                const next = !open
                setOpen(next)
                // 打开面板时才去查数据（省 IO，也避免"每个工程都先请求一次"）
                if (next && report === null && !loading) onReload()
              }}
              title="覆盖率（只读）：载入 LCOV .info，按文件/模块看行覆盖与未覆盖行；不在此跑仿真">
        📊 覆盖率 {badge}
        {loading ? ' ⏳' : ''}
      </button>

      {open && (
        <div className="coverage-overlay" data-testid="coverage-panel">
          <div className="coverage-box">
            <div className="coverage-head">
              <b>📊 覆盖率</b>
              <span className="coverage-meta" data-testid="coverage-meta">{fmtMeta(report?.meta ?? null)}</span>
              <span className="spacer" />
              <input className="coverage-path" data-testid="coverage-path-input"
                     value={effectivePath}
                     onChange={e => setPathDraft(e.target.value)}
                     onKeyDown={e => { if (e.key === 'Enter' && effectivePath.trim()) onLoadPath(effectivePath.trim()) }}
                     placeholder="<工程根>/.rtlcockpit/coverage/lcov.info（也可以填任意绝对路径）"
                     title="按路径直接读（推荐）。系统文件对话框默认隐藏 .rtlcockpit 这类以点开头的目录，所以别用「选文件」去找它们" />
              <button className="mini-btn" data-testid="coverage-path-load"
                      onClick={() => { if (effectivePath.trim()) onLoadPath(effectivePath.trim()) }}>读取</button>
              <label className="mini-btn coverage-load" title="系统对话框默认隐藏以点开头的目录（GTK 里按 Ctrl+H 才显示）——推荐用左边的路径输入框">
                选文件…
                <input type="file" accept=".info,.txt,text/plain" style={{ display: 'none' }}
                       data-testid="coverage-file-input"
                       onChange={(e) => {
                         const f = e.target.files?.[0]
                         if (!f) return
                         const rd = new FileReader()
                         rd.onload = () => onLoadText(String(rd.result ?? ''), f.name)
                         rd.readAsText(f)
                       }} />
              </label>
              <button className="mini-btn" data-testid="coverage-reload" onClick={onReload}>重新扫描</button>
              <button className="mini-btn" data-testid="coverage-simulate"
                      disabled={simState.running || !currentModule}
                      title={currentModule
                        ? `为模块 ${currentModule} 自动生成 wrapper TB 并用 verilator 跑一遍，产出覆盖率（冒烟级激励）`
                        : '先把光标放到某个模块里（或打开模块详情）再点'}
                      onClick={onSimulate}>
                {simState.running ? '⏳ 仿真中…' : `🧪 对 ${currentModule || '当前模块'} 仿真`}
              </button>
              <button className="mini-btn" data-testid="coverage-close" onClick={() => setOpen(false)}>关闭</button>
            </div>

            {simState.message && (
              <div className={`coverage-sim${simState.running ? ' running' : ''}`} data-testid="coverage-sim-state">
                {simState.message}
              </div>
            )}
            <div className="coverage-note">
              覆盖率只说明"这些行被仿真执行过"，<b>不等于验证充分</b>（未覆盖 ≠ 有 bug，100% 行覆盖 ≠ 功能正确）。
            </div>

            {report === null ? (
              <div className="coverage-empty" data-testid="coverage-empty">
                <b>还没有覆盖率数据。</b>
                <div className="coverage-hint">
                  生成方法（LCOV 格式）：<code>verilator --binary --coverage-line --coverage-toggle …</code> →
                  跑仿真 → <code>verilator_coverage --write-info lcov.info coverage.dat</code>，
                  然后放到 <code>&lt;工程根&gt;/.rtlcockpit/coverage/lcov.info</code>
                  （已在上面路径框里预填，直接点「读取」即可；**别用「选文件」去找 `.rtlcockpit`** ——
                  系统对话框默认隐藏以点开头的目录）。
                </div>
                {source && <div className="coverage-hint">已尝试：{source}{error ? `（${error}）` : ''}</div>}
                {!source && error && <div className="coverage-hint">读取失败：{error}</div>}
              </div>
            ) : (
              <>
                <div className="coverage-totals" data-testid="coverage-totals">
                  <span>
                    行覆盖 <b>{report.totals.lh}/{report.totals.lf}</b>
                    （{report.totals.percent === null ? '—' : `${report.totals.percent}%`}）
                  </span>
                  <span>未覆盖 <b>{report.totals.missed}</b> 行</span>
                  <span>翻转/分支 <b>{report.totals.branchHit}/{report.totals.branchTotal}</b></span>
                  <span>文件 <b>{report.files.length}</b></span>
                  <span className="coverage-src" data-testid="coverage-source">来源：{source || '（手动载入）'}</span>
                </div>

                <div className={`coverage-warn${mismatch.ok ? '' : ' bad'}`} data-testid="coverage-defines-warn">
                  {mismatch.ok ? `⚑ ${mismatch.message}` : `⚠ ${mismatch.message}`}
                </div>
                {report.warnings.length > 0 && (
                  <div className="coverage-warn" data-testid="coverage-warnings">
                    解析提示 {report.warnings.length} 条：{report.warnings.slice(0, 3).join('；')}
                  </div>
                )}

                <div className="coverage-tabs">
                  <button className={tab === 'files' ? 'tab active' : 'tab'}
                          data-testid="coverage-tab-files" onClick={() => setTab('files')}>按文件</button>
                  <button className={tab === 'modules' ? 'tab active' : 'tab'}
                          data-testid="coverage-tab-modules" onClick={() => setTab('modules')}>按模块</button>
                  <button className={tab === 'missed' ? 'tab active' : 'tab'}
                          data-testid="coverage-tab-missed" onClick={() => setTab('missed')}>未覆盖行（{report.uncovered.length}）</button>
                </div>

                <div className="coverage-body">
                  {tab === 'files' && report.files.map(f => {
                    const pct = f.lf > 0 ? Math.round((f.lh / f.lf) * 1000) / 10 : null
                    return (
                      <div className="coverage-row" key={f.sf} data-testid={`coverage-file-${f.sf}`}>
                        <span className="coverage-name">{f.sf}</span>
                        <span className="coverage-bar"><i style={{ width: `${pct ?? 0}%` }} /></span>
                        <span className="coverage-pct">{pct === null ? '—' : `${pct}%`}</span>
                        <span className="coverage-tests">{f.lh}/{f.lf} 行 · 未覆盖 {f.lf - f.lh}</span>
                      </div>
                    )
                  })}
                  {tab === 'modules' && (modules.length === 0
                    ? <div className="coverage-empty">没有模块能对上覆盖率文件（路径前缀不同？见下方解析提示）</div>
                    : modules.map(m => (
                      <div className="coverage-row" key={`${m.file}:${m.moduleName}`} data-testid={`coverage-module-${m.moduleName}`}>
                        <span className="coverage-name">{m.moduleName}</span>
                        <span className="coverage-bar"><i style={{ width: `${m.percent ?? 0}%` }} /></span>
                        <span className="coverage-pct">{m.percent === null ? '—' : `${m.percent}%`}</span>
                        <span className="coverage-tests">{m.lh}/{m.lf} 行 · {m.file}</span>
                      </div>
                    )))}
                  {tab === 'missed' && uncoveredRows.map(u => (
                    <div className="coverage-row link" key={`${u.sf}:${u.line}`}
                         data-testid={`coverage-missed-${u.sf}-${u.line}`}
                         onClick={() => onReveal(u.sf, u.line)}
                         title="跳到源码该行">
                      <span className="coverage-name">{u.sf}</span>
                      <span className="coverage-tests">第 {u.line} 行</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </>
  )
}
