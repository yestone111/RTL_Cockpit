# RTLCockpit 开发交接与架构说明 v1

> 版本：v1 ｜ 日期：2026-09-29
> 用途：**换一台电脑/换一个人接续开发**时的唯一入口文档。
> 配套文档：`RTLCockpit 产品手册.md`（功能与使用方法）、
> `RTLCockpit 实施工作计划 v1.5.md`（设计与实施记录）、
> **`RTLCockpit P1 设计稿 v1.md`（下一步：进程内模型调用与 `rtl` profile 退役，待评审）**。
> 
> 这三份文档回答“是什么/做了什么/接下来怎么做”；本文回答 **“代码长什么样、怎么改、有什么坑”**。

---

## 1. 30 秒上手

```bash
# ① 依赖
cd ~/work/fpga_work_plant/rtlcockpit && npm install

# ② 前置：DSH 里必须存在 rtl profile 且模型与主 profile 一致（见产品手册 §3.2）
dsh --profile rtl "1+1=?"          # 能回答即可

# ③ 改代码 → 跑回归门禁 → 构建 → 装插件
bash ../regression/run-all.sh      # P0 门禁：类型+237 断言+红线+核心回归+真实浏览器 UI+插件 HTTP
#   也可只跑单项：npm run test:ui（真实浏览器可见性回归）
./scripts/build-plugin.sh          # 生产构建 + 打包插件到 ../rtlcockpit-plugin
dsh plugin --profile web add ~/work/fpga_work_plant/rtlcockpit-plugin   # 首次
# 纯前端改动：浏览器 Ctrl+F5；改了 plugin-host/entry.ts：重启 dsh web
```

> **回归测试纪律（2026-09-29 起强制执行，见 `regression/README.md`）**：
> 任何改动交付前 `run-all.sh` 必须全 PASS；**新功能必须**在 `regression/回归清单.md` 加条目、
> 补自动检查、并在 `regression/测试记录.md` 追加记录（含标签页标题里的构建号）。
> 修掉一次回退后，必须在 `回归清单.md` §5 登记，并补一道**能抓住它**的自动检查。
> 发版前用 `RTL_REG_STRICT=1 bash ../regression/run-all.sh`（SKIP 也算失败）。

判定表（**最容易搞错的一点**）：

| 改动位置                                          | 生效方式                                  |
| --------------------------------------------- | ------------------------------------- |
| `src/**`（core/ui）、`src/ui/styles.css`         | `build-plugin.sh` → **刷新浏览器 Ctrl+F5** |
| `plugin-host/entry.ts`（宿主端）、`package.json` 依赖 | `build-plugin.sh` → **重启 `dsh web`**  |
| `plugin-host/client.js`（注入端）                  | 重新打包 → 重启 `dsh web`（client 由宿主注入页面）   |
| `.dsh/profiles/*/cordis.patch.yml`            | 重启 `dsh web`                          |
| 独立形态调试                                        | `npm run dev`（5173），改动 HMR 即时生效       |
| 改 `vite/**`、`plugin-host/**`                     | `npm run check:host`（**单独一套 tsconfig**；宿主端改动还要重启 `dsh web`） |

---

## 2. 目录与产物

```
fpga_work_plant/
├── RTLCockpit_doc/                     # 全部文档（本文在此）
├── regression/                         # 回归测试体系（2026-09-29 建立，见其 README.md）
│   ├── 回归清单.md                      # 应该回归测试的全部项目 + 改动→必跑映射 + 红线
│   ├── 测试记录.md                      # 测试记录（每次改动必须追加，含构建号）
│   ├── baseline.json                   # 真实工程统计量/摘要哈希/断言数下限
│   ├── run-all.sh                      # 一键 P0 门禁（PASS/FAIL/SKIP）
│   ├── invariants.sh                   # 红线静态检查
│   ├── core-regression.ts              # 真实工程核心回归（R1 防线）
│   ├── ui-regression.cjs               # 真实浏览器 UI 回归（R2 防线）
│   ├── api-regression.sh               # 插件形态 HTTP 端到端
│   └── .tools/ artifacts/              # 浏览器工具(~285MB，可删) / 运行产物
├── rtlcockpit/                         # 应用源码（开发在这里改）
│   ├── src/core/**                     # 纯 TS：解析/分析/度量，零 UI / 零宿主依赖
│   │                                   #   modelInfo.ts（模型来源与漂移判定）、tokens.ts（令牌粗估）
│   ├── src/ui/**                       # React + Monaco + D3
│   ├── vite/                           # 开发期中间件（dev server 用）
│   ├── plugin-host/entry.ts            # DSH 宿主端（生产 API，esbuild 打包）
│   ├── plugin-host/client.js           # DSH 注入端（浮动启动按钮）
│   ├── tsconfig.json                   # 前端（src）类型检查
│   ├── tsconfig.node.json              # 宿主/中间件（vite + plugin-host）类型检查 ← 2026-09-30 新增
│   ├── scripts/smoke-test.ts           # 271 项冒烟断言（P0 门禁的第 2 项）
│   ├── scripts/build-plugin.sh         # 一键组装插件
│   └── public/sample-rtl/              # 只读示例工程（测试与演示共用）
└── rtlcockpit-plugin/                  # 插件产物（build-plugin.sh 生成，勿手改）
    ├── lib/index.js  lib/client.js
    ├── static/                         # = 前端 dist（base=/rtlcockpit/）
    ├── sample-rtl/                     # 宿主端示例工程副本
    └── cordis.patch.yml  package.json
```

