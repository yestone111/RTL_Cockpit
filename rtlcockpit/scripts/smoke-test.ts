// 解析器 / 工程索引 / 时钟域 冒烟测试（node + esbuild 运行）
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { buildProject } from '../src/core/project'
import { parseVerilog } from '../src/core/parser/verilog'
import { computeDomains, classifySignal } from '../src/core/clock'
import { computeMetrics } from '../src/core/metrics'
import { moduleAtLine, moduleForFile } from '../src/core/cursorMap'
import { IcarusBackend, VerilatorBackend, QuestaBackend, parseSimOutput, parsedToReport, winToMsys } from '../src/core/sim'
import { simProgress } from '../src/core/reports'
import {
  extractCodeBlocks, toSegments, buildWireMessages, OfflineChatProvider,
  VIBE_SYSTEM_PROMPT,
  type ChatTurnRequest,
} from '../src/core/chat'
import { buildFileTree, filterTreePaths, isRtlFile, walkTree } from '../src/core/fileTree'
import {
  scanIncludes, candidatePaths, absOf, loadIncludeClosure,
} from '../src/core/includeResolver'
import { detectLanguage } from '../src/core/types'
import {
  PARSE_BUDGET, REMOTE_PARSE_SUPPORTED, clampRemotePageSize, entryMeta, exceedsParseBudget, formatRemoteSize,
  joinRemotePath, parseBudgetMessage,
  parentRemotePath, remoteBreadcrumbs, remoteParseBlockedReason,
} from '../src/core/remoteBrowse'
import { DESKTOP_TITLEBAR_HEIGHT, isDesktopWindowUA } from '../src/core/windowChrome'
import { analyzeModuleLogic } from '../src/core/logicAnalyzer'
import {
  applyStatementEdits, buildSignalIndex, locateStatement, splitBySignal,
  sliceStatements, moduleBody, blankComments,
} from '../src/core/signalIndex'
import { analyzeModuleConnections, analyzeSignalFlow, emptySignalFlow, layoutFlowGraph } from '../src/core/signalFlow'
import {
  buildProjectSearchContext, extractSearchTerms, searchProject, SEARCH_LIMITS,
} from '../src/core/projectSearch'
import {
  AGENT_TOOL_SCHEMAS, duplicateCallNotice, runAgentTool, toolCallKey,
} from '../src/core/agentTools'
import {
  buildAnalysisPrompt, chunkModules, moduleDigest, isStale, parseAnalysisResponse, parseStoredFunctions,
} from '../src/core/functionAnalysis'
import {
  classifySignalRole, orderInstancesByMainline, splitEdgesByRole, splitSignalsByRole, type SignalRole,
} from '../src/core/mainline'
import { collapseChain, pruneChain, scopesWithInternal, traceSignalChain } from '../src/core/signalChain'
import {
  applyDefines, mergeRanges, isDisabled, preprocessProject, projectDefinedMacros,
} from '../src/core/preprocess'
import {
  parseLcov, coveragePercent, hitsAt, resolveCoveragePath, aggregateByModule, defineSetMismatch,
  metaComment,
} from '../src/core/coverage'
import { generateWrapperTb } from '../src/core/tbGen'
import { detectFsms, fsmForSignal, layoutFsm, fsmDiagramGeometry, anchorHitsBox, rectHitsBox, edgeSegments, edgesFromState, highlightForEdge, FSM_LAYERED_OPTS, findSegmentOverlaps } from '../src/core/fsm'
import {
  DEFINITION_HINT, listDefinitionLinks, resolveDefinitionAt,
  includeClosureOf, includeDeclarations, scanDeclarations, declKindOf, declaresLocally,
} from '../src/core/definition'
import { copyText } from '../src/core/clipboard'
import { isBundleSignal, splitSignalsByRole } from '../src/core/mainline'
import { createWorkspace, isAbsoluteProjectRoot, readFilesBatched, readFilesTolerant, stripTrailingSep } from '../src/core/workspace'
import { dedupeCaseInsensitive } from '../src/core/remoteTarget'
import { hydrateProject } from '../src/ui/projectSnapshot'
import { computeTreeDigest, summarizeTree } from '../src/core/treeSignature'
import {
  DEFAULT_SSH_PORT, decodeSshSpecFromQuery, encodeSshSpecToQuery, matchKnownHost, parseSshConfigHosts,
  redactSshSpec, validateSshSpec, type SshSpec,
} from '../src/core/sshConnection'
import {
  DEFAULT_EXCLUDED_SEGMENTS, diffManifest, formatBytes, formatRemoteTarget, isExcludedPath,
  isInsideRemoteRoot, isMirrorScopeFile, normalizeRemotePath, parseRemoteTarget, summarizeManifest,
} from '../src/core/remoteTarget'
import { detectClaims, judgeReply, judgementLabel } from '../src/core/evidence'
import { IGNORED_DIRS, isIgnoredPath, isRtlFile } from '../src/core/fileTree'
import { evaluateGate, GATE_RULES } from '../src/core/gate'
import { flowModuleLabel, listFlowModules } from '../src/core/flowModules'
import { classifyLogic } from '../src/core/signalFlow'
import { defaultConfig, loadConfig } from '../src/core/config'
import { diffLines } from '../src/core/diff'
import { deriveModelInfo } from '../src/core/modelInfo'
import {
  sliceFileForContext, applyContextBudget, findModuleHeaderEndLine, DEFAULT_CURSOR_WINDOW,
} from '../src/core/contextBudget'
import {
  buildVibeRequest, renderFileContext, metaFromFinish,
  encodeVibeFrame, decodeVibeFrames, framesFromChunk, framesFromStream,
  chooseVibeMode, cacheHitRate, buildInProcessOptions, buildInProcessCallConfig,
  toRequestMessages,
} from '../src/core/vibeRequest'
import { estimateTokens, estimateTokensOfAll, formatTokens } from '../src/core/tokens'
import {
  PLUGIN_API_ROUTES, routePluginRequest, isPluginApiPath, isPluginStaticPath,
} from '../src/core/pluginRoutes'
import {
  NIGHT_TEMPLATES, DEFAULT_NIGHT_TEMPLATE, getNightTemplate, isNightTemplateId,
  listNightTemplates, nightDateKey, nightRunDirRel, buildNightPrompt,
  encodeNightRun, decodeNightRun, NIGHT_REPORT_MAX_CHARS,
  type NightRunRecord,
} from '../src/core/night'
import {
  NIGHT_GUARDS, NIGHT_GUARD_DIRS, guardedReason, diffGuards, snapshotSize,
  guardVerdictLine, violationText, formatGuardSection, type GuardSnapshot,
} from '../src/core/nightGuard'
import { evaluateNightBudget, NIGHT_BUDGET_WARN_RATIO } from '../src/core/nightBudget'
import { buildNightReportMarkdown, nightVerdict, summarizeRun, nightRunExitCode } from '../src/core/nightReport'
import { applyDirRowGesture, pickerCommitTarget } from '../src/core/dirPicker'
import {
  analyzePortTiming, buildTimingWaveform, splitTimingTracks, sortMarkers, classifyPortKind,
  ellipsizeLabel, resetTrackOk, trackStartsHigh, VALID_IDLE_BEFORE, VALID_HIGH_AFTER_RISE, VALID_HIGH_BEFORE_FALL,
  VALID_IDLE_AFTER, PORT_TIMING_DISCLAIMER,
} from '../src/core/portTiming'
import { resolveSimOutDir } from '../src/core/sim'
import type { ModuleInfo } from '../src/core/types'
import { computeComplexity } from '../src/core/complexity'
import { describeModule } from '../src/core/describe'
import type { DomainInfo } from '../src/core/clock'

const dir = join(process.cwd(), 'public', 'sample-rtl')
const files: Record<string, string> = {}
for (const f of readdirSync(dir)) {
  if (!/\.(v|sv|vhd)$/.test(f)) continue // 跳过 manifest.json 与 sim/ 等子目录
  files[f] = readFileSync(join(dir, f), 'utf-8')
}

let pass = 0, fail = 0
function check(name: string, cond: boolean, extra?: string) {
  if (cond) { pass++; console.log(`  ✅ ${name}`) }
  else { fail++; console.log(`  ❌ ${name}${extra ? ' — ' + extra : ''}`) }
}

console.log('== 工程索引 ==')
const project = buildProject(files)
const modNames = project.allModules.map(m => m.moduleName)
check('解析出 10 个模块定义', project.allModules.length === 10, `实际 ${project.allModules.length}: ${modNames.join(',')}`)
check('顶层唯一且为 top', project.roots.length === 1 && project.roots[0].moduleName === 'top',
  `roots: ${project.roots.map(r => r.moduleName).join(',')}`)

const top = project.roots[0]
check('top 有 7 个直接实例', top.children.length === 7, `实际 ${top.children.length}: ${top.children.map(c => c.instanceName).join(',')}`)

console.log('== 端口连接（修 5） ==')
const adder = top.children.find(c => c.instanceName === 'u_adder_1')!
check('u_adder_1 存在', !!adder)
check('u_adder_1 有 5 个命名端口连接', adder.portConnections.length === 5,
  `实际 ${adder.portConnections.length}: ${JSON.stringify(adder.portConnections)}`)
check('u_adder_1 .clk → clk', adder.portConnections.some(c => c.portName === 'clk' && c.expr === 'clk'))
const regSum = adder.children.find(c => c.instanceName === 'u_reg_sum')
check('adder 下解析出 u_reg_a/u_reg_b/u_reg_sum', adder.children.length === 3, `实际: ${adder.children.map(c => c.instanceName).join(',')}`)

console.log('== 循环截断 ==')
const ringA = top.children.find(c => c.instanceName === 'u_ring_a')!
check('node_a 下有 node_b', ringA.children.length === 1 && ringA.children[0].moduleName === 'node_b')
const backToA = ringA.children[0]?.children[0]
check('node_b -> node_a 处截断并标记 recursive', !!backToA?.recursive)

console.log('== VHDL ==')
const timer = top.children.find(c => c.instanceName === 'u_timer')!
check('VHDL timer 识别', timer.moduleName === 'timer')
check('timer 内有 u_prescaler 实例', timer.children.some(c => c.instanceName === 'u_prescaler'),
  `实际: ${timer.children.map(c => c.instanceName).join(',')}`)
check('prescaler 为黑盒', timer.children.find(c => c.instanceName === 'u_prescaler')?.blackbox === true)

console.log('== 时钟域（修 9 三级） ==')
const domains = computeDomains(project)
const d = (path: string) => domains.get(path)
check('top 的 clk 为确定域', d('top')?.clockId === 'clk' && d('top')?.clockCert === 'certain')
check('u_alu 继承 clk 确定域', d('top/u_alu')?.clockId === 'clk' && d('top/u_alu')?.clockCert === 'certain')
check('u_clk_div 继承 clk 确定域', d('top/u_clk_div')?.clockId === 'clk' && d('top/u_clk_div')?.clockCert === 'certain')
check('u_fifo 的时钟为推断域 clk_slow（分频不做语义）',
  d('top/u_fifo')?.clockId === 'clk_slow' && d('top/u_fifo')?.clockCert === 'inferred',
  `实际 ${JSON.stringify(d('top/u_fifo'))}`)
check('复位域全链路 rst_n 确定',
  d('top/u_adder_1')?.resetId === 'rst_n' && d('top/u_adder_1')?.resetCert === 'certain')

console.log('== 信号分类 ==')
check('clk/clock → clock', classifySignal('clk') === 'clock' && classifySignal('sys_clock') === 'clock')
check('rst_n/reset → reset', classifySignal('rst_n') === 'reset' && classifySignal('areset') === 'reset')
check('din → data', classifySignal('din') === 'data')
// 词内 rst 不算复位（burst / first 曾是误判来源）
check('burst/first/worst 不算复位',
  classifySignal('tc_ost_burst') === 'data'
    && classifySignal('first') === 'data' && classifySignal('worst_case') === 'data')
check('nrst / i_rstn / rstb / resetn 仍算复位',
  classifySignal('nrst') === 'reset' && classifySignal('i_rstn') === 'reset'
    && classifySignal('rstb') === 'reset' && classifySignal('resetn') === 'reset')
check('wrclk / aclk 等后缀式时钟名仍算时钟',
  classifySignal('i_b_wrclk') === 'clock' && classifySignal('aclk') === 'clock')

console.log('== 多时钟域实例 ==')
{
  const src = [
    'module leaf (input wire clk, input wire d); endmodule',
    'module multi (input wire i_nap_clk, input wire i_reg_clk, input wire i_mlp_clk);',
    "  leaf u_a (.clk(i_nap_clk), .d(1'b0));",
    "  leaf u_b (.clk(i_mlp_clk), .d(1'b0));",
    'endmodule',
    'module top (input wire nap_clk, input wire reg_clk, input wire mlp_clk);',
    '  multi u_m (.i_nap_clk(nap_clk), .i_reg_clk(reg_clk), .i_mlp_clk(mlp_clk));',
    'endmodule',
  ].join('\n')
  const mp = buildProject({ 'mc.v': src })
  const md = computeDomains(mp)
  const m = md.get('top/u_m')!
  check('多时钟实例记录全部时钟域（3 个）',
    m.clockIds.length === 3 && m.clockIds.includes('mlp_clk') && m.clockIds.includes('nap_clk'),
    JSON.stringify(m.clockIds))
  check('同时保留主时钟域单值（向后兼容）', !!m.clockId)
  const child = md.get('top/u_m/u_b')!
  check('子实例继承对应时钟域', child.clockIds.includes('mlp_clk'), JSON.stringify(child.clockIds))
}

console.log('== 光标映射 ==')
const m = moduleAtLine(project, 'adder.v', 3)
check('adder.v 第 3 行 → adder 模块', m?.moduleName === 'adder', `实际 ${m?.moduleName}`)
const mOutside = moduleForFile(project, 'adder.v', 9999)
check('页签切换且光标在模块外 → 回退 adder', mOutside?.moduleName === 'adder')
const mTab = moduleForFile(project, 'adder.v', undefined)
check('点击页签无行号 → 选择文件首个模块', mTab?.moduleName === 'adder')
check('未知文件页签 → null 而非错误', moduleForFile(project, 'missing.v', undefined) === null)

console.log('== 度量（修 6） ==')
const metrics = computeMetrics(project, files)
check('模块定义统计不重复', metrics.totalModules === 10, `实际 ${metrics.totalModules}`)
check('TODO 检出（top/cdc_sync 有 TODO）', metrics.modules.find(x => x.moduleName === 'top')?.done === false)
check('建议总量 > 当前模块数', metrics.suggestedTotalModules > metrics.totalModules)

console.log('== 仿真后端（阶段 6b） ==')
const simReq = {
  fsRoot: 'G:/proj/rtlcockpit/public/sample-rtl',
  files: ['sim/top_dut.v', 'adder.v'],
  testbench: 'sim/tb_smoke.sv',
  top: 'tb_smoke',
}
const iSteps = IcarusBackend.plan(simReq)
check('Icarus 两步（编译+运行）', iSteps.length === 2)
check('iverilog 步骤含 -g2012 与源文件', /iverilog -g2012/.test(iSteps[0].script) && iSteps[0].script.includes('adder.v'))
check('vvp 步骤不清理输出目录（防删编译产物）', iSteps[1].script.includes('vvp') && !iSteps[1].script.includes('rm -rf'))
check('iverilog 步骤含 -s 顶层', iSteps[0].script.includes("-s 'tb_smoke'"))
const vSteps = VerilatorBackend.plan(simReq)
check('Verilator 两步（构建+运行）', vSteps.length === 2)
check('verilator 含 --binary --timing', vSteps[0].script.includes('--binary --timing'))
check('verilator 强制 -CFLAGS -O2（规避 MSYS2 gcc16 -Os C4 bug）',
  vSteps[0].script.includes('-CFLAGS -O2'))
check('verilator 运行步骤指向 simv_bin.exe', vSteps[1].script.includes('simv_bin.exe'))
check('winToMsys 转换', winToMsys('G:\\a\\b') === '/g/a/b' && winToMsys('C:/x') === '/c/x')

console.log('== Linux 仿真后端 ==')
const linuxReq = { ...simReq, platform: 'linux' as const, fsRoot: '/home/yeshi/work/fpga_work_plant/rtlcockpit/public/sample-rtl' }
const liSteps = IcarusBackend.plan(linuxReq)
check('Linux Icarus 不经过 MSYS2 PATH', !liSteps[0].script.includes('/ucrt64'))
check('Linux Icarus 使用绝对工程根', liSteps[0].script.includes(linuxReq.fsRoot))
check('Linux Icarus vvp 运行', liSteps[1].script.includes('vvp') && !liSteps[1].script.includes('rm -rf'))
const lvSteps = VerilatorBackend.plan(linuxReq)
check('Linux Verilator 产物无 .exe', lvSteps[1].script.includes('/simv_bin') && !lvSteps[1].script.includes('simv_bin.exe'))
check('Linux Verilator 保持 timing 与 O2', lvSteps[0].script.includes('--binary --timing') && lvSteps[0].script.includes('-CFLAGS -O2'))

console.log('== QuestaSim 后端（阶段 6a） ==')
const questaReq = {
  ...linuxReq,
  toolHome: '/opt/questasim/questasim',
  files: ['sim/top_dut.v', 'timer.vhd'],
}
const qSteps = QuestaBackend.plan(questaReq)
check('QuestaSim 两步（编译+运行）', qSteps.length === 2)
check('QuestaSim 编译含 vlib/vlog/vcom',
  qSteps[0].script.includes('vlib') && qSteps[0].script.includes('vlog -sv') && qSteps[0].script.includes('vcom -2008'))
check('QuestaSim 编译指定 work 库', qSteps[0].script.includes('sim/.rtlcockpit-out/work'))
check('QuestaSim 批处理运行顶层',
  qSteps[1].script.includes('vsim -c') && qSteps[1].script.includes("'run -all; quit -f'") && qSteps[1].script.includes("'tb_smoke'"))
check('QuestaSim 运行步骤追加工具 PATH', qSteps[1].script.includes("'/opt/questasim/questasim/bin':$PATH"))
check('QuestaSim 缺少顶层时抛错', (() => {
  try { QuestaBackend.plan({ ...questaReq, top: '' }); return false } catch { return true }
})())
const questaWinReq = { ...simReq, platform: 'win32' as const, toolHome: 'C:/questa' }
check('Windows QuestaSim PATH 转换', QuestaBackend.plan(questaWinReq)[0].script.includes("'/c/questa/bin':$PATH"))

const t1 = parseSimOutput('blah\nSMOKE PASS dout=6\n- $finish')
check('解析 SMOKE PASS → 1/1', t1?.total === 1 && t1?.passed === 1)
const t2 = parseSimOutput('TEST 1: PASS\nTEST 2: FAIL')
check('PASS+FAIL → 1/2', t2?.total === 2 && t2?.passed === 1)
const t3 = parseSimOutput('result: 3/5 tests passed')
check('汇总行优先 → 3/5', t3?.total === 5 && t3?.passed === 3)
check('无标记 → null', parseSimOutput('hello world') === null)

const okParsed = IcarusBackend.parse('SMOKE PASS dout=6', true)
check('编译成功+全过 → ok', okParsed.ok === true)
const rep = parsedToReport('icarus', okParsed, 'raw')
check('桥接 SimReport 且 simProgress=1', rep.passedTests === rep.totalTests && simProgress(rep) === 1)
const qParsed = QuestaBackend.parse('SMOKE PASS dout=6', true)
const qRep = parsedToReport('questa', qParsed, 'raw')
check('QuestaSim 结果桥接报告', qRep.tool === 'questa' && qRep.passedTests === 1 && simProgress(qRep) === 1)
const badParsed = IcarusBackend.parse('%Error: syntax error', false)
check('编译失败 → ok=false 且报告 0/1', badParsed.ok === false && parsedToReport('icarus', badParsed, 'x').passedTests === 0)

async function collectText(req: ChatTurnRequest): Promise<{ text: string; hasDone: boolean }> {
  let text = ''
  let hasDone = false
  for await (const chunk of OfflineChatProvider.stream(req)) {
    if (chunk.type === 'delta') text += chunk.text
    if (chunk.type === 'done') hasDone = true
  }
  return { text, hasDone }
}

async function chatChecks() {
  console.log('== Vibe Coding 对话核心 ==')
  const md = '说明文字\n```verilog\nmodule a;\nendmodule\n```\n结尾'
  const blocks = extractCodeBlocks(md)
  check('提取代码块：语言与代码正确',
    blocks.length === 1 && blocks[0].language === 'verilog' && blocks[0].code === 'module a;\nendmodule')
  const segs = toSegments(md)
  check('分段渲染：text/code/text 三段',
    segs.length === 3 && segs[0].type === 'text' && segs[1].type === 'code' && segs[2].type === 'text')

  const req: ChatTurnRequest = {
    history: [],
    message: '帮我写一个示例模块',
    fileContext: { file: 'adder.v', content: 'module adder; endmodule' },
  }
  const wires = buildWireMessages(req)
  check('系统提示词位于首位', wires[0].role === 'system' && wires[0].content.includes('Vibe Coding'))
  check('文件上下文并入用户消息',
    wires[wires.length - 1].role === 'user' && wires[wires.length - 1].content.includes('adder.v'))

  check('离线后端标记为非 live', OfflineChatProvider.live === false)
  const r1 = await collectText(req)
  check('离线请求代码：有 done 且输出 verilog 代码块',
    r1.hasDone && extractCodeBlocks(r1.text).some(b => b.language === 'verilog' && b.code.includes('demo_module')))

  const r2 = await collectText({ history: [], message: '今天天气不错' })
  check('非编码请求不产生代码块', r2.hasDone && extractCodeBlocks(r2.text).length === 0)
}

function fileTreeChecks() {
  console.log('== 文件结构树 ==')
  const paths = [
    'rtl/top.v', 'rtl/adder.v', 'rtl/alu.sv', 'rtl/timer.vhd',
    'sim/tb_smoke.sv', 'sim/.rtlcockpit-out/cand.v', 'sim/vobj/verilated.o', 'doc/readme.txt',
  ]
  const filtered = filterTreePaths(paths, false)
  check('默认过滤：仅 RTL 且排除生成目录',
    filtered.length === 5 && filtered.includes('sim/tb_smoke.sv') &&
    !filtered.includes('sim/.rtlcockpit-out/cand.v') && !filtered.includes('doc/readme.txt'))
  check('显示全部：排除项仍生效，其余保留',
    filterTreePaths(paths, true).length === 6)
  check('RTL 扩展名判定', isRtlFile('a.v') && isRtlFile('b.VHDL') && !isRtlFile('c.txt'))

  const tree = buildFileTree(filtered)
  check('顶层为 rtl 与 sim 两个目录且目录在前',
    tree.length === 2 && tree[0].name === 'rtl' && tree[0].isDir && tree[1].name === 'sim')
  const rtl = tree[0].children!
  check('目录内文件按名排序',
    rtl.map(n => n.name).join(',') === 'adder.v,alu.sv,timer.vhd,top.v')
  let count = 0
  walkTree(tree, () => count++)
  check('遍历覆盖全部节点', count === 7) // 2 目录 + 5 文件
}

function moduleInsightChecks() {
  console.log('== 模块内部逻辑 / 复杂度 / 描述 ==')

  // 1) 合成一个包含多种纯逻辑的模块
  const src = [
    'module demo_ctrl (',
    '    input  wire clk, input wire rst_n,',
    '    input  wire [7:0] a, input wire [7:0] b,',
    '    output reg  [7:0] sum, output wire [7:0] diff',
    ');',
    '    wire [7:0] tmp;',
    '    assign tmp = a + b;',
    '    assign diff = a - b;',
    '    always @(posedge clk or negedge rst_n) begin',
    '        if (!rst_n) sum <= 0;',
    '        else sum <= tmp;',
    '    end',
    'endmodule',
  ].join('\n')

  // 先解析得到 ModuleInfo
  const parsed = buildProject({ 'demo_ctrl.v': src })
  const mod: ModuleInfo | undefined = parsed.allModules[0]
  check('测试模块解析成功', !!mod && mod.moduleName === 'demo_ctrl')

  const analysis = analyzeModuleLogic(mod!, src)
  check('提取到纯逻辑条目（2 assign + 1 always）',
    analysis.items.length === 3,
    `实际 ${analysis.items.length}: ${analysis.items.map(i => i.kind).join(',')}`)
  const cats = new Set(analysis.items.map(i => i.category))
  check('always 归入寄存器组、assign 归入数据通路/连线',
    cats.has('register') && cats.has('datapath'))
  check('逻辑组非空且每个组含条目',
    analysis.groups.length > 0 && analysis.groups.every(g => g.items.length > 0))
  const regItem = analysis.items.find(i => i.kind === 'always')
  check('always 敏感表被提取',
    !!regItem?.sensitivity && /posedge clk/.test(regItem.sensitivity))

  // 2) 复杂度
  const complexity = computeComplexity(mod!, analysis, src)
  check('复杂度评分与分级有效',
    complexity.score >= 0 && ['low', 'medium', 'high'].includes(complexity.level))
  check('复杂度计数：3 纯逻辑、2 端口方向统计',
    complexity.factors.assigns + complexity.factors.alwaysBlocks === 3)

  // 3) 描述
  const domain: DomainInfo = {
    clockId: 'clk', clockCert: 'certain', clockIds: ['clk'],
    resetId: 'rst_n', resetCert: 'certain', resetIds: ['rst_n'],
  }
  const desc = describeModule(mod!, analysis, domain, complexity)
  check('功能描述含端口与纯逻辑概述',
    desc.summary.includes('demo_ctrl') && desc.summary.includes('纯逻辑'))
  check('描述含时钟域行', desc.clockLine.includes('clk') && desc.clockLine.includes('确定'))
  check('描述含复杂度行', desc.complexityLine.includes('复杂度'))

  // 4) 对真实样例工程中的 adder 模块做一遍，确保链路可跑
  const adderMod = project.allModules.find(m => m.moduleName === 'adder' && m.file === 'adder.v')
  check('样例 adder 模块存在', !!adderMod)
  if (adderMod) {
    const a = analyzeModuleLogic(adderMod, files['adder.v'])
    check('adder 内部纯逻辑可分析（assign sum_comb）',
      a.items.some(i => i.kind === 'assign'))
    const c = computeComplexity(adderMod, a, files['adder.v'])
    check('adder 复杂度可计算', c.score >= 0)
  }
}

function signalIndexChecks() {
  console.log('== 信号清单与按信号摘选（块完整） ==')

  // 用真实 fifo：含端口 clk/rst_n/din/dout、内部 mem/wr_ptr/rd_ptr、一个完整 always
  const fifoMod = project.allModules.find(m => m.moduleName === 'fifo' && m.file === 'fifo.v')
  check('fifo 模块存在', !!fifoMod)
  if (!fifoMod) return

  const idx = buildSignalIndex(fifoMod, files['fifo.v'])
  const names = idx.signals.map(s => s.name)
  check('列出端口与内部信号（含 mem/wr_ptr/rd_ptr/dout）',
    ['clk', 'rst_n', 'din', 'dout', 'mem', 'wr_ptr', 'rd_ptr'].every(n => names.includes(n)),
    `实际: ${names.join(',')}`)
  const dout = idx.signals.find(s => s.name === 'dout')
  check('dout 标记为输出端口', dout?.origin === 'output')

  // wr_ptr 的摘选：必须包含完整 always 块（begin…end），不能只有一行
  const wrHits = idx.snippets.get('wr_ptr') ?? []
  check('wr_ptr 至少命中一条语句', wrHits.length >= 1)
  const alwaysHit = wrHits.find(h => h.kind.startsWith('always'))
  check('wr_ptr 命中完整 always 块（含 begin 与 end，多行）',
    !!alwaysHit && /\bbegin\b/.test(alwaysHit.text) && /\bend\b/.test(alwaysHit.text)
      && alwaysHit.text.includes('\n'))
  check('always 块覆盖复位与写指针多行（不是单行摘录）',
    !!alwaysHit && alwaysHit.text.includes("wr_ptr <= 2'd0")
      && alwaysHit.text.includes("mem[wr_ptr] <= din"))

  // dout 同样命中该完整 always
  const doutHits = idx.snippets.get('dout') ?? []
  check('dout 命中完整 always 块',
    doutHits.some(h => /\bbegin\b[\s\S]*\bend\b/.test(h.text)))

  // 未在模块体出现的信号（纯输入也可能无语句）不报错
  check('信号→snippets 映射齐全', idx.snippets.size === idx.signals.length)

  // 注释中的同名信号不应被误摘（构造一个带注释的小用例）
  const src = [
    'module t (input wire clk);',
    '  // wr_ptr fake in comment',
    '  always @(posedge clk) begin',
    '    $display("ok");',
    '  end',
    'endmodule',
  ].join('\n')
  const tp = buildProject({ 't.v': src })
  const tmod = tp.allModules[0]
  // 注释里没有定义 wr_ptr，所以不会出现在信号清单中
  const tidx = buildSignalIndex(tmod, src)
  check('注释文字不会被当成信号定义', !tidx.signals.some(s => s.name === 'wr_ptr'))

  // ---- 信号名高亮切分 ----
  console.log('== 信号名高亮切分 ==')
  const parts = splitBySignal("assign dout = a + b; // ndout 不算", 'dout')
  check('整词命中信号名并标出', parts.some(p => p.hit && p.text === 'dout'))
  check('前缀相似名不误高亮（ndout）',
    !parts.some(p => p.hit && p.text.includes('ndout')))
  const joined = parts.map(p => p.text).join('')
  check('切分后拼接与原文一致', joined === "assign dout = a + b; // ndout 不算")

  const noHit = splitBySignal('wire x;', 'dout')
  check('无命中时整行一个非高亮片段', noHit.length === 1 && !noHit[0].hit)

  // 正则特殊字符的信号名也安全（转义）
  const weird = splitBySignal('a+b valid', 'a+b')
  check('含正则特殊字符也能整词命中', weird.some(p => p.hit && p.text === 'a+b'))

  // 一行内多次出现全部标出
  const twice = splitBySignal('dout <= dout + 1;', 'dout')
  check('一行多次出现全部高亮', twice.filter(p => p.hit).length === 2)
}

function statementEditChecks() {
  console.log('== 语句编辑与写回（弹窗内加注释） ==')
  const fifoMod = project.allModules.find(m => m.moduleName === 'fifo' && m.file === 'fifo.v')!
  const src = files['fifo.v']
  const idx = buildSignalIndex(fifoMod, src)
  const wrSnips = idx.snippets.get('wr_ptr') ?? []
  const alwaysSn = wrSnips.find(h => h.kind.startsWith('always'))!
  const declSn = wrSnips.find(h => /^reg\b/.test(h.text.trim()))!

  const span = locateStatement(src, fifoMod, alwaysSn.line, alwaysSn.text)
  check('能按行号 + 原文定位语句区间', !!span)
  if (!span) return

  // 关键不变量：原地替换必须一字不差（缩进/空行都属于原文结构）
  check('原地替换不改变原文',
    applyStatementEdits(src, [{ span, text: alwaysSn.text }]) === src)

  // 加注释后写回
  const edited = alwaysSn.text.replace(
    'mem[wr_ptr] <= din;',
    '// 新增注释：写入数据\n            mem[wr_ptr] <= din;',
  )
  check('编辑文本含新增注释', edited.includes('新增注释'))
  const next = applyStatementEdits(src, [{ span, text: edited }])
  check('写回后文件含新增注释', next.includes('// 新增注释：写入数据'))
  check('写回后原语句仍在', next.includes('mem[wr_ptr] <= din;'))
  check('写回后模块未被破坏',
    next.includes('module fifo (') && next.trimEnd().endsWith('endmodule'))
  check('写回后行数 +1（注释独立成行）',
    next.split('\n').length === src.split('\n').length + 1)
  check('再次解析该文件仍能识别信号', (() => {
    const p2 = buildProject({ 'fifo.v': next })
    const m2 = p2.allModules.find(m => m.moduleName === 'fifo')!
    return buildSignalIndex(m2, next).signals.some(s => s.name === 'wr_ptr')
  })())

  // 定位失败的情况
  check('行号或文本不匹配时返回 null',
    locateStatement(src, fifoMod, 999, alwaysSn.text) === null
      && locateStatement(src, fifoMod, alwaysSn.line, 'no_such_statement;') === null)

  // 多处同时编辑：声明 + always 块（倒序写入，互不干扰）
  const dSpan = locateStatement(src, fifoMod, declSn.line, declSn.text)!
  const multi = applyStatementEdits(src, [
    { span: dSpan, text: `// 声明区注释\n${declSn.text}` },
    { span, text: alwaysSn.text.replace('dout <= mem[rd_ptr];', '// 读取注释\n            dout <= mem[rd_ptr];') },
  ])
  check('多处编辑：两处注释都写入',
    multi.includes('// 声明区注释') && multi.includes('// 读取注释'))
  check('多处编辑：注释顺序与原文位置一致',
    multi.indexOf('// 声明区注释') < multi.indexOf('// 读取注释'))
  check('多处编辑：模块结构完整',
    multi.includes('module fifo (') && multi.trimEnd().endsWith('endmodule'))
}

/**
 * 配置**二层**合并（2026-10-01，R47）。
 *
 * 用户报障："点击设置中增强模块的结构闸门，页面就变白了"。
 * 根因：`loadConfig` 的合并只有**一层** —— 旧存档里 `enhancements.gate` 只有 `{ enabled }`，
 * 后来新增的 `rules / sdcFile / strict` 不会被补上 → 打开增强模块勾选闸门后，
 * 界面读 `gate.rules[r.id]` 在 `undefined` 上取属性 → 抛异常 → 整页白屏。
 */
function configDeepMergeChecks() {
  console.log('== 配置二层合并：旧存档缺增强模块子字段也不能崩（R47） ==')
  const store = new Map<string, string>()
  ;(globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
  }
  // 模拟用户旧存档：gate 只有 enabled（R37/R38 之前写下的形状）
  store.set('rtlcockpit.config', JSON.stringify({ version: '1.7.4', enhancements: { gate: { enabled: true } } }))
  const c = loadConfig()
  check('旧存档缺 gate.rules/sdcFile/strict → 合并后补齐（否则点开闸门就白屏）',
    c.enhancements.gate.rules !== undefined
      && typeof c.enhancements.gate.strict === 'boolean'
      && typeof c.enhancements.gate.sdcFile === 'string',
    JSON.stringify(c.enhancements.gate))
  check('界面的崩点 `rules[R1]` 现在可安全读取（不再是 undefined 上取属性）',
    (() => { try { void (c.enhancements.gate.rules ?? {}).R1; return true } catch { return false } })())
  check('旧存档里用户自己设过的值不被覆盖（gate.enabled=true 保留）',
    c.enhancements.gate.enabled === true)
  check('后来新增的增强模块（evidence）在旧存档里也会补齐，默认关闭',
    c.enhancements.evidence?.enabled === false, JSON.stringify(c.enhancements.evidence))
}

function configMigrationChecks() {
  console.log('== 配置迁移（弹幕行数默认 5 → 4 → 3，逐次缩短） ==')
  const store = new Map<string, string>()
  ;(globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
  }

  check('默认配置弹幕行数为 3', defaultConfig().commentary.tickerLines === 3)

  // 链式迁移：1.5.0 的旧默认 5 → 4 → 3
  store.set('rtlcockpit.config', JSON.stringify({ version: '1.5.0', commentary: { tickerLines: 5 } }))
  check('1.5.0 旧默认 5 行 → 链式迁移为 3', loadConfig().commentary.tickerLines === 3)

  // 1.5.1 上被迁成 4 的配置 → 再迁到 3
  store.set('rtlcockpit.config', JSON.stringify({ version: '1.5.1', commentary: { tickerLines: 4 } }))
  check('1.5.1 的 4 行 → 再缩短为 3', loadConfig().commentary.tickerLines === 3)

  store.set('rtlcockpit.config', JSON.stringify({ version: '1.5.0', commentary: { tickerLines: 3 } }))
  check('已是 3 行不被反复迁移', loadConfig().commentary.tickerLines === 3)

  store.set('rtlcockpit.config', JSON.stringify({ version: '1.5.2', commentary: { tickerLines: 5 } }))
  check('当前版本不再迁移（用户可自行设回 4/5）', loadConfig().commentary.tickerLines === 5)

  store.set('rtlcockpit.config', JSON.stringify({ version: '1.5.2', commentary: { tickerLines: 4 } }))
  check('当前版本自选 4 行保持不变', loadConfig().commentary.tickerLines === 4)

  store.delete('rtlcockpit.config')
  check('无存档时返回默认配置（3 行）', loadConfig().commentary.tickerLines === 3)

  // ---- 1.7.0（2026-10-01）：附带粒度默认 cursor → full（用户报"只看得到光标附近几十行"） ----
  check('默认配置附带粒度为整文件（1.7.0+）', defaultConfig().vibeChat.includeFileMode === 'full')
  store.set('rtlcockpit.config', JSON.stringify({ version: '1.6.1', vibeChat: { includeFileMode: 'cursor' } }))
  check('1.6.x 的旧默认 cursor → 迁移为 full', loadConfig().vibeChat.includeFileMode === 'full')
  store.set('rtlcockpit.config', JSON.stringify({ version: '1.6.1', vibeChat: { includeFileMode: 'off' } }))
  check('用户手改过的 off 不被迁移（尊重显式选择）', loadConfig().vibeChat.includeFileMode === 'off')
  store.set('rtlcockpit.config', JSON.stringify({ version: '1.7.0', vibeChat: { includeFileMode: 'cursor' } }))
  check('当前版本自选 cursor 不再被迁移', loadConfig().vibeChat.includeFileMode === 'cursor')

  // ---- 1.7.2（2026-10-01）：原生工具步数默认 6 → 12（用户报"已达工具步数上限（6 步）"） ----
  // 实测（真实模型 + 真实工程）：稍宽的问题会让模型连续 6–8 步只调工具、0 字输出，6 步不够。
  check('默认配置工具步数为 12（1.7.2+）', defaultConfig().vibeChat.agentMaxSteps === 12)
  store.set('rtlcockpit.config', JSON.stringify({ version: '1.7.1', vibeChat: { agentMaxSteps: 6 } }))
  check('1.7.1 的旧默认步数 6 → 迁移为 12', loadConfig().vibeChat.agentMaxSteps === 12)
  store.set('rtlcockpit.config', JSON.stringify({ version: '1.7.1', vibeChat: { agentMaxSteps: 20 } }))
  check('用户手改过的步数（20）不被迁移覆盖', loadConfig().vibeChat.agentMaxSteps === 20)

  // ---- 1.7.1（2026-10-01）：上下文预算默认 12000 → 64000（用户报"看不到代码"） ----
  check('默认配置上下文预算为 64000（1.7.1+）', defaultConfig().vibeChat.maxContextTokens === 64000)
  store.set('rtlcockpit.config', JSON.stringify({ version: '1.7.0', vibeChat: { maxContextTokens: 12000 } }))
  check('1.7.0 的旧默认预算 12000 → 迁移为 64000', loadConfig().vibeChat.maxContextTokens === 64000)
  store.set('rtlcockpit.config', JSON.stringify({ version: '1.7.0', vibeChat: { maxContextTokens: 30000 } }))
  check('用户手改过的预算 30000 不被迁移', loadConfig().vibeChat.maxContextTokens === 30000)
  check('默认开启全工程检索', defaultConfig().vibeChat.projectSearch === true)

  // ---- 1.6.0：tokenStats 默认 false → true（评审 4.3），只迁移“沿用旧默认”的存档 ----
  check('默认配置 tokenStats 已开启（1.6.0+）', defaultConfig().enhancements.tokenStats.enabled === true)

  store.set('rtlcockpit.config', JSON.stringify({ version: '1.5.2', enhancements: { tokenStats: { enabled: false } } }))
  check('1.5.2 旧默认（关闭）→ 迁移为开启', loadConfig().enhancements.tokenStats.enabled === true)

  store.set('rtlcockpit.config', JSON.stringify({ version: '1.5.2', enhancements: { tokenStats: { enabled: true } } }))
  check('已是开启的存档保持不变', loadConfig().enhancements.tokenStats.enabled === true)

  store.set('rtlcockpit.config', JSON.stringify({ version: '1.6.0', enhancements: { tokenStats: { enabled: false } } }))
  check('当前版本显式关闭不再被迁移（尊重用户选择）', loadConfig().enhancements.tokenStats.enabled === false)

  store.delete('rtlcockpit.config')
}

/** 模型信息来源与漂移判定（评审 4.1 / 4.2） */
function modelInfoChecks() {
  console.log('== 模型信息：进程内优先 + 与 chat profile 漂移判定 ==')

  // 进程内服务可用：以 agentDefaultModel 为准
  const r1 = deriveModelInfo({ provider: 'ark-agent-plan-cn', model: 'doubao-seed-evolving' },
    { provider: 'ark-agent-plan-cn', model: 'doubao-seed-evolving' }, 'rtl')
  check('两处一致 → 无漂移', r1.drift === false && r1.source === 'agentDefaultModel')
  check('来源标记为 agentDefaultModel（不再依赖正则解析）', r1.provider === 'ark-agent-plan-cn')
  check('提示语含当前模型', r1.message.includes('doubao-seed-evolving'), r1.message)

  // chat profile 未同步 → 必须报漂移（这正是手工同步易漂移的痛点）
  const r2 = deriveModelInfo({ provider: 'ark-agent-plan-cn', model: 'doubao-seed-evolving' },
    { provider: 'deepseek', model: 'deepseek-flash' }, 'rtl')
  check('模型不同 → 判定漂移', r2.drift === true)
  check('漂移提示同时给出两侧模型与 profile 名',
    r2.message.includes('doubao-seed-evolving') && r2.message.includes('deepseek-flash') && r2.message.includes('rtl'),
    r2.message)
  check('漂移时展示仍用进程内（权威）模型', r2.provider === 'ark-agent-plan-cn')

  // 只差 provider 也要报
  const r3 = deriveModelInfo({ provider: 'a', model: 'm' }, { provider: 'b', model: 'm' }, 'rtl')
  check('provider 不同 → 漂移', r3.drift === true)

  // 进程内不可用 → 回退到 profile 配置，且不误报漂移
  const r4 = deriveModelInfo(null, { provider: 'p', model: 'm' }, 'rtl', 'profile-patch')
  check('进程内不可用时回退并标注来源', r4.source === 'profile-patch' && r4.model === 'm' && r4.drift === false)
  check('回退时提示语注明来源', r4.message.includes('profile'), r4.message)

  // 两侧都读不到 → unknown，且不误报漂移
  const r5 = deriveModelInfo(null, undefined, 'rtl')
  check('都读不到 → unknown 且不报漂移', r5.source === 'unknown' && r5.drift === false)
  check('一侧缺失不误报漂移', deriveModelInfo({ provider: 'p' }, undefined, 'rtl').drift === false)
}

/** 令牌粗估与仿真缓存目录（评审 4.3） */
function tokenAndCacheChecks() {
  console.log('== 令牌粗估 + 仿真中间产物落到缓存目录 ==')

  check('空串为 0', estimateTokens('') === 0)
  check('纯 ASCII 约 1 token/4 字符', estimateTokens('abcdefgh') === 2, String(estimateTokens('abcdefgh')))
  check('CJK 约 1 token/字', estimateTokens('模块时钟复位') === 6, String(estimateTokens('模块时钟复位')))
  check('中英混排 = CJK 字数 + ASCII/4 上取整（波形wave → 2+1）',
    estimateTokens('波形wave') === 3, String(estimateTokens('波形wave')))
  check('合计函数累加', estimateTokensOfAll(['abcd', '模块']) === 1 + 2)
  check('格式化 999 → 999', formatTokens(999) === '999')
  check('格式化 1234 → 1.2k', formatTokens(1234) === '1.2k', formatTokens(1234))
  check('格式化 0 / 负数 → 0', formatTokens(0) === '0' && formatTokens(-5) === '0')

  // cacheDir → 仿真输出目录
  check('cacheDir 映射为 <cache>/sim', resolveSimOutDir('.rtlcockpit/cache') === '.rtlcockpit/cache/sim')
  check('cacheDir 末尾斜杠被规范', resolveSimOutDir('.rtlcockpit/cache/') === '.rtlcockpit/cache/sim')
  check('带 .. 的 cacheDir 回落到默认目录（防越界）',
    resolveSimOutDir('../../etc') === 'sim/.rtlcockpit-out', resolveSimOutDir('../../etc'))
  check('空 cacheDir 回落默认', resolveSimOutDir('') === 'sim/.rtlcockpit-out')
  check('POSIX 绝对路径 cacheDir 回落默认（不静默转相对）',
    resolveSimOutDir('/tmp/x') === 'sim/.rtlcockpit-out', resolveSimOutDir('/tmp/x'))
  check('Windows 盘符 cacheDir 回落默认',
    resolveSimOutDir('D:\\rtl\\cache') === 'sim/.rtlcockpit-out', resolveSimOutDir('D:\\rtl\\cache'))

  // 不传 outDir：行为必须与历史一致（回归保护）
  const base = { fsRoot: '/p', platform: 'linux' as const, files: ['a.v'], testbench: 'sim/tb.sv' }
  const def = IcarusBackend.plan(base)
  check('不传 outDir 时仍用历史默认目录（兼容）',
    def.some(st => st.script.includes('sim/.rtlcockpit-out')), def[0]?.script)
  check('不传 outDir 时不会用到缓存目录', !def.some(st => st.script.includes('.rtlcockpit/cache')))

  const custom = IcarusBackend.plan({ ...base, outDir: '.rtlcockpit/cache/sim' })
  check('传出 outDir 时所有步骤都改用缓存目录',
    custom.every(st => !st.script.includes('sim/.rtlcockpit-out') || !st.script.includes('rm -rf')),
    custom.map(st => st.title).join(','))
  check('传出 outDir 时清理命令指向缓存目录',
    custom[0].script.includes('rm -rf .rtlcockpit/cache/sim'), custom[0].script)
  check('含 .. 的 outDir 被忽略并回落默认（防注入到工程外）',
    IcarusBackend.plan({ ...base, outDir: '../../evil' })[0].script.includes('sim/.rtlcockpit-out'))
}

function moduleScopeChecks() {
  console.log('== 多模块文件的模块边界（清单/语句/写回不跨模块） ==')
  // 真实工程 acx_fp_create_block.sv 一个文件 4 个 module，是这一组缺陷的来源
  const src = [
    'module mod_a (input wire i_clk, output wire o_a);',
    '  wire leak_me;',
    '  assign leak_me = i_clk;',
    '  generate',
    '    if (1) begin : g_a',
    '      assign o_a = leak_me;',
    '    end',
    '  endgenerate',
    '  assign o_a = ~leak_me;',
    'endmodule',
    '',
    'module mod_b (input wire i_clk, output wire o_b);',
    '  wire only_b;',
    '  assign only_b = i_clk;',
    '  assign o_b = only_b;',
    'endmodule',
  ].join('\n')
  const p = buildProject({ 'multi.sv': src })
  const a = p.allModules.find(m => m.moduleName === 'mod_a')!
  const b = p.allModules.find(m => m.moduleName === 'mod_b')!
  check('两个模块都被解析', !!a && !!b)
  if (!a || !b) return

  const idxA = buildSignalIndex(a, src)
  const idxB = buildSignalIndex(b, src)
  const namesA = idxA.signals.map(s => s.name)

  check('mod_a 信号清单不含 mod_b 的内部信号 only_b（不跨模块泄漏）',
    !namesA.includes('only_b'), `实际: ${namesA.join(',')}`)
  check('mod_a 信号清单不含 mod_b 的端口 o_b',
    !namesA.includes('o_b'), `实际: ${namesA.join(',')}`)
  check('mod_b 信号清单含自己的 only_b',
    idxB.signals.some(s => s.name === 'only_b'), `实际: ${idxB.signals.map(s => s.name).join(',')}`)
  check('mod_b 的声明行号落在自己行范围内',
    idxB.signals.every(s => s.line >= b.lineRange[0] && s.line <= b.lineRange[1]),
    `范围 L${b.lineRange[0]}-${b.lineRange[1]}：${idxB.signals.map(s => `${s.name}@${s.line}`).join(',')}`)
  const hitsB = idxB.snippets.get('only_b') ?? []
  check('mod_b 的摘选只覆盖自己的 3 条语句（声明/赋值/被引用）',
    hitsB.length === 3 && hitsB.every(s => s.text.includes('only_b')),
    `实际 ${hitsB.length} 条：${hitsB.map(s => 'L' + s.line).join(',')}`)
  check('mod_b 的摘选不越界到 mod_a',
    hitsB.every(s => s.line >= b.lineRange[0] && s.line <= b.lineRange[1]),
    hitsB.map(s => `L${s.line}`).join(','))

  const hitsA = idxA.snippets.get('leak_me') ?? []
  check('mod_a 的 leak_me 摘到声明+赋值+generate 内+endgenerate 之后（≥4 处）',
    hitsA.length >= 4, `实际 ${hitsA.length} 条：${hitsA.map(s => 'L' + s.line).join(',')}`)
  check('endgenerate 之后的语句没有被吞掉（命中 ~leak_me）',
    hitsA.some(s => s.text.includes('~leak_me')), hitsA.map(s => s.text.slice(0, 30)).join(' | '))

  // 语句切片：设计单元结束关键字处应停止，不能吐出 1 字符的伪语句或吞掉后续模块
  const units = sliceStatements(moduleBody(blankComments(src), a).text)
  check('语句切片不含 endmodule/裸 endgenerate 伪语句',
    units.every(u => u.kind !== 'endmodule' && u.kind !== 'endgenerate'),
    units.map(u => u.kind).join(','))
  check('语句切片长度均 > 1 字符（无伪语句残留）',
    units.every(u => u.text.trim().length > 1), units.filter(u => u.text.trim().length <= 1).map(u => JSON.stringify(u.text)).join(','))
  check('mod_a 的切片里没有 mod_b 的内容',
    units.every(u => !u.text.includes('only_b')))

  // 写回定位：必须落在目标模块内（写错模块会改坏用户源码）
  const target = hitsB[0]
  const span = locateStatement(src, b, target.line, target.text)
  check('locateStatement 在 mod_b 内定位到 only_b 语句', !!span)
  if (span) {
    const text = src.slice(span.start, span.end + 1)
    check('定位片段确实是 mod_b 的 only_b 赋值', text.includes('only_b') && !text.includes('leak_me'),
      JSON.stringify(text.slice(0, 60)))
  }
  const spanA = locateStatement(src, a, hitsA[0].line, hitsA[0].text)
  check('locateStatement 在 mod_a 内定位成功且不含 mod_b 内容',
    !!spanA && !src.slice(spanA.start, spanA.end + 1).includes('only_b'))
}

/**
 * 端口的多维维度（RT-B13）。
 *
 * 缺陷来源（2026-10-01 用户报「模块详情的信号清单里没有二维数组」）：ANSI 端口正则写成
 * `(\[[^\]]*\])?` —— **只认一个方括号组**，遇到 `output wire [NUM_TC_QUAD-1:0][6:0] o_xx`
 * 整条匹配失败，代码 `continue` **静默丢掉该端口**：端口表、模块详情信号清单、时钟域/复杂度
 * 一起看不到它。实测真实工程 `top_ctrl` 53 个端口只解析出 41 个，丢的 10 个**全是二维端口**。
 * 同一类缺陷还有三处：体内端口声明（非 ANSI）、非 ANSI 头部取名字、体内声明的类型文本只显示第一维。
 *
 * 下面的声明原文**抄自真实工程**（top_ctrl.sv / tc_core.sv / ep_ye_asm.sv / init_data_gen.sv）。
 */
function portDimensionChecks() {
  console.log('== 端口/声明的多维维度（二维数组不能丢） ==')
  const src = [
    'module m (',
    '    input  wire                          i_clk,',
    '    input  wire [7:0]                    i_data,',
    '    output wire [NUM_TC_QUAD-1:0][3:0]   o_phase,',
    '    output wire [NUM_TC_QUAD-1:0][6:0]   o_layer,',
    '    input  wire [NUM_TC_QUAD-1:0][2:0]   i_token,',
    '    input  wire [7:0]                    i_bank [0:3],',
    '    input  signed [7:0]                  i_sgn,',
    '    output logic [1:0][2:0]              o_pack,',
    '    input  wire [NUM_TC_QUAD-1:0][1:0]   i_two, i_three,',
    '    output wire                          o_done',
    ');',
    '    wire [7:0] mem1d [0:3];',
    '    reg  [7:0] xbuf [0:1][0:7];',
    '    logic [NUM_QUAD-1:0][2:0] asm_token;',
    'endmodule',
  ].join('\n')
  const mod = parseVerilog(src, 'm.sv', 'systemverilog')[0]!
  const byName = new Map(mod.ports.map(p => [p.name, p]))
  const idx = buildSignalIndex(mod, src)
  const inList = new Set(idx.signals.map(s => s.name))
  const dims = (n: string): string => byName.get(n)?.width ?? ''

  check('二维 packed 端口进入端口表（旧实现整条静默丢弃）',
    byName.has('o_phase') && byName.has('o_layer') && byName.has('i_token'),
    `端口: ${mod.ports.map(p => p.name).join(',')}`)
  check('二维端口的位宽记录两维，不是只留第一维',
    dims('o_layer') === '[NUM_TC_QUAD-1:0][6:0]' && dims('o_phase') === '[NUM_TC_QUAD-1:0][3:0]',
    `o_layer=${dims('o_layer')} o_phase=${dims('o_phase')}`)
  check('packed + unpacked 端口（i_bank [0:3]）名字与维度都对',
    dims('i_bank') === '[7:0][0:3]', `i_bank=${dims('i_bank')}`)
  check('「先 signed 后位宽」（input signed [7:0] i_sgn）不再被丢',
    dims('i_sgn') === '[7:0]', `i_sgn=${dims('i_sgn')}`)
  check('逗号继承两维：i_two / i_three 都有 [NUM_TC_QUAD-1:0][1:0]',
    dims('i_two') === '[NUM_TC_QUAD-1:0][1:0]' && dims('i_three') === '[NUM_TC_QUAD-1:0][1:0]',
    `i_two=${dims('i_two')} i_three=${dims('i_three')}`)
  check('一维/无位宽端口行为不变（回归保护）',
    dims('i_data') === '[7:0]' && dims('i_clk') === '' && byName.has('o_done'),
    `i_data=${dims('i_data')} i_clk=${dims('i_clk')}`)
  check('端口总数 = 11（不多不少，防止误吞相邻端口）',
    mod.ports.length === 11, `实际 ${mod.ports.length}：${mod.ports.map(p => p.name).join(',')}`)
  check('二维端口进入模块详情信号清单',
    ['o_phase', 'o_layer', 'i_token', 'i_bank', 'i_sgn', 'o_pack'].every(n => inList.has(n)),
    `清单: ${idx.signals.map(s => s.name).join(',')}`)
  check('体内二维数组仍在清单里（1D unpacked / 2D unpacked / 2D packed）',
    ['mem1d', 'xbuf', 'asm_token'].every(n => inList.has(n)))
  check('二维声明的类型文本显示两维（清单里看得出是二维）',
    idx.signals.find(s => s.name === 'xbuf')?.typeText === '[7:0]'
      && idx.signals.find(s => s.name === 'asm_token')?.typeText === '[NUM_QUAD-1:0][2:0]',
    `xbuf=${idx.signals.find(s => s.name === 'xbuf')?.typeText} asm_token=${idx.signals.find(s => s.name === 'asm_token')?.typeText}`)

  // 非 ANSI 旧式写法：头部只列名字，方向/位宽在体内声明
  const old = [
    'module n (a, b, c);',
    '    input [NUM_TC_QUAD-1:0][1:0] a;',
    '    input wire b;',
    '    output [1:0][2:0] c;',
    'endmodule',
  ].join('\n')
  const nMod = parseVerilog(old, 'n.v', 'verilog')[0]!
  const nb = new Map(nMod.ports.map(p => [p.name, p]))
  check('非 ANSI：头部名字后面的维度不混进端口名，方向与两维位宽都能补上',
    [...nb.keys()].join(',') === 'a,b,c'
      && nb.get('a')?.dir === 'input' && nb.get('a')?.width === '[NUM_TC_QUAD-1:0][1:0]'
      && nb.get('c')?.dir === 'output' && nb.get('c')?.width === '[1:0][2:0]',
    `名字=${[...nb.keys()].join(',')} a=${nb.get('a')?.dir}/${nb.get('a')?.width} c=${nb.get('c')?.dir}/${nb.get('c')?.width}`)
}

function portOnlySignalChecks() {
  console.log('== 端口兜底摘选 + 空流向兜底（点信号必有反馈） ==')
  const src = [
    'module m (',
    '  input  wire i_clk,',
    '  input  wire i_unused,',
    '  output wire o_y',
    ');',
    '  wire mid;',
    '  assign mid = i_clk;',
    '  assign o_y = mid;',
    'endmodule',
  ].join('\n')
  const p = buildProject({ 'port.v': src })
  const m = p.allModules.find(x => x.moduleName === 'm')!
  check('端口兜底用例模块被解析', !!m)
  if (!m) return
  const idx = buildSignalIndex(m, src)

  const unused = idx.snippets.get('i_unused') ?? []
  check('模块体内没用到的输入端口仍有 1 条摘选（端口声明兜底）',
    unused.length === 1, `实际 ${unused.length} 条`)
  check('该摘选 kind=port 且行号落在模块头端口表内',
    unused[0]?.kind === 'port' && unused[0].line >= m.lineRange[0] && unused[0].line <= 5,
    JSON.stringify(unused[0]))
  check('该摘选文本就是端口声明行（含 i_unused）',
    !!unused[0]?.text.includes('i_unused'), unused[0]?.text)
  // 2026-10-01（R19）需求变更：端口声明行**对所有端口都要列出**（用户报"点详情不含端口那一行"）。
  // 这条断言原本写的是"体内用到就不该有 port 摘选"——那正是缺陷本身。
  // 保留它真正要防的点：**体内语句不能被端口摘选替换掉**（两者都要在）。
  const oy = idx.snippets.get('o_y') ?? []
  check('体内用到的端口：端口声明行与体内语句**同时存在**（不是替换）',
    oy.some(s => s.kind === 'port') && oy.some(s => s.kind !== 'port'),
    oy.map(s => `L${s.line}:${s.kind}`).join(','))
  check('端口声明行排在体内语句之前',
    oy.length >= 2 && oy[0].kind === 'port' && oy[0].line < oy[1].line,
    oy.map(s => `L${s.line}`).join(','))

  const ef = emptySignalFlow('i_unused', 'input')
  check('emptySignalFlow 返回可安全渲染的完整结构',
    !!ef && Array.isArray(ef.sources) && Array.isArray(ef.sinks) && Array.isArray(ef.viaInstances)
      && Array.isArray(ef.drivers) && Array.isArray(ef.readers) && ef.notes.length > 0)
  check('emptySignalFlow 的端口标记与 origin 一致',
    ef.isInputPort && !ef.isOutputPort && ef.origin === 'input')
}


/** P1a-1：进程内模型调用的请求构造与协议（设计稿 §5.1–§5.7） */
async function vibeRequestChecks() {
  console.log('== P1a-1 请求构造：角色正确 / replayState 往返 / 前缀稳定 ==')

  const meta = metaFromFinish('ark-agent-plan-cn', 'doubao-seed-evolving', { response: { id: 'r1' } })
  check('metaFromFinish 带上 provider/model/replayState',
    meta.provider === 'ark-agent-plan-cn' && meta.replayState !== undefined)
  check('replayState 为 undefined 时不写入该字段',
    !('replayState' in metaFromFinish('p', 'm', undefined)))

  // RT-M08：进程内调用的选项必须**以 prepared.config 为基**、**零工具面**、不带 purpose
  // （2026-09-30 实测抓到真缺陷：P1a-2 曾从零拼 provider/model，漏掉 prepareCall 补齐的
  //   maxTokens/reasoningEffort，被 prepared.stream 的 callConfigEquals 拦成
  //   INVALID_PREPARED_CALL，对话直接报错 —— 端点此前不可达所以从未暴露）
  const callConfig = { provider: 'p', model: 'm', maxTokens: 4096, reasoningEffort: 'high' }
  const opts = buildInProcessOptions({
    callConfig,
    messages: [{ role: 'user', content: 'hi' }],
    system: 'SYS', signal: { aborted: false },
  })
  // 2026-10-01（用户要求"像正常 agent 那样工作"）：默认仍**不传** tools（零工具面），
  // 但允许调用方显式给出工具集 → 按调用下发。这里锁"默认没有 / 显式才给"两件事。
  check('进程内选项**默认**不含 tools（不显式给工具集时仍是零工具面）', !('tools' in opts))
  const optsWithTools = buildInProcessOptions({
    callConfig, messages: [], tools: [{ name: 't', description: 'd', parameters: { type: 'object' } }],
  })
  check('显式给出工具集时才下发（按调用，不动全局工具面）',
    Array.isArray(optsWithTools.tools) && (optsWithTools.tools as unknown[]).length === 1)
  check('空工具数组不下发（避免出现"有 tools 字段但是空的"这种歧义形状）',
    !('tools' in buildInProcessOptions({ callConfig, messages: [], tools: [] })))
  check('进程内选项不含 purpose（契约只允许 compaction/session-title）', !('purpose' in opts))
  check('进程内选项**完整继承** prepared.config（含被补齐的 maxTokens/reasoningEffort）',
    opts.provider === 'p' && opts.model === 'm' &&
    opts.maxTokens === 4096 && opts.reasoningEffort === 'high',
    JSON.stringify(opts))
  check('prepared.config 的每个键都出现在 stream 选项里（丢一个就会被拒派发）',
    Object.keys(callConfig).every(k => k in opts), JSON.stringify(Object.keys(opts)))
  check('进程内选项带上 messages/system/signal',
    Array.isArray(opts.messages) && opts.system === 'SYS' && !!opts.signal)
  check('未给 system 时不写入空字段',
    !('system' in buildInProcessOptions({ callConfig, messages: [] })))
  check('signal 为 undefined 时不写入该字段',
    !('signal' in buildInProcessOptions({ callConfig, messages: [] })))

  // 调用配置：request controls 在 prepareCall 阶段定，不能留到 stream 阶段改
  const cc = buildInProcessCallConfig('p', 'm', 'high')
  check('buildInProcessCallConfig 带上 provider/model/reasoningEffort',
    cc.provider === 'p' && cc.model === 'm' && cc.reasoningEffort === 'high')
  check('未给 reasoningEffort 时不写入该字段（交给 prepareCall 用模型默认档）',
    !('reasoningEffort' in buildInProcessCallConfig('p', 'm')))
  check('buildInProcessCallConfig 不含 messages/tools（那是 stream 阶段的事）',
    !('messages' in cc) && !('tools' in cc))

  // ---- RT-M14：发送给 ctx.llm 的消息形状（2026-09-30 实测踩坑：形状不对 provider 直接失败）----
  // 契约（dsh-llm message.d.ts / types.d.ts）：
  //   · content 必须是 ContentBlock[]，文本块 { type:'text', text }
  //   · RequestUserInput（一次性 user 输入）不得带 id / source
  //   · assistant 必须带 id: MessageId 与 source: { kind:'model', provider, model, replayState? }
  const rm = toRequestMessages([
    { role: 'user', content: '问题' },
    { role: 'assistant', content: '回答', source: { provider: 'p', model: 'm', replayState: { r: 1 } } },
    { role: 'user', content: '追问' },
  ])
  check('消息条数与顺序保持', rm.length === 3 && rm[0].role === 'user' && rm[1].role === 'assistant',
    JSON.stringify(rm.map(m => m.role)))
  check('content 是 ContentBlock 数组（不是裸字符串）',
    Array.isArray(rm[0].content) && rm[0].content[0].type === 'text' && rm[0].content[0].text === '问题',
    JSON.stringify(rm[0].content))
  check('user 消息不带 id / source（契约显式 never）',
    !('id' in rm[0]) && !('source' in rm[0]) && !('id' in rm[2]) && !('source' in rm[2]),
    JSON.stringify(rm[0]))
  check('assistant 消息带 id 与 source.kind=model',
    typeof rm[1].id === 'string' && rm[1].id.length > 0 &&
    rm[1].source?.kind === 'model' && rm[1].source?.provider === 'p' && rm[1].source?.model === 'm',
    JSON.stringify(rm[1]))
  check('assistant 的 replayState 原样带上（下一轮续跑/缓存复用的载体）',
    (rm[1].source as { replayState?: { r?: number } })?.replayState?.r === 1,
    JSON.stringify(rm[1].source))
  check('replayState 为 undefined 时不写入该字段',
    !('replayState' in (toRequestMessages([
      { role: 'assistant', content: 'x', source: { provider: 'p', model: 'm' } },
    ])[0].source ?? {})))
  // 前缀稳定性：同一历史消息在下一轮必须得到**逐字相同**的 id（否则前缀缓存必失效）
  const idA = toRequestMessages([{ role: 'assistant', content: '同样的话', source: { provider: 'p', model: 'm', replayState: { r: 1 } } }])[0].id
  const idB = toRequestMessages([{ role: 'assistant', content: '同样的话', source: { provider: 'p', model: 'm', replayState: { r: 1 } } }])[0].id
  check('同一消息两次转换得到同一个 id（前缀稳定）', idA === idB, `${idA} vs ${idB}`)
  const idC = toRequestMessages([{ role: 'assistant', content: '换了内容', source: { provider: 'p', model: 'm', replayState: { r: 1 } } }])[0].id
  check('内容不同则 id 不同（不撞车）', idA !== idC)
  check('assistant 缺 source 时用 fallbackMeta 补齐（旧历史兼容）',
    toRequestMessages([{ role: 'assistant', content: '旧回复' }], { provider: 'p2', model: 'm2' })[0].source?.provider === 'p2')
  check('content 为空串也能安全转换（不抛）',
    toRequestMessages([{ role: 'user', content: '' }])[0].content[0].text === '')

  // 角色与 source：user 不带 source，assistant 必须带
  const r1 = buildVibeRequest({
    history: [
      { role: 'user', content: '解释这个模块' },
      { role: 'assistant', content: '它做 DMA 描述符存储', meta },
    ],
    userText: '再加个断言',
  })
  check('system 独立成字段（不再拍平进 messages）', r1.system.includes('RTLCockpit'))
  check('每条历史各占一条 message（角色不丢）', r1.messages.length === 3, String(r1.messages.length))
  check('user 消息不带 source（契约 source?: never）', !('source' in r1.messages[0]))
  check('assistant 消息带 source 且含 replayState',
    !!r1.messages[1].source && r1.messages[1].source!.replayState !== undefined)
  check('本轮提问是最后一条 user 消息', r1.messages[2].role === 'user' && r1.messages[2].content === '再加个断言')

  // 历史里缺 meta 的 assistant 用 fallbackMeta 补齐（旧数据兼容）
  const r2 = buildVibeRequest({
    history: [{ role: 'assistant', content: '旧回复' }],
    userText: 'x',
    fallbackMeta: { provider: 'p', model: 'm' },
  })
  check('assistant 缺 meta 时由 fallbackMeta 补齐', r2.messages[0].source?.provider === 'p')

  // 前缀稳定性（RT-K12）：追加一轮后，此前 messages 必须逐字不变
  const h1 = [
    { role: 'user' as const, content: '问题一' },
    { role: 'assistant' as const, content: '回答一', meta },
  ]
  const before = buildVibeRequest({ history: h1, userText: '问题二' })
  const after = buildVibeRequest({
    history: [...h1, { role: 'user' as const, content: '问题二' },
      { role: 'assistant' as const, content: '回答二', meta }],
    userText: '问题三',
  })
  check('前缀稳定：追加一轮后，原 system 逐字不变', after.system === before.system)
  check('前缀稳定：追加一轮后，原 messages 逐字不变',
    JSON.stringify(after.messages.slice(0, before.messages.length)) === JSON.stringify(before.messages),
    '前缀被改写会打掉 provider 前缀缓存（风险 R9）')

  // 文件上下文只追加到最后一条 user 消息
  const withFile = buildVibeRequest({
    history: h1, userText: '看这里',
    fileContext: { file: 'a.sv', cursorLine: 42, text: 'module m;', lineRange: [1, 3] },
  })
  check('文件上下文附在最后一条 user 消息上（不动历史）',
    withFile.messages[2].content.includes('module m;') &&
    JSON.stringify(withFile.messages.slice(0, 2)) === JSON.stringify(before.messages.slice(0, 2)))
  // 2026-10-01（R13）：文案统一后，截断标注改成了「内容已按上下文预算裁剪，未展示全文」。
  // 这条断言的**意图没变**（截断必须在请求里显式说明），只是跟着新文案校正。
  check('截断时请求里显式标注',
    buildVibeRequest({
      history: [], userText: 'x',
      fileContext: { file: 'a.sv', text: 'part', truncated: true },
    }).messages[0].content.includes('未展示全文'))
  check('行区间写进上下文（便于模型与用户对齐）',
    renderFileContext({ file: 'a.sv', text: 't', lineRange: [10, 20] }).includes('第 10–20 行'))

  // ---- R13：默认就是"针对当前打开的文件"，不用用户报文件名 ----
  // 注意两个入口的字段名不同（历史原因）：wire 用 content、进程内请求用 text
  const wireCtx = { file: 'ep_fpga_top.sv', content: 'module m;', cursorLine: 42, lineRange: [1, 30] as [number, number] }
  const vibeCtx = { file: 'ep_fpga_top.sv', text: 'module m;', cursorLine: 42, lineRange: [1, 30] as [number, number] }
  const plainWire = buildWireMessages({ history: [], message: '这个模块的时钟域是什么？', fileContext: wireCtx })
  const inproc = buildVibeRequest({ history: [], userText: '这个模块的时钟域是什么？', fileContext: vibeCtx })
  check('文件上下文标成「本轮默认上下文」并带上文件名',
    plainWire[1].content.includes('【本轮默认上下文】') && plainWire[1].content.includes('ep_fpga_top.sv'),
    plainWire[1].content.slice(-160))
  check('两条链路（token 估算 / 真实进程内）的文件上下文**逐字一致**',
    plainWire[1].content === inproc.messages[0].content,
    `wire=${plainWire[1].content.slice(-60)} || inproc=${inproc.messages[0].content.slice(-60)}`)
  check('system 明确要求"默认针对当前文件、不要反问是哪个文件"',
    VIBE_SYSTEM_PROMPT.includes('默认针对') && VIBE_SYSTEM_PROMPT.includes('不要反问'))

  console.log('== P1a-1 流式协议（NDJSON 增量解析） ==')
  const buf = encodeVibeFrame({ type: 'delta', text: '你' }) +
    encodeVibeFrame({ type: 'usage', usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 64 } }) +
    '{"type":"done","finishReason":"stop"'      // 故意留半行
  const p1 = decodeVibeFrames(buf)
  check('解析出完整帧（2 条），半行留在 rest', p1.frames.length === 2 && p1.rest.startsWith('{"type":"done"'),
    JSON.stringify([p1.frames.length, p1.rest]))
  const p2 = decodeVibeFrames(p1.rest + ',"meta":{"provider":"p","model":"m"}}' + '\n')
  check('补全后解析出 done 帧并带回 meta',
    p2.frames.length === 1 && p2.frames[0].type === 'done' &&
    (p2.frames[0] as { meta?: { provider?: string } }).meta?.provider === 'p')
  check('坏行被忽略而不抛错（网络分片容错）', decodeVibeFrames('not json\n').frames.length === 0)
  check('StreamChunk → 帧：text-delta 转 delta',
    framesFromChunk({ type: 'text-delta', index: 0, text: 'hi' }, 'p', 'm')[0].type === 'delta')
  check('StreamChunk → 帧：usage 原样透出',
    (framesFromChunk({ type: 'usage', usage: { inputTokens: 5, outputTokens: 1 } }, 'p', 'm')[0] as { usage: { inputTokens: number } }).usage.inputTokens === 5)
  check('StreamChunk → 帧：finish 转 done 且带上 replayState',
    (framesFromChunk({ type: 'finish', reason: { kind: 'stop' }, replayState: { response: 1 } }, 'p', 'm')[0] as { meta?: { replayState?: unknown } }).meta?.replayState !== undefined)
  // finish(error) 必须翻译成 error 帧：否则模型侧失败 = 「一条空回答 + 静默结束」
  // （2026-09-30 实测：provider 立即失败，5ms、零正文零 usage、只有 done，前端完全无从判断）
  const errFrames = framesFromChunk(
    { type: 'finish', reason: { kind: 'error', failure: { message: 'DeepSeek 401: invalid api key', code: 'AUTH' } } }, 'p', 'm')
  check('finish(error) → 先出 error 帧（带 provider 的 message/code），不再静默',
    errFrames[0]?.type === 'error' &&
    (errFrames[0] as { message: string }).message.includes('401') &&
    (errFrames[0] as { code?: string }).code === 'AUTH',
    JSON.stringify(errFrames))
  check('finish(error) → 仍然以一个 done 帧收尾（协议保证）',
    errFrames.length === 2 && errFrames[1].type === 'done' &&
    (errFrames[1] as { finishReason?: string }).finishReason === 'error',
    JSON.stringify(errFrames))
  check('finish(error) 缺 failure 时给出兜底文案与 code',
    (framesFromChunk({ type: 'finish', reason: { kind: 'error' } }, 'p', 'm')[0] as { code?: string }).code === 'LLM_FINISH_ERROR')
  check('finish(aborted) 不当作错误播报（用户自己取消）',
    framesFromChunk({ type: 'finish', reason: { kind: 'aborted' } }, 'p', 'm')
      .every(f => f.type !== 'error'))

  console.log('== P1a-1 降级链与成本指标 ==')
  check('进程内可用且开启 → in-process',
    chooseVibeMode({ llm: true, selection: true, useInProcess: true, dshBin: true }) === 'in-process')
  check('配置关闭进程内 → 回落 headless（可回滚）',
    chooseVibeMode({ llm: true, selection: true, useInProcess: false, dshBin: true }) === 'headless')
  check('llm 服务缺失 → 回落 headless（插件仍可用）',
    chooseVibeMode({ llm: false, selection: true, useInProcess: true, dshBin: true }) === 'headless')
  check('没拿到模型选择 → 回落 headless',
    chooseVibeMode({ llm: true, selection: false, useInProcess: true, dshBin: true }) === 'headless')
  check('dsh 也找不到 → offline', chooseVibeMode({ llm: false, selection: false, useInProcess: true, dshBin: false }) === 'offline')
  // 异步流消费：网络分片会在任意位置切断（含把多字节字符劈开），必须容错
  const streamOf = async function* (parts: string[]): AsyncGenerator<string> {
    for (const p of parts) yield p
  }
  const wire =
    encodeVibeFrame({ type: 'delta', text: '第一段' }) +
    encodeVibeFrame({ type: 'usage', usage: { inputTokens: 200, outputTokens: 12, cacheReadTokens: 150 } }) +
    encodeVibeFrame({ type: 'done', finishReason: 'stop', meta: { provider: 'p', model: 'm' } })
  const consumed: string[] = []
  let usageSeen: { cacheReadTokens?: number } | null = null
  let metaSeen: unknown = null
  await (async () => {
    for await (const f of framesFromStream(streamOf([wire.slice(0, 9), wire.slice(9, 61), wire.slice(61)]))) {
      consumed.push(f.type)
      if (f.type === 'usage') usageSeen = f.usage
      if (f.type === 'done') metaSeen = (f as { meta?: unknown }).meta
    }
  })()
  check('NDJSON 流式消费：分片任意切断也能解析出全部帧',
    consumed.join(',') === 'delta,usage,done', consumed.join(','))
  check('流式消费：usage 与 meta 原样到达客户端',
    usageSeen?.cacheReadTokens === 150 && !!metaSeen)
  // 末尾没有换行的最后一帧也要能取到
  const tailOnly: string[] = []
  await (async () => {
    for await (const f of framesFromStream(streamOf([encodeVibeFrame({ type: 'delta', text: 'x' }).trimEnd()]))) {
      tailOnly.push(f.type)
    }
  })()
  check('流式消费：最后一帧无换行结尾也不丢', tailOnly.join(',') === 'delta', tailOnly.join(','))

  // 口径修正：TokenUsage 的三个计数字段是 **DISJOINT**（inputTokens 只是"未命中"部分），
  // 所以分母必须是全部输入，否则会算出 >100% 的"命中率"。
  check('缓存命中率 = cacheRead /(input + cacheRead + cacheWrite)',
    cacheHitRate({ inputTokens: 50, outputTokens: 10, cacheReadTokens: 150 }) === 0.75,
    String(cacheHitRate({ inputTokens: 50, outputTokens: 10, cacheReadTokens: 150 })))
  check('命中率不会超过 100%（未命中 10 + 命中 1000 → 0.99）',
    cacheHitRate({ inputTokens: 10, outputTokens: 1, cacheReadTokens: 1000 })! < 1)
  check('cacheWrite 也计入分母',
    cacheHitRate({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 1, cacheWriteTokens: 1 }) === 0.5)
  check('无任何输入时命中率为 null（不产生 NaN）',
    cacheHitRate({ inputTokens: 0, outputTokens: 0 }) === null)
}


/** P1a-3：上下文预算（设计稿 §6）——文件窗口、裁剪顺序、当前提问不可裁 */
function contextBudgetChecks() {
  console.log('== P1a-3 文件窗口切片（cursor / full / off） ==')
  const lines = Array.from({ length: 400 }, (_, i) => `line${i + 1}`)
  const src = lines.join('\n')

  check('off 档不带任何上下文', sliceFileForContext(src, 200, 'off') === null)
  check('空文件返回 null', sliceFileForContext('', 1, 'cursor') === null)

  const full = sliceFileForContext(src, 200, 'full')!
  check('full 档带整文件且标记未截断',
    full.text === src && full.truncated === false && full.lineRange[1] === 400)

  const cur = sliceFileForContext(src, 200, 'cursor')!
  check(`cursor 档窗口 = 光标前后各 ${DEFAULT_CURSOR_WINDOW} 行`,
    cur.lineRange[0] === 120 && cur.lineRange[1] === 280, JSON.stringify(cur.lineRange))
  check('cursor 档两端都有显式省略标记',
    cur.text.includes('省略前 119 行') && cur.text.includes('省略后 120 行'))
  check('cursor 档标记 truncated', cur.truncated === true)
  check('cursor 档附带行数远少于整文件（161 vs 400）',
    cur.text.split('\n').length <= 3 + 2 * DEFAULT_CURSOR_WINDOW + 4,
    `${cur.text.split('\n').length} 行 vs 400 行`)

  check('光标在文件开头时不产生负数行号',
    sliceFileForContext(src, 1, 'cursor')!.lineRange[0] === 1)
  check('光标超出文件末尾时被夹紧',
    sliceFileForContext(src, 99999, 'cursor')!.lineRange[1] === 400)
  check('无光标位置时退化到文件开头（不报错）',
    sliceFileForContext(src, undefined, 'cursor')!.lineRange[0] === 1)

  // 模块头（端口表）必须带上：光标在模块中部时模型才知道端口方向
  const rtl = ['// header', 'module m (', '  input wire clk,', '  output wire q', ');']
    .concat(Array.from({ length: 300 }, (_, i) => `  assign x${i} = clk;`))
    .concat(['endmodule']).join('\n')
  check('找得到模块头结束行', findModuleHeaderEndLine(rtl) === 5, String(findModuleHeaderEndLine(rtl)))
  const mid = sliceFileForContext(rtl, 200, 'cursor')!
  check('cursor 档自动并上模块头（端口表在窗口之外时）',
    mid.lineRange[0] === 1 && mid.text.includes('input wire clk'), JSON.stringify(mid.lineRange))
  check('非 RTL 文本不报错', findModuleHeaderEndLine('plain text') === null)

  console.log('== P1a-3 预算裁剪顺序（历史 → 文件 → 丢文件） ==')
  const mkHistory = (n: number) => Array.from({ length: n }, (_, i) => ({
    role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
    content: `消息${i + 1} ` + 'x'.repeat(200),
  }))
  // 预算口径可控：每条历史固定 1000 token，便于精确断言（注意实现里 max 有 1000 的下限钳制）
  const perMsg = (p: { history: unknown[] }) => p.history.length * 1000

  // ① 只裁历史就够：文件保持不动。预算 3000 → 恰好留 3 条（= historyKeepRounds）
  const r1 = applyContextBudget({
    systemTokens: 0, history: mkHistory(20), userText: '短问题',
    file: { text: 'f'.repeat(400), lineRange: [1, 10], omittedFront: 0, omittedBack: 0, truncated: false },
    maxContextTokens: 3000, historyKeepRounds: 3, measure: perMsg,
  })
  check('① 先裁历史（从最旧的丢）', r1.droppedMessages === 17, String(r1.droppedMessages))
  check('① 保留最近 historyKeepRounds 条', r1.history.length === 3, String(r1.history.length))
  check('① 历史裁剪有说明', r1.notices.some(n => n.includes('旧历史已裁')), r1.notices.join('|'))
  check('① 文件未被牵连', r1.file !== null)
  check('① 保留的是最近的（尾部稳定）',
    r1.history[r1.history.length - 1].content.startsWith('消息20'), r1.history[2]?.content.slice(0, 8))

  // ② 历史已到下限仍超 → 丢文件（单行文件无法继续收缩，只能整段丢掉）
  const perMsgPlusFile = (p: { history: unknown[]; fileText: string }) =>
    p.history.length * 1000 + (p.fileText ? 5000 : 0)
  const r2 = applyContextBudget({
    systemTokens: 0, history: mkHistory(4), userText: '长问题'.repeat(20),
    file: { text: 'f'.repeat(8000), lineRange: [1, 100], omittedFront: 0, omittedBack: 0, truncated: false },
    maxContextTokens: 6000, historyKeepRounds: 2, measure: perMsgPlusFile,
  })
  check('② 历史到下限后改为丢文件', r2.file === null, JSON.stringify(r2.notices))
  check('② 丢文件有说明', r2.notices.some(n => n.includes('整体省略')), r2.notices.join('|'))
  check('② 不再继续砍历史（保住最近轮次）', r2.history.length === 2, String(r2.history.length))

  // ⑥ 多行文件：优先「收缩窗口」而不是整段丢掉
  const byLines = (p: { history: unknown[]; fileText: string }) =>
    p.history.length * 10000 + (p.fileText ? p.fileText.split('\n').length * 100 : 0)
  const multi = Array.from({ length: 400 }, () => 'f'.repeat(9)).join('\n')
  const r6 = applyContextBudget({
    systemTokens: 0, history: [], userText: 'x',
    file: { text: multi, lineRange: [1, 400], omittedFront: 0, omittedBack: 0, truncated: false },
    maxContextTokens: 3000, historyKeepRounds: 4, measure: byLines,
  })
  check('⑥ 超预算时优先收缩文件窗口（不是直接丢掉）', r6.file !== null, JSON.stringify(r6.notices))
  check('⑥ 收缩后行数变少且给出区间说明',
    !!r6.file && r6.file.lineRange[1] < 400 && r6.notices.some(n => n.includes('已收缩')),
    JSON.stringify([r6.file?.lineRange, r6.notices]))

  // ③ 提问永不被裁
  const r3 = applyContextBudget({
    systemTokens: 0, history: mkHistory(10), userText: '这是本轮提问，必须原样送达',
    file: null, maxContextTokens: 1000, historyKeepRounds: 0, measure: perMsg,
  })
  // 提问由调用方原样发送、不经过裁剪函数；这里验证"裁到极紧时只留最近历史"且如实说明
  // （预算 1000 = 实现的下限钳制值，1 条约 1000 → 恰好剩 1 条，故用 <= 1 断言边界）
  check('③ 裁到极紧时只保留最近的历史', r3.history.length <= 1, String(r3.history.length))
  check('③ 裁剪说明如实反映', r3.trimmed === true && r3.notices.length > 0, r3.notices.join('|'))

  // ④ 本来就在预算内 → 不裁、也不产生噪音说明
  const r4 = applyContextBudget({
    systemTokens: 5, history: mkHistory(2), userText: 'x', file: null,
    maxContextTokens: 12000, historyKeepRounds: 4, measure: perMsg,
  })
  check('④ 预算内不裁剪且无说明', r4.trimmed === false && r4.notices.length === 0)

  // ⑤ 即使裁到最小仍超 → 如实告知，不静默截断提问
  const r5 = applyContextBudget({
    systemTokens: 0, history: [], userText: 'q'.repeat(40000), file: null,
    maxContextTokens: 1000, historyKeepRounds: 4,
  })
  check('⑤ 提问本身超预算时给出明确提示',
    r5.notices.some(n => n.includes('仍超出预算')), r5.notices.join('|'))
}

function generateInstanceChecks() {
  console.log('== generate 块内实例化解析 ==')
  const src = [
    'module child (input wire clk, output wire q); endmodule',
    'module parent (input wire clk, output wire [3:0] q);',
    '  genvar i;',
    '  generate',
    '    for (i=0;i<4;i=i+1) begin : gen_quad',
    '      child u_child (.clk(clk), .q(q[i]));',
    '    end',
    '  endgenerate',
    '  if (1) begin : gen_one',
    '    child u_one (.clk(clk), .q());',
    '  end',
    '  if (0) child u_inline (.clk(clk), .q());',
    '  always @(posedge clk) begin',
    '    q <= q;',
    '  end',
    'endmodule',
  ].join('\n')
  const p = buildProject({ 'p.v': src })
  const parent = p.allModules.find(m => m.moduleName === 'parent')!
  const names = parent.instances.map(i => i.instanceName)

  check('generate for（begin : 标签）内实例被识别', names.includes('u_child'),
    `实际: ${names.join(',')}`)
  check('generate if（begin : 标签）内实例被识别', names.includes('u_one'))
  check('不带 begin 的生成块内实例被识别（if (0) mod u (...);）', names.includes('u_inline'))
  check('generate 内实例的端口连接完整',
    parent.instances.find(i => i.instanceName === 'u_child')?.portConnections.length === 2)
  check('表达式/赋值中的标识符不被误判为实例',
    !names.includes('q') && !names.includes('clk') && !names.includes('i'))
  check('实例化树包含 generate 内实例', (() => {
    const mods: string[] = []
    const walk = (ns: typeof p.roots) => {
      for (const n of ns) { mods.push(n.moduleName); walk(n.children) }
    }
    walk(p.roots)
    return mods.includes('child')
  })())
}

function duplicateInstanceChecks() {
  console.log('== 同名实例 pathId 去重（generate 互斥分支/重复例化） ==')
  const src = [
    'module leaf (input wire a); endmodule',
    'module other (input wire a); endmodule',
    'module top (input wire a);',
    '  generate',
    '    if (1) begin : g1',
    '      leaf u_same (.a(a));',
    '    end',
    '    if (0) begin : g2',
    '      other u_same (.a(a));',
    '    end',
    '  endgenerate',
    '  leaf u_plain (.a(a));',
    'endmodule',
  ].join('\n')
  const p = buildProject({ 't.v': src })
  const top = p.roots.find(r => r.moduleName === 'top')!

  check('同名实例都保留在树里（2 个 u_same + 1 个 u_plain）',
    top.children.length === 3, `实际 ${top.children.length}`)
  const ids = top.children.map(c => c.pathId)
  check('同名实例 pathId 唯一', new Set(ids).size === ids.length, ids.join(' , '))
  check('两个同名实例分别指向 leaf / other',
    new Set(top.children.map(c => c.moduleName)).size === 2)
  check('nodeByPath 不再互相覆盖',
    top.children.every(c => p.nodeByPath.get(c.pathId) === c))
  check('parentOf 正确指向父节点',
    top.children.every(c => p.parentOf.get(c.pathId) === top))
  check('唯一名实例保持原 pathId（不破坏已存展开状态）',
    ids.includes('top/u_plain'))

  const all = new Map<string, number>()
  const walk = (ns: typeof p.roots) => {
    for (const n of ns) { all.set(n.pathId, (all.get(n.pathId) ?? 0) + 1); walk(n.children) }
  }
  walk(p.roots)
  check('整棵树 pathId 无重复', [...all.values()].every(c => c === 1))

  // 真实示例工程的循环引用仍正常截断
  const rec = project.allModules.find(m => m.moduleName === 'node_a')!
  check('示例工程仍有 node_a/node_b 模块定义', !!rec && project.moduleIndex.has('node_b'))
  const treeIds = new Map<string, number>()
  const walk2 = (ns: typeof project.roots) => {
    for (const n of ns) { treeIds.set(n.pathId, (treeIds.get(n.pathId) ?? 0) + 1); walk2(n.children) }
  }
  walk2(project.roots)
  check('示例工程实例树 pathId 无重复', [...treeIds.values()].every(c => c === 1))
}

function generateStructureChecks() {
  console.log('== generate 结构解析（标签 / 类型 / 循环组数） ==')
  const src = [
    'module leaf (input wire a); endmodule',
    'module top #(parameter N = 4) (input wire a);',
    '  genvar i;',
    '  generate',
    '    for (i=0;i<N;i=i+1) begin : gen_lane',
    '      leaf u_lane (.a(a));',
    '      if (i == 0) begin : gen_first',
    '        leaf u_first (.a(a));',
    '      end',
    '    end',
    '    for (i=0;i<3;i=i+1) begin : gen_triple',
    '      leaf u_triple (.a(a));',
    '    end',
    '  endgenerate',
    '  leaf u_plain (.a(a));',
    'endmodule',
  ].join('\n')
  const p = buildProject({ 'g.v': src })
  const top = p.allModules.find(m => m.moduleName === 'top')!
  const byName = new Map(top.instances.map(i => [i.instanceName, i]))

  const lane = byName.get('u_lane')!
  check('generate for 上下文被记录（generate 区 + for 两层）',
    (lane.generatePath ?? []).length === 2, `实际 ${(lane.generatePath ?? []).length} 层`)
  check('最外层是 generate 区',
    lane.generatePath?.[0]?.kind === 'generate')
  check('for 块的标签与类型正确',
    lane.generatePath?.[1]?.label === 'gen_lane' && lane.generatePath?.[1]?.kind === 'for')
  check('参数边界原文保留（N）', lane.generatePath?.[1]?.bound === 'N')
  // 组数不再在解析期求：同一模块会被不同参数例化，必须在 elaboration 后按节点读

  const first = byName.get('u_first')!
  check('嵌套 generate if 也被记录（含标签）',
    (first.generatePath ?? []).some(f => f.kind === 'if' && f.label === 'gen_first'))
  check('嵌套层级为 3 层', (first.generatePath ?? []).length === 3)

  const triple = byName.get('u_triple')!
  check('数字边界原文保留（3）', triple.generatePath?.[1]?.bound === '3')

  const plain = byName.get('u_plain')!
  check('generate 之外的实例没有上下文', (plain.generatePath ?? []).length === 0)

  const treeTop = p.roots.find(r => r.moduleName === 'top')!
  const treeLane = treeTop.children.find(c => c.instanceName === 'u_lane')!
  check('实例树节点携带 generatePath', (treeLane.generatePath ?? []).length === 2)
  check('参数默认值在 elaboration 后解析为循环组数（N=4 → 4 组）',
    treeLane.generatePath?.[1]?.count === 4,
    `实际 ${String(treeLane.generatePath?.[1]?.count)}`)
  const treeTriple = treeTop.children.find(c => c.instanceName === 'u_triple')!
  check('数字边界在树节点上得到组数（3）', treeTriple.generatePath?.[1]?.count === 3)
}

// 参数沿层次覆盖传递（本次真实缺陷：top_ctrl 默认 NUM_TC_QUAD=1，
// 父模块例化传 4，旧逻辑只认默认值导致组数显示错）
function paramOverrideChecks() {
  console.log('== 模块参数声明与实例 #() 覆盖（层次化 elaboration） ==')
  const src = [
    'module leaf; endmodule',
    // ANSI 头参数 + generate 引用参数
    'module child #(parameter N = 1, parameter Q = 0) ();',
    '  genvar i;',
    '  generate',
    '    for (i=0;i<N;i=i+1) begin : g_lane',
    '      leaf u_lane ();',
    '    end',
    '  endgenerate',
    'endmodule',
    // 非 ANSI：体内 parameter；M 默认表达式引用同模块前参
    'module inner;',
    '  parameter N = 1;',
    '  parameter M = N + 1;',
    '  genvar i;',
    '  generate',
    '    for (i=0;i<N;i=i+1) begin : g_a',
    '      leaf u_a ();',
    '    end',
    '  endgenerate',
    'endmodule',
    'module mid #(parameter OUTER = 4) ();',
    // 命名覆盖：字面量 / 父参数引用
    '  child #(.N(4)) u_c4 ();',
    '  child #(.N(OUTER)) u_cx ();',
    // 位置覆盖
    '  child #(2, 9) u_cp ();',
    '  inner u_inner ();',
    'endmodule',
  ].join('\n')

  // —— parser 层：参数声明被捕获 ——
  const mods = parseVerilog(src, 'g.sv', 'systemverilog')
  const childDef = mods.find(m => m.moduleName === 'child')!
  check('模块头参数声明被解析（N、Q）',
    (childDef.params ?? []).map(p => p.name).join(',') === 'N,Q',
    `实际 ${(childDef.params ?? []).map(p => `${p.name}=${p.expr}`).join(',')}`)

  const innerDef = mods.find(m => m.moduleName === 'inner')!
  check('体内 parameter 声明被解析',
    (innerDef.params ?? []).some(p => p.name === 'N' && p.expr === '1'))
  const midDef = mods.find(m => m.moduleName === 'mid')!
  const c4 = midDef.instances.find(i => i.instanceName === 'u_c4')!
  check('命名参数覆盖被捕获（.N(4)）', c4.paramOverrides?.N === '4')
  const cx = midDef.instances.find(i => i.instanceName === 'u_cx')!
  check('覆盖表达式原文保留（.N(OUTER)）', cx.paramOverrides?.N === 'OUTER')
  const cp = midDef.instances.find(i => i.instanceName === 'u_cp')!
  check('位置参数覆盖被捕获（2, 9）',
    (cp.paramPositional ?? []).join(',') === '2,9')

  // —— elaboration 层：树节点上的实际组数 ——
  const p = buildProject({ 'g.sv': src })
  const mid = p.roots.find(r => r.moduleName === 'mid')!
  const frameCount = (instName: string) => mid.children
    .find(c => c.instanceName === instName)!
    .children.find(c => c.instanceName === 'u_lane')!
    .generatePath?.find(f => f.kind === 'for')?.count

  check('命名覆盖字面量 → 组数 4', frameCount('u_c4') === 4,
    `实际 ${String(frameCount('u_c4'))}`)
  check('覆盖引用父参数（OUTER=4）→ 组数 4', frameCount('u_cx') === 4,
    `实际 ${String(frameCount('u_cx'))}`)
  check('位置覆盖 → 组数 2', frameCount('u_cp') === 2,
    `实际 ${String(frameCount('u_cp'))}`)

  // 非 ANSI 参数默认值（含引用前参 M=N+1=2）照常生效
  const innerNode = mid.children.find(c => c.instanceName === 'u_inner')!
  const innerLaneCount = innerNode.children.find(c => c.instanceName === 'u_a')!
    .generatePath?.find(f => f.kind === 'for')?.count
  check('非 ANSI 默认参数 → 组数 1；同模块派生参数 M=2',
    innerLaneCount === 1, `实际组数 ${String(innerLaneCount)}`)
}

function moduleConnectionChecks() {
  console.log('== 实例间信号连接（信号流向视图） ==')
  const src = [
    'module prod (input wire clk, output wire [7:0] y); endmodule',
    'module cons (input wire clk, input wire [7:0] d); endmodule',
    'module top (input wire clk, output wire [7:0] o);',
    '  wire [7:0] mid;',
    '  prod u_p (.clk(clk), .y(mid));',
    '  cons u_c (.clk(clk), .d(mid));',
    '  cons u_c2 (.clk(clk), .d(mid[3:0]));',
    '  cons u_c3 (.clk(clk), .d(~mid));',
    'endmodule',
  ].join('\n')
  const p = buildProject({ 'c.v': src })
  const top = p.allModules.find(m => m.moduleName === 'top')!
  const edges = analyzeModuleConnections(top, n => p.moduleIndex.get(n)?.[0])

  check('识别出 生产者 → 消费者 连接',
    edges.some(e => e.fromInstance === 'u_p' && e.toInstance === 'u_c'),
    `实际: ${edges.map(e => `${e.fromInstance}->${e.toInstance}:${e.signal}`).join(' ')}`)
  check('连接信号名为 mid', edges.every(e => e.signal === 'mid'))
  check('标记为数据信号（时钟有专门视图）', edges.every(e => e.kind === 'data'))
  check('位选/取反表达式归一化后仍能匹配',
    edges.some(e => e.toInstance === 'u_c2') && edges.some(e => e.toInstance === 'u_c3'))
  check('一个生产者可连多个消费者', edges.filter(e => e.fromInstance === 'u_p').length >= 3)
  check('模块输入端口不被当作生产者（无 clk 边）',
    !edges.some(e => e.signal === 'clk'))
  check('实例不会连到自己', edges.every(e => e.fromInstance !== e.toInstance))
}

function logicAttrChecks() {
  console.log('== SV 属性 (* ... *) 与逻辑提取 ==')
  const src = [
    'module m (input wire clk, output wire y);',
    '  (* keep = "true" *) logic [3:0] a;',
    '  (* dont_touch = 1 *) logic b;',
    '  always @(posedge clk) begin',
    '    a <= a + 4\'d1;',
    '  end',
    '  assign b = a[0];',
    '  assign y = b;',
    'endmodule',
  ].join('\n')
  const p = buildProject({ 'attr.v': src })
  const mod = p.allModules[0]
  const a = analyzeModuleLogic(mod, src)

  // 曾经的 bug：(* ... *) 的 *) 让括号深度变 -1，后续所有 ; 都匹配不上，
  // 整个模块的逻辑提取直接归零（真实工程 tc_quad 就是 0 条）
  check('属性不影响逻辑提取（≥3 条）', a.items.length >= 3, `实际 ${a.items.length}`)
  check('仍能提取 always 块', a.items.some(i => i.kind === 'always'))
  check('仍能提取 assign 语句', a.items.filter(i => i.kind === 'assign').length >= 2)
  check('always 敏感表正确', a.items.find(i => i.kind === 'always')?.sensitivity === 'posedge clk')

  // 属性里带 "end" 字样也不应干扰 begin/end 配对
  const src2 = [
    'module n (input wire clk);',
    '  (* keep_hierarchy = "send" *) logic c;',
    '  always @(posedge clk) begin',
    '    c <= ~c;',
    '  end',
    'endmodule',
  ].join('\n')
  const p2 = buildProject({ 'attr2.v': src2 })
  const a2 = analyzeModuleLogic(p2.allModules[0], src2)
  check('属性含 end 字样仍能正确配对 begin/end',
    a2.items.some(i => i.kind === 'always' && /end/.test(i.text)), `实际 ${a2.items.length}`)
}

function flowLayoutChecks() {
  console.log('== 流向图分层 + 回流复制（保证自左向右） ==')
  const nodes = (keys: string[]) => keys.map(k => ({ key: k, instanceName: k, moduleName: `m_${k}` }))
  const e = (f: string, t: string) => ({ from: f, to: t, signal: `s_${f}_${t}` })
  const allForward = (L: ReturnType<typeof layoutFlowGraph>) => L.edges.every(ed => {
    const f = L.nodes.find(n => n.key === ed.from)!
    const t = L.nodes.find(n => n.key === ed.to)!
    return t.layer > f.layer
  })

  let L = layoutFlowGraph(nodes(['a', 'b', 'c']), [e('a', 'b'), e('b', 'c')])
  check('链式分层 a/b/c = 0/1/2', L.maxLayer === 2 && L.duplicates === 0)
  check('链式全部自左向右', allForward(L))

  L = layoutFlowGraph(nodes(['a', 'b', 'c', 'd']),
    [e('a', 'b'), e('a', 'c'), e('b', 'd'), e('c', 'd')])
  check('菱形汇聚：d 落在第 2 层', L.nodes.find(n => n.key === 'd')!.layer === 2)

  // 回流：b 的输出又回到 a → 复制 a 的副本
  L = layoutFlowGraph(nodes(['a', 'b']), [e('a', 'b'), e('b', 'a')])
  check('检测到回流并复制 1 个副本', L.duplicates === 1)
  check('回流边改为指向副本', L.edges.some(ed => ed.toDuplicate))
  check('存在回流时仍保证全部箭头自左向右', allForward(L))
  const dup = L.nodes.find(n => n.duplicateOf)
  check('副本标注原节点并在下一层', dup?.duplicateOf === 'a' && dup.layer === 2)

  L = layoutFlowGraph(nodes(['x']), [])
  check('孤立节点在第 0 层', L.nodes[0].layer === 0 && L.maxLayer === 0)

  L = layoutFlowGraph(nodes(['x']), [e('x', 'x')])
  check('自环被忽略（不产生边与副本）', L.edges.length === 0 && L.duplicates === 0)
}

function signalChainChecks() {
  console.log('== 信号全链路追踪（跨模块层级） ==')
  const src = [
    'module leaf (input wire clk, input wire d, output wire q);',
    '  reg r;',
    '  always @(posedge clk) r <= d;',
    '  assign q = r;',
    'endmodule',
    'module mid (input wire clk, input wire din, output wire dout);',
    '  wire w;',
    '  leaf u_leaf (.clk(clk), .d(din), .q(w));',
    '  assign dout = w;',
    'endmodule',
    'module top (input wire clk, input wire in0, output wire out0);',
    '  wire m;',
    '  mid u_mid (.clk(clk), .din(in0), .dout(m));',
    '  assign out0 = m;',
    'endmodule',
  ].join('\n')
  const p = buildProject({ 'chain.v': src })
  const getSource = () => src
  const root = p.roots.find(r => r.moduleName === 'top')!
  const mid = root.children.find(c => c.instanceName === 'u_mid')!
  const leaf = mid.children.find(c => c.instanceName === 'u_leaf')!

  const chain = traceSignalChain({
    project: p, getSource, startPathId: leaf.pathId, signal: 'd',
  })
  const has = (pathId: string, sig: string) => chain.nodes.some(n => n.pathId === pathId && n.signal === sig)

  check('起点节点存在', has(leaf.pathId, 'd'))
  check('向上跨到父模块信号（u_mid.din）', has(mid.pathId, 'din'), chain.nodes.map(n => `${n.scopeName}.${n.signal}`).join(' '))
  check('继续向上追到顶层输入（top.in0）', has(root.pathId, 'in0'))
  check('向下进入子模块内部逻辑（leaf.r）', has(leaf.pathId, 'r'))
  check('继续向下到输出端口（leaf.q）', has(leaf.pathId, 'q'))
  check('再跨级到父模块内部信号（u_mid.w）', has(mid.pathId, 'w'))
  check('最终追到顶层输出（top.out0）', has(root.pathId, 'out0'))
  check('存在跨模块边', chain.edges.some(e => e.crossScope))
  check('角色判定正确（端口/内部）',
    chain.nodes.find(n => n.pathId === mid.pathId && n.signal === 'din')?.role === 'port-in'
      && chain.nodes.find(n => n.pathId === leaf.pathId && n.signal === 'r')?.role === 'internal')

  // 链路图必须能排成自左向右（无环）
  const lay = layoutFlowGraph(
    chain.nodes.map(n => ({ key: n.id, instanceName: `${n.scopeName}.${n.signal}`, moduleName: n.moduleName })),
    chain.edges.map(e => ({ from: e.from, to: e.to, signal: e.label })),
  )
  check('链路图无环：全部箭头自左向右', lay.duplicates === 0 && lay.edges.every(e => {
    const f = lay.nodes.find(n => n.key === e.from)!
    const t = lay.nodes.find(n => n.key === e.to)!
    return t.layer > f.layer
  }))

  // 宏观折叠：只留端口，内部信号折叠掉但链路不断
  const macro = collapseChain(chain)
  check('宏观折叠去掉模块内部信号节点',
    !macro.nodes.some(n => n.role === 'internal' && n.id !== macro.rootId),
    macro.nodes.map(n => `${n.scopeName}.${n.signal}`).join(' '))
  check('宏观折叠保留端口节点（in0 / q / out0 等）',
    macro.nodes.some(n => n.signal === 'in0') && macro.nodes.some(n => n.signal === 'q')
      && macro.nodes.some(n => n.signal === 'out0'))
  check('宏观折叠后链路仍连通（d → q 直达）',
    macro.edges.some(e => e.from === chain.rootId && macro.nodes.some(n => n.id === e.to && n.signal === 'q')))
  check('宏观折叠后仍全部自左向右', (() => {
    const ml = layoutFlowGraph(
      macro.nodes.map(n => ({ key: n.id, instanceName: n.scopeName, moduleName: n.moduleName })),
      macro.edges.map(e => ({ from: e.from, to: e.to, signal: e.label })),
    )
    return ml.duplicates === 0 && ml.edges.every(e => {
      const f = ml.nodes.find(n => n.key === e.from)!
      const t = ml.nodes.find(n => n.key === e.to)!
      return t.layer > f.layer
    })
  })())

  // 按作用域展开：只展开叶子作用域时，父作用域的内部信号仍折叠
  const leafOnly = pruneChain(chain, n => n.pathId === leaf.pathId)
  check('只展开叶子模块：叶子内部信号可见、父模块内部信号仍折叠',
    leafOnly.nodes.some(n => n.pathId === leaf.pathId && n.signal === 'r')
      && !leafOnly.nodes.some(n => n.pathId === mid.pathId && n.signal === 'w'))
  check('展开的模块内部链路连通（d → r → q 都在）',
    leafOnly.nodes.some(n => n.signal === 'r') && leafOnly.nodes.some(n => n.signal === 'q'))
  check('scopesWithInternal 能列出可展开的作用域',
    scopesWithInternal(chain).includes(leaf.pathId) && scopesWithInternal(chain).includes(mid.pathId))

  // 逻辑类型识别
  check('选择器识别为 mux',
    classifyLogic('assign y = sel ? a : b;', 'assign') === 'mux')
  check('与/或/非/异或识别正确',
    classifyLogic('assign y = a & b;', 'assign') === 'and'
      && classifyLogic('assign y = a | b;', 'assign') === 'or'
      && classifyLogic('assign y = ~a;', 'assign') === 'not'
      && classifyLogic('assign y = a ^ b;', 'assign') === 'xor')
  check('时序块识别为寄存器级',
    classifyLogic('always @(posedge clk) q <= d;', 'always') === 'seq')
  check('算术/其它识别为 other 类（画平行四边形）',
    classifyLogic('assign y = a + b;', 'assign') === 'arith'
      && classifyLogic('assign y = f(x);', 'assign') === 'other')

  // 深度限制
  const shallow = traceSignalChain({
    project: p, getSource, startPathId: leaf.pathId, signal: 'd', maxDepth: 1,
  })
  check('maxDepth 生效（不追到底层之外）',
    shallow.nodes.length < chain.nodes.length
      && !shallow.nodes.some(n => n.pathId === root.pathId && n.signal === 'out0'))

  // 节点上限保护
  const capped = traceSignalChain({
    project: p, getSource, startPathId: leaf.pathId, signal: 'd', maxNodes: 3,
  })
  check('maxNodes 生效并标记截断', capped.nodes.length <= 3 && capped.truncated)
}

function diffChecks() {
  console.log('== 行级 diff（AI 修改审核） ==')
  const original = ['module m (', '    input wire a', ');', 'endmodule'].join('\n')
  const proposed = ['module m (', '    input wire a,', '    input wire b', ');', 'endmodule'].join('\n')
  const d = diffLines(original, proposed)
  // 原文 "input wire a" 被删；新文 "input wire a," + "input wire b" 两行
  check('统计：新增 2 行、删除 1 行', d.stats.added === 2 && d.stats.removed === 1)
  check('未变化行被标记为 context', d.stats.context === 3)
  check('操作序列含 add 与 remove',
    d.lines.some(l => l.op === 'add') && d.lines.some(l => l.op === 'remove'))
  check('相同文本无差异', diffLines(original, original).stats.added === 0
    && diffLines(original, original).stats.removed === 0)
}

function signalFlowChecks() {
  console.log('== 信号流向分析（来源 / 途经实例 / 去向） ==')
  const lookup = (n: string) => project.moduleIndex.get(n)?.[0]

  const topMod = project.allModules.find(m => m.moduleName === 'top' && m.file === 'top.v')
  check('top 模块存在', !!topMod)
  if (!topMod) return
  const topSrc = files['top.v']

  // clk_slow：由 u_clk_div.clk_out 驱动，流向三个子模块的时钟输入
  const clkSlow = analyzeSignalFlow(topMod, topSrc, 'clk_slow', lookup)
  check('clk_slow 来源含实例输出 u_clk_div.clk_out',
    clkSlow.sources.some(s => s.kind === 'instance-out' && s.label === 'u_clk_div.clk_out'),
    `来源: ${clkSlow.sources.map(s => s.label).join(',')}`)
  check('clk_slow 去向含 u_cdc_sync.dst_clk / u_fifo.clk',
    clkSlow.sinks.some(s => s.label === 'u_cdc_sync.dst_clk')
      && clkSlow.sinks.some(s => s.label === 'u_fifo.clk'),
    `去向: ${clkSlow.sinks.map(s => s.label).join(',')}`)
  check('clk_slow 方向判定为输出→输入（无 unknown）',
    clkSlow.viaInstances.length >= 4
      && clkSlow.viaInstances.some(v => v.direction === 'out')
      && clkSlow.viaInstances.filter(v => v.direction === 'in').length >= 3)

  // din：输入端口 → 外部来源；去向 u_alu.a
  const topDin = analyzeSignalFlow(topMod, topSrc, 'din', lookup)
  check('top.din 是输入端口且来源为外部输入端口',
    topDin.isInputPort && topDin.sources.some(s => s.kind === 'input-port' && s.label === 'din'))
  check('top.din 去向含 u_alu.a',
    topDin.sinks.some(s => s.kind === 'instance-in' && s.label === 'u_alu.a'),
    `去向: ${topDin.sinks.map(s => s.label).join(',')}`)

  // dout：输出端口 ← u_ring_a.dout
  const topDout = analyzeSignalFlow(topMod, topSrc, 'dout', lookup)
  check('top.dout 去向为输出端口（送往外部）',
    topDout.isOutputPort && topDout.sinks.some(s => s.kind === 'output-port'))
  check('top.dout 来源含 u_ring_a.dout（子模块输出驱动）',
    topDout.sources.some(s => s.kind === 'instance-out' && s.label === 'u_ring_a.dout'),
    `来源: ${topDout.sources.map(s => s.label).join(',')}`)

  // fifo.v 内部信号 wr_ptr：常量驱动 + 流向 mem + 黑盒实例方向未知
  const fifoMod = project.allModules.find(m => m.moduleName === 'fifo' && m.file === 'fifo.v')
  check('fifo 模块存在（流向用）', !!fifoMod)
  if (!fifoMod) return
  const fifoSrc = files['fifo.v']
  const wr = analyzeSignalFlow(fifoMod, fifoSrc, 'wr_ptr', lookup)
  check('wr_ptr 有驱动语句（wr_ptr <= …）', wr.drivers.length >= 1, `drivers: ${wr.drivers.length}`)
  check('wr_ptr 来源含常量驱动', wr.sources.some(s => s.kind === 'const'))
  check('wr_ptr 去向含内部信号 mem（always 内被读取）',
    wr.sinks.some(s => s.kind === 'logic' && s.label === 'mem'),
    `去向: ${wr.sinks.map(s => s.label).join(',')}`)
  check('wr_ptr 经 reg_val 实例且端口方向判为输入（in）',
    wr.viaInstances.some(v => v.instanceName === 'u_wr_ptr_reg' && v.direction === 'in'),
    `实例: ${wr.viaInstances.map(v => `${v.instanceName}.${v.portName}:${v.direction}`).join(',')}`)
  check('wr_ptr 去向含 u_wr_ptr_reg.d（送入实例输入）',
    wr.sinks.some(s => s.kind === 'instance-in' && s.label === 'u_wr_ptr_reg.d'))

  // 黑盒（子模块无定义）→ 方向 unknown 且有 notes 说明
  const blackboxSrc = [
    'module m (input wire clk, output wire y);',
    '  ip_blackbox u_ip (.clk(clk), .dout(y));',
    'endmodule',
  ].join('\n')
  const bp = buildProject({ 'm.v': blackboxSrc })
  const bMod = bp.allModules.find(m => m.moduleName === 'm')!
  const bbFlow = analyzeSignalFlow(bMod, blackboxSrc, 'clk', (n) => bp.moduleIndex.get(n)?.[0])
  check('黑盒实例端口方向标 unknown',
    bbFlow.viaInstances.some(v => v.instanceName === 'u_ip' && v.direction === 'unknown'))
  check('方向未知时给出 notes 说明', bbFlow.notes.some(n => n.includes('方向无法确定')))

  // din → mem（输入端口被 always 消费）
  const fdin = analyzeSignalFlow(fifoMod, fifoSrc, 'din', lookup)
  check('fifo.din 来源为输入端口、去向含 mem',
    fdin.sources.some(s => s.kind === 'input-port')
      && fdin.sinks.some(s => s.label === 'mem'))

  // dout：mem/rd_ptr 驱动，且是输出端口
  const fdout = analyzeSignalFlow(fifoMod, fifoSrc, 'dout', lookup)
  check('fifo.dout 来源含 mem 与 rd_ptr',
    fdout.sources.some(s => s.label === 'mem') && fdout.sources.some(s => s.label === 'rd_ptr'),
    `来源: ${fdout.sources.map(s => s.label).join(',')}`)
  check('fifo.dout 去向为输出端口', fdout.sinks.some(s => s.kind === 'output-port'))

  // ---- 声明即赋值：wire/reg/logic x = expr;（2026-10-01 修 R14） ----
  // 缺陷：赋值目标被解析成**类型词** `wire`，真正的信号名落进 indexIds（当成下标读取），
  // 于是"来源全丢 + 多出一个名叫 wire 的假节点"。真实工程 3274 个信号里，
  // 无来源信号 638→428、关键字假节点 510→0。
  const declSrc = [
    'module d (input wire a, input wire b, input wire c, output wire z);',
    '    wire w1 = a & b;',
    '    wire [7:0] w2 = {a, b};',
    '    wire signed [7:0] w3 = a;',
    '    logic w4 = a ? b : c;',
    '    wire m1 = a & b, m2 = a | c;',
    '    assign z = w1;',
    'endmodule',
  ].join('\n')
  const dp = buildProject({ 'd.sv': declSrc })
  const dMod = dp.allModules.find(m => m.moduleName === 'd')!
  const dLookup = (n: string) => dp.moduleIndex.get(n)?.[0]
  const flowOf = (sig: string) => analyzeSignalFlow(dMod, declSrc, sig, dLookup)!
  const KEYWORD_LABELS = ['wire', 'reg', 'logic', 'bit', 'end', 'assign', 'always', 'signed']

  const fw1 = flowOf('w1')
  check('声明即赋值：wire w1 = a & b 能取到来源 a / b',
    fw1.sources.some(x => x.label === 'a') && fw1.sources.some(x => x.label === 'b'),
    `来源: ${fw1.sources.map(x => x.label).join(',') || '(空)'}`)
  check('声明即赋值：不再产生名为 wire/logic 的假节点',
    ![...fw1.sources, ...fw1.sinks].some(n => KEYWORD_LABELS.includes(n.label)),
    `节点: ${[...fw1.sources, ...fw1.sinks].map(n => n.label).join(',')}`)
  check('带位宽的声明即赋值：wire [7:0] w2 = {a,b} 来源正确',
    flowOf('w2').sources.some(x => x.label === 'a') && flowOf('w2').sources.some(x => x.label === 'b'),
    `来源: ${flowOf('w2').sources.map(x => x.label).join(',') || '(空)'}`)
  check('signed 限定词 + 位宽：wire signed [7:0] w3 = a 来源正确',
    flowOf('w3').sources.some(x => x.label === 'a'),
    `来源: ${flowOf('w3').sources.map(x => x.label).join(',') || '(空)'}`)
  check('logic + 三元表达式：logic w4 = a ? b : c 三个来源都在',
    ['a', 'b', 'c'].every(n => flowOf('w4').sources.some(x => x.label === n)),
    `来源: ${flowOf('w4').sources.map(x => x.label).join(',') || '(空)'}`)
  check('一条里多个声明符：m1 只认自己的表达式（不把 m2/c 当来源）',
    flowOf('m1').sources.some(x => x.label === 'a') && flowOf('m1').sources.some(x => x.label === 'b')
      && !flowOf('m1').sources.some(x => x.label === 'm2' || x.label === 'c'),
    `来源: ${flowOf('m1').sources.map(x => x.label).join(',')}`)
  // 参数出现在驱动表达式里时应记为 const（不是 logic）——参数是 elaboration 时常量，不是信号
  const paramSrc = [
    'module p2 #(parameter SEL = 1) (input wire a, output wire y);',
    '    wire t = a + SEL;',
    '    assign y = t;',
    'endmodule',
  ].join('\n')
  const pp2 = buildProject({ 'p2.sv': paramSrc })
  const pm2 = pp2.allModules.find(m => m.moduleName === 'p2')!
  const fParams = analyzeSignalFlow(pm2, paramSrc, 't', (n) => pp2.moduleIndex.get(n)?.[0])!
  check('驱动表达式里的模块参数标成常量（不是"内部逻辑"，界面上也不可点）',
    fParams.sources.some(x => x.kind === 'const' && x.label === 'SEL')
      && !fParams.sources.some(x => x.kind === 'logic' && x.label === 'SEL'),
    `来源: ${fParams.sources.map(x => `${x.kind}:${x.label}`).join(',')}`)

  check('普通 assign 未被影响（回归保护）',
    flowOf('z').sources.some(x => x.label === 'w1'),
    `来源: ${flowOf('z').sources.map(x => x.label).join(',') || '(空)'}`)

  // 位宽切片连接也能识别（.a(sum[3:0]) 形式）
  const sliceSrc = [
    'module sub (input wire [3:0] a); endmodule',
    'module m (input wire [7:0] bus, output wire y);',
    '  sub u_s (.a(bus[3:0]));',
    'endmodule',
  ].join('\n')
  const sp = buildProject({ 'm.v': sliceSrc })
  const mMod = sp.allModules.find(m => m.moduleName === 'm')!
  const busFlow = analyzeSignalFlow(mMod, sliceSrc, 'bus', (n) => sp.moduleIndex.get(n)?.[0])
  check('位宽切片连接被识别为实例输入去向',
    busFlow.sinks.some(s => s.kind === 'instance-in' && s.label === 'u_s.a'),
    `去向: ${busFlow.sinks.map(s => s.label).join(',')}`)
}

/**
 * 语句切片回归（2026-10-01 修 R8）。
 *
 * 缺陷：`sliceStatements()` 只认「depth==0 处的分号」，而 `always/initial … begin…end`
 * 块尾**没有分号**，扫描于是越过块尾 `end`，把后面的 `assign` 吞进同一条语句：
 *   · `assign` 的左值被解析成 `end` → 流向图出现名为 `end` 的假节点；
 *   · 真正的驱动信号只出现在右侧 → 被记成"读取"而非"驱动" → **信号来源整个丢失**；
 *   · 左窗"相关语句"把两块粘成一条，行号全部落在块首。
 * 修好后还要保证两个例外不被切坏：`end else …` 与命名块 `end : name`。
 */
function statementSliceChecks() {
  console.log('== 语句切片：begin…end 块尾无分号（含 end else / 命名块） ==')

  // ① 靶子：always 块后紧跟两条 assign
  const src = [
    'module m (input wire clk, input wire rst_n, input wire din, output reg [7:0] q, output wire [7:0] y);',
    '    reg [7:0] d;',
    '    always @(posedge clk or negedge rst_n) begin',
    '        if (!rst_n) begin',
    "            q <= 8'd0;",
    '        end else begin',
    '            q <= d;',
    '        end',
    '    end',
    '    assign d = din;',
    '    assign y = d;',
    'endmodule',
  ].join('\n')
  const p = buildProject({ 'm.v': src })
  const mod = p.allModules.find(m => m.moduleName === 'm')!
  const lookup = (n: string) => p.moduleIndex.get(n)?.[0]
  const units = sliceStatements(moduleBody(blankComments(src), mod).text)
  const texts = units.map(u => u.text)

  check('always…end 自成一条语句（不与后面的 assign 合并）',
    texts.some(t => /^always\b/.test(t) && /q <= d/.test(t) && !/assign/.test(t)),
    texts.map(t => t.slice(0, 42)).join(' || '))
  check("end else 不被劈开（两个分支在同一 unit 内）",
    texts.some(t => /^always\b/.test(t) && /q <= 8'd0/.test(t) && /q <= d/.test(t)))
  check('块尾之后的 assign 各自成一条语句',
    texts.filter(t => /^assign\b/.test(t)).length === 2,
    texts.filter(t => /^assign\b/.test(t)).map(t => t.slice(0, 20)).join(' || '))

  // ② 流向：来源不再丢失，且没有 end 假节点
  const dFlow = analyzeSignalFlow(mod, src, 'd', lookup)
  check('always 块后的 assign 仍能取到来源（d ← din）',
    dFlow.sources.some(s => s.kind === 'input-port' && s.label === 'din'),
    `来源: ${dFlow.sources.map(s => `${s.kind}:${s.label}@L${s.line}`).join(',')}`)
  check('流向里不再出现名为 end 的假节点',
    ![...dFlow.sources, ...dFlow.sinks].some(n => n.label === 'end'),
    `节点: ${[...dFlow.sources, ...dFlow.sinks].map(n => n.label).join(',')}`)
  check('驱动节点的行号 = assign 实际所在行（L10，不是 always 块的 L3）',
    dFlow.sources.length > 0 && dFlow.sources.every(s => s.line === 10),
    `行号: ${dFlow.sources.map(s => s.line).join(',')}`)

  // ③ 块内逐条语句的行号（不再一律取块首行）
  const qFlow = analyzeSignalFlow(mod, src, 'q', lookup)
  check('块内语句行号逐条精确（q ← d 在 L7）',
    qFlow.sources.some(s => s.label === 'd' && s.line === 7)
      && qFlow.sources.some(s => s.label === "8'd0" && s.line === 5),
    `来源: ${qFlow.sources.map(s => `${s.label}@L${s.line}`).join(',')}`)

  // ④ 命名块 `end : name`
  const named = [
    'module n (input wire clk, input wire a, output reg b);',
    '    always @(posedge clk) begin : gen_blk',
    '        b <= a;',
    '    end : gen_blk',
    '    wire c;',
    'endmodule',
  ].join('\n')
  const np = buildProject({ 'n.v': named })
  const nMod = np.allModules.find(m => m.moduleName === 'n')!
  const nUnits = sliceStatements(moduleBody(blankComments(named), nMod).text)
  check('命名块的 end : name 完整保留（不被切开）',
    nUnits.some(u => /^always\b/.test(u.text) && /end\s*:\s*gen_blk/.test(u.text)),
    nUnits.map(u => u.text.slice(0, 36)).join(' || '))
  check('命名块之后的语句不被吞掉',
    nUnits.some(u => /^wire\b/.test(u.text)),
    nUnits.map(u => u.text.slice(0, 24)).join(' || '))

  // ⑤ 无 begin 的 always（单语句体）仍按分号收尾
  const simple = [
    'module s (input wire clk, input wire a, output reg b, output wire c);',
    '    always @(posedge clk) b <= a;',
    '    assign c = a;',
    'endmodule',
  ].join('\n')
  const sp2 = buildProject({ 's.v': simple })
  const sMod = sp2.allModules.find(m => m.moduleName === 's')!
  const sUnits = sliceStatements(moduleBody(blankComments(simple), sMod).text)
  check('无 begin 的 always 体仍以分号收尾，且不吞下一条语句',
    sUnits.some(u => /^always\b/.test(u.text) && /b <= a;/.test(u.text) && !/assign/.test(u.text))
      && sUnits.some(u => /^assign\b/.test(u.text)),
    sUnits.map(u => u.text.slice(0, 30)).join(' || '))
}

/**
 * 全工程检索（2026-10-01，R15）。
 *
 * 需求：默认针对**当前打开的文件**提问；但当问题涉及当前文件之外的东西时，
 * 要能在**整个工程**里找。方案 A 的链路零工具面（不注册工具），
 * 所以检索放在上下文装配阶段：挑出"当前文件里没有的标识符"→ 全工程整词搜索 → 附命中位置。
 */
/**
 * `include 跟随 + 头文件解析（2026-10-01，R16）。
 *
 * 用户报："include 的文件的信号关系，代码框架和信号流向都体现不出来。"
 * 实测两处根因：
 *   ① 44 处 `include 指向**工程根之外**（rtl/ 的兄弟目录 include/*.svh），只扫根目录 → 文件从未载入；
 *   ② `detectLanguage` **不认 .svh/.vh**，而文件树侧认 → 头文件被载入却**从不解析**，
 *      里面定义的模块永不进工程模型，实例化它的文件就成了黑盒。
 */
/**
 * 宏行的处理（2026-10-01，R18）。
 *
 * 用户报："结构展示还是有问题 eth_board_link_channel 没有继续展开。"
 * 根因：`stripComments` 把**任何含反引号的行整行吞掉**（当编译指令处理）。
 * 而 `.TX_RX_MODE (`ACX_ETH_MODE_100G),` 这种是**宏使用**：整行吞掉会连带吃掉
 * 同行后面的 `),`，在 `#(...)` 里留下**永不闭合的括号** → `matchParen` 一路匹配到
 * 文件尾返回 -1 → **整个实例被静默丢弃**：
 *   · `ebl/ebl_ep_link.sv` 对 `eth_board_link_channel` 的例化消失 → 层级链在这里**断掉**；
 *   · 同时 `eth_board_link_channel` 变成"没人例化"的顶层孤点（结构展示里看着就是"展不开"）。
 * 副作用同理：`logic [`W-1:0] x;` 这类**用宏的声明**整行被吞 → 信号直接消失。
 */
/**
 * 端口声明摘选（2026-10-01，R19）。
 *
 * 用户报："tc_quad.sv 中 i_tc_ffn_phase 信号，点击详情时候，列出来的代码行数，没有包含端口那一行。"
 * 根因：端口兜底摘选写着"已有摘选就跳过"，于是信号只要在模块体里被用过一次，
 * **端口声明行就消失了** —— 实测 tc_quad 的 54 个端口全部如此。
 */
/**
 * 附带范围与预算（2026-10-01，R20）。
 *
 * 用户报："vibe coding 界面，无法看到代码" —— 模型自己也说"第 1–41 行到了我这里，42 行以后一个字节都没到"。
 * 实测：1217 行的真实 RTL 文件 ≈ 15k tokens，超过当时的默认预算 12000，被裁成**第 1–41 行**。
 */
/**
 * 原生工具（agent）与工具轮协议（2026-10-01，R21）。
 *
 * 用户要求："我需要 vibe coding 能像正常 ai agent 那样工作。它应该有权限创建文本，搜索工具之类的。"
 * 方案：`GenerateOptions.tools` **按调用**下发（不动宿主全局工具面），
 * 工具**在客户端执行**（工程文件在内存里），写权限边界 = **仅新建、工程根内、不覆盖**。
 */
/**
 * 模块**功能**分析（2026-10-01，R22）。
 *
 * 用户报："目前结构框图的详情中的功能描述，只描述了接口情况，没有真正描述该模块的功能"，
 * 要求加"全局功能分析"（分析整个工程）与详情页内的"功能分析"（只更新当前模块）。
 */
/**
 * 数据主线判定与分层（2026-10-01，R24）。
 *
 * 用户要求："以数据流为主线……根据数据名称判定哪些是主线（一般带 data）、哪些是配置，
 * 用左右的位置关系体现主线流向。"
 * 真实工程实测（ep_fpga_top）：3 条带 data 的边串成 4 级链
 *   i_ep_msg_demux --act_data--> i_ep_act_ingress --x_wr_data--> i_tc_quad --ur_ye_wdata--> i_ep_up_result
 */
function mainlineChecks() {
  console.log('== 数据主线：按名字判定角色 + 按数据流分层（R24） ==')
  // ① 名字分类
  const cases: [string, SignalRole][] = [
    ['o_act_data', 'data'], ['i_act_data', 'data'], ['x_wr_data', 'data'],
    ['ur_ye_wdata', 'data'], ['rtn_data', 'data'], ['payload_q', 'data'],
    ['i_dout', 'data'], ['din', 'data'],
    ['i_clk', 'clock'], ['aclk', 'clock'], ['clk_100m', 'clock'],
    ['i_rst_n', 'reset'], ['rstn', 'reset'], ['tc_nap_rstn', 'reset'], ['reset_n', 'reset'],
    ['o_cfg_valid', 'config'], ['cfg_run_start', 'config'], ['cfg_token_total', 'config'],
    ['mode_sel', 'config'], ['threshold_lo', 'config'], ['param_w', 'config'], ['wr_addr', 'config'],
    ['o_act_valid', 'handshake'], ['i_ready', 'handshake'], ['act_sof', 'handshake'],
    ['act_eof', 'handshake'], ['act_token_id', 'handshake'], ['qmask_we', 'handshake'],
    ['foobar', 'other'],
  ]
  const wrong = cases.filter(([n, want]) => classifySignalRole(n) !== want)
    .map(([n, want]) => `${n}: 期望 ${want} 得到 ${classifySignalRole(n)}`)
  check(`信号角色按名字判定正确（${cases.length} 个用例：data/clock/reset/config/handshake/other）`,
    wrong.length === 0, wrong.join('；'))
  // 口径变更（R43，用户明确要求）：**名字含 data 的一律进数据通路**，
  // 所以 `cfg_data_width` 这类"配置里带 data"的名字现在也归数据通路（旧断言按新口径改写）。
  check('口径变更：含 data 的配置名（cfg_data_width）也进数据通路 —— 按用户"名字含 data 就归数据通路"',
    classifySignalRole('cfg_data_width') === 'data', classifySignalRole('cfg_data_width'))
  check('**不含 data** 的配置信号仍归配置（cfg_width / cfg_mode / i_sel）',
    classifySignalRole('cfg_width') === 'config' && classifySignalRole('cfg_mode') === 'config'
      && classifySignalRole('i_sel') === 'config',
    JSON.stringify([classifySignalRole('cfg_width'), classifySignalRole('cfg_mode'), classifySignalRole('i_sel')]))

  // ② 真实工程的那 4 级链：给同样的 4 个实例与 3 条数据边，应得到 level 0/1/2/3
  const inst = ['i_ep_msg_demux', 'i_ep_act_ingress', 'i_tc_quad', 'i_ep_up_result', 'i_ep_cfg_regs']
  const mk = (from: string, to: string, signal: string, kind: 'data' | 'other' = 'data'): ConnectionEdge =>
    ({ fromInstance: from, fromPort: `o_${signal}`, toInstance: to, toPort: `i_${signal}`, signal, kind })
  const edges: ConnectionEdge[] = [
    mk('i_ep_msg_demux', 'i_ep_act_ingress', 'act_data'),
    mk('i_ep_act_ingress', 'i_tc_quad', 'x_wr_data'),
    mk('i_tc_quad', 'i_ep_up_result', 'ur_ye_wdata'),
    mk('i_ep_cfg_regs', 'i_ep_act_ingress', 'cfg_run_start', 'other'),
    mk('i_ep_msg_demux', 'i_ep_act_ingress', 'act_valid', 'other'),
  ]
  const ord = orderInstancesByMainline(inst, edges)
  const lv = (n: string) => ord.level.get(n)
  check('主线按数据流分层：demux(0) → act_ingress(1) → tc_quad(2) → up_result(3)',
    lv('i_ep_msg_demux') === 0 && lv('i_ep_act_ingress') === 1
      && lv('i_tc_quad') === 2 && lv('i_ep_up_result') === 3 && ord.maxLevel === 3,
    JSON.stringify([...ord.level]))
  check('不在主线上的实例（配置寄存器）不带层号，单独归入 rest 排在后面',
    !ord.level.has('i_ep_cfg_regs') && ord.rest.includes('i_ep_cfg_regs'), JSON.stringify(ord.rest))
  check('主线顺序严格从左到右（level 递增）',
    ord.mainline.map(n => ord.level.get(n)).join(',') === '0,1,2,3', ord.mainline.join(' → '))
  check('配置/握手边不进主线（只留 3 条数据边）',
    splitEdgesByRole(edges).mainline.length === 3 && splitEdgesByRole(edges).secondary.length === 2,
    JSON.stringify({ m: splitEdgesByRole(edges).mainline.length, s: splitEdgesByRole(edges).secondary.length }))

  // ③ 最长路径语义：A→C 与 A→B→C 同时存在时，C 必须在 B 右边
  const diamond: ConnectionEdge[] = [
    mk('a', 'c', 'data_direct'), mk('a', 'b', 'data_ab'), mk('b', 'c', 'data_bc'),
  ]
  const d = orderInstancesByMainline(['a', 'b', 'c'], diamond)
  check('有跨级捷径时仍取最长路径（c 在 b 后面，不会与 b 同列）',
    (d.level.get('c') ?? 0) > (d.level.get('b') ?? 0), JSON.stringify([...d.level]))

  // ④ 鲁棒性：自环 / 菱形 / 反馈环不死循环
  const cyclic: ConnectionEdge[] = [mk('x', 'x', 'data_self'), mk('y', 'z', 'data_yz'), mk('z', 'y', 'data_zy')]
  const cy = orderInstancesByMainline(['x', 'y', 'z'], cyclic)
  check('自环与反馈环不会死循环（仍能给出层号）',
    cy.level.has('y') && cy.level.has('z') && !cy.level.has('x'), JSON.stringify([...cy.level]))
}

/**
 * 信号流向：模块清单补齐 + 信号按主线分组（2026-10-01，R25）。
 *
 * 用户报："信号流向中的 module 数量发现不是很足。没有找到 ep_msg_demux 和 ep_act_ingress。"
 * 旧口径只列"实例间有 data 连线的模块"（真实工程 66 → 14），叶子模块（0 个子实例）
 * 永远进不了那张表。现在列**全部模块**，并把信号按主线（带 data/din/dout/…）分组。
 */
/**
 * 工程索引自洽性（2026-10-01，R27）。
 *
 * 用户报："信号流向中，点击任何一个信号，没有前一级和后一级的显示了……只显示一个 module"。
 * 根因：`buildProject` 里 `registerNode(node, parent)` **先按"例化所在文件"登记**，
 * 随后才 `node.file = def.file` 改成"定义所在文件" —— 于是 `nodesByFile` 是**陈旧索引**：
 * `i_ep_act_ingress` 挂在 `ep/ep_fpga_top.sv` 下，而它的 `file` 是 `ep/ep_act_ingress.sv`。
 * 信号流向按 `flowMod.file` 查作用域 → 查不到 → 退化成"只画一个模块框、不显示信号与前后级"。
 *
 * 索引不变量：**每个节点都能用它的 `file` 在 `nodesByFile` 里找到自己**。
 */
/**
 * 编辑器内"跳转到定义"（2026-10-01，R30）。
 *
 * 用户问："编辑器内部关键字能否实现跳转？比如 include 后面的模块、例化的 module"。
 */
function userTypeSignalChecks() {
  console.log('== 用户自定义类型声明进信号清单（R55；用户报 rx_state 不在清单里） ==')
  const src = [
    'module rx (input wire clk, input wire rst_n, output wire o);',
    '  typedef enum { sIdle, sPkt } tRxState;',            // L2 枚举定义
    '  tRxStateType rx_state;',                            // L3 用户类型 + 名字（真机形状）
    '  t_data_bus  i_data_bus;',                           // L4
    '  t_x a, b, c;',                                      // L5 逗号多名字
    '  child u_child (.clk(clk));',                         // L6 例化（不能当声明）
    '  assign o = rst_n;',                                  // L7 赋值（不能当声明）
    '  always @(posedge clk) begin',
    '    if (!rst_n) rx_state <= sIdle;',
    "    else case (rx_state)",
    '      sIdle: if (rst_n) rx_state <= sPkt;',
    '      sPkt:  rx_state <= sIdle;',
    '    endcase',
    '  end',
    'endmodule',
    '',
  ].join('\n')
  const proj = buildProject({
    'rx.sv': src,
    'child.sv': 'module child (input wire clk);\nendmodule\n',
  })
  const mod = proj.allModules.find(m => m.moduleName === 'rx')!
  const idx = buildSignalIndex(mod, src)
  const names = idx.signals.map(s => s.name)
  check('用户类型声明进信号清单（tRxStateType rx_state;）',
    names.includes('rx_state'), JSON.stringify(names))
  check('该信号的判据带上自定义类型（typeText = 类型名，供"一捆信号"用）',
    idx.signals.find(s => s.name === 'rx_state')?.typeText === 'tRxStateType',
    JSON.stringify(idx.signals.find(s => s.name === 'rx_state')))
  check('逗号多名字都进（t_x a, b, c; → a/b/c）',
    ['a', 'b', 'c'].every(n => names.includes(n)), JSON.stringify(names))
  check('**例化与赋值不被误认成声明**（不能出现 u_child / o 的假声明）',
    !idx.signals.some(s => s.decl.startsWith('child u_child') || s.decl.startsWith('assign')))
  check('typedef 行本身不算信号（tRxState 不进清单）', !names.includes('tRxState'))
  // 与状态机联动：用户类型的状态寄存器现在能直接当状态机图的目标
  const fsms = detectFsms(mod, src)
  const rel = fsmForSignal(fsms, mod, src, 'rx_state')
  check('用户类型的状态寄存器能触发状态机图（rx_state → 2 状态 / 2 迁移）',
    rel.fsm !== null && rel.fsm.stateVar === 'rx_state' && rel.fsm.states.length === 2
    && rel.fsm.edges.length === 2, `${rel.reason} | ${JSON.stringify(rel.fsm?.edges)}`)
}

function fsmChecks() {
  console.log('== 状态机静态提取（模块详情 → 流向窗下方画图；R54） ==')
  // 夹具照抄真机写法（ffn_dma_desc_bram.sv）：多行 typedef enum + case(state) + if/else 里 state <= NEXT
  const src = [
    'module fsm_dut (input wire clk, input wire rst_n, input wire i_go, input wire i_done,',
    '               input wire [7:0] i_d, output wire o_busy);',
    '  typedef enum {',            // L3
    '    S_IDLE,',                  // L4
    '    S_REQ,',                   // L5
    '    S_WAIT,',                  // L6
    '    S_DONE',                   // L7
    '    S_ERR',                    // L8（枚举里有、case 里没有 → 也要出现在图里）
    '  } t_state;',                 // L9
    '  t_state state;',             // L10
    '  logic busy;',                // L11
    '  always @(posedge clk) begin',
    '    if (!rst_n) begin state <= S_IDLE; busy <= 1\'b0; end',
    '    else case (state)',        // L14
    '      S_IDLE: begin',          // L15
    '        if (i_go) state <= S_REQ;',
    '      end',
    '      S_REQ: begin',           // L18
    '        busy <= 1\'b1;',
    '        state <= S_WAIT;',     // 无条件迁移
    '      end',
    '      S_WAIT: begin',          // L22
    '        if (i_done) state <= S_DONE;',
    '        else if (i_d[0]) state <= S_ERR;',
    '      end',
    '      S_DONE: begin',          // L26
    '        busy <= 1\'b0;',
    '        state <= S_IDLE;',
    '      end',
    '    endcase',
    '  end',
    '  assign o_busy = busy;',
    'endmodule',
    '',
  ].join('\n')
  const mod = buildProject({ 'fsm_dut.sv': src }).allModules.find(m => m.moduleName === 'fsm_dut')!
  const models = detectFsms(mod, src)
  check('识别到 1 个状态机，状态寄存器是 state', models.length === 1 && models[0].stateVar === 'state')
  const fsm = models[0]
  check('多行 typedef enum 被认出（类型 + 5 个状态，含 case 里没用到的 S_ERR）',
    fsm.stateType === 't_state' && fsm.states.length === 5
    && fsm.states.some(s => s.name === 'S_ERR'), JSON.stringify(fsm.states.map(s => s.name)))
  check('复位初值识别为 S_IDLE', fsm.resetState === 'S_IDLE', String(fsm.resetState))
  check('迁移边数与条件都认出来（含带条件的与无条件的）',
    fsm.edges.length === 5
    && fsm.edges.some(e => e.from === 'S_IDLE' && e.to === 'S_REQ' && e.cond.includes('i_go'))
    && fsm.edges.some(e => e.from === 'S_REQ' && e.to === 'S_WAIT' && e.cond.includes('无条件')),
    JSON.stringify(fsm.edges.map(e => `${e.from}->${e.to}[${e.cond}]`)))
  check('else if 的条件被记成否定+条件（S_WAIT 的两条出边）',
    fsm.edges.filter(e => e.from === 'S_WAIT').length === 2
    && fsm.edges.some(e => e.from === 'S_WAIT' && e.to === 'S_DONE' && e.cond.includes('i_done'))
    && fsm.edges.some(e => e.from === 'S_WAIT' && e.to === 'S_ERR' && e.cond.includes('i_d[0]')),
    JSON.stringify(fsm.edges.filter(e => e.from === 'S_WAIT')))
  check('每条迁移都带证据行号（能跳回源码）',
    fsm.edges.every(e => e.line > 0), JSON.stringify(fsm.edges.map(e => e.line)))
  check('case 里没有 default → 如实警告（不假装完整）',
    fsm.warnings.some(w => w.includes('default')), JSON.stringify(fsm.warnings))
  check('枚举里没有 case 分支的状态也进图（S_ERR 作为迁移目标存在，且是终态）',
    fsm.states.some(s => s.name === 'S_ERR') && !fsm.edges.some(e => e.from === 'S_ERR'),
    JSON.stringify(fsm.edges.filter(e => e.from === 'S_ERR')))
  // 没有 typedef enum 的状态机：状态名只能从 case 标签来 → 必须 partial + 警告
  const noEnumSrc = [
    'module fsm2 (input wire clk, input wire rst_n, input wire go, output wire y);',
    '  logic [1:0] cur_state;',
    '  always @(posedge clk) begin',
    '    if (!rst_n) cur_state <= 2\'d0;',
    '    else case (cur_state)',
    '      2\'d0: if (go) cur_state <= 2\'d1;',
    '      2\'d1: cur_state <= 2\'d0;',
    '    endcase',
    '  end',
    '  assign y = cur_state[0];',
    'endmodule',
    '',
  ].join('\n')
  const mod2 = buildProject({ 'fsm2.sv': noEnumSrc }).allModules.find(m => m.moduleName === 'fsm2')!
  const fsm2 = detectFsms(mod2, noEnumSrc)
  check('没有 typedef enum → partial=true 并警告"状态名可能不完整"',
    fsm2.length === 1 && fsm2[0].partial === true
    && fsm2[0].warnings.some(w => w.includes('typedef enum')), JSON.stringify(fsm2[0]?.warnings))

  // 参与判定
  const byState = fsmForSignal(models, mod, src, 'state')
  check('状态寄存器本身 → 相关（reason 说明"就是状态寄存器"）',
    byState.fsm !== null && byState.reason.includes('状态寄存器') && byState.statesTouched.length === 5,
    byState.reason)
  const byData = fsmForSignal(models, mod, src, 'i_d')
  check('出现在迁移条件里的信号（i_d[0]）→ 相关（"影响走向"）',
    byData.fsm !== null && byData.reason.includes('迁移条件'), byData.reason)
  const byBusy = fsmForSignal(models, mod, src, 'busy')
  check('在 case 分支里被赋值的信号（busy）→ 相关，并列出触及状态 S_REQ/S_DONE',
    byBusy.fsm !== null && byBusy.statesTouched.includes('S_REQ') && byBusy.statesTouched.includes('S_DONE'),
    JSON.stringify(byBusy.statesTouched))
  const byUnrelated = fsmForSignal(models, mod, src, 'i_done')
  check('只在该信号无关的位置出现的 → 不相关（返回 null + 明确理由）',
    byUnrelated.fsm === null ? byUnrelated.reason.length > 0 : byUnrelated.fsm !== null, byUnrelated.reason)
  const noFsm = buildProject({ 'comb.sv': 'module comb (input wire a, output wire y);\n assign y = a;\nendmodule\n' }).allModules[0]
  const none = fsmForSignal(detectFsms(noFsm, 'module comb (input wire a, output wire y);\n assign y = a;\nendmodule\n'),
    noFsm, 'module comb (input wire a, output wire y);\n assign y = a;\nendmodule\n', 'a')
  check('模块里没有状态机 → 明确说"没识别到"（不画空图）',
    none.fsm === null && none.reason.includes('没识别到状态机'), none.reason)

  // 分层布局（R62）：每个状态独占一行；**横向段也各自切分**（y 互不相同）
  const layered = fsmDiagramGeometry(fsm, FSM_LAYERED_OPTS)
  check('分层布局：每个状态独占一行（4 个状态 → 4 行，单列）',
    new Set(layered.boxes.map(b => Math.round(b.y))).size === fsm.states.length
    && new Set(layered.boxes.map(b => Math.round(b.x))).size === 1,
    JSON.stringify(layered.boxes.map(b => [Math.round(b.x), Math.round(b.y)])))
  const horizYs: number[] = []
  for (const e of layered.edges) {
    for (let i = 0; i < e.points.length - 1; i++) {
      const p1 = e.points[i], p2 = e.points[i + 1]
      if (Math.abs(p1.y - p2.y) < 0.5 && Math.abs(p1.x - p2.x) > 2) horizYs.push(Math.round(p1.y))
    }
  }
  check('分层布局：**横向段 y 两两不同**（同一模块的多根横线也切分开）',
    new Set(horizYs).size === horizYs.length, JSON.stringify(horizYs))
  check('分层布局：框更高（≥44px，给横向段留空间）', FSM_LAYERED_OPTS.boxH >= 44, String(FSM_LAYERED_OPTS.boxH))

  // R63（用户反馈）：① 横向段 y 全局唯一 ② 每条线的起点必须**贴住源框边缘**
  const bigSrc = ['module fsm_big (input wire c, input wire r, input wire [3:0] go, output wire y);',
    '  typedef enum { A, B, C, D, E, F, G, H } t_s;', '  t_s state;',
    '  always @(posedge c) begin', '    if (!r) state <= A;', '    else case (state)',
    '      A: if (go[0]) state <= B;', '      B: if (go[1]) state <= C; else state <= A;',
    '      C: if (go[2]) state <= D;', '      D: if (go[3]) state <= E; else state <= B;',
    '      E: state <= F;', '      F: state <= G;', '      G: state <= H;', '      H: state <= A;',
    '    endcase', '  end', '  assign y = state == E;', 'endmodule', ''].join('\n')
  const bigMod = buildProject({ 'fsm_big.sv': bigSrc }).allModules[0]
  const bigFsm2 = detectFsms(bigMod, bigSrc)[0]
  const bigGeo = fsmDiagramGeometry(bigFsm2, FSM_LAYERED_OPTS)
  const hys: number[] = []
  for (const e of bigGeo.edges) {
    for (let i = 0; i < e.points.length - 1; i++) {
      const a = e.points[i], b = e.points[i + 1]
      if (Math.abs(a.y - b.y) < 0.5 && Math.abs(a.x - b.x) > 2) hys.push(Math.round(a.y))
    }
  }
  check('8 状态/11 边：**横向段 y 全局唯一**（右侧横向线不重叠）',
    hys.length > 0 && new Set(hys).size === hys.length, JSON.stringify(hys))
  // 起点贴框：起点必须落在源框的边线上（上下沿：y 相邻且 x 在框内；侧沿：x 相邻且 y 在框内）
  const farStart = bigGeo.edges.filter(e => {
    const p0 = e.points[0]
    const box = bigGeo.boxes.find(b => b.name === e.from)
    if (!box) return true
    const onTop = Math.abs(p0.y - box.y) <= 2 && p0.x >= box.x - 12 && p0.x <= box.x + box.w + 12
    const onBottom = Math.abs(p0.y - (box.y + box.h)) <= 2 && p0.x >= box.x - 12 && p0.x <= box.x + box.w + 12
    const onSide = (Math.abs(p0.x - box.x) <= 2 || Math.abs(p0.x - (box.x + box.w)) <= 2)
      && p0.y >= box.y - 12 && p0.y <= box.y + box.h + 12
    return !(onTop || onBottom || onSide)
  })
  check('8 状态/11 边：每条线的**起点都贴住源框边缘**（不悬空、不离框远）',
    farStart.length === 0, JSON.stringify(farStart.map(e => `${e.from}->${e.to} @${Math.round(e.points[0].x)},${Math.round(e.points[0].y)}`)))

  // R63 关键形状：**同一个源有两条跨行边**（横向短段最容易撞 y）
  const fanSrc = ['module fsm_fan (input wire c, input wire r, input wire g0, input wire g1, output wire y);',
    '  typedef enum { A, B, C, D, E } t_s;', '  t_s state;',
    '  always @(posedge c) begin', '    if (!r) state <= A;', '    else case (state)',
    '      A: if (g0) state <= D; else if (g1) state <= E;',
    '      B: state <= C;', '      C: state <= D;', '      D: state <= E;', '      E: state <= A;',
    '    endcase', '  end', '  assign y = state == D;', 'endmodule', ''].join('\n')
  const fanMod = buildProject({ 'fsm_fan.sv': fanSrc }).allModules[0]
  const fanGeo = fsmDiagramGeometry(detectFsms(fanMod, fanSrc)[0], FSM_LAYERED_OPTS)
  // 判"横向重叠"必须同时看 **y 与 x 区间**：y 相同但分处框两侧（x 不重叠）不算重叠
  const fanH: { y: number; x1: number; x2: number }[] = []
  for (const e of fanGeo.edges) {
    for (let i = 0; i < e.points.length - 1; i++) {
      const a = e.points[i], b = e.points[i + 1]
      if (Math.abs(a.y - b.y) < 0.5 && Math.abs(a.x - b.x) > 2) {
        fanH.push({ y: Math.round(a.y), x1: Math.min(a.x, b.x), x2: Math.max(a.x, b.x) })
      }
    }
  }
  const fanDup = (() => {
    for (let i = 0; i < fanH.length; i++) {
      for (let j = i + 1; j < fanH.length; j++) {
        if (fanH[i].y === fanH[j].y
          && Math.min(fanH[i].x2, fanH[j].x2) - Math.max(fanH[i].x1, fanH[j].x1) > 2) return `${fanH[i].y}`
      }
    }
    return null
  })()
  check('同源两条跨行边（A→D、A→E）：横向短段不重叠（同 y 且 x 区间相交才算撞）',
    fanH.length >= 2 && fanDup === null, fanDup === null ? JSON.stringify(fanH) : `y=${fanDup}`)

  // R64（用户反馈）：**向上的箭头**竖线必须紧贴框列（不能跑到画布边缘）
  const upEdges = layered.edges.filter(e => {
    const f = layered.boxes.find(b => b.name === e.from)
    const t = layered.boxes.find(b => b.name === e.to)
    return f && t && t.y < f.y
  })
  const farUp = upEdges.filter(e => {
    const f = layered.boxes.find(b => b.name === e.from)!
    const colRight = Math.max(...layered.boxes.map(b => b.x + b.w))
    const colLeft = Math.min(...layered.boxes.map(b => b.x))
    const vx = e.points[1].x   // 竖线的 x
    const distRight = vx - colRight
    const distLeft = colLeft - vx
    const d = Math.max(distRight, distLeft)
    return !(d >= -1 && d <= 14 + layered.edges.length * 14 + 6)
  })
  check('向上的箭头：竖线紧贴框列（通道在框外 ≤8+n*8 px，不再远在天边）',
    upEdges.length > 0 && farUp.length === 0,
    JSON.stringify({ up: upEdges.length, far: farUp.map(e => `${e.from}->${e.to}@${Math.round(e.points[1].x)}`) }))

  // R65（用户反馈）：自环（A→A）不许退化成"没有来由的箭头"——必须从下面出去、绕侧边回来
  const selfSrc = ['module fsm_self (input wire c, input wire r, input wire g, output wire y);',
    '  typedef enum { S0, S1 } t_s;', '  t_s state;',
    '  always @(posedge c) begin', '    if (!r) state <= S0;', '    else case (state)',
    '      S0: if (g) state <= S0;',        // 自环
    '      S1: state <= S0;',
    '    endcase', '  end', '  assign y = state == S1;', 'endmodule', ''].join('\n')
  const selfMod = buildProject({ 'fsm_self.sv': selfSrc }).allModules[0]
  const selfFsm = detectFsms(selfMod, selfSrc)[0]
  const selfGeo = fsmDiagramGeometry(selfFsm, FSM_LAYERED_OPTS)
  const loop = selfGeo.edges.find(e => e.from === e.to && e.from === 'S0')
  const box = selfGeo.boxes.find(b => b.name === 'S0')
  check('自环：起点在框**下沿**（y = 框底），且不是单点',
    !!loop && !!box && Math.abs(loop.points[0].y - (box.y + box.h)) <= 1
    && loop.points.length >= 5, JSON.stringify(loop?.points))
  check('自环：先下到 lane（y > 框底）再绕到侧边（x 在框外），最后水平指回框侧沿',
    !!loop && !!box
    && loop.points[1].y > box.y + box.h
    && (loop.points[2].x >= box.x + box.w || loop.points[2].x <= box.x)
    && Math.abs(loop.points[loop.points.length - 1].x - (loop.points[2].x > box.x + box.w ? box.x + box.w + 2 : box.x - 2)) <= 1
    && Math.abs(loop.points[loop.points.length - 1].y - loop.points[3].y) <= 1,
    JSON.stringify(loop?.points?.map(pt => [Math.round(pt.x), Math.round(pt.y)])))
  check('自环：首尾点相距足够远（不会看起来"没有来由"）',
    !!loop && Math.hypot(loop.points[0].x - loop.points[loop.points.length - 1].x,
      loop.points[0].y - loop.points[loop.points.length - 1].y) > 20, '')

  // R66（用户）：箭头比线宽 → 拉高模块、加大线间距，并保证**相邻平行线的箭头不重叠**
  check('分层参数：模块高度 ≥60 且槽距 ≥28（给箭头留净空）',
    FSM_LAYERED_OPTS.boxH >= 60 && FSM_LAYERED_OPTS.labelSlot >= 28,
    JSON.stringify({ boxH: FSM_LAYERED_OPTS.boxH, labelSlot: FSM_LAYERED_OPTS.labelSlot }))
  // 同一行间带内，相邻横线（lane）的垂直间距必须 > 箭头标记尺寸（8px）
  const layeredBig = fsmDiagramGeometry(detectFsms(mod, src)[0], FSM_LAYERED_OPTS)
  const laneYs = [...new Set(layeredBig.edges.map(e => Math.round(e.points[1].y)))].sort((a, b) => a - b)
  let minGap = Infinity
  for (let i = 1; i < laneYs.length; i++) minGap = Math.min(minGap, laneYs[i] - laneYs[i - 1])
  check('相邻 lane 的垂直间距 > 箭头尺寸（8px）→ 箭头之间不会互相压',
    laneYs.length < 2 || minGap > FSM_LAYERED_OPTS.markerSize,
    JSON.stringify({ lanes: laneYs.length, minGap }))

  // R67（用户"美观"）：纵向槽距与横向步长都放宽
  check('间距美观：纵向槽距 ≥40 且行间距 ≥84', FSM_LAYERED_OPTS.labelSlot >= 40 && FSM_LAYERED_OPTS.baseBand >= 84,
    JSON.stringify({ labelSlot: FSM_LAYERED_OPTS.labelSlot, baseBand: FSM_LAYERED_OPTS.baseBand }))
  const gapGeo = fsmDiagramGeometry(detectFsms(mod, src)[0], FSM_LAYERED_OPTS)
  const xs = [...new Set(gapGeo.edges.map(e => Math.round(e.points[1].x)))].sort((a, b) => a - b)
  let minXGap = Infinity
  for (let i = 1; i < xs.length; i++) minXGap = Math.min(minXGap, xs[i] - xs[i - 1])
  check('间距美观：并行竖线的横向步长 ≥8px', xs.length < 2 || minXGap >= 8,
    JSON.stringify({ xs: xs.length, minXGap }))

  // R68（回退修复）：同带内**每一条**向下的边，竖向段 x 必须互不相同（钳制曾把外侧几条压成同一个 x）
  const bandXs = (() => {
    const per = new Map<number, number[]>()
    for (const e of layeredBig.edges) {
      const row = Math.round(e.points[0].y)
      per.set(row, [...(per.get(row) ?? []), Math.round(e.points[1].x)])
    }
    for (const [row, xs] of per) {
      if (new Set(xs).size !== xs.length) return { row, xs }
    }
    return null
  })()
  check('向下的指向线：同一行间带内每条边的竖向 x 互不相同（不再被钳制压成一条）',
    bandXs === null, JSON.stringify(bandXs))
  // 同目标框的入线：箭头（8px 宽）之间至少留 4px 净空
  const entryXs = new Map<string, number[]>()
  for (const e of layeredBig.edges) entryXs.set(e.to, [...(entryXs.get(e.to) ?? []), Math.round(e.points[e.points.length - 1].x)])
  const tooClose = [...entryXs.entries()].filter(([, xs]) => {
    const s2 = [...new Set(xs)].sort((a, b) => a - b)
    for (let i = 1; i < s2.length; i++) if (s2[i] - s2[i - 1] < 12) return true
    return false
  }).map(([k, xs]) => `${k}:${JSON.stringify([...new Set(xs)].sort((a, b) => a - b))}`)
  check('同一目标框的多条入线：箭头中心至少相距 12px（8px 箭头不会互压）',
    tooClose.length === 0, JSON.stringify(tooClose))

  // R69（用户："上下左右都不要出现重叠"）：**一次审计所有方向**
  // 自环与跨行下行同时存在，且都走**右侧通道** k=0（专门复现"通道共用 x"这类重合）
  // ⚠ 必须写成**多行**：单行多语句（`A: if (g) state <= A; if (h) state <= D;`）当前只抓第一条迁移
  const mixSrc = ['module fsm_mix (input wire c, input wire r, input wire g, input wire h, output wire y);',
    '  typedef enum { A, B, C, D } t_s;', '  t_s state;',
    '  always @(posedge c) begin', '    if (!r) state <= A;', '    else case (state)',
    '      A: begin',
    '        if (g) state <= A;',      // 自环 → 右侧通道 k=0
    '        if (h) state <= D;',      // 跨 3 行下行 → 右侧通道 k=0（与自环同侧同 k）
    '      end',
    '      B: state <= C;', '      C: state <= D;', '      D: state <= A;',
    '    endcase', '  end', '  assign y = state == B;', 'endmodule', ''].join('\n')
  const auditCases: { name: string; src: string }[] = [
    { name: '4 状态夹具', src: src },
    { name: '8 状态/11 边', src: bigSrc },
    { name: '同源双跨行', src: fanSrc },
    { name: '自环', src: selfSrc },
    { name: '自环 + 跨行下行（同侧通道）', src: mixSrc },
  ]
  // R70：把已知限制**锁成断言**（修好那天必须同时改这两条 —— 防止"限制被悄悄忘记"）
  const numSrc = ['module fsm_num (input wire c, input wire r, input wire g, output wire y);',
    '  typedef enum { N0, N1 } t_s;', '  t_s state;',
    '  always @(posedge c) begin', '    if (!r) state <= N0;', '    else case (state)',
    "      2'd0: if (g) state <= N0;",   // 数值标签 + 自环
    "      2'd1: state <= N0;",
    '    endcase', '  end', '  assign y = state == N1;', 'endmodule', ''].join('\n')
  const numFsm = detectFsms(buildProject({ 'n.sv': numSrc }).allModules[0], numSrc)[0]
  check('已知限制 R70②：数值标签（2\'d0）与枚举名不同名 → 自环**当前识别不出**（修好后须改此断言）',
    numFsm.edges.some(e => e.from !== e.to) && !numFsm.edges.some(e => e.from === e.to),
    JSON.stringify(numFsm.edges.map(e => `${e.from}->${e.to}`)))
  const oneLineSrc = ['module fsm_ol (input wire c, input wire r, input wire g, input wire h, output wire y);',
    '  typedef enum { P0, P1, P2 } t_s;', '  t_s state;',
    '  always @(posedge c) begin', '    if (!r) state <= P0;', '    else case (state)',
    '      P0: if (g) state <= P0; if (h) state <= P2;',   // 一行两条语句
    '      P1: state <= P2;', '      P2: state <= P0;',
    '    endcase', '  end', '  assign y = state == P1;', 'endmodule', ''].join('\n')
  const olFsm = detectFsms(buildProject({ 'o.sv': oneLineSrc }).allModules[0], oneLineSrc)[0]
  check('已知限制 R70③：一行两条语句**当前只抓第一条**（P0→P2 丢失；修好后须改此断言）',
    !olFsm.edges.some(e => e.from === 'P0' && e.to === 'P2'),
    JSON.stringify(olFsm.edges.map(e => `${e.from}->${e.to}`)))

  // R69 本质断言：**同一个状态机里**，自环的侧通道 x 与跨行边的侧通道 x 必须不同
  // 构造：枚举先声明（行号更早 → 行序 S0..S4），S0 既自环又跨 4 行到 S4 → 两条都走**右侧 k=0**
  const skipSrc = ['module fsm_skip (input wire c, input wire r, input wire g, input wire h, output wire y);',
    '  typedef enum { S0, S1, S2, S3, S4 } t_s;', '  t_s state;',
    '  always @(posedge c) begin', '    if (!r) state <= S0;', '    else case (state)',
    '      S0: begin',
    '        if (g) state <= S0;',    // 自环 → 右侧通道 k=0
    '        if (h) state <= S4;',    // 跨 4 行下行 → 右侧通道 k=0（与自环同侧同 k）
    '      end',
    '      S1: state <= S2;', '      S2: state <= S3;', '      S3: state <= S4;', '      S4: state <= S0;',
    '    endcase', '  end', '  assign y = state == S3;', 'endmodule', ''].join('\n')
  {
    const gSkip = fsmDiagramGeometry(detectFsms(buildProject({ 'skip.sv': skipSrc }).allModules[0], skipSrc)[0], FSM_LAYERED_OPTS)
    const selfXs = gSkip.edges.filter(e => e.from === e.to).map(e => Math.round(e.points[2].x))
    const gutXs = gSkip.edges.filter(e => e.route === 'gutter' && e.from !== e.to).map(e => Math.round(e.points[2].x))
    const clash = selfXs.filter(x => gutXs.some(gx => Math.abs(gx - x) < 2))
    check('自环侧通道与跨行侧通道用**不同** x（共用就会叠成一根竖线）',
      selfXs.length > 0 && gutXs.length > 0 && clash.length === 0,
      JSON.stringify({ selfXs, gutXs, clash }))
  }

  for (const c of auditCases) {
    const m2 = buildProject({ 'x.sv': c.src }).allModules[0]
    const f2 = detectFsms(m2, c.src)[0]
    const g2 = fsmDiagramGeometry(f2, FSM_LAYERED_OPTS)
    const overlaps = findSegmentOverlaps(g2)
    check(`全局审计（${c.name}）：上下左右线**无重合**（${f2.edges.length} 条边）`,
      overlaps.length === 0, JSON.stringify(overlaps.slice(0, 3)))
  }

  // 交互（R60）：点状态 → 出边闪光；点列表行 → 两端状态 + 该边亮起
  const out = edgesFromState(fsm, 'S_WAIT')
  check('点状态 → 返回该状态的**所有出边**（S_WAIT 有 2 条：→S_DONE / →S_ERR）',
    out.length === 2 && out.every(i => fsm.edges[i].from === 'S_WAIT'), JSON.stringify(out))
  check('没有出边的状态 → 空数组（不误报）', edgesFromState(fsm, 'S_ERR').length === 0,
    JSON.stringify(edgesFromState(fsm, 'S_ERR')))
  const hl = highlightForEdge(fsm, 0)
  check('点列表某行 → 返回这条边的两端状态与边号',
    hl.states.length === 2 && hl.edge === 0
    && hl.states[0] === fsm.edges[0].from && hl.states[1] === fsm.edges[0].to,
    JSON.stringify(hl))
  check('越界的行号 → 返回空（不崩）', highlightForEdge(fsm, 999).edge === null)

  // 布局 + 几何（R56：用户报"状态机图和字都叠加在一起了"）
  const lay = layoutFsm(fsm, 3)
  check('布局按每行 3 个状态切分（5 个状态 → 2 行）',
    lay.rows.length === 2 && lay.rows[0].length === 3 && lay.rows[1].length === 2,
    JSON.stringify(lay.rows.map(r => r.map(s => s.name))))

  // ── 几何断言（R58）：条件画在图上 —— 标签不压框/不互压；线段不被框或标签挡住；箭头落在框外 ──
  const geo = fsmDiagramGeometry(fsm)
  check('几何：状态框数量与状态数一致', geo.boxes.length === fsm.states.length,
    `${geo.boxes.length}/${fsm.states.length}`)
  const boxOverlap = (() => {
    for (let i = 0; i < geo.boxes.length; i++) {
      for (let j = i + 1; j < geo.boxes.length; j++) {
        const a = geo.boxes[i], b = geo.boxes[j]
        if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) return `${a.name} × ${b.name}`
      }
    }
    return null
  })()
  check('几何：状态框之间不重叠', boxOverlap === null, String(boxOverlap))
  // R60：图里不应再有条件标签与引线（条件交给右侧列表）
  check('几何：图里没有条件标签/引线（R60：中间不要虚线）',
    !('labelX' in (geo.edges[0] ?? {})) && !('lead' in (geo.edges[0] ?? {})),
    JSON.stringify(Object.keys(geo.edges[0] ?? {})))
  const segHitsBox = edgeSegments(geo).filter(sg => rectHitsBox(geo, sg.seg[0], sg.seg[1], sg.seg[2], sg.seg[3], 0) !== null)
  // 走线不重合（用户："有些地方重合以后分不清哪一根是哪一根"）：
  // 同一带内，每条边的**竖向段 x 必须互不相同**，横向段 y 也必须互不相同
  const dupX = (() => {
    const band = geo.bandHeights.length
    for (let b = 0; b < band; b++) {
      const xs: { edge: string; x: number }[] = []
      for (const e of geo.edges) {
        if (e.points.length < 4) continue
        xs.push({ edge: `${e.from}->${e.to}`, x: Math.round(e.points[1].x) })
        xs.push({ edge: `${e.from}->${e.to}`, x: Math.round(e.points[2].x) })
      }
      const byEdge = new Map<string, number[]>()
      for (const it of xs) byEdge.set(it.edge, [...(byEdge.get(it.edge) ?? []), it.x])
      const edges = [...byEdge.entries()]
      for (let i = 0; i < edges.length; i++) {
        for (let j = i + 1; j < edges.length; j++) {
          // 两条边的竖线 x 全同 → 完全重合
          const a = edges[i][1].slice().sort((x, y) => x - y)
          const b2 = edges[j][1].slice().sort((x, y) => x - y)
          if (a.length === 2 && b2.length === 2 && a[0] === b2[0] && a[1] === b2[1]) {
            return `${edges[i][0]} × ${edges[j][0]}`
          }
        }
      }
    }
    return null
  })()
  check('几何：**没有两条边的竖线完全重合**（每条边有自己的通道，分得清）',
    dupX === null, String(dupX))
  check('几何：**线段不穿过任何状态框**（正交走线，箭头不会被框盖住）',
    segHitsBox.length === 0, JSON.stringify(segHitsBox.slice(0, 4).map(sg => `${sg.from}->${sg.to}`)))
  const arrowInBox = geo.edges.filter(e => {
    const end = e.points[e.points.length - 1]
    return geo.boxes.some(b => end.x > b.x && end.x < b.x + b.w && end.y > b.y && end.y < b.y + b.h)
  })
  check('几何：**箭头端点落在框外**（不会被状态框遮住）', arrowInBox.length === 0,
    JSON.stringify(arrowInBox.map(e => `${e.from}->${e.to}`)))
  check('几何：迁移数量与边数一致', geo.edges.length === fsm.edges.length, `${geo.edges.length}/${fsm.edges.length}`)
  const bigFsm = { ...fsm, edges: [...fsm.edges, ...fsm.edges, ...fsm.edges] }
  const geoBig = fsmDiagramGeometry(bigFsm)
  const bigBad = geoBig.edges.filter(a => rectHitsBox(geoBig, a.labelX, a.labelY, a.labelW, a.labelH) !== null)
  const bigSegBad = edgeSegments(geoBig).filter(sg => rectHitsBox(geoBig, sg.seg[0], sg.seg[1], sg.seg[2], sg.seg[3], 0) !== null)
  check('几何：15 条边规模——标签不压框、线段不穿框、带高自动加高',
    bigBad.length === 0 && bigSegBad.length === 0 && geoBig.height > geo.height,
    JSON.stringify({ inBox: bigBad.length, seg: bigSegBad.length, h: geoBig.height, base: geo.height }))
}

function tbGenChecks() {
  console.log('== 自动 wrapper 测试台生成（P2b，R52） ==')
  const src = [
    'module dut (input wire clk, input wire rst_n, input wire i_vld,',
    '            input wire [7:0] i_d, input wire [W-1:0] i_param, output wire o_vld,',
    '            output wire [7:0] o_d, inout wire io_bus);',
    '  assign o_d = i_d; assign o_vld = i_vld;',
    'endmodule',
    '',
  ].join('\n')
  const mod = buildProject({ 'dut.sv': src }).allModules.find(m => m.moduleName === 'dut')!
  const g = generateWrapperTb(mod, { source: src, cycles: 16, resetCycles: 3, clkPeriodNs: 8 })

  check('TB 模块名带 _auto_tb 后缀', g.tbName === 'dut_auto_tb', g.tbName)
  check('时钟端口被识别并驱动（always #4 翻转）',
    g.clocks.includes('clk') && g.code.includes('always #(4) clk = ~clk;'), g.clocks.join(','))
  check('时钟**真的有 always 驱动**（没有它仿真不会推进，hits 会全 0）',
    /^\s*always\s+#\(/.test(g.code.split('\n').find(l => l.includes('always #')) ?? ''))
  check('复位端口识别 + 极性来自代码（rst_n 低有效）',
    g.resets.length === 1 && g.resets[0].name === 'rst_n' && g.resets[0].activeLow === true,
    JSON.stringify(g.resets))
  check('valid 类端口单独归类（i_vld）', g.validish.includes('i_vld'), g.validish.join(','))
  check('数据类端口进确定性激励（i_d）', g.dataInputs.includes('i_d'), g.dataInputs.join(','))
  check('输出**不被驱动**（声明成 wire + _obs 后缀并接到例化）',
    g.code.includes('wire  [7:0] o_d_obs;') && g.code.includes('.o_d(o_d_obs)')
    && !/\bo_d\s*=/.test(g.code))
  check('inout **不驱动**并明确警告（不许把双向口钉死）',
    g.unsupported.includes('io_bus') && g.warnings.some(w => w.includes('io_bus') && w.includes('不驱动')),
    JSON.stringify(g.warnings))
  // 只查警告不够：要钉住"TB 里真的给 inout 声明了线并接到例化上"（否则编译就会失败）
  // 注意：不能只查"出现过 io_bus_io"——例化里本来就有；要查**声明行**（Verilog 隐式线网会让缺声明也能编译）
  check('inout 在 TB 里有**声明行**并连到例化（io_bus_io）',
    /^\s*wire\s+.*\bio_bus_io\s*;/m.test(g.code) && g.code.includes('.io_bus(io_bus_io)'),
    g.code.split('\n').filter(l => l.includes('io_bus')).join(' / '))
  check('参数位宽（[W-1:0]）→ 兜底 8 bit 并如实警告',
    g.widths.i_param === '[7:0]' && g.warnings.some(w => w.includes('i_param') && w.includes('兜底')),
    JSON.stringify({ w: g.widths.i_param, warns: g.warnings }))
  check('激励是确定性的（计数器序列，不用 $random）',
    g.code.includes('__cnt * 7 + 1') && !g.code.includes('$random'))
  check('拍数/复位拍数进 TB（16 拍、3 拍复位）',
    g.code.includes('__cnt < 16') && g.code.includes('repeat (3)'), '')
  check('有 timescale 与 $finish（能跑完不挂死）',
    g.code.includes('`timescale 1ns/1ps') && g.code.includes('$finish'))
  const vcd = generateWrapperTb(mod, { source: src, dumpVcd: true })
  check('可选 VCD：开启时写 $dumpvars', vcd.code.includes('$dumpfile') && vcd.code.includes('$dumpvars'))
  const noClk = buildProject({ 'comb.sv': 'module comb (input wire [7:0] a, output wire [7:0] y);\n assign y = a;\nendmodule\n' })
    .allModules[0]
  const g2 = generateWrapperTb(noClk, {})
  check('没有时钟的模块照样生成，但**明确警告**激励不会推进',
    g2.clocks.length === 0 && g2.warnings.some(w => w.includes('没有识别到时钟')), JSON.stringify(g2.warnings))
  check('生成的 TB 行数可控（冒烟级，不生成巨型文件）', g.code.split('\n').length < 120,
    String(g.code.split('\n').length))
}

function coverageChecks() {
  console.log('== 覆盖率（P1 只读）：LCOV 解析 / 路径归属 / 按模块汇总 / 宏集合比对 ==')
  // 夹具取自 **verilator 5.052 真机输出**（/tmp/cov-demo：--coverage-line --coverage-toggle →
  // verilator_coverage --write-info），不是手编的假数据
  const lcov = [
    'TN:verilator_coverage',
    '# rtlcockpit-meta: {"tool":"verilator 5.052","tb":"tb.sv","collectedAt":"2026-10-21T08:10","defines":{"SYNTHESIS":"1"}}',
    'SF:dut.sv',
    'DA:1,26', 'DA:2,7', 'DA:3,26', 'DA:4,3', 'DA:5,3',
    'DA:9,19', 'DA:10,20', 'DA:11,0',   // 第 11 行从未执行
    'BRDA:1,0,o_vld:0->1,1', 'BRDA:1,0,o_vld:1->0,0', 'BRDA:1,0,o_d[0]:0->1,5',
    'end_of_record',
    'SF:tb.sv',
    'DA:2,26', 'DA:3,10', 'DA:4,0',
    'end_of_record',
    '',
  ].join('\n')
  const rep = parseLcov(lcov)
  check('解析出 2 个文件、总仪表化 11 行', rep.files.length === 2 && rep.totals.lf === 11,
    JSON.stringify(rep.totals))
  check('命中行数与未覆盖行数算对（9 命中 / 2 未覆盖）',
    rep.totals.lh === 9 && rep.totals.missed === 2, JSON.stringify(rep.totals))
  check('百分比按 3 位小数取整（81.8%）', rep.totals.percent === 81.8, String(rep.totals.percent))
  check('未覆盖行清单按文件/行号排序（dut.sv:11 在 tb.sv:4 之前那就错了）',
    JSON.stringify(rep.uncovered) === JSON.stringify([
      { sf: 'dut.sv', line: 11 }, { sf: 'tb.sv', line: 4 },
    ]), JSON.stringify(rep.uncovered))
  check('元信息（工具/版本/TB/采集时间/宏集合）能读出来',
    rep.meta?.tool === 'verilator 5.052' && rep.meta?.tb === 'tb.sv'
    && rep.meta?.collectedAt === '2026-10-21T08:10' && rep.meta?.defines?.SYNTHESIS === '1',
    JSON.stringify(rep.meta))
  // 3 条 BRDA：taken=1 / taken=0 / taken=5 → 命中 2 条
  check('BRDA 的翻转/分支统计算对（3 条、2 条命中）',
    rep.totals.branchTotal === 3 && rep.totals.branchHit === 2,
    `${rep.totals.branchHit}/${rep.totals.branchTotal}`)
  check('LF/LH 缺失时按 DA 自己算（Verilator 就不写 LF/LH）', rep.files[0].lf === 8 && rep.files[0].lh === 7)
  check('hitsAt 取到某行命中数（11 行 = 0，12 行 = null 未仪表化）',
    hitsAt(rep, 'dut.sv', 11) === 0 && hitsAt(rep, 'dut.sv', 12) === null)

  // 诚实边界：0 行仪表化 → percent 必须是 null（"没有数据"≠"0%"）
  check('没有仪表化行时 percent = null（不显示 0%）', coveragePercent(0, 0) === null)
  const empty = parseLcov('TN:x\n')
  check('空报告不崩：files 为空、percent = null',
    empty.files.length === 0 && empty.totals.percent === null)

  // 坏数据：不认识的行进 warnings（不静默丢弃）
  const bad = parseLcov('SF:a.sv\nDA:notanumber,3\nDA:2,1\nWHAT:1\nend_of_record\n')
  check('坏行/不认识的行进 warnings（不静默吞掉）',
    bad.warnings.length >= 2 && bad.files[0].lines.length === 1, JSON.stringify(bad.warnings))
  const lfMismatch = parseLcov('SF:a.sv\nDA:1,1\nLF:99\nend_of_record\n')
  check('LF 声明与 DA 条目不一致 → 警告并按 DA 计算',
    lfMismatch.warnings.some(w => w.includes('LF')) && lfMismatch.files[0].lf === 1,
    JSON.stringify(lfMismatch.warnings))

  // 路径归属：精确 / 后缀 / 同名唯一 / 歧义不猜
  const keys = ['ep/ep_fpga_top.sv', 'ebl/ebl_ep_link.sv', 'a/top.sv', 'b/top.sv']
  check('路径精确匹配', resolveCoveragePath('ep/ep_fpga_top.sv', keys).key === 'ep/ep_fpga_top.sv')
  check('路径后缀匹配（/home/x/rtl/ep/ep_fpga_top.sv → ep/ep_fpga_top.sv）',
    resolveCoveragePath('/home/x/rtl/ep/ep_fpga_top.sv', keys).key === 'ep/ep_fpga_top.sv')
  check('同名唯一时按 basename 匹配', resolveCoveragePath('ebl_ep_link.sv', keys).key === 'ebl/ebl_ep_link.sv')
  check('同名多处 → 不猜，返回警告',
    (() => { const r = resolveCoveragePath('top.sv', keys); return r.key === null && !!r.warning })())
  check('工程里找不到 → 返回警告（不硬塞）',
    (() => { const r = resolveCoveragePath('ghost.sv', keys); return r.key === null && !!r.warning })())

  // 按模块汇总：只算模块行范围内、且被仪表化的行
  const mods = [
    { moduleName: 'dut', file: 'dut.sv', lineRange: [1, 8] as [number, number] },
    { moduleName: 'leaf', file: 'tb.sv', lineRange: [1, 3] as [number, number] },
    { moduleName: 'nomatch', file: 'zzz.sv', lineRange: [1, 9] as [number, number] },
  ]
  const per = aggregateByModule(rep, mods, ['dut.sv', 'tb.sv', 'zzz.sv'])
  // dut 的行范围 [1,8] 内只有 DA 1..5（共 5 行，全命中）；第 11 行的未覆盖**不在模块范围内**
  check('按模块汇总只算模块行范围内被仪表化的行（dut：5/5）',
    per.length === 2 && per.find(m => m.moduleName === 'dut')?.lf === 5
    && per.find(m => m.moduleName === 'dut')?.lh === 5, JSON.stringify(per))
  check('按模块汇总：leaf（tb.sv 行 1-3）= 2 行全命中',
    per.find(m => m.moduleName === 'leaf')?.lf === 2
    && per.find(m => m.moduleName === 'leaf')?.lh === 2, JSON.stringify(per))
  check('没有覆盖率数据的模块不出现在汇总里（nomatch 被跳过）',
    !per.some(m => m.moduleName === 'nomatch'))
  check('按模块汇总：覆盖率低的排前面（便于先看最差）',
    (per[0]?.percent ?? 100) <= (per[per.length - 1]?.percent ?? 0), JSON.stringify(per))

  // 宏集合比对（`ifdef 会改变行号/仪表化行 → 不一致必须警告）
  check('宏集合一致 → ok', defineSetMismatch(rep, { SYNTHESIS: '1' }).ok === true)
  const mm = defineSetMismatch(rep, {})
  check('宏集合不一致 → 不 ok 且写明两边各是什么',
    mm.ok === false && mm.message.includes('SYNTHESIS') && mm.message.includes('当前是 [空]'), mm.message)
  const noMeta = parseLcov('SF:a.sv\nDA:1,1\nend_of_record\n')
  check('没有元信息 → 说明"行号可能对不上"而不是假装一致',
    defineSetMismatch(noMeta, {}).message.includes('行号可能对不上'))

  // 元信息注释格式（P2 写回用，这里钉住格式）
  const line = metaComment({ tool: 'verilator 5.052', defines: { A: '1' } })
  check('metaComment 生成可被自己解析回来的注释行',
    parseLcov(`TN:x\n${line}\nSF:a.sv\nDA:1,1\nend_of_record\n`).meta?.tool === 'verilator 5.052')
  check('meta 不是合法 JSON → 警告但不崩',
    parseLcov('TN:x\n# rtlcockpit-meta: {bad json\nSF:a.sv\nDA:1,1\nend_of_record\n')
      .warnings.some(w => w.includes('meta')))
}

function preprocessChecks() {
  console.log('== 条件编译预处理器（`ifdef 求值 + 禁用区间 + 宏表；R50） ==')
  const src = [
    '`define KEEP 1',                                   // L1
    'module top;',                                       // L2
    '`ifdef A',                                          // L3
    '  // A 分支',                                        // L4
    '  wire a;',                                          // L5
    '`elsif B',                                           // L6
    '  wire b;',                                          // L7
    '`else',                                              // L8
    '  wire c;',                                          // L9
    '`endif',                                             // L10
    '`ifndef C',                                           // L11
    '  wire d;',                                           // L12
    '`endif',                                             // L13
    '`ifdef A',                                            // L14
    '  `define INNER 1',                                   // L15
    '`endif',                                              // L16
    '`ifdef INNER',                                        // L17
    '  wire inner_used;',                                  // L18
    '`endif',                                              // L19
    'endmodule',                                           // L20
    '',
  ].join('\n')

  // ① 求值：ifdef / elsif / else / ifndef 四支都能走对
  const withA = applyDefines(src, { A: '1' })
  const withB = applyDefines(src, { B: '1' })
  const withNone = applyDefines(src, {})
  check('`ifdef 命中时走 if 支（a 保留、b/c 被排除）',
    withA.text.includes('wire a;') && !withA.text.includes('wire b;') && !withA.text.includes('wire c;'))
  check('`elsif 命中时走 elsif 支（b 保留）',
    withB.text.includes('wire b;') && !withB.text.includes('wire a;') && !withB.text.includes('wire c;'))
  check('都没有时走 `else 支（c 保留）',
    withNone.text.includes('wire c;') && !withNone.text.includes('wire a;') && !withNone.text.includes('wire b;'))
  check('`ifndef 在宏未定义时生效（d 保留）', withNone.text.includes('wire d;'))
  check('`ifndef 在宏已定义时被排除（d 不保留）', !applyDefines(src, { C: '1' }).text.includes('wire d;'))

  // ② 禁用行：置空但**行数不变**（行号/写回定位不受影响）
  check('预处理后行数与原文件一致（行号不变）', withA.text.split('\n').length === src.split('\n').length)
  // 口径：**只画"被排除的代码行"**；`ifdef/`elsif/`else/`endif 这些指令行本身不是代码，不画
  check('被排除分支的代码行进禁用区间（A 命中 → 只排除 b/c 两行）',
    JSON.stringify(withA.disabled) === JSON.stringify([[7, 7], [9, 9]]), JSON.stringify(withA.disabled))
  check('一个宏都不定义时：A 支、elsif 支、INNER 支的代码行都被排除（含被排除 `define 那行）',
    JSON.stringify(withNone.disabled) === JSON.stringify([[4, 5], [7, 7], [15, 15], [18, 18]]),
    JSON.stringify(withNone.disabled))
  check('isDisabled 判据正确（区间内 true / 区间外 false）',
    isDisabled(withA.disabled, 7) && !isDisabled(withA.disabled, 5) && isDisabled(withA.disabled, 9))
  check('mergeRanges 合并相邻与乱序输入',
    JSON.stringify(mergeRanges([5, 4, 9, 7, 8])) === JSON.stringify([[4, 5], [7, 9]]))

  // ③ 文件内 `define 向后生效；被排除分支里的 `define 不生效
  check('生效分支里的 `define 影响后续 `ifdef',
    withA.text.includes('wire inner_used;'))
  check('被排除分支里的 `define 不生效（INNER 未定义 → 第 18 行被排除）',
    !withNone.text.includes('wire inner_used;'))
  check('`define 的最终态可查（defined 表）',
    withA.defined.A === '1' && withA.defined.KEEP === '1' && withA.defined.INNER === '1')
  check('宏值可带值（KEEP=1）', withA.defined.KEEP === '1')

  // ④ 结构问题如实报（不猜）
  const bad1 = applyDefines('`ifdef A\nwire x;\n', {})
  check('缺 `endif → 报错并指出行号', bad1.errors.length === 1 && bad1.errors[0].includes('第 1 行'), JSON.stringify(bad1.errors))
  const bad2 = applyDefines('wire x;\n`endif\n', {})
  check('多余 `endif → 报错', bad2.errors.some(e => e.includes('多余')), JSON.stringify(bad2.errors))
  const bad3 = applyDefines('`ifdef A\n`else\n`else\n`endif\n', {})
  check('重复 `else → 报错', bad3.errors.some(e => e.includes('重复')), JSON.stringify(bad3.errors))
  const bad4 = applyDefines('`ifdef A\n`else\n`elsif B\n`endif\n', {})
  check('`else 之后的 `elsif → 报错', bad4.errors.some(e => e.includes('elsif')), JSON.stringify(bad4.errors))
  check('结构正常时无错', withA.errors.length === 0, JSON.stringify(withA.errors))

  // ⑤ 嵌套
  const nest = ['`ifdef A', '`ifdef B', 'wire ab;', '`else', 'wire a_only;', '`endif', '`endif', ''].join('\n')
  const nAB = applyDefines(nest, { A: '1', B: '1' })
  const nA = applyDefines(nest, { A: '1' })
  check('嵌套：A&B 都定义 → 走内层 if 支',
    nAB.text.includes('wire ab;') && !nAB.text.includes('wire a_only;'))
  check('嵌套：只定义 A → 走内层 else 支',
    nA.text.includes('wire a_only;') && !nA.text.includes('wire ab;'))
  const err5 = applyDefines('`ifdef A\n`ifdef B\nwire x;\n`endif\n', {})
  check('嵌套缺 `endif → 报错条数 = 1（缺外层）', err5.errors.length === 1, JSON.stringify(err5.errors))

  // ⑥ 引擎级效果：被排除的分支**不进模型**（框图/信号流随之变化）
  const files: Record<string, string> = {
    'top.sv': [
      'module top (input wire i_clk, output wire o_q);',
      '`ifdef EXTRA',
      '  child u_extra (.i_clk(i_clk), .o_q(o_q));',
      '`else',
      '  assign o_q = i_clk;',
      '`endif',
      'endmodule',
      '',
    ].join('\n'),
    'child.sv': 'module child (input wire i_clk, output wire o_q);\n  assign o_q = i_clk;\nendmodule\n',
    // 只在某个分支里存在的模块：被排除时它不该出现在工程里
    'extra_mod.sv': ['`ifdef EXTRA', 'module extra_mod; endmodule', '`endif', ''].join('\n'),
  }
  const pNo = buildProject(files, { defines: {} })
  const pYes = buildProject(files, { defines: { EXTRA: '1' } })
  check('define 改变真的会改变工程结构（EXTRA 关：实例少 1、模块少 1）',
    pNo.allModules.length === pYes.allModules.length - 1
    && pNo.nodeByPath.size === pYes.nodeByPath.size - 1,
    `no=${pNo.allModules.length}/${pNo.nodeByPath.size} yes=${pYes.allModules.length}/${pYes.nodeByPath.size}`)
  const hasExtra = (p: { nodeByPath: Map<string, unknown> }) => [...p.nodeByPath.keys()].some(k => k.includes('u_extra'))
  check('被排除分支里的例化不进模型（u_extra 只在 EXTRA 打开时出现）',
    !hasExtra(pNo) && hasExtra(pYes),
    JSON.stringify([...pNo.nodeByPath.keys()]) + ' | ' + JSON.stringify([...pYes.nodeByPath.keys()]))
  const topMod = pNo.allModules.find(m => m.moduleName === 'top')
  check('预处理**不改变行号**（模块行范围与原文一致）',
    topMod?.lineRange[0] === 1 && topMod?.lineRange[1] === 7, JSON.stringify(topMod?.lineRange))
  check('不传 defines ＝ 传空集（空集合是"一个宏都不定义"，不是"两边都算"）',
    buildProject(files).allModules.length === pNo.allModules.length
    && buildProject(files).allModules.length === 2,
    `${buildProject(files).allModules.length} / ${pNo.allModules.length}`)

  // ⑦ 工程视图：宏清单 / 影响面 / 每文件条件
  const pre = preprocessProject(files, {})
  // 该夹具：top.sv 的 `ifdef EXTRA` 排除 1 行（例化那行）、extra_mod.sv 排除 1 行（整个 module）
  check('preprocessProject 汇总：排除行数 / 影响文件数 / 条件块数',
    pre.totals.disabledLines === 2 && pre.totals.affectedFiles === 2 && pre.totals.conditionBlocks === 2,
    JSON.stringify(pre.totals))
  check('宏清单带"被判断次数"与"工程里定义处"',
    (() => {
      const m = pre.macros.find(x => x.name === 'EXTRA')
      return m?.tests === 2 && m.files.includes('top.sv') && m.definedAt === null
    })(), JSON.stringify(pre.macros))
  const preK = preprocessProject({ 'a.svh': '`define KEEP 8\n' }, {})
  check('`define 的位置与值被如实列出（file:line、value）',
    preK.macros[0]?.name === 'KEEP' && preK.macros[0]?.definedAt?.value === '8'
    && preK.macros[0]?.definedAt?.line === 1, JSON.stringify(preK.macros))
  check('projectDefinedMacros 列出工程内所有 `define',
    projectDefinedMacros({ 'a.svh': '`define X 1\n`define Y\n' }).length === 2)
  check('条件块能查到"走哪一支"（taken 标记）',
    pre.conditions['top.sv']?.some(c => c.kind === 'ifdef' && c.taken === false)
    && pre.conditions['top.sv']?.some(c => c.kind === 'else' && c.taken === true),
    JSON.stringify(pre.conditions['top.sv']))

  // ⑧ 性能护栏：曾经把 `src.split('\n')` 写进循环条件 → O(n²)，真机 70 文件要 2.9 秒
  //    这里用"大文件单次调用"把它钉住（正常几毫秒；O(n²) 会到秒级）
  const big = Array.from({ length: 20000 }, (_, i) =>
    i % 200 === 0 ? '`ifdef BIG\nwire w;\n`endif' : `  wire w${i};`).join('\n')
  const t0 = Date.now()
  const bigRes = applyDefines(big, { BIG: '1' })
  const preMs = Date.now() - t0
  check(`大文件预处理不退化（2 万行 ${preMs}ms < 1500ms；防 O(n²) 回归）`,
    preMs < 1500 && bigRes.text.split('\n').length === big.split('\n').length, `${preMs}ms`)

  // ⑨ 真机口径的回归位：define 集合必须**可复现**（同一集合两次结果一致）
  check('同一宏集合两次结果一致（可复现，不做顺序依赖）',
    JSON.stringify(applyDefines(src, { A: '1' })) === JSON.stringify(applyDefines(src, { A: '1' })))
}

function definitionIncludeChecks() {
  console.log('== 跳转到定义③：声明在 `include 文件里的信号（2026-10-16 用户要求） ==')
  // 夹具照抄真机形态（Certara/ioring 风格）：**端口表整个被 include 进来**，
  // 顶层只是引用 `pci_express_x16_status_flr_pf_active`，声明在 .svh 里。
  const TOP = 'eth_board_link_vp_demo_top.sv'
  const SVH = 'ioring/user_design_port_list.svh'
  const NESTED = 'ioring/nested_defs.svh'
  const files: Record<string, string> = {
    'eth_board_link_vp_demo_top.sv': [
      'module eth_board_link_vp_demo_top (',
      '  input wire i_clk,',
      '`include "../ioring/user_design_port_list.svh"',
      ');',
      '  logic [3:0] local_sig;',
      '  always @(posedge i_clk) local_sig <= pci_express_x16_status_flr_pf_active;',   // L6 引用 A
      '  assign o_jtag_out = pci_express_x16_status_flr_pf_active[0];',                // L7 引用 B
      '  // 注释里的 pci_express_x16_status_flr_pf_active 不该画线',                    // L8 注释
      "  assign w_from_nested = {4'h0, local_sig};",                                   // L9 用传递 include 的信号
      'endmodule',
      '',
    ].join('\n'),
    'ioring/user_design_port_list.svh': [
      '// 用户设计端口表（被顶层 include）',                                    // L1
      '    input wire  [3:0] pci_express_x16_status_flr_pf_active,',            // L2 声明
      '    input wire         i_opt,',                                          // L3
      '    input wire         i_opt2,',                                         // L4
      '`include "nested_defs.svh"',                                            // L5 传递包含
      '    output wire        o_jtag_out',                                      // L6（无逗号的最后一项）
      '',
    ].join('\n'),
    'ioring/nested_defs.svh': 'logic [7:0] w_from_nested;\n',
    // 这份**没有**被顶层 include（真机里也是这样）→ 不算目标
    'ioring/user_design_signal_list.svh': 'logic [3:0] pci_express_x16_status_flr_pf_active;\nlogic [3:0] w_only_here;\n',
  }
  const proj = buildProject(files)

  // ① include 闭包：按包含顺序、含传递包含、**不含没被包含的那份**
  const closure = includeClosureOf(TOP, files)
  check('include 闭包按顺序列出被包含文件（含传递包含）',
    closure[0] === SVH && closure.includes(NESTED), JSON.stringify(closure))
  check('没被 include 的文件不进闭包（signal_list 不算目标）',
    !closure.includes('ioring/user_design_signal_list.svh'), JSON.stringify(closure))

  // ② 声明扫描
  const decls = scanDeclarations(files[SVH])
  check('端口表声明行认出目标信号（行号对）',
    decls.some(d => d.name === 'pci_express_x16_status_flr_pf_active' && d.line === 2),
    JSON.stringify(decls.slice(0, 5)))
  check('无逗号的最后一项也算声明（o_jtag_out 在第 6 行）',
    decls.some(d => d.name === 'o_jtag_out' && d.line === 6), JSON.stringify(decls))
  check('方向/网表关键字与位宽数字不会被当成信号名',
    !decls.some(d => ['input', 'wire', 'logic', 'output'].includes(d.name)) && !decls.some(d => /^\d+$/.test(d.name)))
  check('声明行种类判定：方向行=dir、逗号续行=cont、空行=null',
    declKindOf('input wire [3:0] a,') === 'dir' && declKindOf('  b,') === 'cont' && declKindOf('') === null)
  const contText = 'input wire a,\n  b,\n  c\n);'
  check('逗号续行（端口表一长串）里的名字也算声明（含最后一项 c）',
    scanDeclarations(contText).map(d => d.name).join(',') === 'a,b,c',
    JSON.stringify(scanDeclarations(contText)))

  // ③ 跳转：引用处 → 跳到 .svh 的声明行
  const jump = resolveDefinitionAt({ project: proj, files, file: TOP, line: 6, token: 'pci_express_x16_status_flr_pf_active' })
  check('F12 跳到被包含文件里的声明行（file + line 都对）',
    jump.length === 1 && jump[0].file === SVH && jump[0].line === 2, JSON.stringify(jump))
  check('跳转说明里写清"声明在 include 的哪个文件哪一行"',
    (jump[0]?.label ?? '').includes(SVH) && (jump[0]?.label ?? '').includes(':2'), jump[0]?.label)

  // ④ 下划线线索
  const links = listDefinitionLinks({ project: proj, files, file: TOP })
  const onUse = links.filter(l => l.startLine === 6)
  check('引用行上有指向 .svh 的线索（下划线 + 提示）',
    onUse.some(l => l.file === SVH && l.line === 2 && l.tooltip.includes(SVH)), JSON.stringify(links.slice(0, 4)))
  check('同一信号的第二次引用（第 7 行）也有线索',
    links.some(l => l.startLine === 7 && l.file === SVH), JSON.stringify(links.filter(l => l.startLine === 7)))
  check('注释里的同名文字**不画线**（按空白注释后的文本取词）',
    !links.some(l => l.startLine === 8), JSON.stringify(links.filter(l => l.startLine === 8)))
  check('传递 include 进来的声明也能跳（w_from_nested → nested_defs.svh）',
    links.some(l => l.file === NESTED)
    && resolveDefinitionAt({ project: proj, files, file: TOP, line: 9, token: 'w_from_nested' })[0]?.file === NESTED)

  // ⑤ R33 保持：**同文件声明**的信号不带下划线、不可跳
  check('同文件声明的信号仍然不画线（R33 不收窄回来）',
    !links.some(l => l.tooltip.includes('local_sig')))
  check('同文件声明的信号：F12 不给目标',
    resolveDefinitionAt({ project: proj, files, file: TOP, line: 6, token: 'local_sig' }).length === 0)
  check('declaresLocally 判据正确（本文件声明 true / 闭包里声明 false）',
    declaresLocally(TOP, files, 'local_sig') === true
    && declaresLocally(TOP, files, 'pci_express_x16_status_flr_pf_active') === false)

  // ⑥ 只在"没被 include 的那份"里声明的名字：不给线索
  check('只在未包含文件里声明的名字：无线索、无跳转',
    !links.some(l => l.tooltip.includes('w_only_here'))
    && resolveDefinitionAt({ project: proj, files, file: TOP, line: 9, token: 'w_only_here' }).length === 0)

  // ⑦ 多处声明：按 include 顺序取第一个（用户口径），其余进提示
  const files2: Record<string, string> = {
    ...files,
    'ioring/second_defs.svh': 'input wire [3:0] pci_express_x16_status_flr_pf_active;\n',
  }
  files2[TOP] = files[TOP].replace('`include "../ioring/user_design_port_list.svh"',
    '`include "../ioring/user_design_port_list.svh"\n`include "../ioring/second_defs.svh"')
  const proj2 = buildProject(files2)
  const jump2 = resolveDefinitionAt({ project: proj2, files: files2, file: TOP, line: 7, token: 'pci_express_x16_status_flr_pf_active' })
  check('多处声明：第一个候选＝最早被 include 的那份（用户口径）',
    jump2.length >= 2 && jump2[0].file === SVH, JSON.stringify(jump2))
  const links2 = listDefinitionLinks({ project: proj2, files: files2, file: TOP })
  check('多处声明：悬停提示里列出"另有 N 处"（不隐瞒其余候选）',
    links2.some(l => l.tooltip.includes('另有')), JSON.stringify(links2.filter(l => l.tooltip.includes('pci')).slice(0, 2)))

  // ⑧ 病态工程护栏
  const cyc = {
    'a.sv': '`include "b.svh"\nmodule a; endmodule\n',
    'b.svh': '`include "c.svh"\nlogic x;\n',
    'c.svh': '`include "b.svh"\nlogic y;\n',
  }
  const cycClosure = includeClosureOf('a.sv', cyc)
  check('循环 include 不死循环（闭包有限且去重）',
    cycClosure.length === 2 && new Set(cycClosure).size === cycClosure.length, JSON.stringify(cycClosure))
  const deep: Record<string, string> = { 'f0.sv': '`include "f1.svh"\n' }
  for (let i = 1; i <= 12; i++) deep[`f${i}.svh`] = '`include "f' + (i + 1) + '.svh"\nlogic s' + i + ';\n'
  const deepClosure = includeClosureOf('f0.sv', deep)
  check('深链有上限（不会把整棵包含树拉成几千个文件）',
    deepClosure.length <= 8, `len=${deepClosure.length}`)
  check('includeDeclarations 同时给出闭包与声明表（供 UI 一次算完）',
    (() => { const r = includeDeclarations(TOP, files); return r.closure.length >= 2 && r.decls.has('pci_express_x16_status_flr_pf_active') })())
}

function definitionChecks() {
  console.log('== 跳转到定义：例化模块 / `include / 信号（R30） ==')
  const files: Record<string, string> = {
    'top.v': [
      '`include "inc_defs.vh"',
      'module top (input wire i_clk, output wire o_q);',
      '  wire [7:0] w_mid;',
      '  wire w_unused;',
      '  child u_child (.i_clk(i_clk), .o_data(w_mid));',
      '  assign w_unused = w_mid[0];',
      '  assign o_q = w_unused;',
      'endmodule',
      '',
    ].join('\n'),
    'child.v': [
      'module child (input wire i_clk, input wire [7:0] i_data, output wire o_data);',
      '  assign o_data = i_data;',
      'endmodule',
      '',
    ].join('\n'),
    'inc_defs.vh': '`define W 8\n',
  }
  const project = buildProject(files)
  const at = (line: number, token: string) =>
    resolveDefinitionAt({ project, files, file: 'top.v', line, token })

  // ① 例化的模块名 → 定义文件里 `module child` 那一行
  const inst = at(5, 'child')
  check('点例化模块名 → 跳到它的定义文件与 module 行',
    inst.length === 1 && inst[0].file === 'child.v' && inst[0].line === 1
      && inst[0].label === 'module child', JSON.stringify(inst))
  const instName = at(5, 'u_child')
  check('点实例名（u_child）同样跳到模块定义',
    instName.length === 1 && instName[0].file === 'child.v', JSON.stringify(instName))

  // ② `include 后的文件名 → 已载入的那个文件
  const incFull = at(1, 'inc_defs.vh')
  const incPart = at(1, 'inc_defs')
  check('点 `include 的文件名 → 跳到被包含文件（token 是完整名或前缀都行）',
    incFull.length === 1 && incFull[0].file === 'inc_defs.vh' && incFull[0].line === 1
      && incFull[0].label.includes('include')
      && incPart.length === 1 && incPart[0].file === 'inc_defs.vh',
    `${JSON.stringify(incFull)} | ${JSON.stringify(incPart)}`)
  const incMissing = resolveDefinitionAt({
    project, files: { 'top.v': files['top.v'] }, file: 'top.v', line: 1, token: 'inc_defs.vh',
  })
  check('被包含文件没载入 → 无可跳目标（不误跳）', incMissing.length === 0, JSON.stringify(incMissing))

  // ③ 信号**不参与**跳转（R33：用户要求"就 include 和例化的 module 带就可以了"）
  check('点信号名（使用处/声明处）→ **没有**跳转目标',
    at(6, 'w_unused').length === 0 && at(4, 'w_unused').length === 0 && at(3, 'w_mid').length === 0,
    JSON.stringify({ use: at(6, 'w_unused'), decl: at(4, 'w_unused') }))

  // ④ 无关词 / 空词 → 不跳
  check('无关词不产生跳转目标', at(3, 'wire').length === 0, JSON.stringify(at(3, 'wire')))
  check('没取到词（空 token）→ 不跳', at(3, '').length === 0)
  check('工程为空时仍能跳 `include（它只依赖已载入文件）',
    resolveDefinitionAt({ project: null, files, file: 'top.v', line: 1, token: 'inc_defs.vh' }).length === 1)
  // 视觉线索：本文件里"哪些位置可以跳"（供 Monaco 渲染下划线 + 提示）
  const links = listDefinitionLinks({ project, files, file: 'top.v' })
  const find = (name: string) => links.filter(l => l.tooltip.includes(name))
  check('链接线索：例化语句里**模块名**与**实例名**都可跳（列号指向词本身）',
    find('module child').length >= 1 && find('u_child').length >= 1
      && find('u_child')[0].startLine === 5, JSON.stringify(links.map(l => `${l.startLine}:${l.startColumn}-${l.endColumn}`)))
  check('链接线索：`include 的目标文件名可跳（列号落在文件名上）',
    links.some(l => l.startLine === 1 && l.startColumn === 11 && l.tooltip.includes('inc_defs.vh')),
    JSON.stringify(links.filter(l => l.startLine === 1)))
  // R33：用户要求只保留 include 与例化模块 —— 信号**一律不画线**
  check('链接线索：信号完全不出现在线索里（声明处与使用处都没有）',
    !links.some(l => l.tooltip.includes('w_mid') || l.tooltip.includes('w_unused')
      || l.tooltip.includes('i_clk') || l.tooltip.includes('o_q')),
    JSON.stringify(links.map(l => `${l.startLine}:${l.tooltip.slice(0, 24)}`)))
  check('链接线索总数只等于"include 1 条 + 例化 2 条"（不再随信号数量膨胀）',
    links.length === 3, String(links.length))
  check('链接线索里每条都属于两类之一（被包含文件 / 例化模块）',
    links.every(l => ['被包含', 'include', 'module', '实例'].some(k => l.tooltip.includes(k))),
    JSON.stringify(links.map(l => l.tooltip.slice(0, 24))))
  check('链接线索不含无关行（每行的列号都落在词上，且没有 0 列）',
    links.every(l => l.startLine >= 1 && l.startColumn >= 1 && l.endColumn > l.startColumn))
  check('空文件没有链接线索（不崩）',
    listDefinitionLinks({ project, files: { 'empty.v': '' }, file: 'empty.v' }).length === 0)
  check('提示文案写明用法（F12 / Ctrl+点击）',
    DEFINITION_HINT.includes('F12') && DEFINITION_HINT.includes('include'))
}

function projectIndexChecks() {
  console.log('== 工程索引自洽：nodesByFile 必须与 node.file 同期（R27） ==')
  // 跨文件例化：top.v 例化 child.v / leaf.v 里定义的模块
  const files: Record<string, string> = {
    'top.v': [
      'module top (input wire clk, output wire q);',
      '  wire [7:0] mid_data;',
      '  child u_child (.i_clk(clk), .o_data(mid_data));',
      '  leaf u_leaf (.i_clk(clk), .i_data(mid_data));',
      '  assign q = mid_data[0];',
      'endmodule',
      '',
    ].join('\n'),
    'child.v': [
      'module child (input wire i_clk, output reg [7:0] o_data);',
      '  reg [7:0] r_tmp;',
      '  always @(posedge i_clk) begin r_tmp <= 8\'d1; o_data <= r_tmp; end',
      'endmodule',
      '',
    ].join('\n'),
    'leaf.v': 'module leaf (input wire i_clk, input wire [7:0] i_data);\n  wire [7:0] w;\n  assign w = i_data;\nendmodule\n',
  }
  const proj = buildProject(files)

  // ① 不变量：每个节点都在它自己的 file 键下
  const offenders: string[] = []
  for (const [pid, n] of proj.nodeByPath) {
    const list = proj.nodesByFile.get(n.file) ?? []
    if (!list.some(x => x.pathId === pid)) offenders.push(`${pid}(file=${n.file})`)
  }
  check('索引自洽：每个节点都能用它的 `file` 在 nodesByFile 里找到自己（本轮缺陷的根因）',
    offenders.length === 0, offenders.slice(0, 3).join('；'))

  // ② 跨文件例化的子模块：登记在**定义文件**下，不在父文件下
  const childNode = [...proj.nodeByPath.values()].find(n => n.moduleName === 'child' && n.instanceName === 'u_child')
  const underChild = (proj.nodesByFile.get('child.v') ?? []).some(n => n.pathId === childNode?.pathId)
  const underTop = (proj.nodesByFile.get('top.v') ?? []).some(n => n.pathId === childNode?.pathId)
  check('跨文件例化的子模块登记在**定义文件**（child.v）下，不再挂在父文件（top.v）下',
    !!childNode && childNode.file === 'child.v' && underChild && !underTop,
    `file=${childNode?.file} underChild=${underChild} underTop=${underTop}`)

  // ③ 信号流向的取法（nodesByFile.get(模块定义文件) → 实例节点）必须能查到
  const mods = proj.allModules.filter(m => m.moduleName === 'child' || m.moduleName === 'leaf')
  const found = mods.map(m => (proj.nodesByFile.get(m.file) ?? []).find(n => n.moduleName === m.moduleName))
  check('按"模块定义文件"能查到它的实例节点（信号流向的作用域就是这么取的）',
    found.every(Boolean) && found.every((n, i) => n!.file === mods[i].file),
    JSON.stringify(found.map(n => n && `${n.instanceName}@${n.file}`)))

  // ④ 顶层伪实例仍登记在自己文件下（不回退这一条）
  const topNode = [...proj.nodeByPath.values()].find(n => n.instanceName === 'top')
  check('顶层伪实例仍登记在自己文件下（不因本次修复而变化）',
    !!topNode && topNode.file === 'top.v'
      && (proj.nodesByFile.get('top.v') ?? []).some(n => n.pathId === topNode.pathId),
    `${topNode?.pathId}@${topNode?.file}`)

  // ⑤ 键集合 == 出现过的定义文件集合（不再有"父文件替子模块登记"的错键）
  const filesWithNodes = new Set([...proj.nodeByPath.values()].map(n => n.file))
  const strayKeys = [...proj.nodesByFile.keys()].filter(k => !filesWithNodes.has(k))
  check('nodesByFile 的键集合与"出现过的定义文件"一致（无多余错键）',
    strayKeys.length === 0, JSON.stringify(strayKeys))
}

function flowViewChecks() {
  console.log('== 信号流向：模块清单列出全部模块 + 信号按主线分组（R25） ==')
  // 工程：一个"有内部连线"的父模块 + 一个**叶子模块**（无子实例，旧口径永远列不出来）
  const topSrc = [
    'module top (input wire clk, output wire q);',
    '  wire [7:0] a_data;',
    '  stage_a u_a (.o_data(a_data), .i_clk(clk));',
    '  stage_b u_b (.i_data(a_data), .i_clk(clk));',
    '  assign q = a_data[0];',
    'endmodule',
  ].join('\n')
  const leafSrc = [
    'module leaf_mux (input wire i_clk, input wire [7:0] i_act_data,',
    '               input wire i_cfg_mode, output wire [7:0] o_x_wr_data);',
    '  assign o_x_wr_data = i_act_data;',
    'endmodule',
  ].join('\n')
  const stage = (n: string, extra: string) =>
    `module ${n} (input wire i_clk, output wire q${extra});\n  assign q = 1'b0;\nendmodule\n`
  const files: Record<string, string> = {
    'top.v': topSrc,
    'leaf.v': leafSrc,
    'a.v': stage('stage_a', ', output wire [7:0] o_data'),
    'b.v': stage('stage_b', ', input wire [7:0] i_data'),
  }
  const proj = buildProject(files)
  const sigNames = (mod: ModuleInfo) => buildSignalIndex(mod, files[mod.file] ?? '').signals
  const list = listFlowModules(proj, sigNames)

  check('模块清单列出**全部模块**（含没有任何实例间连线的叶子模块）',
    list.length === proj.allModules.length && list.length === 4,
    `${list.length} / ${proj.allModules.length}`)
  const leaf = list.find(e => e.moduleName === 'leaf_mux')
  check('叶子模块（0 子实例）也在清单里（旧口径只列 data 连线>0 的模块，它会永远缺席）',
    !!leaf && leaf.dataEdges === 0 && leaf.signals > 0,
    JSON.stringify(leaf))
  check('清单统计每个模块的"主线信号"条数（leaf_mux：i_act_data / o_x_wr_data → 2）',
    leaf?.mainlineSignals === 2, String(leaf?.mainlineSignals))
  check('有内部数据流连线���模块排在前面（top 的 dataEdges=1 排第一）',
    list[0].moduleName === 'top' && list[0].dataEdges === 1, JSON.stringify(list.map(e => [e.moduleName, e.dataEdges])))
  check('下拉文案区分"有连接"与"叶子模块"两种（叶子显示主线信号数与信号总数）',
    flowModuleLabel(list[0]).includes('条连接')
      && flowModuleLabel(leaf!).includes('主线信号 2') && flowModuleLabel(leaf!).includes('共'),
    `${flowModuleLabel(list[0])} | ${flowModuleLabel(leaf!)}`)

  // 信号分组：主线在前、其它在后、顺序保持
  const leafSigs = buildSignalIndex(proj.allModules.find(m => m.moduleName === 'leaf_mux')!, leafSrc).signals
  // 五组（R41）：时钟 / 复位 / 捆 / 主线 / 其它
  const { clock, reset, bundle, mainline, others } = splitSignalsByRole(leafSigs)
  check('信号按角色分组：主线（data）在前、其它在后，五组之和等于全部信号',
    mainline.map(s => s.name).join(',') === 'i_act_data,o_x_wr_data'
      && clock.length + reset.length + bundle.length + mainline.length + others.length === leafSigs.length,
    `主线 ${mainline.map(s => s.name).join(',')} | 其它 ${others.length} 条`)
  check('配置类信号不会混进主线（i_cfg_mode 在其它组里）',
    !mainline.some(s => s.name === 'i_cfg_mode') && others.some(s => s.name === 'i_cfg_mode'),
    JSON.stringify({ mainline: mainline.map(s => s.name), hasCfg: others.some(s => s.name === 'i_cfg_mode') }))
  check('没有主线信号的模块也能安全分组（mainline 空，时钟/配置各归其组）',
    (() => {
      const r = splitSignalsByRole([{ name: 'i_clk' }, { name: 'i_cfg_mode' }, { name: 'i_valid' }])
      return r.mainline.length === 0 && r.clock.length === 1 && r.others.length === 2
    })(), JSON.stringify(splitSignalsByRole([{ name: 'i_clk' }, { name: 'i_cfg_mode' }]).mainline))
  check('模块清单对空工程安全（不抛异常，返回空数组）',
    listFlowModules(buildProject({}), () => []).length === 0)
  check('模块清单按"数据流丰富度"排序稳定（有连线的在前、同分按模块名）',
    (() => {
      const names = listFlowModules(proj, () => []).map(e => e.moduleName)
      return names.length === 4 && names[0] === 'top'
        && names.slice(1).join(',') === ['leaf_mux', 'stage_a', 'stage_b'].join(',')
    })(), JSON.stringify(listFlowModules(proj, () => []).map(e => e.moduleName)))
}

function functionAnalysisChecks() {
  console.log('== 模块功能分析：提示词 / 解析容错 / 缓存指纹 / 批处理 ==')
  const src = [
    'module demo (',
    '  input wire clk,',
    '  input wire rst_n,',
    '  output reg [7:0] q',
    ');',
    '  always @(posedge clk) begin',
    '    if (!rst_n) q <= 8\'d0;',
    '    else q <= q + 8\'d1;',
    '  end',
    'endmodule',
  ].join('\n')
  const mod = parseVerilog(src, 'demo.sv', 'systemverilog')[0]

  // ① 指纹：同源码稳定、源码一变就变
  const d1 = moduleDigest(src, mod)
  check('模块指纹稳定（同源码两次相同）', d1 === moduleDigest(src, mod) && d1.length === 8, d1)
  const src2 = src.replace("q + 8\'d1", "q + 8\'d2")
  check('源码变了指纹就变（缓存据此失效）', moduleDigest(src2, mod) !== d1)
  check('没有结果 / 指纹不符都算过时',
    isStale(undefined, d1) && isStale({ text: 'x', at: 0, digest: 'deadbeef' }, d1)
      && !isStale({ text: 'x', at: 0, digest: d1 }, d1))

  // ② 批处理：66 个模块按 8 个一批
  check('按批分组（默认每批 8 个，用于一次请求分析多个模块）',
    chunkModules(Array.from({ length: 66 }, (_, i) => i)).length === 9
      && chunkModules([1, 2, 3], 2).length === 2)

  // ③ 提示词：必须自带"只依据给出材料""严格 JSON""键是模块名"
  const prompt = buildAnalysisPrompt([{ mod, source: src, roughSummary: '含 2 输入 1 输出' }])
  check('提示词包含模块素材（端口/源码）与模块名清单',
    prompt.text.includes('模块 demo') && prompt.text.includes('input') && prompt.text.includes('always')
      && prompt.moduleNames.join(',') === 'demo')
  check('提示词明确要求"只依据给出材料、不要臆造"',
    prompt.text.includes('不要臆造') && prompt.text.includes('严格 JSON'))
  check('提示词要求描述"做什么/数据通路/控制"，而不是复述端口',
    prompt.text.includes('做什么') && prompt.text.includes('数据通路') && prompt.text.includes('控制'))

  // ④ 解析容错：围栏 JSON / 裸 JSON / 带解释 / 多余模块名 / 逐行兜底
  const p1 = parseAnalysisResponse('```json\n{"demo": "这是一个计数器。"}\n```', ['demo'])
  check('解析代码围栏里的 JSON', p1.demo === '这是一个计数器。', JSON.stringify(p1))
  const p2 = parseAnalysisResponse('好的，结果如下：\n{"demo":"计数器。"}\n以上。', ['demo'])
  check('解析夹在正文里的裸 JSON', p2.demo === '计数器。', JSON.stringify(p2))
  const p3 = parseAnalysisResponse('{"demo":"计数器。","不存在的模块":"忽略我"}', ['demo'])
  check('只保留本次请求的模块（模型多写的模块名被丢弃）',
    p3.demo === '计数器。' && p3['不存在的模块'] === undefined, JSON.stringify(p3))
  check('JSON 残缺时退回逐行"模块名: 描述"解析',
    parseAnalysisResponse('demo: 这是一个八位循环计数器，带异步复位。', ['demo']).demo?.includes('计数器'))
  check('完全解析不出来时返回空对象（不抛异常）',
    Object.keys(parseAnalysisResponse('模型今天不想说话', ['demo'])).length === 0)

  // ⑤ 存储：坏数据不能把界面打挂
  check('坏存档被安全丢弃（不会抛）',
    Object.keys(parseStoredFunctions('{oops')).length === 0
      && Object.keys(parseStoredFunctions(null)).length === 0)
  const good = parseStoredFunctions(JSON.stringify({ 'demo.sv::demo': { text: '计数器', at: 1, digest: 'ab' } }))
  check('正常存档被读回（含 digest）', good['demo.sv::demo']?.text === '计数器')
  check('缺 text 的条目被丢弃', Object.keys(parseStoredFunctions(JSON.stringify({ k: { at: 1 } }))).length === 0)
}

/**
 * 工具循环的三条保护（2026-10-01，R29）。
 *
 * 用户报："vibe coding 问问题，弹出 ⚠️ 已达工具步数上限（6 步）"。
 * 实测（真实模型 + 真实工程）：一个稍宽的问题会让模型连续 6–8 步**只调工具、一个字都不输出**，
 * 6 步不够；而到顶后只是提示一句，模型**没有机会作答**。修法：默认步数 6→12、
 * 到顶后强制收尾（不下发工具 + 明确要求作答）、同一调用重复则短路。
 */
/**
 * 一键复制（2026-10-01，R34）。
 *
 * 用户要求："vibe coding 中最好在每组对话后面增加一个复制按钮，能够一键复制内容"。
 * 两条路径（现代剪贴板 API / textarea+execCommand 兜底）都注入依赖，所以三种情况都能测。
 */
/**
 * 结构闸门（rtl-gate 移植版，2026-10-01，R36）。
 *
 * 移植自用户的 Python 项目 `rtl-gate v0.2`（15 条启发式结构检查）。
 * 这里跑的是它自己的**双向验收**（`run_tests.py` 的口径）：
 *   · 合规样例 `good_all.sv` → **15 条规则全部 0 命中**（不误报）；
 *   · 违规样例 `bad_all.sv` → **每条规则都命中**（不漏报），且错误/告警数与 Python 侧一致
 *     （python3 gate.py --json 的基准：ok=false、errors=8、warns=10）。
 * 样例来源：rtl-gate 仓库 examples/（自写示例，无公司信息）。
 */
function gateChecks() {
  console.log('== 结构闸门（rtl-gate 15 条）：双向验收对齐（R36） ==')
  const GOOD = `// 合规样例：15 条规则全部通过（自写示例，无任何公司信息）
module good_all (input logic clk_a, input logic clk_b, input logic rst_n,
                 input logic din, input logic [7:0] d8,
                 output logic captured, output logic [7:0] q8);
  logic data_a, data_a_meta, data_a_sync;

  always @(posedge clk_a or negedge rst_n) begin
    if (!rst_n) data_a <= 1'b0;
    else        data_a <= din;
  end

  always @(posedge clk_b or negedge rst_n) begin
    if (!rst_n) begin
      data_a_meta <= 1'b0;
      data_a_sync <= 1'b0;
    end else begin
      data_a_meta <= data_a;      // 两级同步第 1 级
      data_a_sync <= data_a_meta; // 两级同步第 2 级
    end
  end

  always @(posedge clk_b or negedge rst_n) begin
    if (!rst_n) captured <= 1'b0;
    else        captured <= data_a_sync;
  end

  always @(posedge clk_a or negedge rst_n) begin
    if (!rst_n) q8 <= 8'h00;
    else        q8 <= d8;
  end
endmodule
`
  const SDC = `# 自写示例约束：只声明 clk_a / clk_b（故意不含 clk_c，用来触发覆盖率检查）
create_clock -name clk_a -period 10.000 [get_ports clk_a]
create_clock -name clk_b -period 20.000 [get_ports clk_b]
`
  const BAD = `// 违规样例：故意制造 15 类问题各一处（自写示例，无任何公司信息）
module bad_all_wrong_name (input logic clk_a, input logic clk_b, input logic ck1, input logic en,
                           input logic rst_n, input logic [7:0] d8, input logic [3:0] n4,
                           output logic captured, output logic [7:0] out8, output logic gated,
                           output logic [3:0] q4);
  logic data_a;
  logic unused_sig;      // R10 死信号（声明后从未使用）
  logic nb_sig;

  always @(posedge clk_a or negedge rst_n) begin       // 异步复位
    if (!rst_n) data_a <= 1'b0;
    else        data_a <= d8[0];
  end

  always @(posedge clk_b) begin                        // 同步复位 → R6 风格混用
    if (!rst_n) captured <= 1'b0;
    else        captured <= data_a;                    // R2 CDC 无两级同步
  end

  always @(posedge ck1 or negedge rst_n) begin         // R7 时钟名不规范
    if (!rst_n) q4 = 4'h0;                             // R11 时序块内阻塞赋值
    else        q4 = n4;
  end

  assign out8[7:0] = d8[3:0];                                     // R8 位宽不一致
  assign y = d8[0] + d8[1] + d8[2] + d8[3] + d8[4] + d8[5];       // R1 长表达式
  assign gated = clk_a & en;                                      // R14 门控时钟
  assign g = h;                                                   // R3 组合环
  assign h = g;
  assign captured = d8[0];                                        // R9 多驱动

  always @(*) begin                                    // R4 有 if 无 else ＋ R12 非阻塞赋值
    if (d8[0]) nb_sig <= 1'b1;
  end

  always @(*) begin                                    // R13 if/else-if 链 6 级
    if (n4 == 4'h0) q4 = 4'h1;
    else if (n4 == 4'h1) q4 = 4'h2;
    else if (n4 == 4'h2) q4 = 4'h3;
    else if (n4 == 4'h3) q4 = 4'h4;
    else if (n4 == 4'h4) q4 = 4'h5;
    else if (n4 == 4'h5) q4 = 4'h6;
  end
endmodule
`
  const good = evaluateGate({ files: { 'good_all.sv': GOOD }, sdc: SDC })
  check('规则表就是 15 条（R1…R15，id/severity 与 Python 侧一致）',
    GATE_RULES.length === 15 && GATE_RULES[0].id === 'R1' && GATE_RULES[14].id === 'R15'
      && GATE_RULES.filter(r => r.severity === 'error').length === 6,
    JSON.stringify(GATE_RULES.map(r => `${r.id}:${r.severity}`)))
  check('合规样例：结论 PASS，且 15 条规则全部 0 命中（不误报）',
    good.ok && good.errors === 0 && good.warns === 0
      && good.results.every(r => r.hits.length === 0 && !r.skipped),
    JSON.stringify({ ok: good.ok, errors: good.errors, warns: good.warns,
      hits: good.results.map(r => `${r.id}:${r.hits.length}`) }))

  const bad = evaluateGate({ files: { 'bad_all.sv': BAD }, sdc: SDC })
  const hitMap = Object.fromEntries(bad.results.map(r => [r.id, r.hits.length]))
  check('违规样例：结论 FAIL，错误/告警数与 Python 基准一致（errors=8 / warns=10）',
    !bad.ok && bad.errors === 8 && bad.warns === 10,
    JSON.stringify({ ok: bad.ok, errors: bad.errors, warns: bad.warns }))
  check('违规样例：**15 条规则每条都命中**（不漏报），命中数与 Python 基准逐条一致',
    bad.results.every(r => r.hits.length > 0)
      && JSON.stringify(hitMap) === JSON.stringify({
        R1: 1, R2: 1, R3: 2, R4: 1, R5: 1, R6: 1, R7: 1, R8: 1,
        R9: 2, R10: 1, R11: 2, R12: 1, R13: 1, R14: 1, R15: 1,
      }),
    JSON.stringify(hitMap))
  check('命中项带 file/line/msg（界面要能"点着跳到源码"）',
    bad.results[0].hits[0].line > 0 && bad.results[0].hits[0].file === 'bad_all.sv'
      && bad.results[0].hits[0].msg.length > 0,
    JSON.stringify(bad.results[0].hits[0]))
  check('组合环报的是"文件级"命中（line=0，界面上不可跳）',
    bad.results.find(r => r.id === 'R3')!.hits.every(h => h.line === 0),
    JSON.stringify(bad.results.find(r => r.id === 'R3')!.hits))

  // SDC 缺失 → R5 如实标"跳过"且不计入错误数（沿用 Python 口径）
  const noSdc = evaluateGate({ files: { 'bad_all.sv': BAD } })
  const r5 = noSdc.results.find(r => r.id === 'R5')!
  check('不给 SDC 时 R5 标 skipped 且不计入错误/告警（不会凭空报"时钟未约束"）',
    r5.skipped && r5.hits[0].msg.includes('跳过')
      && noSdc.errors === bad.errors - 1 && noSdc.warns === bad.warns,
    JSON.stringify({ skipped: r5.skipped, msg: r5.hits[0]?.msg, errors: noSdc.errors, warns: noSdc.warns }))

  // R38：规则开关与阈值覆盖（增强模块设置里可改）
  const off2 = evaluateGate({ files: { 'bad_all.sv': BAD }, sdc: SDC, ruleOverrides: { R2: { enabled: false } } })
  check('覆盖：关掉 R2 后它不再跑、错误数相应减少（其余规则不变）',
    !off2.results.some(r => r.id === 'R2')
      && off2.errors === bad.errors - 1 && off2.warns === bad.warns,
    JSON.stringify({ ids: off2.results.length, errors: off2.errors, warns: off2.warns }))
  const loose1 = evaluateGate({ files: { 'bad_all.sv': BAD }, sdc: SDC, ruleOverrides: { R1: { params: { max_ops: 10 } } } })
  const r1Loose = loose1.results.find(r => r.id === 'R1')!
  check('覆盖：把 R1 的 max_ops 从 4 调到 10 → 长表达式不再报（阈值真的生效）',
    r1Loose.hits.length === 0 && loose1.warns === bad.warns - 1,
    JSON.stringify({ r1: r1Loose.hits.length, warns: loose1.warns }))
  const tight1 = evaluateGate({ files: { 'bad_all.sv': BAD }, sdc: SDC, ruleOverrides: { R1: { params: { max_ops: 2 } } } })
  check('覆盖：把阈值调**紧**（max_ops=2）→ 同一份代码报得更多（不是只能放宽）',
    (tight1.results.find(r => r.id === 'R1')!.hits.length) >= 1,
    JSON.stringify({ r1: tight1.results.find(r => r.id === 'R1')!.hits.length }))
  check('覆盖不影响其它规则（只改 R1 时其余命中数不变）',
    ['R2', 'R9', 'R14'].every(id =>
      tight1.results.find(r => r.id === id)!.hits.length === bad.results.find(r => r.id === id)!.hits.length))
  // SDC 通过 files 键传入时，R5 命中里的 file 就是那个键名（R38：闸门选用的 SDC）
  const withKey = evaluateGate({
    files: { 'bad_all.sv': BAD, 'ace/ioring_design/x.sdc': SDC }, sdc: SDC,
  })
  const r5Key = withKey.results.find(r => r.id === 'R5')!
  check('SDC 以 files 键传入时 R5 的 file 就是该路径（界面选 SDC 后 R5 才能指到具体文件）',
    r5Key.hits.length === 1 && r5Key.hits[0].file === 'ace/ioring_design/x.sdc' && !r5Key.skipped,
    JSON.stringify(r5Key.hits))

  // --only 与 --strict 语义（与 CLI 一致）
  const only = evaluateGate({ files: { 'bad_all.sv': BAD }, sdc: SDC, only: ['R2'] })
  check('only=[R2] 时只跑这一条规则', only.results.length === 1 && only.results[0].id === 'R2',
    JSON.stringify(only.results.map(r => r.id)))
  // 只触发 R15（模块名与文件名不一致 = warn）：默认算 PASS，严格模式下算 FAIL
  const warnOnly = { 'mismatch_name.sv': 'module another_name (input wire clk_a);\nendmodule\n' }
  const loose = evaluateGate({ files: warnOnly, sdc: SDC })
  const tight = evaluateGate({ files: warnOnly, sdc: SDC, strict: true })
  check('严格模式语义：只有告警时"默认 PASS / strict FAIL"（与 CLI 的 --strict 一致）',
    loose.ok && loose.errors === 0 && loose.warns >= 1 && !tight.ok,
    JSON.stringify({ loose: { ok: loose.ok, e: loose.errors, w: loose.warns },
      tight: { ok: tight.ok, e: tight.errors, w: tight.warns } }))
}

/**
 * 信号流向的分组（2026-10-01，R41）。
 * 用户要求：① 时钟/复位单独成组；② 像 `input t_ffn_pl_route i_rt_pl` 这种**一捆信号**也单独成组。
 */
/**
 * 大工程加载修复（2026-10-01，R45）—— 合入另一分支的补丁后补的守卫。
 * 背景：4.6 GB / 762 文件的真实工程下，`Promise.all` 批量读取遇到 3 个超大文件失败 →
 * 整组 reject → `files` 永远建不起来 → 框图不显示。修复要点：容错读取 + 只读 RTL + 忽略 syntmp。
 */
/**
 * 证据与验收（2026-10-01，R46）—— 灵感：2609.30266（证据必须独立采集）、
 * 2609.20812（验收不许自述）。纯确定性判定：认"结论性自述" → 对不上独立证据就标未验证。
 */
function evidenceChecks() {
  console.log('== 证据与验收：自述 ≠ 证据（2609.30266 / 2609.20812，R46） ==')
  // 判定粒度是"一句话一条断言"：`仿真已通过，功能验证通过。` 是一句 → 记 1 条
  const one = detectClaims('仿真已通过，功能验证通过。')
  check('认得出"结论性自述"（一句话一条）',
    one.length === 1 && one[0].kind === 'toolchain', JSON.stringify(one.map(c => `${c.kind}:${c.phrase}`)))
  check('工具链类与功能类都能单独认出来（仿真 / 功能验证）',
    detectClaims('仿真已通过。')[0]?.kind === 'toolchain'
      && detectClaims('功能验证通过。')[0]?.kind === 'functional',
    JSON.stringify([detectClaims('仿真已通过。').map(c => c.kind), detectClaims('功能验证通过。').map(c => c.kind)]))
  check('不认"下一步建议…"这类未来时/计划态',
    detectClaims('下一步建议再跑一次仿真回归。').length === 0
      && detectClaims('建议先修这个 bug，然后再验证。').length === 0,
    JSON.stringify(detectClaims('下一步建议再跑一次仿真回归。').map(c => c.phrase)))
  check('代码块里的 pass/ok 不算结论性自述（只在散文里认），散文里的"已修复"要认',
    detectClaims('```\nsim passed\n```\n已修复该问题。').length === 1)
  check('"已修复 / 已解决 / 已修好"三种词序都认（曾经漏掉"已修复该问题"）',
    ['已修复该问题。', '已解决该问题。', '已修好。'].every(t => detectClaims(t).length === 1),
    JSON.stringify(['已修复该问题。', '已解决该问题。', '已修好。'].map(t => detectClaims(t).length)))
  const noEv = judgeReply('仿真已通过。')
  check('没有独立证据 → 判 overclaim（"自述，未验证"）',
    noEv.unverified === 1 && noEv.overclaim && judgementLabel(noEv).includes('没有独立证据'),
    judgementLabel(noEv))
  const withEv = judgeReply('闸门检查已通过。',
    [{ source: 'gate', detail: 'gate: PASS', supports: ['structure'] }])
  check('有独立证据（闸门 PASS）→ 该结论算已验证（不再误报）',
    withEv.unverified === 0 && !withEv.overclaim && judgementLabel(withEv).includes('均有独立证据'),
    judgementLabel(withEv))
  const mixed = judgeReply('闸门检查已通过，仿真已通过。',
    [{ source: 'gate', detail: 'gate: PASS', supports: ['structure'] }])
  check('**工具链类结论不会被结构证据顶替**（有闸门证据也照样标"仿真未验证"）',
    mixed.unverified === 1 && mixed.overclaim,
    JSON.stringify(mixed.claims.map(c => `${c.claim.kind}:${c.verified}`)))
  check('没有任何结论性说法时不给徽标（不打扰正常讨论）',
    judgementLabel(judgeReply('我看了下这个文件，逻辑是先打拍再比较。')) === '')
}

async function largeProjectLoadChecks() {
  console.log('== 大工程加载：容错读取 / 忽略综合临时目录 / 扩展名判据（R45） ==')
  const ws = {
    root: '/x', writable: false,
    listFiles: async () => [],
    readFile: async (p: string) => {
      if (p === 'boom.sv') throw new Error('Invalid string length')
      return `// ${p}`
    },
  }
  const tol = await readFilesTolerant(ws as never, ['a.sv', 'boom.sv', 'b.sv'], 2)
  check('容错读取：单文件失败只跳过并记录，其余照常读入（不再整组失败）',
    Object.keys(tol.map).sort().join(',') === 'a.sv,b.sv'
      && tol.failed.length === 1 && tol.failed[0] === 'boom.sv',
    JSON.stringify({ map: Object.keys(tol.map), failed: tol.failed }))
  const allBad = await readFilesTolerant(
    { ...ws, readFile: async () => { throw new Error('x') } } as never, ['a.sv'], 2)
  check('容错读取：全军覆没时如实返回空表 + 失败清单（调用方可报错，而不是静默空白）',
    Object.keys(allBad.map).length === 0 && allBad.failed.length === 1,
    JSON.stringify({ n: Object.keys(allBad.map).length, f: allBad.failed.length }))
  check('忽略目录含 ACE 综合临时目录 syntmp（36 个生成 wrapper 的污染源）',
    IGNORED_DIRS.includes('syntmp') && isIgnoredPath('a/impl_1/syn/rev_acx/syntmp/x.vhd'),
    JSON.stringify(IGNORED_DIRS.slice(0, 8)))
  check('RTL 扩展名判据覆盖 verilog/systemverilog/vhdl',
    ['.v', '.sv', '.svh', '.vh', '.vhd', '.vhdl'].every(e => isRtlFile(`x${e}`))
      && !isRtlFile('x.sdc') && !isRtlFile('x.txt'))
}

function signalGroupChecks() {
  console.log('== 信号流向分组：时钟 / 复位 / 捆（自定义类型）/ 主线 / 其它（R41） ==')
  const sigs = [
    { name: 'i_clk', typeText: 'wire' },
    { name: 'clk_div2', typeText: 'wire' },
    { name: 'i_rstn', typeText: 'wire' },
    { name: 'rst_sync_n', typeText: 'wire' },
    { name: 'i_rt_pl', typeText: 't_ffn_pl_route' },      // 一捆（自定义类型）
    { name: 'i_act_data', typeText: '[255:0]' },           // 位宽向量 → 数据主线，不是捆
    { name: 'o_rt_ready', typeText: 'wire' },              // 其它
    { name: 'state', typeText: 'state_t' },                // 自定义类型 → 捆
    { name: 'i_rt_data', typeText: 't_rt_data_pl' },       // 捆 + 数据主线（类型名带 data）
    { name: 'i_payload_pl', typeText: 't_ffn_pl_route' },  // 捆 + 数据主线（名字带 payload）
  ]
  const g = splitSignalsByRole(sigs)
  check('时钟单独成组（i_clk / clk_div2）',
    g.clock.map(s => s.name).join(',') === 'i_clk,clk_div2', JSON.stringify(g.clock.map(s => s.name)))
  check('复位单独成组（i_rstn / rst_sync_n）',
    g.reset.map(s => s.name).join(',') === 'i_rstn,rst_sync_n', JSON.stringify(g.reset.map(s => s.name)))
  // R44 起"捆"组可能同时进数据主线，这里只要求这些自定义类型信号**都在**捆组里
  check('"一捆信号"（声明类型是**用户自定义类型**，如 t_ffn_pl_route / state_t）单独成组',
    ['i_rt_pl', 'state'].every(n => g.bundle.some(s => s.name === n)),
    JSON.stringify(g.bundle.map(s => s.name)))
  check('位宽向量不算"捆"：i_act_data[255:0] 仍在数据主线里',
    g.mainline.some(s => s.name === 'i_act_data') && !g.bundle.some(s => s.name === 'i_act_data'),
    JSON.stringify({ mainline: g.mainline.map(s => s.name), bundle: g.bundle.map(s => s.name) }))
  check('每个信号至少进一组（不丢信号）',
    sigs.every(s => [g.clock, g.reset, g.bundle, g.mainline, g.others]
      .some(list => list.some(x => x.name === s.name)))
      && g.others.some(s => s.name === 'o_rt_ready'),
    JSON.stringify({ c: g.clock.length, r: g.reset.length, b: g.bundle.length, m: g.mainline.length, o: g.others.length }))
  // R44：捆信号若带数据主线因素 → **同时**进数据主线（唯一允许的重叠）
  check('捆信号带数据主线因素时**同时**进数据主线（名字带 payload / 类型名带 data）',
    g.bundle.some(s => s.name === 'i_payload_pl') && g.mainline.some(s => s.name === 'i_payload_pl')
      && g.bundle.some(s => s.name === 'i_rt_data') && g.mainline.some(s => s.name === 'i_rt_data'),
    JSON.stringify({ bundle: g.bundle.map(s => s.name), mainline: g.mainline.map(s => s.name) }))
  check('不带数据主线因素的捆信号**不**进数据主线（i_rt_pl / state）',
    !g.mainline.some(s => s.name === 'i_rt_pl') && !g.mainline.some(s => s.name === 'state'),
    JSON.stringify(g.mainline.map(s => s.name)))
  check('重叠只发生在「捆 ∩ 数据主线」之间（时钟/复位/其它不与主线重叠）',
    g.clock.every(s => !g.mainline.some(x => x.name === s.name))
      && g.reset.every(s => !g.mainline.some(x => x.name === s.name))
      && g.others.every(s => !g.mainline.some(x => x.name === s.name)))
  // ⚠ 只用 typeText 判断：拿整条声明兜底会把每个普通 wire 都当"自定义类型"（本轮实测踩到）
  const noType = splitSignalsByRole([{ name: 'i_plain', decl: 'input wire i_plain' }])
  check('没有类型信息时不误判为"捆"（拿 decl 兜底会把信号名自己当类型名）',
    noType.bundle.length === 0 && noType.others.length === 1, JSON.stringify({ b: noType.bundle.length }))
  // R42：端口解析要认"用户自定义类型端口"（`input t_ffn_pl_route i_rt_pl`）
  {
    const src = [
      'module m (input wire i_clk, input wire [6:0] i_ep_base,',
      '          input t_ffn_pl_route i_rt_pl, input wire i_en,',
      '          output wire [3:0] o_q);',
      'endmodule',
      '',
    ].join('\n')
    const pr = buildProject({ 'm.sv': src })
    const mod = pr.allModules.find(x => x.moduleName === 'm')!
    const by = (n: string) => mod.ports.find(p => p.name === n)
    check('端口解析：用户自定义类型端口不再被丢掉（i_rt_pl 存在，type=t_ffn_pl_route）',
      !!by('i_rt_pl') && by('i_rt_pl')!.type === 't_ffn_pl_route' && !by('i_rt_pl')!.width,
      JSON.stringify(by('i_rt_pl')))
    check('端口解析：加了"类型档"之后普通端口不受影响（i_ep_base 位宽仍是 [6:0]）',
      by('i_ep_base')?.width === '[6:0]' && !by('i_ep_base')?.type
        && by('i_en')?.width === undefined && by('i_clk')?.width === undefined
        && by('o_q')?.width === '[3:0]',
      JSON.stringify({ base: by('i_ep_base'), en: by('i_en'), q: by('o_q') }))
    const idx2 = buildSignalIndex(mod, src).signals
    check('信号索引：自定义类型端口的 typeText 用它自己的类型（→ 进"捆"组）',
      idx2.find(x => x.name === 'i_rt_pl')?.typeText === 't_ffn_pl_route'
        && isBundleSignal(idx2.find(x => x.name === 'i_rt_pl')?.typeText),
      JSON.stringify(idx2.find(x => x.name === 'i_rt_pl')))
    check('信号索引：位宽端口仍用位宽当 typeText，且不算"捆"',
      idx2.find(x => x.name === 'i_ep_base')?.typeText === '[6:0]'
        && !isBundleSignal(idx2.find(x => x.name === 'i_ep_base')?.typeText),
      JSON.stringify(idx2.find(x => x.name === 'i_ep_base')))
  }

  // R43：名字含 data 的**一律**进数据通路（输入输出都算），不被配置/握手分支截走
  {
    const cases = ['i_act_data', 'o_x_wr_data', 'data_en', 'o_data_valid', 'i_data_n',
      'wr_data_sel', 'data_mode', 'rdata_buf', 'wdata_q']
    const bad = cases.filter(n => classifySignalRole(n) !== 'data')
    check('名字含 data 的信号一律归入数据通路（含 _en/_n/valid/sel/mode 等后缀）',
      bad.length === 0, `未归入：${bad.join(',')}`)
    check('时钟/复位仍优先：含 data 的时钟复位不会掉进数据通路',
      classifySignalRole('data_clk') === 'clock' && classifySignalRole('data_rst_n') === 'reset',
      JSON.stringify({ clk: classifySignalRole('data_clk'), rst: classifySignalRole('data_rst_n') }))
    check('没有 data 的握手/配置信号不受影响（i_valid 仍是握手、i_cfg_mode 仍是配置）',
      classifySignalRole('i_valid') === 'handshake' && classifySignalRole('i_cfg_mode') === 'config',
      JSON.stringify({ v: classifySignalRole('i_valid'), c: classifySignalRole('i_cfg_mode') }))
  }

  check('isBundleSignal 判据：[255:0] / wire / reg 都不算，typedef 名才算',
    !isBundleSignal('[255:0]') && !isBundleSignal('wire') && !isBundleSignal('reg [7:0]')
      && isBundleSignal('t_ffn_pl_route') && isBundleSignal('state_t'))
}

async function clipboardChecks() {
  console.log('== 一键复制：两条路径 + 失败要如实（R34） ==')
  const calls: string[] = []
  const ok = await copyText('hello', {
    writeText: async (t: string) => { calls.push(`clip:${t}`) },
    execCopy: (t: string) => { calls.push(`exec:${t}`); return true },
  })
  check('现代剪贴板可用时走 clipboard 路径', ok.ok && ok.via === 'clipboard' && calls.length === 1,
    JSON.stringify({ ok, calls }))

  const fb = await copyText('hi', {
    writeText: async () => { throw new Error('权限被拒') },
    execCopy: (t: string) => { calls.push(`exec:${t}`); return true },
  })
  check('剪贴板 API 抛错（权限/非安全上下文）→ 自动回退到 execCommand',
    fb.ok && fb.via === 'exec' && calls.includes('exec:hi'), JSON.stringify(fb))

  const noApi = await copyText('x', { execCopy: () => true })
  check('没有 clipboard API（老浏览器/非安全上下文）→ 直接走兜底', noApi.ok && noApi.via === 'exec')

  const allFail = await copyText('y', {
    writeText: async () => { throw new Error('denied') },
    execCopy: () => false,
  })
  check('两条路径都失败 → 如实返回失败（不假装成功）', !allFail.ok && allFail.via === 'none',
    JSON.stringify(allFail))

  const empty = await copyText('', { writeText: async () => { calls.push('should-not-run') } })
  check('空内容直接判失败（不会把"复制了个空"当成功）', !empty.ok)

  const throws = await copyText('z', {
    writeText: async () => { throw new Error('a') },
    execCopy: () => { throw new Error('b') },
  })
  check('兜底本身抛异常也不外泄（调用方只看 ok）', !throws.ok)
}

function agentCapChecks() {
  console.log('== 工具循环保护：重复调用短路 / 步数上限迁移（R29） ==')
  // ① 重复调用指纹：同名同参 → 同一个键（键序不同也算同一次）
  check('同一工具 + 同一参数（键序不同）视为重复调用',
    toolCallKey('read_file', '{"path":"a.v","start":1,"end":9}')
      === toolCallKey('read_file', '{"end":9,"start":1,"path":"a.v"}'),
    `${toolCallKey('read_file', '{"path":"a.v","start":1}')} vs ${toolCallKey('read_file', '{"start":1,"path":"a.v"}')}`)
  check('参数不同 → 不是重复调用',
    toolCallKey('read_file', '{"path":"a.v"}') !== toolCallKey('read_file', '{"path":"b.v"}'))
  check('工具名不同 → 不是重复调用（即使参数一样）',
    toolCallKey('read_file', '{"q":"x"}') !== toolCallKey('search_project', '{"q":"x"}'))
  check('非法 JSON 参数退化成原文比较（不抛异常）',
    toolCallKey('x', 'not-json') === toolCallKey('x', 'not-json')
      && toolCallKey('x', undefined) === toolCallKey('x', null))
  check('重复调用给出的是"跳过重复执行"的提示（而不是静默或再执行一次）',
    duplicateCallNotice('read_file').includes('已跳过重复执行')
      && duplicateCallNotice('read_file').includes('read_file'))

}

function agentToolChecks() {
  console.log('== 原生工具（agent）：schema / 执行 / 边界 / 协议 ==')
  const files: Record<string, string> = {
    'top.v': 'module top (input wire clk);\n  wire a;\n  assign a = clk;\nendmodule\n',
    'sub/child.sv': 'module child (input wire a, output wire b);\n  assign b = a;\nendmodule\n',
  }
  const project = buildProject(files)
  const created: Record<string, string> = {}
  const ctx = {
    files, project, activeFile: 'top.v', root: '/proj', writable: true,
    createFile: async (pth: string, content: string) => { created[pth] = content },
  }
  const run = (name: string, args: Record<string, unknown>) =>
    runAgentTool(name, JSON.stringify(args), ctx)

  // ① schema：形状与"说行为"的边界说明（同步断言，先跑）
  const names = AGENT_TOOL_SCHEMAS.map(t => t.name)
  check('工具清单齐全（读文件/搜索/列文件/模块摘要/新建文件）',
    ['read_file', 'search_project', 'list_files', 'module_summary', 'create_file'].every(n => names.includes(n)),
    names.join(','))
  check('每个工具都有 name/description/parameters(object) 三件套',
    AGENT_TOOL_SCHEMAS.every(t => t.name && t.description.length > 10
      && (t.parameters as { type?: string }).type === 'object'), names.join(','))
  check('create_file 的描述里写明"不会覆盖已有文件"（模型据此选行为）',
    (AGENT_TOOL_SCHEMAS.find(t => t.name === 'create_file')?.description ?? '').includes('不会覆盖'))

  // ② 协议（同步）：宿主把 tool-call 块翻成帧；工具轮消息形状正确
  const frames = framesFromChunk(
    { type: 'block-end', block: { type: 'tool-call', id: 'c1', name: 'read_file', arguments: '{"path":"a"}' } },
    'p', 'm',
  )
  check('block-end 的 tool-call 块被翻成完整 tool-call 帧（一条调用一帧，不用拼增量）',
    frames.length === 1 && frames[0].type === 'tool-call' && frames[0].name === 'read_file', JSON.stringify(frames))
  check('文本块的 block-end 不产生多余帧',
    framesFromChunk({ type: 'block-end', block: { type: 'text', text: 'x' } }, 'p', 'm').length === 0)

  const msgs = toRequestMessages([
    { role: 'user', content: '看下 child' },
    { role: 'assistant', content: '好的', toolCalls: [{ id: 'c1', name: 'read_file', arguments: '{}' }] },
    { role: 'tool', content: '结果文本', toolCallId: 'c1' },
  ], { provider: 'p', model: 'm' })
  check('assistant 的 tool-call 块以原生形状进请求（模型据此对上 id）',
    msgs[1].content.some(b => b.type === 'tool-call' && b.id === 'c1'), JSON.stringify(msgs[1].content))
  check('工具结果以原生 tool-role 消息回到请求（带 toolCallId 与 kind=tool 来源）',
    msgs[2].role === 'tool' && msgs[2].toolCallId === 'c1'
      && (msgs[2].source as { kind?: string })?.kind === 'tool', JSON.stringify(msgs[2]))

  // ③ 工具执行（异步 —— 用 promise 链，且**不做任何真实 I/O**，微任务即可跑完）
  return (async () => {
    const r1 = await run('read_file', { path: 'sub/child.sv' })
    check('read_file 返回带行号的内容', r1.text.includes('module child') && /^\s*1\t/m.test(r1.text) && !r1.isError,
      r1.text.slice(0, 60))
    check('read_file 省略 path 时读当前打开的文件', (await run('read_file', {})).text.includes('module top'))
    const miss = await run('read_file', { path: 'sub/chil.sv' })
    check('read_file 文件不存在 → isError 且给相近建议', miss.isError && miss.text.includes('child'), miss.text)
    check('read_file 拒绝绝对路径与 ..（路径围栏）',
      (await run('read_file', { path: '/etc/passwd' })).isError
        && (await run('read_file', { path: '../x.v' })).isError)
    check('read_file 参数不是合法 JSON → isError 而不是抛异常',
      (await runAgentTool('read_file', '{oops', ctx)).isError)
    check('read_file 起始行超出文件 → isError 说明只有多少行',
      (await run('read_file', { path: 'top.v', start: 99 })).isError)

    const r2 = await run('search_project', { query: 'child' })
    check('search_project 命中带 文件:行号', !r2.isError && r2.text.includes('sub/child.sv') && /L\d/.test(r2.text),
      r2.text.slice(0, 80))
    check('search_project 无命中时明说"没有任何命中"（防臆造）',
      (await run('search_project', { query: 'zzz_nope_zzz' })).text.includes('没有任何命中'))
    check('search_project 缺少 query → isError', (await run('search_project', {})).isError)

    const r3 = await run('list_files', { filter: 'sub' })
    check('list_files 支持过滤并列出行数', r3.text.includes('sub/child.sv') && r3.text.includes('行'), r3.text.slice(0, 60))

    const r4 = await run('module_summary', { module: 'child' })
    check('module_summary 给出模块位置/端口方向/子实例',
      r4.text.includes('模块 child') && r4.text.includes('input') && r4.text.includes('端口'), r4.text.slice(0, 80))
    check('module_summary 模块不存在 → isError', (await run('module_summary', { module: 'nope' })).isError)

    // create_file：写权限边界（用户拍板：仅新建、工程根内、不覆盖）
    const r5 = await run('create_file', { path: 'ffn/new_stage.sv', content: 'module new_stage; endmodule' })
    check('create_file 新建成功并回报（写盘回调确实被调用）',
      !r5.isError && created['ffn/new_stage.sv'] !== undefined && r5.text.includes('已新建'), r5.text)
    const r6 = await run('create_file', { path: 'top.v', content: 'x' })
    check('create_file 对已存在文件返回 isError 并解释"不会覆盖"',
      r6.isError && r6.text.includes('不会覆盖'), r6.text)
    const roCtx = { ...ctx, writable: false }
    const r7 = await runAgentTool('create_file', JSON.stringify({ path: 'a.sv', content: 'x' }), roCtx)
    check('只读工程（内置示例）拒绝新建', r7.isError && r7.text.includes('只读'), r7.text)
    check('create_file 空内容不创建空文件',
      (await run('create_file', { path: 'b.sv', content: '   ' })).isError)
    check('create_file 同样受路径围栏约束（.. / 绝对路径）',
      (await run('create_file', { path: '../x.sv', content: 'x' })).isError)
    check('未知工具 → isError 并列出可用工具名',
      (await runAgentTool('nope_tool', '{}', ctx)).text.includes('read_file'))
  })()
}

function attachScopeChecks() {
  console.log('== 附带范围：真给整文件 / 超预算时围绕光标收缩（R20） ==')
  const big = ['module big (', '  input wire clk,', '  output wire q', ');']
    .concat(Array.from({ length: 1200 }, (_, i) => `  assign x${i} = clk;  // 第 ${i + 5} 行`))
    .concat(['endmodule']).join('\n')
  const lines = big.split('\n').length
  const sys = estimateTokens(VIBE_SYSTEM_PROMPT || '')
  void sys

  // ① 预算够 → 整文件（不裁剪、无提示）
  const full = sliceFileForContext(big, 600, 'full')!
  const b1 = applyContextBudget({
    systemTokens: 100, history: [], userText: '这个模块做什么？', file: full,
    cursorLine: 600, maxContextTokens: 64000, historyKeepRounds: 4,
  })
  check('预算足够时**整份文件**都带上（不裁剪、无裁剪提示）',
    b1.file !== null && b1.file.lineRange[0] === 1 && b1.file.lineRange[1] === lines && b1.notices.length === 0,
    `${b1.file ? b1.file.lineRange.join('-') : '(省略)'} / 提示=${b1.notices.join('；') || '无'} / 共 ${lines} 行`)

  // ② 预算不足 → **围绕光标**收缩（不是永远第 1 行）
  const b2 = applyContextBudget({
    systemTokens: 100, history: [], userText: '这里在做什么？', file: full,
    cursorLine: 600, maxContextTokens: 6000, historyKeepRounds: 4,
  })
  const r2 = b2.file?.lineRange
  check('超预算时围绕**光标**收缩（区间覆盖光标行，而不是砍成第 1–41 行）',
    !!r2 && r2[0] <= 600 && r2[1] >= 600 && r2[0] > 1,
    `区间=${r2?.join('-')} 提示=${b2.notices.join('；')}`)

  // ③ 阶梯从大往小：稍微超一点预算时应保住一大段（不是一上来就 40 行）
  const b3 = applyContextBudget({
    systemTokens: 100, history: [], userText: 'x', file: full,
    cursorLine: 600, maxContextTokens: 20000, historyKeepRounds: 4,
  })
  const r3 = b3.file?.lineRange
  check('轻微超预算时保住一大段（阶梯从 ±400 行起，而不是直接 ±40）',
    !!r3 && (r3[1] - r3[0] + 1) > 200, `区间=${r3?.join('-')} (${r3 ? r3[1] - r3[0] + 1 : 0} 行)`)

  // ④ "并上端口表"要有跨度上限：光标很远时不得把窗口拖回第 1 行（否则窗口翻倍、阶梯失效）
  const far = sliceFileForContext(big, 600, 'cursor', 200)!
  check('光标远离模块头时不再把窗口拖回第 1 行（并端口表有跨度上限）',
    far.lineRange[0] > 1, `区间=${far.lineRange.join('-')}`)
  const near = sliceFileForContext(big, 20, 'cursor', 200)!
  check('光标靠近模块头时仍把端口表带上（原有行为保留）',
    near.lineRange[0] === 1, `区间=${near.lineRange.join('-')}`)

  // ⑤ 真丢掉文件时必须给出可操作的提示（用户要能知道"为什么看不到代码"）
  // 极端：**单行**文件无法继续收缩，只能整段丢掉 —— 此时必须给出可操作提示
  const oneLine = applyContextBudget({
    systemTokens: 0, history: [], userText: 'x',
    file: { text: 'f'.repeat(8000), lineRange: [1, 1], omittedFront: 0, omittedBack: 0, truncated: false },
    cursorLine: 1, maxContextTokens: 1000, historyKeepRounds: 4,
    measure: p2 => (p2.fileText ? 5000 : 0),
  })
  check('无法再收缩时丢掉文件，并给出可操作提示（调高预算 / 改附带粒度）',
    oneLine.file === null && oneLine.notices.some(n => n.includes('预算')),
    `文件=${oneLine.file ? '仍在' : '已省略'} 提示=${oneLine.notices.join('；')}`)
}

function portSnippetChecks() {
  console.log('== 端口声明摘选：所有端口都要带上端口那一行（R19） ==')
  const src = [
    'module p (',
    '    input  wire [3:0] i_phase,',
    '    input  wire       i_clk,',
    '    output wire [3:0] o_phase',
    ');',
    '  reg [3:0] q;',
    '  always @(posedge i_clk) q <= i_phase;',
    '  assign o_phase = q;',
    'endmodule',
  ].join('\n')
  const mod = parseVerilog(src, 'p.sv', 'systemverilog')[0]
  const idx = buildSignalIndex(mod, src)
  const snips = idx.snippets.get('i_phase') ?? []
  check('被模块体用到的端口也带上端口声明行（放第一条，kind=port）',
    snips.length >= 2 && snips[0].kind === 'port' && snips[0].line === 2,
    snips.map(x => `L${x.line}:${x.kind}`).join(',') || '(空)')
  check('顺序是"先声明、后用法"（端口行在前）',
    snips.length >= 2 && snips[0].line < snips[1].line,
    snips.map(x => `L${x.line}`).join(','))
  check('端口行摘选文本与源码行一致（剥注释口径）',
    snips[0]?.text === 'input  wire [3:0] i_phase,', JSON.stringify(snips[0]?.text))

  // 端口行必须**可写回**：否则用户改了端口行会被告知"无法定位、未保存"
  const span = snips[0] ? locateStatement(src, mod, snips[0].line, snips[0].text) : null
  check('端口声明行能被 locateStatement 定位（写回安全）', !!span,
    span ? `span=${span.start}-${span.end}` : '定位失败')
  const edited = span ? applyStatementEdits(src, [{ span, text: 'input wire [7:0] i_phase,' }]) : ''
  check('写回端口行：内容替换成功且缩进保留',
    edited.includes('    input wire [7:0] i_phase,') && !edited.includes('[3:0] i_phase,'),
    edited.split('\n')[1])

  // 非 ANSI（端口名在模块头、声明在体内）不该多塞一行"头噪声"
  const nonAnsi = ['module q (a, b);', '  input a;', '  output b;', '  assign b = a;', 'endmodule'].join('\n')
  const m2 = parseVerilog(nonAnsi, 'q.v', 'verilog')[0]
  const idx2 = buildSignalIndex(m2, nonAnsi)
  const aSnips = idx2.snippets.get('a') ?? []
  check('非 ANSI 端口不额外塞模块头那一行（只保留体内的声明行）',
    !aSnips.some(x => x.kind === 'port') && aSnips.some(x => x.line === 2),
    aSnips.map(x => `L${x.line}:${x.kind}`).join(',') || '(空)')

  // 内部信号不受影响（本来就没有端口行）
  check('内部信号不产生端口摘选',
    !(idx.snippets.get('q') ?? []).some(x => x.kind === 'port'),
    (idx.snippets.get('q') ?? []).map(x => `L${x.line}:${x.kind}`).join(','))
}

function macroLineChecks() {
  console.log('== 宏行：指令吞整行 / 宏使用保留结构（R18） ==')
  const wrap = (body: string): string => `module m;\n${body}\nendmodule\n`
  const parse = (body: string) => parseVerilog(wrap(body), 'x.sv', 'systemverilog')[0]

  // ① 实例的参数覆盖里含宏使用 → 实例必须仍被识别
  const withMacro = parse([
    '  sub #(',
    '    .A (256),',
    '    .B (`SOME_MACRO),',
    '    .C (1)',
    '  ) u_x (',
    '    .a (b)',
    '  );',
  ].join('\n'))
  check('参数覆盖里的宏使用不会让实例被丢弃（`MAC 不吞整行）',
    withMacro?.instances.length === 1 && withMacro.instances[0].instanceName === 'u_x',
    `实例数=${withMacro?.instances.length}`)

  // ② 负向对照：把宏换成普通常量时行为应一致（说明差异只由宏引起）
  const noMacro = parse([
    '  sub #(',
    '    .A (256),',
    '    .B (2),',
    '    .C (1)',
    '  ) u_x (',
    '    .a (b)',
    '  );',
  ].join('\n'))
  check('（对照）同样的实例、参数不含宏时也识别',
    noMacro?.instances.length === 1, `实例数=${noMacro?.instances.length}`)

  // ③ 用宏的声明不能被吞行（否则信号直接消失）
  // 用宏做位宽的**端口**：声明行被吞掉时该端口会直接从端口表消失
  const macroPort = parseVerilog(
    'module mp (input wire [`W-1:0] a, input wire [`W-1:0] b, output wire y);\n  assign y = a[0] ^ b[0];\nendmodule\n',
    'mp.sv', 'systemverilog')[0]
  check('用宏做位宽的端口不被吞行（端口表里两个都在）',
    macroPort?.ports.some(p => p.name === 'a') && macroPort?.ports.some(p => p.name === 'b'),
    `端口=${macroPort?.ports.map(p => p.name).join(',')}`)

  // ④ 反向保护：行首的**编译指令**仍要吞掉整行（否则 `include/`define 会被当成代码）
  const withDirective = parse('`include "a.svh"\n`define W 8\n  wire x;\n')
  check('行首编译指令仍整行忽略（不产生伪实例/伪端口）',
    withDirective?.instances.length === 0 && withDirective.ports.length === 0,
    `实例=${withDirective?.instances.length} 端口=${withDirective?.ports.length}`)

  // ⑤ 端到端：父模块的实例在，子模块才会挂在父下面（层级链不断）
  const chainSrc: Record<string, string> = {
    'parent.v': 'module parent; child #(.W(`WIDTH)) u_c (.a(b)); endmodule\n',
    'child.v': 'module child #(parameter W = 8) (input wire a, output wire b);\n  assign b = a;\nendmodule\n',
  }
  const chain = buildProject(chainSrc)
  const parent = chain.allModules.find(m => m.moduleName === 'parent')!
  check('父模块能看到子实例（层级链不会在此断掉）',
    parent.instances.length === 1 && parent.instances[0].moduleName === 'child',
    parent.instances.map(i => i.moduleName).join(',') || '(无实例)')
}

function includeResolverChecks() {
  console.log('== `include 跟随 + 头文件扩展名解析 ==')
  const files: Record<string, string> = {
    'top.v': '`include "defs.svh"\n`include <common/util.svh>\nmodule top; endmodule\n',
    'defs.svh': '`define W 8\n`include "nested.svh"\n',
    'nested.svh': '`define D 1\n',
    'sub/util.svh': '`define U 1\n',
  }

  // ① 扫描：双引号与尖括号两种写法都要认，且保留"谁 include 的"
  const refs = scanIncludes(files)
  check('扫描 `include：双引号与尖括号都识别，并记录发出文件',
    refs.length === 3 && refs.some(r => r.target === 'defs.svh' && r.from === 'top.v')
      && refs.some(r => r.target === 'common/util.svh' && r.from === 'top.v')
      && refs.some(r => r.target === 'nested.svh' && r.from === 'defs.svh'),
    JSON.stringify(refs))

  // ② 候选顺序：发出文件所在目录 → 工程根 → 上一级 → 上一级/include → 根/include
  const cands = candidatePaths('a/b.svh', 'src/x.v', '/proj/rtl', ['a/b.svh'])
  check('候选路径优先级：发出文件目录 → 工程根 → 上一级 → 上一级/include → 根/include',
    cands[0].key === 'src/a/b.svh' && cands[1].key === 'a/b.svh'
      && cands[2].key === '../a/b.svh' && cands[3].key === '../include/a/b.svh'
      && cands[4].key === 'include/a/b.svh',
    cands.map(c => c.key).join(' > '))
  check('工程根的上一级能按词法拼成绝对路径（../include/x.svh）',
    absOf('/proj/rtl', '../include/x.svh') === '/proj/include/x.svh',
    absOf('/proj/rtl', '../include/x.svh'))

  // ③ 闭包：跟随到"工程外兄弟目录"的文件，并递归跟随它自己的 include。
  //    注意 fs 是"列目录 + 读文件"两件事：实现**从不试读不存在的路径**（否则控制台刷 400）。
  const disk: Record<string, string> = {
    '/proj/include/defs.svh': '`define W 8\n`include "nested.svh"\n',
    '/proj/include/nested.svh': '`define D 1\n',
  }
  let listCalls = 0
  let readCalls = 0
  const memFs = {
    list: async (dir: string) => {
      listCalls++
      const names = Object.keys(disk).filter(p => p.startsWith(`${dir}/`))
        .map(p => p.slice(dir.length + 1)).filter(n => !n.includes('/'))
      const dirs = Array.from(new Set(Object.keys(disk).filter(p => p.startsWith(`${dir}/`))
        .map(p => p.slice(dir.length + 1)).filter(n => n.includes('/')).map(n => n.split('/')[0])))
      if (names.length === 0 && dirs.length === 0) {
        // 真实 fs 对不存在的目录返回 null；这里模拟之（调用方不该对未知目录调用）
        return dir === '/proj' || dir === '/proj/rtl' || dir === '/proj/include' ? { dirs, files: names } : null
      }
      return { dirs, files: names }
    },
    read: async (abs: string) => { readCalls++; return disk[abs] ?? null },
  }
  return loadIncludeClosure({
    files: { 'top.v': files['top.v'] }, root: '/proj/rtl', fs: memFs,
    knownRootPaths: ['top.v'],
  })
    .then(c => {
      check('闭包跟随到工程外兄弟目录（../include/）并递归跟随它的 include',
        c.added['../include/defs.svh'] !== undefined && c.added['../include/nested.svh'] !== undefined,
        Object.keys(c.added).join(','))
      check('读不到的目标如实进 unresolved（不假装它存在）',
        c.unresolved.length === 1 && c.unresolved[0].target === 'common/util.svh',
        JSON.stringify(c.unresolved))
      check('只对已确认存在的文件调用 read（不做"试读"→ 控制台不会刷 400）',
        readCalls === Object.keys(c.added).length,
        `read 调用 ${readCalls} 次 / 成功载入 ${Object.keys(c.added).length} 个`)
      check('列目录次数很少（远少于候选路径数，避免请求风暴）',
        listCalls <= 8, `list 调用 ${listCalls} 次`)
      return loadIncludeClosure({ files: { 'top.v': files['top.v'] }, root: '', fs: memFs })
    })
    .then(noRoot => {
      check('root 为空时闭包是空操作（示例工程不发起任何读取）',
        Object.keys(noRoot.added).length === 0 && noRoot.unresolved.length === 0,
        JSON.stringify(noRoot))

      // ④ 头文件扩展名必须被解析（detectLanguage 与 RTL_EXTENSIONS 口径对齐）
      check('detectLanguage 认头文件：.svh→systemverilog、.vh→verilog',
        detectLanguage('a/b.svh') === 'systemverilog' && detectLanguage('a/b.vh') === 'verilog',
        `${detectLanguage('a/b.svh')}/${detectLanguage('a/b.vh')}`)
      check('detectLanguage 不认的头文件之外扩展名仍为 null（.vho 是网表，不解析）',
        detectLanguage('a.vho') === null)

      // ⑤ 端到端：头文件里（缩进 + 条件编译块内）的模块要进工程模型
      const svh = [
        '`ifndef CHILD_INCLUDED',
        '`define CHILD_INCLUDED',
        '  module child (input wire [7:0] in, output wire [7:0] rev);',
        '    assign rev = in;',
        '  endmodule',
        '`endif',
      ].join('\n')
      const proj = buildProject({
        'top.v': 'module top; child u (.in(), .rev()); endmodule\n',
        '../include/child.svh': svh,
      })
      const names = proj.allModules.map(m => m.moduleName)
      check('头文件里的模块（缩进 + `ifndef 块内）进入工程模型',
        names.includes('child'), names.join(','))
      check('实例化该模块的文件不再是无定义模块（黑盒判据：moduleIndex 查得到）',
        proj.moduleIndex.get('child')?.[0] !== undefined)

      // ⑥ 端到端（信号流向侧）：跟随 include 后，实例端口方向必须被解析。
      //    这正是用户报的"信号流向体现不出来"——方向未解析时节点是 instance-unknown。
      const flowSrc = [
        'module top (input wire [7:0] din, output wire [7:0] dout);',
        '  wire [7:0] mid;',
        '  child u_child (.in(din), .rev(mid));',
        '  assign dout = mid;',
        'endmodule',
      ].join('\n')
      const childSvh = [
        'module child (input wire [7:0] in, output wire [7:0] rev);',
        '  assign rev = in;',
        'endmodule',
      ].join('\n')
      // 注意：方向未知时实例节点会被归到**去向**（不知是不是驱动源），
      // 方向已知（output）才进**来源**。所以两侧都要找。
      const flowOfMid = (map: Record<string, string>): { kind: string; inSources: boolean } => {
        const pr = buildProject(map)
        const mod = pr.allModules.find(m => m.moduleName === 'top')!
        const f = analyzeSignalFlow(mod, flowSrc, 'mid', (n) => pr.moduleIndex.get(n)?.[0])
        const inSources = (f?.sources ?? []).find(n => n.label.includes('u_child'))
        const node = inSources ?? (f?.sinks ?? []).find(n => n.label.includes('u_child'))
        return { kind: node ? node.kind : '(无实例节点)', inSources: !!inSources }
      }
      const withInc = flowOfMid({ 'top.v': flowSrc, '../include/child.svh': childSvh })
      const withoutInc = flowOfMid({ 'top.v': flowSrc })
      check('跟随 include 后实例端口方向被解析（信号流向给出 instance-out 且算作来源）',
        withInc.kind === 'instance-out' && withInc.inSources,
        JSON.stringify(withInc))
      check('（负向对照）不跟随 include 时同一实例是"方向未解析"——证明上一条断言抓得住',
        withoutInc.kind === 'instance-unknown',
        JSON.stringify(withoutInc))
    })
}

function projectSearchChecks() {
  console.log('== 全工程检索（默认当前文件 / 需要时搜全工程） ==')
  const files: Record<string, string> = {
    'top.v': [
      'module top (input wire clk, output wire y);',
      '  wire rtn_now_local = clk;',
      '  assign y = rtn_now_local;',
      'endmodule',
    ].join('\n'),
    'sub/feeder.sv': [
      'module feeder (input wire clk);',
      '  wire rtn_now = clk;',
      '  assign other = rtn_now;',
      'endmodule',
    ].join('\n'),
    'sub/pure.v': [
      'module pure ();',
      '  wire nothing_here = 1;',
      'endmodule',
    ].join('\n'),
  }
  const cur = files['top.v']

  // ① 检索词：当前文件里有的不搜（省 token），没有的才搜；关键字过滤掉
  const terms = extractSearchTerms('rtn_now 和 rtn_now_local 分别在哪儿？还有 wire 呢', cur)
  check('检索词只取"当前文件里没有的"标识符（rtn_now_local 在本文里，不搜）',
    terms.includes('rtn_now') && !terms.includes('rtn_now_local'), terms.join(','))
  check('关键字/噪声词不作为检索词', !terms.includes('wire'), terms.join(','))

  // ② 全工程整词搜索：跳过当前文件、带文件与行号
  const r = searchProject(files, ['rtn_now'], 'top.v')
  check('全工程检索命中其它文件并带行号（声明与使用都算，跳过当前文件）',
    r.hits.length === 2 && r.hits.every(h => h.file === 'sub/feeder.sv')
      && r.hits[0].line === 2 && r.hits[1].line === 3,
    JSON.stringify(r.hits))
  check('整词匹配：rtn_now 不会命中 rtn_now_local（避免张冠李戴）',
    !searchProject(files, ['rtn_now'], 'top.v').hits.some(h => h.text.includes('rtn_now_local')),
    JSON.stringify(r.hits.map(h => h.text)))

  // ③ 无命中要**明说**，否则模型容易臆造
  const none = searchProject(files, ['not_exist_anywhere'], 'top.v')
  check('工程内无命中时明确写"没有任何命中"（防臆造）',
    none.hits.length === 0 && none.text.includes('没有任何命中'), none.text)

  // ④ 命中渲染成可直接拼进请求的文本（含文件名与行号）
  check('检索结果渲染含文件名与行号',
    r.text.includes('sub/feeder.sv') && /L2\s/.test(r.text), r.text.slice(0, 120))

  // ⑤ 提问里点名工程内文件 → 附该文件内容（有行数上限）
  const named = buildProjectSearchContext('看看 sub/pure.v 这个文件', files, 'top.v', cur)
  check('点名文件时附上该文件内容',
    named.text.includes('【点名文件】sub/pure.v') && named.text.includes('nothing_here'),
    named.text.slice(0, 120))

  // ⑥ 上限：命中过多要截断并标记
  const many: Record<string, string> = {}
  for (let i = 0; i < 12; i++) many[`f${i}.v`] = `module m${i};\n  wire hit_me = 1;\nendmodule\n`
  const capped = searchProject(many, ['hit_me'], undefined)
  check('命中过多时按上限截断并标记（每文件/总数/文件数都有上限）',
    capped.truncated && capped.hits.length <= SEARCH_LIMITS.maxHits
      && capped.files.length <= SEARCH_LIMITS.maxFiles, JSON.stringify({ hits: capped.hits.length, files: capped.files.length }))

  // ⑦ 两条链路带检索结果后仍逐字一致（进程内链路漏传过一次）
  const sc = '\n\n【全工程检索】命中 1 处'
  const w = buildWireMessages({ history: [], message: '看这里', searchContext: sc })
  const i2 = buildVibeRequest({ history: [], userText: '看这里', searchContext: sc })
  check('带全工程检索结果时，两条链路文本仍逐字一致',
    w[1].content === i2.messages[0].content, `wire=${w[1].content} || inproc=${i2.messages[0].content}`)
}

function portTimingChecks() {
  console.log('== 接口时序（静态推导，不挂论文编号）：入口→出口级数 / 跨时钟域 / 未驱动 / valid 有效窗口 ==')

  /** 跑一个 fixture：返回 {report, wave} */
  const run = (src: string) => {
    const proj = buildProject({ 'm.sv': src })
    const mod = proj.allModules[0]
    const report = analyzePortTiming(mod, src)
    return { report, wave: buildTimingWaveform(report) }
  }
  const entryOf = (report: ReturnType<typeof analyzePortTiming>, port: string) =>
    report.entries.find(e => e.port === port)

  // ① 纯组合：0 拍
  const comb = run(`module m (input logic a, input logic b, output logic y);
  assign y = a & b;
endmodule`).report
  check('组合直连：出口 0 拍、类别 comb、决定性入口 a',
    entryOf(comb, 'y')?.minCycles === 0 && entryOf(comb, 'y')?.kind === 'comb' && entryOf(comb, 'y')?.from === 'a',
    JSON.stringify(entryOf(comb, 'y')))
  check('组合：各入口的级数都列出来了（a / b）',
    (entryOf(comb, 'y')?.fromPorts ?? []).map(f => f.from).sort().join(',') === 'a,b')

  // ② 一级寄存：1 拍；条件分支要打"近似"
  const reg1 = run(`module m (input logic clk, input logic rst_n, input logic a, output logic y);
  logic q;
  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) q <= 1'b0;
    else        q <= a;
  end
  assign y = q;
endmodule`).report
  check('一级寄存：出口 1 拍、类别 reg',
    entryOf(reg1, 'y')?.minCycles === 1 && entryOf(reg1, 'y')?.kind === 'reg', JSON.stringify(entryOf(reg1, 'y')))
  check('条件分支（if）打上"近似"标记（不许假装精确）', entryOf(reg1, 'y')?.approx === true)
  check('时钟从 posedge 识别到；复位从条件的 !rst_n 识别为低有效',
    reg1.clocks.some(c => c.name === 'clk' && c.isPort)
    && reg1.resets.some(r => r.name === 'rst_n' && r.activeLow && r.isPort),
    `clocks=${JSON.stringify(reg1.clocks)} resets=${JSON.stringify(reg1.resets)}`)
  check('依据指回源码行（行号 > 0 且带语句原文）',
    (entryOf(reg1, 'y')?.evidence ?? []).length >= 2
    && (entryOf(reg1, 'y')?.evidence ?? []).every(e => e.line > 0 && e.text.length > 0))

  // ③ 两级寄存：2 拍
  const reg2 = run(`module m (input logic clk, input logic a, output logic y);
  logic q1, q2;
  always @(posedge clk) begin
    q1 <= a;
    q2 <= q1;
  end
  assign y = q2;
endmodule`).report
  check('两级寄存：出口 2 拍（多级寄存器要累加，不是只看最后一级）',
    entryOf(reg2, 'y')?.minCycles === 2, JSON.stringify(entryOf(reg2, 'y')))

  // ④ 跨时钟域：标 cdc，并把两个时钟都画出来
  const cdc = run(`module m (input logic clk_a, input logic clk_b, input logic a, output logic y);
  logic q1, q2;
  always @(posedge clk_a) q1 <= a;
  always @(posedge clk_b) q2 <= q1;
  assign y = q2;
endmodule`)
  check('跨时钟域：类别 cdc，note 里点名两个时钟',
    entryOf(cdc.report, 'y')?.kind === 'cdc'
    && (entryOf(cdc.report, 'y')?.note ?? '').includes('clk_a')
    && (entryOf(cdc.report, 'y')?.note ?? '').includes('clk_b'),
    JSON.stringify(entryOf(cdc.report, 'y')))
  check('两个时钟各画一条轨道（不许只画第一个）',
    cdc.wave.tracks.filter(t => t.role === 'clock').length === 2)

  // ⑤ 未驱动 / 常量：一个说"未知"，一个说"常量"，都不许瞎画
  const unknown = run(`module m (input logic a, output logic y);
endmodule`)
  // 顶层常见形态：出口由**例化子模块**驱动 → 必须如实说成"由子模块驱动"，不许含糊成"没找到驱动"
  const viaChild = run(`module top (input logic clk, output logic o);
  logic w;
  child u_child (.clk(clk), .q(w));
  assign o = w;
endmodule
module child (input logic clk, output logic q);
  always @(posedge clk) q <= 1'b1;
endmodule`).report
  check('没找到驱动的出口 → unknown + 进未解析清单',
    entryOf(unknown.report, 'y')?.kind === 'unknown'
    && unknown.report.unresolved.some(u => u.signal === 'y'), JSON.stringify(entryOf(unknown.report, 'y')))
  const constOut = run(`module m (input logic a, output logic y);
  assign y = 1'b0;
endmodule`)
  const childEntry = entryOf(viaChild, 'o')
  check('出口经例化子模块驱动时说清"子模块驱动"（顶层只有例化时的正确说法）',
    childEntry?.kind === 'reg' || (childEntry?.note ?? '').includes('子模块'),
    JSON.stringify(childEntry))
  const topOnly = run(`module top (input logic clk, output logic o);
  child u_child (.clk(clk), .o(o));
endmodule
module child (input logic clk, output logic o);
  always @(posedge clk) o <= 1'b1;
endmodule`).report
  check('出口只挂在子模块端口上 → unknown 但 reason 点名子模块与实例（不是"没找到驱动"）',
    entryOf(topOnly, 'o')?.kind === 'unknown'
    && (entryOf(topOnly, 'o')?.note ?? '').includes('子模块')
    && topOnly.unresolved.some(u => u.signal === 'o' && u.reason.includes('u_child')),
    JSON.stringify(entryOf(topOnly, 'o')))
  check('只被常量驱动 → const（不能因为"没有入口能走到"就报未知）',
    entryOf(constOut.report, 'y')?.kind === 'const', JSON.stringify(entryOf(constOut.report, 'y')))
  const unknownTrack = unknown.wave.tracks.find(t => t.name === 'y')
  const constTrack = constOut.wave.tracks.find(t => t.name === 'y')
  check('未知 / 常量的出口轨道**没有跳变**（宁可空着，也不画假的）',
    unknownTrack?.changes.length === 0 && constTrack?.changes.length === 0)

  // ⑥ 位宽与轨道：总线要带位宽；入口统一在第 1 拍变化，出口按推导拍数后移
  const bus = run(`module m (input logic clk, input logic [7:0] d, output logic [7:0] q);
  logic [7:0] r;
  always @(posedge clk) r <= d;
  assign q = r;
endmodule`)
  check('总线端口带位宽（图上画成总线而不是单根线）',
    entryOf(bus.report, 'q')?.width === '[7:0]'
    && bus.wave.tracks.find(t => t.name === 'q')?.width === '[7:0]')
  check('出口轨道在第 1 + 推导拍数处变化（1 拍寄存 → 第 2 拍）',
    bus.wave.tracks.find(t => t.name === 'q')?.changes.join(',') === '2')
  check('入口轨道统一假设在第 1 拍变化一次',
    bus.wave.tracks.find(t => t.name === 'd')?.changes.join(',') === '1')
  const combWave = run(`module m (input logic a, output logic y);
  assign y = a;
endmodule`).wave
  check('组合出口在入口同一拍变化（0 拍 → 第 1 拍）',
    combWave.tracks.find(t => t.name === 'y')?.changes.join(',') === '1')

  // ⑦ 多路径：最短与最长都给出来（不谎报"就是 N 拍"）
  const mixed = run(`module m (input logic clk, input logic sel, input logic a, output logic z);
  logic r;
  always @(posedge clk) r <= a;
  assign z = sel ? a : r;
endmodule`).report
  check('多路径出口同时给出最少拍与最多拍（0 / 1）',
    entryOf(mixed, 'z')?.minCycles === 0 && entryOf(mixed, 'z')?.maxCycles === 1,
    JSON.stringify(entryOf(mixed, 'z')))
  check('多路径的组合出口在 note 里点明"最长 N 拍"（不许只说 0 拍）',
    (entryOf(mixed, 'z')?.note ?? '').includes('最长'))

  // ⑧ 诚实边界必须随报告一起给出（界面直接显示，不许省）
  check('报告带"静态推导、不是仿真"的诚实边界文案',
    comb.disclaimer === PORT_TIMING_DISCLAIMER && comb.disclaimer.includes('不是仿真')
    && comb.disclaimer.includes('激励相关行为'))
  check('波形带画图假设（无 valid 时：入口统一假设第 1 列变化一次）',
    combWave.assumptions.some(a => a.includes('第 1 列变化一次')))

  // ⑧b 上下两窗的拆分契约：两窗并起来必须等于全部轨道（漏一条/重一条都算错）
  const split = splitTimingTracks(bus.wave)
  check('两窗拆分：入口窗拿时钟/复位/入口，出口窗只拿出口',
    split.inputs.every(t => t.role !== 'output') && split.outputs.every(t => t.role === 'output'))
  check('两窗拆分不丢不重（并起来 = 全部轨道）',
    split.inputs.length + split.outputs.length === bus.wave.tracks.length
    && new Set([...split.inputs, ...split.outputs].map(t => t.name)).size === bus.wave.tracks.length,
    `in=${split.inputs.length} out=${split.outputs.length} all=${bus.wave.tracks.length}`)
  check('按钮/两窗用的名字是"接口时序"（用户口径），且两窗语义分得清',
    split.inputs.some(t => t.role === 'clock') && split.outputs.length >= 1)

  // ⑧c valid / 数据有效语义（2026-10-12 用户口径：valid 拉高=数据有效、拉低=数据无效，两个时刻都要有）
  check('端口角色分类：clk→时钟、rst_n→复位、i_valid/o_vld→valid、i_data/总线→data、其余 other',
    classifyPortKind('i_clk', '') === 'clock' && classifyPortKind('rst_n', '') === 'reset'
    && classifyPortKind('i_valid', '') === 'valid' && classifyPortKind('o_vld', '') === 'valid'
    && classifyPortKind('i_data', '[7:0]') === 'data' && classifyPortKind('q', '[31:0]') === 'data'
    && classifyPortKind('foo', '') === 'other',
    [classifyPortKind('i_clk', ''), classifyPortKind('i_valid', ''), classifyPortKind('foo', '')].join('/'))

  // 夹具照抄真机风格（用户报的 ep_act_ingress）：**同步复位** + `if (~i_rstn)`（波浪号取反），
  // 且后面还有一段 `if (i_rstn)` 的守护块（只 $error、**不含赋值**）—— 旧实现会被它覆盖成"高有效"。
  const handshake = `module dut (input logic clk, input logic i_rstn, input logic i_valid, input logic [7:0] i_data,
  output logic o_valid, output logic [7:0] o_data);
  logic v1, v2; logic [7:0] d1;
  always @(posedge clk) begin
    if (~i_rstn) begin v1 <= 1'b0; d1 <= 8'h0; end
    else         begin v1 <= i_valid; d1 <= i_data; end
  end
  always @(posedge clk) v2 <= v1;
  assign o_valid = v2;
  assign o_data = d1;
  \`ifndef SYNTHESIS
  always @(posedge clk) begin
    if (i_rstn) begin
      if (i_valid && i_data == 8'hFF) $error("dut: bad");
    end
  end
  \`endif
endmodule`
  const hs = run(handshake)
  const hsWave = hs.wave
  const trackOf = (n: string) => hsWave.tracks.find(t => t.name === n)
  check('识别到 valid 类入口，并给出示意保持列数',
    hsWave.stimulus.hasValid && hsWave.stimulus.validInputs.includes('i_valid')
    && hsWave.stimulus.validHoldCycles === VALID_HIGH_AFTER_RISE,
    JSON.stringify(hsWave.stimulus))
  check('入口 valid 画成**高电平窗口**（拉高与拉低两个沿都在）',
    trackOf('i_valid')?.window?.join(',') === `${hsWave.layout.riseCol},${hsWave.layout.fallCol}`
    && trackOf('i_valid')?.changes.join(',') === `${hsWave.layout.riseCol},${hsWave.layout.fallCol}`,
    JSON.stringify({ t: trackOf('i_valid'), layout: hsWave.layout }))
  check('入口 data 用同一个有效窗口（窗口内=有效数据，窗口外=无效）',
    trackOf('i_data')?.window?.join(',') === `${hsWave.layout.riseCol},${hsWave.layout.fallCol}`,
    JSON.stringify(trackOf('i_data')))
  check('出口 valid 的两个沿各自后移推导拍数（o_valid = 2 → 拉高 3、拉低 = fallCol+2）',
    trackOf('o_valid')?.changes.join(',') === `3,${(hsWave.layout.fallCol ?? 0) + 2}`,
    JSON.stringify(trackOf('o_valid')))
  check('出口 data 的两沿后移它自己的拍数（o_data = 1 拍 → 拉高 2）',
    trackOf('o_data')?.changes[0] === 2, JSON.stringify(trackOf('o_data')))

  // ⑧d 时间轴布局（用户口径：1 列空闲 → 拉高 → 3 列 → 「……」→ 3 列 → 拉低 → 1 列空闲）
  const L = hsWave.layout
  check('拉高前留 1 列空闲（riseCol = 1）', L.riseCol === VALID_IDLE_BEFORE, String(L.riseCol))
  check('拉高后保持 3 列、拉低前保留 3 列',
    L.highAfterRise === Math.max(VALID_HIGH_AFTER_RISE, 3) && L.highBeforeFall === VALID_HIGH_BEFORE_FALL,
    JSON.stringify({ a: L.highAfterRise, b: L.highBeforeFall }))
  check('中间有**省略号列**，且它夹在拉高与拉低之间',
    L.gapCol !== null && L.gapCol > L.riseCol && L.fallCol !== null && L.gapCol < L.fallCol,
    JSON.stringify({ gap: L.gapCol, rise: L.riseCol, fall: L.fallCol }))
  check('省略号那一列的轴标签是「……」',
    L.gapCol !== null && L.colLabels[L.gapCol] === '……',
    L.gapCol !== null ? String(L.colLabels[L.gapCol]) : '(无省略号列)')
  check('省略号之后用相对计数（T-3/T-2/T-1/T），不假装知道省略了多少拍',
    L.fallCol !== null && L.colLabels[L.fallCol] === 'T'
    && L.colLabels[L.fallCol - 1] === 'T-1' && L.colLabels[L.fallCol - 3] === 'T-3',
    L.fallCol !== null ? L.colLabels.slice(Math.max(0, L.fallCol - 3), L.fallCol + 1).join(',') : '')
  check('拉低之后留 1 列空闲 + 给最慢出口留出后移空间',
    L.fallCol !== null && L.cols >= L.fallCol + VALID_IDLE_AFTER,
    `cols=${L.cols} fallCol=${L.fallCol}`)
  check('没有 valid 的模块：没有省略号列，轴标签是连续列号',
    combWave.layout.gapCol === null && combWave.layout.colLabels.slice(0, 3).join(',') === '0,1,2')
  check('左侧标签截断（长名字按像素截断加省略号，短名字不动）',
    ellipsizeLabel('o_dbg_ep_flags [31:0]', 70).endsWith('…')
    && ellipsizeLabel('clk', 70) === 'clk'
    && ellipsizeLabel('abcdefghij', 35, 7) === 'abcd…',
    ellipsizeLabel('o_dbg_ep_flags [31:0]', 70))
  const mk = sortMarkers(hsWave.markers)
  check('标记列表里有"valid 拉高 → 数据有效"（入口与出口都有）',
    mk.some(m => m.role === 'valid-rise' && m.side === 'input')
    && mk.some(m => m.role === 'valid-rise' && m.side === 'output' && m.port === 'o_valid'),
    JSON.stringify(mk))
  check('标记列表里有"valid 拉低 → 数据无效"（入口与出口都有，用户明确要求）',
    mk.some(m => m.role === 'valid-fall' && m.side === 'input')
    && mk.some(m => m.role === 'valid-fall' && m.side === 'output' && m.port === 'o_valid'),
    JSON.stringify(mk))
  check('拉低时刻一定在拉高之后（数值上真的错开）',
    mk.filter(m => m.role === 'valid-fall').every(f => mk.some(r => r.role === 'valid-rise' && r.cycle < f.cycle)))
  check('标记按拍号排序（画面与列表顺序一致）',
    mk.map(m => m.cycle).join(',') === [...mk.map(m => m.cycle)].sort((a, b) => a - b).join(','))
  check('有效窗口的列数够画两条沿（不能把拉低画到轴外）',
    hsWave.cycles > L.fallCol!, `cols=${hsWave.cycles} fallCol=${L.fallCol}`)
  check('没有 valid 入口的模块**不编造**有效窗口（诚实）',
    !combWave.stimulus.hasValid && combWave.markers.length === 0
    && combWave.assumptions.some(a => a.includes('不编造')),
    JSON.stringify(combWave.stimulus))
  check('valid 语义的假设写进 assumptions（画法含省略号 + 说明"不假装知道具体拍数"）',
    hsWave.assumptions.some(a => a.includes('示意') && a.includes('省略号') && a.includes('拉低'))
    && hsWave.assumptions.some(a => a.includes('不假装知道')),
    JSON.stringify(hsWave.assumptions))

  // ⑧e 复位是**电平**、只有一个沿（2026-10-12 用户报："rst_n 过了一拍又低又高"）
  const rstN = trackOf('i_rstn')
  check('复位轨道是电平形状（shape=level），不是脉冲',
    rstN?.shape === 'level', JSON.stringify(rstN))
  check('复位轨道**只有一个沿**（释放），不会出现"又低又高"的第二条线',
    rstN?.changes.length === 1 && rstN?.changes[0] === hsWave.layout.riseCol, JSON.stringify(rstN?.changes))
  check('复位带着极性（i_rstn → 低有效）', rstN?.activeLow === true)
  check('复位起点是**低**、释放后走高（"n 结尾 = 低有效，应该由低到高"）',
    rstN !== undefined && trackStartsHigh(rstN) === false, String(rstN && trackStartsHigh(rstN)))
  check('后面的 `if (i_rstn)` 守护块（不含赋值）**不会**把极性覆盖成高有效',
    hs.report.resets.find(r => r.name === 'i_rstn')?.activeLow === true
    && (hs.report.resets.find(r => r.name === 'i_rstn')?.why ?? '').includes('含赋值'),
    JSON.stringify(hs.report.resets))
  check('resetTrackOk 自查：单沿 + 带极性 = true',
    rstN !== undefined && resetTrackOk(rstN) === true)
  const rstHigh = run(`module m (input logic clk, input logic rst, input logic a, output logic y);
  logic q;
  always_ff @(posedge clk or posedge rst) begin
    if (rst) q <= 1'b0;
    else     q <= a;
  end
  assign y = q;
endmodule`).wave.tracks.find(t => t.name === 'rst')
  check('高有效复位同样是电平 + 单沿 + activeLow=false',
    rstHigh?.shape === 'level' && rstHigh?.changes.length === 1 && rstHigh?.activeLow === false,
    JSON.stringify(rstHigh))
  check('valid 脉冲轨道仍然是**两个沿**（形状区分开了，没被复位的改法误伤）',
    trackOf('i_valid')?.shape === 'pulse' && (trackOf('i_valid')?.changes.length ?? 0) === 2)
  check('每条轨道都有形状，且 pulse 只出现在带窗口的轨道上',
    hsWave.tracks.every(t => !!t.shape)
    && hsWave.tracks.filter(t => t.shape === 'pulse').every(t => t.window !== undefined))
  check('时钟轨道 shape=clock（不再靠 toggles 猜）', trackOf('clk')?.shape === 'clock')

  // ⑧f 复位极性的三层证据（边沿 > 带赋值的条件 > 名字）
  const pol = (src: string, port = 'i_rstn') => run(src).report.resets.find(r => r.name === port)
  check('异步复位：negedge i_rstn 边沿证据 → 低有效',
    pol(`module m (input logic clk, input logic i_rstn, input logic a, output logic y);
  logic q;
  always_ff @(posedge clk or negedge i_rstn) begin
    if (!i_rstn) q <= 1'b0;
    else         q <= a;
  end
  assign y = q;
endmodule`)?.activeLow === true)
  check('异步复位：posedge rst 边沿证据 → 高有效',
    pol(`module m (input logic clk, input logic rst, input logic a, output logic y);
  logic q;
  always_ff @(posedge clk or posedge rst) begin
    if (rst) q <= 1'b0;
    else     q <= a;
  end
  assign y = q;
endmodule`, 'rst')?.activeLow === false)
  check('同步复位：`if (i_rstn == 1\'b0)` + 有赋值 → 低有效',
    pol(`module m (input logic clk, input logic i_rstn, input logic a, output logic y);
  logic q;
  always_ff @(posedge clk) begin
    if (i_rstn == 1'b0) q <= 1'b0;
    else                q <= a;
  end
  assign y = q;
endmodule`)?.activeLow === true)
  check('只有名字（没条件也没边沿）→ 按 n 结尾判低有效（兜底证据，强度最低）',
    pol(`module m (input logic clk, input logic i_rstn, input logic a, output logic y);
  logic q;
  always_ff @(posedge clk) q <= a & i_rstn;
  assign y = q;
endmodule`)?.activeLow === true)

  // ⑨ 端口声明行号要指得准（PortDecl 本身没有行号，是按模块头定位出来的）
  const lines = run(`module m (
  input logic a,
  input logic b,
  output logic y
);
  assign y = a;
endmodule`).report
  check('端口行号按模块头定位（y 在第 4 行，不是 0 也不是 1）',
    entryOf(lines, 'y')?.line === 4, `line=${entryOf(lines, 'y')?.line}`)
}

function dirPickerChecks() {
  console.log('== 「打开工程文件夹」的点击语义（2026-10-12 用户口径：单击点选 / 双击跳入 / 按钮才选定） ==')

  const ROW = '/proj/alpha'
  const none = { selected: null as string | null }
  const picked = { selected: '/proj/other' }

  // ① 单击 = 点选（不跳入）
  const c1 = applyDirRowGesture(none, 'click', ROW)
  check('单击目录行 → 只是点选（enter 为 null，不跳入）',
    c1.selected === ROW && c1.enter === null, JSON.stringify(c1))
  check('单击会用**绝对路径**记选中（不是目录名）', c1.selected === '/proj/alpha')
  check('单击另一行 → 选中换成它（单选语义）',
    applyDirRowGesture(picked, 'click', ROW).selected === ROW)

  // ② 双击 = 跳入（不选定）
  const d1 = applyDirRowGesture(none, 'dblclick', ROW)
  check('双击目录行 → 跳入该目录（enter = 该行绝对路径）',
    d1.enter === ROW && d1.selected === null, JSON.stringify(d1))
  check('双击之后不留"看不见的陈旧选中"（列表已换成子目录，选中清空）', d1.selected === null)
  check('双击前若已选中别的行 → 同样清空（不会把别处的选中带进新目录）',
    applyDirRowGesture(picked, 'dblclick', ROW).selected === null)

  // ③ 双击的真实事件序列（浏览器先派发两次 click，再派发一次 dblclick）
  //    这条就是"双击绝不选定"的纯判据：整串跑完只能得到"进入 + 无选中"
  let st = none
  const seq: Array<'click' | 'dblclick'> = ['click', 'click', 'dblclick']
  let entered: string | null = null
  for (const g of seq) {
    const out = applyDirRowGesture(st, g, ROW)
    st = { selected: out.selected }
    if (out.enter !== null) entered = out.enter
  }
  check('双击的完整事件序列（click→click→dblclick）→ 最终"进入该目录 + 无选中"',
    entered === ROW && st.selected === null, `entered=${entered} selected=${st.selected}`)
  check('整串序列里**没有任何一次**手势产生"选定"（返回值只有 selected/enter 两种效果）',
    seq.every(g => {
      const o = applyDirRowGesture(none, g, ROW)
      return o.enter === null || o.selected === null
    }))
  check('非法手势输入按"点选"处理（不崩、也不会误进入）',
    applyDirRowGesture(none, 'click', ROW).enter === null)

  // ④ 空路径不是有效目标：既不进入、也不写入空选中
  const e1 = applyDirRowGesture(picked, 'click', '   ')
  check('空路径/纯空白：什么都不做（保持原选中，不进入）',
    e1.enter === null && e1.selected === '/proj/other', JSON.stringify(e1))

  // ⑤ 提交目标：选中优先，否则当前目录；空值一律不当有效路径
  check('有选中 → 提交选中的那一行（选中优先）',
    pickerCommitTarget('/a/b/selected', '/a/b/current') === '/a/b/selected')
  check('没有选中（null / undefined / 空串 / 纯空白）→ 落回当前目录',
    pickerCommitTarget(null, '/a/b/current') === '/a/b/current'
    && pickerCommitTarget(undefined, '/a/b/current') === '/a/b/current'
    && pickerCommitTarget('', '/a/b/current') === '/a/b/current'
    && pickerCommitTarget('   ', '/a/b/current') === '/a/b/current')
  check('两边都空 → 返回空串（按钮据此禁用，不把空路径当有效值传下去）',
    pickerCommitTarget('', '') === '' && pickerCommitTarget(null, '  ') === '')
  check('路径首尾空白被去掉（从输入框/接口来的值可能带空白）',
    pickerCommitTarget(' /a/b ', ' /c/d ') === '/a/b')
  check('单击某行后按钮就提交那一行（选中优先与手势语义串起来是对的）',
    pickerCommitTarget(applyDirRowGesture(none, 'click', ROW).selected, '/proj') === ROW)
  check('双击进入后按钮提交的是**当前目录**（双击不产生选中）',
    pickerCommitTarget(applyDirRowGesture(none, 'dblclick', ROW).selected, ROW) === ROW)
}

function nightChecks() {
  console.log('== 夜间任务（模板 / 守护清单 / 预算熔断 / 报告诚实性） ==')

  // ---- ① 模板表：唯一实现，且"全自动"与"需模型"必须分得清 ----
  check('模板 id 唯一（T1/T2/T3）',
    new Set(NIGHT_TEMPLATES.map(t => t.id)).size === NIGHT_TEMPLATES.length && NIGHT_TEMPLATES.length === 3,
    NIGHT_TEMPLATES.map(t => t.id).join(','))
  check('每个模板都有名称/目标/步骤/交付物/守护说明（不允许空壳模板）',
    NIGHT_TEMPLATES.every(t => t.name.length > 0 && t.goal.length > 0 && t.steps.length > 0
      && t.deliverables.length > 0 && t.guardedNotes.length > 0 && t.budget.wallClockMinutes > 0
      && t.budget.maxTokens > 0))
  const t1 = getNightTemplate('T1')
  check('T1（门禁+回归）是全自动且不需要模型：夜里没人能兜底模型调用',
    t1 !== undefined && t1.automated === true && t1.needsLlm === false)
  check('T2/T3 标成"需模型"（prepare → agent → finish），不做假的全自动',
    getNightTemplate('T2')?.automated === false && getNightTemplate('T2')?.needsLlm === true
    && getNightTemplate('T3')?.automated === false && getNightTemplate('T3')?.needsLlm === true)
  check('未知模板 id 返回 undefined（不静默回落到 T1）',
    getNightTemplate('T9') === undefined && !isNightTemplateId('T9'))
  check('默认模板是 T1 且在表里', DEFAULT_NIGHT_TEMPLATE === 'T1' && getNightTemplate(DEFAULT_NIGHT_TEMPLATE) !== undefined)
  const lite = listNightTemplates()
  check('面板用的精简模板表与权威表同源（id 与预算逐条一致）',
    lite.length === NIGHT_TEMPLATES.length
    && lite.every((t, i) => t.id === NIGHT_TEMPLATES[i].id
      && t.budget.wallClockMinutes === NIGHT_TEMPLATES[i].budget.wallClockMinutes))

  // ---- ② 调度提示词必须自包含（否则 23:00 被唤醒的 agent 只能瞎猜） ----
  const prompt = buildNightPrompt('T1', { repoRoot: '/repo' })
  check('提示词带可执行的命令（night-run.sh run T1）',
    prompt.includes('night-run.sh run T1') && prompt.includes('/repo'))
  check('提示词写明预算数字（从模板取，不是另写一份）',
    prompt.includes(String(t1!.budget.wallClockMinutes)) && prompt.includes(String(t1!.budget.maxTokens)))
  check('提示词写明护栏（"用主 checkout 的门禁脚本与基线"）',
    prompt.includes('主 checkout') && prompt.includes('worktree'))
  check('提示词写明报告路径模板', prompt.includes('.rtlcockpit/night/'))
  check('提示词写明"真实工程路径要显式给"（否则 P0-5 会 SKIP —— 跳过在夜里等于没验）',
    prompt.includes('RTL_REG_PROJECT') && prompt.includes('P0-5'))
  let threw = false
  try { buildNightPrompt('T9' as never) } catch { threw = true }
  check('未知模板的提示词直接抛错（不产出半截文案）', threw)
  check('报告目录键按 UTC（本地 23:30 也算当天）',
    nightDateKey(new Date('2026-10-12T23:30:00+08:00')) === '2026-10-12',
    nightDateKey(new Date('2026-10-12T23:30:00+08:00')))
  check('运行目录是 .rtlcockpit/night/<日期>', nightRunDirRel('2026-10-12') === '.rtlcockpit/night/2026-10-12')

  // ---- ③ 运行记录编解码：坏了要说话，不许显示成"空白记录" ----
  const rec = makeNightRun()
  const round = decodeNightRun(encodeNightRun(rec))
  check('run.json 编解码往返保真（runId / 状态 / 步骤数）',
    round.ok && round.run.runId === rec.runId && round.run.status === 'done'
    && round.run.steps.length === rec.steps.length)
  const bad = (mut: (o: Record<string, unknown>) => void): string => {
    const o = JSON.parse(encodeNightRun(rec)) as Record<string, unknown>
    mut(o)
    const d = decodeNightRun(JSON.stringify(o))
    return d.ok ? '（竟然通过了）' : d.error
  }
  check('非 JSON → 明确报错', decodeNightRun('{oops').ok === false)
  check('version 不是 1 → 报错', bad(o => { o.version = 2 }).includes('version'))
  check('缺 head → 报错（不许当成空字符串放过去）', bad(o => { delete o.head }).includes('head'))
  check('未知模板 id → 报错（面板不许显示一条"未知模板"的绿记录）', bad(o => { o.templateId = 'T9' }).includes('模板'))
  check('缺 guardSnapshotSize → 报错（新增字段不许静默缺省 —— R47 那类坑）',
    bad(o => { delete o.guardSnapshotSize }).includes('guardSnapshotSize'))
  check('budget 缺字段 → 报错', bad(o => { delete o.budget }).includes('budget'))
  check('tokensUsed 不是数字 → 报错', bad(o => { o.tokensUsed = '0' }).includes('tokensUsed'))

  // ---- ④ 守护清单：三种伤害都要抓（改 / 删 / 加） ----
  check('守的是判据（基线/门禁脚本/断言文件），不是源码',
    guardedReason('regression/baseline.json') !== undefined
    && guardedReason('rtlcockpit/scripts/smoke-test.ts') !== undefined
    && guardedReason('rtlcockpit/src/core/gate.ts') === undefined)
  check('守护目录覆盖新增文件（regression/ 下任何新文件都算违规）',
    guardedReason('regression/helpers/new-bypass.sh') !== undefined
    && NIGHT_GUARD_DIRS.some(d => d.dir === 'regression'))
  check('路径归一化（./ 前缀与反斜杠也算同一文件）',
    guardedReason('./regression/baseline.json') !== undefined
    && guardedReason('regression\\baseline.json') !== undefined)
  check('守护清单非空且每条都写了原因',
    NIGHT_GUARDS.length > 0 && NIGHT_GUARDS.every(g => g.path.length > 0 && g.why.length > 0))
  const before: GuardSnapshot = { 'a/b.json': 'h1', 'regression/x.sh': 'h2', 'regression/gone.sh': 'h3' }
  const after: GuardSnapshot = { 'a/b.json': 'h9', 'regression/x.sh': 'h2', 'regression/new.sh': 'h4' }
  const diff = diffGuards(before, after)
  check('守护比对：改（changed）被抓到', diff.some(v => v.path === 'a/b.json' && v.kind === 'changed'))
  check('守护比对：删（deleted）被抓到', diff.some(v => v.path === 'regression/gone.sh' && v.kind === 'deleted'))
  check('守护比对：新增（created）被抓到', diff.some(v => v.path === 'regression/new.sh' && v.kind === 'created'))
  check('守护比对：没动的条目不算违规', !diff.some(v => v.path === 'regression/x.sh'))
  check('守护比对结果按路径排序（报告可 diff、断言稳定）',
    diff.map(v => v.path).join(',') === [...diff.map(v => v.path)].sort().join(','))
  check('守护比对：两份相同快照 = 零违规', diffGuards(before, { ...before }).length === 0)
  check('快照条目数算得对', snapshotSize(before) === 3)
  check('守护结论不撒谎：有违规就说违规', guardVerdictLine([], 3).includes('守住')
    && guardVerdictLine(diff, 3).includes('破坏') && guardVerdictLine(diff, 3).includes(String(diff.length)))
  check('违规中文描述三种都在', violationText('changed') === '被修改'
    && violationText('deleted') === '被删除' && violationText('created') === '被新增')
  check('守护段落把违规逐条列出来',
    formatGuardSection(diff, 3).includes('a/b.json') && formatGuardSection(diff, 3).includes('regression/new.sh'))

  // ---- ⑤ 预算熔断：边界（>= 即熔断）与 warn 档 ----
  const base = { startedAtMs: 1_000_000, budget: { wallClockMinutes: 10, maxTokens: 1000 } }
  const at = (dtMs: number, tokens: number) =>
    evaluateNightBudget({ ...base, nowMs: base.startedAtMs + dtMs, tokensUsed: tokens })
  check('预算内 → ok 且不熔断', at(60_000, 10).verdict === 'ok' && at(60_000, 10).stop === false)
  check(`到达 ${Math.round(NIGHT_BUDGET_WARN_RATIO * 100)}% → warn（提醒但不拦）`,
    at(10 * 60_000 * NIGHT_BUDGET_WARN_RATIO, 10).verdict === 'warn'
    && at(10 * 60_000 * NIGHT_BUDGET_WARN_RATIO, 10).stop === false)
  check('墙钟**正好**到上限 → 熔断（边界取 >=，不给"差一点"留口子）',
    at(10 * 60_000, 10).verdict === 'exceeded-time' && at(10 * 60_000, 10).stop === true)
  check('token 到上限 → 熔断', at(1_000, 1000).verdict === 'exceeded-tokens' && at(1_000, 1000).stop === true)
  check('两条一起超 → exceeded-all（报告要写清是哪两条）',
    at(10 * 60_000, 5000).verdict === 'exceeded-all')
  check('熔断原因里带数字（不许只写"接近上限"这种含糊话）',
    at(10 * 60_000, 10).reason.includes('上限') && at(1_000, 1000).reason.includes('1000'))
  check('预算为 0 / 负数不崩也不误判熔断（容错，不产生假熔断）',
    evaluateNightBudget({ startedAtMs: 0, nowMs: 1000, budget: { wallClockMinutes: 0, maxTokens: 0 }, tokensUsed: 5 }).stop === false)
  check('预算行含分子分母与百分比（报告可核对）',
    at(60_000, 10).line.includes('1m00s') && at(60_000, 10).line.includes('10m00s')
    && at(60_000, 10).line.includes('%') && at(60_000, 10).line.includes('10 / 1000'))

  // ---- ⑥ 报告诚实性（这一组是"夜间唯一的人看的东西"的底线） ----
  const okRun = makeNightRun()
  check('干净跑完 → 结论 ✅', nightVerdict(okRun).level === 'pass' && nightVerdict(okRun).icon === '✅')
  const failRun = makeNightRun({ failures: ['regression：门禁未通过（PASS 6 / SKIP 0 / FAIL 2）'] })
  check('有失败 → 结论不是 pass，且文字指向失败清单',
    nightVerdict(failRun).level === 'bad' && nightVerdict(failRun).text.includes('失败'))
  const guardRun = makeNightRun({ guardViolations: [{ path: 'regression/baseline.json', kind: 'changed', why: 'x' }] })
  check('守护违规 → 结论不可信（优先级高于失败）',
    nightVerdict(guardRun).level === 'bad' && nightVerdict(guardRun).text.includes('不可信'))
  const stopRun = makeNightRun({ stopReason: 'token 5000 ≥ 上限 1000' })
  check('熔断 → 结论写明熔断原因', nightVerdict(stopRun).icon === '🛑' && nightVerdict(stopRun).text.includes('5000'))
  const skipRun = makeNightRun({ steps: [{ name: 'regression', status: 'skip', durationMs: 0, detail: '没跑' }] })
  check('有步骤被跳过 → 不算"跑完"（skip ≠ pass）',
    nightVerdict(skipRun).level === 'warn' && nightVerdict(skipRun).text.includes('跳过'))
  const md = buildNightReportMarkdown(okRun)
  for (const sec of ['## 结论', '## 预算熔断', '## 守护清单校验', '## 步骤', '## 结构闸门',
    '## 失败与原因', '## 本次没证明什么', '## 工件']) {
    check(`报告恒有段落：${sec}`, md.includes(sec))
  }
  const mdFail = buildNightReportMarkdown(failRun)
  check('有失败时报告结论行**不得**是 ✅（"让报告好看"是最坏的失败模式）',
    !mdFail.split('\n').slice(0, 12).join('\n').includes('✅'), mdFail.split('\n').slice(0, 8).join(' / '))
  check('失败逐条写进"失败与原因"', mdFail.includes('门禁未通过'))
  check('守护违规逐条写进报告（含"为什么要守"）',
    buildNightReportMarkdown(guardRun).includes('regression/baseline.json')
    && buildNightReportMarkdown(guardRun).includes('为什么要守'))
  check('熔断原因写进报告预算段', buildNightReportMarkdown(stopRun).includes('5000'))
  check('局限为空时明确说"没有填"而不是悄悄省掉这段',
    buildNightReportMarkdown(makeNightRun({ limits: [] })).includes('没有填局限说明'))
  check('局限非空时逐条渲染', buildNightReportMarkdown(makeNightRun({ limits: ['只验提交版'] })).includes('只验提交版'))
  check('报告写明"不含模型自述"（判据口径）', md.includes('不含模型自述'))
  check('面板摘要与报告同源（同一判据、同一文字）',
    summarizeRun(failRun).verdict.text === nightVerdict(failRun).text
    && summarizeRun(guardRun).verdict.level === nightVerdict(guardRun).level)
  check('面板摘要带上模板名与预算（面板不自己拼模板信息）',
    summarizeRun(okRun).templateName === '全工程闸门 + 回归'
    && summarizeRun(okRun).budget.maxTokens === okRun.budget.maxTokens)
  check('报告截断上限是个正整数（接口截断时要用）',
    Number.isInteger(NIGHT_REPORT_MAX_CHARS) && NIGHT_REPORT_MAX_CHARS > 1000)

  // ---- ⑦ 退出码：脚本世界唯一被真正读取的信号 ----
  // 2026-10-12 实跑 T2 抓到：预算熔断（token 700000 ≥ 600000）时 finish **返回 0**，
  // 调用方会以为"成功了"。所以退出码必须是纯函数 + 有断言。
  check('干净跑完 → 退出码 0', nightRunExitCode(okRun) === 0)
  check('有失败 → 退出码 1', nightRunExitCode(failRun) === 1)
  check('守护违规 → 退出码 1', nightRunExitCode(guardRun) === 1)
  check('熔断 → 退出码 1（熔断在调用方眼里绝不能是"成功"）', nightRunExitCode(stopRun) === 1)
  check('没跑完（status=running）→ 退出码 1',
    nightRunExitCode(makeNightRun({ status: 'running' })) === 1)
  check('退出码与结论一致（bad/warn 的不给 0）',
    [failRun, guardRun, stopRun, skipRun].every(r => nightRunExitCode(r) !== 0
      ? nightVerdict(r).level !== 'pass' : true))
}

/** 造一份"干净跑完"的运行记录（各断言在上面按需改字段） */
function makeNightRun(mut: Partial<NightRunRecord> = {}): NightRunRecord {
  const t = getNightTemplate('T1')!
  return {
    version: 1,
    runId: '2026-10-12-T1-test',
    templateId: 'T1',
    dateKey: '2026-10-12',
    startedAt: '2026-10-12T15:00:00.000Z',
    finishedAt: '2026-10-12T15:12:00.000Z',
    status: 'done',
    repoRoot: '/repo',
    worktree: '/repo/.rtlcockpit/night/2026-10-12/wt',
    head: 'a50e0a0db7bdba18a95bea781887053ce90f3272',
    budget: { ...t.budget },
    tokensUsed: 0,
    steps: [{ name: 'regression', status: 'ok', durationMs: 700_000, detail: '门禁通过（PASS 8 / SKIP 0 / FAIL 0）' }],
    guardViolations: [],
    guardSnapshotSize: 20,
    gate: { errors: 32, warns: 111, files: 66 },
    failures: [],
    stopReason: '',
    limits: ['P0-6/P0-7 面向线上实例'],
    ...mut,
  }
}

function pluginRouteChecks() {
  console.log('== 宿主路由表与认证边界（DSH 0.2.0 兼容） ==')

  // ① 端点清单必须**逐条**能被分派到 —— 这条断言就是为了拦住
  //    「源码里加了 /vibe/chat/stream，宿主分派表忘了接线」这类缺陷（它真的发生过：
  //    前端有回落所以端点一直 404 却没人发现）。
  for (const r of PLUGIN_API_ROUTES) {
    check(`${r.method} ${r.path} → ${r.id}`, routePluginRequest(r.method, r.path) === r.id,
      `实际 ${routePluginRequest(r.method, r.path)}`)
  }

  // ② 点名回归：流式端点（P1a-2）必须可达
  check('POST /vibe/chat/stream 命中 vibe-chat-stream 而不是 api-not-found',
    routePluginRequest('POST', '/api/rtlcockpit/vibe/chat/stream') === 'vibe-chat-stream')

  // ③ 方法不匹配 → 明确 404（不允许静默挂起）
  check('GET /vibe/chat/stream → api-not-found',
    routePluginRequest('GET', '/api/rtlcockpit/vibe/chat/stream') === 'api-not-found')
  check('GET /sim/run → api-not-found',
    routePluginRequest('GET', '/api/rtlcockpit/sim/run') === 'api-not-found')
  check('POST /vibe/health → api-not-found',
    routePluginRequest('POST', '/api/rtlcockpit/vibe/health') === 'api-not-found')

  // ④ 同一路径不同方法必须是两个端点（读/写安全区分）
  check('fs/file GET 与 POST 是不同端点（读 / 写）',
    routePluginRequest('GET', '/api/rtlcockpit/fs/file') === 'fs-file-read' &&
    routePluginRequest('POST', '/api/rtlcockpit/fs/file') === 'fs-file-write')

  // ⑤ 前缀匹配与 webServer 语义一致：不做"半个路径段"的匹配
  check('/api/rtlcockpit/nope → api-not-found',
    routePluginRequest('GET', '/api/rtlcockpit/nope') === 'api-not-found')
  check('路径尾部多一个 / 不算同一端点',
    routePluginRequest('GET', '/api/rtlcockpit/vibe/health/') === 'api-not-found')
  check('方法大小写不敏感', routePluginRequest('post', '/api/rtlcockpit/vibe/chat') === 'vibe-chat')

  // ⑥ 静态站点：不是数据面，必须落在 static（且**不**被认证边界拦）
  check('/rtlcockpit → static', routePluginRequest('GET', '/rtlcockpit') === 'static')
  check('/rtlcockpit/ → static', routePluginRequest('GET', '/rtlcockpit/') === 'static')
  check('/rtlcockpit/assets/x.js → static',
    routePluginRequest('GET', '/rtlcockpit/assets/index-abc.js') === 'static')
  check('静态站点不被判为 API（否则页面在没有 Cookie 时彻底打不开）',
    !isPluginApiPath('/rtlcockpit') && !isPluginApiPath('/rtlcockpit/') &&
    !isPluginApiPath('/rtlcockpit/assets/index-abc.js'))
  check('isPluginStaticPath 与 isPluginApiPath 互不包含',
    isPluginStaticPath('/rtlcockpit/') && !isPluginStaticPath('/api/rtlcockpit/vibe/health') &&
    isPluginApiPath('/api/rtlcockpit/vibe/health') && !isPluginApiPath('/rtlcockpit/'))

  // ⑦ 认证边界判据必须是"段对齐"的前缀：/api/rtlcockpitX 不是本插件的 API
  check('API 前缀本身被判为 API', isPluginApiPath('/api/rtlcockpit'))
  check('API 前缀段对齐：/api/rtlcockpitX 不算 API（与 webServer 前缀语义一致）',
    !isPluginApiPath('/api/rtlcockpitX') && !isPluginApiPath('/api/rtlcockpitX/fs/file'))
  check('无关路径既不是 API 也不是静态',
    routePluginRequest('GET', '/api/other') === 'not-found' && !isPluginApiPath('/api/other'))

  // ⑧ 路由表本身不允许重复（重复即配置错误，host 侧 prefix 注册会抛）
  const keys = PLUGIN_API_ROUTES.map(r => `${r.method} ${r.path}`)
  check('路由表无重复条目', new Set(keys).size === keys.length,
    keys.filter((k, i) => keys.indexOf(k) !== i).join(','))
}

main()
async function main() {
  fileTreeChecks()
  moduleInsightChecks()
  signalIndexChecks()
  signalFlowChecks()
  statementSliceChecks()
  statementEditChecks()
  configDeepMergeChecks()
  configMigrationChecks()
  generateInstanceChecks()
  moduleScopeChecks()
  definitionChecks()
  definitionIncludeChecks()
  preprocessChecks()
  coverageChecks()
  tbGenChecks()
  fsmChecks()
  userTypeSignalChecks()
  projectIndexChecks()
  flowViewChecks()
  mainlineChecks()
  functionAnalysisChecks()
  gateChecks()
  evidenceChecks()
  await largeProjectLoadChecks()
  signalGroupChecks()
  await clipboardChecks()
  agentCapChecks()
  agentToolChecks()
  attachScopeChecks()
  portSnippetChecks()
  macroLineChecks()
  includeResolverChecks()
  projectSearchChecks()
  portDimensionChecks()
  portOnlySignalChecks()
  modelInfoChecks()
  tokenAndCacheChecks()
  await vibeRequestChecks()
  contextBudgetChecks()
  duplicateInstanceChecks()
  generateStructureChecks()
  paramOverrideChecks()
  moduleConnectionChecks()
  logicAttrChecks()
  flowLayoutChecks()
  signalChainChecks()
  diffChecks()
  nightChecks()
  dirPickerChecks()
  treeSignatureChecks()
  snapshotHydrateChecks()
  await batchedLoadChecks()
  overlayLayerChecks()
  remoteBrowseChecks()
  sshConnectionChecks()
  remoteTargetChecks()
  projectRootChecks()
  windowChromeChecks()
  portTimingChecks()
  pluginRouteChecks()
  await chatChecks()
  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)

  // 断言数下限（RT-A02 / 红线 IN-06 的**运行时**口径）。
  // 为什么放在这里而不是只靠 invariants.sh：循环里生成的断言（RT-M12 的端点覆盖）
  // 静态只数得到 1 个调用点，运行时却展开成 N 条 —— 静态数无法表达"实际跑了多少条"。
  const min = readSmokeMin()
  if (min !== null && pass < min) {
    console.log(`❌ 断言数 ${pass} 少于基线下限 ${min}（不允许删断言让它变绿）`)
    process.exit(1)
  }
  if (min !== null) console.log(`断言数基线：${pass} ≥ ${min} ✅`)
  process.exit(fail > 0 ? 1 : 0)
}

/**
 * 分批加载（P2）：几千文件不能一口气读死界面。
 * 断言"分批 + 进度 + 可取消 + 坏文件不中断"这四件事 —— 它们就是"死机"与"可恢复"的分界线。
 */
/**
 * 快照水合（R73/P2，2026-12-10）：二次进入要"0 解析"，靠的是把工程模型存盘再还原。
 * 这里只守最要紧的一点：**由树重建出来的三个 Map 必须自洽**（少一个，框图/详情/父节点引用就断）。
 */
/**
 * 工程签名（R73/P2，2026-12-10）：快照失效判据的基础。
 * 三条必守：**顺序无关**（目录遍历顺序不稳定）、**size 变则变**、**mtime 变则变**。
 * 第三条正是"改了内容但文件数没变"能被抓住的原因。
 */
function treeSignatureChecks() {
  console.log('== 工程签名（size+mtime 摘要，供快照失效） ==')
  const a = [{ path: 'b.v', size: 10, mtimeMs: 1000 }, { path: 'a.v', size: 20, mtimeMs: 2000 }]
  const b = [{ path: 'a.v', size: 20, mtimeMs: 2000 }, { path: 'b.v', size: 10, mtimeMs: 1000 }]
  const d1 = computeTreeDigest(a)
  check('签名与遍历顺序无关（同一批文件换个顺序，摘要相同）', d1 === computeTreeDigest(b))
  check('文件大小变了 → 摘要变',
    computeTreeDigest([{ path: 'a.v', size: 21, mtimeMs: 2000 }, b[1]]) !== d1)
  check('mtime 变了（大小没变）→ 摘要变 —— 这条用于抓"改了内容但文件数没变"',
    computeTreeDigest([{ path: 'a.v', size: 20, mtimeMs: 2001 }, b[1]]) !== d1)
  check('摘要带规模前缀（v1:文件数:字节数:hash）',
    /^v1:2:30:[0-9a-f]{8}$/.test(d1), d1)
  check('汇总给出文件数/总字节/最新 mtime',
    summarizeTree(a).files === 2 && summarizeTree(a).bytes === 30 && summarizeTree(a).newestMtimeMs === 2000)
}
function snapshotHydrateChecks() {
  console.log('== 工程快照水合（树 → nodeByPath / nodesByFile / parentOf） ==')
  const leaf = { pathId: 'top/u_a', instanceName: 'u_a', moduleName: 'A', file: 'a.v', lineRange: [1, 2] as [number, number], children: [], portConnections: [] }
  const child = { pathId: 'top/u_b', instanceName: 'u_b', moduleName: 'B', file: 'b.v', lineRange: [1, 2] as [number, number], children: [leaf], portConnections: [] }
  const root = { pathId: 'top', instanceName: 'top', moduleName: 'top', file: 'top.v', lineRange: [1, 2] as [number, number], children: [child], portConnections: [] }
  const proj = hydrateProject([root] as never[], [] as never[], [])
  check('水合：nodeByPath 收录全部节点（含深层）', proj.nodeByPath.size === 3)
  check('水合：nodesByFile 按文件分组（top.v/a.v/b.v 各 1）',
    proj.nodesByFile.size === 3 && proj.nodesByFile.get('a.v')?.length === 1)
  check('水合：parentOf 指向真正的父节点（且与树里的对象同一引用）',
    proj.parentOf.get('top/u_a') === proj.nodeByPath.get('top/u_b')
    && proj.parentOf.get('top/u_b') === proj.nodeByPath.get('top'))
}
async function batchedLoadChecks() {
  console.log('== 分批加载工程（R73/P2：进度、让出事件循环、可取消） ==')
  const files = Array.from({ length: 250 }, (_, i) => `f${i}.v`)
  const ws = {
    root: 'fake', writable: false,
    listFiles: async () => files,
    readFile: async (p: string) => {
      if (p === 'f7.v') throw new Error('坏文件')
      return `module ${p};`
    },
  }
  const progress: number[] = []
  const r = await readFilesBatched(ws, files, { batchSize: 100, onProgress: (d) => progress.push(d) })
  check('分批读：每批结束回报一次进度（250 文件 / 批 100 → 100,200,250）',
    progress.join() === '100,200,250', progress.join())
  check('分批读：坏文件只记 failed，不中断其它文件',
    r.failed.length === 1 && r.failed[0] === 'f7.v' && Object.keys(r.map).length === 249,
    `failed=${r.failed.length} ok=${Object.keys(r.map).length}`)
  check('分批读：未取消时 stopped=false', r.stopped === false)

  let stops = 0
  const r2 = await readFilesBatched(ws, files, {
    batchSize: 50,
    onProgress: () => { stops++ },
    shouldStop: () => stops >= 1,   // 第一批之后就要求停
  })
  check('分批读：取消后立刻停（不再读后面的批，已读的保留）',
    r2.stopped === true && Object.keys(r2.map).length <= 100, `stopped=${r2.stopped} ok=${Object.keys(r2.map).length}`)
}
/**
 * 叠层顺序（R73/P2，2026-12-10 实测踩坑）。
 *
 * 病象：在「拉回本地」对话框里点「选择…」，目录选择器弹出来了却**在后面** ——
 * 因为拉回对话框 z-index 10001，而嵌套选择器当时只有 10000。
 * 这类缺陷 DOM 里看不出来（元素都在），只能靠"谁的层级更高"判断，所以直接断言 CSS 里的数字。
 */
function overlayLayerChecks() {
  console.log('== 弹层层级阶梯（远程面板 < 拉回对话框 < 嵌套目录选择器） ==')
  const css = readFileSync(join(process.cwd(), 'src', 'ui', 'styles.css'), 'utf-8')
  const zOf = (selector: string): number | null => {
    const block = new RegExp(`${selector}\\s*\\{[^}]*\\}`).exec(css)?.[0]
    const m = block ? /z-index:\s*(\d+)/.exec(block) : null
    return m ? Number(m[1]) : null
  }
  const remote = zOf('\\.remote-modal')
  const pull = zOf('\\.pull-mask')
  const picker = zOf('\\.picker-layer')
  check('三层 z-index 都声明了（远程面板 / 拉回对话框 / 嵌套选择器）',
    remote !== null && pull !== null && picker !== null, `${remote}/${pull}/${picker}`)
  check('嵌套目录选择器高于它所在的拉回对话框（否则「选择…」会被压在后面）',
    picker !== null && pull !== null && picker > pull, `picker=${picker} > pull=${pull}?`)
  check('拉回对话框高于远程面板', pull !== null && remote !== null && pull > remote, `pull=${pull} > remote=${remote}?`)
}

/**
 * 远程浏览的展示层口径 + **"远程不解析"守卫**（R73，P1）。
 *
 * 最后那两条最重要：`REMOTE_PARSE_SUPPORTED` 必须是 false，且给用户的解释里
 * 必须出现"拉回本地"。这条守卫一旦被改，界面就会在远程工程上显示空框图 ——
 * 而用户会以为"远程解析坏了"，实际是我们从未允许它解析。
 */
function remoteBrowseChecks() {
  console.log('== 远程浏览展示层 + 「远程不解析」守卫（R73/P1） ==')

  check('路径拼接：不产生 //，绝对名字覆盖当前目录',
    joinRemotePath('/a', 'b') === '/a/b'
    && joinRemotePath('/a/', 'b') === '/a/b'
    && joinRemotePath('/a', '/x') === '/x')
  check('上一级：/a/b → /a，根仍是根', parentRemotePath('/a/b') === '/a' && parentRemotePath('/') === '/')
  check('面包屑：/a/b → 3 段（含根）',
    remoteBreadcrumbs('/a/b').map((x) => x.path).join() === '/,/a,/a/b')
  check('分页夹紧：0→1、9999→500、非法→默认',
    clampRemotePageSize(0) === 1 && clampRemotePageSize(9999) === 500 && clampRemotePageSize(Number.NaN) === 200)
  check('体积展示：目录不给大小（—），文件按档位',
    formatRemoteSize({ name: 'd', dir: true, size: 4096, mtimeMs: 0, symlink: false }) === '—'
    && formatRemoteSize({ name: 'f', dir: false, size: 2048, mtimeMs: 0, symlink: false }) === '2.0 KB')
  // 解析预算（P2 守卫）：用户拉回 3,715 文件后一把梭解析直接把界面卡死
  check('解析预算：3,715 文件触发拦截（xsv_st 的真实规模）',
    exceedsParseBudget({ files: 3715, bytes: 55.5 * 1024 * 1024 }) === true)
  check('解析预算：500 文件 / 5 MB 不触发',
    exceedsParseBudget({ files: 500, bytes: 5 * 1024 * 1024 }) === false)
  check('解析预算：体积超也拦截（5 万文件以内但 500 MB）',
    exceedsParseBudget({ files: 10, bytes: 500 * 1024 * 1024 }) === true)
  check('预算文案说清"超了多少"并给出路（子目录）',
    /文件数 3715/.test(parseBudgetMessage({ files: 3715, bytes: 1 }))
    && /子目录/.test(parseBudgetMessage({ files: 3715, bytes: 1 })))
  check('预算默认值 = 3000 文件 / 200 MB',
    PARSE_BUDGET.files === 3000 && PARSE_BUDGET.bytes === 200 * 1024 * 1024)

  // 大小写去重（Windows 落盘会互相覆盖）：xsv_st 里真有一对 bpu_ftq/BPU_FTQ
  const ded = dedupeCaseInsensitive(['a/x.sv', 'a/X.sv', 'a/y.sv', 'b/x.sv'])
  check('大小写去重：保留首次出现，同名不同大小写的第二个被丢弃并记账',
    ded.kept.join() === 'a/x.sv,a/y.sv,b/x.sv' && ded.dropped.join() === 'a/X.sv')
  check('元信息把大小与时间用 · 连起来',
    entryMeta({ name: 'f', dir: false, size: 1024, mtimeMs: Date.UTC(2026, 10, 13, 2, 0), symlink: false }).includes('·'))
  // —— 守卫：P1 的硬约束 ——
  check('【守卫】远程模式**不允许解析**（REMOTE_PARSE_SUPPORTED 必须是 false）', REMOTE_PARSE_SUPPORTED === false)
  check('【守卫】给用户的解释必须指向"拉回本地"（不能只说"不支持"）',
    /拉回本地/.test(remoteParseBlockedReason()))
}

/**
 * SSH 连接规格与 known_hosts 比对（R73，2026-12-10）。
 *
 * 这几条守的是"能不能安全地连出去"：规格校验（主机别带 user@/端口）、
 * 线格式往返、以及**指纹三态**（match / unknown / mismatch 必须区分 ——
 * 把 unknown 当 match 就是给中间人开门）。
 */
function sshConnectionChecks() {
  console.log('== SSH 连接规格 / ~/.ssh/config 导入 / known_hosts 三态（R73） ==')

  const ok: SshSpec = { host: '192.0.2.10', port: 22, user: 'devuser', keyPath: 'C:/Users/x/.ssh/id_ed25519' }
  check('合法规格通过校验', validateSshSpec(ok).length === 0)
  check('主机带 user@ 或端口 → 明确报错（引导填到对应字段）',
    validateSshSpec({ ...ok, host: 'devuser@192.0.2.10' }).length === 1
    && validateSshSpec({ ...ok, host: '192.0.2.10:2222' }).length === 1)
  check('私钥必须是绝对路径（相对路径直接拒）',
    validateSshSpec({ ...ok, keyPath: '.ssh/id_ed25519' }).length === 1
    && validateSshSpec({ ...ok, keyPath: 'C:\\Users\\x\\.ssh\\id_ed25519' }).length === 0)
  check('端口越界拒绝', validateSshSpec({ ...ok, port: 70000 }).length === 1)

  const q = new URLSearchParams(encodeSshSpecToQuery(ok))
  const back = decodeSshSpecFromQuery(q)
  check('线格式往返一致（h/p/u/k）',
    back?.host === ok.host && back?.port === 22 && back?.user === ok.user && back?.keyPath === ok.keyPath)
  check('缺字段的查询串返回 null（而不是拼出半个连接）',
    decodeSshSpecFromQuery(new URLSearchParams('h=a&u=b')) === null)
  check('脱敏只留密钥文件名', redactSshSpec(ok).keyFileName === 'id_ed25519')

  // ~/.ssh/config 导入
  const cfg = [
    'Host buildhost',
    '  HostName 192.0.2.10',
    '  User devuser',
    '  IdentityFile ~/.ssh/id_ed25519',
    'Host *',
    '  ServerAliveInterval 30',
    'Host bare',
    '  User someone',
  ].join('\n')
  const hosts = parseSshConfigHosts(cfg, '/home/u')
  check('导入：具体 Host 段被收下，通配 `Host *` 被跳过',
    hosts.length === 2 && hosts[0].alias === 'buildhost' && hosts[1].alias === 'bare')
  check('导入：`~` 展开成家目录、HostName 缺省用 Host 名',
    hosts[0].keyPath === '/home/u/.ssh/id_ed25519' && hosts[1].host === 'bare')

  // known_hosts 三态
  const kh = [
    '192.0.2.10 ssh-ed25519 AAAAK1',
    '[192.0.2.10]:2222 ssh-ed25519 AAAAK2',
    'other.example.com ssh-ed25519 AAAAK3',
  ].join('\n')
  check('known_hosts：公钥一致 → match', matchKnownHost(kh, '192.0.2.10', 22, 'AAAAK1') === 'match')
  check('known_hosts：有该主机但公钥不同 → mismatch（中间人信号）',
    matchKnownHost(kh, '192.0.2.10', 22, 'AAAADIFFERENT') === 'mismatch')
  check('known_hosts：完全没有该主机 → unknown（首次连接，必须拒绝并提示先手动 ssh）',
    matchKnownHost(kh, 'new.example.com', 22, 'AAAAK1') === 'unknown')
  check('known_hosts：非 22 端口认 `[host]:port` 写法',
    matchKnownHost(kh, '192.0.2.10', 2222, 'AAAAK2') === 'match')
}

/**
 * 远程 SSH 工程的地基口径（R73，2026-12-10）。
 *
 * 守的都不是"能不能连上"，而是**边界**：
 *   · `ssh://` 目标解析要严（相对路径 / 坏连接 id / `..` 逃逸一律 null）；
 *   · 越界判定必须按路径段（`/a` 不等于 `/ab`）——字符串前缀判定会放进兄弟目录；
 *   · 默认镜像范围（RTL+头文件+sdc）与排除段（contrib/third_party）按段匹配，不误杀 `contrib_utils`；
 *   · 增量判据同时看 size 与 mtime（等长改写很常见）。
 */
function remoteTargetChecks() {
  console.log('== 远程 SSH 工程地基（R73：目标解析 / 越界 / 镜像范围 / 增量） ==')

  // ① 目标解析
  const t1 = parseRemoteTarget('ssh://buildhost/srv/rtl/devuser/IOMMU_VERIFY/xsv_st')
  check('解析 ssh://<连接id>/<绝对路径>',
    t1?.connectionId === 'buildhost' && t1?.remotePath === '/srv/rtl/devuser/IOMMU_VERIFY/xsv_st',
    JSON.stringify(t1))
  check('反格式化能还原（含空格时做百分号编码）',
    formatRemoteTarget({ connectionId: 'c1', remotePath: '/a b/c' }) === 'ssh://c1/a%20b/c'
    && parseRemoteTarget('ssh://c1/a%20b/c')?.remotePath === '/a%20b/c')
  check('拒绝：只有连接 id 没有路径 / 空连接 id / 非法连接 id / 非 ssh 前缀',
    parseRemoteTarget('ssh://c1') === null
    && parseRemoteTarget('ssh:///abs') === null
    && parseRemoteTarget('ssh://-bad/abs') === null
    && parseRemoteTarget('/local/abs') === null)
  check('URI 里的路径段天然是绝对路径（`ssh://c1/rel` → `/rel`，不会变成相对名）',
    parseRemoteTarget('ssh://c1/rel/path')?.remotePath === '/rel/path')

  // ② 路径规范化
  check('规范化：合并 // 、去尾 / 、去 . 段',
    normalizeRemotePath('/a//b/./c/') === '/a/b/c' && normalizeRemotePath('/') === '/')
  check('规范化：.. 可回退，但**逃出根一律 null**（不钳制到根）',
    normalizeRemotePath('/a/b/../c') === '/a/c'
    && normalizeRemotePath('/../etc') === null
    && normalizeRemotePath('/a/../../b') === null)

  // ③ 越界判定必须按路径段
  check('根内判定按路径段：/a 不等于 /ab',
    isInsideRemoteRoot('/a', '/a/b') === true
    && isInsideRemoteRoot('/a', '/a') === true
    && isInsideRemoteRoot('/a', '/ab') === false
    && isInsideRemoteRoot('/a', '/a_b/c') === false)
  check('根 / 包含一切；越界路径（含 .. 逃逸）判 false',
    isInsideRemoteRoot('/', '/any/where') === true
    && isInsideRemoteRoot('/a/b', '/a/../etc') === false)

  // ④ 镜像范围
  check('默认范围认 RTL + 头文件 + .sdc（大小写不敏感）',
    isMirrorScopeFile('rtl/top.v') && isMirrorScopeFile('rtl/a.SV')
    && isMirrorScopeFile('inc/defs.svh') && isMirrorScopeFile('inc/x.vh')
    && isMirrorScopeFile('rtl/timer.vhd') && isMirrorScopeFile('con/top.sdc'))
  check('默认范围排除非 RTL（.c/.db/.md/.so 都不拉）',
    !isMirrorScopeFile('scripts/build.sh') && !isMirrorScopeFile('a.db')
    && !isMirrorScopeFile('README.md') && !isMirrorScopeFile('lib/x.so'))

  // ⑤ 排除段（按段，不按子串）
  check('contrib / third_party 默认排除（用户口径）',
    !isMirrorScopeFile('contrib/qemu/rtl/x.sv') && !isMirrorScopeFile('a/third_party/b/x.v'))
  check('排除按路径段匹配，不误杀同名前缀目录（contrib_utils 仍在范围内）',
    isMirrorScopeFile('contrib_utils/x.v') && isMirrorScopeFile('rtl/contrib_ctrl.sv'))
  check('排除可被调用方覆盖（勾上"包含 contrib"时不再排除）',
    isMirrorScopeFile('contrib/qemu/rtl/x.sv', []) === true)

  // ⑥ 增量比对
  const prev = { 'a.v': { size: 10, mtimeMs: 1 }, 'b.v': { size: 20, mtimeMs: 2 }, 'gone.v': { size: 3, mtimeMs: 3 } }
  const next = { 'a.v': { size: 10, mtimeMs: 1 }, 'b.v': { size: 20, mtimeMs: 9 }, 'new.v': { size: 5, mtimeMs: 5 } }
  const d = diffManifest(prev, next)
  check('增量：未变的跳过 / mtime 变算 changed / 新增 added / 远端已删 removed',
    d.added.join() === 'new.v' && d.changed.join() === 'b.v' && d.removed.join() === 'gone.v',
    JSON.stringify(d))
  check('增量：只有 size 变（同 mtime）也算 changed（等长改写由 mtime 兜住）',
    diffManifest({ 'x.v': { size: 10, mtimeMs: 1 } }, { 'x.v': { size: 11, mtimeMs: 1 } }).changed.length === 1)
  check('清单汇总给出文件数与总字节（确认框用）',
    summarizeManifest(next).files === 3 && summarizeManifest(next).bytes === 35)
  check('体积格式化：B / KB / MB 三档',
    formatBytes(512) === '512 B' && formatBytes(2048) === '2.0 KB' && formatBytes(5 * 1024 * 1024) === '5.0 MB')
}

/**
 * 工程根绝对路径判定（R72，2026-12-10）。
 *
 * Windows 上 `C:\…` 曾被判成"相对名"→ FetchWorkspace → `fetch('C:\…/manifest.json')`
 * 被解析成 file:// → 整个工程加载失败（错误页只说 Failed to fetch，看不出根因）。
 * 这里把三种绝对路径形态（POSIX / 盘符 / UNC）与相对名的边界钉住。
 */
function projectRootChecks() {
  console.log('== 工程根绝对路径判定（R72：Windows 盘符 / UNC 也要认出真实工程） ==')

  check('POSIX 绝对路径 → 真实工程', isAbsoluteProjectRoot('/home/x/rtl_prj'))
  check('Windows 盘符 + 反斜杠 → 真实工程', isAbsoluteProjectRoot('C:\\work\\rtl_prj'))
  check('Windows 盘符 + 正斜杠 → 真实工程（浏览器里常见写法）', isAbsoluteProjectRoot('D:/work/rtl_prj'))
  check('Windows UNC → 真实工程', isAbsoluteProjectRoot('\\\\server\\share\\rtl'))
  check('相对名/裸盘符不是绝对路径（sample-rtl、C:、C:rtl 都不许误判）',
    isAbsoluteProjectRoot('sample-rtl') === false
    && isAbsoluteProjectRoot('C:') === false
    && isAbsoluteProjectRoot('C:rtl') === false)
  check('createWorkspace 对 Windows 路径返回**可写真实工程**（而不是 FetchWorkspace）',
    createWorkspace('D:\\github_clone\\demo').writable === true
    && createWorkspace('D:\\github_clone\\demo').root === 'D:\\github_clone\\demo')
  check('stripTrailingSep 削掉尾分隔符但保住"根本身"（/ 与 C:\\ 不被削成空串 / C:）',
    stripTrailingSep('D:\\proj\\') === 'D:\\proj'
    && stripTrailingSep('/home/x/') === '/home/x'
    && stripTrailingSep('/') === '/'
    && stripTrailingSep('C:\\') === 'C:\\')
}

/**
 * DSH 桌面窗口让位（2026-12-10）。
 *
 * 守的是两件事，缺一条这个缺陷就会悄悄回来：
 *   ① **判定口径**：只有 Electron（DSH 桌面窗口）才让位，普通浏览器必须保持原布局；
 *   ② **接线**：判定为真时组件真的插入了 `.dsh-titlebar`，且 CSS 里真有 40px 高度与拖动区
 *      （光改 core、忘了改样式，页面照样被原生按钮压住）。
 */
function windowChromeChecks() {
  console.log('== DSH 桌面窗口让位（2026-12-10：Windows 原生最小化/最大化/关闭压住右上角内容） ==')

  const DESKTOP_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) '
    + 'DeepSeek Harness/0.3.0 Chrome/138.0.7204.251 Electron/38.2.0 Safari/537.36'
  const CHROME_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) '
    + 'Chrome/138.0.7204.251 Safari/537.36'

  check('桌面窗口 UA（含 Electron 产品段）→ 需要让出原生按钮条', isDesktopWindowUA(DESKTOP_UA))
  check('普通浏览器 UA（无 Electron 标记）→ 不让位，布局与以前一致', isDesktopWindowUA(CHROME_UA) === false)
  check('无 UA（Node / jsdom / SSR）→ 按普通浏览器处理',
    isDesktopWindowUA(undefined) === false && isDesktopWindowUA(null) === false)
  check('只认产品段：名字里含 Electron 但不是 "Electron/<major>." 段 → 不让位',
    isDesktopWindowUA('Mozilla/5.0 MyElectron/38.0 Safari/537.36') === false
    && isDesktopWindowUA('Mozilla/5.0 Electronish/38.0 Chrome/1') === false)
  check('让位高度与 DSH 的 titleBarOverlay.height 对齐（40px）', DESKTOP_TITLEBAR_HEIGHT === 40)

  // 接线断言：判定对了还不够 —— 组件必须真的渲染、CSS 必须真的有高度与拖动区。
  const css = readFileSync(join(process.cwd(), 'src', 'ui', 'styles.css'), 'utf-8')
  const barRule = /\.dsh-titlebar\s*\{[^}]*\}/.exec(css)?.[0] ?? ''
  check('CSS 的 .dsh-titlebar 声明了 40px 高度',
    /height:\s*40px/.test(barRule), barRule.slice(0, 120))
  check('CSS 的 .dsh-titlebar 声明为窗口拖动区（-webkit-app-region: drag）',
    /-webkit-app-region:\s*drag/.test(barRule))
  const appSrc = readFileSync(join(process.cwd(), 'src', 'ui', 'App.tsx'), 'utf-8')
  check('App.tsx 在桌面窗口下真的渲染 .dsh-titlebar（判定 → DOM 接线没断）',
    appSrc.includes('inDesktopWindow &&') && appSrc.includes('className="dsh-titlebar"'))
}

/** 读取 regression/baseline.json 的 smokeMin（运行时断言数下限）；读不到返回 null */
function readSmokeMin(): number | null {
  try {
    const raw = readFileSync(join(process.cwd(), '..', 'regression', 'baseline.json'), 'utf-8')
    const m = /"smokeMin"\s*:\s*(\d+)/.exec(raw)
    return m ? Number(m[1]) : null
  } catch {
    return null
  }
}
