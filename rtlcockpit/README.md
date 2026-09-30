# RTLCockpit

RTL 工程驾驶舱 —— 按《RTLCockpit 实施工作计划 v1.5》施工。

## 运行

```bash
npm install
npm run dev        # http://localhost:5173
```

## 冒烟测试（解析器 / 工程索引 / 时钟域 / 度量，24 项断言）

```bash
npm run test:smoke
```

## 目录结构（v1.5 修 20：core / ui 分层，DSH host 预留）

```
src/
  core/            # 纯 TS，零 UI/宿主依赖，可直接搬进 DSH host
    types.ts       # 统一类型（修 5：portConnections 必需）
    parser/        # verilog.ts（纯 TS tokenizer，修 12）/ vhdl.ts（行级正则）
    workspace.ts   # WorkspaceProvider 抽象（DSH 形态预留）
    project.ts     # 工程索引 + 实例化树 + 循环截断
    clock.ts       # 时钟域/复位域（修 9：确定/推断/未知三级）
    cursorMap.ts   # 光标行号 → 模块
    metrics.ts     # 代码进度（修 6：用户确认分母）
    reports.ts     # 仿真/时序报告导入（修 8）
    schedule.ts    # 工期倒推（修 7：诚实标注）
    commentary.ts  # 吐槽引擎（修 10：事件驱动 + 活动检测）
    config.ts      # 配置 + UI 状态分离（修 13）
  ui/              # React + Monaco + D3/SVG
    monaco/        # 三语言高亮（修 2：VHDL 自写 Monarch）
    components/    # StatusBar / Ticker / Editor / Diagram / Progress / Schedule / Config / SpecLens
public/sample-rtl/ # 示例工程（附录 B，冒烟测试共用）
```

## 当前状态

阶段 0–5 已完成（见 v1.5 计划文档「执行进度」）。
**阶段 6 为暂停点**：QuestaSim / Icarus / Verilator / DSH / LLM 接入等外部环境就绪后继续。
