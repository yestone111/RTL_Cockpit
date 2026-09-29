// 信号流向视图（弹窗右窗）：三列流向图 + 明细清单
//
//   左列 来源 →  中间 本信号（模块内）  → 右列 去向
//
// 数据来自 core/signalFlow.ts（纯结构启发式，界面标注“粗略”）。

import type { FlowNode, SignalFlow } from '../../core/signalFlow'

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

function FlowDiagram(props: { flow: SignalFlow }) {
  const f = props.flow
  const BOX_W = 170
  const BOX_H = 34
  const ROW_H = 46
  const GAP_X = 46
  const PAD = 6

  const srcs = f.sources
  const snks = f.sinks
  const rows = Math.max(srcs.length, snks.length, 1)
  const height = rows * ROW_H + PAD * 2
  const width = BOX_W * 3 + GAP_X * 2 + PAD * 2
  const colX = [PAD, PAD + BOX_W + GAP_X, PAD + (BOX_W + GAP_X) * 2]
  const centerY = height / 2
  /** 第 i 个（共 n 个）节点在列内的垂直中心 */
  const yOf = (i: number, n: number) => PAD + (height - PAD * 2 - n * ROW_H) / 2 + i * ROW_H + ROW_H / 2

  const box = (x: number, cy: number, node: FlowNode, tone: string, key: string) => (
    <g key={key} className={`fl-node ${tone}`}>
      <title>{`${node.label}${node.detail ? ` — ${node.detail}` : ''}${node.line ? ` (L${node.line})` : ''}`}</title>
      <rect x={x} y={cy - BOX_H / 2} width={BOX_W} height={BOX_H} rx={7} />
      <text x={x + 10} y={cy - 3} className="fl-label">{clip(node.label, 21)}</text>
      <text x={x + 10} y={cy + 10} className="fl-sub">{clip(KIND_LABEL[node.kind], 22)}</text>
    </g>
  )

  const arrow = (x1: number, y1: number, x2: number, y2: number, key: string) => (
    <path key={key} className="fl-arrow"
          d={`M ${x1} ${y1} C ${x1 + GAP_X / 2} ${y1}, ${x2 - GAP_X / 2} ${y2}, ${x2} ${y2}`} />
  )

  return (
    <svg className="fl-svg" viewBox={`0 0 ${width} ${height}`} width="100%"
         preserveAspectRatio="xMidYMid meet" role="img"
         aria-label={`信号 ${f.signal} 的流向图`}>
      {/* 列表头 */}
      <text x={colX[0]} y={12} className="fl-col-title">来源</text>
      <text x={colX[1]} y={12} className="fl-col-title">本模块信号</text>
      <text x={colX[2]} y={12} className="fl-col-title">去向</text>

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

/** 一组节点的明细清单 */
function NodeList(props: { title: string; nodes: FlowNode[]; side: 'src' | 'snk' }) {
  return (
    <div className="fl-list">
      <div className="fl-list-title">{props.title}（{props.nodes.length}）</div>
      {props.nodes.length === 0
        ? <div className="fl-list-empty">—</div>
        : props.nodes.map((n, i) => (
            <div key={i} className="fl-list-row">
              <span className={`fl-dot ${toneOf(n, props.side)}`} />
              <code className="fl-list-label">{n.label}</code>
              {n.detail && <span className="fl-list-detail">{n.detail}</span>}
              {n.line !== undefined && <span className="fl-list-line">L{n.line}</span>}
            </div>
          ))}
    </div>
  )
}

export default function SignalFlowView(props: { flow: SignalFlow }) {
  const f = props.flow
  return (
    <div className="fl-body">
      <div className="fl-summary">
        <span className="fl-badge">来源 {f.sources.length}</span>
        <span className="fl-badge">途经实例 {f.viaInstances.length}</span>
        <span className="fl-badge">去向 {f.sinks.length}</span>
        <span className="rough-mark">粗略</span>
      </div>

      <FlowDiagram flow={f} />

      <div className="fl-legend">
        <span><i className="fl-dot fl-src" />来源</span>
        <span><i className="fl-dot fl-snk" />去向</span>
        <span><i className="fl-dot fl-const" />常量</span>
        <span><i className="fl-dot fl-unknown" />方向未知</span>
      </div>

      <NodeList title="来源明细" nodes={f.sources} side="src" />
      <NodeList title="去向明细" nodes={f.sinks} side="snk" />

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
