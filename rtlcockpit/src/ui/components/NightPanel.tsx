// 夜间任务**只读**浮层面板（昨晚跑了什么 / 花了多少 / 哪里失败）
//
// 设计口径（与用户 2026-10-12 确认的分工一致）：
//   · 调度在 DSH 宿主（`schedule_create` 的 daily/cron），**本面板不管调度**、也不能启动任务；
//   · 面板只读 `.rtlcockpit/night/**`（本机 `scripts/night-run.sh` 写的产物）；
//   · 结论（✅/❌/🛑/⚠️ 与文字）**直接用宿主下发的 `runs[].verdict`**（core 纯函数算的），
//     面板**不自己判定** —— 否则"面板说绿、报告说红"这种事迟早发生（同类教训见 R13）；
//   · 没有记录时**不编**：直接说没有，并把怎么跑的命令写出来。

import { useCallback, useEffect, useState } from 'react'
import type { NightRunSummary, NightStatusPayload } from '../../core/night'
import { fetchNightStatus, formatNightStamp, type NightFetchResult } from '../nightClient'

interface Props {
  onClose: () => void
}

const LEVEL_CLASS: Record<string, string> = {
  pass: 'night-ok',
  warn: 'night-warn',
  bad: 'night-bad',
}

export default function NightPanel(p: Props) {
  const [state, setState] = useState<NightFetchResult | null>(null)
  const [loading, setLoading] = useState(false)

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true)
    const r = await fetchNightStatus(signal)
    if (!signal?.aborted) {
      setState(r)
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    const ac = new AbortController()
    void load(ac.signal)
    return () => ac.abort()
  }, [load])

  const data: NightStatusPayload | null = state?.ok ? state.data : null
  const latest = data?.latest ?? null
  const latestSummary: NightRunSummary | null = (data && latest)
    ? data.runs.find(r => r.runId === latest.run.runId) ?? null
    : null

  return (
    <div className="night-panel" data-testid="night-panel">
      <div className="night-head">
        <b>🌙 夜间任务（只读）</b>
        <span className="night-sub">调度在 DSH 宿主（daily/cron）· 干活在本机 night-run.sh · 这里只看结果</span>
        <span className="spacer" />
        <button className="mini-btn" data-testid="night-refresh" disabled={loading}
                onClick={() => void load()}>{loading ? '读取中…' : '刷新'}</button>
        <button className="mini-btn" data-testid="night-close" onClick={p.onClose}>关闭</button>
      </div>

      <div className="night-body">
        {state !== null && !state.ok && (
          <div className="night-error" data-testid="night-error">
            读取失败：{state.error}
            <div className="night-hint">（没有回落成假数据 —— 请确认 dsh web 在跑、且已登录）</div>
          </div>
        )}

        {data !== null && (
          <>
            {latest === null || latestSummary === null ? (
              <div className="night-empty" data-testid="night-empty">
                <b>还没有夜间运行记录。</b>
                <div className="night-hint">
                  手动跑一条（与夜间同一条命令）：
                  <code>bash rtlcockpit/scripts/night-run.sh run T1</code>
                </div>
                <div className="night-hint">
                  自动开工：在 DSH 里建一条 daily 23:00 的提醒，prompt 用
                  <code>bash rtlcockpit/scripts/night-run.sh --prompt T1</code> 的输出。
                </div>
              </div>
            ) : (
              <>
                <div className={`night-verdict ${LEVEL_CLASS[latestSummary.verdict.level] ?? ''}`}
                     data-testid="night-verdict">
                  <span className="night-verdict-icon">{latestSummary.verdict.icon}</span>
                  <b>{latestSummary.templateId} {latestSummary.templateName}</b>
                  <span data-testid="night-verdict-text">{latestSummary.verdict.text}</span>
                </div>

                <div className="night-meta" data-testid="night-latest-meta">
                  <span>日期 <b>{latest.run.dateKey}</b></span>
                  <span>runId <code>{latest.run.runId}</code></span>
                  <span>开始 <b>{formatNightStamp(latest.run.startedAt)}</b></span>
                  <span>结束 <b>{formatNightStamp(latest.run.finishedAt ?? '')}</b></span>
                  <span>token <b>{latest.run.tokensUsed}</b> / {latest.run.budget.maxTokens}</span>
                  <span>墙钟上限 <b>{latest.run.budget.wallClockMinutes} 分钟</b></span>
                  <span>失败 <b>{latest.run.failures.length}</b></span>
                  <span>守护违规 <b>{latest.run.guardViolations.length}</b></span>
                  <span>HEAD <code>{latest.run.head.slice(0, 12)}</code></span>
                </div>

                <div className="night-section">
                  <b>报告</b>
                  {latest.reportTruncated && <span className="night-warn-tag">（已截断，完整见磁盘）</span>}
                  <pre className="night-report" data-testid="night-report">{latest.report || '（报告文件缺失）'}</pre>
                </div>

                {latest.run.guardViolations.length > 0 && (
                  <div className="night-section night-bad" data-testid="night-guard-violations">
                    <b>守护清单违规</b>
                    <ul>
                      {latest.run.guardViolations.map(v => (
                        <li key={v.path}><code>{v.path}</code> · {v.kind} · {v.why}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {latest.run.failures.length > 0 && (
                  <div className="night-section night-bad" data-testid="night-failures">
                    <b>失败与原因</b>
                    <ul>{latest.run.failures.map((f, i) => <li key={i}>{f}</li>)}</ul>
                  </div>
                )}
              </>
            )}

            <div className="night-section">
              <b>历史运行（{data.runs.length} 条）</b>
              <div data-testid="night-runs">
                {data.runs.length === 0
                  ? <div className="night-hint">无</div>
                  : data.runs.map(r => (
                    <div key={r.runId} className="night-run-row">
                      <span>{r.verdict.icon}</span>
                      <span className="night-run-date">{r.dateKey}</span>
                      <span className="night-run-tpl">{r.templateId}</span>
                      <span className="night-run-status">{r.status}</span>
                      <span className="night-run-num">{r.failures}F / {r.guardViolations}G</span>
                      <code className="night-run-id">{r.runId}</code>
                    </div>
                  ))}
              </div>
            </div>

            <div className="night-section">
              <b>模板</b>
              <div data-testid="night-templates">
                {data.templates.map(t => (
                  <div key={t.id} className="night-tpl-row">
                    <code>{t.id}</code>
                    <span className="night-tpl-name">{t.name}</span>
                    <span className="night-hint">{t.automated ? '全自动' : '需模型（prepare → agent → finish）'}</span>
                    <span className="night-hint">墙钟 {t.wallClockMinutes}m / token {t.maxTokens}</span>
                  </div>
                ))}
              </div>
            </div>

            <div className="night-section">
              <b>守护清单（夜间的判据，被改即违规）</b>
              <div data-testid="night-guards">
                {data.guards.map(g => (
                  <div key={g.path} className="night-guard-row">
                    <code>{g.path}</code><span className="night-hint">{g.why}</span>
                  </div>
                ))}
                {data.guardDirs.map(g => (
                  <div key={g.dir} className="night-guard-row">
                    <code>{g.dir}/</code><span className="night-hint">{g.why}（整棵目录）</span>
                  </div>
                ))}
              </div>
            </div>

            {data.problems.length > 0 && (
              <div className="night-section night-warn" data-testid="night-problems">
                <b>读取时的问题（如实列出）</b>
                <ul>{data.problems.map((s, i) => <li key={i}>{s}</li>)}</ul>
              </div>
            )}

            <div className="night-foot">
              数据目录：<code>{data.nightDir}</code> · 生成于 {formatNightStamp(data.generatedAt)}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
