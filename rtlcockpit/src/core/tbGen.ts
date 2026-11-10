// 自动测试台生成（P2b，2026-10-21，R52）
//
// 用户需求（原话）："rtlcockpit 中好像没有点击就能仿真的按钮" → 选方案 3（先做**自动生成 wrapper TB**，再做可选 TB）。
// 这是"没有 TB 也能点一下就看结果/出覆盖率"的基础：为**选中模块**生成一个自包含的测试台。
//
// 设计原则（诚实优先）：
//   · **只用端口表能确定的东西**：方向/位宽/名字类别（clk/rst/valid/data）。不猜协议、不猜握手时序。
//   · **输出一律不驱动**（TB 只观察）；`inout` 声明成 wire 并**明确警告不驱动**（否则会把双向口钉死）。
//   · 位宽是**参数表达式**（如 `[WIDTH-1:0]`）时无法在 TB 里引用模块参数 → 用 `defaultWidth` 兜底并**记一条警告**，
//     绝不假装知道真实位宽。
//   · 复位极性沿用 `portTiming` 的三层证据（若调用方给了源码）；没给就按名字（`n` 结尾 = 低有效）并记警告。
//   · 没有识别到时钟：照样生成，但**警告"激励不会随时间推进"**（组合逻辑 TB 也只能这样）。
//   · 激励是**确定性**的（计数器/线性序列），不用 `$random` —— 同一次输入必须复现同样的波形与覆盖率。

import type { ModuleInfo, PortDecl } from './types'
import { analyzePortTiming, classifyPortKind } from './portTiming'

export interface TbGenOptions {
  /** 时钟周期（ns）；默认 10 */
  clkPeriodNs?: number
  /** 复位保持拍数；默认 4 */
  resetCycles?: number
  /** 总拍数；默认 32 */
  cycles?: number
  /** 是否 dump VCD（真波形 A 路线用得上） */
  dumpVcd?: boolean
  /** 位宽无法解析时的兜底宽度；默认 8 */
  defaultWidth?: number
  /** 源码（给了才能用 portTiming 的复位三层证据；不给就退回名字判据） */
  source?: string
}

export interface TbGenResult {
  /** 生成的 SystemVerilog 测试台全文 */
  code: string
  /** TB 模块名（= <module>_auto_tb） */
  tbName: string
  clocks: string[]
  resets: { name: string; activeLow: boolean; evidence: string }[]
  validish: string[]
  dataInputs: string[]
  /** 端口名 → 用来声明 TB 变量的位宽（已解析或兜底） */
  widths: Record<string, string>
  warnings: string[]
  /** 明确不支持、因此**没有**驱动的端口（不静默） */
  unsupported: string[]
}

/** 位宽原文 → TB 里可用的位宽；参数表达式无法在 TB 作用域解析 → 兜底 + 警告 */
const PARAM_WIDTH_RE = /[A-Za-z_][A-Za-z0-9_$]*/

function resolveWidth(p: PortDecl, warnings: string[], fallback: number): string {
  const w = p.width?.trim()
  if (!w) return ''
  const inner = w.replace(/^\[/, '').replace(/\]$/, '').trim()
  const parts = inner.split(':')
  if (parts.length !== 2) {
    warnings.push(`${p.name}：位宽 "${w}" 不是 [msb:lsb] 形式，按 ${fallback} bit 兜底`)
    return `[${fallback - 1}:0]`
  }
  const [a, b] = parts.map(x => x.trim())
  const aNum = Number(a)
  const bNum = Number(b)
  if (Number.isFinite(aNum) && Number.isFinite(bNum)) return `[${a}:${b}]`
  // 参数表达式（如 [WIDTH-1:0]）：TB 里没有这个参数 → 兜底并**如实记警告**
  if (PARAM_WIDTH_RE.test(a) || PARAM_WIDTH_RE.test(b)) {
    warnings.push(
      `${p.name}：位宽 "${w}" 含参数/表达式，TB 作用域里没有该参数 → 按 ${fallback} bit 兜底`
      + '（若模块端口位宽依赖参数，请在该模块的 TB 里显式传参）',
    )
    return `[${fallback - 1}:0]`
  }
  warnings.push(`${p.name}：位宽 "${w}" 无法解析，按 ${fallback} bit 兜底`)
  return `[${fallback - 1}:0]`
}

/** 复位极性：给了源码就用 portTiming 的证据；否则按名字（n/_n 结尾 = 低有效） */
function resetPolarity(mod: ModuleInfo, name: string, source: string | undefined,
  warnings: string[]): { activeLow: boolean; evidence: string } {
  if (source !== undefined) {
    const rep = analyzePortTiming(mod, source)
    const hit = rep?.resets.find(r => r.name === name)
    if (hit) return { activeLow: hit.activeLow, evidence: 'portTiming 判据' }
  }
  const byName = /n$|_n$/i.test(name)
  warnings.push(`${name}：没能从代码判出复位极性，按名字（${byName ? '低有效' : '高有效'}）假定`)
  return { activeLow: byName, evidence: '按名字假定' }
}

/**
 * 为一个模块生成 wrapper 测试台。
 *
 * ⚠ 生成的 TB 是**冒烟/激励**性质：能验证"编译得过、跑得动、哪些行被覆盖"，
 * **不能**替代真正的协议级验证（没有握手/时序约束）。
 */
