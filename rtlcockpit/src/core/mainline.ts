// 数据主线判定（2026-10-01，R24）
//
// 用户的要求（原话）："我还是想以数据流为主线，ep_msg_demux 输出的 o_act_data 数据是主线，
// 后面连接 ep_act_ingress 模块。请根据数据名称判定，哪些信号是主线（一般是带 data 的），
// 哪些是配置。然后用左右的位置关系体现这个主线流向。"
//
// 拍板口径（用户确认）：
//   · 主线 = 名字里带 data / din / dout / payload / wdata / rdata 的信号；
//   · 握手（valid/ready/sof/eof/token…）、配置（cfg/mode/threshold/param…）、
//     时钟复位只在图上"淡显"，悬停实例时才高亮；
//   · 包含关系（父模块 → 子模块）用**虚线**；
//   · 主线段用**实线加粗箭头**，左右位置按主线层级排列。
//
// 本模块只做"判定 + 分层"，不碰渲染（便于冒烟断言）。

import type { ConnectionEdge } from './signalFlow'

/** 信号在数据流里的角色 */
export type SignalRole = 'data' | 'handshake' | 'config' | 'clock' | 'reset' | 'other'

/**
 * 按**名字**判定信号角色。
 *
 * 顺序很重要：先排除时钟/复位/配置，再认数据 ——
 * 否则 `cfg_data_width` 这类会被误判成数据、`rst_data_n` 会被误判成数据。
 */
export function classifySignalRole(name: string): SignalRole {
  const s = (name ?? '').toLowerCase()
  if (!s) return 'other'
  // 时钟/复位优先（很多复位叫 *_rst_n / *_reset_n，会被后面的 `_n$` 规则吃掉）
  // 时钟：名字里出现 clk/clock 基本就是时钟（aclk / mclk / clk_div / sysclk 都要认）
  // 复位：用 `(^|_)rst` 而不是裸 rst —— 否则 `first_data` 会被误判成复位
  const isClock = /clk|clock/.test(s)
  const isReset = /(^|_)rst|(^|_)reset|resetn/.test(s)
  if (isReset) return 'reset'
  if (isClock) return 'clock'
  /**
   * 数据通路**优先**（2026-10-01，R43）：用户口径 —— "信号名称中含有 data 的，不管输入还是输出，
   * 都分到数据通路这一组"。
   *
   * 旧实现里这条判据排在"配置/控制"与"握手"之后，于是 `data_en`（被 `_en$` 截走）、
   * `data_n`（被 `_n$` 截走）、`o_data_valid`（被 `valid` 截走）这些**名字里明明有 data** 的信号
   * 都掉进了别的组，看起来像"含 data 的信号丢了"。
   * 现在只要名字含 `data` 就归数据通路（时钟/复位仍优先，避免 `*_rstn` 被误归）。
   */
  if (/data/.test(s)) return 'data'
  // 配置/控制参数
  if (/(^|_)cfg|config|(^|_)mode|threshold|(^|_)param|(^|_)sel$|(^|_)en$|enable|(^|_)addr|(^|_)size|(^|_)num|_n$/.test(s)) {
    return 'config'
  }
  // 数据主线（其余常见的"数据味"命名：din / dout / payload / wdata / rdata）
  if (/payload|(^|_)din|(^|_)dout|(^|_)wdata|(^|_)rdata/.test(s)) return 'data'
  // 握手/流控
  if (/valid|ready|(^|_)sof|(^|_)eof|(^|_)last|token|strobe|(^|_)ack|(^|_)req|(^|_)we$|(^|_)re$/.test(s)) {
    return 'handshake'
  }
  return 'other'
}

/** 主线角色只有一种：data（其余都是"次要"，淡显） */
export function isMainline(role: SignalRole): boolean {
  return role === 'data'
}

export interface EdgeRoles {
  /** 主线边（数据） */
  mainline: ConnectionEdge[]
  /** 次要边（握手/配置/时钟复位/其它） */
  secondary: ConnectionEdge[]
}

/** 把连线按角色拆成主线与次要两类 */
export function splitEdgesByRole(edges: readonly ConnectionEdge[]): EdgeRoles {
  const mainline: ConnectionEdge[] = []
  const secondary: ConnectionEdge[] = []
  for (const e of edges) (isMainline(classifySignalRole(e.signal)) ? mainline : secondary).push(e)
  return { mainline, secondary }
}

/**
 * 主线**层级**：在给定的一组实例之间，按数据边算每个实例的"第几列"。
 *
 * 规则：
 *   · 没有主线前驱的实例 → level 0；
 *   · 其余 → `max(前驱 level) + 1`（最长路径，保证"左边一定是更上游"）；
 *   · 不在任何主线边上的实例 → 不参与（返回的 Map 里没有它），渲染时它们排在主线之后。
 *
 * 用最长路径而不是最短路径：若 A→C 与 A→B→C 同时存在，C 必须在 B 右边。
 * 环形（不该出现，但真实代码里可能有反馈）用迭代上限兜住，不会死循环。
 */
