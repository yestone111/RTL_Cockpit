// 状态机静态提取（2026-11-18，R54）
//
// 用户需求（原话）："模块详情，信号清单中选中信号之后，弹出两个窗口，右侧信号流向窗口，
// 当信号涉及到状态机的时候，最好把状态机的图给画出来，放在右侧窗口下方"
//
// 现实约束：
//   · 本仓没有仿真器，**只能静态推导** —— 图必须标注"不是仿真"，并且每条边都带证据行号；
//   · 状态机的写法千差万别（enum/localparam/宏、单 always/双 always、case/if 链、generate 里的 FSM）；
//     这里只认**结构清晰的那一类**（也正是本项目 `ffn_dma_desc_bram.sv` 这类写法）：
//       typedef enum {...} t_xxx_state;  t_xxx_state state;
//       always @(posedge clk) begin if (!rst) state <= IDLE; else case (state) ... endcase end
//     `case (state)` 的标签 = 状态；分支体里 `state <= NEXT;` = 迁移；最近的 `if (...)` = 迁移条件。
//   · 认不出就**如实说认不出**（warnings + partial），绝不编造边。
//
// 输出刻意保持"少而准"：状态、迁移边（带条件与行号）、以及"这个信号在哪些状态里被读写"。

import type { ModuleInfo } from './types'
import { stripComments } from './parser/verilog'

export interface FsmState {
  name: string
  /** 枚举里的值（有的话），仅用于展示 */
  value?: string
  /** 状态标签所在行 */
  line: number
}

export interface FsmEdge {
  from: string
  to: string
  /** 迁移条件（最近的 if 条件；`else` 分支记为 else） */
  cond: string
  line: number
}

export interface FsmModel {
  /** 状态寄存器名（case 的判断对象） */
  stateVar: string
  /** 所在模块 */
  moduleName: string
  /** typedef 名（若有） */
  stateType?: string
  states: FsmState[]
  edges: FsmEdge[]
  /** 复位分支里的初值（若识别到） */
  resetState?: string
  /** case 所在行 */
  caseLine: number
  /** 识别过程中的不确定项（如实上报） */
  warnings: string[]
  /** 是否只识别到一部分（例如有 default 或认不出某些分支） */
  partial: boolean
}

const STATE_NAME_RE = /\b(state|fsm|cur_state|current_state|nxt_state|next_state|st|st_\w+|state_\w+|\w+_state)\b/i
const ENUM_RE = /\btypedef\s+enum\s*(?:[^{]*)?\{([^}]*)\}\s*([A-Za-z_]\w*)/
const CASE_RE = /^\s*case\s*\(\s*([A-Za-z_][\w$]*)\s*\)/
const CASEX_RE = /^\s*case[zx]\s*\(/
// 状态标签既可能是标识符（S_IDLE:），也可能是数值字面量（2'd0: / 3'b001: / 0:）
const LABEL_RE = /^\s*(\d+'[bhd][0-9a-fA-FxXzZ_]+|\d+|[A-Za-z_][\w$]*)\s*:\s*(.*)$/
const ASSIGN_NB_RE = /\b([A-Za-z_][\w$]*)\s*<=\s*(\d+'[bhd][0-9a-fA-FxXzZ_]+|\d+|[A-Za-z_][\w$]*)\s*;/
const IF_RE = /^\s*(?:\}\s*)?if\s*\(([^)]*)\)/
const ELSE_RE = /^\s*\}\s*else\b|^\s*else\b/

/**
 * 从 `typedef enum {...} t_x;` 里取状态名与值。
 *
 * ⚠ 必须支持**多行**枚举（本仓 `ffn_dma_desc_bram.sv` 就是多行的）：
 *   typedef enum {
 *     DESC_IDLE,
 *     ...
 *   } t_desc_state;
 * 所以按行收：找到 `typedef enum` 起始行 → 一直收到 `}` + 类型名那一行。
 */
