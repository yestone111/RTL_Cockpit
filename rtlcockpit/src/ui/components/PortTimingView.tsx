// 接口时序视图（浮层，**上下两个窗口**）—— 本仓自建视图，不挂论文编号。
//
// 布局（2026-10-12 用户口径）：
//   上窗「入口时序（示意）」：时钟 / 复位 / 各 input 端口；
//   下窗「出口时序（示意）」：各 output 端口 —— 两个沿各自后移推导拍数，并标 +N；
//   两窗**共用同一条时间轴**（同一套列宽与列号），上下对齐着看就能量出"隔几拍"。
//  valid 示意（用户口径）：`1 列空闲 → 拉高 → 保持 3 列 → 「……」→ 保持 3 列 → 拉低 → 1 列空闲`；
//   省略号表示"一直保持，真实多久由协议决定"，省略号之后的列用 T-3/T-2/T-1/T 相对计数。
//
// 排版约束（2026-10-12 用户报的遮挡问题，这里逐条修）：
//   · 左侧信号名的列宽**按内容算**（否则长名字压到波形上），超长按像素截断加省略号；
//   · 轴标签（列号）与标记标签（▲有效/▼无效）**分行**，标记标签还按奇偶**错行**，
//     不再挤在同一条基线上互相压住。

import { useMemo } from 'react'
import {
  analyzePortTiming, buildTimingWaveform, splitTimingTracks, sortMarkers, ellipsizeLabel, trackStartsHigh,
  type PortTimingEntry, type PortTimingReport, type TimingTrack, type TimingWaveform,
} from '../../core/portTiming'
import type { ModuleInfo } from '../../core/types'

interface Props {
  mod: ModuleInfo
  source: string
  onClose: () => void
  /** 点"依据"行号时跳到源码（可选） */
  onJumpLine?: (line: number) => void
}

const COL_W = 54
const ROW_H = 32
/** 省略号那一列画宽一点（表示"这里省略了一段时间"） */
const GAP_EXTRA_W = 30
const AXIS_Y = 14
const MARKER_Y = [30, 44]
const PAD_TOP = 56
const LABEL_MIN_W = 130
const LABEL_MAX_W = 280
const CHAR_W = 6.9

function trackColor(t: TimingTrack): string {
  if (t.role === 'clock') return '#4f8ef7'
  if (t.role === 'reset') return '#c0392b'
  if (t.role === 'input') return '#2f8f5b'
  switch (t.kind) {
    case 'cdc': return '#a05ac0'
    case 'unknown': return '#9a9aa4'
    case 'const': return '#8a7a4a'
    default: return '#b06a1f'
  }
}

/** 时钟：每列内先低后半高 */
function clockPath(x: (c: number) => number, y: number, cols: number): string {
  const low = y + ROW_H * 0.75
  const high = y + ROW_H * 0.25
  let d = `M ${x(0)} ${low}`
  for (let i = 0; i < cols; i++) {
    const xa = x(i)
    const xm = (xa + x(i + 1)) / 2
    const xb = x(i + 1)
    d += ` L ${xa} ${low} L ${xa} ${high} L ${xm} ${high} L ${xm} ${low} L ${xb} ${low}`
  }
  return d
}

