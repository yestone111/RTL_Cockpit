// 信号流向视图（弹窗右窗）：三列流向图 + 明细清单
//
//   左列 来源 →  中间 本信号（模块内）  → 右列 去向
//
// 数据来自 core/signalFlow.ts（纯结构启发式，界面标注“粗略”）。
//
// 可点击（2026-10-01 新增）：来源/去向里**指向本模块另一个信号**的节点可以直接点，
// 相当于在信号清单里点了那个信号——左右两窗一起切到新信号为基准。
// 判定交给调用方的 `canPick`（它才知道本模块有哪些信号）；本视图只负责画可点样式与事件。
// 注意不是所有节点都能点，且**不能假装能点**：
//   · `logic` 节点的 label 是驱动/流入的**另一个信号名** → 可点（真实工程里最常见）；
//   · `input-port` 节点若 label ≠ 当前信号（另一路输入参与驱动）→ 可点；
//   · `instance-in/out/unknown` 的 label 是「实例名.端口名」，它连的就是**当前这条连线本身**，
//     切过去还是同一个信号，故不可点（title 里说明原因）；
//   · `const`（常量/字面量）、`逻辑运算` 之类的占位 label 不是信号，也不可点。

import type { FlowNode, SignalFlow } from '../../core/signalFlow'

/** 节点选择能力：由 ModuleDetailPanel 注入（它持有本模块信号清单与当前信号） */
export interface FlowPickProps {
  /** 该标签能否作为切换目标（本模块信号 且 ≠ 当前信号） */
  canPick?: (label: string) => boolean
  /** 点击节点 / 明细行 → 以该信号为基准切换整对弹窗 */
  onPick?: (label: string) => void
}

const KIND_LABEL: Record<FlowNode['kind'], string> = {
  'input-port': '输入端口',
  'output-port': '输出端口',
  'instance-out': '实例输出',
  'instance-in': '实例输入',
  'instance-unknown': '实例端口?',
  logic: '内部逻辑',
  const: '常量',
}

/** SVG 文本截断（超长用 … 收尾，完整内容走 title 提示） */
function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s
}

/** 节点配色分组 */
function toneOf(n: FlowNode, side: 'src' | 'snk'): string {
  if (n.kind === 'const') return 'fl-const'
  if (n.kind === 'input-port') return 'fl-src'
  if (n.kind === 'output-port') return 'fl-snk'
  if (n.kind === 'instance-out') return 'fl-src'
  if (n.kind === 'instance-in') return 'fl-snk'
  if (n.kind === 'instance-unknown') return 'fl-unknown'
  return side === 'src' ? 'fl-logic-src' : 'fl-logic-snk'
}

const ORIGIN_TEXT: Record<SignalFlow['origin'], string> = {
  input: '输入端口', output: '输出端口', inout: '双向端口', internal: '内部信号',
}

/** 实例端口的 label 形如 `u_alu.clk`：它标识的是**当前这条连线**，不是另一个信号 */
const isInstancePortKind = (k: FlowNode['kind']) =>
  k === 'instance-in' || k === 'instance-out' || k === 'instance-unknown'

