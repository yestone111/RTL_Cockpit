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
  /** 条件标签矩形 */
  labelX: number
  labelY: number
  labelW: number
  labelH: number
  /** 'band' = 行间带内；'gutter' = 侧边通道 */
  route: 'band' | 'gutter'
  /** 引线（到右侧条件列；一两段水平/垂直短线） */
  lead?: FsmPoint[]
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
    if (ra === undefined || rb === undefined) return null
    const kind: 'down-adj' | 'same-row' | 'gutter' =
      ra === rb ? 'same-row' : (rb === ra + 1 ? 'down-adj' : 'gutter')
    return { e, index: i + 1, ra, rb, kind }
  }).filter((x): x is NonNullable<typeof x> => x !== null)

  const needGutterL = plan.some(p => p.kind === 'gutter' && p.rb < p.ra)
  const needGutterR = plan.some(p => p.kind === 'gutter' && p.rb > p.ra)
  const gutterL = needGutterL ? gutterW : 0
  const gutterR = needGutterR ? gutterW : 0

  /** 右侧"条件列"宽度（条件文字统一放这里，线与箭头永远不被压） */
  const labelColW = Math.min(220, Math.max(120, Math.round(estimateTextWidth('M'.repeat(condChars + 8), 5.6))))
  const diagramW = gutterL + pad * 2 + cols * boxW + (cols - 1) * gapX + gutterR
  const labelColX = diagramW + 6
  const width = labelColX + labelColW + pad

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
  const gutterSlotL = new Map<number, number>()
  const gutterSlotR = new Map<number, number>()
  const edges: FsmEdgeAnchor[] = []

  for (const p of plan) {
    const a = pos.get(p.e.from)
    const b = pos.get(p.e.to)
    if (!a || !b) continue
    const cond = p.e.cond.length > condChars ? p.e.cond.slice(0, condChars - 1) + '…' : p.e.cond
    const text = `${p.e.from}→${p.e.to} ${cond}`

    if (p.kind === 'gutter') {
      const goingDown = p.rb > p.ra
      const slotMap = goingDown ? gutterSlotR : gutterSlotL
      const slot = slotMap.get(p.rb) ?? 0
      slotMap.set(p.rb, slot + 1)
      // 垂直通道的 x：左/右 gutter 的中线（多条边时按 slot 错开 8px，避免完全重合）
      const baseX = goingDown ? (width - gutterR / 2) : (gutterL / 2)
      const reverseG = plan.some(x => x !== p && x.e.from === p.e.to && x.e.to === p.e.from)
      const gx = baseX + (slot % 2 === 0 ? -6 : 6) + (reverseG ? 6 : 0)
      const y1 = a.y + a.h / 2
      const y2 = b.y + b.h / 2
      const startX = goingDown ? a.x + a.w : a.x
      const endX = goingDown ? b.x + b.w + 2 : b.x - 2
      const labelW = Math.min(estimateTextWidth(text), labelColW - 12)
      const midY = (y1 + y2) / 2
      // 引线：从 gutter 的垂直段水平引到右侧条件列（y 与线段同高，永不压线）
      const leadY = midY + (slot % 2) * 0
      edges.push({
        index: p.index, from: p.e.from, to: p.e.to, route: 'gutter', band: p.rb,
        points: [{ x: startX, y: y1 }, { x: gx, y: y1 }, { x: gx, y: y2 }, { x: endX, y: y2 }],
        labelX: labelColX, labelY: leadY - 8, labelW, labelH: 15,
        lead: [{ x: gx, y: leadY }, { x: labelColX - 4, y: leadY }],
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
    // 竖线按槽位奇偶左右错开 ±6px：否则同一状态框进出两条边会共用同一条竖线，
    // 看起来就是"一根线上两个方向"（用户报的就是这个）。错开后两条线各走各的。
    const shift = slot % 2 === 0 ? -6 : 6
    const ax = a.x + a.w / 2 + shift
    const bx = b.x + b.w / 2 + shift
    const startY = a.y + a.h
    const endY = p.kind === 'down-adj' ? b.y - 2 : b.y + b.h + 2
    const labelW = Math.min(estimateTextWidth(text), labelColW - 12)
    edges.push({
      index: p.index, from: p.e.from, to: p.e.to, route: 'band', band,
      points: [{ x: ax, y: startY }, { x: ax, y: laneY }, { x: bx, y: laneY }, { x: bx, y: endY }],
      // 条件统一在**右侧专用列**、与 lane 同高并用一根引线相连（不压线、不压框、彼此不重叠）
      labelX: labelColX, labelY: laneY - 8, labelW, labelH: 15,
      lead: [{ x: Math.max(ax, bx), y: laneY }, { x: labelColX - 4, y: laneY }],
    })
  }
  // 条件列里给每条边**唯一槽位**（按原始 y 排序后重排 18px 一格），保证标签互不重叠；
  // 引线从各自的 lane/gutter 点连到标签左侧（允许斜线，视觉上仍是"这条边的条件"）。
  const order = [...edges].sort((x, y) => x.labelY - y.labelY || x.index - y.index)
  let slotY = (order[0]?.labelY ?? 0)
  for (const e of order) {
    e.labelY = Math.max(slotY, e.labelY)
    slotY = e.labelY + 18
  }
  for (const e of edges) {
    const lanePoint = e.route === 'band'
      ? { x: Math.max(e.points[1]?.x ?? 0, e.points[2]?.x ?? 0), y: e.points[1]?.y ?? 0 }
      : { x: e.points[2]?.x ?? 0, y: e.points[2]?.y ?? 0 }
    e.lead = [lanePoint, { x: labelColX - 4, y: e.labelY + 7 }]
    e.labelX = labelColX
  }
  const maxLabelBottom = edges.reduce((m, e) => Math.max(m, e.labelY + e.labelH + pad), 0)
  return { width, height: Math.max(height, maxLabelBottom), boxes, edges, bandHeights, gutterL, gutterR }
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

