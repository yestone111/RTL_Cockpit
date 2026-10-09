// 一键复制（2026-10-01，R34）
//
// 用户要求："vibe coding 中最好在每组对话后面增加一个复制按钮，能够一键复制内容"。
//
// 为什么单独一个文件：复制有**两条路径**，而回退路径才是容易出错的那条 ——
//   ① `navigator.clipboard.writeText`：只在**安全上下文**（https / localhost）可用，
//      而且可能因为权限被拒而 reject；
//   ② 兜底：临时 `<textarea>` + `document.execCommand('copy')`（老办法，但覆盖面最广）。
// 把两条路径都做成**注入依赖**，就能在冒烟里把成功/失败/回退三种情况都测到（不必真碰剪贴板）。

export interface ClipboardDeps {
  /** ① 现代剪贴板 API（不存在或抛错就走回退） */
  writeText?: (text: string) => Promise<void>
  /** ② 兜底：用已选中文本执行 copy 命令，返回是否成功 */
  execCopy?: (text: string) => boolean
}

export interface CopyResult {
  ok: boolean
  /** 实际走通的路径（便于界面上如实说明/排错） */
  via: 'clipboard' | 'exec' | 'none'
}

/**
 * 复制一段文本。空内容直接判失败（不要把"复制了个空"当成功）。
 * 不抛异常 —— 调用方只需要 `ok`（界面上如实显示"已复制 / 复制失败"）。
 */
export async function copyText(text: string, deps: ClipboardDeps): Promise<CopyResult> {
  if (!text || text.length === 0) return { ok: false, via: 'none' }
  if (deps.writeText) {
    try {
      await deps.writeText(text)
      return { ok: true, via: 'clipboard' }
    } catch {
      // 权限被拒 / 非安全上下文 → 走兜底
    }
  }
  if (deps.execCopy) {
    try {
      if (deps.execCopy(text)) return { ok: true, via: 'exec' }
    } catch {
      // 兜底也失败：如实返回失败
    }
  }
  return { ok: false, via: 'none' }
}
