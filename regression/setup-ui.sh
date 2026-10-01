#!/usr/bin/env bash
# 按需安装真实浏览器 UI 回归所需的工具（Playwright + Chromium headless shell）
#
# 为什么装在 regression/.tools 下：不污染 rtlcockpit 的运行时依赖，
# 也方便一键回收磁盘（rm -rf regression/.tools）。
# 体积：--only-shell 只装 headless shell（约 285MB），不装完整 Chromium（否则再多约 390MB）。
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TOOLS="$HERE/.tools"
BROWSERS="$TOOLS/browsers"

mkdir -p "$TOOLS"
cd "$TOOLS"

if [ ! -f package.json ]; then
  printf '{\n  "name": "rtlcockpit-regression-tools",\n  "private": true,\n  "version": "1.0.0"\n}\n' > package.json
fi

echo "== 1/2 安装 playwright =="
# 显式指定缓存目录：默认的 ~/.npm 在部分受限/只读环境里不可写，会以 EROFS 失败。
NPM_CACHE="${NPM_CACHE:-$TOOLS/.npm-cache}"
npm install playwright --no-audit --no-fund --cache "$NPM_CACHE"

echo "== 2/2 下载 Chromium headless shell 到 $BROWSERS =="
PLAYWRIGHT_BROWSERS_PATH="$BROWSERS" ./node_modules/.bin/playwright install chromium --only-shell

echo
echo "完成。现在可以运行："
echo "  bash regression/run-ui.sh        # 只跑 UI 回归"
echo "  bash regression/run-all.sh       # 跑全部 P0 门禁"
echo
echo "回收磁盘：rm -rf regression/.tools  （约 285MB）"
