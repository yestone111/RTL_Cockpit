#!/usr/bin/env bash
# 红线静态检查（可自动化的部分，秒级）
# 对应 回归清单.md §4：IN-01 … IN-06
# 用法：bash regression/invariants.sh   （失败非零退出）
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="${RTL_REG_APP:-$(cd "$HERE/.." && pwd)/rtlcockpit}"
cd "$APP" || { echo "找不到应用目录：$APP"; exit 2; }

pass=0; fail=0
ok()   { printf '  \033[32m✅\033[0m %s\n' "$1"; pass=$((pass+1)); }
bad()  { printf '  \033[31m❌\033[0m %s\n' "$1"; [ -n "${2:-}" ] && printf '       ↳ %s\n' "$2"; fail=$((fail+1)); }

# 统计匹配行数（排除注释与空行不必要，这里直接算匹配数）
count() { grep -rInE "$1" $2 2>/dev/null | grep -vE '^\s*[^:]+:[0-9]+:\s*(//|\*|/\*)' | wc -l | tr -d ' '; }

echo "== IN-01 core 层纯度（不得依赖 React / DOM / 宿主 API） =="
hits=$(grep -rInE "from ['\"]react(-dom)?['\"]|require\(['\"]react(-dom)?['\"]\)" src/core 2>/dev/null | wc -l | tr -d ' ')
[ "$hits" = "0" ] && ok "core/** 不 import react/react-dom" || bad "core/** 引入了 React（$hits 处）" "$(grep -rInE "from ['\"]react(-dom)?['\"]" src/core | head -3)"
# 只看真正的代码行：过滤掉 // 与 * 开头的注释（注释里写 window.__BRIDGE__ 是文档说明）
hits=$(grep -rInE "\b(document|window|localStorage|sessionStorage|navigator)\s*\." src/core 2>/dev/null \
       | grep -v "^src/core/config.ts:" \
       | grep -vE "^[^:]+:[0-9]+:[[:space:]]*(//|\*|/\*)" | wc -l | tr -d ' ')
if [ "$hits" = "0" ]; then
  if grep -qE "\b(document|window|localStorage)\s*\." src/core/config.ts 2>/dev/null; then
    ok "core/** 无「新增」浏览器全局依赖（已登记例外：src/core/config.ts 用 localStorage，见交接文档已知偏差）"
  else
    ok "core/** 完全不触碰浏览器全局对象"
  fi
else
  bad "core/** 新增了浏览器全局依赖（$hits 处，不在 allowlist 内）" \
      "$(grep -rInE "\b(document|window|localStorage|sessionStorage|navigator)\s*\." src/core | grep -v "^src/core/config.ts:" | grep -vE "^[^:]+:[0-9]+:[[:space:]]*(//|\*|/\*)" | head -3)"
fi
hits=$(grep -rInE "from ['\"](vite|node:http|node:fs|node:child_process|node:path)['\"]" src/core 2>/dev/null | wc -l | tr -d ' ')
[ "$hits" = "0" ] && ok "core/** 不依赖宿主/Node 模块" || bad "core/** 依赖了宿主/Node 模块（$hits 处）" "$(grep -rInE "from ['\"](vite|node:http|node:fs|node:child_process|node:path)['\"]" src/core | head -3)"

echo "== IN-02 模型端点零配置（不得硬编码 provider / model / key） =="
hits=$(grep -rInE "ark-agent-plan-cn|doubao-|deepseek-|sk-[A-Za-z0-9]{8,}|api[_-]?key|Bearer [A-Za-z0-9]" src 2>/dev/null | grep -v "core/config.ts" | wc -l | tr -d ' ')
[ "$hits" = "0" ] && ok "src/** 无硬编码模型/provider/key" || bad "疑似硬编码模型信息（$hits 处）" "$(grep -rInE "ark-agent-plan-cn|doubao-|sk-[A-Za-z0-9]{8,}|api[_-]?key" src | head -3)"

echo "== IN-03/04 API 前缀只由 core/apiBase.ts 决定 =="
hits=$(grep -rInE "['\"\`]/api/" src/ui src/core 2>/dev/null | grep -v "src/core/apiBase.ts" | grep -vE "^\s*[^:]+:[0-9]+:\s*//" | wc -l | tr -d ' ')
[ "$hits" = "0" ] && ok "除 apiBase.ts 外无 '/api/' 字面量" || bad "有调用点自己拼了 /api 前缀（$hits 处）" "$(grep -rInE "['\"\`]/api/" src/ui src/core | grep -v apiBase.ts | head -3)"
if grep -q "'/api'" src/core/apiBase.ts && grep -q "'/api/rtlcockpit'" src/core/apiBase.ts; then
  ok "apiBase.ts 同时保留 dev(/api) 与插件(/api/rtlcockpit) 前缀"
else
  bad "apiBase.ts 缺少两个前缀之一" "$(grep -n "API_BASE" src/core/apiBase.ts)"
fi

echo "== IN-05 示例工程只读保护（两种形态都要有） =="
if grep -qE "SAMPLE|sample-rtl" plugin-host/entry.ts && grep -qE "readonly|只读|sample" vite/fs-api.ts; then
  ok "宿主端与 dev 中间件都存在示例工程写保护相关代码"
else
  bad "示例工程只读保护疑似缺失" "plugin-host/entry.ts / vite/fs-api.ts"
fi

echo "== IN-06 冒烟断言数只增不减（防止删测试让它变绿） =="
base="$HERE/baseline.json"
if [ -f "$base" ]; then
  min=$(grep -oE '"smokeMin"[[:space:]]*:[[:space:]]*[0-9]+' "$base" | grep -oE '[0-9]+' | head -1)
  # 数「断言调用点」：断言首参是描述字符串，可能是单引号、双引号或**模板字符串**（反引号）。
  #   · 不能用固定行首空格匹配（会漏掉函数体内缩进）；
  #   · 必须允许反引号 —— 曾经只匹配单引号，漏掉 1 个调用点，导致"326 vs 327"误报。
  now=$(grep -cE "(^|[^A-Za-z_])check\(['\"\`]" scripts/smoke-test.ts || echo 0)
  if [ -n "$min" ] && [ "$now" -ge "$min" ]; then
    ok "冒烟断言数 $now ≥ 基线下限 $min"
  else
    bad "冒烟断言数 $now 少于基线下限 ${min:-?}（不允许删断言）"
  fi
else
  bad "缺少 regression/baseline.json"
fi

echo "== IN-07 配置版本迁移机制存在 =="
if grep -qE "CONFIG_VERSION" src/core/config.ts; then
  ok "config.ts 存在 CONFIG_VERSION（改默认值应走迁移链）"
else
  bad "config.ts 找不到 CONFIG_VERSION"
fi

echo
printf '红线检查：\033[32m%d 通过\033[0m / \033[31m%d 失败\033[0m\n' "$pass" "$fail"
[ "$fail" -eq 0 ] || exit 1