function FlowDiagram(props: { flow: SignalFlow } & FlowPickProps) {
  const f = props.flow
  const { canPick, onPick } = props
  const BOX_W = 170
  const BOX_H = 34
  const ROW_H = 46
  const GAP_X = 46
  const PAD = 6
  // 顶部**列标题带**：标题基线 y = TITLE_H-14 = 12，带内留到 TITLE_H 为止，节点一律从 TITLE_H 之下开始。
  // 原实现没有这条带（PAD=6、标题基线 y=12、最上一行矩形顶边也正好在 y=12），
  // 于是圆角矩形会贴住甚至压住「来源 / 本模块信号 / 去向」这几个字（实测重叠 2px）。
  // TITLE_H 取 26 而不是"刚好放下标题"的 18：① 中间那格「本信号」框高 46（比普通节点高 12），
  // 只有一行时它的顶边正好落在 TITLE_H 上，是净空最小的一处；② 中文字形 bbox 会伸到基线下方
  // ≈3 单位，所以实际净空 = TITLE_H - 基线 - 3。520 视口缩放仅 0.32，留 14 单位（实测 ≈3.5px）
  // 才稳稳高于 RT-N09 的 2px 门限——留 10 单位时实测只有 2.2px，属临界。
  const TITLE_H = 26

  const srcs = f.sources
  const snks = f.sinks
  const rows = Math.max(srcs.length, snks.length, 1)
  const rowsH = rows * ROW_H
  const height = TITLE_H + rowsH + PAD
  const width = BOX_W * 3 + GAP_X * 2 + PAD * 2
  const colX = [PAD, PAD + BOX_W + GAP_X, PAD + (BOX_W + GAP_X) * 2]
  /** 行区域（列标题带之下）的垂直中心 */
  const centerY = TITLE_H + rowsH / 2
  /** 第 i 个（共 n 个）节点在列内的垂直中心：整列在**行区域内**居中 */
  const yOf = (i: number, n: number) => TITLE_H + (rowsH - n * ROW_H) / 2 + i * ROW_H + ROW_H / 2

  const box = (x: number, cy: number, node: FlowNode, tone: string, key: string) => {
    const pick = !!onPick && !!canPick?.(node.label)
    const hint = `${node.label}${node.detail ? ` — ${node.detail}` : ''}${node.line ? ` (L${node.line})` : ''}`
    const title = pick
      ? `${hint} · 点击切换到这个信号`
      : isInstancePortKind(node.kind)
        ? `${hint} · 实例端口，连的就是当前这条连线`
        : hint
    return (
      <g key={key}
         className={`fl-node ${tone}${pick ? ' fl-node-pick' : ''}`}
         role={pick ? 'button' : undefined}
         tabIndex={pick ? 0 : undefined}
         aria-label={pick ? `切换到信号 ${node.label}` : undefined}
         onClick={pick ? () => onPick?.(node.label) : undefined}
         onKeyDown={pick
           ? (e) => {
               if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick?.(node.label) }
             }
           : undefined}>
        <title>{title}</title>
        <rect x={x} y={cy - BOX_H / 2} width={BOX_W} height={BOX_H} rx={7} />
        <text x={x + 10} y={cy - 3} className="fl-label">{clip(node.label, 21)}</text>
        <text x={x + 10} y={cy + 10} className="fl-sub">{clip(KIND_LABEL[node.kind], 22)}</text>
        {/* 常驻的"可跳转"箭头：只靠 hover 变色的话，静态下一眼看不出哪些能点。
            用 path 画而不是文字字形，免得依赖字体里有没有 ↗。 */}
        {pick && (
          <path className="fl-pick-mark"
                d={`M ${x + BOX_W - 18} ${cy - 4} L ${x + BOX_W - 11} ${cy - 11} ` +
                   `M ${x + BOX_W - 11} ${cy - 11} h -5 M ${x + BOX_W - 11} ${cy - 11} v 5`} />
        )}
      </g>
    )
  }

  const arrow = (x1: number, y1: number, x2: number, y2: number, key: string) => (
    <path key={key} className="fl-arrow"
          d={`M ${x1} ${y1} C ${x1 + GAP_X / 2} ${y1}, ${x2 - GAP_X / 2} ${y2}, ${x2} ${y2}`} />
  )

  return (
    <svg className="fl-svg" viewBox={`0 0 ${width} ${height}`} width="100%"
         preserveAspectRatio="xMidYMid meet" role="img"
         aria-label={`信号 ${f.signal} 的流向图`}>
      {/* 列标题（基线恒为 12）；普通节点最上沿 TITLE_H+6 = 32，中间框 26，最小净空 ≈11 单位 */}
      <text x={colX[0]} y={TITLE_H - 14} className="fl-col-title">来源</text>
      <text x={colX[1]} y={TITLE_H - 14} className="fl-col-title">本模块信号</text>
      <text x={colX[2]} y={TITLE_H - 14} className="fl-col-title">去向</text>

      {/* 连线（画在节点下层） */}
      {srcs.map((_, i) => arrow(colX[0] + BOX_W, yOf(i, srcs.length), colX[1], centerY, `as${i}`))}
      {snks.map((_, i) => arrow(colX[1] + BOX_W, centerY, colX[2], yOf(i, snks.length), `ak${i}`))}

      {/* 来源列 */}
      {srcs.length === 0
        ? box(colX[0], centerY, { kind: 'const', label: '未识别到来源' }, 'fl-empty', 'es')
        : srcs.map((n, i) => box(colX[0], yOf(i, srcs.length), n, toneOf(n, 'src'), `s${i}`))}

      {/* 中间：本信号 */}
      <g className="fl-node fl-center">
        <title>{`${f.signal} — ${ORIGIN_TEXT[f.origin]}`}</title>
        <rect x={colX[1]} y={centerY - 23} width={BOX_W} height={46} rx={9} />
        <text x={colX[1] + BOX_W / 2} y={centerY - 2} className="fl-center-name" textAnchor="middle">
          {clip(f.signal, 18)}
        </text>
        <text x={colX[1] + BOX_W / 2} y={centerY + 14} className="fl-center-sub" textAnchor="middle">
          {ORIGIN_TEXT[f.origin]}
        </text>
      </g>

      {/* 去向列 */}
      {snks.length === 0
        ? box(colX[2], centerY, { kind: 'const', label: '未识别到去向' }, 'fl-empty', 'ek')
        : snks.map((n, i) => box(colX[2], yOf(i, snks.length), n, toneOf(n, 'snk'), `k${i}`))}
    </svg>
  )
}

