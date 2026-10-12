#!/usr/bin/env bash
# RTLCockpit P0 回归门禁 —— 一键跑全部必跑项
#
#   bash regression/run-all.sh              跑门禁
#   bash regression/run-all.sh --list       只列出检查项
#   RTL_REG_STRICT=1 bash regression/run-all.sh   SKIP 也算失败（发版/CI 用）
#
# 结果：PASS / FAIL / SKIP 三态；任一 FAIL → 非零退出，**不允许交付**。
# 产物：regression/artifacts/<时间戳>/ 下的日志与 UI 截图，供 测试记录.md 留证。
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="${RTL_REG_APP:-$(cd "$HERE/.." && pwd)/rtlcockpit}"
STRICT="${RTL_REG_STRICT:-}"
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="$HERE/artifacts/$STAMP"
mkdir -p "$OUT"

export RTL_REG_DIR="$HERE"
export RTL_REG_APP="$APP"

if [ "${1:-}" = "--list" ]; then
  cat <<'EOF'
P0 门禁检查项（每次改动必跑）：
  P0-1  TypeScript 类型检查（src 用 tsconfig.json；vite/plugin-host 用 tsconfig.node.json）
  P0-2  冒烟断言（scripts/smoke-test.ts，358+ 项，必须全绿）
  P0-3  生产构建 + 插件打包（scripts/build-plugin.sh）
  P0-4  红线静态检查（regression/invariants.sh）
  P0-5  真实工程核心回归（regression/core-regression.ts）
  P0-6  真实浏览器 UI 回归（regression/ui-regression.cjs）
  P0-7  插件形态 HTTP 端到端（regression/api-regression.sh）
  P0-8  插件宿主半契约（regression/plugin-contract-check.mjs，离线：Config/schema/路由/认证边界）
EOF
  exit 0
fi

PASS=(); FAIL=(); SKIP=()

# run <编号> <名称> <日志文件> <命令...>
run() {
  local id="$1" name="$2" log="$3"; shift 3
  printf '\n\033[1m──── %s %s ────\033[0m\n' "$id" "$name"
  if "$@" >"$log" 2>&1; then
    PASS+=("$id $name"); printf '\033[32m  PASS\033[0m（日志 %s）\n' "$(basename "$log")"
  else
    local rc=$?
    if [ "$rc" -eq 3 ]; then
      SKIP+=("$id $name"); printf '\033[33m  SKIP\033[0m（日志 %s）\n' "$(basename "$log")"
    else
      FAIL+=("$id $name"); printf '\033[31m  FAIL\033[0m（日志 %s）\n' "$(basename "$log")"
    fi
  fi
  # 把关键输出回显（失败时全量提示）
  tail -n "${RTL_REG_TAIL:-8}" "$log" | sed 's/^/    /'
}

echo "RTLCockpit P0 回归门禁   $(date '+%Y-%m-%d %H:%M:%S')"
echo "应用目录：$APP"
echo "产物目录：$OUT"

# 每次跑门禁先把「本次改动 → 必跑项 + 纪律五条」摆在眼前（回归清单.md §1 的可执行版）。
# 纯提示、不影响 PASS/FAIL；它读的是 git 工作区，所以在 CI 的干净检出上会显示"工作区干净"。
bash "$HERE/affected.sh" 2>/dev/null || true
echo

run P0-1 "类型检查（src + vite/plugin-host）" "$OUT/01-tsc.log" \
  bash -c "cd '$APP' && ./node_modules/.bin/tsc --noEmit && ./node_modules/.bin/tsc -p tsconfig.node.json --noEmit"

run P0-2 "冒烟断言" "$OUT/02-smoke.log" \
  bash -c "cd '$APP' && npm run test:smoke"

run P0-3 "生产构建 + 插件打包" "$OUT/03-build.log" \
  bash -c "cd '$APP' && ./scripts/build-plugin.sh"

run P0-4 "红线静态检查" "$OUT/04-invariants.log" \
  bash -c "bash '$HERE/invariants.sh'"

# 核心回归：先 esbuild 打包（从 regression/ 相对引用 rtlcockpit/src）
printf '\n\033[1m──── P0-5 真实工程核心回归 ────\033[0m\n'
BUNDLE="$OUT/core-regression.cjs"
if [ ! -x "$APP/node_modules/.bin/esbuild" ]; then
  FAIL+=("P0-5 真实工程核心回归"); printf '\033[31m  FAIL\033[0m（缺少 esbuild）\n'
