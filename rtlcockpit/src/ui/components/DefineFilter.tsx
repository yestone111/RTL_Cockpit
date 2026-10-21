// define 筛选（2026-10-16，R50）
//
// 用户要求（原话）："最好增加一个按钮，可以点按进行 define 设置，点击后，根据实际启用代码的情况
// 对代码框架图和信号流像等进行实时调整。同时代码中没有被 define 的代码要变成灰色。"
// 位置（用户确认）：放在右侧结果面板工具行 `.right-tabs` 里「找到我」左边。
// 弹层结构（用户确认）：上栏=全局宏集合（真正的开关），下栏=按文件（该文件里用到的条件与当前走哪一支）。
//
// 诚实边界：Verilog 的 `` `define `` 是**全局宏**，不是文件属性（一个文件的 `define 会泄漏给其后编译的文件，
// 除非 `undef；而 `ifdef 判断的是"此刻这个宏有没有定义"）。所以"开关"只在上栏；
// 下栏按文件只是**视图**，在文件下切换同一件事，并提示"这个宏还在其余 K 处被判断"，避免误以为只影响该文件。

import { useMemo, useState } from 'react'
import type { DefineSet, FileCondition, MacroInfo } from '../../core/preprocess'

export interface DefineFilterProps {
  macros: MacroInfo[]
  conditions: Record<string, FileCondition[]>
  totals: { disabledLines: number; affectedFiles: number; conditionBlocks: number }
  errors: string[]
  defines: DefineSet
  onChange: (next: DefineSet) => void
  /** 当前（已应用）工程规模，给用户一个"改了多少"的参照 */
  counts: { modules: number; instances: number; nodes: number }
  /** 正在用新宏集合重算（buildProject 约 250-300ms，用 deferred 值避免界面卡住） */
  recomputing: boolean
}

/** 预定义的常用预设（其余按工程里实际出现的条件名生成） */
const BUILTIN_PRESETS: { label: string; title: string; set: DefineSet }[] = [
  { label: '综合', title: '只开 SYNTHESIS（综合路径）', set: { SYNTHESIS: '1' } },
  { label: '仿真', title: '清掉 SYNTHESIS（仿真路径）', set: {} },
]

