# RTLCockpit 实施工作计划 v1.5（修订与实施路线）

> 本计划在 v1.0–v1.4 设计文档基础上，**补正审查发现的 20 处问题**，并把可落地的步骤逐一写明。
> 本文档是当前唯一有效的实施指导文档；与 v1.0–v1.4 冲突处，以本文档为准。
> 制定日期：2026-09-25；最近更新：2026-09-26（Ubuntu/QuestaSim 接力）。

---

## 第一部分：修订清单（对应审查发现的 20 个问题）

### A. 硬性矛盾的修正

**修 1（原 #1/#2）：框图 100% 来自解析器，删除 LLM 框图路径。**
实例化树是确定性数据，由解析器产出后直接喂 D3 渲染。删除 v1.0 §10 风险表"LLM 生成框图描述不稳定"条目，删除 v1.2 策略矩阵中的 `diagramMode` 字段及"强模型直接出 Mermaid"表述。v1.0 §4.3 "不要用 Mermaid" 继续有效。

**修 2（原 #3）：Monaco 不内置 VHDL，三语言高亮全部自备。**
Verilog/SystemVerilog 基于 Monaco basic-languages 的 systemverilog 扩展注册 `verilog`；VHDL 自写 Monarch tokenizer 注册。工作量计入阶段 0。

**修 3（原 #4）：SpecLens 仿真后端分级。**
SpecLens 的 Stage 流程默认走 Icarus/Verilator 后端；QuestaSim 后端作为可替换实现，接口统一为 `SimBackend`。最初 Windows 环境连 Icarus/Verilator 也未安装，因此第一版仿真进度先走“报告导入”（见修 8）。

> **2026-09-26 环境更新：** 工程已迁移至 Ubuntu；Icarus 11.0 与 QuestaSim 2024.1 已安装并完成端到端实跑。当前默认仿真后端切换为 QuestaSim，Icarus 作为轻量回退；Verilator 当前尚未安装。

**修 4（原 #5）：删除"语音唤醒"。**
增强开关切换方式为两种：UI 点击 / 命令。语音列入第三期候选，不在本计划范围。

### B. 设计风险的修正

**修 5（原 #6）：端口连接信息升级为必需，接口扩展。**
统一解析接口中 `portConnections` 改为**必需**，并增加端口方向/位宽字段（可选，第三期用）。第一期范围明确包含 Verilog 端口连接解析（命名连接 `.port(sig)`、位置连接、参数覆盖 `#(...)` 跳过其内容），"简化时钟树"简化的是**域传播规则**（不做分频/门控语义），不是解析。

**修 6（原 #7）：进度分母用户确认制。**
LLM/启发式给出的总量仅为**建议值**，用户确认或修改后才作为进度分母；UI 上所有百分比旁标注"估计"水印，未确认时分母显示"?"，进度条显示"未设定目标"。

**修 7（原 #8）：工期判断诚实化。**
第一版只做算术呈现（剩余工作量 ÷ 剩余天数 = 每日所需）。合理性判断分三级但规则改为：无历史速率数据时显示灰色"数据不足"；有数据后才给 ✅/⚠️/❌，且固定注明"基于粗略估计"。

**修 8（原 #20）：仿真/时序数据走报告导入。**
定义 JSON 报告格式 `.rtlcockpit/reports/sim-report.json`、`timing-report.json`（格式见附录 A），UI 提供"导入报告"入口，并监听文件变化自动刷新。LLM 自动跑仿真是后续增强。

**修 9（原 #9）：时钟域着色三级制。**
- **确定域**（从顶层时钟端口沿命名连接直连追踪得到）：实心低饱和色；
- **推断域**（信号名启发式猜出、无法经端口连接证实）：同色系半透明 + 虚线边框；
- **未知域**：灰色。
默认开启，但三级视觉可区分，避免"标错比不标更糟"。

**修 10（原 #10）：吐槽改为事件驱动 + 活动检测。**
定时器（默认 45 分钟）仅在检测到编辑/解析活动后才开始计时，空闲超过 15 分钟自动暂停；里程碑/进展/落后事件立即触发。杜绝挂机空烧 token。

**修 11（原 #11）：增强工具可见性。**
优先方案：关闭的增强模块**不出现在工具列表**（若宿主支持）；不支持时退回"加载但拦截"，且拦截返回的提示文本中明确告知模型"该模块已关闭，请勿再次调用"。

### C. 落地隐患的修正

**修 12（原 #12）：解析器第一版用纯 TS 手写 tokenizer，不用 tree-sitter 原生绑定。**
理由：零原生依赖、Windows 免 node-gyp、浏览器与 Node 通用。解析器通过统一接口隔离，接口预留 web-tree-sitter（WASM）替换点，后续可平滑替换提升精度。

**修 13（原 #13）：`.rtlcockpit/` 目录规范。**
```
.rtlcockpit/
  config.json        # 用户配置（可选提交 git）
  reports/           # 导入的仿真/时序报告（可选提交）
  state/             # UI 状态、任务勾选、吐槽历史（必须 gitignore）
  cache/             # LLM 缓存、模型 profile（必须 gitignore）
```
提供 `.gitignore` 模板。

**修 14（原 #14）：同层节点过多自动分组。**
同一父节点下同层子实例超过 20 个时，超出部分折叠为 "+N 个同模块实例" 虚拟节点，点击展开。

**修 15（原 #17/#18）：跟随模式与高亮语义明确。**
- 跟随模式显示：当前模块的**直接父模块 + 父模块下全部直接子实例**，当前实例高亮；当前模块即顶层时，显示顶层自身及其直接子实例一层。
- 高亮策略：仅高亮 `moduleName` **且源文件**均匹配的实例节点（不再全工程同名高亮）。

### D. 小缺口的补齐

**修 16（原 #15）：** 每日任务勾选/跳过状态存 `.rtlcockpit/state/schedule.json`，按日期+任务 ID 键控。
**修 17（原 #16）：** "找到我"自动展开采用**合并语义**：只追加展开路径上的节点，不重置用户已有的展开/折叠状态。
**修 18（原 #19）：** 弹幕区支持整体收起为一行（保留最新一条），状态栏保留"来一句"入口。
**修 19（原 #11 关联）：** 能力探测结果、策略选择在配置页明示，首次探测前征得用户确认（避免静默消耗 token）。
**修 20（形态决策）：** 最初环境无 DSH、无仿真器，因此本期交付形态确定为**独立 Web 应用**（Vite + React + TS），目录结构按 `core`（纯 TS，无 UI/宿主依赖）/ `ui`（React）/ `host`（预留 DSH 封装层）划分。DSH bundle 打包是纯封装工作，列入后期阶段，不影响核心开发。

> **2026-09-26 补记：** 当前已在 Ubuntu + DSH 环境中接续工作；但 core 继续保持无宿主依赖，DSH bundle 仍按阶段 6c 单独封装。

---

## 第二部分：实施步骤

> 每个步骤含：目标 / 产出 / 验收标准。按顺序执行。
> **2026-09-26 当前执行环境：Ubuntu + DSH，Node v24.13.1 / npm 11.8.0；Icarus 11.0 位于 `/usr/bin/iverilog`，QuestaSim 2024.1 位于 `/opt/questasim/questasim/bin/vsim`；Verilator 未安装。**
> 历史 Windows 11 + MSYS2 环境记录保留在本计划末尾，供路径/脚本追溯。

### 阶段 0：脚手架与布局

**步骤 0.1 项目脚手架**
- 目标：`rtlcockpit/` 目录，Vite + React 18 + TypeScript，依赖：react、react-dom、monaco-editor、d3。
- 产出：`package.json`、`vite.config.ts`、`tsconfig.json`、`index.html`、`src/main.tsx`。
- 验收：`npm run dev` 启动，页面渲染 "RTLCockpit" 字样。

**步骤 0.2 Monaco 接入 + 三语言高亮**
- 目标：Monaco 经 Vite `?worker` 方式接入（只用 editor worker，不带语言服务）；注册 `verilog`（复用 systemverilog monarch）、`systemverilog`、`vhdl`（自写 monarch：entity/architecture/port/signal 等关键字）。
- 产出：`src/ui/monaco/setup.ts`、`src/ui/monaco/vhdlMonarch.ts`。
- 验收：三种语言示例文件高亮正确，编辑器可编辑。