/** 一组节点的明细清单（能切换的信号，整行也可点，和上图里的圆角矩形等价） */
function NodeList(props: { title: string; nodes: FlowNode[]; side: 'src' | 'snk' } & FlowPickProps) {
  const { canPick, onPick } = props
  return (
    <div className="fl-list">
      <div className="fl-list-title">{props.title}（{props.nodes.length}）</div>
      {props.nodes.length === 0
        ? <div className="fl-list-empty">—</div>
        : props.nodes.map((n, i) => {
            const pick = !!onPick && !!canPick?.(n.label)
            const body = (
              <>
                <span className={`fl-dot ${toneOf(n, props.side)}`} />
                <code className="fl-list-label">{n.label}</code>
                {n.detail && <span className="fl-list-detail">{n.detail}</span>}
                {n.line !== undefined && <span className="fl-list-line">L{n.line}</span>}
                {pick && <span className="fl-pick-mark-txt" aria-hidden="true">↗</span>}
              </>
            )
            return pick
              ? (
                <div key={i} className="fl-list-row fl-list-row-pick" role="button" tabIndex={0}
                     title={`切换到信号 ${n.label}`}
                     onClick={() => onPick?.(n.label)}
                     onKeyDown={e => {
                       if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onPick?.(n.label) }
                     }}>
                  {body}
                </div>
              )
              : <div key={i} className="fl-list-row">{body}</div>
          })}
    </div>
  )
}

export default function SignalFlowView(props: { flow: SignalFlow; /** 是否显示来源/去向明细清单（默认**不显示**，R57） */ showDetailLists?: boolean } & FlowPickProps) {
  const f = props.flow
  return (
    <div className="fl-body">
      <div className="fl-summary">
        <span className="fl-badge">来源 {f.sources.length}</span>
        <span className="fl-badge">途经实例 {f.viaInstances.length}</span>
        <span className="fl-badge">去向 {f.sinks.length}</span>
        <span className="rough-mark">粗略</span>
      </div>

      <FlowDiagram flow={f} canPick={props.canPick} onPick={props.onPick} />

      <div className="fl-legend">
        <span><i className="fl-dot fl-src" />来源</span>
        <span><i className="fl-dot fl-snk" />去向</span>
        <span><i className="fl-dot fl-const" />常量</span>
        <span><i className="fl-dot fl-unknown" />方向未知</span>
        <span className="fl-pick-hint">↗ 可点：切到该信号</span>
      </div>

      {/*
        2026-11-18（R57，用户要求）：**去掉来源/去向明细清单** ——
        左侧语句窗已经能看代码，这两份清单是把流向图又抄了一遍，还占掉了状态机图要用的竖向空间。
        流向图本身（圆角矩形可点）完全保留，切换信号的能力不变。
        需要临时看清单时把 showDetailLists 打开即可（给调试/将来留口子）。
      */}
      {props.showDetailLists === true && (
        <>
          <NodeList title="来源明细" nodes={f.sources} side="src" canPick={props.canPick} onPick={props.onPick} />
          <NodeList title="去向明细" nodes={f.sinks} side="snk" canPick={props.canPick} onPick={props.onPick} />
        </>
      )}

      {f.viaInstances.length > 0 && (
        <div className="fl-list">
          <div className="fl-list-title">途经实例（{f.viaInstances.length}）</div>
          {f.viaInstances.map((v, i) => (
            <div key={i} className="fl-list-row">
              <span className={`fl-dot ${v.direction === 'out' ? 'fl-src' : v.direction === 'in' ? 'fl-snk' : 'fl-unknown'}`} />
              <code className="fl-list-label">{v.instanceName}.{v.portName}</code>
              <span className="fl-list-detail">
                {v.moduleName} · {v.direction === 'out' ? '输出' : v.direction === 'in' ? '输入' : '方向未知'}
              </span>
              <span className="fl-list-line">L{v.line}</span>
            </div>
          ))}
        </div>
      )}

      {(f.drivers.length > 0 || f.readers.length > 0) && (
        <details className="fl-details">
          <summary>驱动 / 使用语句（{f.drivers.length + f.readers.length}）</summary>
          {f.drivers.map((d, i) => <div key={`d${i}`} className="fl-stmt fl-stmt-drv">{d}</div>)}
          {f.readers.map((d, i) => <div key={`r${i}`} className="fl-stmt">{d}</div>)}
        </details>
      )}

      {f.notes.length > 0 && (
        <div className="fl-notes">
          {f.notes.map((n, i) => <div key={i} className="fl-note">· {n}</div>)}
        </div>
      )}
    </div>
  )
}
