#!/usr/bin/env bash
# 夜间任务执行器入口（给 DSH 调度提示词用；也能人手动跑）
#
#   bash rtlcockpit/scripts/night-run.sh --list
#   bash rtlcockpit/scripts/night-run.sh --prompt T1
#   bash rtlcockpit/scripts/night-run.sh run T1 [--project <rtl目录>] [--max-min 30] [--keep-worktree]
#   bash rtlcockpit/scripts/night-run.sh prepare T2
#   bash rtlcockpit/scripts/night-run.sh finish <runId> --tokens N
#
# 为什么要有这个 .sh：提示词里只写一条**稳定**的命令（TS 执行器要用 esbuild 打包才能跑，
# 那条命令又长又容易写错），打包细节留在这里。
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"     # <repo>/rtlcockpit
REPO_ROOT="$(cd "$APP_DIR/.." && pwd)"                          # 仓库根（回归体系所在）

cd "$APP_DIR"
mkdir -p node_modules/.cache
./node_modules/.bin/esbuild scripts/night-run.ts \
  --bundle --platform=node --format=cjs \
  --outfile=node_modules/.cache/night-run.cjs >/dev/null

exec node node_modules/.cache/night-run.cjs --repo "$REPO_ROOT" "$@"