**步骤 0.3 整体布局骨架（v1.4 六区）**
- 目标：状态栏（固定 32px）/ 左 Monaco + 右框图区（可拖分隔）/ 进度条（固定一行）/ 工期倒推（折叠一行，可展开）。**弹幕区（可收起，修 18）停靠在右侧列上部（右上方），不再顶部通栏**（2026-09-26 调整，节省顶部整行横向空间）。右侧区域预留标签栏挂载点（SpecLens 开启时才渲染）。
- 产出：`src/ui/App.tsx`、`src/ui/components/*` 骨架、`src/ui/styles.css`。
- 验收：六区比例符合 v1.3 §七 表格；窗口缩小不重叠不溢出；各折叠状态用 localStorage 记住（workspace 级，修 13 落地为 web 形态的 state 持久化抽象）。

### 阶段 1：解析器与框图核心

**步骤 1.1 统一类型定义（修正版接口）**
- 目标：`core` 层类型，落实修 5。
- 产出：`src/core/types.ts`
```typescript
interface PortConnection { portName: string | null; expr: string; }
interface PortDecl { name: string; dir: 'in'|'out'|'inout'; width?: string; }
interface InstanceInfo {
  instanceName: string; moduleName: string;
  file: string; lineRange: [number, number];
  portConnections: PortConnection[];        // 必需（修 5）
}
interface ModuleInfo {
  moduleName: string; file: string; lineRange: [number, number];
  ports: PortDecl[]; instances: InstanceInfo[];
}
interface InstanceNode {                     // 实例化树节点
  instanceName: string; moduleName: string; file: string;
  lineRange: [number, number]; children: InstanceNode[];
  recursive?: boolean;                       // 循环截断标记
}
```
- 验收：类型编译通过，被 parser 与 UI 共同引用。

**步骤 1.2 Verilog/SV 解析器（纯 TS tokenizer，修 12）**
- 目标：去注释/宏后，提取 `module/endmodule` 范围、ANSI 端口声明、内部实例化（含 `#(...)` 跳过、命名/位置端口连接、`.*` 展开为端口名列表标记）。
- 产出：`src/core/parser/verilog.ts`（实现统一 `Parser` 接口）。
- 验收：对示例工程 8 个文件解析，模块边界、实例名、端口连接人工抽查 100% 正确；`examples/` 附解析结果快照测试。

**步骤 1.3 VHDL 解析器（行级正则）**
- 目标：`entity/architecture` 范围、`label: component_name port map (...)` 实例化、端口连接提取（`=>` 关联）。
- 产出：`src/core/parser/vhdl.ts`。
- 验收：示例 VHDL 文件解析出实体与实例，component 名当模块名（不追踪绑定，符合 v1.0 §3.3）。

**步骤 1.4 工程索引 + 实例化树构建**
- 目标：`WorkspaceProvider` 抽象（web 形态：从 `public/sample-rtl/` 拉取；预留 DSH host 形态）；按扩展名分发解析器；构建模块索引（moduleName → ModuleInfo）；从顶层（无父实例的模块）构建实例化树；**递归/循环检测**：祖先链中已出现的 moduleName 截断并标 `recursive: true`。
- 产出：`src/core/project.ts`、`src/core/workspace.ts`。
- 验收：示例工程顶层唯一；循环引用示例正确截断标注；单元快照通过。

**步骤 1.5 D3 SVG 树渲染**
- 目标：`d3.tree()` 布局（不用 force、不用 Mermaid，修 1）；SVG 渲染：圆角矩形 + 柔和阴影 + `d3.linkHorizontal()` 曲线；zoom/pan；同层 >20 分组虚拟节点（修 14）；展开/折叠交互。
- 产出：`src/ui/components/DiagramPanel.tsx`。
- 验收：400 节点内流畅；展开/折叠状态独立保持；递归节点显示"递归实例化"标记。

**步骤 1.6 跟随/全览模式 + 找到我 + 光标联动（修 15）**
- 目标：跟随模式语义按修 15；全览模式初始仅顶层；"找到我"合并语义展开 + 平滑 transition 滚动/缩放到目标（修 17）；Monaco `onDidChangeCursorPosition` → 行号 → 模块范围匹配 → 防抖 150ms → 高亮当前实例（pulse 动画）。
- 产出：`src/core/cursorMap.ts`、`DiagramPanel` 模式逻辑。
- 验收：光标移动后高亮正确且仅同文件实例；模式切换保留展开状态；找到我后目标节点可视且居中。

### 阶段 2：时钟域 / 时钟树 / 复位树

**步骤 2.1 信号分类与端口直连追踪**
- 目标：信号名启发式分类（`clk/clock` → 时钟，`rst/reset` → 复位，其余数据）；从顶层时钟/复位端口出发，沿实例端口命名连接向下传播域；分频/门控不做语义（v1.0 §5.3）。
- 产出：`src/core/clock.ts`（输出 instanceNode → 域归属，含"确定/推断/未知"三级，修 9）。
- 验收：示例工程两级时钟域传播正确；经寄存器分频的域标"推断"而非"确定"。

**步骤 2.2 着色与树边渲染**
- 目标：实例节点按域三级着色（低饱和）；时钟树/复位树以边形式画在实例节点之间，随展开状态显示；配置项可分别开关。
- 产出：DiagramPanel 扩展。
- 验收：展开才显示树边；同模块两实例不同域显示两条路径；三级样式肉眼可区分。

### 阶段 3：工程度量与工期

**步骤 3.1 代码进度统计（修 6）**
- 目标：以模块定义为单位统计（行数/模块数/端口数/TODO 数），实例数为参考；总量建议值由启发式给出，**用户确认后生效**；未确认显示"未设定目标"。
- 产出：`src/core/metrics.ts`、ProgressBar 组件接入。
- 验收：同一模块多实例不重复计数；百分比旁有"估计"水印；确认流程可走通。

**步骤 3.2 仿真/时序报告导入（修 8、修 3）**
- 目标：附录 A 报告格式的导入入口 + 解析校验 + 进度条仿真/时序维度接入。
- 产出：`src/core/reports.ts`、示例报告文件。
- 验收：导入合法报告后进度条更新；非法报告给出具体错误。

**步骤 3.3 工期倒推（修 7、修 16）**
- 目标：线性倒推 + 排除周末/节假日 + 多里程碑 + 每日任务清单；无速率历史时灰色"数据不足"；折叠一行 / 展开详细；勾选状态持久化到 state。
- 产出：`src/core/schedule.ts`、SchedulePanel 组件。
- 验收：剩余天数计算正确（含节假日表）；任务勾选刷新后保留；合理性提示带"基于粗略估计"。

### 阶段 4：吐槽与配置

**步骤 4.1 吐槽引擎（修 10）**
- 目标：模板 + 槽位填充引擎（弱模型路径先行），人格预设"贱贱的"必选 + 温和/毒舌/极简；历史持久化（默认 100 条）+ 连贯记忆（同一节点多次失败可被引用）；事件驱动 + 活动检测定时器；LLM 生成接口预留（`CommentaryGenerator` 接口）。
- 产出：`src/core/commentary.ts`。
- 验收：模板吐槽人格一致；连续两次同一失败事件第二条引用第一条；空闲 15 分钟不出新吐槽。

**步骤 4.2 弹幕区 UI（修 18）**
- 目标：4–5 行滚动、悬停暂停、左边框颜色分级、可整体收起为一行、[展开历史] 面板（搜索/筛选/导出）。
- 产出：CommentaryTicker、CommentaryHistory 组件。
- 验收：v1.3 §九 验收标准全过。

**步骤 4.3 配置页（七类分组）**
- 目标：左侧导航 + 右侧表单；修 6/9/10 相关配置项全部落地；按 workspace 持久化 + 热生效；导出/导入；`.rtlcockpit` 目录规范与 `.gitignore` 模板（修 13）以文档+常量形式内置。
- 产出：ConfigPage 组件、`src/core/config.ts`。
- 验收：修改配置即时生效不刷新；导出导入往返一致。

### 阶段 5：增强模块骨架与 SpecLens（mock）

**步骤 5.1 增强开关骨架（修 4、修 11）**
- 目标：状态栏指示灯（呼吸光晕）、点击切换、状态以 active 字段为准、按 workspace 持久化；SpecLens 开启时右侧出现 `[框图][SpecLens]` 标签栏，关闭时零占用且自动切回框图。
- 产出：StatusBar 扩展、RightPanel 标签切换。
- 验收：v1.1 §8、v1.4 §九 中不依赖仿真的条目全过。

