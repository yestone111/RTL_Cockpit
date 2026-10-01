// 层次化参数绑定（elaboration）
//
// Verilog 语义：子模块实例化时 #(.PARAM(expr)) 覆盖默认值；
// 覆盖表达式在**父模块**的参数作用域里求值（如 .N(OUTER_N)），
// 默认表达式在模块自身作用域按声明顺序求值（可引用前一个参数）。
// 同一模块被不同参数例化时，必须各自独立绑定，不能共享。

import type { InstanceInfo, ModuleInfo } from './types'
import { evalExpr, type ParamScope } from './exprEval'

export type BoundParams = Map<string, number>

/**
 * 计算某实例对应模块的参数实际值。
 *
 * @param def   被实例化模块的定义
 * @param inst  实例（携带 #() 覆盖）；顶层伪实例传 undefined
 * @param parentScope 父模块实例的参数作用域（覆盖表达式在此求值）
 */
export function bindParams(
  def: ModuleInfo,
  inst: InstanceInfo | undefined,
  parentScope: ParamScope,
): BoundParams {
  const bound = new Map<string, number>()

  // ① 默认值：按声明顺序，允许引用同模块前面的参数
  for (const p of def.params ?? []) {
    const v = evalExpr(p.expr, bound)
    if (v !== undefined) bound.set(p.name, v)
  }

  // 没有实例（顶层）：默认值即最终值
  if (!inst) return bound

  // ② 位置覆盖：按声明顺序
  const decls = def.params ?? []
  inst.paramPositional?.forEach((expr, idx) => {
    const name = decls[idx]?.name
    if (!name) return
    const v = evalExpr(expr, parentScope)
    if (v !== undefined) bound.set(name, v)
  })

  // ③ 命名覆盖
  for (const [name, expr] of Object.entries(inst.paramOverrides ?? {})) {
    const v = evalExpr(expr, parentScope)
    if (v !== undefined) bound.set(name, v)
  }

  return bound
}