**两套运行形态共用同一份 `src/core`**：

- dev 形态：浏览器 → Vite 中间件（`vite/fs-api.ts`、`workspace-api.ts`、`sim-runner.ts`、`vibe-api.ts`）
- 插件形态：浏览器 → DSH 宿主 `plugin-host/entry.ts`（同样的四个 API，挂在 `/api/rtlcockpit/*`）

> 因此 **新增 API 必须两边都加**（或至少保证 dev 能跑、插件能跑）。
> 前端通过 `src/core/apiBase.ts` 的 `API_BASE` 适配前缀：dev=`/api`，插件=`/api/rtlcockpit`，
> 调用方只写后缀（`${API_BASE}/vibe/health`）。

---

## 3. 代码地图（按数据流）

```
文件内容 files: Record<file, source>
        │
        ├─ parser/verilog.ts / vhdl.ts ──► ModuleInfo[]（端口、实例、端口连接、generatePath）
        │
        ├─ project.ts ──► Project{ moduleIndex, roots(实例树), nodeByPath, parentOf }
        │                   · pathId 去重（同名实例加 ~2）
        │                   · 递归截断 recursive / 黑盒 blackbox
        │
        ├─ clock.ts ──► Map<pathId, DomainInfo>
        │                   · clockId/clockIds、resetId/resetIds、clockPorts/resetPorts
        │                   · classifySignal() 信号名分类
        │
        ├─ logicAnalyzer.ts ──► 每模块纯逻辑条目 + 五类分组（寄存器组/控制逻辑/…）
        ├─ complexity.ts / describe.ts ──► 复杂度评分、功能描述
        ├─ signalIndex.ts ──► 信号清单 + 相关语句 + splitBySignal/locateStatement/applyStatementEdits
        ├─ signalFlow.ts ──► SignalFlow（单信号本模块流向）、ConnectionEdge（实例间连接）、
        │                     layoutFlowGraph（分层+回流副本）、classifyLogic（门级分类）
        └─ signalChain.ts ──► traceSignalChain（跨模块全链路）、pruneChain/scopesWithInternal
        │
        ▼  App.tsx（唯一状态中枢）
   files / project / domains / moduleInsights / expanded / diagramView / detailTarget …
        │
        ▼  DiagramPanel.tsx（4 视图全部在这里）
   · view=structure → displayForest（实例树 + 逻辑组 + generate 组框）
   · view=flow      → flowView（模块容器 / 信号全链路 / 左右引出）
   · view=clock|reset → displayForest + 域着色边 + 图例联动高亮
        │
        ▼  ModuleDetailPanel.tsx（详情抽屉 + 信号双窗：语句/流向）
```

### 3.1 core 关键文件职责