**步骤 5.2 SpecLens 视图六区块（mock 数据）**
- 目标：Spec 输入 / Stage 进度 / 候选池状态 / 熵值曲线 / 约束时间线 / RTL 候选，区块可折叠且状态记住；`[送入框图]` 联动（把 mock RTL 注入 workspace 并切框图高亮）。
- 产出：SpecLensView 组件。
- 验收：六区块折叠状态持久化；送入框图后新模块出现并高亮。

### 阶段 6：暂停点 —— 等待外部环境

> **执行到本阶段即停下。** 以下依赖外部安装，用户确认就绪后继续：
> **2026-09-25 顺序调整：QuestaSim 为商业软件有 license 问题，降级为可选增强；
> Icarus（GPL）/ Verilator（LGPL）开源免费，提为默认主路径。**

- **6b（主路径，优先）. Icarus/Verilator 接入**：`SimBackend` 接口 + `IcarusBackend`/`VerilatorBackend`，仿真进度从"报告导入"升级为"实跑采集"；SpecLens 从 mock 转实跑 Stage I→III（默认后端 Icarus）。
  - 安装方式：MSYS2 包管理（`mingw-w64-ucrt-x86_64-iverilog` / `mingw-w64-ucrt-x86_64-verilator`），Verilator 另需同源 gcc + make。
- **6a（可选，视 license 情况）. QuestaSim 接入**：仅当具备合法 license 时实现 `QuestaBackend` 适配器；不接不影响任何功能完整性。
- **6c. DSH bundle 封装**（等 DSH 环境）：core 层零改动，host/client 各加一个适配入口；增强工具可见性按修 11 优先方案实现。
- **6d. LLM 接入**（随 DSH）：模型侦测（v1.2 §三，修 19）、策略自适应（删除 diagramMode 后的修正版矩阵）、吐槽 LLM 生成替换模板引擎、总量建议值 LLM 化。

### 阶段 7：Vibe Coding 对话区（2026-09-26 新增）

> 用户需求：代码展示区下方再分出一个区域，用于和大模型交互、进行 vibe coding 编程沟通。
> **模型原则（用户明确要求）：Vibe Coding 与吐槽区背后的模型统一使用 DeepSeek Harness 当前配置的模型，
> RTLCockpit 不新增、不保存任何模型配置。**

**步骤 7.1 对话核心（`src/core/chat.ts`）**
- 类型：`ChatMessage` / `ChatProvider` / `ChatStreamChunk` / `ChatFileContext`；
- 纯函数：代码块提取 `extractCodeBlocks`、文本/代码分段 `toSegments`、模型消息组装 `buildWireMessages`（内置 RTL 协同编程系统提示词，可自动附带当前文件内容）。

**步骤 7.2 后端策略（无第二模型）**
- DSH 形态：`DshBridgeChatProvider` → `window.__RTLCOCKPIT_BRIDGE__` → 宿主 `ctx.llm`，调用 DSH 当前模型；
- 宿主桥接预写于 `host/dsh-bridge.host.js`（`resolveCallConfig` 校验路由 + `llm.stream` 流式转发）；
- 独立 Web 形态：`OfflineChatProvider` 本地确定性演示，不产生任何网络请求，UI 明示当前模式。

**步骤 7.3 VibeChat UI（`src/ui/components/VibeChat.tsx`）**
- 消息流：用户/AI 气泡，markdown 文本与 RTL 代码块分段渲染，流式输出光标；
- 输入：多行文本框（Enter 发送 / Shift+Enter 换行）、快捷提问（解释模块 / 检查问题 / 整理信号）、是否附带当前文件开关；
- 代码块操作：复制、**替换当前文件**、**追加到文件** —— 一键写回 Monaco 并触发吐槽记忆；
- 持久化：按工程根键控存 localStorage，条数可配。

**步骤 7.4 布局与配置**
- 左侧改为 编辑器 / 横向拖动分隔条 / VibeChat 纵向三段，对话区可折叠为 30px 单行，比例持久化；
- 配置页新增 **H. Vibe Coding**：模型策略说明（只读）、自动附带文件、默认高度、历史条数。
- 平台策略：成品以 Ubuntu 为主，全部为跨平台纯 TS/React，Windows 同步可用。

### 阶段 8：文件结构树（2026-09-26 新增）

> 用户需求：缺少文件夹结构；文件树放在 Vibe Coding 左侧（最左列，通高）。

**步骤 8.1 树核心（`src/core/fileTree.ts`）**
- 类型 `FileTreeNode`；`buildFileTree(paths)` 从相对路径列表构建目录树（同名目录合并）、`sortTree` 目录在前；
- `filterTreePaths` 默认仅显示 RTL（`.v/.sv/.svh/.vh/.vhd/.vhdl/.vho`）并排除 `node_modules/.git/dist/.rtlcockpit-out/vobj` 等生成目录；可切换全部；
- `walkTree` 深度优先遍历。

**步骤 8.2 真实目录数据源**
- Vite 中间件 `GET /api/workspace/tree?root=sample-rtl`（`vite/workspace-api.ts`）递归扫描真实目录，含根路径越界校验；
- 客户端 `treeClient.loadTreePaths`：中间件优先，生产预览等不可用场景回退 `manifest.json` 扁平列表，状态灯 🟢/⚪ 明示。

**步骤 8.3 FileExplorer UI 与布局**
- 目录行（三角 + 文件夹图标）点击展开/折叠，文件行点击打开到 Monaco，当前文件高亮；
- 展开集合按工程持久化，首次默认全部展开；工具栏：仅 RTL/全部、全折叠；
- 最左列宽度可拖动（140–420px，持久化），可折叠为 28px 窄条；
- 编辑器/框图主分隔条比例改为基于“文件树右侧可用区域”计算，编辑器列与框图列改用 flex 比例分配。

**步骤 8.4 框图自适应窗口（UI-FIX3）**
- `DiagramPanel` 新增 `fitToView()`：取内容组 `getBBox()`，留 48px 边距，按宽高等比取缩放（限 0.15–2.5），平移使内容中心对齐视口中心；
- `autoFit` 默认开启：布局变化 / SVG 尺寸变化（ResizeObserver）自动重新 fit；
- zoom 事件中检测 `sourceEvent`：用户滚轮/拖拽即关闭 autoFit；「找到我」定位也关闭；
- 工具栏新增「⛶ 自适应」按钮：点击立即 fit 并重新开启 autoFit，激活时按钮高亮。

---

## 附录 A：报告导入格式（修 8）

`.rtlcockpit/reports/sim-report.json`：
```json
{
  "tool": "icarus | verilator | questa",
  "timestamp": 1727000000000,
  "totalTests": 20, "passedTests": 8,
  "coverage": { "line": 0.62, "branch": 0.41 },
  "log": "可选，原文摘要"
}
```

`.rtlcockpit/reports/timing-report.json`：
```json
{
  "tool": "vivado | quartus | questa | other",
  "timestamp": 1727000000000,
  "wns": -0.12, "tns": -3.4, "violatingPaths": 7,
  "targetWns": 0
}
```

## 附录 B：示例 RTL 工程（开发/验收共用）

`public/sample-rtl/`：top.v、adder.v、reg.v、clk_div.v、cdc_sync.v、fifo.v、alu.sv、timer.vhd —— 覆盖两时钟域、一复位树、一处循环引用（验证截断）、VHDL 混入。

---

**文档状态：v1.5 实施工作计划定稿；2026-09-26 已同步 Ubuntu/QuestaSim 接力进度，新增阶段 7 Vibe Coding 对话区、阶段 8 文件结构树、阶段 9 模块内部视图与模块详情（统一使用 DSH 当前模型），吐槽弹幕区改停靠右上方，据此继续施工。**
**2026-09-29 更新：阶段 6c（DSH 插件化）已完成并嵌入当前 web profile；框图重构为「代码框架 / 信号流向 / 时钟树 / 复位树」四视图；修掉 6 处解析器缺陷（含 SV 属性导致整模块逻辑归零、generate 内实例漏判、同名实例 pathId 冲突）；冒烟测试 95 → 215 项。本次详细记录见文末「2026-09-29 实施记录」。**

---

## 执行进度（2026-09-26 Ubuntu 接力更新）

