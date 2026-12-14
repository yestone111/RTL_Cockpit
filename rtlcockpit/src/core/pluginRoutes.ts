// 宿主端路由表（纯 TS：无 Node / 无 DOM / 无宿主依赖）
//
// 为什么单独抽出来：宿主半（`plugin-host/entry.ts`）的路由分派曾**漏掉**
// `/api/rtlcockpit/vibe/chat/stream`，前端有回落所以没人发现，端点却一直是 404。
// 把分派表变成纯函数后，冒烟测试就能直接锁住「源码里声明的端点 ⊆ 分派表」，
// 这类"加了端点忘了接线"的缺陷以后由断言拦住，而不是靠人去 curl。
//
// 与 dev 形态（`vite/*.ts`）的关系：见交接文档红线 6 —— 两形态的 API 必须等价。
// 本表是**插件形态**的权威清单；等价性回归项（RT-M02）直接引用它。

/** 宿主路由 id。`api-not-found` / `not-found` 是本插件自己的兜底，不是 404 之外的语义。 */
export type PluginRouteId =
  | 'static'
  | 'vibe-health'
  | 'vibe-chat-stream'
  | 'vibe-chat'
  | 'sim-run'
  | 'sim-gen-run'
  | 'coverage-status'
  | 'fs-browse'
  | 'fs-tree'
  | 'fs-file-read'
  | 'fs-file-write'
  | 'fs-sig'
  | 'workspace-tree'
  | 'night-status'
  | 'ssh-config-hosts'
  | 'ssh-test'
  | 'ssh-list'
  | 'ssh-file'
  | 'ssh-scan'
  | 'ssh-pull'
  | 'ssh-pull-status'
  | 'ssh-pull-cancel'
  | 'api-not-found'
  | 'not-found'

/** 插件对外暴露的全部 API 端点（方法 + 路径）。UI 与脚本的调用点必须落在这张表里。 */
export const PLUGIN_API_ROUTES: readonly { id: PluginRouteId; method: string; path: string }[] = [
  { id: 'vibe-health', method: 'GET', path: '/api/rtlcockpit/vibe/health' },
  { id: 'vibe-chat-stream', method: 'POST', path: '/api/rtlcockpit/vibe/chat/stream' },
  { id: 'vibe-chat', method: 'POST', path: '/api/rtlcockpit/vibe/chat' },
  { id: 'sim-run', method: 'POST', path: '/api/rtlcockpit/sim/run' },
  // 自动 TB + verilator + 覆盖率（P2b，2026-10-21，R52）
  { id: 'sim-gen-run', method: 'POST', path: '/api/rtlcockpit/sim/gen-run' },
  // 覆盖率只读状态（2026-10-21，R51）：**200 + exists**，不存在的文件不制造 4xx
  { id: 'coverage-status', method: 'GET', path: '/api/rtlcockpit/coverage/status' },
  { id: 'fs-browse', method: 'GET', path: '/api/rtlcockpit/fs/browse' },
  { id: 'fs-tree', method: 'GET', path: '/api/rtlcockpit/fs/tree' },
  { id: 'fs-file-read', method: 'GET', path: '/api/rtlcockpit/fs/file' },
  { id: 'fs-file-write', method: 'POST', path: '/api/rtlcockpit/fs/file' },
  // 工程签名（R73/P2，2026-12-10）：只取 size+mtime 做摘要，供「工程快照」严格失效
  { id: 'fs-sig', method: 'GET', path: '/api/rtlcockpit/fs/sig' },
  { id: 'workspace-tree', method: 'GET', path: '/api/rtlcockpit/workspace/tree' },
  // 夜间任务的**只读**状态（昨晚跑了什么 / 花了多少 / 哪里失败）。夜间干活是
  // `scripts/night-run.sh` 在本机跑，所以这里**故意没有**"启动夜间任务"的端点。
  { id: 'night-status', method: 'GET', path: '/api/rtlcockpit/night/status' },
  // 远程 SSH **只读浏览**（R73，2026-12-10）：
  //   浏览走 SFTP 懒加载、不落盘；**不在远程解析**（解析必须先"拉回本地"）。
  //   这里故意没有 write 端点 —— P1 不给"远程命令执行/远程写"留面。
  { id: 'ssh-config-hosts', method: 'GET', path: '/api/rtlcockpit/ssh/config-hosts' },
  { id: 'ssh-test', method: 'POST', path: '/api/rtlcockpit/ssh/test' },
  { id: 'ssh-list', method: 'GET', path: '/api/rtlcockpit/ssh/list' },
  { id: 'ssh-file', method: 'GET', path: '/api/rtlcockpit/ssh/file' },
  // 拉回本地（P2）：扫描 → 拉取任务 → 轮询 → 取消。写的是**本地**目录，不写远端。
  { id: 'ssh-scan', method: 'POST', path: '/api/rtlcockpit/ssh/scan' },
  { id: 'ssh-pull', method: 'POST', path: '/api/rtlcockpit/ssh/pull' },
  { id: 'ssh-pull-status', method: 'GET', path: '/api/rtlcockpit/ssh/pull/status' },
  { id: 'ssh-pull-cancel', method: 'POST', path: '/api/rtlcockpit/ssh/pull/cancel' },
]

export const PLUGIN_ROUTE_PREFIX = '/rtlcockpit'
export const PLUGIN_API_PREFIX = '/api/rtlcockpit'

/**
 * 请求是否落在**插件 API** 前缀下（而不是静态站点）。
 *
 * 这是认证边界的判据：API 前缀（含前缀本身）一律需要 DSH 浏览器会话，
 * 静态站点（`/rtlcockpit/*`）不是数据面，保持开放。
 * 之所以做成纯函数，是因为"边界判据写错"等于没有边界 —— 必须有断言。
 */
export function isPluginApiPath(pathname: string): boolean {
  return pathname === PLUGIN_API_PREFIX || pathname.startsWith(`${PLUGIN_API_PREFIX}/`)
}

/** 请求是否落在静态站点前缀下 */
export function isPluginStaticPath(pathname: string): boolean {
  return pathname === PLUGIN_ROUTE_PREFIX || pathname.startsWith(`${PLUGIN_ROUTE_PREFIX}/`)
}

/**
 * 分派一个请求。
 *
 * 语义与宿主实现严格一致：**先按 (method, path) 精确匹配 API 表，再退到前缀兜底**。
 * 因此任何"路径对但方法不对"的请求都得到 `api-not-found`（宿主回 404，
 * 而不是静默挂起 —— 参见交接文档里"点了没反应"那一类缺陷的教训）。
 */
export function routePluginRequest(method: string, pathname: string): PluginRouteId {
  const m = (method ?? 'GET').toUpperCase()

  if (isPluginStaticPath(pathname)) return 'static'
  if (!isPluginApiPath(pathname)) return 'not-found'

  for (const r of PLUGIN_API_ROUTES) {
    if (r.method === m && r.path === pathname) return r.id
  }
  return 'api-not-found'
}
