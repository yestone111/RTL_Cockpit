// 结构闸门面板（rtl-gate，2026-10-01，R36）
//
// 把 rtl-gate 的 15 条**确定性结构检查**接进 RTLCockpit 的增强模块框架
// （与 SpecLens 同一套开关：状态栏指示灯 + 配置页勾选）。
//
// 定位（沿用原项目的口径）：
//   · 它管"写法"（CDC 同步、组合环、锁存器、多驱动、门控时钟…），**STA 管"结果"**；
//   · 检查是**启发式**的 → 会有误报/漏报，所以必须"双向验收"（好代码不误报、坏代码不漏报）；
//   · 命中项可点：跳到对应文件行（走 App 既有的 reveal 通路，与 F12 跳转同一条）。

import { useMemo, useState } from 'react'
import type { GateHit, GateReport } from '../../core/gate'

interface Props {
  report: GateReport | null
  running: boolean
  /** 严格模式：告警也算不合格 */
  strict: boolean
  /** 参与本次检查的 RTL 文件数（跑过才有值） */
  fileCount: number
  /** 是否提供了 SDC（R5 时钟覆盖率需要它；没有就跳过） */
  hasSdc: boolean
  onRun: () => void
  /** 跳到某文件某行；line <= 0 表示"文件级"命中，不可跳 */
  onJump: (file: string, line: number) => void
  /**
   * 紧凑模式（2026-10-01，R39）：内嵌到 **AI 修改审核面板**里用 ——
   * 闸门是"AI 输出前的一道约束"，不该占用右侧框图的位置，所以不显示工具栏/运行按钮，
   * 只把"这份改动触犯了哪些规则"列出来。
   */
  compact?: boolean
}

function SeverityBadge(props: { severity: 'error' | 'warn'; count: number }) {
  return (
    <span className={`gate-sev ${props.severity}`}>
      {props.severity === 'error' ? '错误' : '告警'} {props.count}
    </span>
  )
}

export default function GateView(p: Props) {
  const [showAll, setShowAll] = useState(false)
  const compact = p.compact === true

  /** 只显示有命中的规则（默认）；"显示全部"时连通过的规则一起列，便于确认"跑过了" */
  const rows = useMemo(() => {
    if (!p.report) return []
    return showAll ? p.report.results : p.report.results.filter(r => r.hits.length > 0 || r.skipped)
  }, [p.report, showAll])

  const totalHits = p.report ? p.report.results.reduce((n, r) => n + r.hits.length, 0) : 0

  return (
    <div className="gate-view" data-testid="gate-view">
      {!compact && (
      <div className="gate-toolbar">
        <button className="mini-btn primary" data-testid="gate-run"
                disabled={p.running}
                title="对当前工程的 RTL 文件跑一遍 15 条结构检查（不写盘、不改代码）"
                onClick={p.onRun}>
          {p.running ? '检查中…' : '▶ 运行闸门'}
        </button>
        {p.report && (
          <>
            <span className={`gate-verdict ${p.report.ok ? 'ok' : 'bad'}`} data-testid="gate-verdict">
              {p.report.ok ? 'PASS' : 'FAIL'}
            </span>
            <span className="gate-counts" data-testid="gate-counts">
              错误 {p.report.errors} ｜ 告警 {p.report.warns}
              {p.strict ? '（严格模式：告警也算不合格）' : ''}
            </span>
          </>
        )}
        <span className="spacer" />
        <button className="mini-btn" onClick={() => setShowAll(v => !v)} disabled={!p.report}
                title="通过的规则是否也列出来">
          {showAll ? '只显示命中' : '显示全部 15 条'}
        </button>
      </div>
      )}

      {!compact && (
      <div className="gate-meta">
        {p.report
          ? <>检查了 <b>{p.fileCount}</b> 个 RTL 文件{totalHits > 0 ? `，共 ${totalHits} 处命中` : ''}
            {p.hasSdc ? '（含 SDC 时钟覆盖率）' : '（未提供 SDC → R5 已跳过）'}</>
          : '点「运行闸门」开始。它管写法（结构/规范），时序结果仍看 STA。'}
      </div>
      )}

      {p.report && rows.length === 0 && (
        <p className="gate-empty" data-testid="gate-clean">✅ 15 条规则全部通过（无命中）</p>
      )}

      {compact && p.report && (
        <div className="gate-compact-head" data-testid="gate-compact-head">
          {p.report.ok
            ? '⛔ 闸门：这份改动通过（15 条结构规则）'
            : `⛔ 闸门：这份改动有 ${p.report.errors} 个错误级 / ${p.report.warns} 个告警级问题`}
        </div>
      )}

      <div className="gate-list">
        {rows.map(r => (
          <section key={r.id} className="gate-rule" data-testid={`gate-rule-${r.id}`}>
            <header>
              <span className="gate-rule-id">{r.id}</span>
              <span className="gate-rule-title">{r.title}</span>
              <span className="spacer" />
              {r.skipped
                ? <span className="gate-sev skipped">跳过</span>
                : r.hits.length > 0
                  ? <SeverityBadge severity={r.severity} count={r.hits.length} />
                  : <span className="gate-sev pass">通过</span>}
            </header>
            {r.hits.map((h: GateHit, i: number) => (
              <button key={i}
                      className={`gate-hit${h.line > 0 ? '' : ' filelevel'}`}
                      data-testid={`gate-hit-${r.id}-${i}`}
                      disabled={h.line <= 0}
                      title={h.line > 0
                        ? `跳到 ${h.file}:${h.line}`
                        : '文件级命中（没有具体行号）'}
                      onClick={() => h.line > 0 && p.onJump(h.file, h.line)}>
                <span className="gate-hit-loc">
                  {h.file.split('/').pop()}{h.line > 0 ? `:${h.line}` : ''}
                </span>
                <span className="gate-hit-msg">{h.msg}</span>
                {h.snippet && <code className="gate-hit-snippet">{h.snippet}</code>}
              </button>
            ))}
          </section>
        ))}
      </div>

      <div className="gate-foot">
        结构闸门（rtl-gate，灵感来自 arXiv <b>2610.11030</b>）：启发式结构检查，会有误报/漏报 ——
        改规则时请做**双向验收**（合规样例 0 命中、违规样例逐条命中）。
      </div>
    </div>
  )
}
