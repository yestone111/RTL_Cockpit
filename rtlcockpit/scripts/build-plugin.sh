#!/usr/bin/env bash
# 一键组装 DSH 插件包到 ../rtlcockpit-plugin
# 前置：npm run build:plugin 已生成 dist/（本脚本会自动执行）
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PLUGIN_DIR="$(cd "$APP_DIR/.." && pwd)/rtlcockpit-plugin"

cd "$APP_DIR"

echo "== 1/5 生产构建（base=/rtlcockpit/） =="
npm run build:plugin

echo "== 2/5 打包宿主端 =="
mkdir -p "$PLUGIN_DIR/lib"
# ssh2 是 CJS 包，打成 ESM 后它内部的 require('net') / __dirname 会失效（R73 实测：
# 报 "Dynamic require of \"net\" is not supported" 与 "__dirname is not defined"）。
# 用 createRequire + __filename/__dirname shim 把 CJS 语义补回来。
CJS_SHIM='import { createRequire as __cr } from "node:module"; import { fileURLToPath as __f2p } from "node:url"; import { dirname as __dn } from "node:path"; const require = __cr(import.meta.url); const __filename = __f2p(import.meta.url); const __dirname = __dn(__filename);'
./node_modules/.bin/esbuild plugin-host/entry.ts \
  --bundle --platform=node --format=esm \
  --banner:js="$CJS_SHIM" \
  --outfile="$PLUGIN_DIR/lib/index.js"

echo "== 3/5 复制客户端 =="
cp plugin-host/client.js "$PLUGIN_DIR/lib/client.js"

echo "== 4/5 复制静态站点 =="
rm -rf "$PLUGIN_DIR/static"
mkdir -p "$PLUGIN_DIR/static"
cp -r dist/. "$PLUGIN_DIR/static/"

echo "== 5/5 复制示例 RTL 工程（排除生成目录） =="
rm -rf "$PLUGIN_DIR/sample-rtl"
mkdir -p "$PLUGIN_DIR/sample-rtl"
tar -C public/sample-rtl \
  --exclude=node_modules --exclude=.git --exclude=dist \
  --exclude=.rtlcockpit-out --exclude=vobj \
  -cf - . | tar -C "$PLUGIN_DIR/sample-rtl" -xf -

echo "== 插件包组装完成：$PLUGIN_DIR"
du -sh "$PLUGIN_DIR"
