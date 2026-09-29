// 仿真后端抽象（v1.5：Windows MSYS2 Icarus/Verilator + Linux Icarus/Verilator/QuestaSim）
// 纯 TS、不 spawn：只负责“规划命令 + 解析输出”，执行交给 runner
// （web 形态 = Vite 中间件 /api/sim/run；DSH 形态 = host 进程能力，接口不变）

import type { SimReport } from './reports'

export type SimPlatform = 'win32' | 'linux' | 'darwin'
export type SimBackendId = 'icarus' | 'verilator' | 'questa'

/** 一个执行步骤：在 bash 兼容 shell 中运行的脚本 */
export interface SimStep {
  title: string
  script: string
}

export interface SimRunRequest {
  /** 工程文件系统根（Windows 如 G:/proj，Linux 如 /home/yeshi/proj） */
  fsRoot: string
  /** 执行平台；缺省 win32 以兼容旧调用，runner 必须显式传入当前平台 */
  platform?: SimPlatform
  /** RTL 源文件（相对 fsRoot） */
  files: string[]
  /** 测试台（相对 fsRoot） */
  testbench: string
  /** 顶层模块名（可选；Questa 后端建议必填） */
  top?: string
  /** 额外工具安装根，如 QuestaSim 的 /opt/questasim/questasim */
  toolHome?: string
  /** 额外内联文件（SpecLens 候选等；相对 fsRoot 写入后再参与编译） */
  inlineFiles?: { path: string; content: string }[]
}

export interface ParsedSim {
  /** 解析出的用例数；null = 输出中未找到 PASS/FAIL 计数 */
  tests: { total: number; passed: number } | null
  /** 仿真是否被认为通过（编译成功 + 无 FAIL 痕迹） */
  ok: boolean
  /** 命中的关键行（用于报告 log 摘要与 UI 展示） */
  keyLines: string[]
}

export interface SimBackend {
  readonly id: SimBackendId
  readonly label: string
  plan(req: SimRunRequest): SimStep[]
  /** 基于全流程汇总输出解析结果（compileOk = 编译步骤退出码为 0） */
  parse(allOutput: string, compileOk: boolean): ParsedSim
}

/** Windows 路径 → MSYS2 路径（G:\a\b 或 G:/a/b → /g/a/b） */
export function winToMsys(p: string): string {
  const s = p.replace(/\\/g, '/')
  const m = /^([A-Za-z]):\/(.*)$/.exec(s)
  return m ? `/${m[1].toLowerCase()}/${m[2]}` : s
}

/** bash 单引号转义 */
export function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

const OUT_DIR = 'sim/.rtlcockpit-out'

function platformOf(req: SimRunRequest): SimPlatform {
  return req.platform ?? 'win32'
}

/** 公共前缀：进入工程根；clean 时重建输出目录并写内联文件（仅首步，后续步骤不得清理） */
function preamble(req: SimRunRequest, clean: boolean, extraPath?: string): string {
  const platform = platformOf(req)
  const lines: string[] = []

  if (platform === 'win32') {
    lines.push('export PATH=/ucrt64/bin:$PATH')
    if (extraPath) lines.push(`export PATH=${shq(`${winToMsys(extraPath)}/bin`)}:$PATH`)
    lines.push(`cd ${shq(winToMsys(req.fsRoot))} || exit 97`)
  } else {
    if (extraPath) {
      const bin = extraPath.replace(/\/+$/, '').replace(/\/bin$/, '') + '/bin'
      lines.push(`export PATH=${shq(bin)}:$PATH`)
    }
    lines.push(`cd ${shq(req.fsRoot)} || exit 97`)
  }

  if (clean) {
    lines.push(`rm -rf ${OUT_DIR} && mkdir -p ${OUT_DIR}`)
    for (const f of req.inlineFiles ?? []) {
      const dest = `${OUT_DIR}/${f.path.replace(/\//g, '_')}`
      // base64 写入避免引号/换行问题
      lines.push(`echo ${shq(btoa(f.content))} | base64 -d > ${shq(dest)}`)
    }
  }
  return lines.join(' && ')
}

function inlineNames(req: SimRunRequest): string[] {
  return (req.inlineFiles ?? []).map(f => `${OUT_DIR}/${f.path.replace(/\//g, '_')}`)
}

function allInputFiles(req: SimRunRequest): string[] {
  return [...req.files, ...inlineNames(req), req.testbench]
}

function allSources(req: SimRunRequest): string {
  return allInputFiles(req).map(shq).join(' ')
}

