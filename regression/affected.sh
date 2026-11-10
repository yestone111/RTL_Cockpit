#!/usr/bin/env bash
# 本次改动 → 必跑回归项（`回归清单.md` §1「改哪里 → 必跑什么」的可执行版）
#
# 为什么要它：§1 那张表只有人记得去看才有用。"我忘了改这个还要跑 UI 回归"
# 是回退最常见的入口，所以把映射做成脚本，并挂在 `run-all.sh` 开头自动打印。
#
# 用法：
#   bash regression/affected.sh              # 工作区改动（已暂存 + 未暂存 + 未跟踪）
#   bash regression/affected.sh HEAD~1       # 与某个 ref 比较（如上一次提交）
#
# 退出码恒为 0：**这是提示，不是门禁**（门禁是 run-all.sh 的 PASS/FAIL）。
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
cd "$REPO" || exit 0

if [ "${1:-}" != "" ]; then
  CHANGED="$(git -c core.quotePath=false diff --name-only "$1" 2>/dev/null)"
else
  # porcelain 前两列是状态码；重命名行形如 `R  old -> new`，取新路径。
  # quotePath=false：否则中文文件名会被转义成 "\345\233..."，看不出是哪个文件。
  CHANGED="$(git -c core.quotePath=false status --porcelain 2>/dev/null | sed 's/^R  .* -> //; s/^.. //')"
fi
CHANGED="$(printf '%s\n' "$CHANGED" | sed '/^[[:space:]]*$/d' | sort -u)"

echo "== 本次改动 → 必跑回归项（regression/affected.sh，取自 回归清单.md §1） =="

if [ -z "$CHANGED" ]; then
  echo "  工作区干净（没有未提交改动）。"
  echo "  · 任意改动（无例外）：bash regression/run-all.sh"
  exit 0
fi

echo "  改动文件 $(printf '%s\n' "$CHANGED" | wc -l | tr -d ' ') 个："
printf '%s\n' "$CHANGED" | sed 's/^/    · /'
echo

ITEMS=()
declare -A SEEN=()
need() { [ -n "${SEEN[$1]:-}" ] && return 0; SEEN[$1]=1; ITEMS+=("$1"); }