export function DefineFilter(props: DefineFilterProps) {
  const { macros, conditions, totals, errors, defines, onChange, counts, recomputing } = props
  const [open, setOpen] = useState(false)
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [draft, setDraft] = useState('')

  const active = Object.keys(defines)
  const summary = active.length === 0 ? '未设置' : active.slice(0, 3).join('、') + (active.length > 3 ? ` 等 ${active.length} 个` : '')

  /** 有条件的文件（按排除行数降序；没有条件的文件不进下栏，否则 70 行太长） */
  const condFiles = useMemo(() => {
    const rows = Object.entries(conditions).map(([file, conds]) => {
      const blocks = conds.filter(c => c.kind === 'ifdef' || c.kind === 'ifndef')
      const names = [...new Set(conds.map(c => c.name))]
      return { file, conds, blocks: blocks.length, names }
    })
    rows.sort((a, b) => b.blocks - a.blocks || a.file.localeCompare(b.file))
    return rows
  }, [conditions])

  const toggle = (name: string, on: boolean): void => {
    const next: DefineSet = { ...defines }
    if (on) next[name] = next[name] ?? '1'
    else delete next[name]
    onChange(next)
  }

  const addDraft = (): void => {
    const t = draft.trim()
    if (!t) return
    const [n, ...rest] = t.split('=')
    const name = n.trim()
    if (!/^[A-Za-z_][A-Za-z0-9_$]*$/.test(name)) return
    onChange({ ...defines, [name]: rest.join('=').trim() })
    setDraft('')
  }

  return (
    <>
      <button className={`mini-btn defines-open${active.length > 0 ? ' active' : ''}`}
              data-testid="defines-open"
              onClick={() => setOpen(v => !v)}
              title="条件编译（`ifdef）宏设置：切一个宏，框图/信号流按真正会编译的代码重算，被排除的代码在编辑器里变灰">
        🔧 define 筛选{active.length > 0 ? `：${summary}` : ''}
        {recomputing ? ' ⏳' : ''}
      </button>

      {open && (
        <div className="defines-overlay" data-testid="defines-panel">
          <div className="defines-box">
            <div className="defines-head">
              <b>🔧 define 筛选</b>
              <span className="defines-counts" data-testid="defines-counts">
                {recomputing
                  ? '重算中…'
                  : `当前工程：modules ${counts.modules} · instances ${counts.instances} · 树节点 ${counts.nodes}`}
              </span>
              <span className="spacer" />
              <button className="mini-btn" data-testid="defines-default"
                      onClick={() => onChange({})}
                      title="清空所有宏（回退到『没有任何命令行宏』的默认）">按工程默认</button>
              <button className="mini-btn" data-testid="defines-close" onClick={() => setOpen(false)}>关闭</button>
            </div>

            <div className="defines-presets">
              <span className="defines-label">预设：</span>
              {BUILTIN_PRESETS.map(p => (
                <button key={p.label} className="mini-btn" title={p.title}
                        data-testid={`defines-preset-${p.label}`}
                        onClick={() => onChange({ ...p.set })}>{p.label}</button>
              ))}
              {macros.filter(m => m.tests > 0).slice(0, 8).map(m => (
                <button key={m.name} className="mini-btn" data-testid={`defines-preset-${m.name}`}
                        title={`只开 ${m.name}（被 ${m.tests} 处判断）`}
                        onClick={() => onChange({ [m.name]: '1' })}>{m.name}</button>
              ))}
            </div>

            <div className="defines-cols">
              <div className="defines-col">
                <div className="defines-col-head">全局宏集合（真正的开关）</div>
                <div className="defines-list">
                  {macros.length === 0 && <div className="defines-empty">工程里没有条件编译（没找到 `ifdef / `define）</div>}
                  {macros.map(m => (
                    <label className="defines-row" key={m.name} data-testid={`defines-macro-${m.name}`}>
                      <input type="checkbox" checked={Object.prototype.hasOwnProperty.call(defines, m.name)}
                             onChange={e => toggle(m.name, e.target.checked)} />
                      <code>{m.name}</code>
                      <span className="defines-src">
                        {m.definedAt
                          ? `${m.definedAt.file}:${m.definedAt.line}${m.definedAt.value ? ` = ${m.definedAt.value}` : ''}`
                          : '工程内未定义（命令行/filelist 提供）'}
                      </span>
                      <span className="defines-tests">{m.tests > 0 ? `被 ${m.tests} 处判断` : '未被判断'}</span>
                    </label>
                  ))}
                </div>
                <div className="defines-add">
                  <input className="defines-input" data-testid="defines-add-input" placeholder="NAME 或 NAME=VALUE"
                         value={draft}
                         onChange={e => setDraft(e.target.value)}
                         onKeyDown={e => { if (e.key === 'Enter') addDraft() }} />
                  <button className="mini-btn" data-testid="defines-add-btn" onClick={addDraft}>添加</button>
                </div>
              </div>

              <div className="defines-col">
                <div className="defines-col-head">按文件（{condFiles.length} 个文件有条件编译）</div>
                <div className="defines-list">
                  {condFiles.map(f => {
                    const isOpen = expanded.has(f.file)
                    return (
                      <div className="defines-file" key={f.file}>
                        <button className="defines-file-head" data-testid={`defines-file-${f.file}`}
                                onClick={() => setExpanded(prev => {
                                  const n = new Set(prev)
                                  if (n.has(f.file)) n.delete(f.file); else n.add(f.file)
                                  return n
                                })}>
                          {isOpen ? '▾' : '▸'} {f.file}
                          <span className="defines-tests">{f.blocks} 个条件块 · {f.names.length} 个宏</span>
                        </button>
                        {isOpen && (
                          <div className="defines-conds">
                            {f.conds.filter(c => c.kind !== 'elsif').map(c => {
                              const on = Object.prototype.hasOwnProperty.call(defines, c.name)
                              const others = macros.find(m => m.name === c.name)?.tests ?? 0
                              return (
                                <label className="defines-row small" key={`${f.file}:${c.line}`}
                                       data-testid={`defines-cond-${f.file}-${c.line}`}>
                                  <input type="checkbox" checked={on} onChange={e => toggle(c.name, e.target.checked)} />
                                  <code>{c.name}</code>
                                  <span className={`defines-taken ${c.taken ? 'on' : 'off'}`}>
                                    {c.kind === 'ifdef' ? '`ifdef' : '`ifndef'} → {c.taken ? '这一支会编译' : '这一支被排除'}
                                  </span>
                                  <span className="defines-tests">
                                    {others > 1 ? `该宏还在其余 ${others - 1} 处被判断（切换是全局的）` : 'L' + c.line}
                                  </span>
                                </label>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>

            <div className="defines-foot">
              <span data-testid="defines-impact">
                影响面：将排除 <b>{totals.disabledLines}</b> 行 · <b>{totals.affectedFiles}</b> 个文件 ·{' '}
                <b>{totals.conditionBlocks}</b> 个条件块
              </span>
              {errors.length > 0 && (
                <span className="defines-err" data-testid="defines-errors">
                  ⚠ 条件结构问题 {errors.length} 处（如实报，不猜）：{errors.slice(0, 2).join('；')}
                </span>
              )}
              <span className="spacer" />
              <span className="defines-hint">被排除的代码在编辑器里变灰（悬停可看原因）</span>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
