// 状态机图（模块详情 → 大窗口；2026-11-18，R54 → R60）
//
// 用户需求演进（原话）：
//   · "右侧信号流向窗口…把状态机的图给画出来，放在右侧窗口下方"
//   · "状态机图和字都叠加在一起了" / "箭头也要清晰，不能被遮挡"
//   · "下方清单不要了…我只要完整清晰的状态机图"
//   · "状态机还是弄成一个按钮吧，然后点击，加载成一个很大的窗口，在最前端显示"
//   · 本轮（R60）：①"左侧状态机图和右侧状态跳转中间不要有虚线"（去掉引线）
//                 ②"状态可以点击，点击后，该状态指向下一个状态的箭头要闪光"
//                 ③"右侧状态跳转列表，点击那个列表，左侧的状态和对应的连线要亮起来"
//
// 因此现在是**左图右表**：
//   左：纯 SVG —— 状态框 + 正交单向箭头（无文字、无引线）；
//   右：状态跳转列表（每行 = 一条迁移：`A → B  条件  L行号`），可点。
// 交互：
//   点状态框 → 该状态的**所有出边闪光**（`edgesFromState`）；
//   点列表行 → 该行两端状态与这条边**亮起**（`highlightForEdge`）。
// 诚实边界：图是**静态推导**（不是仿真），顶部常驻「静态推导 · 非仿真」；认不出的地方进 warnings。

import { useState } from 'react'
import type { FsmModel } from '../../core/fsm'
import { fsmDiagramGeometry, edgesFromState, highlightForEdge, FSM_LAYERED_OPTS } from '../../core/fsm'

