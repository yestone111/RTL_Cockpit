// 进度条（v1.3 §三：固定一行、三维度、悬停详情；修 6：估计水印 / 未设定目标状态）

import type { ProjectMetrics } from '../../core/metrics'
import type { SimReport, TimingReport } from '../../core/reports'
import type { CockpitConfig } from '../../core/config'

interface Props {
  metrics: ProjectMetrics | null
  simReport: SimReport | null
  timingReport: TimingReport | null
  simProgress: number | null
  timingProgress: number | null
  cfg: CockpitConfig['progress']
  simRunning: boolean
  onConfirmTotal: (total: number) => void
  onImportSim: (text: string) => void
  onImportTiming: (text: string) => void
  onRunSim: () => void
}

function pct(v: number | null): string {
  return v == null ? '--%' : `${Math.round(v * 100)}%`
}

function Bar(props: { value: number | null; color: string }) {
  return (
    <span className="pbar-track">
      <span className="pbar-fill" style={{ width: `${(props.value ?? 0) * 100}%`, background: props.color }} />
    </span>
  )
}

function ImportButton(props: { label: string; onImport: (text: string) => void }) {
  return (
    <label className="mini-btn import-btn" title="导入 .rtlcockpit/reports 格式 JSON">
      {props.label}
      <input type="file" accept=".json" style={{ display: 'none' }}
             onChange={e => {
               const f = e.target.files?.[0]
               if (!f) return
               f.text().then(props.onImport)
               e.target.value = ''
             }} />
    </label>
  )
}

export default function ProgressBar(p: Props) {
  const m = p.metrics
  const confirmed = p.cfg.confirmedTotalModules != null && p.cfg.confirmedTotalModules > 0
  const codeProgress = m && confirmed ? Math.min(1, m.doneModules / p.cfg.confirmedTotalModules!) : null

  const codeTip = m
    ? `已完成模块(无TODO): ${m.doneModules} / 当前模块: ${m.totalModules}` +
      (p.cfg.showInstanceCount ? ` / 实例总数: ${m.totalInstances}` : '') +
      `\n总量目标: ${confirmed ? p.cfg.confirmedTotalModules : '未设定'}（估计）`
    : '解析中…'

  return (
    <div className="progress-bar">
      {p.cfg.dimensions.code && (
        <span className="pdim" title={codeTip}>
          代码 {confirmed ? pct(codeProgress) : '未设定目标'}
          <Bar value={codeProgress} color="#4f8ef7" />
          <span className="est-mark" title="总量为估计值，需用户确认（修 6）">估计</span>
          {!confirmed && m && (
            <button className="mini-btn"
                    title={`采纳启发式建议值 ${m.suggestedTotalModules} 个模块作为总量目标`}
                    onClick={() => p.onConfirmTotal(m.suggestedTotalModules)}>
              确认目标≈{m.suggestedTotalModules}
            </button>
          )}
        </span>
      )}
      {p.cfg.dimensions.sim && (
        <span className="pdim" title={
          p.simReport
            ? `用例: ${p.simReport.passedTests}/${p.simReport.totalTests}` +
              (p.simReport.coverage?.line != null ? ` / 行覆盖: ${Math.round(p.simReport.coverage.line * 100)}%` : '') +
              `（${p.simReport.tool}，估计）`
            : '未导入仿真报告'
        }>
          仿真 {p.simRunning ? '运行中…' : pct(p.simProgress)}<Bar value={p.simProgress} color="#3fbf7f" />
          <span className="est-mark">估计</span>
          <button className="mini-btn" disabled={p.simRunning}
                  title="用配置的仿真后端实跑测试台，结果直接计入进度（阶段 6）"
                  onClick={p.onRunSim}>
            {p.simRunning ? '⏳' : '▶ 实跑'}
          </button>
          <ImportButton label="导入" onImport={p.onImportSim} />
        </span>
      )}
      {p.cfg.dimensions.timing && (
        <span className="pdim" title={
          p.timingReport
            ? `WNS: ${p.timingReport.wns}ns / TNS: ${p.timingReport.tns}ns / 违例路径: ${p.timingReport.violatingPaths}（估计）`
            : '未导入时序报告'
        }>
          时序 {pct(p.timingProgress)}<Bar value={p.timingProgress} color="#e6a23c" />
          <span className="est-mark">估计</span>
          <ImportButton label="导入" onImport={p.onImportTiming} />
        </span>
      )}
    </div>
  )
}
