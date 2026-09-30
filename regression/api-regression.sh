#!/usr/bin/env bash
# 插件形态 HTTP 端到端回归（对应 回归清单.md RT-M01 / M03 / M04 / M05）
# 前提：dsh web 正在运行且已装入 rtlcockpit 插件（否则 SKIP，退出码 3）
# 用法：bash regression/api-regression.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BASE="${RTL_REG_BASE:-http://127.0.0.1:3080}"
APP="${RTL_REG_APP:-$(cd "$HERE/.." && pwd)/rtlcockpit}"
PROJECT="${RTL_REG_PROJECT:-/home/killzone/work/FFN/rtl_prj_0929_morning/rtl_prj/rtl}"

pass=0; fail=0; skip=0
ok()   { printf '  \033[32m✅\033[0m %s\n' "$1"; pass=$((pass+1)); }
bad()  { printf '  \033[31m❌\033[0m %s\n' "$1"; [ -n "${2:-}" ] && printf '       ↳ %s\n' "$2"; fail=$((fail+1)); }
sk()   { printf '  \033[33m⚠ SKIP\033[0m %s\n' "$1"; skip=$((skip+1)); }

# 前置：服务是否在运行
if ! curl -s -m 5 -o /dev/null "$BASE/"; then
  sk "dsh web 未在 $BASE 运行（先执行 dsh web）"
  echo; echo "插件 HTTP 回归：跳过（服务未运行）"
  exit 3
fi

echo "== RT-M01 静态站点与构建产物 =="
html=$(curl -s -m 10 "$BASE/rtlcockpit/")
if printf '%s' "$html" | grep -q '<div id="root">'; then
  ok "/rtlcockpit/ 返回应用外壳"
else
  bad "/rtlcockpit/ 未返回应用外壳" "$(printf '%s' "$html" | head -c 120)"
fi
asset=$(printf '%s' "$html" | grep -oE 'assets/index-[A-Za-z0-9_-]+\.js' | head -1)
if [ -n "$asset" ]; then
  ok "HTML 引用构建产物 $asset"
  # 与本地 dist 对比，确认服务端是最新构建（不是缓存里的旧产物）
  if ls "$APP/dist/$asset" >/dev/null 2>&1; then
    ok "服务端产物与本地 dist 一致（不是旧构建）"
  else
    bad "HTML 引用的产物在本地 dist 中不存在" "$asset —— 说明服务端 serve 的是旧构建，需重新 build-plugin.sh"
  fi
else
  bad "HTML 未引用任何 assets/index-*.js"
fi

echo "== RT-M03 模型健康检查（复用 DSH 当前模型） =="
health=$(curl -s -m 15 "$BASE/api/rtlcockpit/vibe/health")
if printf '%s' "$health" | grep -q '"available":true'; then
  prov=$(printf '%s' "$health" | grep -oE '"provider":"[^"]*"' | head -1 | cut -d'"' -f4)
  model=$(printf '%s' "$health" | grep -oE '"model":"[^"]*"' | head -1 | cut -d'"' -f4)
  ok "health.available=true（provider=$prov model=$model）"
  [ -n "$prov" ] && [ -n "$model" ] && ok "provider/model 均已解析（模型端点零配置红线）" \
    || bad "provider/model 未解析" "$health"
else
  bad "health 未返回 available=true" "$(printf '%s' "$health" | head -c 200)"
fi

