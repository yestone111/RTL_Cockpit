# RTLCockpit 开发进度与交接（新会话入口）

> **新会话请先读这一份**（3 分钟），再读 `AGENTS.md`（强制流程）。
> 维护约定：每次改动后**更新本文件 §2 的状态行与 §5 待办**（其余章节按需补）。

---

## 1. 先建立上下文（照抄即可）

```bash
cd /home/yeshi/work/RTL_Cockpit_work/fpga_work_plant
cat AGENTS.md                       # 强制流程：每次改动六件事
RTL_REG_PROJECT=/home/yeshi/work/FFN_ACHRONIX/qwen3_235b/rtl_prj/rtl bash regression/run-all.sh   # 交付前必跑（0 FAIL）
```

- 应用源码：`rtlcockpit/`（`src/core/**` 纯逻辑、`src/ui/**` 界面、`plugin-host/**` 宿主端）
- 构建产物：`rtlcockpit-plugin/`（`rtlcockpit/scripts/build-plugin.sh` 生成，**不要手改**）
- 生效方式：`src/**` 改动 → `build-plugin.sh` + 浏览器 **Ctrl+F5**；`plugin-host/**` 改动 → **必须重启 `dsh web`**
- 不许自己重启 `dsh web`（会杀掉当前会话）

## 2. 当前状态（**本行需要每次改动后更新**）

| 项 | 值 |
| --- | --- |
| 最新提交 | `a50e0a0` docs(交接): 新增《RTLCockpit 开发进度与交接》 |
| 最近门禁 | **8 PASS / 0 FAIL / 0 SKIP**，构建号 `2611180745`（状态机图 R58：条件画在图上 + 右侧专用列 + 自动仿真 P2b：只读 LCOV + 热图 + 未覆盖行跳转，见 `测试记录.md` 第 67 条；产物 `regression/artifacts/20261021-172134`） |
| 断言下限（`regression/baseline.json`）| `smokeMin 896` / `smokeStaticMin 875` / `uiAssertMin 601` / `coreAssertMin 13`（2026-11-18 状态机图 R58 后按纪律上调）· 红线新增 **IN-13**（shell 语法自检） |
| 真实工程基线 | **2026-10-21 重立**：`modules 70 / instances 248 / nodes 1288 / signals 3649 / snippets 10358 / portSnippets 1213`，摘要 `d2b487de` / `54a5d651`（口径＝无命令行宏）。⚠ 工程仍在活跃开发，基线会随你改 RTL 漂移（见 测试记录 第 66/67 条与夜间 P0-5 议题） |
| 工作区 | **有未提交改动**（夜间任务那一版；`git status` 确认后再接手）|
| 夜间调度 | DSH 宿主级 `daily 23:00 Asia/Shanghai` 已建（`schedule-2a431174-…`）；执行器 `rtlcockpit/scripts/night-run.sh`；产物 `.rtlcockpit/night/<UTC日期>/`（gitignore） |

## 3. 增强模块现状（`cfg.enhancements`）

| 开关（配置页标签） | 论文编号 | 状态 |
| --- | --- | --- |
| 结构闸门（2610.11030）| NOMOS | ✅ 15 条规则（`core/gate.ts` 从 Python `rtl-gate` 移植，双向验收对齐）+ 严格模式**真的拦住** AI 改动 + 全工程体检**浮层** + 规则阈值可调 + SDC 选用（R5 生效）|
| 证据与验收（2609.30266 · 2609.20812）| 证据独立采集 / 验收不许自述 | ✅ `core/evidence.ts`：认"结论性自述"→ 对不上独立证据就标「自述，未验证」；AI 消息上 `data-testid=vibe-evidence` 徽标 |
| SpecLens（2609.16729）| SpecLens | ⚠ 只有雏形；**待升级到论文方法**（采样 N 份 → 差分找分歧 → 派生规格约束）|
| **接口时序**（视图，**不挂论文编号**） | — | ✅ 静态推导入口→出口级数（组合 / 寄存 N 拍 / 跨时钟域 / 常量 / 未知）+ **valid 拉高=数据有效 / 拉低=数据无效**（两个时刻都画）；信号清单现在也包含**用户自定义类型**的信号（如 `tRxStateType rx_state;`，R55）。模块详情选中"涉及状态机的信号"时，右侧流向窗**下方**画**状态机图**（静态推导：状态框 + 迁移边 + 条件标签 + 证据行号可点跳转，触及状态高亮；纯逻辑在 `core/fsm.ts`）。右侧工具行有「📊 覆盖率」（P1 只读：读 `<工程根>/.rtlcockpit/coverage/lcov.info`，按文件/模块看行覆盖与未覆盖行，编辑器行级热图；**不在工具里跑仿真**；载入支持**路径输入**（预填 `<工程根>/.rtlcockpit/coverage/lcov.info`，不用翻隐藏目录）；面板里还有「🧪 对当前模块仿真」= 自动生成 wrapper TB → verilator 编译运行 → 回写覆盖率（P2b，`core/tbGen.ts` + `plugin-host/sim-gen-api.ts`；**宿主端点，改了要重启 dsh web**））。右侧工具行有「🔧 define 筛选」（`ifdef 宏设置：框图/信号流随宏重算、被排除代码在编辑器变灰，按工程持久化；纯逻辑在 `core/preprocess.ts`）。编辑器「F12/Ctrl+点击」现支持**三类**：例化 module、`` `include `` 文件、**声明在 include 文件里的信号**（2026-10-16，R49；同文件信号仍不带线）。详情页「📈 接口时序」弹**上下两窗**示意波形（共用时间轴、出口标 +N 列；valid 段式＝1 空→拉高→3 列→……→3 列→拉低→1 空；复位按极性画成"释放后一直保持"，极性由 边沿 > 带赋值的条件 > 名字 三层证据判定）；**默认开启、不进增强模块列表**（用户口径 2026-10-12）；**是推导不是仿真**（真波形待做：自动生成 wrapper TB → VCD） |
| TokenStats | — | 既有 |