/** 从仿真输出中解析用例计数：识别独立的 PASS/FAIL 词（忽略 coverage 等行内附带词） */
export function parseSimOutput(text: string): { total: number; passed: number } | null {
  let pass = 0
  let fail = 0
  for (const line of text.split(/\r?\n/)) {
    // "SMOKE PASS dout=6"、"TEST 3: PASS"、"PASS" 整行等
    if (/\bFAIL(?:ED)?\b/i.test(line)) fail++
    else if (/\bPASS(?:ED)?\b/i.test(line)) pass++
  }
  // "3/5 passed"、"passed 3 of 5" 这类汇总行优先
  const frac = /(\d+)\s*\/\s*(\d+)\s*(?:tests?\s*)?pass/i.exec(text)
    ?? /pass(?:ed)?\s*[:=]?\s*(\d+)\s*(?:of|\/)\s*(\d+)/i.exec(text)
  if (frac) return { total: parseInt(frac[2], 10), passed: parseInt(frac[1], 10) }
  if (pass + fail === 0) return null
  return { total: pass + fail, passed: pass }
}

function parseCommon(allOutput: string, compileOk: boolean): ParsedSim {
  const tests = parseSimOutput(allOutput)
  const keyLines = allOutput.split(/\r?\n/).filter(l =>
    /\b(PASS(?:ED)?|FAIL(?:ED)?|Error|error:)\b/i.test(l)).slice(0, 20)
  const hasFail = /\bFAIL(?:ED)?\b/i.test(allOutput)
  const ok = compileOk && !hasFail && (tests ? tests.passed === tests.total : true)
  return { tests, ok, keyLines }
}

/** Icarus Verilog：iverilog 编译 → vvp 运行 */
export const IcarusBackend: SimBackend = {
  id: 'icarus',
  label: 'Icarus Verilog',
  plan(req) {
    const out = `${OUT_DIR}/simv.vvp`
    const top = req.top ? ` -s ${shq(req.top)}` : ''
    return [
      {
        title: 'iverilog 编译',
        script: `${preamble(req, true)} && iverilog -g2012 -o ${shq(out)}${top} ${allSources(req)}`,
      },
      { title: 'vvp 运行', script: `${preamble(req, false)} && vvp ${shq(out)}` },
    ]
  },
  parse: parseCommon,
}

/** Verilator：--binary 一步构建 → 运行产物 */
export const VerilatorBackend: SimBackend = {
  id: 'verilator',
  label: 'Verilator',
  plan(req) {
    const platform = platformOf(req)
    const exe = platform === 'win32' ? 'simv_bin.exe' : 'simv_bin'
    const top = req.top ? ` --top-module ${shq(req.top)}` : ''
    // Windows/MSYS2 gcc 16.2 在 -Os 下有 codegen bug；-O2 同时适用于 Linux，保持行为一致。
    const build = [
      preamble(req, true),
      `verilator --binary --timing -j 2 -CFLAGS -O2${top} -o simv_bin --Mdir ${OUT_DIR}/vobj ${allSources(req)}`,
    ].join(' && ')
    const run = `${preamble(req, false)} && ./${OUT_DIR}/vobj/${exe}`
    return [
      { title: 'verilator 构建', script: build },
      { title: `运行 ${exe}`, script: run },
    ]
  },
  parse: parseCommon,
}

/** QuestaSim：vlog/vcom 编译 → vsim -c 批处理运行 */
export const QuestaBackend: SimBackend = {
  id: 'questa',
  label: 'QuestaSim',
  plan(req) {
    if (!req.top) throw new Error('QuestaSim 后端必须指定顶层模块')
    const worklib = `${OUT_DIR}/work`
    const srcs = allInputFiles(req)
    const verilogSrcs = srcs.filter(f => /\.(v|sv|svh)$/i.test(f))
    const vhdlSrcs = srcs.filter(f => /\.(vhd|vhdl|vho)$/i.test(f))

    let compile = `${preamble(req, true, req.toolHome)} && vlib ${shq(worklib)}`
    if (verilogSrcs.length > 0) {
      compile += ` && vlog -sv -nologo -work ${shq(worklib)} ${verilogSrcs.map(shq).join(' ')}`
    }
    if (vhdlSrcs.length > 0) {
      compile += ` && vcom -2008 -nologo -work ${shq(worklib)} ${vhdlSrcs.map(shq).join(' ')}`
    }

    const runScript = [
      preamble(req, false, req.toolHome),
      `vsim -c -lib ${shq(worklib)} -do ${shq('run -all; quit -f')} ${shq(req.top)}`,
    ].join(' && ')

    return [
      { title: 'vlog/vcom 编译', script: compile },
      { title: 'vsim 批处理运行', script: runScript },
    ]
  },
  parse: parseCommon,
}

export const SIM_BACKENDS: Record<SimBackendId, SimBackend> = {
  icarus: IcarusBackend,
  verilator: VerilatorBackend,
  questa: QuestaBackend,
}

/** 解析结果 → 附录 A 的 SimReport（桥接既有 simProgress）；无用例计数时退化为 1/1 或 0/1 */
export function parsedToReport(tool: SimReport['tool'], parsed: ParsedSim, rawLog: string): SimReport {
  const tests = parsed.tests ?? { total: 1, passed: parsed.ok ? 1 : 0 }
  return {
    tool,
    timestamp: Date.now(),
    totalTests: tests.total,
    passedTests: tests.passed,
    log: parsed.keyLines.join('\n') || rawLog.slice(-500),
  }
}