else
  if "$APP/node_modules/.bin/esbuild" "$HERE/core-regression.ts" --bundle --platform=node --format=cjs \
       --outfile="$BUNDLE" >"$OUT/05-core-build.log" 2>&1; then
    if node "$BUNDLE" >"$OUT/05-core.log" 2>&1; then
      PASS+=("P0-5 真实工程核心回归"); printf '\033[32m  PASS\033[0m\n'
    else
      rc=$?
      if [ "$rc" -eq 3 ]; then SKIP+=("P0-5 真实工程核心回归"); printf '\033[33m  SKIP\033[0m\n'
      else FAIL+=("P0-5 真实工程核心回归"); printf '\033[31m  FAIL\033[0m\n'; fi
    fi
    tail -n "${RTL_REG_TAIL:-14}" "$OUT/05-core.log" | sed 's/^/    /'
  else
    FAIL+=("P0-5 真实工程核心回归"); printf '\033[31m  FAIL\033[0m（打包失败）\n'
    tail -5 "$OUT/05-core-build.log" | sed 's/^/    /'
  fi
fi

# P0-6 / P0-7 面向**线上实例**（浏览器 + 正在跑的 dsh web），而不是"当前这份代码"。
# 夜间任务（worktree 里跑这份门禁）因此把它们标成 SKIP 并写明原因：
# 夜间要回答的是"worktree 这版代码有没有坏"，而这两项测的是白天那份部署。
# ⚠ 只有显式设 RTL_REG_SKIP_LIVE=1 才跳（白天/CI 一律照跑；STRICT 下 SKIP 仍算失败）。
if [ "${RTL_REG_SKIP_LIVE:-}" = "1" ]; then
  printf '\n\033[1m──── P0-6 真实浏览器 UI 回归 ────\033[0m\n'
  printf '\033[33m  SKIP\033[0m（RTL_REG_SKIP_LIVE=1：该项面向线上实例；夜间跑的是 worktree 代码，线上由白天门禁覆盖）\n'
  SKIP+=("P0-6 真实浏览器 UI 回归（面向线上实例，夜间跳过）")
  printf '\n\033[1m──── P0-7 插件形态 HTTP 端到端 ────\033[0m\n'
  printf '\033[33m  SKIP\033[0m（RTL_REG_SKIP_LIVE=1：同上 —— 线上宿主服务的是主 checkout 的插件包）\n'
  SKIP+=("P0-7 插件形态 HTTP 端到端（面向线上实例，夜间跳过）")
else
  run P0-6 "真实浏览器 UI 回归" "$OUT/06-ui.log" \
    bash -c "bash '$HERE/run-ui.sh'"

  run P0-7 "插件形态 HTTP 端到端" "$OUT/07-api.log" \
    bash -c "bash '$HERE/api-regression.sh'"
fi

# P0-8：离线契约检查。**不需要 dsh web 在跑** —— 这正是它的价值：
# 本次线上故障（Config 非 Schemastery → 激活失败 → 路由全丢）在
# 构建成功、冒烟全绿、类型检查通过的情况下发生；只有真的打开产物并调 apply() 才看得见。
run P0-8 "插件宿主半契约（离线）" "$OUT/08-plugin-contract.log" \
  bash -c "node '$HERE/plugin-contract-check.mjs'"

# ---- 汇总 ----
printf '\n\033[1m════════ 汇总 ════════\033[0m\n'
printf 'PASS %d：\n' "${#PASS[@]}"; for x in "${PASS[@]:-}"; do [ -n "$x" ] && echo "  ✅ $x"; done
[ "${#SKIP[@]}" -gt 0 ] && { printf 'SKIP %d：\n' "${#SKIP[@]}"; for x in "${SKIP[@]}"; do echo "  ⚠ $x"; done; }
[ "${#FAIL[@]}" -gt 0 ] && { printf 'FAIL %d：\n' "${#FAIL[@]}"; for x in "${FAIL[@]}"; do echo "  ❌ $x"; done; }

cat > "$OUT/summary.txt" <<EOF
时间：$(date '+%Y-%m-%d %H:%M:%S')
PASS：${PASS[*]:-无}
SKIP：${SKIP[*]:-无}
FAIL：${FAIL[*]:-无}
结论：$([ "${#FAIL[@]}" -eq 0 ] && echo 可交付 || echo 阻塞)
EOF

echo
echo "日志与截图：$OUT"
if [ "${#FAIL[@]}" -gt 0 ]; then
  printf '\033[31m结论：门禁未通过，不允许交付。先修复再重跑，并保留本次记录。\033[0m\n'
  exit 1
fi
if [ "${#SKIP[@]}" -gt 0 ] && [ "$STRICT" = "1" ]; then
  printf '\033[31m结论：严格模式下 SKIP 视为失败（%d 项）。\033[0m\n' "${#SKIP[@]}"
  exit 1
fi
if [ "${#SKIP[@]}" -gt 0 ]; then
  printf '\033[33m结论：通过，但有 %d 项被跳过 —— 交付前请确认跳过原因，或设 RTL_REG_STRICT=1 再跑一次。\033[0m\n' "${#SKIP[@]}"
else
  printf '\033[32m结论：全部门禁通过，可交付。请把结果抄进 regression/测试记录.md\033[0m\n'
fi