function parseEmums(src: string): { type: string; states: { name: string; value?: string }[]; line: number }[] {
  const lines = src.split('\n')
  const out: { type: string; states: { name: string; value?: string }[]; line: number }[] = []
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*typedef\s+enum\b/.test(lines[i])) continue
    // 收集到 `} <type>;` 为止（最多 60 行，防跑飞）
    const collected: string[] = []
    let typeName = ''
    let endLine = i
    for (let j = i; j < Math.min(lines.length, i + 60); j++) {
      collected.push(lines[j])
      const close = /}\s*([A-Za-z_]\w*)\s*;/.exec(lines[j])
      if (close) { typeName = close[1]; endLine = j; break }
    }
    if (typeName === '') continue
    const text = collected.join('\n')
    const body = text.slice(text.indexOf('{') + 1, text.lastIndexOf('}'))
    const states: { name: string; value?: string }[] = []
    for (const raw of body.split(',')) {
      const t = raw.replace(/\/\/.*$/, '').replace(/\/\*[\s\S]*?\*\//g, '').trim()
      if (t === '') continue
      const [name, value] = t.split('=').map(x => x.trim())
      if (!/^[A-Za-z_]\w*$/.test(name)) continue
      states.push({ name, value })
    }
    if (states.length > 0) out.push({ type: typeName, states, line: i + 1 })
    i = endLine
  }
  return out
}

/**
 * 提取一个模块里的状态机（可能多个）。
 *
 * 只认"`case (<状态寄存器>)` + 分支里给它赋值"这一类；其余只进 warnings。
 */
export function detectFsms(mod: ModuleInfo, source: string): FsmModel[] {
  const src = stripComments(source)
  const lines = src.split('\n')
  const enums = parseEmums(src)

  const out: FsmModel[] = []
  for (let i = 0; i < lines.length; i++) {
    // `case (state)` 可能跟 `else` / `begin` 写在同一行（仿真/真机都常见）
    const t = lines[i].trim().replace(/^(?:end\s+)?else\s+/, '').replace(/^begin\s+/, '')
    const cm = CASE_RE.exec(t)
    if (!cm) continue
    if (CASEX_RE.test(lines[i])) continue                      // casez/casex 不在"经典 FSM"范围
    const stateVar = cm[1]
    if (!STATE_NAME_RE.test(stateVar)) continue                // 不像状态寄存器 → 不认

    // ① 收集状态标签与迁移（到匹配的 endcase 为止，记录 begin/end 深度）
    const states: FsmState[] = []
    const edges: FsmEdge[] = []
    const warnings: string[] = []
    let partial = false
    let depth = 0
    let cur: string | null = null
    const condStack: { text: string; kind: 'if' | 'else' }[] = []
    let caseIndent = (lines[i].match(/^\s*/) ?? [''])[0].length

    for (let j = i + 1; j < lines.length; j++) {
      const line = lines[j]
      const trimmed = line.trim()
      if (trimmed === '') continue
      if (/^endcase\b/.test(trimmed) && depth === 0) break

      // begin/end 深度（简化：只数 begin/end 关键字，足够应付 if/else + begin/end 块）
      const opens = (trimmed.match(/\bbegin\b/g) ?? []).length
      const closes = (trimmed.match(/\bend\b(?!case|module|function|task|generate|interface|casez|casex)/g) ?? []).length

      // 条件栈
      // 注意 `else if (c)` 很常见：它的条件是 `!(上一个 if) && c`，不能只推 else 或只推 if
      const elseIf = /^\s*\}?\s*else\s+if\s*\(([^)]*)\)/.exec(line)
      const ifm = IF_RE.exec(line)
      if (elseIf) {
        const top = condStack.pop()
        condStack.push({ text: `${top ? `!(${top.text}) && ` : ''}${elseIf[1].trim()}`, kind: 'if' })
      } else if (ifm) condStack.push({ text: ifm[1].trim(), kind: 'if' })
      else if (ELSE_RE.test(line)) {
        const top = condStack[condStack.length - 1]
        condStack.push({ text: top ? `!(${top.text})` : 'else', kind: 'else' })
      }

      // 状态标签：在当前 case 的顶层（depth === 0）且缩进与 case 同级或更深
      const indent = (line.match(/^\s*/) ?? [''])[0].length
      const lm = LABEL_RE.exec(line)
      if (lm && depth === 0 && indent <= caseIndent + 4) {
        const label = lm[1]
        if (label === 'default') { partial = true; cur = null }
        else {
          cur = label
          if (!states.some(s => s.name === label)) states.push({ name: label, line: j + 1 })
        }
        // 同一行可能还有赋值：`IDLE: state <= NEXT;`
        const same = ASSIGN_NB_RE.exec(lm[2] ?? '')
        if (cur !== null && same && same[1] === stateVar) {
          edges.push({ from: cur, to: same[2], cond: condStack.map(c => c.text).join(' && ') || '（无条件）', line: j + 1 })
        }
        depth += opens - closes
        continue
      }

      if (cur !== null) {
        const am = ASSIGN_NB_RE.exec(line)
        if (am && am[1] === stateVar) {
          const to = am[2]
          const cond = condStack.map(c => c.text).join(' && ') || '（无条件）'
          if (!edges.some(e => e.from === cur && e.to === to && e.cond === cond)) {
            edges.push({ from: cur as string, to, cond, line: j + 1 })
          }
          if (!states.some(s => s.name === to)) states.push({ name: to, line: j + 1 })
        }
      }

      depth += opens - closes
      if (depth < 0) depth = 0
      // 退出 if 作用域（end 之后清一层条件栈）
      if (closes > 0) {
        for (let k = 0; k < closes; k++) condStack.pop()
      }
    }

    // ② 用枚举补齐"没有出现在 case 里"的状态（更完整的图），并补 value
    const enumHit = enums.find(e => e.states.some(s => states.some(st => st.name === s.name)))
    if (enumHit) {
      const missing: string[] = []
      for (const es of enumHit.states) {
        const hit = states.find(s => s.name === es.name)
        if (hit) hit.value = es.value
        else { states.push({ name: es.name, value: es.value, line: enumHit.line }); missing.push(es.name) }
      }
      // 枚举声明了却在 `case` 里没有分支 → 图不完整，**如实标出来**
      if (missing.length > 0) {
        partial = true
        warnings.push(`枚举里的 ${missing.join('、')} 在 \`case\` 里没有分支（可能由 default 或别处处理）`)
      }
    } else if (states.length > 0) {
      warnings.push('没找到 typedef enum：状态名来自 `case` 标签，可能不完整')
      partial = true
    }

    // ③ 状态机内部没认出的东西：如实记
    const body = lines.slice(i + 1, i + 1 + 200).join('\n')
    if (!/\bdefault\s*:/.test(body)) warnings.push('`case` 里没有 `default`（可能有未描述的状态）')
    if (edges.length === 0) warnings.push('没认出任何迁移（`state <= …` 可能在别的 always/函数里）')

    if (states.length > 0) {
      out.push({
        stateVar,
        moduleName: mod.moduleName,
        stateType: enumHit?.type,
        states: states.sort((a, b) => a.line - b.line),
        edges,
        resetState: detectResetState(src, stateVar),
        caseLine: i + 1,
        warnings,
        partial,
      })
    }
  }
  return out
}

