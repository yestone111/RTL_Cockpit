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
  // 几何全部来自纯函数（core/fsm.ts）：布局能否"不压字"由冒烟断言守住（R56）
  const geo = fsmDiagramGeometry(fsm)
  const w = geo.width
  const h = geo.height
  const pos = new Map(geo.boxes.map(b => [b.name, b]))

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
        {geo.edges.map(a => {
          const edge = fsm.edges[a.index - 1]
          const fromBox = pos.get(a.from)
          const toBox = pos.get(a.to)
          if (!fromBox || !toBox) return null
          const ax = fromBox.x + fromBox.w / 2
          const ay = fromBox.y + fromBox.h
          const bx = toBox.x + toBox.w / 2
          const by = toBox.y
          const strong = hi.has(a.from) || hi.has(a.to)
          return (
            <g key={`${a.from}-${a.to}-${a.index}`} data-testid={`fsm-edge-${a.from}-${a.to}`}
               className={`fsm-edge${strong ? ' strong' : ''}`}>
              <title>{`#${a.index} ${a.from} → ${a.to}：${edge?.cond ?? ''}（第 ${edge?.line ?? '?'} 行）`}</title>
              <path d={`M ${ax} ${ay} Q ${a.ctrlX} ${a.ctrlY} ${bx} ${by - 2}`} fill="none"
                    strokeWidth={strong ? 1.8 : 1} opacity={strong ? 0.95 : 0.45}
                    markerEnd="url(#fsm-arrow)" />
              {/* 编号圆点：只放序号，条件文字在下方清单里（这里放文字必然和框/别的文字重叠） */}
              <circle cx={a.labelX} cy={a.labelY} r="7.5" className="fsm-edge-badge" opacity={strong ? 0.95 : 0.6} />
              <text x={a.labelX} y={a.labelY + 3.2} fontSize="9" textAnchor="middle"
                    className="fsm-edge-badge-txt">{a.index}</text>
            </g>
          )
        })}
        <defs>
          <marker id="fsm-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
            <path d="M 0 0 L 8 4 L 0 8 z" fill="#5a6b7a" />
          </marker>
        </defs>
        {geo.boxes.map(b => {
          const isHi = hi.has(b.name)
          const isReset = fsm.resetState === b.name
          const state = fsm.states.find(x => x.name === b.name)
          return (
            <g key={b.name} className={`fsm-state${isHi ? ' hi' : ''}${isReset ? ' reset' : ''}`}
               data-testid={`fsm-state-${b.name}`} onClick={() => onReveal?.(state?.line ?? 0)}
               style={{ cursor: onReveal ? 'pointer' : 'default' }}>
              <title>{`${b.name}${state?.value ? ` = ${state.value}` : ''}（第 ${state?.line ?? '?'} 行）`}</title>
              {/* 复位标记放在框**外面上方**：放框内会和状态名压在一起 */}
              {isReset && (
                <text x={b.x + 2} y={b.y - 5} fontSize="8.5" className="fsm-reset-tag">复位</text>
              )}
              <rect x={b.x} y={b.y} width={b.w} height={b.h} rx="6" />
              <text x={b.x + b.w / 2} y={b.y + b.h / 2 + 4} textAnchor="middle" fontSize="11">
                {clip(b.name, 20)}
              </text>
            </g>
          )
        })}
      </svg>

      {fsm.edges.length > 0 && (
        <div className="fsm-edges" data-testid="fsm-edge-list">
          {fsm.edges.map((e, i) => (
            <div className={`fsm-edge-row${hi.has(e.from) || hi.has(e.to) ? ' strong' : ''}`}
                 key={`${e.from}-${e.to}-${i}`} data-testid={`fsm-edge-row-${e.from}-${e.to}`}>
              <span className="fsm-edge-idx">#{i + 1}</span>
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