export function generateWrapperTb(mod: ModuleInfo, opts: TbGenOptions = {}): TbGenResult {
  const clkPeriodNs = opts.clkPeriodNs ?? 10
  const resetCycles = opts.resetCycles ?? 4
  const cycles = opts.cycles ?? 32
  const dw = opts.defaultWidth ?? 8
  const warnings: string[] = []
  const unsupported: string[] = []
  const clocks: string[] = []
  const resets: { name: string; activeLow: boolean; evidence: string }[] = []
  const validish: string[] = []
  const dataInputs: string[] = []
  const widths: Record<string, string> = {}

  const portOf = (dir: 'input' | 'output' | 'inout'): PortDecl[] =>
    mod.ports.filter(p => p.dir === dir)

  for (const p of mod.ports) {
    widths[p.name] = resolveWidth(p, warnings, dw)
    if (p.dir === 'inout') unsupported.push(p.name)
    if (p.dir === 'unknown') unsupported.push(p.name)
  }

  // 输入分类：时钟 > 复位 > valid 类 > 其余按数据
  for (const p of portOf('input')) {
    const kind = classifyPortKind(p.name, p.width ?? '')
    if (kind === 'clock') { clocks.push(p.name); continue }
    if (kind === 'reset') {
      const pol = resetPolarity(mod, p.name, opts.source, warnings)
      resets.push({ name: p.name, ...pol })
      continue
    }
    if (kind === 'valid') { validish.push(p.name); continue }
    dataInputs.push(p.name)
  }

  if (clocks.length === 0) warnings.push('没有识别到时钟端口：激励不会随时间推进（组合逻辑 TB 只能这样）')
  if (clocks.length > 1) warnings.push(`识别到多个时钟（${clocks.join('、')}）：全部同相驱动，多时钟域比值保持 1:1`)
  if (resets.length > 1) warnings.push(`识别到多个复位（${resets.map(r => r.name).join('、')}）：同时释放`)
  if (unsupported.length > 0) {
    warnings.push(`${unsupported.join('、')}：inout/未知方向端口**不驱动**（悬空），避免把双向口钉死`)
  }

  const tbName = `${mod.moduleName}_auto_tb`
  const L: string[] = []
  L.push(`// 自动生成的 wrapper 测试台（RTLCockpit P2b；模块 ${mod.moduleName}）`)
  L.push('// 性质：冒烟/激励级 —— 只看"编译得过、跑得动、哪些行被覆盖"，**不是**协议级验证。')
  L.push('// 激励是确定性的（计数器序列），同一次输入可复现同样的波形与覆盖率。')
  if (warnings.length > 0) {
    L.push('//')
    for (const w of warnings) L.push(`// ⚠ ${w}`)
  }
  L.push('`timescale 1ns/1ps')
  L.push('')
  L.push(`module ${tbName};`)
  // 变量声明
  for (const p of mod.ports) {
    const w = widths[p.name] ?? ''
    const wpart = w ? `${w} ` : ''
    if (p.dir === 'input') L.push(`  logic ${wpart}${p.name};`)
    else if (p.dir === 'output') L.push(`  wire  ${wpart}${p.name}_obs;`)
    else L.push(`  wire  ${wpart}${p.name}_io;`)
  }
  L.push(`  int unsigned __cnt;`)
  L.push('')
  // 例化
  L.push(`  ${mod.moduleName} u_dut (`)
  const conns: string[] = []
  for (const p of mod.ports) {
    const sig = p.dir === 'input' ? p.name : (p.dir === 'output' ? `${p.name}_obs` : `${p.name}_io`)
    conns.push(`    .${p.name}(${sig})`)
  }
  L.push(conns.join(',\n'))
  L.push('  );')
  L.push('')
  // 时钟
  for (const c of clocks) {
    L.push(`  initial ${c} = 1'b0;`)
    L.push(`  always #(${clkPeriodNs / 2}) ${c} = ~${c};`)
  }
  L.push('')
  // 过程
  L.push('  initial begin')
  if (opts.dumpVcd === true) {
    L.push(`    $dumpfile("${tbName}.vcd");`)
    L.push('    $dumpvars(0, ' + tbName + ');')
  }
  // 输入初值
  for (const p of dataInputs) L.push(`    ${p} = '0;`)
  for (const p of validish) L.push(`    ${p} = 1'b0;`)
  for (const r of resets) L.push(`    ${r.name} = 1'b${r.activeLow ? 0 : 1};   // 复位有效（${r.activeLow ? '低' : '高'}有效${r.evidence ? `：${r.evidence}` : ''}）`)
  for (const c of clocks) L.push(`    #${(clkPeriodNs / 2).toFixed(1)};   // 让时钟先动起来（${c}）`)
  // 复位保持
  if (resets.length > 0) {
    L.push(`    repeat (${resetCycles}) @(posedge ${clocks[0] ?? '#' + clkPeriodNs});`)
    for (const r of resets) L.push(`    ${r.name} = 1'b${r.activeLow ? 1 : 0};   // 释放复位`)
  }
  // 激励循环
  const clkEdge = clocks[0] ?? '#10'
  L.push(`    for (__cnt = 0; __cnt < ${cycles}; __cnt++) begin`)
  for (const p of validish) L.push(`      ${p} = 1'b1;`)
  for (const p of dataInputs) {
    const w = widths[p] ?? ''
    const inner = w.replace(/^\[/, '').replace(/\]$/, '')
    const msb = inner.split(':')[0]?.trim()
    const wNum = Number(msb)
    const cast = Number.isFinite(wNum) && wNum >= 0 ? `${wNum + 1}'(` : `'(` 
    L.push(`      ${p} = 32'(__cnt * 7 + 1);   // 确定性激励`)
  }
  L.push(`      @(posedge ${clkEdge});`)
  L.push('    end')
  L.push(`    $display("[%0t] ${tbName}: ${cycles} 拍完成（冒烟级）", $time);`)
  L.push('    $finish;')
  L.push('  end')
  L.push('endmodule')
  L.push('')

  return { code: L.join('\n'), tbName, clocks, resets, validish, dataInputs, widths, warnings, unsupported }
}