| 步骤 | 状态 | 说明 |
| ---- | ---- | ---- |
| 0.1 脚手架 | ✅ | Vite + React 18 + TS + Monaco + D3，`rtlcockpit/` |
| 0.2 Monaco + 三语言高亮 | ✅ | Verilog 复用 SV monarch；VHDL 自写 monarch（修 2 落地） |
| 0.3 布局骨架 | ✅ | 六区布局 + 可拖分隔条 + 折叠状态 localStorage 持久化 |
| 1.1 统一类型 | ✅ | `core/types.ts`，portConnections 必需 |
| 1.2 Verilog/SV 解析器 | ✅ | 纯 TS tokenizer；冒烟测试覆盖 ANSI 端口、`#()` 跳过、命名连接 |
| 1.3 VHDL 解析器 | ✅ | 行级正则；component 实例化 + 黑盒标记 |
| 1.4 工程索引 + 实例化树 | ✅ | 顶层识别、循环截断（node_a↔node_b 验证通过） |
| 1.5 D3 SVG 树渲染 | ✅ | tree layout + 曲线 + zoom + 同层分组（修 14） |
| 1.6 跟随/全览/找到我/光标联动 | ✅ | 修 15 语义、修 17 合并展开、防抖 150ms |
| UI-FIX1 左侧模块页签点击高亮 | ✅ | 修复点击左侧文件/模块页签后 cursor 仍停留在旧文件、右侧框图未切换高亮的问题；切换 model 后立即上报新文件光标位置；行号未知或位于模块外注释时回退到文件首个模块。该修复为纯 TS/React 共享逻辑，Ubuntu 为主、Windows 同步兼容 |
| UI-FIX2 吐槽区移至右上方 | ✅ | 弹幕区由顶部通栏改为停靠右侧列上部（框图/SpecLens 标签栏之上）；左侧编辑器可一直顶到状态栏；历史展开 max-height 调整为 40vh；折叠/展开状态继续按 workspace 持久化；纯样式/布局改动，Ubuntu 为主、Windows 同步兼容 |
| UI-FIX3 框图自适应窗口 | ✅ | 框图默认 autoFit：内容包围盒等比缩放居中（留 48px 边距）；布局变化（展开/折叠、跟随切换、注入新模块）与 SVG 视口尺寸变化（ResizeObserver：窗口/分隔条拖动）时自动重新适配；用户滚轮缩放/拖拽平移即退出 autoFit，「找到我」主动定位也退出；工具栏新增「⛶ 自适应」按钮（激活态高亮），点击立即 fit 并恢复 autoFit。纯前端 D3 zoom，Ubuntu/Windows 行为一致 |
| UI-FIX4 顶部状态栏迁入 Vibe Coding | ✅ | 删除顶部整行 StatusBar，文件树/编辑器/框图全部顶到窗口最上；RTLCockpit/SpecLens/TokenStats 指示灯、模型信息、⚙️设置改为在 **Vibe Coding 窗口最上方**渲染（深色紧凑条，高30px，隐藏“已开启/已关闭”文字以灯色表达，窄宽时横向滚动）；VibeChat 新增 fullCfg 与开关回调，折叠时该条随面板收起。82 项冒烟测试与生产构建通过，Ubuntu/Windows 行为一致 |
| UI-FIX5 取消“内部”视图，平行四边形并入跟随/全览 | ✅ | 删除工具栏“内部”页签与 internals 模式、internalsTarget、internalsForest；每个模块节点在**跟随与全览**中展开后，子模块（圆角矩形）之后直接挂该模块自身的纯逻辑归纳块（平行四边形，按 pathId#logic:类别 键控展开），点逻辑组上的 `+` 再展开出每条逻辑的小平行四边形。跟随模式对可见节点直接挂逻辑组；全览在节点展开后挂。详情面板“查看内部结构”改为“在全览中展开”。82 项冒烟测试与生产构建通过，Ubuntu/Windows 行为一致 |
| **10 Vibe Coding 接入真实模型（DSH 形态）** | ✅ | 解决独立网页“离线不能用”：RTLCockpit 不自建模型端点，而是复用 DSH 当前配置的模型。① 用 `dsh --profile rtl --from-default-profile headless` 建一次性 profile，再 `dsh plugin --profile rtl add @volcengine/ark-plan-api` 装入当前 provider（base+headless+ark），实测 `dsh --profile rtl "…"` 3–4s 正确返回；② 新增 Vite 中间件 `vite/vibe-api.ts`：`GET /api/vibe/health`（解析 DSH_BIN/PATH 上的 dsh，读 settings.yaml 的 provider/model）与 `POST /api/vibe/chat`（spawn dsh --profile rtl，收集 stdout，含 180s 超时与错误透传）；③ `ui/chatProvider.ts` 改为三级回退：window DSH 桥接 → /api/vibe 真实后端 → 离线演示；VibeChat 挂载时异步 health 探测，🟢 标题显示 “DSH 当前模型：ark-agent-plan-cn/doubao-seed-evolving”。换 provider/model 只需改 DSH settings，RTLCockpit 零改动；跨平台（Windows 需设置 DSH_BIN 或 PATH 可找到 dsh） |
| **11 信号清单 + 信号相关语句小窗** | ✅ | 模块详情新增「信号清单」：列出文件内所有定义过的信号（端口输入/输出/双向 + 内部声明，含位宽，支持按名筛选，彩色圆点区分来源）；点击信号弹出小窗，摘出该信号在本文件中的全部相关语句。新增 `core/signalIndex.ts`：① 端口 + 声明提取信号（Verilog wire/reg/logic/integer…、VHDL signal），声明扫描仅限模块体、注释整体置空不致误判；② 顶层语句切片，深度计入 `()[]{}` 与 **begin/end**，命中整词即收录——因此 always/process 块保持完整（begin…end 多行），不会只摘一行。顺带修复一个潜伏问题：端口方向 Verilog 产出 input/output、VHDL 产出 in/out 不一致，统一 PortDecl.dir 为 `input/output/inout/unknown`（VHDL parser 归一），并修正 clock/describe/logicAnalyzer 中因此失效的 `'out'` 判断。91 项冲烟测试与生产构建通过，Ubuntu/Windows 行为一致 |
| **12 AI 修改 diff 预览 + 同意/不同意** | ✅ | 解决“AI 改完代码文件不刷新”：改为审核流。新增 `core/diff.ts`（LCS 行级差异 + 新增/删除统计，纯 TS 可测）；新增 `CodeReview.tsx`：Monaco DiffEditor **内联 unified** 在原编辑器位置实时显示，新增行绿色底、删除行红色底，无需刷新；顶部 `+n/−n` 与「同意/不同意」：同意→写入并强制重建普通编辑器（key bump）、不同意→恢复原文，回到普通编辑器后均无底色；审核中切文件视为放弃。`onApplyChatCode` 改为 `onProposeChange`（只产生 pendingChange）。95 项冒烟测试与生产构建通过 |
| **13 产品手册** | ✅ | 新增 `RTLCockpit_doc/RTLCockpit 产品手册.md`：简介、安装条件、安装方法、界面总览、功能与使用方法、环境变量、模型切换、FAQ |
| **14 打开/切换工程文件夹（可选路径）** | ✅ | 解决“工程写死 sample-rtl、无法选择自己的工程”。新增 Vite 中间件 `vite/fs-api.ts`：`/api/fs/browse`（列目录）、`/api/fs/tree`（绝对/相对路径递归树）、`GET/POST /api/fs/file`（读/写文件，写仅限绝对路径且拒绝示例目录）。Workspace 增加 `FsApiWorkspace`（writable）与 `createWorkspace(root)`（绝对路径→真实工程）。新增 `DirectoryPicker` 对话框（浏览/上级/输入绝对路径跳转），FileExplorer 头部加「📂 打开」。App 以可切换并持久化的 `projectRoot` 驱动，切换时重载文件/树并重置审核与详情；用户工程中的编辑与“同意”的 AI 修改直接写回磁盘。95 项冲烟测试与生产构建通过，手册 5.1 已补充。Ubuntu 为主、Windows 兼容（需 dev server） |
| 2.1 信号分类 + 域传播 | ✅ | 三级制；分频输出标"推断"（测试验证） |
| 2.2 着色与树边 | ✅ | 确定=实心 / 推断=半透明虚线 / 未知=灰 |
| 3.1 代码进度 | ✅ | 模块定义为单位；建议值→用户确认（修 6） |
| 3.2 报告导入 | ✅ | 附录 A 格式 + 校验 + 进度条接入 |
| 3.3 工期倒推 | ✅ | 修 7 无数据灰色提示；任务勾选持久化（修 16） |
| 4.1 吐槽引擎 | ✅ | 四人格模板 + 连贯记忆 + ActivityClock 活动检测（修 10） |
| 4.2 弹幕区 UI | ✅ | 行数可配、悬停暂停、可收起（修 18）、历史搜索/筛选/导出 |
| 4.3 配置页 | ✅ | A–G 七类、搜索、导出/导入、恢复默认、热生效 |
| 5.1 增强开关骨架 | ✅ | 指示灯呼吸光晕、SpecLens 标签切换、关闭零占用 |
| 5.2 SpecLens 六区块（mock） | ✅ | 折叠状态持久化；送入框图联动可用 |
| **6 工具链安装** | ✅ | Windows 历史：MSYS2 @ `G:\msys64`（UCRT64，TUNA 镜像），Icarus 13.0 与 Verilator 5.050 已验证。Ubuntu 接力：Icarus 11.0（`/usr/bin/iverilog`）与 QuestaSim 2024.1（`/opt/questasim/questasim`）已探测并端到端验证；Verilator 当前未安装 |
| 6b Icarus/Verilator 接入 | ✅ | `core/sim.ts` 扩展为跨平台命令规划与输出解析（纯 TS 不 spawn）；`vite/sim-runner.ts` 在 Windows 用 MSYS2 登录 shell、Ubuntu 用 `/bin/bash -c`；Icarus Linux 端到端输出 `SMOKE PASS dout=6`；Verilator Linux 命令规划已保留，待安装二进制后即可启用；进度条“▶ 实跑”直接生成 SimReport；SpecLens 候选“实跑筛选”为真实编译语法检查 |
| 6a QuestaSim（可选 → 当前默认） | ✅ | 新增 `QuestaBackend`：`vlib` 建库，按扩展名自动分发 `vlog -sv` / `vcom -2008`，再以 `vsim -c -do "run -all; quit -f"` 批处理运行；配置项新增 `questaHome`；`timer.vhd` 增加 `component prescaler` 黑盒声明，VHDL parser 修正 `end component;` 被误当作 architecture 结束的问题；Ubuntu 默认后端切换为 QuestaSim，合法/非法候选及混合 VHDL 编译均已验证 |
| **9 模块内部视图 + 模块详情** | ✅ | ① 新增“内部”显示（工具栏“内部”页签）：以当前模块为根，子 module 与**纯逻辑归纳节点**并列；`core/logicAnalyzer.ts` 提取 assign/always/always_ff/comb/process/并发赋值/声明内联初始化（跳过注释字符串、parameter 常量与模块头），按功能归纳为时钟复位/寄存器组/控制逻辑/数据通路/组合连线五类，逻辑组可展开查看每条语句及原文；**纯逻辑组与每条逻辑统一用平行四边形 polygon 渲染（倾斜 16px），子 module 保持圆角矩形**（2026-09-26 按用户反馈调整，解决 u_fifo 只显示子模块、纯逻辑块形状不明确的问题）；② `core/complexity.ts` 基于行数/端口/实例/逻辑块/嵌套/运算符/TODO 给出粗略复杂度评分与低/中/高分级；③ `core/describe.ts` 生成模块功能描述、时钟域行、复杂度行（标注“粗略”，后续可由 DSH 当前模型增强，不另配模型）；④ 每个 module 节点新增 **ⓘ 详情按钮**，点击在图区右侧展开 `ModuleDetailPanel`：功能描述、时钟域信息（含确定性）、功能复杂度计数、内部逻辑逐条查看。82 项冒烟测试与生产构建通过，Ubuntu/Windows 行为一致 |
| 6c DSH bundle | ✅ | **2026-09-29 完成插件化并嵌入当前 DSH web profile。** 产物为独立 npm 包 `rtlcockpit-plugin/`：`lib/index.js`（Cordis 宿主端，同源挂 `/rtlcockpit/` 静态站点与 `/api/rtlcockpit/*` 运行 API：vibe/sim/fs/workspace）、`lib/client.js`（Shadow DOM 浮动启动按钮）、`static/`（base=/rtlcockpit/ 的生产构建）、`sample-rtl/`。一键脚本 `rtlcockpit/scripts/build-plugin.sh`。模型仍不自配端点：spawn `dsh --profile rtl`，rtl profile patch 已与 web 同步为 ark-agent-plan-cn/doubao-seed-evolving；health 优先读 rtl profile 的显式模型。前端修复：探测失败自动退避重试（12 次，0.8–12s）+ 离线状态灯点击手动重连，杜绝一次瞬断锁死"离线演示"。95 项冒烟测试通过；示例工程与 /tmp 用户工程的对话/仿真/写回磁盘均端到端验证 |
| 6d LLM 接入 | 🔜 | 模型环境已具备；统一原则已确认：**Vibe Coding 与吐槽 LLM 都只走 DSH 当前配置的模型（ctx.llm），RTLCockpit 永不另配模型端点**。剩余：模型侦测展示、`llm_json`、SpecLens LLM、LLM 吐槽与总量建议 |
| **7 Vibe Coding 对话区** | ✅ | 编辑器下方新增对话面板：消息流（文本/RTL 代码块分段渲染）、快捷提问、Enter 发送、流式输出、按工程持久化；代码块支持复制 / 替换当前文件 / 追加到文件，AI 建议一键写回 Monaco；高度可拖动、可折叠为一行；配置页新增 H 区。独立 Web 形态自动降级为离线演示（不产生外部请求），DSH 形态经宿主桥接使用 DSH 当前模型。纯 TS/React，Ubuntu 为主、Windows 同步兼容 |
| **8 文件结构树** | ✅ | 最左侧（Vibe Coding 左边）新增通高文件树列：`core/fileTree.ts`（路径列表→目录树、目录在前排序、RTL 扩展名过滤、生成目录排除、遍历）；Vite 中间件 `GET /api/workspace/tree` 扫描真实目录；`FileExplorer` 组件支持目录展开/折叠（状态按工程持久化、首次默认全展开）、仅 RTL/全部文件切换、全折叠、点击文件打开到 Monaco（未加载文件按需读入）；列宽可拖动（140–420px）、可折叠为 28px 窄条。主分隔条比例改为基于文件树右侧区域计算。纯 TS/React，Ubuntu 为主、Windows 同步兼容；生产预览无中间件时自动回退 manifest 扁平列表 |

