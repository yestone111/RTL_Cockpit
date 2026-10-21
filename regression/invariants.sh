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
# 与 IN-01 一致：**注释行不算**。文档注释里写 `@deepseek-ai/dsh-llm` 这样的**包名**
# 不是"硬编码模型端点"（曾因此误报 1 处）。
hits=$(grep -rInE "ark-agent-plan-cn|doubao-|deepseek-|sk-[A-Za-z0-9]{8,}|api[_-]?key|Bearer [A-Za-z0-9]" src 2>/dev/null \
  | grep -v "core/config.ts" \
  | grep -vE "^[^:]+:[0-9]+:[[:space:]]*(//|\*|/\*)" | wc -l | tr -d ' ')
[ "$hits" = "0" ] && ok "src/** 无硬编码模型/provider/key" \
  || bad "疑似硬编码模型信息（$hits 处）" "$(grep -rInE "ark-agent-plan-cn|doubao-|deepseek-|sk-[A-Za-z0-9]{8,}|api[_-]?key" src | grep -vE "^[^:]+:[0-9]+:[[:space:]]*(//|\*|/\*)" | head -3)"

echo "== IN-03/04 API 前缀只由 core/apiBase.ts 决定 =="
# allowlist（各带理由，与 core/config.ts 的既有例外同性质）：
#   · core/apiBase.ts   —— 前缀的唯一定义处
#   · core/pluginRoutes.ts —— **宿主侧**的路由注册表（服务端要认的路径清单），
#     它不是在"拼调用前缀"，恰恰相反：它是两端共用的唯一真源。
#     之所以放 core 而不是 plugin-host，是因为 core 纯 TS、能被冒烟直接断言（RT-M12）。
hits=$(grep -rInE "['\"\`]/api/" src/ui src/core 2>/dev/null \
  | grep -v "src/core/apiBase.ts" | grep -v "src/core/pluginRoutes.ts" \
  | grep -vE "^\s*[^:]+:[0-9]+:\s*//" | wc -l | tr -d ' ')
[ "$hits" = "0" ] && ok "除 apiBase.ts / pluginRoutes.ts(宿主路由表) 外无 '/api/' 字面量" \
  || bad "有调用点自己拼了 /api 前缀（$hits 处）" "$(grep -rInE "['\"\`]/api/" src/ui src/core | grep -v apiBase.ts | grep -v pluginRoutes.ts | head -3)"
if grep -q "'/api'" src/core/apiBase.ts && grep -q "'/api/rtlcockpit'" src/core/apiBase.ts; then
  ok "apiBase.ts 同时保留 dev(/api) 与插件(/api/rtlcockpit) 前缀"
else
  bad "apiBase.ts 缺少两个前缀之一" "$(grep -n "API_BASE" src/core/apiBase.ts)"
fi

echo "== IN-05 示例工程只读保护（两种形态都要有，且必须挡**绝对路径**） =="
# 注意：只检查"有没有 sample 字样"是不够的 —— 宿主端曾经只挡相对路径，
# 于是绝对路径指向包内 sample-rtl 时照样写进去（红线 8 在插件形态失效，见 R5）。
if grep -qE "isInside\(SAMPLE_DIR" plugin-host/entry.ts && grep -qE "isInside\(publicDir" vite/fs-api.ts; then
  ok "宿主端与 dev 中间件都在**解析后的绝对路径**上做了示例工程写保护"
else
  bad "示例工程只读保护不完整（必须挡绝对路径）" \
      "宿主端需 isInside(SAMPLE_DIR, abs)；dev 中间件需 isInside(publicDir, abs)"
fi

echo "== IN-06 冒烟断言数只增不减（防止删测试让它变绿） =="
base="$HERE/baseline.json"
if [ -f "$base" ]; then
  # 两个数分别对应两种口径，缺一不可：
  #   · smokeStaticMin —— **静态调用点**数（本文件用它，秒级、不需要跑测试）
  #   · smokeMin       —— **实际执行**的断言数（由 smoke-test.ts 自己按它兜底）
  # 两者会差在"循环里生成的断言"：RT-M12 的端点覆盖断言是 for 循环里的 1 个调用点、
  # 运行时展开成 9 条。曾经把它们当成同一个数，导致误报（350 < 358）。
  min=$(grep -oE '"smokeStaticMin"[[:space:]]*:[[:space:]]*[0-9]+' "$base" | grep -oE '[0-9]+' | head -1)
  # 数「断言调用点」：断言首参是描述字符串，可能是单引号、双引号或**模板字符串**（反引号）。
  #   · 不能用固定行首空格匹配（会漏掉函数体内缩进）；
  #   · 必须允许反引号 —— 曾经只匹配单引号，漏掉 1 个调用点，导致"326 vs 327"误报。
  now=$(grep -cE "(^|[^A-Za-z_])check\(['\"\`]" scripts/smoke-test.ts || echo 0)
  if [ -n "$min" ] && [ "$now" -ge "$min" ]; then
    ok "冒烟静态断言调用点 $now ≥ 基线下限 $min（运行时条数由 smoke-test.ts 自查 smokeMin）"
  else
    bad "冒烟静态断言调用点 $now 少于基线下限 ${min:-?}（不允许删断言）"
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

echo "== IN-08 插件 API 面必须走 DSH 认证围栏（DSH 0.2.0+） =="
# 背景：插件用 webServer 自挂 /api/rtlcockpit，按最长前缀匹配会盖过 DSH
# 自己带认证的 /api 通道 —— 不自己加围栏，插件的读写 API（含任意绝对路径读写）
# 就是无认证的。这条红线要求：宿主端既要调用官方围栏，也要有可关闭的旋钮。
if grep -qE "requestRejection" plugin-host/entry.ts && grep -qE "requireBrowserAuth" plugin-host/entry.ts; then
  if grep -qE "isPluginApiPath" plugin-host/entry.ts; then
    ok "宿主端对 API 前缀调用 connection.requestRejection（静态站点不受影响）"
  else
    bad "认证围栏没有按 isPluginApiPath 限定范围（可能连静态站点一起挡死）"
  fi
else
  bad "插件 API 面缺少认证围栏" "plugin-host/entry.ts 需 connection.requestRejection + requireBrowserAuth 旋钮"
fi

echo "== IN-12 每条防线的断言数只增不减（UI / 核心回归，不只是冒烟） =="
# 背景（2026-10-01）：IN-06 只锁了**冒烟**的断言数，而 R2（双窗塌成缝隙）、R7（左窗过窄、
# 列标题被压）、R8（块尾吞语句）这些回退的防线都在 `ui-regression.cjs` / `core-regression.ts` 里。
# 那两个文件**没有下限**时，"把红断言删掉"就能让门禁变绿——这正是 IN-06 当初要防的事。
# 数法与 IN-06 一致：断言首参是描述字符串（单引号/双引号/模板字符串），排除函数定义本身。
count_asserts() { grep -cE "(^|[^A-Za-z_$])(ok|bad)\(['\"\`]" "$1" 2>/dev/null || echo 0; }
lock_floor() { # lock_floor <键名> <文件> <说明>
  local key="$1" file="$2" label="$3"
  local min now
  min=$(grep -oE "\"$key\"[[:space:]]*:[[:space:]]*[0-9]+" "$base" 2>/dev/null | grep -oE '[0-9]+' | head -1)
  now=$(count_asserts "$file")
  if [ -n "$min" ] && [ "$now" -ge "$min" ]; then
    ok "$label 断言调用点 $now ≥ 基线下限 $min"
  else
    bad "$label 断言调用点 $now 少于基线下限 ${min:-?}（不允许删断言让门禁变绿）" \
        "确认符合预期后用 RTL_REG_UPDATE_BASELINE=1 之外的显式方式更新 baseline.json 的 $key，并在 测试记录.md 说明"
  fi
}
if [ -f "$base" ]; then
  lock_floor uiAssertMin   "$HERE/ui-regression.cjs"   "UI 可见性回归（R2/R7/R8 的防线）"
  lock_floor coreAssertMin "$HERE/core-regression.ts"  "真实工程核心回归（R1 的防线）"
else
  bad "缺少 regression/baseline.json（IN-12 无法核对下限）"
fi

echo
echo "== IN-13 所有 shell 脚本必须语法正确（bash -n） =="
# 背景（2026-10-21）：`regression/affected.sh` 里有一段"重复的 case 分支 + 没有 case 模式的 need"，
# 脚本从 2026-10-09 起**就是坏的**（bash -n 直接报错），但因为门禁只用到它前半段的输出，
# 一直没人发现——直到有人手动 `bash regression/affected.sh` 才暴露。
# 这类问题不该靠"碰巧有人跑一下"来发现，所以把它变成红线。
SH_BAD=0
SH_N=0
while IFS= read -r f; do
  [ -z "$f" ] && continue
  SH_N=$((SH_N + 1))
  if ! bash -n "$f" 2>/tmp/sh-syntax-err; then
    bad "shell 语法错误：${f##*/regression/}（$(head -1 /tmp/sh-syntax-err)）"
    SH_BAD=$((SH_BAD + 1))
  fi
done < <(find "$HERE" "$HERE/../rtlcockpit/scripts" -maxdepth 1 -name '*.sh' -type f 2>/dev/null | sort)
if [ "$SH_BAD" -eq 0 ]; then
  ok "全部 $SH_N 个 shell 脚本通过 bash -n（regression/ 与 rtlcockpit/scripts/）"
fi

echo
printf '红线检查：\033[32m%d 通过\033[0m / \033[31m%d 失败\033[0m\n' "$pass" "$fail"
[ "$fail" -eq 0 ] || exit 1
