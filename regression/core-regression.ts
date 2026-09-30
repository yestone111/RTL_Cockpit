// 真实工程核心回归（R1 回退的专属防线）
//
// 为什么需要它：纯函数单测只喂单模块小样本，而 R1（单文件多模块的模块边界）只有在
// **真实工程**上才暴露（`acx_fp_create_block.sv` 一个文件 4 个 module）。
//
// 检查项：
//   · 结构统计与「摘要哈希」：模块/端口/实例 + 信号清单（名称/来源/行号）
//   · pathId 全树唯一（红线 1）
//   · 「左右窗皆空」的信号数 = 0（R1 的直接表现）
//   · 每条摘选都能被 locateStatement 定位（写回安全，红线 10）→ 定位率 100%
//   · 摘选不越出所属模块行范围（模块边界，R1 的根因）
//
// 退出码：0=PASS  1=FAIL  3=SKIP（回归集不存在）
//
// 运行（run-all.sh 已封装）：
//   rtlcockpit/node_modules/.bin/esbuild regression/core-regression.ts \
//     --bundle --platform=node --format=cjs --outfile=/tmp/cr.cjs && node /tmp/cr.cjs

import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { buildProject } from '../rtlcockpit/src/core/project'
import { buildSignalIndex, locateStatement } from '../rtlcockpit/src/core/signalIndex'
import { analyzeSignalFlow } from '../rtlcockpit/src/core/signalFlow'
import type { InstanceNode, ModuleInfo } from '../rtlcockpit/src/core/types'

// 基线文件位置：run-all.sh 会显式传 RTL_REG_DIR；
// 手工运行请在 regression/ 目录下执行（或自行设置 RTL_REG_DIR）。
const HERE = process.env.RTL_REG_DIR ?? process.cwd()
const PROJECT = process.env.RTL_REG_PROJECT ?? '/home/killzone/work/FFN/rtl_prj_0929_morning/rtl_prj/rtl'
const BASELINE = join(HERE, 'baseline.json')
const UPDATE = process.env.RTL_REG_UPDATE_BASELINE === '1'

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.rtlcockpit-out', 'vobj'])

let pass = 0, fail = 0
const ok = (m: string) => { console.log(`  \x1b[32m✅\x1b[0m ${m}`); pass++ }
const bad = (m: string, extra?: string) => {
  console.log(`  \x1b[31m❌\x1b[0m ${m}`); if (extra) console.log(`       ↳ ${extra}`); fail++
}

/** djb2 哈希：把字符串数组折叠成短摘要 */
function digest(parts: string[]): string {
  const s = [...parts].sort().join('\n')
  let h = 5381
  for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0
  return h.toString(16).padStart(8, '0')
}

if (!existsSync(PROJECT)) {
  console.log(`\x1b[33m⚠ SKIP\x1b[0m 真实工程回归集不存在：${PROJECT}`)
  console.log('  用 RTL_REG_PROJECT=<工程 rtl 目录> 指定；RTL_REG_STRICT=1 时 SKIP 算失败。')
  process.exit(3)
}

// ---- 载入工程 ----
const files: Record<string, string> = {}
;(function walk(dir: string) {
  for (const e of readdirSync(dir)) {
    if (SKIP_DIRS.has(e)) continue
    const p = join(dir, e)
    if (statSync(p).isDirectory()) { walk(p); continue }
    if (!/\.(v|sv|svh|vh|vhd|vhdl|vho)$/i.test(e)) continue
    files[relative(PROJECT, p).split(sep).join('/')] = readFileSync(p, 'utf-8')
  }
})(PROJECT)

console.log(`回归集：${PROJECT}`)
console.log(`文件 ${Object.keys(files).length} 个`)

const project = buildProject(files)
const lookupModule = (n: string): ModuleInfo | undefined => project.moduleIndex.get(n)?.[0]

// ---- 逐模块统计 ----
const moduleParts: string[] = []
const signalParts: string[] = []
let instanceCount = 0
let dualEmpty = 0
let locateMiss = 0
let snippetTotal = 0
let portSnippets = 0
let outOfRange = 0
const dualEmptySamples: string[] = []
const outOfRangeSamples: string[] = []
const locateMissSamples: string[] = []

