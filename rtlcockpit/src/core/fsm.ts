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
 * 状态图的**几何**（2026-11-18，R56；用户报"状态机图和字都叠加在一起了"）
 *
 * 为什么把它抽成纯函数：布局一旦放在组件里，"文字压在框上"这种问题只能靠肉眼发现。
 * 抽出来之后可以断言：**任意文字锚点都不落在任何状态框内**、**框之间不重叠**。
 *
 * 坐标约定：状态框按 3 列网格排；每条迁移在两端之间取锚点 `labelX/labelY`，
 * 锚点按边序**奇偶错行**（±6px）避免相邻边的标签互压；标签只画编号，条件文字放下方清单。
 */
export interface FsmBox { name: string; x: number; y: number; w: number; h: number }
export interface FsmEdgeAnchor {
  index: number
  from: string
  to: string
  /** 文字锚点（编号圆点） */
  labelX: number
  labelY: number
  /** 曲线控制点 */
  ctrlX: number
  ctrlY: number
}
export interface FsmGeometry {
  width: number
  height: number
  boxes: FsmBox[]
  edges: FsmEdgeAnchor[]
}

export function fsmDiagramGeometry(fsm: FsmModel, opts: {
  cols?: number
  boxW?: number
  boxH?: number
  gapX?: number
  gapY?: number
  pad?: number
  /** 顶部留给标题/复位标记的高度 */
  top?: number
} = {}): FsmGeometry {
  const cols = Math.max(1, opts.cols ?? 3)
  const boxW = opts.boxW ?? 150
  const boxH = opts.boxH ?? 34
  const gapX = opts.gapX ?? 26
  // 行间距放大到 86：给曲线与编号圆点留出空间（原先 54 时 15 条边的编号会压到下一行框上）
  const gapY = opts.gapY ?? 86
  const pad = opts.pad ?? 12
  const top = opts.top ?? 22
  const rows = Math.max(1, Math.ceil(fsm.states.length / cols))
  const width = pad * 2 + cols * boxW + (cols - 1) * gapX
  const height = pad * 2 + top + rows * boxH + (rows - 1) * gapY + 8

  const pos = new Map<string, FsmBox>()
  const boxes: FsmBox[] = fsm.states.map((s, i) => {
    const r = Math.floor(i / cols)
    const c = i % cols
    const b: FsmBox = { name: s.name, x: pad + c * (boxW + gapX), y: pad + top + r * (boxH + gapY), w: boxW, h: boxH }
    pos.set(s.name, b)
    return b
  })

  const edges: FsmEdgeAnchor[] = []
  fsm.edges.forEach((e, i) => {
    const a = pos.get(e.from)
    const b = pos.get(e.to)
    if (!a || !b) return
    const ax = a.x + a.w / 2
    const ay = a.y + a.h
    const bx = b.x + b.w / 2
    const by = b.y
    /** 同行的边：编号放**列间隙**里（26px 间隙，半径 7.5 的圆放正中间，两边各留 5px） */
    const sameRow = Math.abs(a.y - b.y) < 0.5
    const stagger = (i % 3) - 1          // -1 / 0 / +1 三档，重复边也能错开
    if (sameRow) {
      const left = a.x <= b.x ? a : b
      const right = a.x <= b.x ? b : a
      edges.push({
        index: i + 1, from: e.from, to: e.to,
        labelX: (left.x + left.w + right.x) / 2,
        labelY: a.y + a.h / 2 + stagger * 9,
        ctrlX: (ax + bx) / 2,
        ctrlY: a.y + a.h + 26,              // 曲线从下方绕过，避免穿过中间的框
      })
    } else {
      const midY = (ay + by) / 2
      edges.push({
        index: i + 1, from: e.from, to: e.to,
        labelX: (ax + bx) / 2,
        labelY: midY + stagger * 8,
        ctrlX: (ax + bx) / 2 + (bx >= ax ? 22 : -22),
        ctrlY: midY,
      })
    }
  })
  return { width, height, boxes, edges }
}

/** 文字锚点是否落在某个状态框内（含 4px 余量）——布局断言与调试都用它 */
export function anchorHitsBox(geom: FsmGeometry, x: number, y: number, margin = 4): FsmBox | null {
  for (const b of geom.boxes) {
    if (x >= b.x - margin && x <= b.x + b.w + margin && y >= b.y - margin && y <= b.y + b.h + margin) return b
  }
  return null
}
