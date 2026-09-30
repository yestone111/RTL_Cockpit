// RTLCockpit 统一类型定义（v1.5 修 5：portConnections 必需，端口声明含方向/位宽）

export interface PortConnection {
  /** 命名连接时的端口名；位置连接时为 null（用 index 对齐） */
  portName: string | null
  /** 连接表达式原文，如 "clk"、"sum[3:0]"、"1'b0"；空串表示未连接 */
  expr: string
  /** 位置连接序号（命名连接与 expr 二选一使用） */
  index: number
}

export interface PortDecl {
  name: string
  /** 端口方向（全系统统一完整单词；VHDL 的 in/out 在 parser 归一） */
  dir: 'input' | 'output' | 'inout' | 'unknown'
  /** 位宽表达式原文，如 "[7:0]"；无则 undefined */
  width?: string
}

/**
 * 实例所处的 generate 上下文（由外到内的一层）。
 * 用于把 generate 结构画出来/列出来：标签名、生成方式、循环组数。
 */
export interface GenerateFrame {
  /** 块标签（`begin : label`）；无标签时为空串 */
  label: string
  /** 生成方式：for 循环 / if 条件 / case / 裸 begin / generate 区 */
  kind: 'for' | 'if' | 'case' | 'block' | 'generate'
  /** for 的循环边界表达式原文，如 "NUM_TC_QUAD" 或 "8" */
  bound?: string
  /** 边界能解析成数值时给出组数（如 NUM_TC_QUAD=4 → 4） */
  count?: number
  /** 块起始行 */
  line: number
}

/** 参数声明：名字 + 默认表达式原文（如 NUM_TC_QUAD、8、32'h26_08_18_15） */
export interface ParamDecl {
  name: string
  expr: string
}

export interface InstanceInfo {
  instanceName: string
  moduleName: string
  file: string
  lineRange: [number, number]
  portConnections: PortConnection[]
  /** 实例化所在父模块名（解析期回填） */
  parentModule?: string
  /** 所处的 generate 嵌套路径（由外到内）；不在 generate 内则为空数组 */
  generatePath?: GenerateFrame[]
  /** `#(.NAME(expr))` 命名参数覆盖：参数名 → 覆盖表达式原文 */
  paramOverrides?: Record<string, string>
  /** `#(expr)` 位置参数覆盖：按声明顺序对应模块参数 */
  paramPositional?: string[]
}

export interface ModuleInfo {
  moduleName: string
  file: string
  lineRange: [number, number]
  ports: PortDecl[]
  instances: InstanceInfo[]
  language: 'verilog' | 'systemverilog' | 'vhdl'
  /** 模块参数声明（ANSI 头 #(...) 或体内 parameter/localparam） */
  params?: ParamDecl[]
}

/** 实例化树节点：每个节点代表一次实例化 */
export interface InstanceNode {
  /** 工程内唯一路径 id，如 "top/u_adder_1" */
  pathId: string
  instanceName: string
  moduleName: string
  file: string
  lineRange: [number, number]
  children: InstanceNode[]
  /** 循环/递归实例化截断标记 */
  recursive?: boolean
  /** 未找到模块定义（IP 黑盒） */
  blackbox?: boolean
  portConnections: PortConnection[]
  /** 该实例所处的 generate 上下文（由外到内）；不在 generate 内则缺省 */
  generatePath?: GenerateFrame[]
}

export type Language = 'verilog' | 'systemverilog' | 'vhdl'

export function detectLanguage(file: string): Language | null {
  const ext = file.toLowerCase().split('.').pop() ?? ''
  if (ext === 'v') return 'verilog'
  if (ext === 'sv') return 'systemverilog'
  if (ext === 'vhd' || ext === 'vhdl') return 'vhdl'
  return null
}