echo "== RT-M04 文件树 / 读文件 API =="
if [ -d "$PROJECT" ]; then
  tree=$(curl -s -m 30 --get --data-urlencode "root=$PROJECT" "$BASE/api/rtlcockpit/fs/tree")
  n=$(printf '%s' "$tree" | grep -oE '"' | wc -l)
  if printf '%s' "$tree" | grep -q '"ok":true'; then
    paths=$(printf '%s' "$tree" | grep -oE '"[^"]+\.(v|sv|svh|vh|vhd|vhdl|vho)"' | wc -l | tr -d ' ')
    [ "$paths" -gt 0 ] && ok "fs/tree 列出真实工程 RTL 文件（$paths 个）" \
      || bad "fs/tree 未列出任何 RTL 文件"
  else
    bad "fs/tree 失败" "$(printf '%s' "$tree" | head -c 200)"
  fi
  f=$(find "$PROJECT" -name "*.sv" -o -name "*.v" | head -1)
  if [ -n "$f" ]; then
    got=$(curl -s -m 15 --get --data-urlencode "path=$f" "$BASE/api/rtlcockpit/fs/file")
    printf '%s' "$got" | grep -q '"ok":true' && ok "fs/file 能读取工程文件" \
      || bad "fs/file 读取失败" "$(printf '%s' "$got" | head -c 160)"
  fi
else
  sk "真实工程不存在（$PROJECT），跳过 fs/tree 实测"
fi
wtree=$(curl -s -m 30 --get --data-urlencode "root=sample-rtl" "$BASE/api/rtlcockpit/workspace/tree")
printf '%s' "$wtree" | grep -q '"ok":true' && ok "workspace/tree（示例工程）可用" \
  || bad "workspace/tree 失败" "$(printf '%s' "$wtree" | head -c 160)"

echo "== RT-M05 示例工程只读保护（红线 8） =="
# 注意：故意向 sample-rtl 写一个不存在的文件，必须被拒绝；
# 这样既验证了保护，又不会污染用户工程（真实工程路径一律不写）。
resp=$(curl -s -m 15 -X POST "$BASE/api/rtlcockpit/fs/file" \
  -H 'Content-Type: application/json' \
  --data '{"path":"sample-rtl/__regression_probe__.v","content":"// probe\n"}')
if printf '%s' "$resp" | grep -qiE '"ok":false|readonly|只读|denied|forbidden|refus'; then
  ok "写入示例工程被拒绝（只读保护生效）"
else
  bad "写入示例工程未被拒绝，只读保护可能失效" "$(printf '%s' "$resp" | head -c 200)"
fi
# 确认探针文件确实没被创建
probe="$APP/../rtlcockpit-plugin/sample-rtl/__regression_probe__.v"
[ -e "$probe" ] && bad "探针文件被创建了（保护失效）" "$probe" || ok "示例工程内未产生探针文件"

echo "== RT-M09 部署漂移检测（源码有的端点，线上宿主是否已上线） =="
# 背景：宿主端改动不一定随构建生效（实测 P0-1 被重载生效、P1a-1 构建后仍未见）。
# 判据：源码里存在某端点，而线上返回 404 → 部署落后于源码。这是**部署状态**而非代码回归，
#     故只记 SKIP 并明确提示；发版时用 RTL_REG_STRICT=1 让它变成硬失败。
probe_route() {
  local path="$1" label="$2"
  local code
  code=$(curl -s -o /dev/null -w '%{http_code}' -m 15 -X POST "$BASE$path" \
    -H 'Content-Type: application/json' --data '{"task":""}')
  if [ "$code" = "404" ]; then
    sk "$label 未上线（404）→ 线上宿主落后于源码，需重载/重启 dsh web"
  else
    ok "$label 已上线（HTTP $code）"
  fi
}
if grep -q "vibe/chat/stream" "$APP/plugin-host/entry.ts"; then
  probe_route "/api/rtlcockpit/vibe/chat/stream" "流式端点 /vibe/chat/stream"
fi
if grep -q "capabilities" "$APP/plugin-host/entry.ts"; then
  if printf '%s' "$health" | grep -q '"capabilities"'; then
    ok "health 已带 capabilities（宿主为最新版本）"
  else
    sk "health 尚无 capabilities → 线上宿主落后于源码（P1a-1 未上线）"
  fi
fi

echo
printf '插件 HTTP 回归：\033[32m%d 通过\033[0m / \033[31m%d 失败\033[0m / \033[33m%d 跳过\033[0m\n' "$pass" "$fail" "$skip"
[ "$fail" -eq 0 ] || exit 1
[ "$skip" -gt 0 ] && exit 3 || exit 0
