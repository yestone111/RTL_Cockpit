// 令牌数的本地粗估（纯 TS，无 UI / 无宿主依赖）
//
// 用途（评审 4.3）：在**拿到真实用量之前**，让用户对“AI 改码”的上下文规模有感知。
// 真实用量要等 P1（进程内 `ctx.llm.stream()` 的 `usage` 分片，含 cacheReadTokens）。
//
// 估算口径（有意保守、可解释，不追求精确）：
//   · CJK（中日韩）字符 ≈ 1 token/字
//   · 其余字符（ASCII 代码/英文）≈ 1 token / 4 字符
// 说明：这只是量级判断，用于比较“带整文件 vs 只带光标附近”的差别；
// UI 上一律标注「预估」，不得当作计费依据。

const CJK = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/

/** 粗估一段文本的 token 数 */
export function estimateTokens(text: string): number {
  if (!text) return 0
  let cjk = 0
  for (const ch of text) if (CJK.test(ch)) cjk++
  const rest = text.length - cjk
  return cjk + Math.ceil(rest / 4)
}

/** 多段文本合计 */
export function estimateTokensOfAll(parts: readonly string[]): number {
  let n = 0
  for (const p of parts) n += estimateTokens(p)
  return n
}

/** 人类可读：1234 → "1.2k"；999 → "999" */
export function formatTokens(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n < 1000) return String(n)
  if (n < 10000) return `${(n / 1000).toFixed(1)}k`
  return `${Math.round(n / 1000)}k`
}
