#!/usr/bin/env bash
# 只跑真实浏览器 UI 回归（RT-N01…N06 + RT-P04，以及 RT-N07 的自动可测部分）
# 退出码：0=PASS  1=FAIL  3=SKIP（缺 Playwright 或服务未运行）
set -uo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export PLAYWRIGHT_BROWSERS_PATH="${PLAYWRIGHT_BROWSERS_PATH:-$HERE/.tools/browsers}"
exec node "$HERE/ui-regression.cjs"
