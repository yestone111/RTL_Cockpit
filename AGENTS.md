# AGENTS.md — RTLCockpit 工程（动代码前必读）

> 这是**强制流程**，不是建议。任何改动（哪怕"只改一行 CSS"）都必须走完 §2。
> 详细版：`regression/README.md`（流程）· `regression/回归清单.md`（要跑哪些项）· `regression/测试记录.md`（记录表）。

## 0. 先建立上下文

- `rtlcockpit/` = 应用源码（`src/core/**` 纯逻辑、`src/ui/**` 界面、`plugin-host/**` DSH 宿主端）。
- `rtlcockpit-plugin/` = **构建产物**（`scripts/build-plugin.sh` 生成），**不要手改**，会被下次构建覆盖。
- `regression/` = 回归体系：门禁脚本 + 清单 + 记录 + 基线。
- 生效方式：纯前端改动（`src/**`）构建后**刷新浏览器**即可；`plugin-host/**` 改动**必须重启 `dsh web`**（DSH 只在进程启动时加载一次插件 JS）。

## 1. 三条命令

```bash
cd rtlcockpit && npm run test:smoke   # 秒级：核心断言（当前 454 项）
bash regression/run-all.sh            # 交付前必跑：P0 八项（类型/冒烟/构建/红线/核心/UI/HTTP/离线契约）
bash regression/affected.sh           # 本次改动该跑哪些项（run-all.sh 开头会自动打印同样的提示）
```

真实工程回归**必须显式给工程路径**，否则 P0-5 / P0-7 会 SKIP：

```bash
RTL_REG_PROJECT=/home/yeshi/work/FFN_ACHRONIX/rtl_prj_1001/rtl_prj/rtl bash regression/run-all.sh
```

## 2. 每次改动必须做的六件事（缺一件 = 未完成）

1. **先查映射表**：`regression/回归清单.md` §1「改了什么 → 必须跑什么」，或直接看 `affected.sh` 的输出。
2. **补自动检查**：修缺陷 / 加功能 → 在 `rtlcockpit/scripts/smoke-test.ts`（纯逻辑）或 `regression/ui-regression.cjs`（可见性、交互）里加**能抓住它**的断言。
3. **做负向验证**：把实现切回旧版本跑一遍，**新断言必须变红**——不红的断言抓不住任何东西，等于没补。
4. **登记回退**：修回退 → `regression/回归清单.md` §5 加一行 `Rx`（现象 / 根因 / 现在由谁守住），并在对应 RT 项打上 `曾回退` 标记。
5. **写记录**：`regression/测试记录.md` 追加一条，含**构建号**（标签页标题 `RTLCockpit · <号>`，构建号按 **UTC**）、门禁汇总、基线变更原因、遗留项。
6. **守基线纪律**：断言数**只能增不能减**（`IN-06` 冒烟 / `IN-12` UI + 核心回归会拦）；`snippets`、摘要哈希等基线只在**确认变化符合预期**时更新，并写明原因。

## 3. 本项目最容易犯的错（都真实发生过）

| 坑 | 规避 |
| --- | --- |
| "只改了一行样式" 不过真实浏览器 | UI/布局改动必须过 `RT-N01…N10` 多视口：jsdom 没有排版引擎，"DOM 里有"证明不了"看得见"（R2/R7） |
| 摘选/切片类改动只看摘要哈希 | `signalDigest` **不含摘选**；必须同时看 `snippets` 计数、`portSnippets`、定位率（R8） |
| 手工跑 `core-regression.ts` 不设 `RTL_REG_DIR` | 它取 `RTL_REG_DIR ?? cwd`，会在 cwd **新建一个 baseline.json 并静默"通过"**；永远用 `run-all.sh`，或显式 `RTL_REG_DIR=<repo>/regression` |
| 删断言让门禁变绿 | 属红线，被 `IN-06` / `IN-12` 拦住 |
| 手改 `rtlcockpit-plugin/` | 产物目录，改动会被下次 `build-plugin.sh` 覆盖；要改就改 `rtlcockpit/` 再构建 |
| 指望宿主端热更 | 改 `plugin-host/**` 必须重启 `dsh web`；离线自检 `bash regression/plugin-contract-check.mjs` 不需要重启即可拦住 `Config`/路由类错误（R5） |
| 用 `pkill -f "dsh web ..."` 杀进程 | 会匹配到自己的命令行；按**端口**定位：`ss -ltnp \| grep ':<port>'` |
| **仓库名写错（漏下划线）** | GitHub 仓库是 **`RTL_Cockpit`**，不是 `RTLCockpit`；写错表现为 404 / Repository not found，**极易误诊为网络或权限问题**。任何 404 先 `git remote -v` 逐字符核对（见 §5） |
| 仓库改名后 remote 还是旧名 | 旧地址推送会被拒；改名后立刻 `git remote set-url origin <新地址>` |

## 4. 交付口径

`bash regression/run-all.sh` **0 FAIL** 才算可交付；有 SKIP 必须写明原因（`RTL_REG_STRICT=1` 时 SKIP 视为失败）。
交付时把汇总抄进 `regression/测试记录.md`，并确认 `回归清单.md` §5 已登记本次修的回退。

## 5. 远程仓库（**名字带下划线，别再弄错**）

> ⚠ GitHub 仓库名是 **`RTL_Cockpit`**（`RTL` + **下划线** + `Cockpit`）。
> 写成 `RTLCockpit`（无下划线）会得到 **404 / Repository not found**，而且看起来很像网络问题或权限问题——
> 实测为此排查了很久。**任何 404 先逐字符核对仓库名。**

| 项 | 值 |
| --- | --- |
| 仓库地址 | `https://github.com/yestone111/RTL_Cockpit` |
| remote | `origin` → `https://github.com/yestone111/RTL_Cockpit.git` |
| 默认分支 | `main`（本地分支名是 `master`，推送用 `master:main`） |
| 话题 | `dsh-plugin`（官方发现渠道） |

自查与修正：

```bash
git remote -v                                   # 必须看到 RTL_Cockpit.git
git remote set-url origin https://github.com/yestone111/RTL_Cockpit.git   # 错了就用这条改
curl -s -o /dev/null -w '%{http_code}\n' -H "Authorization: Bearer <token>" \
  https://api.github.com/repos/yestone111/RTL_Cockpit            # 期望 200
```

**网络受限时的推送**：终端 git 长连接不稳（TLS reset / timeout），用 skill `github-api-push`：

```bash
TOKEN=<PAT> BRANCH=main node ~/.dsh/skills/github-api-push/api-push.mjs
```

它会读 `origin` 解析 owner/repo（所以 remote 名字必须对），推送后自动逐字校验 mode/sha。
