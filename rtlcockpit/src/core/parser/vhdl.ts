// VHDL 解析器（v1.0 §3.3：行级正则，精度不要求高；component 名当模块名，不追踪 entity 绑定）

import type { InstanceInfo, ModuleInfo, PortConnection, PortDecl } from '../types'
import { parsePortConnections } from './verilog'

function stripVhdlComments(src: string): string {
  return src.split('\n').map(line => {
    const idx = line.indexOf('--')
    return idx >= 0 ? line.slice(0, idx) + ' '.repeat(line.length - idx) : line
  }).join('\n')
}

function lineOf(src: string, offset: number): number {
  let line = 1
  for (let i = 0; i < offset && i < src.length; i++) if (src[i] === '\n') line++
  return line
}

function parseVhdlPorts(portBlock: string): PortDecl[] {
  const ports: PortDecl[] = []
  for (const decl of portBlock.split(';')) {
    const m = decl.match(/([A-Za-z_]\w*)\s*:\s*(in|out|inout|buffer)\b\s*([A-Za-z_][\w() ]*)/i)
    if (!m) continue
    const typeText = m[3]
    const widthM = typeText.match(/\(([^)]*)\)/)
    // 归一化方向：VHDL 的 in/out 统一为 input/output；buffer 视为双向
    const rawDir = m[2].toLowerCase()
    const dir: PortDecl['dir'] = rawDir === 'in' ? 'input'
      : rawDir === 'out' ? 'output'
      : 'inout'
    ports.push({
      name: m[1],
      dir,
      width: widthM ? `(${widthM[1]})` : undefined,
    })
  }
  return ports
}

export function parseVhdl(src: string, file: string): ModuleInfo[] {
  const clean = stripVhdlComments(src)
  const modules: ModuleInfo[] = []

  // entity 块
  const entRe = /\bentity\s+([A-Za-z_]\w*)\s+is\b/gi
  let em: RegExpExecArray | null
  while ((em = entRe.exec(clean))) {
    const name = em[1]
    const start = em.index
    // 找对应 end（end [entity] [name];）
    const endRe = new RegExp(`\\bend\\s+(?:entity\\s+)?(?:${name}\\s*)?;`, 'i')
    endRe.lastIndex = start
    const rest = clean.slice(entRe.lastIndex)
    const endM = endRe.exec(rest)
    const endIdx = endM ? entRe.lastIndex + endM.index + endM[0].length : clean.length

    const entBody = clean.slice(em.index, endIdx)
    // port ( ... );
    const portM = /\bport\s*\(([\s\S]*?)\)\s*;/i.exec(entBody)
    const ports = portM ? parseVhdlPorts(portM[1]) : []

    modules.push({
      moduleName: name,
      file,
      lineRange: [lineOf(clean, start), lineOf(clean, endIdx)],
      ports,
      instances: [],
      language: 'vhdl',
    })
    entRe.lastIndex = endIdx
  }

  // architecture 块中提取实例化，挂到对应 entity
  const archRe = /\barchitecture\s+([A-Za-z_]\w*)\s+of\s+([A-Za-z_]\w*)\s+is\b/gi
  let am: RegExpExecArray | null
  while ((am = archRe.exec(clean))) {
    const entName = am[2]
    const archName = am[1]
    const start = am.index
    const rest = clean.slice(archRe.lastIndex)
    // 只能匹配 end / end architecture / end architecture <archName> / end <archName>，
    // 避免组件声明中的 “end component;” 被误认为 architecture 结束。
    const endM = new RegExp(
      `\\bend\\s+(?:architecture\\s+)?(?:${archName}\\s*)?;|\\bend\\s*;`,
      'i',
    ).exec(rest)
    const endIdx = endM ? archRe.lastIndex + endM.index + endM[0].length : clean.length
    const archBody = clean.slice(am.index, endIdx)

    // label : comp_name [generic map (...)] port map (...);
    const instRe = /([A-Za-z_]\w*)\s*:\s*([A-Za-z_]\w*)\s*(?:generic\s+map\s*\([^;]*?\)\s*)?port\s+map\s*\(([^;]*?)\)\s*;/gi
    let im: RegExpExecArray | null
    const instances: InstanceInfo[] = []
    while ((im = instRe.exec(archBody))) {
      const conns: PortConnection[] = []
      const parts = im[3].split(',')
      parts.forEach((p, idx) => {
        const nm = p.match(/([A-Za-z_]\w*)\s*=>\s*(.+)/)
        if (nm) conns.push({ portName: nm[1], expr: nm[2].trim(), index: idx })
        else if (p.trim()) conns.push({ portName: null, expr: p.trim(), index: idx })
      })
      // 兼容 verilog parsePortConnections 的空表返回习惯
      void parsePortConnections
      const absStart = am.index + im.index
      instances.push({
        instanceName: im[1],
        moduleName: im[2],
        file,
        lineRange: [lineOf(clean, absStart), lineOf(clean, absStart + im[0].length)],
        portConnections: conns,
      })
    }

    const mod = modules.find(m => m.moduleName === entName)
    if (mod) {
      mod.instances.push(...instances)
      mod.lineRange[1] = Math.max(mod.lineRange[1], lineOf(clean, endIdx))
    } else {
      modules.push({
        moduleName: entName,
        file,
        lineRange: [lineOf(clean, start), lineOf(clean, endIdx)],
        ports: [],
        instances,
        language: 'vhdl',
      })
    }
    archRe.lastIndex = endIdx
  }

  return modules
}