export interface FsmDiagramProps {
  fsm: FsmModel
  /** 当前信号触及的状态（高亮） */
  highlight: readonly string[]
  reason: string
  onReveal?: (line: number) => void
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

export function FsmDiagram(props: FsmDiagramProps) {
  const { fsm, highlight, reason, onReveal } = props
  // 分层摆放：每个状态独占一行（用户要求：横向排列会让不同模块的横线重叠）
  const geo = fsmDiagramGeometry(fsm, FSM_LAYERED_OPTS)
  /** 点状态后"闪光"的边（该状态的出边） */
  const [flash, setFlash] = useState<number[]>([])
  const [flashState, setFlashState] = useState<string | null>(null)
  /** 点列表行后"亮起"的边与两端状态 */
  const [litEdge, setLitEdge] = useState<number | null>(null)
  const [litStates, setLitStates] = useState<string[]>([])

  const hi = new Set(highlight)
  const lit = new Set(litStates)
  const flashSet = new Set(flash)

  return (
    <div className="fsm-split" data-testid="fsm-sectional">
      {/* ── 左：纯图 ── */}
      <div className="fsm-left">
        <div className="fsm-head">
          <b>状态机：{fsm.stateVar}</b>
          {fsm.stateType && <span className="fsm-type">{fsm.stateType}</span>}
          <span className="fsm-count">{fsm.states.length} 状态 · {fsm.edges.length} 迁移</span>
          <span className="spacer" />
          <span className="fsm-badge" title="从 case/赋值静态推导，不是仿真">静态推导 · 非仿真</span>
        </div>
        <div className="fsm-reason" data-testid="fsm-reason">
          {reason}
          {fsm.resetState && <> ｜ 复位进入 <code>{fsm.resetState}</code></>}
        </div>
        <div className="fsm-hint">点状态框 → 它的出边会闪光；点右侧某一行 → 对应状态与连线亮起</div>

        <svg className="fsm-svg" data-testid="fsm-diagram" width={geo.width} height={geo.height}
             viewBox={`0 0 ${geo.width} ${geo.height}`} role="img" aria-label={`${fsm.stateVar} 状态机`}>
          <defs>
            <marker id="fsm-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth={FSM_LAYERED_OPTS.markerSize} markerHeight={FSM_LAYERED_OPTS.markerSize} markerUnits="userSpaceOnUse" orient="auto">
              <path d="M 0 0 L 8 4 L 0 8 z" fill="#5a6b7a" />
            </marker>
            <marker id="fsm-arrow-hot" viewBox="0 0 8 8" refX="7" refY="4" markerWidth={FSM_LAYERED_OPTS.markerSize} markerHeight={FSM_LAYERED_OPTS.markerSize} markerUnits="userSpaceOnUse" orient="auto">
              <path d="M 0 0 L 8 4 L 0 8 z" fill="#e8890c" />
            </marker>
            <marker id="fsm-arrow-lit" viewBox="0 0 8 8" refX="7" refY="4" markerWidth={FSM_LAYERED_OPTS.markerSize} markerHeight={FSM_LAYERED_OPTS.markerSize} markerUnits="userSpaceOnUse" orient="auto">
              <path d="M 0 0 L 8 4 L 0 8 z" fill="#1f6fb2" />
            </marker>
          </defs>

          {geo.edges.map(a => {
            // 几何里的 index 是 1 基（给人看的 #序号），交互辅助函数用 0 基 → 统一减 1 比较
            const isFlash = flashSet.has(a.index - 1)
            const isLit = litEdge === a.index - 1
            const strong = hi.has(a.from) || hi.has(a.to)
            const cls = `fsm-path${isFlash ? ' flash' : ''}${isLit ? ' lit' : ''}${strong ? ' strong' : ''}`
            const marker = isFlash ? 'url(#fsm-arrow-hot)' : isLit ? 'url(#fsm-arrow-lit)' : 'url(#fsm-arrow)'
            const d = a.points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ')
            return (
              <path key={`p-${a.index}`} className={cls} d={d} fill="none"
                    strokeWidth={isLit || isFlash ? 2.4 : strong ? 1.9 : 1.2}
                    opacity={isLit || isFlash ? 1 : strong ? 0.95 : 0.55}
                    markerEnd={marker} data-testid={`fsm-edge-${a.from}-${a.to}`}
                    data-edge-index={a.index - 1} />
            )
          })}

          {geo.boxes.map(b => {
            const isHi = hi.has(b.name)
            const isLitState = lit.has(b.name)
            const isFlashOrigin = flashState === b.name
            const isReset = fsm.resetState === b.name
            const state = fsm.states.find(x => x.name === b.name)
            // 点列表选中的两端状态用**橙色**（与闪光同色），不再用蓝色
            const cls = `fsm-state${isHi ? ' hi' : ''}${isLitState ? ' lit-orange' : ''}${isFlashOrigin ? ' flash-origin' : ''}${isReset ? ' reset' : ''}`
            return (
              <g key={b.name} className={cls} data-testid={`fsm-state-${b.name}`}
                 onClick={() => {
                   // 点状态：该状态的所有出边闪光（再点一次取消）
                   if (flashState === b.name) { setFlashState(null); setFlash([]); return }
                   setFlashState(b.name)
                   setFlash(edgesFromState(fsm, b.name))
                   setLitEdge(null); setLitStates([])
                 }}
                 style={{ cursor: 'pointer' }}>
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

      {/* ── 右：状态跳转列表（可点 → 左侧亮起） ── */}
      <div className="fsm-right" data-testid="fsm-transitions">
        <div className="fsm-right-head">状态跳转（{fsm.edges.length}）</div>
        {fsm.edges.length === 0
          ? <div className="fsm-right-empty">没有识别到迁移（`state &lt;= …` 可能在别的 always 里）</div>
          : fsm.edges.map((e, i) => {
              const isLit = litEdge === i
              const isFlash = flashSet.has(i)
              return (
                <button key={i} className={`fsm-row${isLit ? ' lit' : ''}${isFlash ? ' flash' : ''}`}
                        data-testid={`fsm-row-${i}`} data-edge-index={i}
                        title={onReveal ? `跳到源码第 ${e.line} 行` : undefined}
                        onClick={() => {
                          const { states, edge } = highlightForEdge(fsm, i)
                          // 用户要求：点右侧列表 → 对应的走线**橙色闪烁**（与点状态同色）
                          setLitEdge(edge); setLitStates(states)
                          setFlashState(states[0] ?? null)
                          setFlash(edge === null ? [] : [edge])
                        }}
                        onDoubleClick={() => onReveal?.(e.line)}>
                  <span className="fsm-row-idx">#{i + 1}</span>
                  <code className="fsm-row-from">{e.from}</code>
                  <span className="fsm-row-arrow">→</span>
                  <code className="fsm-row-to">{e.to}</code>
                  <span className="fsm-row-cond" title={e.cond}>{clip(e.cond, 40)}</span>
                  <span className="fsm-row-line" role="button" tabIndex={0}
                        title="跳到源码"
                        onClick={ev => { ev.stopPropagation(); onReveal?.(e.line) }}
                        onKeyDown={ev => { if (ev.key === 'Enter') { ev.stopPropagation(); onReveal?.(e.line) } }}>L{e.line}</span>
                </button>
              )
            })}
      </div>
    </div>
  )
}

export default FsmDiagram
