// 「打开工程文件夹」对话框的判据（纯 TS：无 Node / 无 DOM / 无 React）
//
// 用户口径（2026-10-12，两轮确认后的最终版）：
//   · **单击目录行 = 点选**（高亮，是「选择此文件夹」要提交的那个），**不跳入**；
//   · **双击目录行 = 跳入**该子目录（浏览），**不选定**；
//   · **是否选定工程文件夹只由右下角按钮决定**（提交：选中优先，否则当前目录）。
//
// 为什么要把"手势 → 动作"抽成纯函数：这条规则是**用户明确要求的交互契约**，
// 而它最容易在后续改动里被顺手破坏（旧版就挂过 `onDoubleClick={选定}`）。
// 抽出来后，冒烟测试可以直接跑"click, click, dblclick"整个事件序列，
// 断言最终是"进入 + 无选中"，而不是靠人去点。

/** 目录行上可能发生的手势 */
export type DirRowGesture = 'click' | 'dblclick'

/** 手势发生前的行状态（只记"哪一行被选中"） */
export interface DirRowState {
  /** 被点选的那一行的绝对路径；没有点选时为 null */
  selected: string | null
}

/** 手势的结果：**只有"选中"或"进入"两种**，任何手势都不产生"选定" */
export interface DirRowOutcome {
  /** 新的选中项（进入目录后清空，避免留下看不见的陈旧选中） */
  selected: string | null
  /** 需要浏览进入的绝对路径；不进入时为 null */
  enter: string | null
}

/**
 * 把手势应用到行状态上。
 *
 * @param state    手势前的状态
 * @param gesture  'click' = 单击点选；'dblclick' = 双击跳入
 * @param dirAbs   这一行的绝对路径（单击选中它、双击进入它）
 */
export function applyDirRowGesture(state: DirRowState, gesture: DirRowGesture, dirAbs: string): DirRowOutcome {
  const path = typeof dirAbs === 'string' ? dirAbs.trim() : ''
  if (path === '') {
    // 空路径不是有效目标：什么都不做（保持原状态），绝不进入、绝不选中空值
    return { selected: state?.selected ?? null, enter: null }
  }
  if (gesture === 'dblclick') {
    // 双击＝跳入。进入之后"选中"清空：列表换成了子目录，留着旧选中就是看不见的陈旧状态
    return { selected: null, enter: path }
  }
  // 单击＝点选（不跳入）
  return { selected: path, enter: null }
}

/**
 * 「选择此文件夹」提交哪个目录：**选中优先，否则当前所在目录**。
 *
 * 为什么空值要单独判：`''` / `null` / 纯空白都不算"选中"，落回当前目录；
 * 两个都空则返回空串（调用方据此禁用提交，而不是把空路径当有效值传下去）。
 */
export function pickerCommitTarget(selected: string | null | undefined, current: string): string {
  const sel = typeof selected === 'string' ? selected.trim() : ''
  if (sel !== '') return sel
  return typeof current === 'string' ? current.trim() : ''
}
