// API 路径前缀
//
// - dev 形态（Vite 自带中间件）：'/api'；
// - DSH 插件形态（生产构建）：'/api/rtlcockpit'，避免与宿主自身路由冲突。
//
// 各客户端 fetch 统一写 `${API_BASE}/vibe/health` 等（路径里不再带 /api 段，
// 否则插件形态会拼成 /api/rtlcockpit/api/... 导致 404、降级离线演示）。
const env = (import.meta as unknown as { env?: { DEV?: boolean } }).env
export const API_BASE: string = env?.DEV ? '/api' : '/api/rtlcockpit'
