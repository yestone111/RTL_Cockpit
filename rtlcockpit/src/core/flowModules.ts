// 信号流向视图的**模块清单**（2026-10-01，R25）
//
// 背景（用户报）："信号流向中的 module 数量发现不是很足。没有找到 ep_msg_demux 和 ep_act_ingress。"
//
// 旧口径只列"实例间有 data 类连线的模块"——真实工程 66 个模块里只列出 14 个，
// 而 `ep_msg_demux` / `ep_act_ingress` 是**叶子模块（0 个子实例）**，永远进不了那张表，
// 用户根本选不到它们，也就看不到它们内部的数据流。
//
// 现在列出**全部模块**，并给出两个有用的计数：
//   · `dataEdges`：该模块内部实例间的 data 类连线数（>0 才有"实例级数据流图"可看）；
//   · `mainlineSignals`：该模块里名字带 data/din/dout/payload/wdata/rdata 的信号数（叶子模块靠它排序）。

import type { Project } from './project'
import type { ModuleInfo } from './types'
import { analyzeModuleConnections } from './signalFlow'
import { classifySignalRole, isMainline } from './mainline'

export interface FlowModuleEntry {
  /** `${file}::${module}`，与工程侧其它 key 口径一致 */
  key: string
  moduleName: string
  file: string
  /** 实例间 data 类连线数 */
  dataEdges: number
  /** 该模块的端口+内部信号总数 */
  signals: number
  /** 其中主线信号（带 data/din/dout/payload/wdata/rdata）的条数 */
  mainlineSignals: number
}

/**
 * 列出**全部**模块（含叶子模块），按"内部数据流有多丰富"排序：
 * data 连线数 → 主线信号数 → 模块名。
 */
export function listFlowModules(
  project: Project,
  signalNamesOf: (mod: ModuleInfo) => readonly { name: string }[],
): FlowModuleEntry[] {
  const out: FlowModuleEntry[] = []
  for (const mod of project.allModules) {
    const dataEdges = analyzeModuleConnections(mod, m => project.moduleIndex.get(m)?.[0])
      .filter(e => e.kind === 'data').length
    const names = signalNamesOf(mod)
    const mainlineSignals = names.filter(n => isMainline(classifySignalRole(n.name))).length
    out.push({
      key: `${mod.file}::${mod.moduleName}`,
      moduleName: mod.moduleName,
      file: mod.file,
      dataEdges,
      signals: names.length,
      mainlineSignals,
    })
  }
  return out.sort((a, b) =>
    (b.dataEdges - a.dataEdges) || (b.mainlineSignals - a.mainlineSignals)
      || (b.signals - a.signals) || a.moduleName.localeCompare(b.moduleName))
}

/** 下拉里显示的模块名（叶子模块用"主线信号 N"而不是"0 条连接"） */
export function flowModuleLabel(e: FlowModuleEntry): string {
  return e.dataEdges > 0
    ? `${e.moduleName}（${e.dataEdges} 条连接 · 主线信号 ${e.mainlineSignals}）`
    : `${e.moduleName}（主线信号 ${e.mainlineSignals} · 共 ${e.signals} 个信号）`
}
