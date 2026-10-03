# RTLCockpit 回归测试体系

> 建立日期：2026-09-29
> 目的：**把已经踩过的回退固化成可重复执行的检查**，任何改动先过门禁再交付，杜绝"改 A 坏 B"。
> 配套文档：`RTLCockpit_doc/RTLCockpit 开发交接与架构说明 v1.md`（红线与已知坑）、
> `RTLCockpit_doc/RTLCockpit 实施工作计划 v1.5.md`（实施记录）。

---

## 0. 为什么要有这个文件夹

本项目已经出现过若干次**"功能回退"**，它们有两个共同特征：**单测全绿、但只在特定条件下暴露**：

| # | 回退现象 | 为什么原有测试没抓到 |
| - | -------- | ------------------ |
| R1 | 单文件多模块时，第 2+ 个模块的信号清单混入别的模块的信号，**点开信号两个窗口都空** | 纯函数单测只喂单模块样本；真实工程（`acx_fp_create_block.sv` 一文件 4 模块）才暴露 |
| R2 | 窄屏（含浏览器高倍缩放）下信号双窗**塌成 14px 缝隙**，表现为"点任何信号都不弹窗且无报错" | jsdom 没有排版引擎，`getBoundingClientRect()` 恒为 0：**能证明"DOM 里有"，证明不了"看得见"** |

结论：**光有单元断言不够，必须同时具备「真实工程数据回归」+「真实浏览器可见性回归」**。
这两层就是本文件夹的核心。

---

## 1. 三层执行策略

| 层级 | 内容 | 何时必须跑 | 耗时 |
| ---- | ---- | ---------- | ---- |
| **P0 门禁** | `run-all.sh` 里标记 P0 的全部检查（类型、冒烟断言、红线静态检查、核心解析/信号回归、UI 可见性、插件 HTTP） | **每一次改动，交付前必须全 PASS** | 约 1–3 min |
| **P1 分层回归** | `回归清单.md` 中按"改动位置 → 必跑项"映射选跑 | 按改动范围，凡清单里标记为必跑的项 | 视项而定 |
| **P2 发布前全量** | 含真实工程全量、插件端到端、仿真实跑、人工 UI 走查 | 交付/发版前 | 约 15–30 min |

> **SKIP 不等于 PASS。** 环境缺失（例如没起 `dsh web`、没装仿真器）会记为 SKIP 并在汇总里显著提示；
> 设 `RTL_REG_STRICT=1` 时 SKIP 直接算失败，用于 CI 或发版前。

---

## 2. 一条命令

```bash
# 在 fpga_work_plant/ 下（或任意目录，脚本自己定位）
bash regression/affected.sh             # 先看：本次改动该跑哪些项（+ 纪律五条）
bash regression/run-all.sh              # 跑 P0 门禁（开头会自动打印上一条的内容）
RTL_REG_STRICT=1 bash regression/run-all.sh   # 严格模式：SKIP 也算失败
bash regression/run-all.sh --list       # 只列出检查项，不执行

# 带真实工程的完整口径（否则 P0-5/P0-7 会 SKIP）
RTL_REG_PROJECT=/home/yeshi/work/FFN_ACHRONIX/rtl_prj_1001/rtl_prj/rtl bash regression/run-all.sh
```

> **给 AI agent / 新人的强制流程在 [`../AGENTS.md`](../AGENTS.md)**（每次改动必做的六件事）。
> 那份文件会被 harness 自动读入，是"纪律不靠人记"的入口。

产物：`regression/artifacts/<时间戳>/` 内含各步日志与 UI 截图，供测试记录留证。

也可只跑单项：

```bash
bash regression/invariants.sh           # 红线静态检查（秒级）
bash regression/core-regression.ts 对应的 bundle 由 run-all.sh 负责；单独跑见 README §4
bash regression/api-regression.sh       # 插件形态 HTTP
bash regression/ui-regression.cjs       # 真实浏览器可见性（需先 setup-ui.sh）
```

---

## 3. 目录说明

```
regression/
├── README.md            本文：流程、门禁、纪律
├── affected.sh          「本次改动 → 必跑项」+ 纪律五条（run-all.sh 会自动调用）
├── 回归清单.md           应该回归测试的全部项目 + 「改哪里必跑什么」映射
├── 测试记录.md           测试记录表（含模板与历史记录）—— 每次改动必须追加
├── baseline.json        自动回归基线：真实工程统计量、解析/信号摘要哈希、断言数下限（smoke/ui/core）
├── run-all.sh           一键 P0 门禁（PASS/FAIL/SKIP 汇总，失败非零退出）
├── invariants.sh        红线静态检查（core 纯度、模型零配置、API 前缀、只读保护、**各脚本断言数下限**…）
├── core-regression.ts   真实工程解析/信号回归（模块/实例数、摘要哈希、双空信号、写回定位率）
├── api-regression.sh    插件形态 HTTP 端到端（静态站点、health、树、只读拒绝写入）
├── ui-regression.cjs    真实浏览器可见性/响应式回归（多视口、双窗宽度与占比、可点节点切换、无 console 报错）
├── setup-ui.sh          按需安装 Playwright + Chromium headless shell 到 regression/.tools/（约 285MB）
└── artifacts/           运行产物（日志、截图）—— 可随时删，不进版本库
```