/** 复位分支里的初值：`if (!rst_n) state <= IDLE;` */
function detectResetState(src: string, stateVar: string): string | undefined {
  const lines = src.split('\n')
  for (const line of lines) {
    if (!/if\s*\(/.test(line)) continue
    const m = ASSIGN_NB_RE.exec(line)
    if (m && m[1] === stateVar) return m[2]
  }
  for (const line of lines) {
    const m = ASSIGN_NB_RE.exec(line)
    if (m && m[1] === stateVar) return m[2]
  }
  return undefined
}

export interface FsmForSignal {
  /** 与该信号相关的状态机（没有则 null） */
  fsm: FsmModel | null
  /** 为什么相关/不相关（给 UI 显示，别含糊） */
  reason: string
  /** 该信号在哪些状态里被读写 */
  statesTouched: string[]
}

/**
 * 判断"这个信号是否涉及状态机"，并给出它触及的状态。
 *
 * 相关 = 它就是状态寄存器，或它在 `case` 分支体里被赋值/读取（含出现在迁移条件里）。
 */
export function fsmForSignal(models: readonly FsmModel[], mod: ModuleInfo, source: string,
  signalName: string): FsmForSignal {
  if (models.length === 0) {
    return { fsm: null, reason: '该模块里没识别到状态机（没有 `case (<状态寄存器>)` 结构）', statesTouched: [] }
  }
  const src = stripComments(source).split('\n')
  for (const fsm of models) {
    if (fsm.stateVar === signalName) {
      return {
        fsm,
        reason: `${signalName} 就是状态寄存器（${fsm.states.length} 个状态、${fsm.edges.length} 条迁移）`,
        statesTouched: fsm.states.map(s => s.name),
      }
    }
    // 看 case 块里有没有引用这个信号（赋值或条件）
    const endLine = findEndcase(src, fsm.caseLine)
    const block = src.slice(fsm.caseLine, endLine + 1)
    const touched = new Set<string>()
    let cur: string | null = null
    for (const line of block) {
      const lm = LABEL_RE.exec(line)
      if (lm && !/'/.test(lm[1])) cur = lm[1]
      if (new RegExp(`\\b${signalName.replace(/[$]/g, '\\\\$')}\\b`).test(line) && cur !== null) touched.add(cur)
    }
    // 迁移条件里出现也算相关
    const inCond = fsm.edges.some(e => e.cond.includes(signalName))
    if (touched.size > 0 || inCond) {
      const states = [...touched]
      return {
        fsm,
        reason: inCond
          ? `${signalName} 出现在迁移条件里（影响走向）`
          : `${signalName} 在 ${states.length} 个状态分支里被引用`,
        statesTouched: states.length > 0 ? states : fsm.states.map(s => s.name),
      }
    }
  }
  return {
    fsm: null,
    reason: '该信号不涉及状态机（既不是状态寄存器，也没出现在 case 分支或迁移条件里）',
    statesTouched: [],
  }
}

function findEndcase(lines: readonly string[], caseLine1: number): number {
  let depth = 0
  for (let i = caseLine1; i < lines.length; i++) {
    const t = lines[i].trim()
    if (/^case\b/.test(t)) depth++
    if (/^endcase\b/.test(t)) {
      depth--
      if (depth === 0) return i
    }
  }
  return Math.min(lines.length - 1, caseLine1 + 300)
}

/** 状态图布局：按状态声明顺序排成竖直链（返回每行的状态分组，供 SVG 用） */
export function layoutFsm(fsm: FsmModel, columns = 3): { rows: FsmState[][] } {
  const rows: FsmState[][] = []
  for (let i = 0; i < fsm.states.length; i += columns) rows.push(fsm.states.slice(i, i + columns))
  return { rows }
}

/**
 * 状态图的**几何**（2026-11-18，R58：用户要求"完整清晰、箭头不被遮挡、下面不要清单"）
 *
 * 走线分三类（每类都有对应断言，不靠肉眼）：
 *   ① **相邻下行**（目标就在下一行）：`源框下沿 → 垂直 ↓ → 行间带 lane → 垂直 ↓ → 目标框上沿`
 *      —— 全程在行间带里，不穿任何框；
 *   ② **同一行**：`源框下沿 → 带内 lane → 目标框下沿`（箭头向上指进目标框底部），同样不穿框；
 *   ③ **跨多行 / 向上**：走**侧边 gutter**（左/右预留通道）—— `源框侧沿 → gutter → 垂直 → 目标框侧沿`，
 *      绝不穿过中间行的框。
 *
 * 标签一律**贴在线旁边**（带内：lane 上方；gutter 内：线的外侧），与线段不相交 → **线和箭头永不被文字盖住**。
 * 带高按该带内的边数动态加高（每条 20px），避免标签互相压。
 */
export interface FsmBox { name: string; x: number; y: number; w: number; h: number }
export interface FsmPoint { x: number; y: number }
export interface FsmEdgeAnchor {
  index: number
  from: string
  to: string
  /** 折线（正交）：起点 → 拐点… → 终点（终点即箭头尖，落在目标框沿外 2px） */
  points: FsmPoint[]
  /** 'band' = 行间带内；'gutter' = 侧边通道 */
  route: 'band' | 'gutter'
  band: number
}
export interface FsmGeometry {
  width: number
  height: number
  boxes: FsmBox[]
  edges: FsmEdgeAnchor[]
  bandHeights: number[]
  /** 左右侧通道宽度（0 = 没用到） */
  gutterL: number
  gutterR: number
}

/** 估算一段文字在 9px 等宽字体下的像素宽度（用于预留标签底衬） */
export function estimateTextWidth(text: string, charW = 5.6): number {
  return Math.max(18, Math.round(text.length * charW) + 8)
}

/** 分层布局（用户要求："不要横向排列模块，分层摆放"）：每个状态独占一行，横向段不再跨列重叠 */
export const FSM_LAYERED_OPTS = {
  cols: 1,
  boxW: 240,
  // 2026-11-19（R66/R67）：箭头比线宽 → 拉高模块；再按"美观"把**纵向与横向间距都放宽**
  boxH: 72,
  baseBand: 88,
  labelSlot: 42,
  gapX: 0,
  pad: 20,
  top: 32,
  gutter: 72,
  /** 箭头标记半径（userSpaceOnUse 下的固定尺寸，渲染层与断言共用） */
  markerSize: 8,
} as const

export function fsmDiagramGeometry(fsm: FsmModel, opts: {
  cols?: number
  boxW?: number
  boxH?: number
  gapX?: number
  baseBand?: number
  labelSlot?: number
  pad?: number
  top?: number
  condChars?: number
  /** 侧通道宽度（跨行/上行边用） */
  gutter?: number
} = {}): FsmGeometry {
  const cols = Math.max(1, opts.cols ?? 3)
  const boxW = opts.boxW ?? 150
  const boxH = opts.boxH ?? 34
  const gapX = opts.gapX ?? 26
  const baseBand = opts.baseBand ?? 34
  const labelSlot = opts.labelSlot ?? 20
  const pad = opts.pad ?? 12
  const top = opts.top ?? 22
  const condChars = opts.condChars ?? 20
  const gutterW = opts.gutter ?? 64
  const rowCount = Math.max(1, Math.ceil(fsm.states.length / cols))

  const rowOf = new Map<string, number>()
  const colOf = new Map<string, number>()
  fsm.states.forEach((s, i) => {
    rowOf.set(s.name, Math.floor(i / cols))
    colOf.set(s.name, i % cols)
  })

  // 先判每条边走哪一类，决定是否需要左右通道
  const plan = fsm.edges.map((e, i) => {
    const ra = rowOf.get(e.from)
    const rb = rowOf.get(e.to)
    const p0 = e.from
    const p1 = e.to
    if (ra === undefined || rb === undefined) return null
    // 自环（A→A）必须单独一类：不然会退化成一个"没有来由的箭头"（用户反馈）
    const kind: 'self' | 'down-adj' | 'same-row' | 'gutter' =
      p0 === p1 ? 'self' : ra === rb ? 'same-row' : (rb === ra + 1 ? 'down-adj' : 'gutter')
    return { e, index: i + 1, ra, rb, kind }
  }).filter((x): x is NonNullable<typeof x> => x !== null)

  const gutterCountL = plan.filter(p => p.kind === 'gutter' && p.rb < p.ra).length
  const gutterCountR = plan.filter(p => p.kind === 'gutter' && p.rb > p.ra).length
  // 侧通道按"要用几条"加宽（每条 10px），这样每条跨行/上行边都有自己的竖向通道
  // 通道别太宽：竖向线离框越近越好（用户反馈"起始位置离框远"）
  // 侧通道**紧贴框列**（用户反馈：向上的箭头起点/竖线离框太远）
  // 宽度 = 8px 间隙 + 每条边 8px + 8px 收尾
  const selfCount = plan.filter(p => p.kind === 'self').length
  // 横向间距（R67）：侧通道起点 14px、每条再让 14px
  const CH_START = 14
  const CH_STEP = 14
  const gutterL = gutterCountL > 0 ? CH_START + gutterCountL * CH_STEP + CH_START : 0
  const gutterR = Math.max(gutterCountR > 0 ? CH_START + gutterCountR * CH_STEP + CH_START : 0,
    selfCount > 0 ? CH_START + selfCount * CH_STEP + CH_START : 0)

  // 2026-11-18（R60，用户要求）：**不再有右侧条件列与虚线引线** —— 图是纯图，
  // 条件/跳转交给右窗的"状态跳转列表"（点列表能反向高亮图上的状态与连线）。
  const width = gutterL + pad * 2 + cols * boxW + (cols - 1) * gapX + gutterR

  // 带内边（down-adj / same-row）按带统计，决定带高
  const perBand = new Map<number, number>()
  for (const p of plan) {
    if (p.kind === 'gutter') continue
    const band = p.kind === 'down-adj' ? p.ra : p.ra
    perBand.set(band, (perBand.get(band) ?? 0) + 1)
  }
  const bandHeights: number[] = []
  for (let b = 0; b < rowCount; b++) {
    const n = perBand.get(b) ?? 0
    bandHeights.push(n === 0 ? baseBand : Math.max(baseBand, n * labelSlot + 26))
  }
  /** 每个带里的边按顺序编号（用于给**唯一**的竖向偏移，避免两根线重合分不清） */
  const bandOrdinal = new Map<number, { k: number; n: number }>()
  {
    const seen = new Map<number, number>()
    for (const p of plan) {
      if (p.kind === 'gutter') continue
      const k = seen.get(p.ra) ?? 0
      seen.set(p.ra, k + 1)
      bandOrdinal.set(p.index, { k, n: perBand.get(p.ra) ?? 1 })
    }
  }

  const rowY: number[] = []
  let acc = pad + top
  for (let r = 0; r < rowCount; r++) {
    rowY.push(acc)
    acc += boxH + bandHeights[r]
  }
  const height = acc + pad

  const boxes: FsmBox[] = fsm.states.map(s => {
    const r = rowOf.get(s.name) ?? 0
    const c = colOf.get(s.name) ?? 0
    return { name: s.name, x: gutterL + pad + c * (boxW + gapX), y: rowY[r], w: boxW, h: boxH }
  })
  const pos = new Map(boxes.map(b => [b.name, b]))

  const slotUsed = new Map<number, number>()
  /** gutter 方向 → 已用条数（给横向短段全局唯一的 y 偏移） */
  const gutterUsed = new Map<'L' | 'R', number>()
  /** 每个状态的自环条数（决定侧向偏移，避免多条自环重叠） */
  const selfUsed = new Map<string, number>()
  const gutterSlotL = new Map<number, number>()
  const gutterSlotR = new Map<number, number>()
  const edges: FsmEdgeAnchor[] = []

  for (const p of plan) {
    const a = pos.get(p.e.from)
    const b = pos.get(p.e.to)
    if (!a || !b) continue
    const cond = p.e.cond.length > condChars ? p.e.cond.slice(0, condChars - 1) + '…' : p.e.cond
    const text = `${p.e.from}→${p.e.to} ${cond}`

    if (p.kind === 'self') {
      // 自环：**从框下沿出去 → 下到 lane → 绕到侧边 → 竖直上行 → 水平指回框的侧沿**
      const k = selfUsed.get(p.e.from) ?? 0
      selfUsed.set(p.e.from, k + 1)
      const right = k % 2 === 0                     // 偶数走右、奇数走左
      const boxR = a.x + a.w
      const boxL = a.x
      // 自环侧通道**排在跨行通道之后**（否则会与 gutter 共用同一个 x → 竖线重合）
      const selfBase = right ? (gutterCountR + k) : (gutterCountL + k)
      const sideX = right ? boxR + CH_START + selfBase * CH_STEP : boxL - CH_START - selfBase * CH_STEP
      const yLane = a.y + a.h + 20 + k * 12
      const cx = a.x + a.w / 2 + (k % 3 - 1) * 8
      const cy = a.y + a.h / 2
      edges.push({
        index: p.index, from: p.e.from, to: p.e.to, route: 'gutter', band: p.ra,
        points: [
          { x: cx, y: a.y + a.h },            // 从框下沿出去
          { x: cx, y: yLane },                // 下到 lane
          { x: sideX, y: yLane },             // 横到侧边
          { x: sideX, y: cy },                // 竖直上行
          { x: right ? boxR + 2 : boxL - 2, y: cy }, // 指回框的侧沿
        ],
      })
      continue
    }

    if (p.kind === 'gutter') {
      const goingDown = p.rb > p.ra
      const slotMap = goingDown ? gutterSlotR : gutterSlotL
      const slot = slotMap.get(p.rb) ?? 0
      slotMap.set(p.rb, slot + 1)
      // 竖向通道**紧贴框列**：右通道 = 框右沿 + 8 + k*8；左通道 = 框左沿 - 8 - k*8
      // （用户反馈：向上的箭头竖线离框太远 —— 原来通道在画布边缘，现在贴着框）
      const boxRight = gutterL + pad + cols * boxW + (cols - 1) * gapX
      const boxLeft = gutterL + pad
      const k = gutterUsed.get(goingDown ? 'R' : 'L') ?? 0
      const gx = goingDown ? boxRight + CH_START + k * CH_STEP : boxLeft - CH_START - k * CH_STEP
      // 横向短段必须**全局唯一**：用该方向的全局序号（不只按目标行计数），
      // 否则不同源/不同目标的跨行边会在同一个 y 上撞成一条（用户反馈"右侧横向线还有重叠"）
      const gIdx = k
      gutterUsed.set(goingDown ? 'R' : 'L', k + 1)
      const maxOff = Math.max(2, Math.floor(boxH / 2) - 8)
      // 用**该方向的全局序号**算偏移（不能按目标行：A→D 与 A→E 目标行不同却都拿到 0 → 撞 y）
      const dirCount = Math.max(1, goingDown ? gutterCountR : gutterCountL)
      const spreadG = Math.max(3, Math.min(8, Math.floor((boxH - 10) / dirCount)))
      const base = Math.round((gIdx - (dirCount - 1) / 2) * spreadG)
      const off1 = Math.max(-maxOff, Math.min(maxOff, base))
      const off2 = off1
      const y1 = a.y + a.h / 2 + off1
      const y2 = b.y + b.h / 2 + off2
      const startX = goingDown ? a.x + a.w : a.x
      const endX = goingDown ? b.x + b.w + 2 : b.x - 2
      edges.push({
        index: p.index, from: p.e.from, to: p.e.to, route: 'gutter', band: p.rb,
        points: [{ x: startX, y: y1 }, { x: gx, y: y1 }, { x: gx, y: y2 }, { x: endX, y: y2 }],
      })
      continue
    }

    // band 内：down-adj 与 same-row
    const band = p.ra
    const bandTop = rowY[band] + boxH
    const slot = slotUsed.get(band) ?? 0
    slotUsed.set(band, slot + 1)
    // 反向边（A→B 与 B→A）必须**各自一条 lane**，否则会叠成"一根线两个方向"
    const reverse = edges.some(x => x.from === p.e.to && x.to === p.e.from)
    const laneY = bandTop + 30 + slot * labelSlot
    // 竖线用**该带内的唯一序号**做偏移（居中对称，步长 5px）：
    // 同一状态框进出的多条边不会再共用同一条竖线 → "重合分不清哪根"的问题消失。
    const ord = bandOrdinal.get(p.index) ?? { k: slot, n: 1 }
    // 横向错开（R68 修回退）：**按该带条数等比分布**在 ±span 内，不再"先乘步长再钳制"
    // —— 钳制会把外侧几条压到同一个 x（用户看到的"向下的线又重合了"）。
    // 步长下限 7px（箭头 8px 宽，相邻箭头才不会碰），跨度上限 36px（仍贴着框）。
    const span = Math.min(36, Math.max(18, Math.round(boxW * 0.3)))
    const step = ord.n > 1 ? Math.max(7, Math.min(28, span / (ord.n - 1))) : 0
    const shift = Math.round((ord.k - (ord.n - 1) / 2) * step)
    const ax = a.x + a.w / 2 + shift
    const bx = b.x + b.w / 2 + shift
    const startY = a.y + a.h
    const endY = p.kind === 'down-adj' ? b.y - 2 : b.y + b.h + 2
    edges.push({
      index: p.index, from: p.e.from, to: p.e.to, route: 'band', band,
      points: [{ x: ax, y: startY }, { x: ax, y: laneY }, { x: bx, y: laneY }, { x: bx, y: endY }],
    })
  }
  return { width, height, boxes, edges, bandHeights, gutterL, gutterR }
}

/** 矩形是否与某个状态框相交（标签/线段用；margin 为额外余量） */
export function rectHitsBox(geom: FsmGeometry, x: number, y: number, w: number, h: number, margin = 2): FsmBox | null {
  for (const b of geom.boxes) {
    if (x < b.x + b.w + margin && x + w > b.x - margin && y < b.y + b.h + margin && y + h > b.y - margin) return b
  }
  return null
}

/** 折线的每一段（轴对齐）→ 细长矩形，便于做"线是否被框/标签穿过"的断言 */
/** 每段线收缩 `shrink` 像素（端点本来就贴在框沿上，不能算"穿框"） */
export function edgeSegments(geom: FsmGeometry, shrink = 2): { from: string; to: string; seg: [number, number, number, number] }[] {
  const out: { from: string; to: string; seg: [number, number, number, number] }[] = []
  for (const e of geom.edges) {
    for (let i = 0; i < e.points.length - 1; i++) {
      const p = e.points[i]
      const q = e.points[i + 1]
      const horiz = Math.abs(p.y - q.y) < 0.5
      const len = horiz ? Math.abs(p.x - q.x) : Math.abs(p.y - q.y)
      if (len <= shrink * 2) continue          // 太短的段不参与判定
      const x1 = Math.min(p.x, q.x) + (horiz ? shrink : 0) - 0.6
      const y1 = Math.min(p.y, q.y) + (horiz ? 0 : shrink) - 0.6
      const w = (horiz ? len - shrink * 2 : 1.2)
      const h = (horiz ? 1.2 : len - shrink * 2)
      out.push({ from: e.from, to: e.to, seg: [x1, y1, w, h] })
    }
  }
  return out
}


/** 从某状态出发的所有迁移（用户要求：点状态后，指向下一个状态的箭头要闪光） */
export function edgesFromState(fsm: FsmModel, stateName: string): number[] {
  return fsm.edges.map((e, i) => (e.from === stateName ? i : -1)).filter(i => i >= 0)
}

/** 点右侧列表某一行 → 该行两端的状态 + 这条边（用户要求：点列表左侧状态和连线亮起来） */
export function highlightForEdge(fsm: FsmModel, edgeIndex: number): { states: string[]; edge: number | null } {
  const e = fsm.edges[edgeIndex]
  if (!e) return { states: [], edge: null }
  return { states: [e.from, e.to], edge: edgeIndex }
}

/**
 * 全局线段重合审计（2026-11-19，R69；用户要求"上下左右都不要出现重叠"）
 *
 * 把每条边拆成轴对齐线段，两两比较：**同一条线（x 或 y 相差 <2）且区间重叠 > tolerance** 即判重合。
 * 这是"所有方向一次查完"的判据 —— 冒烟与浏览器都用它，避免再出现"修了横的、竖的又撞"。
 */
export function findSegmentOverlaps(geom: FsmGeometry, tolerance = 2): { axis: 'v' | 'h'; at: number; a: number; b: number; overlap: number }[] {
  const segs: { e: number; axis: 'v' | 'h'; at: number; lo: number; hi: number }[] = []
  geom.edges.forEach((e, ei) => {
    for (let i = 0; i < e.points.length - 1; i++) {
      const p = e.points[i]
      const q = e.points[i + 1]
      if (Math.abs(p.x - q.x) < 0.5) {
        segs.push({ e: ei, axis: 'v', at: Math.round(p.x), lo: Math.min(p.y, q.y), hi: Math.max(p.y, q.y) })
      } else if (Math.abs(p.y - q.y) < 0.5) {
        segs.push({ e: ei, axis: 'h', at: Math.round(p.y), lo: Math.min(p.x, q.x), hi: Math.max(p.x, q.x) })
      }
    }
  })
  const out: { axis: 'v' | 'h'; at: number; a: number; b: number; overlap: number }[] = []
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const A = segs[i]
      const B = segs[j]
      if (A.e === B.e || A.axis !== B.axis) continue
      if (Math.abs(A.at - B.at) >= tolerance) continue
      const overlap = Math.min(A.hi, B.hi) - Math.max(A.lo, B.lo)
      if (overlap > tolerance) out.push({ axis: A.axis, at: A.at, a: A.e, b: B.e, overlap })
    }
  }
  return out
}
