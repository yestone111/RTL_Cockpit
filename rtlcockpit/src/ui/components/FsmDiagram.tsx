// 状态机图（模块详情 → 右侧「信号流向」窗的**下方**；2026-11-18，R54）
//
// 用户需求："右侧信号流向窗口，当信号涉及到状态机的时候，最好把状态机的图给画出来，放在右侧窗口下方"
//
// 诚实边界（写在界面顶部，不藏）：
//   · 图是**静态推导**（从 `case (state)` + `state <= NEXT` + `if (...)` 读出来的），**不是仿真波形**；
//   · 每条边都带**证据行号**（点行号可跳到源码），认不出的地方进 warnings；
//   · 只画认出来的迁移；`case` 里没有 `default`、没找到 `typedef enum` 等都会如实提示。
//
// 布局：状态按声明顺序排成 3 列的网格（不追求教科书的美观，追求"谁迁到谁 + 条件"一眼看得清）。

import type { FsmModel } from '../../core/fsm'
import { fsmDiagramGeometry } from '../../core/fsm'

export interface FsmDiagramProps {
  fsm: FsmModel
  /** 当前信号触及的状态（高亮） */
  highlight: readonly string[]
  /** 为什么画这张图（如"state 就是状态寄存器"） */
  reason: string
  /** 点状态/边 → 跳到源码那一行 */
  onReveal?: (line: number) => void
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

export function FsmDiagram(props: FsmDiagramProps) {
  const { fsm, highlight, reason, onReveal } = props
  const hi = new Set(highlight)
  const geo = fsmDiagramGeometry(fsm)
  const pos = new Map(geo.boxes.map(b => [b.name, b]))
  const clipCond = (t: string, n = 26): string => clip(t, n)

  return (
    <div className="fsm-section" data-testid="fsm-section">
      <div className="fsm-head">
        <b>状态机：{fsm.stateVar}</b>
        {fsm.stateType && <span className="fsm-type">{fsm.stateType}</span>}
        <span className="fsm-count">{fsm.states.length} 个状态 · {fsm.edges.length} 条迁移</span>
        <span className="spacer" />
        <span className="fsm-badge" title="从 case/赋值静态推导，不是仿真">静态推导 · 非仿真</span>
      </div>
      <div className="fsm-reason" data-testid="fsm-reason">
        {reason}
        {fsm.resetState && <> ｜ 复位进入 <code>{fsm.resetState}</code></>}
      </div>

      <svg className="fsm-svg" data-testid="fsm-diagram" width={geo.width} height={geo.height}
           viewBox={`0 0 ${geo.width} ${geo.height}`} role="img" aria-label={`${fsm.stateVar} 状态机`}>
        <defs>
          <marker id="fsm-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 0 L 8 4 L 0 8 z" fill="#5a6b7a" />
          </marker>
        </defs>

        {/* 边：正交折线（每条边独占一条 lane，箭头指向目标框沿外 2px） */}
        {geo.edges.map(a => {
          const strong = hi.has(a.from) || hi.has(a.to)
          const d = a.points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')
          return (
            <path key={`p-${a.from}-${a.to}-${a.index}`} className={`fsm-path${strong ? ' strong' : ''}`}
                  d={d} fill="none" strokeWidth={strong ? 1.9 : 1.2} opacity={strong ? 0.95 : 0.55}
                  markerEnd="url(#fsm-arrow)" data-testid={`fsm-edge-${a.from}-${a.to}`} />
          )
        })}

        {/* 引线：从 lane/gutter 连到右侧条件列（细虚线，不遮主线） */}
        {geo.edges.map(a => {
          if (!a.lead || a.lead.length < 2) return null
          const d = a.lead.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')
          return <path key={`lead-${a.from}-${a.to}-${a.index}`} className="fsm-lead" d={d}
                       fill="none" strokeWidth="0.8" strokeDasharray="2 2" opacity="0.6" />
        })}

        {/* 条件标签：统一放**右侧专用列**（与框/线都不相交，所以线/箭头永远不会被字盖住） */}
        {geo.edges.map(a => {
          const edge = fsm.edges[a.index - 1]
          const strong = hi.has(a.from) || hi.has(a.to)
          return (
            <g key={`l-${a.from}-${a.to}-${a.index}`} className={`fsm-edge-label${strong ? ' strong' : ''}`}
               data-testid={`fsm-edge-label-${a.from}-${a.to}`} style={{ cursor: onReveal ? 'pointer' : 'default' }}
               onClick={() => { if (edge && onReveal) onReveal(edge.line) }}>
              <title>{`${a.from} → ${a.to}：${edge?.cond ?? ''}（第 ${edge?.line ?? '?'} 行，点击跳源码）`}</title>
              <rect x={a.labelX} y={a.labelY} width={a.labelW} height={a.labelH} rx="3" />
              <text x={a.labelX + 4} y={a.labelY + 11} fontSize="9">
                {clip(`${a.from}→${a.to} ${edge?.cond ?? ''}`, 26)}
              </text>
            </g>
          )
        })}

        {geo.boxes.map(b => {
          const isHi = hi.has(b.name)
          const isReset = fsm.resetState === b.name
          const state = fsm.states.find(x => x.name === b.name)
          return (
            <g key={b.name} className={`fsm-state${isHi ? ' hi' : ''}${isReset ? ' reset' : ''}`}
               data-testid={`fsm-state-${b.name}`} onClick={() => onReveal?.(state?.line ?? 0)}
               style={{ cursor: onReveal ? 'pointer' : 'default' }}>
              <title>{`${b.name}${state?.value ? ` = ${state.value}` : ''}（第 ${state?.line ?? '?'} 行）`}</title>
              {isReset && <text x={b.x + 2} y={b.y - 5} fontSize="8.5" className="fsm-reset-tag">复位</text>}
              <rect x={b.x} y={b.y} width={b.w} height={b.h} rx="6" />
              <text x={b.x + b.w / 2} y={b.y + b.h / 2 + 4} textAnchor="middle" fontSize="11">{clip(b.name, 20)}</text>
            </g>
          )
        })}
      </svg>

      {fsm.warnings.length > 0 && (
        <div className="fsm-warn" data-testid="fsm-warnings">⚠ {fsm.warnings.join('；')}</div>
      )}
    </div>
  )
}