---

## 4. 环境变量

| 变量 | 默认 | 说明 |
| ---- | ---- | ---- |
| `RTL_REG_PROJECT` | `/home/killzone/work/FFN/rtl_prj_0929_morning/rtl_prj/rtl` | 真实工程回归集（65 文件 / 235 实例）。不存在则该项 SKIP |
| `RTL_REG_BASE` | `http://127.0.0.1:3080` | 插件形态地址 |
| `RTL_REG_STRICT` | 空 | 设为 `1` 时 SKIP 视为失败 |
| `RTL_REG_UPDATE_BASELINE` | 空 | 设为 `1` 时用本次结果重写 `baseline.json`（**仅在确认变化符合预期时使用**） |
| `RTL_REG_APP` | 自动定位 | `rtlcockpit/` 源码目录 |

---

## 5. 新增功能时必须做的四件事（纪律）

> 这是"不再出现功能回退"的执行条款。缺任何一件都视为未完成。
> **同一套条款已写进 [`../AGENTS.md`](../AGENTS.md)**，会被 agent harness 自动读入——纪律不靠人记。

1. **清单加项**：在 `回归清单.md` 里为新功能补一行（回归项 + 自动化方式 + 触发条件）。
   新功能若属于已有一条的范畴（如"新增一个视图"属于"四框图视图"），则补充该条的检查点。
2. **能自动化就自动化**：
   - 纯逻辑 → 在 `scripts/smoke-test.ts` 加断言（本项目已有 399 项，**断言数只能增不能减**，见 `invariants.sh` 的 IN-06）；
   - 影响解析/信号结果 → 会体现在 `core-regression.ts` 的**摘要哈希**上（哈希变化即提示）；
     ⚠ 但**摘选/切片类改动摘要哈希不会变**，必须同时看 `snippets` 计数与定位率；
   - 影响 UI 可见性/布局/交互 → 在 `ui-regression.cjs` 补视口或断言（断言数下限由 IN-12 把守）；
   - **修回退必须补一道"能抓住它"的检查，并把实现切回旧版本验证它确实变红**（负向验证）——
     不会变红的断言等于没补。
3. **写记录**：在 `测试记录.md` 追加一行（含构建号，见下）。
4. **基线只在预期变化时更新**：`RTL_REG_UPDATE_BASELINE=1` 更新后，**必须在记录里写明"基线变化原因"**。
   断言数下限（`smokeMin`/`smokeStaticMin`/`uiAssertMin`/`coreAssertMin`）同理，不允许为了让门禁变绿而下调。

### 构建号怎么拿

构建会注入 `__RTLCOCKPIT_BUILD__`：**浏览器标签页标题 = `RTLCockpit · <构建号>`**，控制台首行也会打印
`[RTLCockpit] build <构建号>`。测试记录里必须写本次构建号，用来证明"测的就是这一版"。

---

## 6. 判定规则

- **PASS**：全部 P0 项 PASS（严格模式下不允许 SKIP）。
- **FAIL**：任何一项 FAIL → 不允许交付；先修复再重跑，记录里保留失败那次的编号与原因。
- **回归判定优先级**：先看 `core-regression.ts` 的摘要哈希是否变化 → 再看断言数是否减少 →
  再看 UI 断言 → 最后看人工项。哈希变了但你认为"符合预期"，必须在记录里解释。
- **修复回退后**：必须在 `回归清单.md` 对应条目上补一个"曾回退"标记，并在 `invariants.sh` /
  冒烟断言 / UI 断言里补一道**能抓住它的检查**（这是本体系的核心闭环）。

---

## 7. 与既有测试的关系

| 既有资产 | 在本体系中的位置 |
| -------- | ---------------- |
| `rtlcockpit/scripts/smoke-test.ts`（237 项断言） | P0 门禁的"冒烟断言"项，原样调用，不重复造轮子 |
| `rtlcockpit/scripts/build-plugin.sh` | P0 门禁的"生产构建"项 |
| 真实工程 `FFN/.../rtl`（65 文件 / 235 实例） | `core-regression.ts` 的回归集 |
| 真实浏览器（Firefox/Chromium 均被封的坑见交接文档） | `ui-regression.cjs` 用 Playwright 的 Chromium headless shell |
