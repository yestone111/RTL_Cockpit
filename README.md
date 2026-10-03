# 🧭 RTLCockpit

**面向 RTL 工程师的可视化协同编程驾驶舱** —— DeepSeek Harness（DSH）插件。

把 RTL 源码的**模块层次、generate 结构、信号全链路、时钟/复位域**实时解析并图形化展示，
同时集成代码编辑、AI 对话、仿真执行与进度管理。所有视图均为结构分析结果（标注“粗略”）。

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

## ✨ 功能

- 🗂️ **工程浏览**：文件树 + 模块实例化框图（矩形 = 子模块，平行四边形 = 模块内纯逻辑，紫色虚线框 = generate 组）
- 🔢 **Generate 感知**：循环组数沿层次参数覆盖精确展开（`#(.PARAM(...))`），标签 / if / case / 循环均可识别
- 🔗 **信号全链路追踪**：点击信号即可查看其来源、去向、跨模块连接，并逐级展开前后模块
- 🕐 **时钟/复位域分析**：确定 / 推断 / 未知三级判定，点击图例高亮联动
- ℹ️ **模块详情**：功能描述、时钟域、复杂度评分、generate 清单、信号清单
- 🤖 **Vibe Coding**：基于 DSH 当前模型的 AI 对话，支持上下文预算（光标窗口/阶梯裁剪）、中途取消、实测 token 与缓存命中率
- ▶️ **仿真集成**：QuestaSim / Icarus Verilog / Verilator 三后端一键执行
- 📊 代码进度、工期倒推、吐槽弹幕……

## 📦 作为 DSH 插件安装

前置：Node.js ≥ 20，已安装 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)。

```bash
git clone https://github.com/yestone111/RTL_Cockpit.git
cd RTL_Cockpit/rtlcockpit
npm install
./scripts/build-plugin.sh          # 构建并组装插件包到 ../rtlcockpit-plugin

# 安装到当前 DSH profile 并启动
dsh plugin add "$PWD/../rtlcockpit-plugin"
dsh web
```

启动后浏览器打开 `http://127.0.0.1:3080/rtlcockpit/`，或点击 DSH 右下角的 🧭 浮动按钮。
用「📂 打开」选择你本地的 RTL 工程目录即可。

## 🚀 独立开发模式

```bash
cd rtlcockpit
npm run dev          # http://localhost:5173（Vite 中间件，API 与插件形态等价）
```

## 🧪 质量门禁

```bash
cd rtlcockpit && npm run test:smoke        # 冒烟断言（当前 399 项）
bash regression/run-all.sh                 # 交付前 P0 八项门禁（类型/冒烟/构建/红线/核心/UI/HTTP/契约）
```

## 📁 目录结构

```
├── rtlcockpit/             # 应用本体
│   ├── src/core/           # 纯 TS：解析器、工程索引、信号链路、时钟域、表达式求值、参数展开
│   ├── src/ui/             # React + Monaco + D3/SVG 界面
│   ├── plugin-host/        # DSH 宿主半（HTTP API + 静态站点）
│   ├── vite/               # dev 形态中间件（与插件 API 等价）
│   └── public/sample-rtl/  # 只读示例工程
├── rtlcockpit-plugin/      # 构建产物（build-plugin.sh 生成，勿手改）
├── regression/             # 回归体系：门禁脚本、基线、清单、测试记录
├── RTLCockpit_doc/         # 产品手册、开发交接文档、设计稿、实施计划
└── AGENTS.md               # 面向 AI agent 的强制开发流程
```

## 📖 文档

- [产品手册](RTLCockpit_doc/RTLCockpit%20产品手册.md)
- [开发交接与架构说明](RTLCockpit_doc/RTLCockpit%20开发交接与架构说明%20v1.md)
- [P1 设计稿](RTLCockpit_doc/RTLCockpit%20P1%20设计稿%20v1.md)
- [实施工作计划 v1.5](RTLCockpit_doc/RTLCockpit%20实施工作计划%20v1.5.md)

## 📄 License

[MIT](LICENSE)