**2026-09-26 Ubuntu 接力验证记录**：
- 环境迁移：从 Windows 复制来的 `node_modules/` 含 Win32 原生包且可执行位丢失；已通过干净的 `npm ci` 安装 Linux 依赖并恢复工具链。
- `npm run test:smoke`：82 项断言全部通过（覆盖 Linux Icarus/Verilator 规划、QuestaSim vlog/vcom/vsim、混合语言、缺顶层保护、报告桥接、左侧页签兜底、Vibe Coding 流式输出、文件树构建/过滤/排序/遍历，以及模块内部逻辑提取/功能分类/敏感表/复杂度/功能描述 13 项检查）。
- `npm run build`：TypeScript 检查与生产构建通过；仅保留 Monaco 主 chunk 偏大的既有提示。
- QuestaSim 端到端：`POST /api/sim/run` 返回 `ok=true`，编译/运行退出码均为 0，耗时约 5.1s，输出 `# SMOKE PASS dout=6`，解析为 1/1 通过。
- Icarus 端到端：`POST /api/sim/run` 返回 `ok=true`，编译/运行退出码均为 0，耗时约 0.15s，输出 `SMOKE PASS dout=6`，解析为 1/1 通过。
- SpecLens 候选筛选：合法候选经 QuestaSim `vlog` 编译通过（0 errors）；非法候选退出码 2，准确定位 `candidate_bad.v(2): near "is": syntax error`。
- 混合 VHDL：在源文件列表加入 `timer.vhd` 后，QuestaSim 的 `vlog` 与 `vcom` 均 0 errors，运行仍输出 `# SMOKE PASS dout=6`。
- 左侧页签联动缺陷：根因是点击文件/模块页签仅切换了 Monaco model，没有把新文件光标位置同步给 App，导致 `current` 仍引用旧文件；现已在 model 切换后主动 `onCursor(activeFile, line)`，并在 App 中以 activeFile 为优先上下文。
- 吐槽区布局调整：用户反馈顶部通栏浪费地方；弹幕区已移入右侧列上部（右上方），状态栏下方整行释放给编辑器与框图；展开历史时面板在右侧列内伸缩（max-height 40vh），不产生页面级遮挡。
- dev 服务器：`http://127.0.0.1:5173/` 已启动并完成上述接口验证。

