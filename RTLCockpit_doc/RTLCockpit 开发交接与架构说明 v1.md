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
bash ../regression/run-all.sh      # P0 门禁：类型+379 断言+红线+核心回归+离线插件契约+真实浏览器 UI+插件 HTTP
#   也可只跑单项：npm run test:ui（真实浏览器可见性回归）
#                 node ../regression/plugin-contract-check.mjs（离线插件契约，不用起服务）
./scripts/build-plugin.sh          # 生产构建 + 打包插件到 ../rtlcockpit-plugin
dsh plugin --profile web add ~/work/fpga_work_plant/rtlcockpit-plugin   # 首次
# 纯前端改动：浏览器 Ctrl+F5；**改了 plugin-host/entry.ts：必须重启 dsh web**
#   （DSH 只在启动时产生一次 JS 模块代次；plugin_manager 开关会复用旧模块，实测无效）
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
| `plugin-host/entry.ts`（宿主端）、`package.json` 依赖 | `build-plugin.sh` → **重启 `dsh web`**（DSH 只在启动时产生一次 JS 模块代次；`plugin_manager` 的 disable/enable **会复用旧模块**，别指望它热更） |
| `plugin-host/entry.ts` 里的 `Config`            | 同上 → 重启后用 `curl .../vibe/health` 核对；**必须是原生 Schemastery（`z.object`）**，见 §7 |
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
│   ├── baseline.json                   # 真实工程统计量/摘要哈希/断言数下限（smokeMin=运行时，smokeStaticMin=静态）
│   ├── run-all.sh                      # 一键 P0 门禁（P0-1…P0-8，PASS/FAIL/SKIP）
│   ├── invariants.sh                   # 红线静态检查（IN-01…IN-08）
│   ├── core-regression.ts              # 真实工程核心回归（R1 防线）
│   ├── ui-regression.cjs               # 真实浏览器 UI 回归（R2 防线；注入 DSH 会话 Cookie）
│   ├── api-regression.sh               # 插件形态 HTTP 端到端（含 RT-M10 认证边界）
│   ├── plugin-contract-check.mjs       # **离线**插件契约：打开产物 + 真调 apply()（P0-8）
│   ├── dsh-cookie.mjs                  # 测试夹具：按 DSH 算法签发会话 Cookie（0.2.0+ 认证需要）
│   └── .tools/ artifacts/              # 浏览器工具(~285MB，可删) / 运行产物
├── rtlcockpit/                         # 应用源码（开发在这里改）
│   ├── src/core/**                     # 纯 TS：解析/分析/度量，零 UI / 零宿主依赖
│   │                                   #   modelInfo.ts（模型来源与漂移判定）、tokens.ts（令牌粗估）
│   │                                   #   pluginRoutes.ts（**宿主路由表**：两端共用的端点真源，可断言）
│   │                                   #   vibeRequest.ts（进程内请求构造/NDJSON 帧/降级链/零工具面选项）
│   ├── src/ui/**                       # React + Monaco + D3
│   ├── vite/                           # 开发期中间件（dev server 用）
│   ├── plugin-host/entry.ts            # DSH 宿主端（生产 API，esbuild 打包；Config 必须 Schemastery）
│   ├── plugin-host/client.js           # DSH 注入端（浮动启动按钮）
│   ├── tsconfig.json                   # 前端（src）类型检查
│   ├── tsconfig.node.json              # 宿主/中间件（vite + plugin-host）类型检查 ← 2026-09-30 新增
│   ├── scripts/smoke-test.ts           # 358 项冒烟断言（P0 门禁的第 2 项；自查断言数基线）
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
| `ui/App.tsx`                          | 807  | 状态中枢：加载工程、派生 project/domains/insights、布局、各面板接线；**编辑器保存链路**（脏标记 / `writeFileToDisk` / `Ctrl+S` / beforeunload） |
| `ui/components/DiagramPanel.tsx`      | 1365 | **四视图全在这里**：`displayForest`（代码框架/时钟/复位）、`flowView`（信号流向）、节点渲染、域联动、蛇形布局 |
| `ui/components/EditorPanel.tsx`       | 250  | Monaco 编辑器 + **可关闭的页签**（✕ / 自动滚入视野 / 「🕘 最近」）+ **「💾 保存」按钮与状态** |
| `ui/components/ModuleDetailPanel.tsx` | 493  | 详情抽屉（功能描述/时钟域/复杂度/generate/信号清单）、信号双窗（语句 + 流向）、编辑写回。**「内部逻辑」区块已于 2026-10-01 按用户反馈移除**（与框图平行四边形重复）；纯逻辑归纳仍在，供框图/复杂度/描述使用 |
| `ui/components/SignalFlowView.tsx`    | 259  | 信号弹窗右窗的流向图（三列 + 清单，可点节点切信号）                                             |
| `ui/chatProvider.ts`                  | 156  | 三级回退：宿主桥接 → `/api/.../vibe` → 离线演示（含自动重试）                              |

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

## 5. 环境状态（本机，供对照）—— **2026-09-30 重新核对**

> ⚠ 本章曾整体过期（DSH 0.1.7-rc.2 → 0.2.0-rc.2 的升级直接导致插件失效，见 §7）。
> **换机器后第一件事就是照本章逐项核对，不要相信记忆。**

| 项           | 值                                                                                                   |
| ----------- | --------------------------------------------------------------------------------------------------- |
| OS / 运行时    | Ubuntu；Node **v24.21.0**、npm **11.19.0**                                                            |
| DSH         | **0.2.0-rc.2**（npx 缓存 `~/.npm/_npx/1e7f6d9597241db0`），`dsh web` 监听 `127.0.0.1:3080`              |
| 浏览器认证      | **0.2.0 新增**：进程启动 token（`?token=` 换 Cookie）+ Host/Origin 围栏。**`curl` 裸调受保护路由会 401**；测试/自动化用 `regression/dsh-cookie.mjs` 自签会话 Cookie |
| profile     | `web`（主 UI，已 link 安装 `rtlcockpit` 插件）；`rtl`（模型调用专用）                                                 |
| 模型          | web profile = **`deepseek-official` / `deepseek-flash`**；rtl profile = `ark-agent-plan-cn` / `doubao-seed-evolving` → **当前处于漂移状态**（P1c 退役 rtl 后消除）；插件未被激活时连漂移提示都看不到 |
| provider 插件 | `@volcengine/ark-plan-api`（web 与 rtl 都要装）                                                           |
| 仿真器         | QuestaSim 2024.1 于 `/opt/questasim/questasim`；Icarus 11 免 root 装在 `~/.local/iverilog`；Verilator 未安装 |
| 依赖安装方式      | `npm install`（**不要**从 Windows 拷 `node_modules`，原生包不兼容）                                              |
| 本工程版本控制     | **已有 git**（2026-09-30 建立基线，见 `测试记录.md` 第 9 条）；交付前用 `git status` 核对改动面                          |

环境变量：`DSH_BIN`（dsh 路径）、`DSH_VIBE_PROFILE`（默认 `rtl`）、`DSH_HOME`（默认 `~/.dsh`）。

**怎么一眼看出插件是否真的激活了**（0.2.0 起必须这样查，别只看构建是否成功）：

```bash
COOKIE=$(node regression/dsh-cookie.mjs)          # 自签会话 Cookie（0.2.0+）
curl -s -H "Cookie: $COOKIE" localhost:3080/api/rtlcockpit/vibe/health   # 期望 200 + "mode":"in-process"
curl -s -o /dev/null -w '%{http_code}\n' localhost:3080/api/rtlcockpit/vibe/health  # 无 Cookie 期望 401（认证边界）
curl -s -o /dev/null -w '%{http_code}\n' localhost:3080/rtlcockpit/                 # 期望 200（静态站点不设认证）
node regression/plugin-contract-check.mjs         # 离线：打开产物 + 真调 apply()（23 项）
```
`/rtlcockpit/` 返回 **404** 就说明 **fiber 没激活**（不是端口/网络问题）；用
`plugin_manager list_plugins` 看 `include:rtlcockpit` 的 `fiberPhase`（`active` 才对）。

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
   379 断言 + 红线（IN-01…IN-08） + 真实工程核心回归 + **离线插件契约(P0-8)** + 真实浏览器 UI + 插件 HTTP）；
   发版前用 `RTL_REG_STRICT=1`；
6. `./scripts/build-plugin.sh`；
7. 浏览器 Ctrl+F5 验证（宿主端改动须**重启 `dsh web`**）；标签页标题的**构建号**即本次版本标识；
   若改了**模型调用路径**，还要跑真机实测：`node regression/inprocess-live-check.mjs`
   （会花 token，但这是唯一能证明 provider 真的接受我们请求形状的办法）；
8. 在 `regression/测试记录.md` 追加一行记录（含构建号、门禁结果、人工项、遗留）。

### 6.2 测试地图（399 项断言，`scripts/smoke-test.ts`）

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
| **模型调用（P1）** | 请求构造（system 独立、角色正确、`replayState` 往返）、前缀稳定性、NDJSON 编解码与分帧、降级链 `chooseVibeMode`、缓存命中率、**进程内选项零工具面/无 purpose**（RT-M08） |
| **宿主路由与认证边界** | `PLUGIN_API_ROUTES` 逐条可分派（含 `/vibe/chat/stream`）、方法不匹配 → 404、静态站点不被判为 API、API 前缀**段对齐**（`/api/rtlcockpitX` 不算） |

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
| **插件 `Config` 写成 JSON Schema** | 插件**完全失效**：`/rtlcockpit/` 404、API 401，页面上只是"离线演示"，看起来像模型/网络问题 | `Config` 必须是**原生 Schemastery**（`import z from '@deepseek-ai/schemastery'; z.object({...})`）：cordis 激活时执行 `Config['~standard'].validate(config)`，普通 JSON Schema 会抛 `Cannot read properties of undefined (reading 'validate')` → fiberPhase=failed → **路由一个都不注册**。0.1.x 容忍、0.2.0 不容忍 → **升级 DSH 必须跑 P0-8**（`plugin-contract-check.mjs` 会打开产物真调 `apply()`） |
| **DSH 升级后插件路由被"吃掉"** | 插件 API 无认证（或 401 来自 DSH 而不是插件） | 0.2.0 给 `/api` 加了 `admit()`，而 `webServer` 前缀按**最长前缀**匹配 → 插件的 `/api/rtlcockpit` 会盖过它。必须自己调 `ctx.get('connection').requestRejection({headers})`（官方接缝），范围限定在 API 前缀（静态站点不是数据面）；服务缺失/显式关闭时降级放行，判定异常时 **fail-closed** |
| **宿主端改动指望热更** | disable/enable 插件后行为仍是旧的，甚至报错一模一样 | DSH **只在启动时产生一次 JS 模块代次**；`plugin_manager set_plugin` 复用旧模块（实测：报错仍是改动前的 `validate` TypeError）。**改了 `plugin-host/entry.ts` 就必须重启 `dsh web`** —— 这也是为什么 P0-8 要做成**离线**检查：不依赖任何重启就能拦住这类错误 |
| **"加了端点却没人发现是 404"** | 前端有回落（`/vibe/chat/stream` 404 → 自动改调 `/vibe/chat`），功能"看起来正常" | 端点清单抽成 `core/pluginRoutes.ts` 纯函数表，冒烟逐条断言"声明即分派"（RT-M12）；线上再用 RT-M09 核对是否已上线 |
| **红线 8 只挡相对路径** | 绝对路径指向包内 `sample-rtl` 时照样写盘（dev 中间件一直是对的 → 两形态不等价） | 写前必须 `isInside(SAMPLE_DIR, resolve(path))`；`invariants.sh` IN-05 已改为扫这条**绝对路径**守卫，回归 RT-M05 用绝对路径用例 |
| **消息形状写错（`content` 不是数组）** | 进程内对话**空回答**：5ms 结束、零正文零 usage、只有一个 done；宿主只报 `DeepSeek Messages transport failed`(TRANSPORT) | `GenerateOptions.messages` 的 `content` 必须是 **`ContentBlock[]`**（`{type:'text',text}`）；`RequestUserInput` 不得带 `id`/`source`；**assistant 必须带 `id` + `source:{kind:'model',provider,model,replayState?}`**。用 `core/vibeRequest.ts: toRequestMessages()`，并由 RT-M14 冒烟 + P0-8 离线契约断言形状（不要"看起来对"就发） |
| **stream 选项没继承 `prepared.config`** | 报 `INVALID_PREPARED_CALL: prepared LLM call config changed before adapter dispatch` | `prepareCall()` 会补齐 `maxTokens`/`reasoningEffort` 等默认值，`prepared.stream()` 派发前用 `callConfigEquals` 校验 → **必须 `{...prepared.config, messages, system, signal}`**；request controls 放 prepareCall 阶段 |
| **`finish(error)` 被静默丢掉** | 模型侧失败 = "一条空回答 + 静默结束"，用户无从判断 | `framesFromChunk` 必须把 `reason.kind === 'error'` 翻译成 error 帧（带 `failure.message`/`code`）；`aborted` 只标记结束原因、不报错 |
| **用 `req.on('close')` 判断客户端断开** | **每一轮**对话都在模型调用开始前被取消（实测该事件在"请求体读完"时就触发，+19ms） | 用 `res.on('close')` + `!res.writableEnded` 判断"连接提前断开"；正常读完时 `writableEnded` 为 true，不会误取消 |
| **缓存命中率算出 >100%** | 命中率显示 10000% 之类，看起来像 bug | DSH `TokenUsage` 是 **DISJOINT** 计数（`inputTokens` 只是未命中部分）→ 分母 = `input + cacheRead + cacheWrite` |
| **agent 用"脱离会话的脚本"重启 `dsh web`** | 脚本杀掉宿主后自己也死（`setsid nohup` 也未能幸免）→ **服务没起来、端口空着**，得人工救 | **重启必须由人在终端做**（`dsh web`）。要真机验证新宿主端又不想中断当前会话，就起一个**隔离实例**：`dsh web --host 127.0.0.1 --port 3099 --no-open`，再用 `RTL_REG_BASE=http://127.0.0.1:3099` 跑门禁/实测 |
| **`pkill -f "dsh web --port 3099"` 杀掉自己** | 执行该命令的 `bash -c` 命令行里也含这个字符串 → 自己被 SIGTERM | 按**端口**定位进程再杀：`PIDS=$(ss -ltnp \| grep ':3099' \| grep -oE 'pid=[0-9]+' \| cut -d= -f2)` |
| **回归脚本在 0.2.0 下全线 401** | `api-regression.sh` / Playwright 打到的都是 DSH 的认证 401，看着像插件坏了 | 二者都要自带会话 Cookie：`regression/dsh-cookie.mjs` 按 DSH 自己的算法（`v1.<b64url(payload)>.<hmac>` + `dsh-auth-<sha256(authority)>` 名）从 `~/.dsh/.credentials.yaml` 的 `client-connection/browser-session` 密钥派生；DSH 改格式时它会**响亮失败**（这是期望行为） |
| **`sliceStatements` 只认"depth==0 处的分号"** | `always/initial … begin…end` 的**块尾没有分号** → 扫描越过块尾 `end`，把**后面那条语句吞进同一条 unit**：① `assign` 的左值被解析成 `end` → 流向图出现名为 `end` 的假节点；② 真正的驱动信号只出现在右侧 → 被记成"读取"而非"驱动" → **信号来源整个丢失**（`dout` 查不到 `sync2`）；③ 左窗"相关语句"把 always 块和 assign 粘成一条；④ 行号全落在块首。真实工程里"always 块后跟 assign"极常见 | 块内 `begin` **配对闭合**（depth 回到 0）处就要收尾；两个例外必须继续/延伸：`end else …`（if/else 是一条语句）、命名块 `end : 名`。**行号必须取赋值运算符的位置**——不能取段起点：`innerStatements` 的段起点在上一条语句的分号之后（含换行缩进），块内首段还带着 `always @(...) begin` 前言（会偏 1 行 / 偏到块首）。守住：冒烟 `statementSliceChecks()` 10 条（R8） |
| **核心回归的 `signalDigest` 覆盖不到"摘选"** | 改了语句切片/摘选逻辑后，摘要哈希**照样一致**，只有 `snippets` 计数会变——只看哈希会以为"什么都没变" | `signalDigest` 的组成是 `文件::模块::信号名:来源:声明行`（**不含摘选**）。凡涉及"句子怎么切、摘到哪几行"的改动，必须同时看 `snippets`/`portSnippets` 计数与定位率，不能只看摘要（见 R8 的对照数据：摘要不变、snippets 7799→8192） |
| **端口正则只认一个方括号组** | 二维端口（`output wire [NUM_TC_QUAD-1:0][6:0] o_xx`）被**静默丢弃**：端口表、模块详情信号清单、复杂度里的"端口"计数一起少算，**没有任何报错**。实测 `top_ctrl` 53 个端口只解析出 41 个，丢的 10 个全是二维端口。用户是从"信号清单里没有二维数组"发现的（R9） | 端口维度必须用 `((?:\[[^\]]*\]\s*)*)` 吃**连续**方括号组；注意 `input signed [7:0] a`（IEEE 1800 里 signed 在位宽**之前**）也是同一类失败。守住：冒烟 `portDimensionChecks()` 11 项 |
| **把「自动写盘」当成保存** | 编辑器改动每次按键就写盘：没有保存入口、没有「已保存/未保存」反馈；示例工程（只读）的改动只在内存里且**界面一声不吭**；写盘失败走 `setLoadError` → **整个应用被启动失败页替换**（用户的现象就是「编辑了不能保存」，编辑器跟工程一起消失）（R10） | 保存必须是**显式动作**：改动先进缓冲区 + 标脏，由「💾 保存」/`Ctrl+S` 写盘；写盘错误只更新**保存状态**（绝不复用启动错误通道）；只读工程按钮禁用并写明原因。守住：RT-N12（9 项，临时工程真落盘 + 只读文件真失败） |
| **把「内容缓存」当成「打开的页签」** | 编辑器页签直接列 `Object.keys(files)`＝工程里**已加载的全部文件**：真实工程一次铺 66 个页签、**一个都关不掉**，从框图跳过去的文件其页签常在滚动区外 → 用户「找不到刚点开的代码」（R11）。**修法不能靠从 `files` 删文件**——它是框图/信号/复杂度的数据源 | 页签必须单独维护（`openTabs`）：「打开文件」统一走 `openFile()`，「关页签」只从 `openTabs` 移除（内容与未保存标记都留）；再加 ①当前页签自动滚入可视区 ②「🕘 最近」MRU 下拉 ③关掉脏页签时提示「另有 N 个未保存」。守住：RT-N13（8 项） |
| **等待状态只做了「流式光标」** | 助手气泡在**模型吐第一个字之前是空的**：用户"不清楚是死了还是在回复"；`send()` 里 `provider.stream` 抛异常会直接冒出去（未捕获），气泡永远空着且无告警；流正常结束但没内容时同样留空气泡（R12） | 等待要有**覆盖到第一个字之前**的可见指示（脉冲 + 计时 + `role=status`），发送回合必须有 `catch` 兜底，**每一轮结束都要有可读结果**（回复 / 错误 / 空回复说明）。守住：RT-N14（用 `page.route` 拦模型流做桩，不消耗 token） |
| **同一段上下文渲染被复制成两份** | 文件上下文在 `chat.ts: buildWireMessages()` 与 `vibeRequest.ts: renderFileContext()` 里**各写一份**，措辞不同（估算路径少了行区间与截断说明）→ "估算 token"与"真发 token"对不上，模型看到的上下文还与离线时不一致（R13） | 文件上下文的渲染**只能有一处实现**（现为 `core/chat.ts: renderFileContext()`，`vibeRequest` 只做字段适配）。凡"两处各写一份文案"的地方，都要问一句：会不会漂移？守住：冒烟断言"两条链路逐字一致" + RT-N15 |
| **左值解析只剥语句关键字、不剥类型词** | **声明即赋值**（`wire [W-1:0] x = expr;`）的"赋值目标"被取成类型词 `wire`，真正的信号名落进 indexIds（当成下标读取）→ **来源全丢 + 出现名为 `wire` 的假节点**。实测真实工程 3274 个信号里无来源 638→428、关键字假节点 510→0；这种写法全工程 296 处（R14） | `lhsBefore` 要按声明前缀的**正确次序反复剥**（方向词/类型词/限定词 → 前置打包维度 `[..]`）；声明单元的 RHS 在**第一个顶层逗号**处截断（多声明符 `wire a = x, b = y;` 时宁可少算不要算错）。守住：冒烟 8 项 + RT-H08 |
| **两条链路"入参一一对应"靠自觉** | `buildWireMessages`（估算/离线/桥接）与 `buildVibeRequest`（进程内真实链路）**各接一份入参**：新增 `searchContext`（全工程检索）时只加进了前者，**进程内链路漏传** → 界面显示"已搜到 4 处"、模型却收不到，排查时先怀疑检索本身，实际是转发漏了（R15） | 新增请求字段时，`chatProvider.buildStreamBody()` 必须同步转发（那里是手工挑字段的）；冒烟里的"两条链路文本逐字一致"断言正是抓这类漂移的。守住：RT-N15/N16 + 冒烟逐字一致断言 |
| **"加载侧认、解析侧不认"的扩展名口径** | `RTL_EXTENSIONS`（文件树/加载）含 `.svh`/`.vh`，而 `detectLanguage`（解析）**不含** → 头文件被载入、被列进树，却**从不进解析**：里面定义的模块永不进工程模型，实例化它的文件永远是黑盒（R16）。再叠加"工程加载不跟随 `\`include`"（真实工程 44 处 include 指向 `rtl/` 的**兄弟目录** `include/`），用户就得到"include 的信号关系全体现不出来" | 扩展名清单**只能有一处口径**（或在两侧显式对齐并加断言）；`\`include` 必须跟随（`core/includeResolver.ts`），读不到的**如实报出来**而不是静默消失。守住：RT-B14 + RT-N17 |
| **把"宏使用"当成"编译指令"整行吞掉** | `stripComments` 见到反引号就把**整行**变空格。可例化参数里常有 `` .W(`MAC), `` —— 整行吞掉会连带吃掉同行的 `),`，在 `#(...)` 里留下**永不闭合的 `(`**：`matchParen` 一路匹配到文件尾返回 -1，**整个实例被静默丢弃**。真实工程表现：`ebl_ep_link` 的实例数=0 → `ep_fpga_top → ebl_ep_link → eth_board_link_channel` 这条链**断掉**，后者变成"没人例化"的**顶层孤点**，用户看到的就是"结构展示里它展不开"（R18）。同理 `logic [`W-1:0] x;` 整行被吞 → **信号直接消失** | 必须按 IEEE 1800 §22 **区分**：反引号后是指令关键字（`` `include/`define/`ifdef/`timescale `` 等，见 `DIRECTIVES` 集合）→ 整行忽略；否则是**宏使用** → 只去掉反引号，**保留整行剩余内容**。守住：冒烟 `macroLineChecks` 5 项 + RT-N17 |
| **"兜底"逻辑顺手规定了"有就不补"** | 端口声明摘选当初只为"体内没用到的 input（左窗空白）"而写，却带着一句 `if (已有摘选) continue` —— 于是信号**只要在体内被用过一次，端口声明行就消失**：用户点详情看到的代码行里没有端口那一行（实测 `tc_quad` 54/54 个端口全中，全工程 1063 个端口里只有 15 个还留着端口行）（R19）。附带问题：`locateStatement` 只认模块体，端口行本来**不可写回** | "兜底"分支要**只补不替**，并且想清楚它与主路径的关系；摘选一旦列出来就要能被定位/写回（否则用户编辑它会被回一句"未定位、已保存"）。现在：端口声明对所有端口都加、放第一条、按行去重；`locateStatement` 支持模块头整行定位；核心回归把端口摘选计入写回定位率分母。守住：冒烟 `portSnippetChecks` + RT-B16 |
| **提示用的是"预算之前"的切片** | 附带范围的提示按 `sliceFileForContext` 的结果渲染，而真正发出去的还要过一遍 `applyContextBudget`。结果：预算把 1217 行的文件裁成"第 1–41 行"时，界面仍写着"附带第 1–1217 行"——**提示在撒谎**，用户因此以为文件发出去了（R20；模型那边则说"42 行以后一个字节都没到"） | 任何"给用户看的范围/数量"都必须取**与发送同源**的计算结果（同一个纯函数、同一批入参），并且**裁剪说明要常驻可见**（不能挂在"空对话"分支里）。守住：RT-N18（抓请求体逐字比对提示与实发区间） |
| **窗口收缩时把窗口拖回第 1 行** | `sliceFileForContext` 为了"带上端口表"无条件 `from = 1`：光标在 600 行、窗口 200–1000 会被拖成 **1–1000**，行数与 token 翻倍 → 收缩阶梯（400/200/120/80/40）怎么收都超预算，最后**整段文件被省略**（R20） | 这类"顺手带上一点"的逻辑必须有**跨度上限**（`HEADER_MERGE_MAX_GAP`），否则它会把"收缩"变成"反放大"。另外阶梯里某一档"并不更小"时要 `continue` 而不是 `break`（否则第一档空操作就跳出循环、文件被整体丢掉） |
| **用配置里的存档值当"当前工程"** | VibeChat 的对话历史 key 取了 `cfg.paths.projectRoot`（配置存档），而当前工程根是 App 的 state：**切换工程后历史串台** —— 临时工程读到 sample-rtl 的 10 条历史，旧历史把上下文预算吃光，文件被整段丢掉（R20 连带发现） | "当前工程/当前文件"这类**运行时事实**只能来自 state；配置里的同名值只是"上次保存的默认"。守住：RT-N18 的"新工程从空对话开始" |
| **"零工具面"是安全前提，也是能力上限** | 方案 A 刻意不传 `tools`（`buildInProcessOptions`），模型因此**没有任何读盘/搜索手段**，只能看到消息里附带的那点字节。用户报"像正常 agent 那样工作"时，第一反应不该是"再多塞点上下文"，而是**确认链路是否允许工具**（R21） | `GenerateOptions.tools` 支持**按调用**下发 → 不必注册全局工具面（绕开设计稿 D3 的顾虑）。做 agent 能力时的分工：**协议层**（帧/消息形状）在 `core/vibeRequest.ts`、**执行层**在客户端（工程文件本就在内存里）、**边界**（路径围栏/不覆盖/只读工程）在工具实现里。⚠ **`plugin-host/**` 的改动必须重启 `dsh web` 才生效** |
| **线索范围要按"用户会跳什么"定，不是按"IDE 都这么做"** | R31/R32 把**信号**也纳入了跳转与下划线；用户立刻指出 `ep_rt_dispatch.sv` 里"好多端口和变量还是带有下划线，可跳转"，明确要求"就 include 和例化的 module 带就可以了"（R33） | 跨文件的**结构性**关系（`` `include `` 文件、例化模块）才需要线索——低频、且你不跳过去就看不到定义；**文件内高频标识符**（信号/端口）画线收益远小于噪声，只保留 F12 手势都不必（用户明确说"不必要可跳转"）。教训：我按"IDE 惯例"推断范围，而用户按**自己的查看习惯**定范围——这类"范围/粒度"问题应该在动手前问一句 |
| **范围收窄能顺带删掉一堆复杂度** | 去掉信号后：`MAX_LINKS` 上限、整词去重、"声明行 vs 使用处"的区分逻辑全都不需要了 —— 线索只剩"include + 例化语句"，数量天然很小（`ep_rt_dispatch.sv` 2 条、`ep_fpga_top.sv` 23 条） | 当需求**收窄**时，回头把为"更宽范围"写的护栏/特例删掉：留着就是无谓的复杂度和未来的困惑。删掉的同时**保留对应断言**（改成断言"这类东西不该出现"），例如"信号按 F12 原地不动""线索总数只有 3 条"——这类反向断言正是收窄范围的守卫 | **线索要标在"需要跳过去的地方"，不是标在"目标本身"** | R31 的线索枚举把信号的**声明行**也当成可跳位置画了下划线——用户立刻指出"某些定义语句本身被加上了下划线，这个没必要"（R32）。声明行本身就是跳转目标，在那儿画线等于"点了原地不动"，是纯噪声 | 画任何"可交互"线索前先问：**这个位置点下去会改变什么？** 没变化的就不该有线索。实现上：枚举使用处、`continue` 掉声明行；工具提示写"声明在第 N 行"。⚠ 断言口径：这类"不该有线索"的地方要**单独立一条断言**——只断言"该有的有"抓不住噪声（R32 的负向验证正是靠这条变红） |
| **"满屏下划线"比"没有线索"更糟** | 线索枚举天然是 O(信号数 × 出现次数)。真实工程一个模块里信号可能被引用上百次，全画线会让代码看起来像"全部是链接" | 给线索加**总量上限**（本例 `MAX_LINKS = 200`）：超量时**只保留结构性线索**（例化 / include），把"信号跳转"退回给 F12/Ctrl+点击（能力不丢，只是不画线） | **"移植"要先定口径：逐 hit 全字段深比对，不是"看起来一样"** | 把用户的 Python `rtl-gate`（15 条启发式规则）移植成 TS 时，第一版在好样例上多报了 R7（时钟命名 2 处）、R15（模块完整性 1 处）—— 根因是 `findAll()` 对**带捕获组**的正则返回了整段匹配（Python `re.findall` 只有一个捕获组时返回**该组内容**：于是 `"posedge clk_a"` 被当成时钟名、`"module good_all"` 被当成模块名）。R36 | 移植类任务先写清楚"对齐口径"：**逐条命中 + 全字段（file/line/msg/snippet）+ 汇总（ok/errors/warns/skipped）** 深比对，而不是比条数；并且**保留原项目的验收脚本口径**（本例 `run_tests.py`：合规样例 0 命中、违规样例 15 条全命中）直接搬进冒烟当夹具。⚠ 移植方必须如实列出"无法完全一致的角落"（本例：Python `set` 哈希序导致同规则内命中顺序不稳定、`\w` 的 Unicode 语义、`int()` 方言、R5 的 file 字段来源） |
| **嵌套配置的"浅合并"= 一颗"打开就白屏"的定时炸弹** | `loadConfig` 只合并一层：用户旧存档 `enhancements.gate = { enabled }` 缺 R37/R38 新增的 `rules/sdcFile/strict` → 勾选闸门后界面读 `gate.rules[r.id]` → 在 undefined 上取属性 → **整页白屏**（R47）。加字段时没测"旧存档升级"，直到用户点开才暴露 | ① 配置向后兼容必须在**每一层**做（`enhancements` 下的每个子模块再合并一层）；② 读取处一律防御（`x?.y ?? 默认`）；③ **冒烟里用"旧存档形状"守住**（比等 UI 回归去点便宜得多）——凡新增嵌套配置字段，都补一条 loadConfig 断言 |
| **"白屏"类缺陷要在冒烟层守，不要留给 UI 回归** | 白屏是**渲染期异常**：UI 回归要点到那个开关才复现，而冒烟可以直接用旧存档形状调 `loadConfig()` 断言字段齐全（R47） | 分两层守：**根因层**（配置合并齐全 ✓ 冒烟秒级）+ **防御层**（界面读取不崩 ✓ 代码 review 可查）。UI 回归只兜底最后一道 | **论文条目要落成"可勾选的增强模块"，必须先找到确定性判据** | 论文清单里"适合做进 Cockpit"的多是流程/方法论；做成模块要求"开关 + 明确判据 + 可断言"。P0「证据与验收」（2609.30266/2609.20812）的判据＝**从散文里认结论性断言 → 对不上独立证据就标未验证**，全程不调 LLM（R46） | 落模块三步：① 找**确定性判据**（认得出、可复现）；② 定**保守口径**（拿不准就标"未验证"，而不是放过）；③ 开关标签**带论文编号**（可溯源，用户明确要求）。⚠ 正则类判据要覆盖**语序变体**（本轮漏了"已修复该问题"，只写了"问题已修复"）|
| **"自述 vs 证据"是本仓反复出现的一条主线** | 闸门（确定性检查）／回归断言／证据与验收（R46）本质是同一件事：**不采信说法，只采信可复核的产物**。UI 上表现为"绿色=有证据 / 黄色=只是说了" | 以后任何"AI 汇报结果"的功能，都先问：**这个结论的独立证据是什么？** 没有就标出来（而不是当成事实显示）| **合入外部补丁：先试应用，再查"别处的功能依赖"** | 合入"大工程打不开"补丁时，它把加载过滤成"只留 RTL 扩展名"（合理），但本仓的 R5（SDC 覆盖率）与配置页的 SDC 选用**依赖 `.sdc` 进 files** → 原样合入会静默退化（R45） | 流程：`git apply --check`（干净？偏移？）→ 读补丁改了什么**语义**（不只看文件）→ 逐条问"本仓有没有依赖这个行为"（本例：扩展名过滤 ↔ `.sdc`；加载并发 ↔ include 闭包）→ 适配并补断言。本项目所有"静默退化"都发生在**功能依赖**这一层 |
| **断言只查"控件存在"抓不住"传参漏了"** | 配置页的 SDC 下拉一直只有"自动/不使用"两项：`sdcFiles` 算出来了却**没传给 `ConfigPage`**（R38 那次补丁的锚点没命中，静默半途而废）—— 而断言只查了"下拉存在"，于是三个月都不会暴露（R45） | 界面断言至少要**再深一层**："这个控件里有**正确的数据**吗"（本例：下拉里应能看到工程里的具体 `.sdc` 文件名）。凡是"补丁脚本按锚点替换"的地方，改完都要**回读文件确认真的改上了**（锚点没匹配会静默失败） | **分类的"优先级顺序"要按用户语义排，不是按写代码的顺手顺序** | `classifySignalRole` 里 data 判据排在"配置/握手"之后 → `data_en`/`i_data_n`/`o_data_valid` 这些**名字里明明有 data** 的信号被别的分支先截走，用户看到的是"含 data 的信号丢了"（R43） | 分类规则是**有序**的，顺序就是**语义优先级**：用户的说法（"名字含 data 就是数据通路"）决定它该排在配置/握手之前（时钟/复位仍最优先）。⚠ 改优先级会连带影响旧断言（本次"`cfg_data_width` 不算主线"那条要按新口径改写，而不是删掉） |
| **"分组"不一定是划分：允许重叠时要同步改断言口径** | R41 的分组是互斥的（一个信号只进一组），于是"既是捆、又明显是数据通路"的信号（`i_rt_data` / `i_payload_pl`）只能待在捆组；用户要求"同时也纳入数据主线"（R44） | 一旦允许重叠，所有依赖"互斥/求和"的断言都会失效（本次两条：五组之和 = 总数、捆组精确相等）→ 必须改成"至少进一组""包含判定"。另外 UI 上同一根信号会在两组各渲染一个 chip，`data-testid` 重复，测试点这类信号要留意 | **解析器里"匹配不上就 continue"= 静默吞掉合法写法** | ANSI 端口正则缺"用户自定义类型"档 → `input t_ffn_pl_route i_rt_pl` 整条不匹配、被 continue 丢掉 → 端口表/信号清单/信号流向里都没有它（R42，与之前"二维端口被丢"同源） | 解析器要按标准把**语法档位补全**（IEEE 1800：dir? net_type? signed? type? packed* name unpacked*），并给"自定义类型"单独留字段（PortDecl.type）。凡是 continue 丢数据的地方，都值得配一条"这种写法也要能解析"的断言 |
| **加捕获组会顶掉位置索引** | 我给端口正则补了类型档（新增一个捕获组）后，代码里的 `m[2]`/`m[4]` 整体后移 → 普通端口的**位宽被填成信号名**（`width=i_ep_base`），于是所有信号都被判成"捆"（R42） | 正则有多个字段时**一律用命名组**（`m.groups.xxx`）；位置索引只在完全没有命名组时可用。改完要用一条"普通端口不受影响"的断言兜住（本次就是靠它发现的） | **分类"有了"不等于呈现"出来了"** | 用户要"时钟复位单独成组"：`classifySignalRole` 早就返回 clock/reset，但界面只按"主线 / 其它"两组渲染 → 时钟复位被混进"其它"（R41） | 加新分组前先看**数据层是否已有分类**（本例有，改的是**消费方**）。另外：判断"一捆信号（自定义类型）"只能看**声明的类型字段**，绝不能拿整条声明兜底 —— `decl` 里含信号名自己，会把每个普通 `wire` 都判成自定义类型（本轮实测 8 个 1-bit 信号被误归组，已修并加断言） |
| **UI 断言的选择器要限定到"自己的容器"** | RT-N33 的分组断言用 `[data-testid^=sig-group-]` 全局查，结果**模块详情面板**也有同名标记 → 拿到的组名竟是信号名（`["i_clk","i_act_data",…]`），排查花了两轮（R41） | 断言选择器一律加容器前缀（`.flow-sig-list [data-testid^=sig-group-]`）。组件间复用同类 `data-testid` 时，全局查会互相污染 | **"看不出来"要先分清是"数据没有"还是"画得不对"** | 用户报"信号流向图没有显示 `shreg` 这个下一级变量"。三层核查：信号流索引有 `logic:shreg` ✓、全链路节点有 `shreg` ✓、**界面确实画了**（框内第 2 行 `MUX shreg`）——真正的问题是**呈现口径**：框里排的是"该模块所有内部信号"（16 行），把下一级淹没了（R40） | 面对"显示不出来"的报障，固定三步：① 数据层（索引/图）② 传输层（有没有被过滤/截断）③ 呈现层（画了多少、重点在哪）。本例前两层都是对的，用户的感觉来自第三层。⚠ 探针/断言要先在"已知为真"的输入上自检字段名，否则会得出反向结论（我第一版探针读 `label` 而实际字段是 `signal` → 误判"链路里没有 shreg"） |
| **断言夹具要按"缺陷成因"构造，不是按"数量"** | RT-N32 第一版夹具加了 8 个"无关内部信号"，以为旧实现会把它们倒进框里 → 回退实现时断言**照样绿**（抓不住）：因为**链路只含有可达关系的节点**，无关信号根本不在图里（R40） | 夹具必须复刻**缺陷的成因**：本例真实工程 16 行的成因是"起点寄存器**扇出**到很多内部寄存器"，于是把夹具改成 `shreg` 扇出 8 路 → 回退实现时 `maxRows=11` **变红** ✓。写完断言要顺手问一句："把实现改回去，它真的会红吗？"——本次就是靠这一问发现夹具无效的 | **"增强模块"不等于"必须占一块常驻视图"** | 把 rtl-gate 接进来时，我照 SpecLens 的**形**做成了右侧常驻页签 → 抢框图位置，且把闸门变成"一份要去主动看的报告"，与"拦住不该过去的改动"的语义不符；用户一句"我理解闸门不就是 vibe coding 过程中输出前增加一个约束么？"点破（R39） | 集成前先问"这东西在流程里是什么**角色**"：**约束/门禁**要嵌进"通过/不通过"的那个决策点（这里是 AI 改动的审核面板，严格模式下直接禁用「同意」）；**报告/体检**适合独立视图，但可以做**浮层**（用完关掉，不常驻、不抢位置）。照抄先例时要看**职责**是否相同，不能只看**形** |
| **同一类坑反复犯：把控件加在"当前不渲染的那个分支"里** | 体检入口我先放在右侧页签行——那行会因 SpecLens 开关走**两个分支**，我只加了一个 → 测试点不到（本轮第三次同类问题：早前「全局功能分析」按钮、「闸门」页签都栽过，R39） | 要"永远可见"的入口就放到**不受视图状态影响的地方**（本例：状态栏）。加按钮前先自问："这条渲染路径在当前配置下真的会执行吗？" ⚠ 相关坑：状态栏在 **Vibe 面板内部**，面板被折叠时状态栏不渲染 → UI 断言前要先确保面板展开 |
| **断言"入口存在"要顺带报出环境状态** | 浮层入口断言最初只报 `open:false`，无法判断"没渲染"还是"点了没用"；改成同时报出指示灯的文案与是否存在后，一眼看出是**状态栏整块没渲染**（面板被折叠，R39） | 失败信息里带上**判定所需的现场数据**（元素列表/文案/几何），否则每次失败都要重跑一遍去猜 | **别把"我以为的限制"当事实写进文档** | 我上一轮在手册/记录里写"RTLCockpit 不加载 `.sdc`"，用户要求"R5 要加、打开闸门让加载 .sdc"后实测发现：`/fs/tree` 返回**全部**文件、真实工程里 **23 份 `.sdc` 早就在 `files` 里** —— 真正的缺口只是"选用哪一份 + 传给引擎"（R38） | 写"做不到/没有"之前先**实测一条命令**（本例：`curl /fs/tree | grep .sdc` 就能证实）。否则会顺着错误前提做多余的事（我差点去改文件加载过滤） |
| **把"可配置项"做成"覆盖"而不是"全量副本"** | 规则阈值要做成可调：配置里**只存用户改过的**（`rules: { R1: { params: { max_ops: 10 } } }`），默认值仍由引擎的 `GATE_RULES` 提供（R38） | 配置里存"覆盖"而不是"整份规则表的副本"：默认值只有一处（引擎侧），升级/改默认值时不会和存档打架；UI 渲染时"默认值 ∪ 覆盖"即可 |
| **端到端断言要覆盖"数据真的传到了引擎"** | R5 原来永远显示"跳过"，因为没人把 SDC 传下去。修完后 assert 的不是"下拉框存在"，而是**选了 SDC 后 R5 的 `file` 就是那条路径且 `skipped=false`**（R38） | 界面类断言分两层：**控件存在**（浅）+ **数据真的流到引擎/落盘**（深）。后者才防得住"下拉能选但没人用"这类假实现 | **"从属选项"要用位置表达从属关系；集成的功能要标出处** | 闸门的「严格模式」原来是一个独立的配置行 → 显示在主开关**正下方**，读起来像"另一个功能"；用户要求"在右侧展开"。同时功能名只有 `结构闸门（rtl-gate）`，用户要求带上论文编号 `2610.11030`（R37） | 两条通用规则：① **"某开关打开后才出现的选项"要与主开关同一行、在右侧**（用 `.cfg-inline` 包起来，只在开启时渲染）；② **集成第三方能力要在功能名后标出处**（论文号/项目名），用户才能判断它的来源与可信度。⚠ 测试侧：配置页有**分页签**，断言配置行之前必须先切到对应页签（否则读到 `null`，断言会"假失败"） | **给"已有工具"做前端集成，先看本仓有没有现成的扩展位** | rtl-gate 要做成 RTLCockpit 的一个功能，本来可以走"宿主端点 + 外部进程"（需重启 `dsh web` + 机器有 python3）。但本仓已有**增强模块框架**（`cfg.enhancements` + SpecLens 先例：配置页勾选 + 状态栏指示灯 + 右侧独立页签），照抄即可，且**零运行时依赖、离线可用**。R36 | 集成第三方工具前先问三句：① 本仓有没有同类扩展位？② 能不能不引入外部进程/依赖？③ 结果要不要"点着跳到源码"（本仓已有 `onReveal` 通路）？ |
| **`tsc` 报错会阻断 `build-plugin.sh` → UI 回归跑的是旧产物（假绿）** | 本轮负向验证又踩了两次：补丁让类型不过 → `构建=2` → UI 依旧全绿，看起来"抓不住"实则根本没跑新代码（R36） | 负向验证的固定动作：**改实现 → `npm run check`（必须 0 error）→ `build-plugin.sh`（看退出码）→ 跑 UI → 恢复 → 重建**。任何一步非 0 时，UI 结论一律不可信。另外负向补丁要**类型安全**（例如把默认值改成相反、把返回值改成失败），不要写 `if (true) return` 这种会被 TS 判为不可达的写法 |
| **断言行不要以 `(` 开头（ASI 坑，本仓踩过多次）** | RT-N30 里写 `(gateAfter.file || '').includes(...)` 作为一条独立语句 → 上一行的 `const gateAfter = await ...` 被 ASI 接成了**函数调用**，于是报 `Cannot access 'gateAfter' before initialization`（TDZ），看起来像玄学错误（R36） | 断言条件先赋给一个具名变量（`const jumped = ...`），或用前置 `;`。这是本仓已知坑的**第三次**复发——写多行断言时条件反射地检查行首字符 | **控件位置也是需求的一部分** | R34 把「复制」按钮插在 `.vibe-content` 最前面 → 显示在正文**上方**；用户立刻要求"复制按钮放在一段话的下方比较好"（R35） | 时间/操作类控件要和它作用的**对象**对齐：作用于"上面这段内容"的按钮放在内容**之后**，作用于"整条消息"的元信息（角色、tokens）放在内容**之前**。教训：写 JSX 时我按"顺手插在 map 之前"实现，没按**阅读顺序**检查。⚠ 位置类断言必须用 `getBoundingClientRect` 比较**几何位置**（DOM 顺序正确 ≠ 看起来对） | **剪贴板是"两条路径 + 会静默失败"的 API** | 代码块复制原来写的是 `void navigator.clipboard?.writeText(code)`（R34 之前）：① `navigator.clipboard` 只在**安全上下文**（https/localhost）可用；② 可能因权限被拒而 reject；③ 失败时**什么都不显示**，用户以为界面坏了 | 复制一律走一个注入依赖的纯函数（`core/clipboard.ts`）：先 `writeText`、抛错或缺席就回退到临时 `textarea` + `execCommand`，两条都不行才返回失败；**界面上必须把成功/失败都显示出来**（"✓ 已复制" / "复制失败"）。依赖注入的好处：成功、回退、双失败三种情况都能在冒烟里测到（不必碰真剪贴板） |
| **剪贴板是跨运行共享的测试环境陷阱** | UI 回归里断言"点击后剪贴板 == 内容"时，若复制**没有生效**，读到的会是**上一次运行残留**的内容 —— 断言照样绿（R34 的负向验证暴露：把复制改成永远失败后，内容断言仍然通过） | 断言前先写入**哨兵值**（`__RTL_SENTINEL__`），再点复制、再断言内容已被替换成期望值。同类共享外部状态（剪贴板、文件系统、localStorage）都要先"置初值"再断言 | **"能做"和"看得出能做"是两件事** | R30 把跳转做完了（F12 / Ctrl+点击都能跳），但界面上没有任何线索，用户反馈"鼠标扫过例化模块没有颜色变化，使用者根本不知道可以跳转"（R31）。可发现性不是装饰——没有线索的能力等于不存在 | 有"可交互位置"的功能必须配线索。这里用 Monaco 的 `links: true` + `LinkProvider`：把可跳位置渲染成链接（**常显下划线** + 悬停提示"Ctrl+点击 / F12：跳到 X（文件:行）"）。注意 Monaco 0.52 的 `mouseStyle` **没有 `pointer`**（只有 text/default/copy）→ 手型光标做不了，别在这上面浪费时间；另外 LinkProvider **只提供视觉**，实际导航仍走自己的通路（`ILink` 没有 `opener`，传 `url` 会变成"打开外链"） |
| **`&nbsp;` 与"隐藏的 hover 文本"两次坑** | ① Monaco 行内代码与 hover 提示里的空格是 `\u00a0`（不换行空格）→ 任何 `textContent.includes('a b')` 都会失败；② Monaco 的 hover 容器是**预建后复用**的，隐藏态的 `innerText` 为空，但 `textContent` 里有内容（R31 两处都实测踩到，断言先红） | 与 Monaco DOM 打交道时：字符串比较前一律 `.replace(/\u00a0/g,' ')`；读 hover 提示用 `textContent` 而不是 `innerText`；断言优先用**确定性信号**（例如"可跳的词有 `detected-link` 类且 `text-decoration-line: underline`"，不需要悬停就能测），悬停提示作为补充断言 | **编辑器里的"符号跳转"不要交给 Monaco 的 DefinitionProvider** | 本仓 Monaco 的 model 是**按需创建**的（只有打开过的文件才有 model）。若注册 `registerDefinitionProvider` 并返回目标 `Uri`，Monaco 会走它自己的 model service 去"打开"那个 Uri —— 没 model 时跳到空编辑器（R30） | 自己解析"目标文件 + 行号"，再走 App 既有的跳转通路（`openFile` + `setReveal` → `revealLineInCenter` + `setPosition`）。好处：与框图跳转/跟随语义完全一致，且解析逻辑（`core/definition.ts`）是纯函数、可冒烟。触发用 `editor.addAction`（F12）+ `onMouseDown`（Ctrl/Cmd+点击） |
| **取词（`getWordAtPosition`）有三个真实空洞** | ① 用查找框跳过去时 Monaco 会**选中**匹配串，而 `getPosition()` 给的是选区**末尾**（`w_mid[0]` 末尾是 `]` 之后）→ 取不到词；② 光标停在词尾同理；③ 测试里点击 Monaco 的 token span 时，span 可能带**前导空格**，点在 x+2 上取到的是空白列（R30 两处都实测踩到） | 取词顺序：**有选区 → 用选区起点**；否则光标处；再回退一个字符。测试侧：Monaco 行内空格是 `\u00a0`（`&nbsp;`），任何 `textContent` 匹配前先 `.replace(/\u00a0/g,' ')`；点击坐标按 `(前导空格数 + 1) × 字符宽` 偏移到**词本身** |
| **`plugin-host` 之外的改动都不需要重启，但"产物"必须重建** | 本轮（R28/R29/R30）全是 `src/**` 改动：只要 `build-plugin.sh` 重新打包 + 浏览器刷新即可生效；但**忘了重建就会拿着旧产物跑 UI 回归**（本轮负向验证又踩到一次：改完没构建，UI 依旧全绿 = 假验证） | 负向验证的固定动作序列：改实现 → `npm run check`（类型必须过）→ `bash scripts/build-plugin.sh` → 跑 UI 回归 → 恢复 → 重建。类型不过时构建会失败（`构建=2`），此时**任何 UI 结论都不可信** | **agent 循环"跑满步数"和"答完了"是两种结束** | 工具循环到顶时原来只是往气泡里追加一句"已达工具步数上限（6 步），如需继续请再问一句"——**模型根本没机会作答**，用户拿不到任何结论（R29）。实测（真实模型 + 真实工程）稍宽的问题会让模型连续 **6–8 步只调工具、0 字文本** | 循环退出时区分两种情形：`pendingTools` 为真（因达上限/被停止而退出）→ 必须补一次**收尾请求**（不下发工具 + 明确要求"直接基于已读到的内容作答"）。真机验证：6 步工具后收尾能拿到 3000+ 字带文件行号引用的答复。另外：上限默认值要按**实测**定（6 → 12），并用 config 迁移只改"仍是旧默认值"的存档 |
| **中止（AbortSignal）可能以"error 帧"而不是异常的形式回来** | 点「停止」后 fetch 被 abort，provider 会把这个 AbortError 转成 `{type:'error', message:'signal is aborted without reason'}` 帧 —— 若只在 `catch` 里判断 `signal.aborted`，用户会看到一条莫名其妙、像 bug 的报错（R29 实测踩到，UI 断言先红） | 中止要在**两条路径**上都识别：`catch (e)` 里看 `signal.aborted`，以及 `chunk.type === 'error'` 分支里同样判断（真中止就跳过报错，循环结束后统一写一次"已停止"，用 flag 防重复）。断言直接查气泡文案：必须是"已按你的要求停止本轮"，不能是 `aborted` |
| **同一个 DOM 区域里加按钮，会打坏按"第一个匹配"写的断言** | 生成期间新增「停止」按钮后，RT-N14 里 `document.querySelector('.vibe-input .mini-btn')`（首个）取到的不再是发送按钮 → 老断言红（R29） | 断言用**语义化选择器**（`.mini-btn.primary` / `data-testid`），不要用"第几个"；新增同级按钮时，顺手 review 同区域的既有断言 | **多页签 = 集合；用户要的常是时序** | 编辑区原来列"打开过的文件"作为页签，文件一多就要横向滚着找；用户要的是"回到刚才看的那个文件"（R28）。改成「◀ 上一个 / 下一个 ▶」走浏览历史后，语义更贴近动作 | 做导航类 UI 先问"用户是按**集合**找还是按**时序**找"。历史模型用**单一状态** `{list, idx}`（两个 useState 很容易不同步）：显式打开才入历史、按钮切换不入历史、入新历史截断"前进"分支（浏览器语义）；历史上限（本例 50）防无限增长 |
| **Monaco 的 model 缓存 ≠ 视图状态缓存** | 本仓已按文件 `createModel`（内容不丢），但**滚动位置与光标不随 model 自动保存** —— 切回来会跳回第 1 行。用户明确要求"保留上一个文件浏览的行位置" | 用 `editor.saveViewState()` / `restoreViewState()` 按文件存，**保存时机必须在 `setModel` 之前**（换完 model 再存，存的就是新文件的空状态了）。断言要测"滚动后切走再切回，顶部行号一致"，并且**要有一个对照文件**（否则"始终第 1 行"也能蒙混过关） |
| **对已禁用的按钮用 Playwright `page.click` 会超时** | 边界用例（一路回退到最早的文件）里，按钮一旦 `disabled`，`page.click` 会一直等它可用 → 30000ms 超时把整轮 UI 回归拖挂（R28 踩到） | 边界遍历用 DOM 派发：`if (b.disabled) return false; b.dispatchEvent(new MouseEvent('click', {bubbles:true}))`，并在循环里 `break` | **"先登记、后改字段"会留下陈旧索引** | `buildProject` 里原本先 `registerNode(node, parent)`（此时 `node.file` 还是"例化所在文件"），随后才 `node.file = def.file` 改成"定义所在文件" —— 于是 `nodesByFile` 里 `i_ep_act_ingress` 挂在 `ep/ep_fpga_top.sv` 下，而它自己的 `file` 是 `ep/ep_act_ingress.sv`。信号流向按 `flowMod.file` 查作用域查不到 → 点信号只画一个空模块框（R27，用户报"没有前一级和后一级了"） | 凡是"多份结构互为索引"的地方，**登记/建索引必须晚于字段定稿**；否则索引与被索引对象不一致，而且**只有跨文件的条目才暴露**（同文件例化恰好键相同，测不出来）。加断言时要用**跨文件例化**的夹具（`top.v` 例化 `child.v` 里的模块），并直接断言不变量"每个节点都能用它的 `file` 找到自己"。⚠ 该索引的两个消费方（App 时钟域、信号流向作用域）要的都是"定义文件"语义，所以修索引而不是在各处打补丁 |
| **尺寸按 A 算、内容按 B 渲染** | 流向图起点模块的框：高度按 `stages` 算（撑到 432px），但框内逻辑的渲染分支只覆盖 `tone === 'box'`（非起点模块），起点的 `tone` 是 `'root'` → **框撑高了却空白**，看不到被点选的信号（R27）。这种"看起来生效了一半"的现象最迷惑人 | 看到"元素尺寸/状态变了但内容是空的"，先查**同一份数据有没有分叉到两个渲染分支**（`isBox` vs `isRoot`）。修的时候顺带对齐语义：起点框要**总是展开**，且第一行放**用户刚点选的那个信号**（否则"显示了但不知道显示的是哪个信号"） | **"让用户选"不如"跟着用户的上下文走"** | 信号流向原本要用户先在**下拉**里选模块，与"在左侧看代码"的实际工作方式脱节；用户要求改成"左侧点哪个 module，右侧跟随"，并把下拉的位置换成**冻结按钮**（R26） | 跟随类交互要处理三件事：① **来源**（这里用 App 已有的"当前模块"：文件树打开的文件 + 光标所在行 → `moduleForFile`）；② **断线兜底**（光标移出代码区时 `current` 为空 → 记住"最后一次跟随目标"，避免整块图空白）；③ **冻结语义要精确**（用户原话是"右侧就不跟着改变 module 了" → **只冻 module**，固定期间信号仍可切换；把 module+signal 都冻住是过度实现）。状态要在界面上可见（`跟随左侧：xxx` / `📌 xxx`），否则用户不知道现在是哪种模式 | **用一个"必然为 0"的判据做准入，会永久排除一整类对象** | 信号流向的模块下拉只列"实例间有 data 类连线的模块"：真实工程 66 个模块只列出 14 个，而 `ep_msg_demux` / `ep_act_ingress` 是**叶子模块（0 个子实例）**，data 连线数恒为 0 → 用户永远选不到它们（R25）。用户的原话是"信号流向中的 module 数量发现不是很足" | 凡是"筛选/准入"条件，都要先问：**这类对象在这个判据下是否恒为 0？** 是的话就等于把它们排除在外。修法是列**全部**对象、把差异放到**标注**里（`（58 条连接…）` / `（主线信号 2 · 共 41 个信号）`），而不是用判据决定"存不存在" |
| **改"呈现方式"前先和用户对齐落点** | R23（结构视图画实例连线）与 R24（结构视图按主线分层布局）连续两轮被用户否掉并**整体回退**："这个连线效果不太符合我的想法""这个修改不好，还是回退吧"。真正被接受的落点是：主线判别放在**信号流向**里（那里本来就有"选模块 → 选信号"的模型），结构视图保持纯层次（R25） | 用户说"看不出来 X"时，先确认**他想在哪个视图、用哪种方式看到 X**，再动手；布局类改动影响面大、返工成本高，优先在**已有选择器旁补小能力**。另外：功能回退时，被撤掉的断言要**用新行为的断言顶上**（红线只允许断言净增：本例撤 5 项冒烟 + 10 项 UI，补 10 + 12，净增 5 / 2） |
| **客户端→宿主与宿主→模型是两套消息形状** | 客户端发的 `extraMessages` 用 `toolCalls` 字段（成对 `toolCallId`），转成 dsh 原生 `tool-call` 内容块 / `tool-role` 消息是**宿主**的事。UI 回归断言写错过一次（在客户端请求体里找 `tool-call` 块），实际那一层还没有块结构 | 断言要**贴着被测的那一层**写：客户端边界查 `toolCalls`，宿主转换查冒烟里的 `toRequestMessages`。守住：RT-N19（客户端）+ RT-M15（协议） |
| **"确定性模板"会被当成"功能描述"** | `describe.ts` 生成的其实是**结构事实**（端口数/子实例/逻辑分组），UI 却把它标成「功能描述」——用户读到的自然"只有接口没有功能"（R22）。要真正描述功能只能**读代码**，也就是必须调用模型 | 模板与语义描述要**分开呈现**：模板作"结构概览"（折叠保留，它是可靠的），语义描述由模型产出并标注来源（「AI 分析」+ 时间/模型）。模型产出必须**可缓存 + 可失效**（源码指纹）与**容错解析**（模型爱加解释/围栏），否则一次坏输出就会污染界面 |
| **连线端点映射要递归穿过包装** | 只按"直接子节点"收集实例时，被 generate 组框包住的实例不在映射里 → 它们的边**静默不画**（实测少了 2 条主线边，看起来像"链断了"） | 收集可见实例时一律**递归**（`collect()` 穿过 `genGroup`/`groupMembers`），并在 UI 回归里用带 generate 的夹具守住 |
| **结构视图的坐标系容易搞错** | d3.tree + `translate(d.y - NODE_W/2, d.x - NODE_H/2)`：D3 的 `x` 映射到 **SVG 的 y**（自左向右的树），所以节点中心是 `(d.y, d.x)`——写连线时若按 `(x, y)` 直接用，线会画到完全错的地方 | 在结构视图里画任何"节点之间的东西"之前，先确认坐标系（本仓里 `npos` 就是唯一口径，别在渲染处再算一遍） |
| **一次分析整个工程要考虑"贵"与"慢"** | 66 个模块逐个调用模型既慢又贵；而一次性塞进一个请求又会超上下文 | 按**批**（默认 8 个/次）串行调用 + 进度显示 + 可停止；每批严格 JSON 输出便于增量落库；解析时**丢弃本批之外**的模块名（防止模型串批）。守住：RT-N20 |
| **浮层会挡住工具条** | 模块详情是覆盖在右侧面板上的浮层：UI 回归里点工具条按钮被它"拦截指针事件"（Playwright 报 subtree intercepts pointer events）。Esc 只对**信号弹窗**生效，模块详情的关闭只能点它自己的 ✕（R22 测试踩到） | 写 UI 测试时先确认浮层已关（或先测不带浮层的路径）；产品上若希望 Esc 也关详情，需要把 Esc 处理提升到详情面板本身 |
| **"挂载时还算不出来的默认值"** | 文件树展开状态的初始化 `loadExpanded(projectRoot, tree)` 在挂载时执行，那时 `tree` 还是空的 → 得到**非 null 的空集合** → `prev ?? …` 的初始化分支永远走不到；持久化再把空集合写进 localStorage，**下次更不会展开**（R17：真实工程 13 个目录全折叠） | 凡是"依赖异步数据的默认值"，判据要用**是否有存量**（有没有存过）而不是"当前值是否为 null"；初始化完成前**不要落盘**。守住：RT-N17 |

---

## 8. 当前未完成 / 可继续的方向

| 项             | 说明                                           | 入口                                             |
| ------------- | -------------------------------------------- | ---------------------------------------------- |
| **重启后待补的验证（P1a-1/2 的线上闭环）** | 代码与产物已就绪（见 `测试记录.md` 第 11 条），但宿主模块代次必须重启才更新：**P0-6/P0-7 全绿、`health.mode=in-process`、手工对话看到实测 ↑/↓ 与缓存命中率、顶栏"进程内"标记、中途取消** | `regression/测试记录.md` 第 11 条「未通过/遗留」 |
| **P1：进程内模型调用 + 退役 `rtl` profile** | P1a-1/2/3 已完成；剩 **P1a-4**（`rtlTools` 三个只读工具，默认关闭）、P1b（文档标 legacy）、**P1c（删 spawn 路径、退役 `rtl` profile —— 漂移根源）** | `RTLCockpit P1 设计稿 v1.md`（决策 D1–D5 已决） |
| **6d LLM 深入** | 模型侦测展示、SpecLens LLM、LLM 吐槽、LLM 总量建议          | 模型环境已就绪，遵守红线 4；与 P1 共用 `ctx.llm`                    |
| 时钟域推导增强       | 经 MUX/gating cell 传递的时钟目前可能落“未知域”            | `clock.ts` `derivePortDomains`                 |
| 信号流向细化        | 按信号名过滤连线、只显示选中节点上下游、微观视图过滤 `integer i` 类循环变量 | `signalChain.ts` / `DiagramPanel.tsx` flowView |
| Verilator     | Linux 命令规划已保留，装好二进制即可启用                      | `core/sim.ts`                                  |
| 打包发布          | 目前是本地 link 安装，未做 npm 发布/版本化                  | `rtlcockpit-plugin/package.json`               |
| 静态站点本身的认证 | 现在只对 API 面加围栏（静态不是数据面）。若将来把用户工程内容嵌进 HTML 模板，就必须连文档请求一起纳入 | `plugin-host/entry.ts` `trustRejection`        |

---

## 9. 交接自检清单（换机器后照着做）

- [ ] `npm install` 通过，`npm run test:smoke` **379 项全绿**（并自查断言数基线）
- [ ] `npm run check`（前端 + **宿主/中间件**两套类型检查）均通过
- [ ] `npm run build`（tsc + vite）通过
- [ ] `node regression/plugin-contract-check.mjs` **39 项全绿**（离线：Config schema、路由注册、认证边界、**消息形状**、零工具面、取消）
- [ ] `dsh --profile rtl "1+1=?"` 能回答，且模型与主 profile 一致
- [ ] `./scripts/build-plugin.sh` 产物齐全（lib/static/sample-rtl）
- [ ] `dsh plugin --profile web add <插件绝对路径>` 成功，**重启 `dsh web`**，然后逐项核对：
  - [ ] `COOKIE=$(node regression/dsh-cookie.mjs)`；`curl -H "Cookie: $COOKIE" localhost:3080/api/rtlcockpit/vibe/health` → 200 且 `"mode":"in-process"`
  - [ ] 同一条 health **不带 Cookie** → **401**（认证边界生效，不是 DSH 那套的 401）
  - [ ] `curl -o /dev/null -w '%{http_code}' localhost:3080/rtlcockpit/` → **200**（若为 404 → fiber 没激活，查 `plugin_manager list_plugins` 的 `fiberPhase`）
  - [ ] `bash regression/api-regression.sh` 全绿（RT-M01…M12）
- [ ] 浏览器打开 `http://127.0.0.1:3080/rtlcockpit/`，右下角能看到 🧭 按钮
- [ ] 用真实工程验证：文件树、框图四视图、信号弹窗编辑、Vibe Coding 绿灯 + 顶栏「进程内」标记

---

## 10. 换机器 / 换人：资产清单与开工步骤

> **先看这一节。** 仓库里**只有源码、文档、回归体系**；插件产物、依赖、DSH profile、
> 凭据、真实回归工程都**不在 git 里**，新机器必须重建，否则门禁会 SKIP 或跑不起来。

### 10.1 什么跟仓库走（`git clone` 即得）

- `rtlcockpit/{src,plugin-host,vite,scripts,public,package.json,tsconfig*.json}`
- `RTLCockpit_doc/**`（产品手册、交接说明、实施计划、P1 设计稿）
- `regression/**`（清单、测试记录、run-all/invariants/core-regression/ui-regression/api-regression、
  `plugin-contract-check.mjs`、`inprocess-live-check.mjs`、`dsh-cookie.mjs`、`baseline.json`）
- `rtlcockpit-plugin/{package.json,cordis.patch.yml,README.md,LICENSE}`（**包清单**在 git 里）

### 10.2 什么不跟仓库走（新机器必须重建）

| 项 | 重建方式 | 不做的后果 |
| -- | -------- | ---------- |
| `rtlcockpit/node_modules` | `cd rtlcockpit && npm install`（**不要**从旧机拷，原生包不兼容） | 什么都跑不了 |
| `rtlcockpit/dist`、`rtlcockpit-plugin/{lib,static,sample-rtl}` | `cd rtlcockpit && ./scripts/build-plugin.sh` | 插件不完整、页面空白 |
| `regression/.tools/`（Playwright + Chromium，~285MB） | `bash regression/setup-ui.sh`（需联网） | **P0-6 会 SKIP** |
| **真实回归工程**（仓库外！）`/home/killzone/work/FFN/rtl_prj_0929_morning/rtl_prj/rtl`（65 文件 / 235 实例） | 一并拷到同路径，或设 `RTL_REG_PROJECT=<路径>` | **P0-5 会 SKIP、P0-6 退回示例工程**（R1 的防线等于没了） |
| DSH 本体 **0.2.0-rc.2** | 按原方式装/npx；**版本要钉住** | 0.1.x 与 0.2.x 的插件契约不同（`Config` schema、浏览器认证），换了版本行为会变 |
| profile `web` / `rtl` 的 bundle 与 patch | 见 §10.4（**必须重建**） | 插件不被加载、模型不对 |
| `~/.dsh/.credentials.yaml` 里的 API Key（`DEEPSEEK_API_KEY` / `ARK_AGENT_PLAN_CN_API_KEY`） | 在新机器重新配置（**不要把旧机凭据文件当通用资产传播**） | 模型调用 401 |
| 端口与服务 | 人手动 `dsh web` | — |

### 10.3 新机器开工步骤（照序做）

```bash
# 1) 取仓库与"仓库外"的真实回归工程
git clone <repo> fpga_work_plant && cd fpga_work_plant
#     并把 rtl_prj_0929_morning/rtl_prj/rtl 放到同路径（或记下新路径备 RTL_REG_PROJECT）

# 2) 前端依赖
cd rtlcockpit && npm install

# 3) 装好 DSH 0.2.0-rc.2，先让它能起（会打印带 token 的登录地址）
dsh web --host 127.0.0.1 --port 3080 --no-open

# 4) 重建两个 profile（见 §10.4 的两段 YAML），并装入 provider 与插件
dsh plugin --profile web add @volcengine/ark-plan-api
cd .. && ./rtlcockpit/scripts/build-plugin.sh
dsh plugin --profile web add "$(pwd)/rtlcockpit-plugin"

# 5) 重启 dsh web（宿主端只在进程启动时加载一次；重启请人在终端做）
#    然后核对三条（详见 §5 的"怎么一眼看出插件是否真的激活了"）
COOKIE=$(node regression/dsh-cookie.mjs)
curl -s -o /dev/null -w '%{http_code}\n' localhost:3080/rtlcockpit/                        # 期望 200
curl -s -o /dev/null -w '%{http_code}\n' localhost:3080/api/rtlcockpit/vibe/health         # 期望 401
curl -s -H "Cookie: $COOKIE" localhost:3080/api/rtlcockpit/vibe/health                       # 期望 "mode":"in-process"

# 6) 离线契约（不用起服务、不花 token）—— 先过这个再谈别的
node regression/plugin-contract-check.mjs        # 期望 39/39

# 7) 回归门禁（P0-6 需要先 setup-ui.sh）
bash regression/setup-ui.sh
bash regression/run-all.sh                       # 期望 8 PASS / 0 FAIL / 0 SKIP

# 8) 真机链路实测（会花 token，约 2 轮小对话）
node regression/inprocess-live-check.mjs         # 期望 15 通过 / 0 失败
```

> 想在不重启主实例的前提下验证新宿主端：`dsh web --host 127.0.0.1 --port 3099 --no-open`，
> 然后 `RTL_REG_BASE=http://127.0.0.1:3099 bash regression/run-all.sh`。
> **杀实例要按端口定位**（见 §7 最后两条）。

### 10.4 必须重建的 profile 配置（原样抄）

`~/.dsh/profiles/web/package.json` 的 `dsh.profile.bundles` 至少包含：
`@deepseek-ai/dsh-base`、`@deepseek-ai/dsh-web-app`、`dsh-drop-caret`、`dsh-webview-clipboard`、
`@volcengine/ark-plan-api`、**`rtlcockpit`**。

`~/.dsh/profiles/web/cordis.patch.yml`（模型与 provider；`rtlcockpit` 的部署策略旋钮也在这里）：

```yaml
- insert:
    - id: token-stats
      name: dsh-token-stats
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: deepseek-official
    model: deepseek-flash
    reasoningEffort: high
- id: llm-deepseek
  name: "@deepseek-ai/dsh-llm-deepseek-api-key"
  config:
    models:
      - id: deepseek-flash
        name: DeepSeek-V41-Flash
        contextWindow: 1000000
        inputModalities: [text, image]
        systemPromptUpdate: in-history
# ---- RTLCockpit 部署策略（可选；不写则全用默认值）----
# - id: rtlcockpit
#   name: rtlcockpit
#   config:
#     useInProcessLlm: true
#     requireBrowserAuth: true
#     rtlTools: { enabled: false }
```

`~/.dsh/profiles/rtl/cordis.patch.yml`（**P1c 退役前的兜底链路**；模型与主 profile 不一致会在 UI 上
报"⚠ 模型不一致"，这正是 P1c 要消除的漂移）：

```yaml
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: ark-agent-plan-cn
    model: doubao-seed-evolving
```

### 10.5 当前状态一句话（2026-09-30 交接时点）

- **门禁 8/8 全绿**（含真实浏览器 UI、插件 HTTP、离线契约 39/39）；冒烟 379；红线 10/10。
- **进程内链路已真机验证**：真实回答、真实 `usage`、`replayState` 往返、中途取消；
  首字节 **824ms**（对比 spawn 时代的 3–4s 冷启动）。
- **本机 `:3080` 实例落后一版宿主端**（验证是在隔离实例 `:3099` 上做的）→ 重启即一致。
- **待做**：P1a-4（`rtlTools`，默认关闭）→ P1b（文档标 legacy）→ **P1c（删 spawn、退役 `rtl` profile）**；
  之后是用户选定的"分析能力深化"（信号流向细化 / 时钟 MUX 推导 / Verilator）。
- 最新两条记录：`regression/测试记录.md` 第 11、12 条。