export function mainlineLevels(
  instances: readonly string[],
  mainlineEdges: readonly ConnectionEdge[],
): { level: Map<string, number>; maxLevel: number } {
  const known = new Set(instances)
  const preds = new Map<string, Set<string>>()
  const involved = new Set<string>()
  for (const e of mainlineEdges) {
    if (!known.has(e.fromInstance) || !known.has(e.toInstance)) continue
    if (e.fromInstance === e.toInstance) continue
    const set = preds.get(e.toInstance) ?? new Set<string>()
    set.add(e.fromInstance)
    preds.set(e.toInstance, set)
    involved.add(e.fromInstance)
    involved.add(e.toInstance)
  }
  const level = new Map<string, number>()
  for (const n of involved) level.set(n, 0)
  // Bellman-Ford 式松弛：最多 |V| 轮
  for (let round = 0; round < involved.size; round++) {
    let changed = false
    for (const [to, froms] of preds) {
      let best = level.get(to) ?? 0
      for (const f of froms) best = Math.max(best, (level.get(f) ?? 0) + 1)
      if (best !== level.get(to)) { level.set(to, best); changed = true }
    }
    if (!changed) break
  }
  let maxLevel = 0
  for (const v of level.values()) maxLevel = Math.max(maxLevel, v)
  return { level, maxLevel }
}

export interface OrderedInstances {
  /** 主线上的实例，按 (level, 原顺序) 排好 */
  mainline: string[]
  /** 不在主线上的实例（按原顺序），渲染时排在主线之后 */
  rest: string[]
  /** 每个主线实例的列号（0 基） */
  level: Map<string, number>
  maxLevel: number
}

/**
 * 给一组**同级实例**排序：主线按数据流分层（左→右），其余保持原顺序排在后面。
 * 渲染层据此决定"谁在第几列"。
 */
export function orderInstancesByMainline(
  instances: readonly string[],
  edges: readonly ConnectionEdge[],
): OrderedInstances {
  const { mainline } = splitEdgesByRole(edges)
  const { level, maxLevel } = mainlineLevels(instances, mainline)
  const onMain: string[] = []
  const rest: string[] = []
  for (const n of instances) (level.has(n) ? onMain : rest).push(n)
  onMain.sort((a, b) => (level.get(a)! - level.get(b)!) || instances.indexOf(a) - instances.indexOf(b))
  return { mainline: onMain, rest, level, maxLevel }
}

/**
 * 把一组信号按"是不是主线"分组（主线在前，其余保持原顺序）。
 * 信号流向视图的信号列表据此**把主线排在最前并分组标注**（2026-10-01，R25）。
 */
/**
 * "一捆信号"（2026-10-01，R41）：声明类型是**用户自定义类型**（结构体/typedef）而不是
 * 内建类型或位宽向量 —— 例如 `input t_ffn_pl_route i_rt_pl`（按 `i_rt_pl.token_id` 这样按字段访问）。
 * 用户口径："像这种一捆信号，也单独成组"。
 *
 * 判据用**声明里的类型名**：`wire/reg/logic/bit/int/…` 与纯位宽（`[255:0]`）都不算，
 * 只有出现其它标识符（typedef 名）才算 —— 这样 `i_act_data [255:0]` 仍留在"数据主线"，
 * 不会被误归到捆里。
 */
const BUILTIN_TYPE = /^(wire|reg|logic|bit|byte|shortint|int|longint|integer|time|real|real|signed|unsigned|var|input|output|inout|const|static|automatic|packed|struct|union|enum)$/i

export function isBundleSignal(typeText?: string | null): boolean {
  const t = (typeText ?? '').trim()
  if (!t) return false
  // 形如 `[255:0]` / `wire [7:0]` 的位宽向量不算"捆"
  const stripped = t.replace(/\[[^\]]*\]/g, ' ').replace(/\b(wire|reg|logic|bit|var)\b/gi, ' ')
  return stripped.split(/[^A-Za-z0-9_$]+/).some(tok => tok && !BUILTIN_TYPE.test(tok))
}

export function splitSignalsByRole<T extends { name: string; typeText?: string | null; decl?: string }>(
  signals: readonly T[],
): { clock: T[]; reset: T[]; bundle: T[]; mainline: T[]; others: T[] } {
  const clock: T[] = []
  const reset: T[] = []
  const bundle: T[] = []
  const mainline: T[] = []
  const others: T[] = []
  for (const s of signals) {
    const role = classifySignalRole(s.name)
    // 顺序：时钟 → 复位 → 捆（自定义类型）→ 数据主线 → 其它
    if (role === 'clock') clock.push(s)
    else if (role === 'reset') reset.push(s)
    // ⚠ 只用声明的**类型**判断，不能拿整条声明兜底：`decl` 里含信号名自己，
    //    会把每个 1-bit 的 wire 都判成"自定义类型"（R41 实测踩到：8 个普通信号被归进捆里）
    else if (isBundleSignal(s.typeText)) {
      bundle.push(s)
      /**
       * 捆信号**同时**进数据主线（2026-10-01，R44，用户口径）：
       * "一捆信号里的有数据主线因素的话，也请把一捆信号同时也纳入到数据主线中" ——
       * 判"有数据主线因素"＝ 名字或**类型名**里带 data/payload/din/dout/wdata/rdata
       * （例如 `t_rt_data_pl i_rt_data` / `i_payload_pl`）。
       * 注意这是**唯一允许的重叠**：同一根信号可同时出现在「捆信号」与「数据主线」两组。
       */
      const typeName = (s.typeText ?? '').toLowerCase()
      if (isMainline(classifySignalRole(s.name)) || /data|payload|(^|_)din|(^|_)dout|wdata|rdata/.test(typeName)) {
        mainline.push(s)
      }
    }
    else if (isMainline(role)) mainline.push(s)
    else others.push(s)
  }
  return { clock, reset, bundle, mainline, others }
}
