// 夜间任务只读面板的数据获取（UI 侧；不碰 localStorage、不做业务判断）
//
// 视图职责分工：结论（✅/❌/⚠️）来自 core 的纯函数（宿主下发时已算好），
// 这里只负责"取回来 + 把失败原因如实显示"。取不到就明说取不到，**不回落成假数据**
// （本项目"离线演示"那类静默降级踩过坑：用户以为看的是真相）。

import { API_BASE } from '../core/apiBase'
import type { NightStatusPayload } from '../core/night'

export type NightFetchResult =
  | { ok: true; data: NightStatusPayload }
  | { ok: false; error: string }

export async function fetchNightStatus(signal?: AbortSignal): Promise<NightFetchResult> {
  try {
    const res = await fetch(`${API_BASE}/night/status`, { signal })
    const text = await res.text()
    let body: unknown
    try {
      body = JSON.parse(text)
    } catch {
      return { ok: false, error: `响应不是 JSON（HTTP ${res.status}）：${text.slice(0, 160)}` }
    }
    const b = body as Partial<NightStatusPayload> & { ok?: boolean; error?: string }
    if (!res.ok || b?.ok !== true) {
      return { ok: false, error: b?.error ?? `HTTP ${res.status}` }
    }
    return { ok: true, data: body as NightStatusPayload }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** ISO 时间 → `YYYY-MM-DD HH:mmZ`（截字符串，不引入时区歧义；面板上明确标 UTC） */
export function formatNightStamp(iso: string): string {
  if (!iso) return '（无）'
  return `${iso.slice(0, 16).replace('T', ' ')}Z`
}