**2026-09-25 Windows 历史验证记录**：`npm run test:smoke` 40 项断言全部通过（含 6b 后端规划/解析 16 项）；
`npm run build` 生产构建通过；dev 服务器 `http://localhost:5173` 可访问。
6b 端到端：`POST /api/sim/run` 实测 Icarus 与 Verilator 均返回 `SMOKE PASS dout=6`、1/1 通过；
inline 候选筛选实测：合法候选编译通过、语法错误候选准确定位 `cand.v:1: syntax error`。

**工具链验证记录（2026-09-25）**：
- 调用配方：从 git-bash 须用登录 shell —— `G:\msys64\usr\bin\bash.exe -lc 'export PATH=/ucrt64/bin:$PATH && cd <dir> && ...'`（登录 shell 重置 cwd 需显式 cd；非登录 shell 会继承 git-bash PATH 导致错解析 Git 的工具）。
- Icarus：`iverilog -g2012` 编译 + `vvp` 运行 `sim/tb_smoke.sv`，输出 `SMOKE PASS dout=6`。
- Verilator：`--binary --timing` 全流程通过并输出 `SMOKE PASS dout=6`。
  **注意：必须加 `-CFLAGS -O2`** —— MSYS2 gcc 16.2.0-4 在 `-Os`（Verilator 默认）下有 codegen bug，会对 std::string 移动构造发出库中不存在的 C4 clone 符号导致链接失败；`-O2` 正常。脚本见 `G:\tools\rebuild-vobj.sh` / `G:\tools\run-verilator-smoke.sh`。

**工具链验证记录（2026-09-26 Ubuntu）**：
- Node/npm：Node v24.13.1、npm 11.8.0。
- Icarus：`iverilog-V` 显示 11.0；`/api/sim/run` 自动执行 `iverilog -g2012` + `vvp`。
- QuestaSim：`vsim -version` 显示 2024.1；license 变量为 `LM_LICENSE_FILE=27000@yeshi-B650M`；`/api/sim/run` 自动执行 `vlib`、`vlog -sv`、`vsim -c`。
- Verilator：当前 `command -v verilator` 无结果；core 中的 Linux Verilator 规划保留，安装后无需改接口。

---

# 2026-09-29 实施记录（DSH 插件化 + 解析器修缺陷 + 视图重构）

> 本次会话在 **Ubuntu + DSH 0.1.7-rc.2** 环境完成：环境打通 → 插件化落地 →
> 用真实工程（`FFN/rtl_prj_0929_morning`，65 个 RTL 文件）驱动，连续修掉多个解析缺陷 →
> 框图视图体系重构。冒烟测试从 **95 项增长到 215 项**，全部通过。

## A. 环境与插件化（阶段 6c 完成）

| 项 | 状态 | 说明 |
| -- | ---- | ---- |
| A1 `rtl` profile 建立 | ✅ | `dsh --profile rtl --from-default-profile headless`；`dsh plugin --profile rtl add @volcengine/ark-plan-api`；并用 `~/.dsh/profiles/rtl/cordis.patch.yml` 把 `agent-default-model` **同步为与 web profile 相同的 ark-agent-plan-cn/doubao-seed-evolving**（原先 rtl 落在 deepseek-flash，造成“RTLCockpit 用的是另一个模型”） |
| A2 免 root 安装 Icarus | ✅ | `apt-get download iverilog` + `dpkg-deb -x` 到 `~/.local/iverilog`；**必须补软链 `usr/x86_64-linux-gnu → lib/x86_64-linux-gnu`**（Icarus 按可执行文件相对路径找 ivl 库），PATH 加入 `~/.local/iverilog/usr/bin`；实测 `SMOKE PASS dout=6` |
| A3 插件包 `rtlcockpit-plugin/` | ✅ | `lib/index.js` = Cordis 宿主端（`inject: ['webServer']`，register `prefix /rtlcockpit` 与 `prefix /api/rtlcockpit`，内含静态站点 + vibe/sim/fs/workspace 四组 API，esbuild 打包为自包含 ESM）；`lib/client.js` = ModuleLoader 格式的 Shadow DOM 浮动启动按钮；`static/`、`sample-rtl/`、`cordis.patch.yml`（`insert: [{id: rtlcockpit, name: rtlcockpit}]`） |
| A4 一键组装脚本 | ✅ | `rtlcockpit/scripts/build-plugin.sh`：`build:plugin`（`RTL_BASE=/rtlcockpit/`）+ esbuild 打宿主端 + 复制 client/static/sample-rtl（tar 排除生成目录） |
| A5 装入并验证 | ✅ | `dsh plugin --profile web add <绝对路径>`（link 方式）→ 重启 `dsh web` → `GET /rtlcockpit/` 200；`GET /api/rtlcockpit/vibe/health` 返回 ark/doubao-seed-evolving；`POST /api/rtlcockpit/vibe/chat` 真实回答；`POST /api/rtlcockpit/sim/run` 返回 `SMOKE PASS dout=6` 1/1；fs/tree、fs/file（读+写回）、workspace/tree 全部通过 |

**本轮修掉的插件相关缺陷**：
1. **前端 API 前缀拼错**：`API_BASE` 为 `/api/rtlcockpit` 时调用方又拼了 `/api/...`，实际请求
   `/api/rtlcockpit/api/vibe/health` → 404 → Vibe Coding 永久降级“离线演示”。
   现规则：dev 用 `/api`、插件用 `/api/rtlcockpit`，调用方只拼 `/vibe/health` 这类后缀。
2. **宿主端路径解析双重拼接**：相对 `projectRoot=sample-rtl` 被解析成 `sample-rtl/sample-rtl`；
   现统一 `resolveTarget()`（绝对路径原样，相对路径以包内示例工程为基准并剥掉前导 `sample-rtl/`）。
3. **模型信息读取**：health 改为**优先读 rtl profile 的 `cordis.patch.yml` 显式配置**，
   再回退 settings；避免显示成旧模型的 `settings.yaml.imported`。
4. **探测只做一次**：`chatProvider` 改为离线时自动退避重试 12 次（0.8→12s）+ 状态灯可点击立即重连。

## B. 解析器缺陷修复（由真实工程暴露）

| # | 现象 | 根因 | 修复 |
| - | ---- | ---- | ---- |
| B1 | `tc_ref_design_top` 里 generate 内的 `tc_quad` **不进框图** | 实例前导边界只允许 `; : }`，而 `begin : label` 之后是标签名 | 新增 `atStatementStart()`：额外允许结构关键字（begin/end/else/…）、`begin : 标签`、`)`（无 begin 的生成块）。实测该工程 **235 个实例**，并救回 `if (cond) MOD u();` 这类写法 |
| B2 | 两个 `i_matrix_mult_fp` “悬在框外” | 同名实例共用同一 pathId（`父/实例名`），全工程 **140 组重复**，`nodeByPath` 只有 848/1272 个节点、`parentOf`/展开集合串味 | pathId 去重：唯一名保持原样，撞名追加 `~2`、`~3`；修复后重复 0 组、nodeByPath 1272 |
| B3 | `tc_quad` 的“内部逻辑”**一条都没有** | `findSemicolon` 不识别 SystemVerilog 属性 `(* keep = "true" *)`，`(*`/`*)` 被当括号 → 深度变负 → 后续 `;` 永不匹配 → 整模块逻辑提取失效 | 新增 `skipNonCode()` 统一跳过行注释/块注释/字符串/SV 属性；`findSemicolon`、`matchBlock`、语句起始扫描全部改用它。实测 11 个含属性的文件 / 14 个模块，**修复后共提取 396 条逻辑**（此前全为 0），全工程逻辑条目达 895 条 |
| B4 | `swiglu` 系列输出赋值识别不到驱动源 | `lhsBefore` 把索引位选 `+:` 的冒号当语句分隔符 | 重写 `lhsBefore`：括号内不算分隔、`+:`/`-:` 跳过，逐字符带深度扫描 |
| B5 | generate 块内的 assign 全部丢失 | “文本里出现实例名就跳过整块”的优化过于激进（generate 块常同时含实例化与 assign） | 只跳过**本身就是实例化**的语句（`isInstanceUnit()`：句首不是 assign/always/initialize/generate/for/if/case/begin 才可能是实例化） |
| B6 | 复位域里出现 `tc_ost_burst` | `classifySignal` 复位匹配用了裸子串 `rst`，`burst`/`first`/`worst` 都中招 | 改为**按段匹配** `n?(rst|reset|arst|areset|srst|sreset)[nbi]*`；时钟侧保持子串匹配（保住 `aclk`/`wrclk` 这类名字） |

