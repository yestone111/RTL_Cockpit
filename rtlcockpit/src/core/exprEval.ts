// Verilog 整数表达式求值（参数展开用）
//
// 用途：generate 循环边界、参数覆盖等表达式在给定参数作用域下求数值，
// 如 "NUM_TC_QUAD"、"WIDTH*2+1"、"8'd64"、"32'h26_08_18_15"。
//
// 刻意保持小而确定：不支持的语法（拼接/复制 {}、real 等）返回 undefined，
// 由调用方回退为符号展示，绝不瞎猜一个数。

export type ParamScope = ReadonlyMap<string, number>

/** 求表达式整数值；无法求值（未知标识符/不支持语法/除零）时返回 undefined。 */
export function evalExpr(input: string, scope: ParamScope): number | undefined {
  const p = new Parser(input, scope)
  const v = p.parseTernary()
  if (!p.atEnd()) return undefined
  return v
}

class Parser {
  private i = 0
  private readonly n: number
  constructor(
    private readonly src: string,
    private readonly scope: ParamScope,
  ) {
    this.n = src.length
  }

  atEnd(): boolean {
    this.skipWs()
    return this.i >= this.n
  }

  private skipWs(): void {
    while (this.i < this.n && /\s/.test(this.src[this.i])) this.i++
  }

  // ternary := logicalOr ('?' ternary ':' ternary)?
  parseTernary(): number | undefined {
    const cond = this.parseLogicalOr()
    if (cond === undefined) return undefined
    this.skipWs()
    if (this.src[this.i] !== '?') return cond
    this.i++
    const a = this.parseTernary()
    this.skipWs()
    if (this.src[this.i] !== ':') return undefined
    this.i++
    const b = this.parseTernary()
    if (a === undefined || b === undefined) return undefined
    return cond !== 0 ? a : b
  }

  // 左结合二元层；ops 中长运算符必须在前
  private binary(
    ops: string[],
    next: () => number | undefined,
    apply: (op: string, a: number, b: number) => number | undefined,
  ): number | undefined {
    let left = next()
    if (left === undefined) return undefined
    for (;;) {
      this.skipWs()
      const op = ops.find(o => this.src.startsWith(o, this.i))
      if (!op) return left
      this.i += op.length
      const right = next()
      if (right === undefined) return undefined
      const r = apply(op, left, right)
      if (r === undefined) return undefined
      left = r
    }
  }

  private parseLogicalOr(): number | undefined {
    return this.binary(['||'], () => this.parseLogicalAnd(),
      (_o, a, b) => (a !== 0 || b !== 0) ? 1 : 0)
  }
  private parseLogicalAnd(): number | undefined {
    return this.binary(['&&'], () => this.parseBitOr(),
      (_o, a, b) => (a !== 0 && b !== 0) ? 1 : 0)
  }
  private parseBitOr(): number | undefined {
    return this.binary(['|'], () => this.parseBitXor(), (_o, a, b) => a | b)
  }
  private parseBitXor(): number | undefined {
    return this.binary(['^'], () => this.parseBitAnd(), (_o, a, b) => a ^ b)
  }
  private parseBitAnd(): number | undefined {
    return this.binary(['&'], () => this.parseEquality(), (_o, a, b) => a & b)
  }
  private parseEquality(): number | undefined {
    return this.binary(['==', '!='], () => this.parseRelational(), (op, a, b) =>
      op === '==' ? (a === b ? 1 : 0) : (a !== b ? 1 : 0))
  }
  private parseRelational(): number | undefined {
    return this.binary(['<=', '>=', '<', '>'], () => this.parseShift(), (op, a, b) => {
      const hit = op === '<' ? a < b : op === '<=' ? a <= b : op === '>' ? a > b : a >= b
      return hit ? 1 : 0
    })
  }
  private parseShift(): number | undefined {
    return this.binary(['<<', '>>'], () => this.parseAddSub(), (op, a, b) =>
      op === '<<' ? a << b : a >> b)
  }
  private parseAddSub(): number | undefined {
    return this.binary(['+', '-'], () => this.parseMulDiv(), (op, a, b) =>
      op === '+' ? a + b : a - b)
  }
  private parseMulDiv(): number | undefined {
    return this.binary(['*', '/', '%'], () => this.parseUnary(), (op, a, b) => {
      if (op === '*') return a * b
      if (b === 0) return undefined
      return op === '/' ? Math.trunc(a / b) : a % b
    })
  }

  private parseUnary(): number | undefined {
    this.skipWs()
    const c = this.src[this.i]
    if (c === '-' || c === '+' || c === '~' || c === '!') {
      this.i++
      const v = this.parseUnary()
      if (v === undefined) return undefined
      if (c === '-') return -v
      if (c === '~') return ~v
      if (c === '!') return v === 0 ? 1 : 0
      return v
    }
    return this.parsePrimary()
  }

  private parsePrimary(): number | undefined {
    this.skipWs()
    if (this.src[this.i] === '(') {
      this.i++
      const v = this.parseTernary()
      this.skipWs()
      if (this.src[this.i] !== ')') return undefined
      this.i++
      return v
    }
    return this.parseNumberOrIdent()
  }

  private parseNumberOrIdent(): number | undefined {
    this.skipWs()
    const rest = this.src.slice(this.i)

    // based literal： [size]'s?base digits  或  'base digits
    let m = /^(\d*)\s*'[sS]?([bBoOdDhH])\s*([0-9a-fA-F_xXzZ?]*)/.exec(rest)
    if (m) {
      this.i += m[0].length
      const base = m[2].toLowerCase()
      const digits = m[3].replaceAll('_', '').replaceAll(/[xXzZ?]/g, '0')
      const radix = base === 'h' ? 16 : base === 'b' ? 2 : base === 'o' ? 8 : 10
      if (digits === '') return 0
      const v = Number.parseInt(digits, radix)
      return Number.isNaN(v) ? undefined : v
    }

    // 十进制整数
    m = /^\d+(?![A-Za-z_])/.exec(rest)
    if (m) {
      this.i += m[0].length
      return Number(m[0])
    }

    // 标识符（参数引用）
    m = /^[A-Za-z_]\w*/.exec(rest)
    if (m) {
      this.i += m[0].length
      return this.scope.has(m[0]) ? this.scope.get(m[0]) : undefined
    }

    // 拼接/复制等：不支持
    return undefined
  }
}
