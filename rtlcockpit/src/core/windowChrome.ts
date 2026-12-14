// DSH 桌面窗口（Electron）适配 —— 原生标题栏让位判定
//
// 背景（2026-12-10，Windows 实测）：DSH 桌面端把主窗口做成
// `titleBarStyle: 'hidden'` + `titleBarOverlay: { height: 40, ... }`
// （见 DSH 桌面主进程；welcome 窗口是 42），最小化 / 最大化 / 关闭三个原生按钮
// 直接浮在**页面右上角**的 40px 条内，与网页内容共用这块像素。
// RTLCockpit 的右上角恰好是 `.right-tabs`（找到我 / 🧠 全局功能分析）与弹幕栏的
// 折叠按钮，于是按钮压在界面内容上；Linux 上一直是「浏览器标签页」形态，
// 浏览器自己占了标题栏，所以开发期没暴露这个问题。
//
// 修法：在 Electron 环境里于页面最顶部让出一条同高的 `.dsh-titlebar`
// （顺带补回无边框窗口缺失的拖动区），把内容整体推到按钮下方；
// 普通浏览器不插这条，布局与以前完全一致。
//
// 本模块**只做纯判定**（IN-01：core 不碰任何浏览器全局对象）。
// 读 `navigator.userAgent` 的动作留在 UI 层（src/ui/App.tsx），这里只吃字符串。

/**
 * DSH 桌面窗口顶部原生按钮条高度（CSS px）。
 * 必须与 DSH 主进程的 `titleBarOverlay.height: 40` 一致 —— 改一边就要改另一边。
 */
export const DESKTOP_TITLEBAR_HEIGHT = 40

/**
 * UA 是否来自 Electron（即 DSH 桌面窗口）。
 *
 * 只认 `Electron/<major>.<minor>` 这一整段：普通 Chrome/Safari 的 UA 里没有它，
 * 而 Electron 默认 UA 形如
 * `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko)
 *  DeepSeek Harness/0.3.0 Chrome/138.0.7204.251 Electron/38.2.0 Safari/537.36`。
 *
 * 不用 `navigator.userAgentData`：它拿不到 Electron 标记；也不用 window.process——
 * `contextIsolation` + `sandbox` 的渲染进程里根本没有那个对象。
 */
export function isDesktopWindowUA(userAgent: string | null | undefined): boolean {
  return typeof userAgent === 'string' && /(?:^|\s)Electron\/\d+\./.test(userAgent)
}