| 文件                                                                                                    | 行数  | 职责                                                          | 改动风险                      |
| ----------------------------------------------------------------------------------------------------- | --- | ----------------------------------------------------------- | ------------------------- |
| `parser/verilog.ts`                                                                                   | 443 | 模块/端口/实例/端口连接/**generatePath**；`atStatementStart()` 决定实例识别  | **高**，动边界要跑 generate 用例   |
| `project.ts`                                                                                          | 134 | 实例树、**pathId 唯一性**、递归截断                                     | **高**，pathId 是展开状态/域/详情的键 |
| `clock.ts`                                                                                            | 248 | 域推导、`classifySignal`、`computeDomainEdges`                   | 中，改分类要跑多时钟用例              |
| `logicAnalyzer.ts`                                                                                    | 365 | 语句切片 + 逻辑分类；`skipNonCode()` 处理注释/字符串/SV 属性                  | 中                         |
| `signalIndex.ts`                                                                                      | 512 | 信号清单、语句摘选、**编辑写回**（`locateStatement`/`applyStatementEdits`）；`findBodyStart`/`moduleBody` **按模块边界**定位 | 中高，写回错误会改坏用户源码            |
| `signalFlow.ts`                                                                                       | 676 | 单信号流向、实例间连接、流向图布局、逻辑类型分类                                    | 中                         |
| `signalChain.ts`                                                                                      | 317 | 跨模块全链路追踪、按作用域裁剪                                             | 中                         |
| `config.ts`                                                                                           | 206 | 配置默认值 + **链式版本迁移**                                          | 改默认值要补迁移与测试               |
| `sim.ts`                                                                                              | 222 | 三种仿真后端的命令规划与输出解析（纯函数，不 spawn）                               | 中                         |
| `chat.ts` / `commentary.ts` / `metrics.ts` / `schedule.ts` / `reports.ts` / `diff.ts` / `fileTree.ts` | —   | 对话核心、吐槽、进度、工期、报告、diff、文件树                                   | 低                         |

### 3.2 UI 关键文件

| 文件                                    | 行数   | 说明                                                                     |
| ------------------------------------- | ---- | ---------------------------------------------------------------------- |
| `ui/App.tsx`                          | 672  | 状态中枢：加载工程、派生 project/domains/insights、布局、各面板接线                         |
| `ui/components/DiagramPanel.tsx`      | 1365 | **四视图全在这里**：`displayForest`（代码框架/时钟/复位）、`flowView`（信号流向）、节点渲染、域联动、蛇形布局 |
| `ui/components/ModuleDetailPanel.tsx` | 476  | 详情抽屉、generate 清单、信号双窗（语句 + 流向）、编辑写回                                    |
| `ui/components/SignalFlowView.tsx`    | 182  | 信号弹窗右窗的流向图（三列 + 清单）                                                    |
| `ui/chatProvider.ts`                  | 93   | 三级回退：宿主桥接 → `/api/.../vibe` → 离线演示（含自动重试）                              |

---

## 4. 必须守住的不变量（红线）

改动时若违反这些，功能会以奇怪的方式坏掉：

1. **pathId 全树唯一**（`project.ts`）。同名实例必须加后缀。破坏后表现：节点“悬在框外”、
   展开状态串味、详情定位错。
2. **流向图所有箭头自左向右**。分层用最长路径，回流边必须**复制目标节点**成副本
   （`layoutFlowGraph`），不允许出现反向箭头。
3. **`core/**` 不得 import React / DOM / DSH 宿主 API**。core 要能直接搬进宿主与测试。
4. **模型端点零配置**：任何地方都不得写死 model/provider/key；只允许
   `dsh --profile rtl`（宿主端 spawn）或 `window.__RTLCOCKPIT_BRIDGE__`。
5. **API 前缀只由 `core/apiBase.ts` 决定**；调用点禁止自己拼 `/api`。
6. **插件形态与 dev 形态的 API 必须等价**（`plugin-host/entry.ts` ↔ `vite/*.ts`）。
7. **写回用户源码前必须能定位**：`locateStatement()` 返回 null 就跳过并提示，绝不盲写。
8. **示例工程 `public/sample-rtl` 只读**（写接口拒绝写入该目录）。
9. **配置默认值变更要走版本迁移**（`CONFIG_VERSION` + `versionLt` 链式），否则老用户配置不生效。

> **已知偏差（登记在案，不算违规但应择机修正）**：
> - 红线 3：`src/core/config.ts` 直接调用了 `localStorage`（配置/UI 状态持久化），严格说 core 不该依赖 DOM。
>   现状：`regression/invariants.sh` 对该文件做了**文件级 allowlist**，因此**新引入的**违规仍会被拦住；
>   后续宜抽出 storage 抽象（注入式），再把该文件移出 allowlist。
>
> 以上红线中的**可自动检查部分**已由 `regression/invariants.sh` 每次门禁执行（当前 9 项全绿）。

---

## 5. 环境状态（本机，供对照）

| 项           | 值                                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------------- |
| OS / 运行时    | Ubuntu；Node v24.x、npm 11.x                                                                          |
| DSH         | 0.1.7-rc.2，`dsh web` 监听 `127.0.0.1:3080`                                                            |
| profile     | `web`（主 UI，已 link 安装 `rtlcockpit` 插件）；`rtl`（模型调用专用）                                                 |
| 模型          | `ark-agent-plan-cn` / `doubao-seed-evolving`（web 与 rtl 两个 profile 必须一致）                             |
| provider 插件 | `@volcengine/ark-plan-api`（web 与 rtl 都要装）                                                           |
| 仿真器         | QuestaSim 2024.1 于 `/opt/questasim/questasim`；Icarus 11 免 root 装在 `~/.local/iverilog`；Verilator 未安装 |
| 依赖安装方式      | `npm install`（**不要**从 Windows 拷 `node_modules`，原生包不兼容）                                              |

环境变量：`DSH_BIN`（dsh 路径）、`DSH_VIBE_PROFILE`（默认 `rtl`）、`DSH_HOME`（默认 `~/.dsh`）。

---

## 6. 开发工作流

### 6.1 加一个功能（推荐顺序）

> **2026-09-29 起，第 5 步是强制门禁**：任何改动交付前 `run-all.sh` 必须全 PASS，
> 且新功能要在 `regression/回归清单.md` 加条目、在 `regression/测试记录.md` 追加记录。

1. 能在 core 里做的先做 core（纯函数、可测）；
2. 在 `scripts/smoke-test.ts` 里补断言（**先看它红了再让它绿**）；
3. 接 UI（`App.tsx` 传参 → `DiagramPanel` / 面板组件）；改了**布局/弹窗**就顺手补
   `regression/ui-regression.cjs` 的视口或断言（**纯单元断言抓不住"看不见"**）；
4. 查 `regression/回归清单.md` §1「改动 → 必跑映射」，确定本次必须跑的项；
5. **`bash ../regression/run-all.sh`**（P0 门禁：**双份类型检查（src + vite/plugin-host）** +
   271 断言 + 红线 + 真实工程核心回归 + 真实浏览器 UI + 插件 HTTP）；发版前用 `RTL_REG_STRICT=1`；
6. `./scripts/build-plugin.sh`；
7. 浏览器 Ctrl+F5 验证（宿主端改动才重启 dsh web）；标签页标题的**构建号**即本次版本标识；
8. 在 `regression/测试记录.md` 追加一行记录（含构建号、门禁结果、人工项、遗留）。

### 6.2 测试地图（237 项断言，`scripts/smoke-test.ts`）

| 分区       | 覆盖                                                            |
| -------- | ------------------------------------------------------------- |
| 解析与工程    | Verilog/VHDL 解析、ANSI 端口、`#()` 跳过、命名连接、顶层识别、循环截断               |
| generate | 块内实例识别（begin:label / 无 begin）、结构解析（标签/类型/组数/嵌套）、同名实例 pathId   |
| 域        | 三级确定性、多时钟域、复位分类（含 `burst` 不误判）、端口→域映射                         |
| 逻辑       | SV 属性不破坏提取、五类归纳、敏感表、复杂度、描述                                    |
| 信号       | 清单、按信号摘选（块完整）、高亮切分、语句编辑写回、连接分析、流向分层与回流、全链路追踪、宏观折叠、按作用域展开、逻辑分类 |
| 模块边界     | **单文件多 module**：信号清单不跨模块泄漏、摘选落在本模块行范围、写回定位不串模块；`endmodule` 终止切片、`endgenerate` 之后语句仍可切 |
| 交互       | 文件树、光标映射、diff、Vibe 对话核心、配置迁移                                  |
| 仿真       | 三种后端命令规划与输出解析                                                 |

> 断言风格：`check('中文描述', 条件, 实际值说明)`。新增断言请给出失败时能看懂的 `实际值`。

### 6.3 调试技巧

- **解析结果对不上**：写个临时脚本用 `buildProject` + 目标 core 函数打印中间结果
  （本次多个解析缺陷都是这样定位的）。
- **真实工程回归**：用 `FFN/rtl_prj_0929_morning/rtl_prj/rtl`（65 文件 / 235 实例）跑一遍，
  它是本轮所有解析缺陷的来源，是最有价值的回归集。
- **UI 状态不刷新**：多数是 `useMemo` 依赖漏了（如 `p.view`、`p.domains`）。
- **插件没生效**：先确认是否走了 `dsh web`（3080）而不是某个残留的 5173；
  看**标签页标题的构建号**（`RTLCockpit · <构建号>`）即可判断页面是否已刷新。
- **弹窗/抽屉“点了没反应”**（可见性问题）：**必须用真实浏览器验证，jsdom 不够**
  （jsdom 无排版引擎，`getBoundingClientRect()` 恒为 0，只能证明“DOM 里有”）。
  一次性配方（在项目外的临时目录里装，别污染工程依赖）：

  ```bash
  mkdir -p /tmp/rtl-verify && cd /tmp/rtl-verify && npm init -y
  npm i playwright jsdom && npx playwright install chromium
  # 用 playwright 打开 http://127.0.0.1:3080/rtlcockpit/，
  # 先把 projectRoot 写进 localStorage 再 reload：
  #   localStorage.setItem('rtlcockpit.projectRoot',
  #     '/home/killzone/work/FFN/rtl_prj_0929_morning/rtl_prj/rtl')
  # 然后：点 diagram-svg 里内容是 'i' 的 text 所属 <g>（＝ℹ 按钮）打开详情面板，
  #       点 .signal-list .signal-chip，测量
  #       .signal-duo / .signal-popup-code / .signal-popup-flow 的 getBoundingClientRect，
  #       并在 810×400 / 1280×800 / 1281×800 / 1440×900 等视口各测一遍。
  ```

  只看“元素在不在 DOM 里”会漏掉**高度为 0 / 被裁掉 / 被盖住**这类失败 —— 本次就是
  「DOM 里在、`elementsFromPoint` 也在最顶层，但实际高度 0」，只有真实浏览器能暴露。
  另外可用 `document.elementsFromPoint(x, y)` 直接看某点上方的完整堆叠顺序。

---

## 7. 已知坑（都是本轮踩过的，写下来别再踩）

| 坑                    | 表现                   | 规避                                                                     |
| -------------------- | -------------------- | ---------------------------------------------------------------------- |
| SV 属性 `(* keep *)`   | 整个模块逻辑提取为 0          | 任何字符级扫描器都要先过 `skipNonCode()`（注释/字符串/属性）                                |
| 实例前导边界               | generate 内的实例全部漏判    | 用 `atStatementStart()`，别用“前一个非空白字符”简单判断                                |
| 同名实例                 | pathId 冲突、节点悬空       | pathId 去重                                                              |
| 索引位选 `+:`            | 赋值识别不到驱动源            | `lhsBefore` 里括号深度内不当分隔符                                                |
| generate 块内混有 assign | 整块被跳过                | 只跳过“本身就是实例化”的语句                                                        |
| 复位名裸子串 `rst`         | `burst`/`first` 被当复位 | 按段匹配                                                                   |
| Icarus 免 root 安装     | `ivlpp: not found`   | 补 `usr/x86_64-linux-gnu → lib/x86_64-linux-gnu` 软链，并用真实 `bin/iverilog` |
| Icarus 非交互 bash      | 仿真时报找不到工具            | 宿主端 spawn 时注入 PATH（不依赖 `.bashrc`）                                      |
| 前端 API 前缀            | 404 → 永久“离线演示”       | 统一 `API_BASE`，且探测失败要能重试                                                |
| DSH 宿主端改动            | 浏览器刷新无效              | 宿主端代码必须重启 `dsh web`                                                    |
| 配置默认值改动              | 老用户看不到新默认值           | 加 `CONFIG_VERSION` 迁移                                                  |
| **一文件多 module**      | 第 2+ 个模块的信号清单里出现别的模块的信号；点这些信号**两个弹窗都空** | `findBodyStart` 必须按**模块名**定位（不能取全文第一个 `module`）；声明扫描、语句切片、写回定位统一用 `moduleBody()` 裁到模块边界 |
| `endgenerate` 当终止符    | 多模块文件里 `endgenerate` 之后的内容被吞成一条“语句”，摘到别的模块代码 | 设计单元终止符（`endmodule` 等）与可续块结束（`endgenerate`/`endfunction`/`endtask`）分开处理：前者终止切片，后者只结束当前语句 |
| 弹窗挂在 `.module-detail-panel` 内 | 该抽屉带 `animation: detail-in`（含 `transform`），会给 `position: fixed` 造出包含块；祖先再加 `transform`/`filter` 时弹窗会被裁掉或错位 | 信号双窗**用 `createPortal` 挂到 `document.body`**；点击信号一律弹窗（分析失败退化为 `emptySignalFlow()`），不允许静默失败 |
| **窄屏下 `flex: 1 1 0` 压过 `height`** | 信号双窗曾在 `max-width:1280px` 分支**塌成 14px 缝隙**（只剩 `gap`），表现为“点任何信号都不弹窗、且无任何报错”；宽屏完全正常，因此极难发现 | **规则：容器 `flex-direction: column` 时，子项上的 `flex: 1 1 0` 等于把 `flex-basis` 设为「高度 0」，而 flex-basis 会压过 `height`。** 该列布局已于同日取消（双窗改为**始终左右并排**，`flex-direction: row`，flex-basis 作用于宽度无此问题）；**将来若再引入任何 column 布局，必须写 `flex: 0 0 auto` + 显式 `height`** |
| **`tsconfig.json` 只 include `src`** | `vite/` 与 `plugin-host/`（DSH 集成所在层）**从不被类型检查**，长期潜伏 25 个错误 | 用 `tsconfig.node.json` + `npm run check:host`；已入门禁 P0-1。**改宿主/中间件必须先跑它**（R4） |
| 模型配置靠正则解析          | `cordis.patch.yml`/`settings.yaml` 结构一变即失灵，且手工同步 profile 会**静默漂移** | 本 profile 的模型一律走进程内 `ctx.get('agentDefaultModel').currentSelection()`；跨 profile 只做**漂移判定并在 UI 提示**（`⚠ 模型不一致`） |
| 只用 jsdom 验弹窗可见性    | jsdom 无排版引擎，`getBoundingClientRect()` 恒为 0：能证明「DOM 里有」，**证明不了「看得见」** | 弹窗/抽屉可见性、响应式布局的改动，用真实浏览器 + 多个视口（含 810×400 这类矮窄窗）验证；配方见 §6.3 |
| 「改完没生效」无法判断      | 页面可能一直挂着旧 bundle，刷新与否全靠猜 | 构建注入 `__RTLCOCKPIT_BUILD__`（vite `define`），**标签页标题 = `RTLCockpit · <构建号>`** + 控制台首行打印；对不上就是没刷新 |

---

## 8. 当前未完成 / 可继续的方向

| 项             | 说明                                           | 入口                                             |
| ------------- | -------------------------------------------- | ---------------------------------------------- |
| **P1：进程内模型调用 + 退役 `rtl` profile** | Vibe Chat 改走 `ctx.llm.stream()`（可取消、拿真实 `usage`）；上下文预算；RTL 只读工具 | **`RTLCockpit P1 设计稿 v1.md`**（含决策 D1–D5 与 3 个待评审问题） |
| **6d LLM 深入** | 模型侦测展示、SpecLens LLM、LLM 吐槽、LLM 总量建议          | 模型环境已就绪，遵守红线 4；与 P1 共用 `ctx.llm`                    |
| 时钟域推导增强       | 经 MUX/gating cell 传递的时钟目前可能落“未知域”            | `clock.ts` `derivePortDomains`                 |
| 信号流向细化        | 按信号名过滤连线、只显示选中节点上下游、微观视图过滤 `integer i` 类循环变量 | `signalChain.ts` / `DiagramPanel.tsx` flowView |
| Verilator     | Linux 命令规划已保留，装好二进制即可启用                      | `core/sim.ts`                                  |
| 打包发布          | 目前是本地 link 安装，未做 npm 发布/版本化                  | `rtlcockpit-plugin/package.json`               |

---

## 9. 交接自检清单（换机器后照着做）

- [ ] `npm install` 通过，`npm run test:smoke` **271 项全绿**
- [ ] `npm run check`（前端 + **宿主/中间件**两套类型检查）均通过
- [ ] `npm run build`（tsc + vite）通过
- [ ] `dsh --profile rtl "1+1=?"` 能回答，且模型与主 profile 一致
- [ ] `./scripts/build-plugin.sh` 产物齐全（lib/static/sample-rtl）
- [ ] `dsh plugin --profile web add <插件绝对路径>` 成功，重启后
  
      `curl localhost:3080/api/rtlcockpit/vibe/health` 返回当前模型
- [ ] 浏览器打开 `http://127.0.0.1:3080/rtlcockpit/`，右下角能看到 🧭 按钮
- [ ] 用真实工程验证：文件树、框图四视图、信号弹窗编辑、Vibe Coding 绿灯
