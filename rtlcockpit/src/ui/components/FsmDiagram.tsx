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

export interface FsmDiagramProps {
  fsm: FsmModel
  /** 当前信号触及的状态（高亮） */
  highlight: readonly string[]
  /** 为什么画这张图（如"state 就是状态寄存器"） */
  reason: string
  /** 点状态/边 → 跳到源码那一行 */
  onReveal?: (line: number) => void
}

const BOX_W = 150
const BOX_H = 34
const GAP_X = 26
const GAP_Y = 54
const COLS = 3
const PAD = 12

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

export function FsmDiagram(props: FsmDiagramProps) {
  const { fsm, highlight, reason, onReveal } = props
  const hi = new Set(highlight)
  const rows = Math.max(1, Math.ceil(fsm.states.length / COLS))
  const w = PAD * 2 + COLS * BOX_W + (COLS - 1) * GAP_X
  const h = PAD * 2 + rows * BOX_H + (rows - 1) * GAP_Y + 18

  /** 状态名 → 盒子左上角 */
  const pos = new Map<string, { x: number; y: number }>()
  fsm.states.forEach((s, i) => {
    const r = Math.floor(i / COLS)
    const c = i % COLS
    pos.set(s.name, { x: PAD + c * (BOX_W + GAP_X), y: PAD + 18 + r * (BOX_H + GAP_Y) })
  })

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

      <svg className="fsm-svg" data-testid="fsm-diagram" width={w} height={h}
           viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`${fsm.stateVar} 状态机`}>
        {fsm.edges.map((e, i) => {
          const a = pos.get(e.from)
          const b = pos.get(e.to)
          if (!a || !b) return null
          const ax = a.x + BOX_W / 2
          const ay = a.y + BOX_H
          const bx = b.x + BOX_W / 2
          const by = b.y
          const strong = hi.has(e.from) || hi.has(e.to)
          const mx = (ax + bx) / 2 + (bx >= ax ? 18 : -18)
          const my = (ay + by) / 2
          return (
            <g key={`${e.from}-${e.to}-${i}`} data-testid={`fsm-edge-${e.from}-${e.to}`}
               className={`fsm-edge${strong ? ' strong' : ''}`}>
              <path d={`M ${ax} ${ay} Q ${mx} ${my} ${bx} ${by - 2}`} fill="none"
                    strokeWidth={strong ? 1.8 : 1} opacity={strong ? 0.95 : 0.45}
                    markerEnd="url(#fsm-arrow)" />
              <text x={mx} y={my - 2} fontSize="8.5" textAnchor="middle" opacity={strong ? 0.95 : 0.55}>
                {clip(e.cond, 18)}
              </text>
            </g>
          )
        })}
        <defs>
          <marker id="fsm-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 0 L 8 4 L 0 8 z" fill="#5a6b7a" />
          </marker>
        </defs>
        {fsm.states.map(s => {
          const p = pos.get(s.name)
          if (!p) return null
          const isHi = hi.has(s.name)
          const isReset = fsm.resetState === s.name
          return (
            <g key={s.name} className={`fsm-state${isHi ? ' hi' : ''}${isReset ? ' reset' : ''}`}
               data-testid={`fsm-state-${s.name}`} onClick={() => onReveal?.(s.line)} style={{ cursor: onReveal ? 'pointer' : 'default' }}>
              <title>{`${s.name}${s.value ? ` = ${s.value}` : ''}（第 ${s.line} 行）`}</title>
              <rect x={p.x} y={p.y} width={BOX_W} height={BOX_H} rx="6" />
              <text x={p.x + BOX_W / 2} y={p.y + BOX_H / 2 + 4} textAnchor="middle" fontSize="11">
                {clip(s.name, 20)}
              </text>
              {isReset && <text x={p.x + 6} y={p.y + 11} fontSize="8" opacity="0.8">复位</text>}
            </g>
          )
        })}
      </svg>

      {fsm.edges.length > 0 && (
        <div className="fsm-edges" data-testid="fsm-edge-list">
          {fsm.edges.map((e, i) => (
            <div className={`fsm-edge-row${hi.has(e.from) || hi.has(e.to) ? ' strong' : ''}`}
                 key={`${e.from}-${e.to}-${i}`} data-testid={`fsm-edge-row-${e.from}-${e.to}`}>
              <code>{e.from}</code>
              <span className="fsm-arrow-txt">→</span>
              <code>{e.to}</code>
              <span className="fsm-cond" title={e.cond}>{clip(e.cond, 60)}</span>
              <button className="fsm-line" onClick={() => onReveal?.(e.line)} title="跳到源码">L{e.line}</button>
            </div>
          ))}
        </div>
      )}

      {fsm.warnings.length > 0 && (
        <div className="fsm-warn" data-testid="fsm-warnings">
          ⚠ {fsm.warnings.join('；')}
        </div>
      )}
    </div>
  )
}