## C. 框图视图体系重构（4 视图）

| 项 | 状态 | 说明 |
| -- | ---- | ---- |
| C1 取消“跟随”模式，“全览”改名 **代码框架** | ✅ | 跟随模式的隐式展开逻辑全部删除，统一为“点开节点才展开”；光标高亮/找到我保留 |
| C2 **信号流向**视图（多轮演进） | ✅ | 见下方 C2 详述 |
| C3 **时钟树 / 复位树**视图 | ✅ | 层次边按域着色（粗虚线）+ 节点描边同色 + 非域边淡化；顶部图例列域与实例数，**点击信号名联动**：该域节点边框变域色并套**同色脉冲光环**（`stroke-opacity/width` 动画），走线加粗点亮，其余淡出（节点 0.22 / 连线 0.16）；再点取消，另有「清除高亮」 |
| C4 多时钟域支持 | ✅ | `DomainInfo` 增加 `clockIds/resetIds`（全部域）与 `clockPorts/resetPorts`（端口名→域 id）；`tc_quad` 这类同时吃 3 个时钟的实例，选任一都能高亮；图例按“涉及的域”计数（上限 24，选中项保底显示）；节点角标 `◔ a/b+1`；`computeDomainEdges` 每个域各出一条边 |
| C5 纯逻辑组参与域联动 | ✅ | 逻辑组/条目按**敏感表**（posedge/rising_edge）经端口→域映射判定所属时钟，无敏感表则继承所在模块实例的域；平行四边形节点也用同形状光环 |
| C6 generate 结构可见 | ✅ | 解析层给每个实例记录 `generatePath`（标签/类型 for/if/case/block、循环边界原文、由 `parameter` 默认值换算的组数）；框图新增紫色虚线**堆叠组框**（标题=标签，副标题=`generate for ×4 组 · 1 条实例化`），默认展开、可折叠；详情面板新增「generate 结构」清单。实测该工程 235 实例中 **103 个在 generate 内**，41 个可算出确切组数 |
| C7 信号弹窗（详情 ⓘ → 点信号） | ✅ | ① 命中行铺琥珀底 + 左侧色条，信号名整词 `<mark>` 高亮（`splitBySignal()` 整词切分）；② 双窗并排：左=相关语句、右=该信号本模块流向图，任一 `✕`/遮罩/`Esc` 同时关闭；③ 左窗纵向滚动条常驻 + **横向滚动条独立固定在弹窗底部**（与内容双向同步），长行背景跟随最宽行；④ **可编辑**：`✏️ 编辑` → 等宽文本域改代码/加注释 → `保存`(Ctrl+S) 按**原文位置精确替换**写回（保留空行缩进，`locateStatement()` + `applyStatementEdits()`），真实工程直接落盘；示例工程只读时置灰 |
| C8 弹幕区默认行数 5→4→3 | ✅ | 配置版本 `1.5.2`，**链式迁移**（只迁沿用旧默认值的配置，用户手改值不覆盖） |
| C9 UI 细节 | ✅ | 「返回 DSH」按钮移到窗口**右下角**；弹幕区缩短；信号弹窗放大（标称 ×2.5，受视口兜底） |

### C2 详述：信号流向视图的三轮演进

1. **第一版（模块内数据流）**：`analyzeModuleConnections()` 依据子模块端口方向判定收发，
   得到“实例输出 → 实例输入”的数据连接；用 `layoutFlowGraph()` 做**最长路径分层**，
   DFS 找**回流边**并把目标节点**复制一份**放到右侧一层（保证所有箭头自左向右），
   层数过多时**蛇形折返**（奇数行反向）。
2. **第二版（信号全链路）**：新增 `core/signalChain.ts` 的 `traceSignalChain()`，
   以「(作用域实例, 信号名)」为单位做双向 BFS：跨模块经实例 `portConnections` 反查，
   同模块内经信号→信号推导（**只接受该模块真正声明过的信号**，否则 `localparam`/
   `endcase`/循环变量都会变成节点）。深度按**跨模块层级**计，同层逻辑跳不消耗层级；
   `pruneChain()` 支持按作用域裁剪，被折叠的内部节点两侧自动补直达边。
3. **第三版（三条规矩 + 容器）**：
   - 未选模块 → 画布空白；选定模块 → 只显示该模块、不画走线；
   - 选定信号 → 起点模块自动展开显示本信号走向；**信号清单只保留该信号**；
   - 模块框左右出现 `←`/`→` 按钮，逐级引出上下游模块（按钮 tooltip 标注个数）；
   - **框 = 模块容器，线上文字 = 信号名**（取父作用域那根网名，标签居中在两框之间）；
   - 容器右上角 `+`/`−` 展开内部逻辑：**框会长大变高**，内部逻辑按链路顺序逐行画在框内，
     并按类型画成门级符号（`classifyLogic()`：mux 梯形 / & D 形 / ≥1 盾形 / 1 三角+圈 /
     =1 带弧 / REG / 其余平行四边形）；布局支持**可变高度**，同列其它节点自动让位（实测 0 重叠）；
   - 左下角 `🔗「xx」全链路`：一键引出该信号流经的所有模块 + 自适应。

## D. 本次会话验收

- `npm run test:smoke`：**215 项断言全部通过**（会话开始 95 项），新增覆盖：
  信号流向（20）、语句编辑与写回（12）、配置迁移（7）、generate 实例（6）、
  同名实例 pathId（9）、generate 结构（10）、实例间连接（7）、SV 属性（5）、
  流向图分层与回流（9）、信号全链路（16，含宏观折叠/按作用域展开/逻辑分类）。
- `npx tsc --noEmit` 与 `./scripts/build-plugin.sh`（含生产构建）每次改动后均通过。
- 真机端到端：插件路由 + 真实模型对话 + Icarus 仿真 + 用户工程读写全部验证；
  真实工程（65 文件 / 235 实例 / 895 条逻辑 / 10 个时钟域）解析与视图渲染逐项核对。

## E. 遗留与下一步

- **6d LLM 深入**：模型侦测展示、SpecLens LLM、LLM 吐槽与总量建议（模型环境已就绪）。
- 信号流向可继续细化：按信号名过滤连线、只显示选中节点的上下游、时钟 MUX/gating 的域推导、
  循环变量（`integer i`）在微观视图中的噪声过滤。
- Verilator 未安装（Linux 侧命令规划已保留，装好即可启用）。
- 详见 `RTLCockpit 开发交接与架构说明 v1.md`（本次新增，用于跨机器接续）。

---

# 2026-09-29 补记（模块边界缺陷修复：信号弹窗空白）

> 触发：用户反馈「代码框架 → `ffn_dma_desc_bram` 的 ℹ → 详情里点信号 `nap_error_valid`，
> 既没有流向图也没有相关语句」。排查确认为**单文件多模块**场景下的模块边界缺陷，
> 共 3 处，全部修复；冒烟测试 **215 → 230 项**（新增 15 项），`tsc --noEmit` 与
> `build-plugin.sh` 通过。

## 复现与定位

- `ffn_dma_desc_bram`/`nap_error_valid` 本身是**单模块文件**，用真实工程
  （`FFN/rtl_prj_0929_morning/rtl_prj/rtl`，65 文件）逐级打点后确认：当前代码
  能给出 2 条相关语句 + 1 个来源（`i_axi_master.o_error_valid`），属正常。
- 但同一套代码在**一个文件含多个 module** 时确有问题，且症状与反馈一致：
  真实工程 `acx_fp_create_block/acx_fp_create_block.sv` 一个文件含 **4 个 module**，
  模块 `ACX_FP_CREATE_BLOCK` 的信号清单里混入了 `ACX_PIPELINE` 的内部信号
  （如 `d`/`w`）；点这些“外来”信号时，**两个弹窗都是空的**。
- 全工程扫描：修复前这类「左右窗皆空」的信号 **67 个**，修复后 **0 个**。

## 修掉的 3 处缺陷