export default function PortTimingView(p: Props) {
  const report: PortTimingReport = useMemo(() => analyzePortTiming(p.mod, p.source), [p.mod, p.source])
  const wf: TimingWaveform = useMemo(() => buildTimingWaveform(report), [report])
  const { inputs: inTracks, outputs: outTracks } = useMemo(() => splitTimingTracks(wf), [wf])
  const allMarkers = useMemo(() => sortMarkers(wf.markers), [wf])
  const { layout } = wf

  /** 左侧标签列宽：按**两窗里最长的那个名字**算，夹在 130–280 之间（否则长名字压波形） */
  const labelW = useMemo(() => {
    const longest = wf.tracks.reduce((m, t) => Math.max(m, `${t.name}${t.width ? ` ${t.width}` : ''}`.length), 6)
    return Math.min(LABEL_MAX_W, Math.max(LABEL_MIN_W, 16 + longest * CHAR_W))
  }, [wf])

  /** 列号 → x（两窗共用；省略号列之后整体右移 GAP_EXTRA_W） */
  const xOf = (col: number): number => {
    const c = Math.max(0, col)
    const extra = layout.gapCol !== null && c > layout.gapCol ? GAP_EXTRA_W : 0
    return labelW + c * COL_W + extra
  }
  const rightEdge = xOf(layout.cols)
  const markersOfWindow = (tracks: TimingTrack[]) =>
    allMarkers.filter(m => (tracks.some(t => t.role === 'output') ? m.side === 'output' : m.side === 'input'))

  const renderTracks = (tracks: TimingTrack[], testid: string) => {
    const svgW = rightEdge + 16
    const svgH = PAD_TOP + tracks.length * ROW_H + 12
    const wMarkers = markersOfWindow(tracks)
    return (
      <svg className="pt-svg" data-testid={testid} width={svgW} height={svgH}
           data-wave-x0={labelW} viewBox={`0 0 ${svgW} ${svgH}`} role="img"
           aria-label={`${report.module} ${testid}`}>
        {/* ① 轴标签行（列号 / …… / T-3…T） */}
        {layout.colLabels.map((label, c) => {
          const isGap = layout.gapCol === c
          const cx = (xOf(c) + xOf(c + 1)) / 2
          return (
            <g key={`ax${c}`}>
              <line x1={xOf(c)} y1={PAD_TOP - 6} x2={xOf(c)} y2={svgH - 8} stroke="#f0f0f4" strokeWidth="1" />
              <text x={cx} y={AXIS_Y} textAnchor="middle" fontSize="10"
                    fill={isGap ? '#8a93a3' : '#9aa1ad'}>{label}</text>
            </g>
          )
        })}
        <line x1={rightEdge} y1={PAD_TOP - 6} x2={rightEdge} y2={svgH - 8} stroke="#f0f0f4" strokeWidth="1" />

        {/* ② 省略号列：两条斜断线 + 竖向淡底（两窗同一位置 → 上下对齐） */}
        {layout.gapCol !== null && (
          <g data-testid="port-timing-gap">
            <rect x={xOf(layout.gapCol)} y={PAD_TOP - 6} width={xOf(layout.gapCol + 1) - xOf(layout.gapCol)}
                  height={svgH - PAD_TOP + 2} fill="#fafbfe" />
            <line x1={xOf(layout.gapCol) + 7} y1={svgH - 12} x2={xOf(layout.gapCol) + 15} y2={PAD_TOP - 4}
                  stroke="#c8ccd6" strokeWidth="1.2" />
            <line x1={xOf(layout.gapCol) + 17} y1={svgH - 12} x2={xOf(layout.gapCol) + 25} y2={PAD_TOP - 4}
                  stroke="#c8ccd6" strokeWidth="1.2" />
          </g>
        )}

        {/* ③ 标记标签（▲有效 / ▼无效）：与轴标签分行 + 奇偶错行，避免互相压住 */}
        {wMarkers.map((m, i) => (
          <g key={`${m.role}-${m.side}-${m.port ?? ''}-${i}`} data-testid={`port-timing-marker-${m.role}-${m.side}`}
             data-cycle={m.cycle} data-port={m.port ?? ''}>
            <title>{m.label}</title>
            <line x1={xOf(m.cycle)} y1={PAD_TOP - 4} x2={xOf(m.cycle)} y2={svgH - 8}
                  stroke={m.role === 'valid-rise' ? '#2f8f5b' : '#b03030'} strokeWidth="1.1" strokeDasharray="4 3" />
            <text x={xOf(m.cycle) + 3} y={MARKER_Y[i % MARKER_Y.length]} fontSize="9.5"
                  fill={m.role === 'valid-rise' ? '#2f8f5b' : '#b03030'}>
              {m.role === 'valid-rise' ? '▲有效' : '▼无效'}
            </text>
          </g>
        ))}

        {/* ④ 轨道 */}
        {tracks.map((t, i) => {
          const y = PAD_TOP + i * ROW_H
          const color = trackColor(t)
          const unknown = t.role === 'output' && t.kind === 'unknown'
          const shift = t.role === 'output' && t.changes.length > 0 ? t.changes[0] - layout.riseCol : 0
          const win = t.window
          return (
            <g key={t.name} data-testid={`port-timing-track-${t.name}`} data-role={t.role}
               data-kind={t.kind ?? ''} data-shape={t.shape} data-changes={t.changes.join(',')}
               data-active-low={t.activeLow === undefined ? '' : String(t.activeLow)}
               data-window={win ? win.join(',') : ''}>
              <title>{t.label}</title>
              <text x={10} y={y + ROW_H * 0.45} fontSize="11.5"
                    fontFamily="ui-monospace, monospace" fill={color}>
                {ellipsizeLabel(`${t.name}${t.width ? ` ${t.width}` : ''}`, labelW - 16, CHAR_W)}
              </text>
              <text x={10} y={y + ROW_H * 0.45 + 12} fontSize="9" fill="#b6bcc6">
                {t.role === 'clock' ? 'clk' : t.role === 'reset' ? 'rst' : t.role === 'input' ? '→入口' : '出口'}
              </text>

              {/* ① 时钟 */}
              {t.shape === 'clock' && <path d={clockPath(xOf, y, layout.cols)} fill="none" stroke={color} strokeWidth="1.6" />}

              {/* ② 电平（复位 / 普通单 bit 入口出口）：**只有一个沿**，沿之后一直保持该电平 */}
              {t.shape === 'level' && (() => {
                const hi = y + ROW_H * 0.3
                const lo = y + ROW_H * 0.7
                // 起点电平的规则只有一处实现（core/trackStartsHigh）：
                // 复位低有效 → 起点低（复位有效）→ 释放后一直高；高有效 → 起点高 → 释放后一直低；
                // 其它电平轨道 → 起点低 → 沿之后一直高。
                const startsHigh = trackStartsHigh(t)
                const start = startsHigh ? hi : lo
                const after = startsHigh ? lo : hi
                const edge = t.changes.length > 0 ? t.changes[0] : null
                return (
                  <path d={edge === null
                    ? `M ${xOf(0)} ${start} L ${rightEdge} ${start}`
                    : `M ${xOf(0)} ${start} L ${xOf(edge)} ${start} L ${xOf(edge)} ${after} L ${rightEdge} ${after}`}
                        fill="none" stroke={color} strokeWidth="1.6"
                        strokeDasharray={unknown ? '4 3' : undefined} />
                )
              })()}

              {/* ③ 脉冲（valid / data 的单 bit 高电平窗口）：拉高 → 保持 → 拉低 */}
              {t.shape === 'pulse' && win && (
                <g>
                  <path d={`M ${xOf(0)} ${y + ROW_H * 0.7} L ${xOf(win[0])} ${y + ROW_H * 0.7}`
                    + ` L ${xOf(win[0])} ${y + ROW_H * 0.3} L ${xOf(win[1])} ${y + ROW_H * 0.3}`
                    + ` L ${xOf(win[1])} ${y + ROW_H * 0.7} L ${rightEdge} ${y + ROW_H * 0.7}`}
                        fill="none" stroke={color} strokeWidth="1.6" />
                  <text x={xOf(win[0]) + 4} y={y + ROW_H * 0.26} fontSize="9.5" fill={t.role === 'output' ? color : '#2f8f5b'}>
                    {t.kindClass === 'valid' ? '有效' : '有效'}
                  </text>
                  <text x={xOf(win[1]) + 5} y={y + ROW_H * 0.66} fontSize="9.5" fill="#b03030">无效</text>
                </g>
              )}

              {/* ④ 总线（带位宽）：窗口内=有效数据，窗口外=无效（x） */}
              {t.shape === 'bus' && (
                <g>
                  <rect x={xOf(0)} y={y + ROW_H * 0.26} width={rightEdge - xOf(0)} height={ROW_H * 0.48}
                        fill="#fff" stroke={color} strokeWidth="1.2" strokeDasharray={unknown ? '4 3' : undefined} />
                  {t.changes.length > 0 && (
                    <>
                      <line x1={xOf(t.changes[0])} y1={y + ROW_H * 0.26}
                            x2={xOf(t.changes[0]) - 8} y2={y + ROW_H * 0.74}
                            stroke={color} strokeWidth="1.2" />
                      <text x={xOf(t.changes[0]) + 4} y={y + ROW_H * 0.62} fontSize="9.5" fill={color}>
                        {win ? '有效数据' : '新值'}{shift > 0 ? `（+${shift}）` : ''}
                      </text>
                    </>
                  )}
                  {win && (
                    <text x={xOf(win[1]) + 5} y={y + ROW_H * 0.62} fontSize="9.5" fill="#b03030">无效（x）</text>
                  )}
                </g>
              )}

              {t.shape === 'pulse' && t.kindClass === 'data' && win && (
                <text x={xOf(win[1]) + 5} y={y + ROW_H * 0.62} fontSize="9.5" fill="#b03030">无效（x）</text>
              )}
              {t.role === 'output' && t.changes.length > 0 && shift > 0 && (
                <text x={xOf(t.changes[0]) + 4} y={y + ROW_H * 0.34} fontSize="9.5" fill={color}>+{shift}</text>
              )}
              {unknown && (
                <text x={xOf(0) + 6} y={y + ROW_H * 0.62} fontSize="10" fill="#9a9aa4">未知（没找到驱动，不画跳变）</text>
              )}
              {t.role === 'output' && t.kind === 'const' && (
                <text x={xOf(0) + 6} y={y + ROW_H * 0.62} fontSize="10" fill="#8a7a4a">常量（与入口无关）</text>
              )}
            </g>
          )
        })}
      </svg>
    )
  }

  return (
    <div className="pt-panel" data-testid="port-timing-panel">
      <div className="pt-head">
        <b>接口时序（示意）· {report.module}</b>
        <span className="pt-sub">静态推导，**不是仿真**</span>
        <span className="spacer" />
        <button className="mini-btn" data-testid="port-timing-close" onClick={p.onClose}>关闭</button>
      </div>

      <div className="pt-body">
        <div className="pt-disclaimer" data-testid="port-timing-disclaimer">
          ⚠ {report.disclaimer}
        </div>

        <section className="pt-window" data-testid="port-timing-in-window">
          <div className="pt-window-head">
            <b>入口时序（示意）</b>
            <span className="pt-sub">
              时钟 / 复位 / {inTracks.filter(t => t.role === 'input').length} 个 input 端口
              {wf.stimulus.hasValid ? ' · 拉高起＝数据有效' : ''}
            </span>
          </div>
          <div className="pt-window-body">
            {inTracks.length === 0
              ? <div className="pt-empty">这个模块没有 input 端口。</div>
              : renderTracks(inTracks, 'port-timing-svg-in')}
          </div>
        </section>

        <section className="pt-window" data-testid="port-timing-out-window">
          <div className="pt-window-head">
            <b>出口时序（示意）</b>
            <span className="pt-sub">与上窗同一条时间轴：出口两个沿各自后移推导拍数（标 +N）</span>
          </div>
          <div className="pt-window-body">
            {outTracks.length === 0
              ? <div className="pt-empty">这个模块没有 output 端口。</div>
              : renderTracks(outTracks, 'port-timing-svg-out')}

            <div className="pt-section">
              <b>出口结论</b>
              <table className="pt-table" data-testid="port-timing-table">
                <thead>
                  <tr>
                    <th>出口</th><th>结论</th><th>最少拍</th><th>最多拍</th><th>决定性入口</th><th>依据（源码行）</th>
                  </tr>
                </thead>
                <tbody>
                  {report.entries.map(e => (
                    <tr key={e.port} data-testid={`port-timing-row-${e.port}`} data-kind={e.kind}
                        data-note={e.note} title={e.note}>
                      <td className="mono">{e.port}{e.width ? ` ${e.width}` : ''}</td>
                      <td className={`pt-kind pt-${e.kind}`}>{kindLabel(e)}</td>
                      <td>{e.minCycles === null ? '—' : e.minCycles}</td>
                      <td>{e.maxCycles === null ? '—' : e.maxCycles}</td>
                      <td className="mono">{e.from ?? '—'}</td>
                      <td>
                        {e.evidence.length === 0
                          ? <span className="pt-muted">（无）</span>
                          : e.evidence.map((ev, i) => (
                            <button key={i} className="pt-ev" title={ev.text}
                                    onClick={() => p.onJumpLine?.(ev.line)}>
                              L{ev.line} {ev.text.length > 46 ? `${ev.text.slice(0, 46)}…` : ev.text}
                            </button>
                          ))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="pt-section">
              <b>入口 → 出口 级数</b>
              <div className="pt-matrix" data-testid="port-timing-matrix">
                {report.entries.map(e => (
                  <div key={e.port} className="pt-matrix-row">
                    <span className="mono pt-matrix-out">{e.port}</span>
                    {e.fromPorts.length === 0
                      ? <span className="pt-muted">（没有入口能走到它）</span>
                      : e.fromPorts.map(f => <span key={f.from} className="pt-chip mono">{f.from} → {f.cycles} 拍</span>)}
                    {e.approx && <span className="pt-approx" title="含条件分支 / 反馈环，按保守近似处理">近似</span>}
                  </div>
                ))}
              </div>
            </div>

            {report.unresolved.length > 0 && (
              <div className="pt-section">
                <b>未解析（多半来自例化子模块）</b>
                <ul className="pt-unresolved" data-testid="port-timing-unresolved">
                  {report.unresolved.map(u => <li key={u.signal}><span className="mono">{u.signal}</span>：{u.reason}</li>)}
                </ul>
              </div>
            )}
          </div>
        </section>

        <div className="pt-legend" data-testid="port-timing-valid-legend">
          <b>valid / 数据有效语义</b>
          <span>
            {wf.stimulus.hasValid
              ? <>valid 类端口是**高电平窗口**：拉高起＝数据有效（▲），拉低起＝数据无效（▼）；
                画法：1 列空闲 → 拉高 → 保持 {layout.highAfterRise} 列 → 「……」→ 保持 {layout.highBeforeFall} 列 → 拉低 → 1 列空闲；
                省略号表示"一直保持"（真实保持时间由协议决定，省略号之后用 T-3/T-2/T-1/T 相对计数）；
                出口两个沿各自后移推导拍数。data 类端口窗口内标「有效数据」，窗口外标「无效（x）」。</>
              : <>这个模块没有识别到 valid 类入口，因此**不编造**有效窗口（入口只按单次跳变示意）。
                valid 类端口按名字识别（valid / vld / dv / …），是启发式。</>}
          </span>
        </div>

        <div className="pt-assume">
          <b>画图假设（示意，不代表真实激励）</b>
          <ul>{wf.assumptions.map((a, i) => <li key={i}>{a}</li>)}</ul>
        </div>

        <div className="pt-foot">
          时钟：{report.clocks.length === 0 ? '未识别到（没有 posedge/negedge）'
            : report.clocks.map(c => `${c.name}${c.isPort ? '' : '(非端口)'}`).join('、')}
          {' · '}复位：{report.resets.length === 0 ? '未识别到'
            : report.resets.map(r => `${r.name}(${r.activeLow ? '低有效' : '高有效'})`).join('、')}
          {' · '}图上边数：{report.edges.length}
        </div>
      </div>
    </div>
  )

  function kindLabel(e: PortTimingEntry): string {
    switch (e.kind) {
      case 'comb': return '组合（0 拍）'
      case 'reg': return `寄存 ${e.minCycles} 拍`
      case 'cdc': return '跨时钟域'
      case 'const': return '常量'
      default: return '未知'
    }
  }
}