for f in $CHANGED; do
  case "$f" in
    rtlcockpit/src/core/parser/*)      need "RT-B01…B13、**RT-B14/B15（include 跟随 / 宏行）**、RT-C01…C04、摘要哈希（P0-5 会比对；宏行修复会改基线）" ;;
    rtlcockpit/src/core/functionAnalysis.ts) need "**RT-N20（模块功能分析）**" ;;
    rtlcockpit/src/core/mainline.ts)        need "**RT-M16（信号角色判定）**、RT-M17、RT-N23" ;;
    rtlcockpit/src/core/flowModules.ts)     need "**RT-M17（模块清单列全）**、RT-N23" ;;
    rtlcockpit/src/core/project.ts)         need "**RT-M18（工程索引自洽 nodesByFile）**、RT-N25、RT-A0*/A1*" ;;
    rtlcockpit/src/core/agentTools.ts)      need "**RT-M19（工具循环保护）**、RT-N27、RT-M08/M14/M15" ;;
    rtlcockpit/src/core/clipboard.ts)       need "**RT-M22（复制两条路径）**、RT-N29" ;;
    rtlcockpit/src/core/gate.ts)            need "**RT-M23（闸门 15 条 + 双向验收）**、RT-N30" ;;
    rtlcockpit/src/ui/components/GateView.tsx) need "**RT-N30（闸门界面）**" ;;
    rtlcockpit/src/ui/components/VibeChat.tsx) need "**RT-N27（收尾/短路/停止）**、RT-N14（等待与停止）、RT-N15/N16" ;;
    rtlcockpit/src/core/definition.ts)      need "**RT-M20（跳转解析）**、RT-N28" ;;
    rtlcockpit/src/ui/components/EditorPanel.tsx) need "**RT-N13（文件导航）**、**RT-N26（前后切换 + 位置保留）**、**RT-N28（F12 跳转）**、RT-N12（保存）" ;;
    rtlcockpit/src/ui/App.tsx|rtlcockpit/src/ui/components/FileExplorer.tsx|rtlcockpit/src/ui/components/DiagramPanel.tsx)
                                       need "**RT-N13（文件导航/浏览历史）**、RT-N26、RT-N17、RT-N23/N24/N25" ;;
    # 2026-10-21 修：这一段原先是"重复的 case 分支 + 一条没有 case 模式的 need"→ 整脚本 bash -n 就报错
    # （脚本早已坏，门禁只用了它前半段的输出所以一直没暴露；现在红线 IN-13 会拦住这类问题）
    rtlcockpit/src/ui/components/FileExplorer.tsx|rtlcockpit/src/ui/components/IncludeReport.tsx)
                                       need "**RT-N17（include 跟随可见 + 目录默认展开）**、RT-N13/N15/N16/**N18/N19/N20**" ;;
    rtlcockpit/src/core/project.ts)    need "RT-C01…C05（pathId 全树唯一）、RT-F01" ;;
    rtlcockpit/src/core/signalIndex.ts) need "RT-F01…F05、RT-G01…G04、**RT-B12（语句切片）**、**RT-B16（端口声明摘选/可写回）**、RT-N02 双窗可见性" ;;
    rtlcockpit/src/core/signalFlow.ts) need "RT-H01…H04、**RT-B12（切片/行号）**、**RT-H08（声明即赋值的来源）**、RT-N10（流向节点可点）" ;;
    rtlcockpit/src/core/signalChain.ts) need "RT-H05…H07" ;;
    rtlcockpit/src/core/clock.ts)      need "RT-D01…D05" ;;
    rtlcockpit/src/core/logicAnalyzer.ts|rtlcockpit/src/core/complexity.ts|rtlcockpit/src/core/describe.ts)
                                       need "RT-E01…E04" ;;
    rtlcockpit/src/core/config.ts)     need "RT-O01…O05（**改默认值必须补迁移链**）" ;;
    rtlcockpit/src/core/sim.ts|rtlcockpit/vite/sim-runner.ts)
                                       need "RT-L01…L06（三后端命令；不传 outDir 行为必须不变）" ;;
    rtlcockpit/src/ui/styles.css)      need "**RT-N01…N17**（真实浏览器多视口：并排/铺开/占比/标题净空）" ;;
    rtlcockpit/src/ui/components/*)    need "**RT-N01…N17** + 该组件涉及的 RT-I/J/K" ;;
    rtlcockpit/src/ui/App.tsx)         need "RT-I01、RT-J01、RT-K01、RT-N01" ;;
    rtlcockpit/src/core/apiBase.ts)    need "RT-M01…M04、红线 IN-03（API 前缀错 → 404 → 永久离线演示）" ;;
    rtlcockpit/src/core/modelInfo.ts)  need "RT-K05（模型来源/漂移判定）" ;;
    rtlcockpit/vite/*)                 need "**RT-A05**（宿主/中间件类型检查）、RT-M02/M04（两种形态 API 等价）、RT-K05" ;;
    rtlcockpit/plugin-host/*)          need "**RT-A05**、**P0-8 离线契约**、RT-M01…M06、RT-M07/M09/M10/M12、RT-K05" ;;
    rtlcockpit/src/core/includeResolver.ts|rtlcockpit/src/core/types.ts)
                                       need "**RT-B14（include 跟随/头文件解析）**、RT-N17、摘要哈希（P0-5 会比对）" ;;
    rtlcockpit/src/core/projectSearch.ts|rtlcockpit/src/core/contextBudget.ts)
                                       need "**RT-N16（整文件默认 + 全工程检索）**、**RT-K13（附带范围/预算/提示不许撒谎）**、RT-K12" ;;
    rtlcockpit/src/core/vibeRequest.ts|rtlcockpit/src/core/agentTools.ts) need "**RT-M14 消息形状**、**RT-M15 工具按调用下发**、**RT-N19 工具循环**、RT-M08 零工具面、RT-K11/K12、P0-8；改模型调用路径还要跑 **RT-M13 真机**" ;;
    rtlcockpit/src/core/pluginRoutes.ts) need "**RT-M12 路由表覆盖**、P0-8、RT-M09（线上是否已上线）" ;;
    rtlcockpit/scripts/smoke-test.ts)  need "断言数只增不减（**IN-06** 会拦）" ;;
    rtlcockpit/scripts/*|rtlcockpit/package.json|rtlcockpit/vite.config.ts)
                                       need "RT-A01…A04、RT-P01…P03（构建产物体积/构建号）" ;;
    regression/*)                      need "夹具自检：改哪个门禁项，就跑一遍那个真实项" ;;
    *) : ;;
  esac
done

echo "  ✅ 任意改动（无例外）：bash regression/run-all.sh   ← P0 全部"
for it in "${ITEMS[@]:-}"; do [ -n "$it" ] && echo "  · $it"; done

cat <<'EOF'

  ── 纪律（README §5 / 回归清单 §5，缺一件视为未完成） ──
  1) 修回退：必须补一道**能抓住它**的自动检查，并做**负向验证**（切回旧实现要变红）
  2) 在 regression/回归清单.md §5 登记一行 Rx（现象 / 根因 / 现在由谁守住）
  3) 在 regression/测试记录.md 追加一条（含构建号、门禁汇总、基线变更原因）
  4) 断言数只能增不能减（IN-06 冒烟 / IN-12 UI+核心，删断言会被拦）
  5) 基线只在**确认符合预期**时更新，并在记录里写明原因
EOF
exit 0