for (const mod of project.allModules) {
  const src = files[mod.file]
  if (!src) continue
  instanceCount += mod.instances.length
  moduleParts.push(
    `${mod.file}::${mod.moduleName}:ports=${mod.ports.length}:inst=${mod.instances
      .map(i => `${i.instanceName}(${i.moduleName})`).join(',')}`,
  )
  const idx = buildSignalIndex(mod, src)
  for (const s of idx.signals) {
    signalParts.push(`${mod.file}::${mod.moduleName}::${s.name}:${s.origin}:${s.line}`)
    const snips = idx.snippets.get(s.name) ?? []
    snippetTotal += snips.length
    for (const sn of snips) {
      if (sn.line < mod.lineRange[0] || sn.line > mod.lineRange[1]) {
        outOfRange++
        if (outOfRangeSamples.length < 5) {
          outOfRangeSamples.push(`${mod.file}::${mod.moduleName} ${s.name} L${sn.line}（模块 L${mod.lineRange[0]}-${mod.lineRange[1]}）`)
        }
      }
      // 端口兜底摘选（kind='port'，位于模块头端口表）**设计上不可写回**：
      // locateStatement 只认模块体，保存时会走"未定位已跳过"的提示路径。
      // 因此写回定位率只对"可写回摘选"（模块体内语句）做 100% 要求。
      if (sn.kind === 'port') { portSnippets++; continue }
      if (!locateStatement(src, mod, sn.line, sn.text)) {
        locateMiss++
        if (locateMissSamples.length < 8) locateMissSamples.push(`${mod.file}::${mod.moduleName} ${s.name} L${sn.line}`)
      }
    }
    const f = analyzeSignalFlow(mod, src, s.name, lookupModule)
    if (snips.length === 0 && f.sources.length === 0 && f.sinks.length === 0 && f.viaInstances.length === 0) {
      dualEmpty++
      if (dualEmptySamples.length < 8) dualEmptySamples.push(`${mod.file}::${mod.moduleName} → ${s.name}(${s.origin})`)
    }
  }
}

// ---- pathId 唯一性 ----
const pathIds: string[] = []
const dupPaths: string[] = []
const seenPath = new Set<string>()
;(function walkNodes(ns: InstanceNode[]) {
  for (const n of ns) {
    pathIds.push(n.pathId)
    if (seenPath.has(n.pathId)) dupPaths.push(n.pathId)
    seenPath.add(n.pathId)
    walkNodes(n.children)
  }
})(project.roots)

const stats = {
  files: Object.keys(files).length,
  modules: project.allModules.length,
  instances: instanceCount,
  nodes: pathIds.length,
  signals: signalParts.length,
  snippets: snippetTotal,
  portSnippets,
  pathIdDuplicates: dupPaths.length,
  dualEmptySignals: dualEmpty,
  locateMisses: locateMiss,
  outOfRangeSnippets: outOfRange,
  moduleDigest: digest(moduleParts),
  signalDigest: digest(signalParts),
}

// ---- 质量门禁 ----
console.log('\n== 质量门禁 ==')
ok(`模块 ${stats.modules} / 实例 ${stats.instances} / 树节点 ${stats.nodes} / 信号 ${stats.signals} / 摘选 ${stats.snippets}`)

if (dupPaths.length === 0) ok('pathId 全树唯一（红线 1）')
else bad(`pathId 有 ${dupPaths.length} 处重复`, dupPaths.slice(0, 5).join(', '))

if (dualEmpty === 0) ok('「左右窗皆空」的信号数 = 0（R1 防线）')
else bad(`有 ${dualEmpty} 个信号点开两窗皆空`, dualEmptySamples.join(' | '))

{
  const writable = snippetTotal - portSnippets
  if (locateMiss === 0) ok(`可写回摘选定位率 100%（${writable}/${writable}，红线 10；另有 ${portSnippets} 条端口兜底摘选按设计不可写回）`)
  else bad(`有 ${locateMiss} 条可写回摘选无法定位 → 编辑保存会被跳过`, locateMissSamples.join(' | '))
}

if (outOfRange === 0) ok('摘选全部落在所属模块行范围内（模块边界，R1 根因）')
else bad(`有 ${outOfRange} 条摘选越出所属模块`, outOfRangeSamples.join(' | '))

// ---- 基线比对 ----
console.log('\n== 基线比对 ==')
if (UPDATE || !existsSync(BASELINE)) {
  const prev = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf-8')) : {}
  writeFileSync(BASELINE, JSON.stringify({ ...prev, ...stats, updatedAt: new Date().toISOString() }, null, 2) + '\n')
  console.log(`  \x1b[33m↻\x1b[0m 已写入基线 ${BASELINE}`)
  console.log(`     moduleDigest=${stats.moduleDigest}  signalDigest=${stats.signalDigest}`)
  if (UPDATE) console.log('     注意：基线变更必须写进 regression/测试记录.md 并说明原因。')
} else {
  const base = JSON.parse(readFileSync(BASELINE, 'utf-8')) as Record<string, any>
  const cmp = (k: string, label: string) => {
    const a = base[k], b = (stats as any)[k]
    if (a === b) ok(`${label} 一致（${String(b).slice(0, 24)}）`)
    else bad(`${label} 与基线不一致`, `基线 ${String(a).slice(0, 48)} → 现在 ${String(b).slice(0, 48)}`)
  }
  cmp('moduleDigest', '模块结构摘要')
  cmp('signalDigest', '信号清单摘要')
  for (const k of ['modules', 'instances', 'nodes', 'signals', 'snippets', 'portSnippets']) {
    const a = base[k], b = (stats as any)[k]
    if (a === b) ok(`${k} 与基线一致（${b}）`)
    else bad(`${k} 变化：基线 ${a} → 现在 ${b}`, '确认符合预期后用 RTL_REG_UPDATE_BASELINE=1 更新，并在测试记录里说明')
  }
}

console.log(`\n结果：\x1b[32m${pass} 通过\x1b[0m / \x1b[31m${fail} 失败\x1b[0m`)
process.exit(fail > 0 ? 1 : 0)