| # | 现象 | 根因 | 修复 |
| - | ---- | ---- | ---- |
| M1 | 第 2+ 个模块的模块体根本没被扫到；「相关语句」里最多 **210/224 条越界**到别的模块 | `findBodyStart()` 取**全文第一个** `module` 关键字，不区分目标模块 | 改为从 `mod.lineRange[0]` 起按 `module <模块名>` 定位（宏名兜底、VHDL 按 `architecture … of <实体>` 匹配） |
| M2 | 信号清单跨模块泄漏（`ACX_FP_CREATE_BLOCK` 列出 `ACX_PIPELINE` 的 `d`/`w`）→ 点开**两窗皆空** | 声明扫描用 `clean.slice(bodyStart)` **切到文件末尾**，同文件后续模块的声明全部混入 | 新增 `moduleBody()` / `moduleEndOffset()`，把声明扫描、语句切片、写回定位统一裁到**本模块边界**（行范围与 `endmodule` 取较小值，双保险） |
| M3 | `endmodule` 处吐出 1 字符伪语句，随后从关键字中间继续扫，把后续模块**吞成一条“语句”** | 语句切片的硬停关键字未区分「设计单元终止」与「顶层可续块结束」 | `END_KEYWORDS`（`endmodule` 等，终止切片）与 `RESUMABLE_END_KEYWORDS`（`endgenerate`/`endfunction`/`endtask`，只结束当前语句后继续）分开处理；起点即结束关键字时不再产生伪语句 |

## 本轮验收

- `npm run test:smoke`：**230 项全部通过**，新增 15 项 `moduleScopeChecks`：
  信号清单不跨模块泄漏、摘选落在本模块行范围、`endgenerate` 之后语句仍在、
  切片无 `endmodule` 伪语句、`locateStatement` 在目标模块内正确定位。
- 真实工程回归：一文件 4 模块的 `acx_fp_create_block.sv` 各模块 `findBodyStart`
  分别落在 L71 / L267 / L330 / L542（修复前全部是 L71）；各模块 snippet 越界条数
  **118/92/11 → 0/0/0**；`ffn_dma_desc_bram` 的 `nap_error_valid` 行为不变（2 条语句 + 1 个来源）。
- 写回安全（红线 7）：全工程 **7720 条摘选，`locateStatement` 无法定位 0 条**。
- 已 `./scripts/build-plugin.sh` 重新打包，构建产物 `index-Bt3XPnNu.js` 由 DSH（3080）同源提供。
  宿主端未改动 → 前端**刷新浏览器（Ctrl+F5）**即可生效。

## 追加（同日）：信号双窗“点了没反应”的真实根因（CSS 塌陷）

> 用户反馈「任何信号点击都不弹出两个窗口，且无任何报错」。**结论：与数据、点击、缓存全都无关，
> 是一条 CSS 塌陷 bug 在窄屏分支下把弹窗压成 14px 缝隙。**

**复现与定位**（用 Playwright + Chromium 驱动**线上真实页面**，viewport 810×400 ≈ 用户 140% 缩放）：

| 视口 | `.signal-duo` | 左窗 | 右窗 | 结果 |
| ---- | ------------- | ---- | ---- | ---- |
| 1440×900（宽屏分支） | 1411×864 | 864px 高 | 864px 高 | ✅ 正常 |
| **810×400（`max-width:1280px` 分支）** | 778×**14** | **0px 高** | **0px 高** | ❌ 只剩 flex `gap` 的 14px 缝隙 |

**根因**：窄屏媒体查询把 `.signal-duo` 改成 `flex-direction: column`，而基础规则里的
`flex: 1 1 0`（`.signal-duo > .signal-popup-code/-flow`）在**列方向**上意味着 `flex-basis: 0`
作用于**高度**；按 flex 规范 **flex-basis 会压过 `height` 声明**，于是两个窗口高度算成 0，
`.signal-popup` 的 `overflow: hidden` 再把内容裁光 → 整个弹窗不可见，且**不产生任何报错**。
宽屏（行方向）下 flex-basis 作用于宽度，所以一直正常 —— 这就是它长期没被发现的原因。

**修复**（`src/ui/styles.css`，窄屏分支）：

```css
.signal-duo > .signal-popup {
  flex: 0 0 auto;                       /* 关键：不伸缩，高度交给 height */
  height: min(1300px, 62vh); min-width: 0; max-width: none;
}
```

### 后续（同日，按用户要求）：双窗改为**始终左右并排**

用户反馈「两个窗口是上下关系，能调整成左右关系么」。据此**删除列布局分支**（也就顺带彻底移除了
上面那个 `flex-basis` 塌陷的触发条件），改为单一无断点的「右窗优先」分配：

```css
.signal-duo { display: flex; flex-direction: row; align-items: stretch; gap: 14px; }
.signal-duo > .signal-popup { height: min(1800px, 96vh); }        /* 两窗等高 */
.signal-duo > .signal-popup-code { flex: 1 1 0; min-width: 170px; max-width: 1650px; }
.signal-duo > .signal-popup-flow {
  flex: 0 1 auto; width: min(62%, 780px);
  min-width: min(340px, 48vw); max-width: 780px;                  /* 下限跟随视口，极窄屏不撑出视野 */
}
```

**为什么右窗优先**：右窗的流向图是 SVG，会随容器宽度**等比缩放**（越窄文字越小越糊）；
左窗是固定字号的代码，窄了只是多横向滚动（底部常驻横条正是为此设计）。故右窗给 62%（上限 780px），
左窗吃掉剩余宽度。旧的双分支在 1280/1281 之间有跳变（右窗 778 → 391），统一后曲线单调。

真实 Chromium 实测（逐视口点开信号 chip 后测量，`并排=Y` 全部成立）：

| 视口 | 左窗 | 右窗 | 流向图缩放 |
| ---- | ---- | ---- | ---------- |
| 810×400（用户 140% 缩放等效） | 288×384 | 492×384 | 0.76 |
| 1024×768 | 367×737 | 622×737 | 0.97 |
| 1280×800 / 1281×800 | 463×768 | 778×768 | 1.23 |
| 1440×900 | 617×864 | 780×864 | 1.23 |
| 1920×1080 | 639×1037 | 780×1037 | 1.23 |
| 700×300 | 247×288 | 425×288 | 0.65 |
| 520×320（极窄） | 180×307 | 316×307 | 0.48 |

**验收（塌陷修复当时用的是上下堆叠布局，逐视口测量均可见）**：

| 视口 | 左窗 | 右窗 | 结果 |
| ---- | ---- | ---- | ---- |
| 810×400 | 778×248 | 778×248 | ✅ 可见（叠加） |
| 1024×768 | 900×476 | 900×476 | ✅ |
| 1280×800 | 900×496 | 900×496 | ✅ |
| 1281×800（宽屏边界） | 850×768 | 391×768 | ✅ 并排 |
| 1440×900 / 1920×1080 | 850×864 / 850×1037 | 547×864 / 596×1037 | ✅ |
| 800×300 / 700×250（极端矮窗） | 768×186 / 672×155 | 同左 | ✅ |

> 注：此表的上下堆叠尺寸只代表「塌陷已修复」这一步；随后已按用户要求改为**始终左右并排**，
> 最终尺寸见上方「双窗改为始终左右并排」小节。

### 本轮同时做的加固（保留，非根因）

| 项 | 说明 |
| -- | ---- |
| 双窗挂 `createPortal`→`document.body` | `.module-detail-panel` 带 `animation: detail-in`（含 `transform`），会给 `position: fixed` 造包含块；挂到 body 后弹窗不再受抽屉/图区容器影响 |
| `emptySignalFlow()` 兜底 + `try/catch` | 点击一律弹窗，右窗最多退化为“未识别到来源/去向”，杜绝静默失败 |
| 端口声明兜底摘选 | 只在模块头端口表出现的信号（如 `fpga_rst_l`）左窗给出端口声明行，不再是空白 |
| 构建号注入 | 标签页标题 = `RTLCockpit · <构建号>`，控制台首行同样打印，一眼判断页面是否已刷新 |

**验收**：`npm run test:smoke` **237 项全部通过**；`npx tsc --noEmit` 通过。
本次产物（塌陷修复）`index-BTX37ROj.js` / `index-CdBdg0EK.css`；
改为左右并排后产物 `index-DXeWOHDF.js` / `index-6-CXIk7b.css`。

> 教训（写进交接文档）：**涉及弹窗/抽屉可见性的问题，必须用真实浏览器（含窄视口）验证**。
> jsdom 没有排版引擎，`getBoundingClientRect()` 全为 0，能证明“DOM 里有”，但**证明不了「看得见」**。
> 本次正是「DOM 里在、命中测试也在最顶层，但实际高度为 0」这种只有真实浏览器才暴露的失败。
