import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { simRunnerPlugin } from './vite/sim-runner'
import { workspaceApiPlugin } from './vite/workspace-api'
import { vibeApiPlugin } from './vite/vibe-api'
import { fsApiPlugin } from './vite/fs-api'
import { nightApiPlugin } from './vite/night-api'
import { coverageApiPlugin } from './vite/coverage-api'
import { simGenApiPlugin } from './vite/sim-gen-api'
import { sshApiPlugin } from './vite/ssh-api'

// 常规构建：base='/'（独立 Web 形态）；
// DSH 插件构建：RTL_BASE=/rtlcockpit/ npm run build:plugin，
// 产物由插件宿主挂在 /rtlcockpit 路径下同源提供。
const pluginBase = process.env.RTL_BASE ?? '/'

// 构建标记：写进 <title> 与 console，用于一眼判断浏览器当前跑的是哪次构建。
// （「改完没生效」几乎都是页面还挂着旧 bundle；有这个标记就不用再猜。）
const buildId = new Date().toISOString().replace(/[-:T]/g, '').slice(2, 12)

export default defineConfig({
  base: pluginBase,
  define: { __RTLCOCKPIT_BUILD__: JSON.stringify(buildId) },
  plugins: [react(), simRunnerPlugin(), workspaceApiPlugin(), vibeApiPlugin(), fsApiPlugin(), nightApiPlugin(), coverageApiPlugin(), simGenApiPlugin(), sshApiPlugin()],
  server: { port: 5173, open: false },
})
