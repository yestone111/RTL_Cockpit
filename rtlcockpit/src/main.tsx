import React from 'react'
import { createRoot } from 'react-dom/client'
import App from './ui/App'
import './ui/styles.css'

// 构建标记（vite define 注入）：浏览器标签页标题与 console 各显示一份，
// 用于判断当前页面跑的是哪次构建 —— 「改完没生效」基本都是页面还挂着旧 bundle。
declare const __RTLCOCKPIT_BUILD__: string | undefined
export const BUILD_ID: string =
  typeof __RTLCOCKPIT_BUILD__ === 'string' ? __RTLCOCKPIT_BUILD__ : 'dev'

document.title = `RTLCockpit · ${BUILD_ID}`
console.info(`[RTLCockpit] build ${BUILD_ID}`)

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