**硬性约定：新增增强模块的开关标签必须带论文编号**（像「结构闸门（2610.11030）」）。

## 4. 本轮（2026-10-01 ~ 10-12）做过什么（R21 → R47）

> 完整表见 `regression/回归清单.md` §5；每条含"现象 / 根因 / 现在由谁守住"。
> 逐轮细节见 `regression/测试记录.md` 第 30–55 条。

- **R21–R32** 结构框图与信号流向：连线效果回退（框架图不带连线）／流向图点信号显示"该信号在模块框内"／多文件页签改上下文件切换（保留行位置）／工具步数上限 → 强制收尾／编辑器内跳转（F12、Ctrl+点击、例化/include）
- **R33** 跳转与下划线**收窄**：只保留 `` `include `` 与例化模块（用户："其他的不必要带下划线，不必要可跳转"）
- **R34–R35** 每条消息**一键复制**（含代码块原文，成功/失败都有反馈）；按用户要求移到**正文下方**
- **R36** 接入 **rtl-gate** 当增强模块（Python 15 条规则 → TS 移植，逐 hit 全字段对齐 + 双向验收）
- **R37** 增强模块功能名**带论文编号**；「严格模式」移到主开关**右侧同一行**
- **R38** **R5 用上 SDC** + 规则阈值可调（打开闸门后列出 15 条规则）
- **R39** 闸门改成 **AI 输出前的约束**（审核面板内嵌；严格模式禁用「同意修改」）+ 全工程体检改**浮层**
- **R40** 信号流向：只画**该信号经过的级**（分叉即停）+ 下一级模块**自动展开**
- **R41** 信号分组：**时钟 / 复位 / 捆（自定义类型）/ 数据主线 / 其它** 五组
- **R42** 端口解析支持**用户自定义类型**（`input t_ffn_pl_route i_rt_pl` 以前被静默丢掉）
- **R43/R44** 名字含 `data` 一律归**数据主线**；捆信号带数据因素时**同时**进数据主线
- **R45** 合入外部补丁（**大工程打不开**：过滤扩展名 / 容错读取 / `syntmp` / 宿主 32 MB 护栏 / 扫描文案）+ 保留 `.sdc` + 修 `sdcFiles` 未传给 `ConfigPage`
- **R46** 增强模块 **P0「证据与验收」**（2609.30266 · 2609.20812）
- **R47** 修**白屏**：`loadConfig` 嵌套配置需要**二层合并**（旧存档点开闸门就崩）

## 5. 待办（按优先级）

1. **P1 会话回放（2609.20625 Chronicle）** —— 把一次 AI 会话＋工具调用录制成**可回放用例**，一键重放做回归（接现有回归体系；开关标签 `会话回放（2609.20625）`）
2. **P2 升级 SpecLens 到论文方法（2609.16729）** —— 采样 N 份 → 差分找分歧 → 派生规格约束（现有开关标签已带编号）
3. **夜间自动开发** —— ✅ **已落地**（2026-10-12，见 `回归清单.md` §Q、`测试记录.md` 第 56 条）：
   - **DSH 侧（调度）**：profile 的 `dsh.profile.bundles` 已加 `@deepseek-ai/dsh-experimental-schedule-bundle`
     （**热生效、不用重启**；客户端 UI 刷新页面即可见）；已建 `daily 23:00 Asia/Shanghai` 任务
     `schedule-2a431174-0ac3-4247-831d-426c40b4e777`，prompt 就是 `night-run.sh --prompt T1` 的正文
   - **RTLCockpit 侧（跑什么 + 护栏 + 记录 + 展示）**：`src/core/night.ts`（模板/提示词/运行记录）、
     `nightGuard.ts`（守护清单）、`nightBudget.ts`（预算熔断）、`nightReport.ts`（报告 + 退出码）、
     `scripts/night-run.ts|sh`（执行器：worktree 隔离 + 用主 checkout 的门禁与基线 + 报告落盘）、
     `plugin-host/night-api.ts` + `/api/rtlcockpit/night/status`（**只读**）、`ui/components/NightPanel.tsx`（浮层）
   - **日常操作**：看模板 `bash rtlcockpit/scripts/night-run.sh --list`；看提示词 `--prompt T1`；
     手动跑一夜 `run T1`（要真实工程回归就带 `RTL_REG_PROJECT=<rtl目录>`）；改/停调度用 DSH 的
     `schedule_update` / `schedule_delete`（id 见上一行）；结果看 `RTLCockpit · 🌙 夜间` 浮层或
     `.rtlcockpit/night/<UTC日期>/report.md`
   - **三处诚实局限**（写在每份报告里）：① worktree 从 HEAD 建 → 未提交改动不在夜间验证范围；
     ② token 预算是**事后判定**（拦得住后续步骤，拦不住已发生的模型调用）；③ 结构闸门只记绝对数，未做隔夜增量对比
   - ⚠ **宿主半改动要重启 `dsh web`**：夜间只读端点 `night/status` 是宿主代码，本次新增后**必须重启一次**
     才在线上生效（重启前浮层会如实显示"读取失败"，不是静默空白）
   - **下一步（想做再做）**：T2/T3 的会话侧流程真跑一遍；闸门做"与上一夜对比"；把更多产物纳入面板
4. **设计范围（`.acxprj` / `filelist_*.tcl`）**：解析出 `{文件集合, top}` → 顶层候选优先 + 范围外淡显 + include 精确解析（`.f` 只有 `+define+`，**不用管**）
5. 小遗留：闸门浮层"点命中跳源码"缺端到端断言；`PortDecl.type` 未在模块详情端口表显示；`.f/.tcl` 之外的非 RTL 文本不加载（已定：不做）

## 6. 这个仓库最容易踩的坑（都真实发生过）

| 坑 | 规避 |
| --- | --- |
| **负向验证跑出"假绿"** | 先 `npm run check`（0 error）→ `build-plugin.sh`（看退出码）→ 再跑 UI；任一步非 0，UI 结论不可信（踩过 3 次）|
| 控制台里点不到的按钮 | 别把按钮加在"当前分支不渲染"的位置（右侧页签行会因 SpecLens 开关走两个分支）；**常驻入口放状态栏** |
| 断言以 `(` 开头 | ASI 会把它接到上一行 → 报 TDZ 之类怪错；先赋具名变量 |
| 剪贴板断言假通过 | 剪贴板跨运行共享：断言前先写哨兵值 |
| 断言只查"控件存在" | 抓不住"传参漏了"（`sdcFiles` 就没传给 `ConfigPage`，三个月没暴露）；至少再深一层查"数据对不对" |
| **嵌套配置浅合并** | 新增嵌套字段必须**每一层**兼容（旧存档点开就白屏，R47）；用旧存档形状在**冒烟**里守 |
| 探针/夹具读错字段或方向 | 探针先在"已知为真"的输入上自检；夹具要按**缺陷成因**构造（不是按数量）|
| 外部补丁直接合 | 先 `git apply --check` → 读**语义** → 查"本仓有没有依赖被改掉的行为"（如 `.sdc` 不能被过滤掉）|
| 改分类优先级/允许重叠 | 旧断言会失效 → 按新口径**改写**（不许删）；`IN-06`/`IN-12` 会拦删断言 |

## 7. 新会话开场简报（可直接粘贴）

> 工程 `/home/yeshi/work/RTL_Cockpit_work/fpga_work_plant`。
> 先读 `RTLCockpit_进度与交接.md`（新会话入口）与 `AGENTS.md`（§2 六件事强制），再 `git status` 确认工作区。
> 先做 §5 的第 1 项（P1 会话回放 2609.20625），做完再按顺序推进 §5。
> 硬性：每个增强模块开关标签带论文编号；断言只增不减；每项都要补断言 + 负向验证 + 跑
> `RTL_REG_PROJECT=/home/yeshi/work/FFN_ACHRONIX/qwen3_235b/rtl_prj/rtl bash regression/run-all.sh`（0 FAIL）+ 登记 `Rx` + 写 `测试记录.md`。
