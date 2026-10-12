// 配置页（v1.2 §5：七类分组、左侧导航、热生效、导出/导入、搜索；修 19：探测需确认）

import { useMemo, useState } from 'react'
import type { CockpitConfig } from '../../core/config'
import { GATE_RULES } from '../../core/gate'
import { defaultConfig } from '../../core/config'

interface Props {
  cfg: CockpitConfig
  /** 工程里可用的 .sdc 文件（闸门打开后供"选用哪一份"；R38） */
  sdcFiles?: string[]
  onChange: (cfg: CockpitConfig) => void
  onClose: () => void
}

type SectionKey = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H'
const SECTIONS: { key: SectionKey; name: string }[] = [
  { key: 'A', name: '模型' }, { key: 'B', name: '仿真后端' }, { key: 'C', name: '增强模块' },
  { key: 'D', name: '框图显示' }, { key: 'E', name: '进度工期' }, { key: 'F', name: '吐槽专区' },
  { key: 'G', name: '路径缓存' }, { key: 'H', name: 'Vibe Coding' },
]

function Row(props: { label: string; tip?: string; children: React.ReactNode; hidden?: boolean }) {
  if (props.hidden) return null
  return (
    <div className="cfg-row" title={props.tip}>
      <span className="cfg-label">{props.label}</span>
      <span className="cfg-field">{props.children}</span>
    </div>
  )
}

function Bool(props: { value: boolean; onChange: (v: boolean) => void }) {
  return <input type="checkbox" checked={props.value} onChange={e => props.onChange(e.target.checked)} />
}

function Sel<T extends string>(props: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <select className="config-select" value={props.value}
            onChange={e => props.onChange(e.target.value as T)}>
      {props.options.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
    </select>
  )
}

function Num(props: { value: number; onChange: (v: number) => void; step?: number; min?: number }) {
  return <input type="number" value={props.value} step={props.step ?? 1} min={props.min}
                onChange={e => props.onChange(Number(e.target.value))} />
}

function Text(props: { value: string; onChange: (v: string) => void; width?: number }) {
  return <input type="text" value={props.value} style={{ width: props.width ?? 220 }}
                onChange={e => props.onChange(e.target.value)} />
}

export default function ConfigPage(p: Props) {
  const [section, setSection] = useState<SectionKey>('A')
  const [search, setSearch] = useState('')
  const c = p.cfg
  const set = <K extends keyof CockpitConfig>(key: K, value: CockpitConfig[K]) =>
    p.onChange({ ...c, [key]: value })

  const exportCfg = () => {
    const blob = new Blob([JSON.stringify(c, null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob); a.download = 'rtlcockpit-config.json'; a.click()
    URL.revokeObjectURL(a.href)
  }

  const matches = (text: string) => !search || text.toLowerCase().includes(search.toLowerCase())

  const body = useMemo(() => {
    switch (section) {
      case 'A': return (<>
        <Row label="模型来源" tip="原则一：统一继承 DSH，不自己管端点（v1.2 §2.1）" hidden={!matches('模型来源')}>
          <label><input type="radio" checked={c.model.source === 'inherit'} onChange={() => set('model', { ...c.model, source: 'inherit' })} /> 继承 DSH（推荐）</label>
          <label><input type="radio" checked={c.model.source === 'manual'} onChange={() => set('model', { ...c.model, source: 'manual' })} /> 手动指定</label>
        </Row>
        <Row label="当前模型" tip="DSH 接入后自动侦测显示" hidden={!matches('当前模型')}>
          <input value={c.model.displayName} onChange={e => set('model', { ...c.model, displayName: e.target.value })} />
        </Row>
        <Row label="策略覆盖" tip="自动 = 按能力侦测结果选择" hidden={!matches('策略覆盖')}>
          <select value={c.model.strategyOverride} onChange={e => set('model', { ...c.model, strategyOverride: e.target.value as 'auto' })}>
            <option value="auto">自动（根据能力）</option>
            <option value="strong">强制强模型策略</option>
            <option value="weak">强制弱模型策略</option>
          </select>
        </Row>
        <Row label="能力探测" tip="修 19：探测会消耗 token，需用户确认（DSH 接入后可用）" hidden={!matches('能力探测')}>
          <label><Bool value={c.model.probeConfirmed} onChange={v => set('model', { ...c.model, probeConfirmed: v })} /> 允许首次启动时做能力探测</label>
        </Row>
      </>)
      case 'B': return (<>
        <Row label="默认后端" hidden={!matches('默认后端')}>
          <select value={c.sim.defaultBackend}
                  onChange={e => set('sim', { ...c.sim, defaultBackend: e.target.value as CockpitConfig['sim']['defaultBackend'] })}>
            <option value="icarus">Icarus Verilog</option>
            <option value="verilator">Verilator</option>
            <option value="questa">QuestaSim</option>
          </select>
          <span className="cfg-note">Ubuntu 默认使用 QuestaSim；Icarus 可作为轻量回退，Verilator 安装后自动可用</span>
        </Row>
        <Row label="MSYS2 根目录" tip="仅 Windows 需要；Ubuntu 下使用 /bin/bash" hidden={!matches('MSYS2 根目录')}>
          <Text value={c.sim.msys2Root} onChange={v => set('sim', { ...c.sim, msys2Root: v })} />
        </Row>
        <Row label="QuestaSim 目录" tip="QuestaSim 安装根，其下应包含 bin/vsim" hidden={!matches('QuestaSim 目录')}>
          <Text value={c.sim.questaHome} width={260} onChange={v => set('sim', { ...c.sim, questaHome: v })} />
        </Row>
        <Row label="测试台文件" tip="相对工程根，如 sim/tb_smoke.sv" hidden={!matches('测试台文件')}>
          <Text value={c.sim.testbench} onChange={v => set('sim', { ...c.sim, testbench: v })} />
        </Row>
        <Row label="RTL 源文件" tip="相对工程根，每行一个" hidden={!matches('RTL 源文件')}>
          <textarea rows={5} style={{ width: 320 }} value={c.sim.sources.join('\n')}
                    onChange={e => set('sim', { ...c.sim, sources: e.target.value.split('\n').map(s => s.trim()).filter(Boolean) })} />
        </Row>
        <Row label="顶层模块" tip="留空则由工具自行推断" hidden={!matches('顶层模块')}>
          <Text value={c.sim.top} width={140} onChange={v => set('sim', { ...c.sim, top: v })} />
        </Row>
        <Row label="最大仿真周期" hidden={!matches('最大仿真周期')}>
          <Num value={c.sim.maxSimCycles} onChange={v => set('sim', { ...c.sim, maxSimCycles: v })} />
        </Row>
        <Row label="进程超时(秒)" hidden={!matches('进程超时')}>
          <Num value={c.sim.processTimeout} onChange={v => set('sim', { ...c.sim, processTimeout: v })} />
        </Row>
      </>)
      case 'C': return (<>
        <Row label="结构闸门（2610.11030）"
             tip="把 rtl-gate 的 15 条结构/规范检查接进来（CDC 同步、组合环、锁存器、多驱动、门控时钟…）。&#10;灵感来自论文 arXiv 2610.11030（把书面原则编译成确定性的工具闸门）。&#10;它管写法、STA 管结果；检查是启发式的，必须双向验收（好代码不误报、坏代码不漏报）。&#10;默认关闭，勾选后右侧出现「闸门」页签，手动点「运行闸门」。"
             hidden={!matches('闸门') && !matches('gate') && !matches('rtl-gate') && !matches('2610')}>
          {/* 「严格模式」是打开闸门**之后**的选项 → 与开关**同一行、在右侧**展开（R37） */}
          <span className="cfg-inline">
            <Bool value={c.enhancements.gate.enabled}
                  onChange={v => set('enhancements', { ...c.enhancements, gate: { ...c.enhancements.gate, enabled: v } })} />
            {c.enhancements.gate.enabled && (
              <span className="cfg-inline-sub" data-testid="gate-strict-inline"
                    title="勾选后告警也算不合格（默认只看 error：errors===0 即 PASS）">
                <span className="cfg-inline-label">严格模式</span>
                <Bool value={c.enhancements.gate.strict}
                      onChange={v => set('enhancements', { ...c.enhancements, gate: { ...c.enhancements.gate, strict: v } })} />
                <span className="cfg-inline-hint">（告警也算不合格）</span>
              </span>
            )}
          </span>
        </Row>
        {/* R38：闸门打开后，把"用哪份 SDC"和 15 条规则的开关/阈值都列出来 */}
        {c.enhancements.gate.enabled && (
          <>
            <Row label="闸门 SDC" tip="R5「时钟未在 SDC 中约束」需要 SDC。这里选用工程里的哪一份（默认第一份）；选「不使用」则 R5 标跳过。">
              <Sel value={c.enhancements.gate?.sdcFile || ''}
                   options={[['', '自动（第一份）'], ['__none__', '不使用'], ...(p.sdcFiles ?? []).map(f => [f, f] as [string, string])]}
                   onChange={v => set('enhancements', {
                     ...c.enhancements,
                     gate: { ...c.enhancements.gate, sdcFile: v === '__none__' ? '__none__' : v },
                   })} />
            </Row>
            <div className="cfg-subhead" data-testid="gate-rules-head">
              闸门规则（{GATE_RULES.length} 条，取消勾选即不跑；带阈值项的数值可改）
            </div>
            {GATE_RULES.map(r => {
              // 防御：任何缺失都退化成"默认规则"，绝不因为配置形状异常白屏（R47）
              const gateCfg = c.enhancements.gate ?? { rules: {} } as typeof c.enhancements.gate
              const allRules = (gateCfg.rules ?? {}) as Record<string, { enabled?: boolean; params?: Record<string, number | string> }>
              const ov = allRules[r.id] ?? {}
              const params = (r.params ?? {}) as Record<string, number | string>
              const setRule = (patch: { enabled?: boolean; params?: Record<string, number | string> }) => {
                const cur = (c.enhancements.gate.rules ?? {})[r.id] ?? {}
                set('enhancements', {
                  ...c.enhancements,
                  gate: {
                    ...c.enhancements.gate,
                    rules: {
                      ...(c.enhancements.gate.rules ?? {}),
                      [r.id]: { ...cur, ...patch, params: { ...(cur.params ?? {}), ...(patch.params ?? {}) } },
                    },
                  },
                })
              }
              return (
                <Row key={r.id} label={`${r.id} ${r.title}`}
                     tip={`${r.id}（${r.severity === 'error' ? '错误' : '告警'}级）${r.title}`}
                     hidden={false}>
                  <span className="cfg-inline" data-testid={`gate-rule-row-${r.id}`}>
                    <Bool value={ov.enabled !== false} onChange={v => setRule({ enabled: v })} />
                    {Object.entries(params).map(([k, v]) => (
                      <span key={k} className="cfg-inline-sub">
                        <span className="cfg-inline-label">{k}</span>
                        <input className="cfg-num" type="text" size={5}
                               data-testid={`gate-param-${r.id}-${k}`}
                               value={String(ov.params?.[k] ?? v)}
                               onChange={e => {
                                 const raw = e.target.value
                                 const num = Number(raw)
                                 setRule({ params: { [k]: Number.isFinite(num) && raw.trim() !== '' ? num : raw } })
                               }} />
                      </span>
                    ))}
                  </span>
                </Row>
              )
            })}
          </>
        )}
        <Row label="证据与验收（2609.30266 · 2609.20812）"
             tip="AI 回复里的结论必须能对上**独立证据**：&#10;· 2609.30266：证据要独立采集，Agent 自述不算证据&#10;· 2609.20812：验收不许自述（防夸大）&#10;开着时，没有独立证据支撑的结论会在消息里标「自述，未验证」。默认关闭。"
             hidden={!matches('证据') && !matches('2609') && !matches('evidence')}>
          <Bool value={c.enhancements.evidence?.enabled ?? false}
                onChange={v => set('enhancements', { ...c.enhancements, evidence: { enabled: v } })} />
        </Row>
        <Row label="SpecLens（2609.16729）" tip="spec → RTL 增强模块；关闭时零占用（v1.4）" hidden={!matches('speclens')}>
          <Bool value={c.enhancements.speclens.enabled}
                onChange={v => set('enhancements', { ...c.enhancements, speclens: { enabled: v } })} />
        </Row>
        <Row label="Token Stats" hidden={!matches('token')}>
          <Bool value={c.enhancements.tokenStats.enabled}
                onChange={v => set('enhancements', { ...c.enhancements, tokenStats: { enabled: v } })} />
        </Row>
      </>)
      case 'D': return (<>
        <Row label="时钟域着色" tip="修 9：确定=实心 / 推断=半透明虚线 / 未知=灰" hidden={!matches('时钟域着色')}>
          <Bool value={c.diagram.clockDomainColor} onChange={v => set('diagram', { ...c.diagram, clockDomainColor: v })} />
        </Row>
        <Row label="时钟树叠加" tip="在「框架结构」视图上叠加时钟域着色边；「时钟树」视图始终显示" hidden={!matches('时钟树')}>
          <Bool value={c.diagram.clockTree} onChange={v => set('diagram', { ...c.diagram, clockTree: v })} />
        </Row>
        <Row label="复位树叠加" tip="在「框架结构」视图上叠加复位域着色边；「复位树」视图始终显示" hidden={!matches('复位树')}>
          <Bool value={c.diagram.resetTree} onChange={v => set('diagram', { ...c.diagram, resetTree: v })} />
        </Row>
        <Row label="同层分组阈值" tip="修 14：同层实例超过此数自动分组" hidden={!matches('分组')}>
          <Num value={c.diagram.groupSize} onChange={v => set('diagram', { ...c.diagram, groupSize: Math.max(2, v) })} />
        </Row>
        <Row label="节点上限" hidden={!matches('节点上限')}>
          <Num value={c.diagram.nodeLimit} onChange={v => set('diagram', { ...c.diagram, nodeLimit: v })} />
        </Row>
        <Row label="连线样式" hidden={!matches('连线样式')}>
          <select value={c.diagram.linkStyle} onChange={e => set('diagram', { ...c.diagram, linkStyle: e.target.value as 'curve' })}>
            <option value="curve">曲线</option><option value="straight">直线</option>
          </select>
        </Row>
        <Row label="动画" hidden={!matches('动画')}>
          <Bool value={c.diagram.animation} onChange={v => set('diagram', { ...c.diagram, animation: v })} />
        </Row>
        <Row label="自动滚动到当前模块" hidden={!matches('自动滚动')}>
          <Bool value={c.diagram.autoScrollToCurrent} onChange={v => set('diagram', { ...c.diagram, autoScrollToCurrent: v })} />
        </Row>
      </>)
      case 'E': return (<>
        {c.schedule.milestones.map((ms, i) => (
          <Row key={ms.id} label={`里程碑：${ms.name}`} hidden={!matches('里程碑') && !matches(ms.name)}>
            <input type="date" value={ms.date}
                   onChange={e => {
                     const list = [...c.schedule.milestones]
                     list[i] = { ...ms, date: e.target.value }
                     set('schedule', { ...c.schedule, milestones: list })
                   }} />
          </Row>
        ))}
        <Row label="风险缓冲(%)" hidden={!matches('风险缓冲')}>
          <Num value={Math.round(c.schedule.riskBuffer * 100)} step={5} min={0}
               onChange={v => set('schedule', { ...c.schedule, riskBuffer: v / 100 })} />
        </Row>
        <Row label="排除周末" hidden={!matches('排除周末')}>
          <Bool value={c.schedule.excludeWeekends} onChange={v => set('schedule', { ...c.schedule, excludeWeekends: v })} />
        </Row>
        <Row label="节假日" tip="逗号分隔 YYYY-MM-DD" hidden={!matches('节假日')}>
          <input value={c.schedule.holidays.join(',')}
                 onChange={e => set('schedule', { ...c.schedule, holidays: e.target.value.split(',').map(s => s.trim()).filter(Boolean) })} />
        </Row>
        <Row label="手动速率(模块/天)" tip="留空 = 无历史数据，合理性显示「数据不足」（修 7）" hidden={!matches('速率')}>
          <input type="number" value={c.schedule.manualRate ?? ''} placeholder="无数据"
                 onChange={e => set('schedule', { ...c.schedule, manualRate: e.target.value === '' ? null : Number(e.target.value), rateSource: 'manual' })} />
        </Row>
        <Row label="总量目标(模块)" tip="修 6：用户确认后才作为进度分母" hidden={!matches('总量目标')}>
          <input type="number" value={c.progress.confirmedTotalModules ?? ''} placeholder="未设定"
                 onChange={e => p.onChange({ ...c, progress: { ...c.progress, confirmedTotalModules: e.target.value === '' ? null : Number(e.target.value) } })} />
        </Row>
        <Row label="显示实例数参考" hidden={!matches('实例数')}>
          <Bool value={c.progress.showInstanceCount}
                onChange={v => p.onChange({ ...c, progress: { ...c.progress, showInstanceCount: v } })} />
        </Row>
      </>)
      case 'F': return (<>
        <Row label="频率(分钟)" tip="修 10：仅活跃时计时，空闲 15 分钟暂停" hidden={!matches('频率')}>
          <Num value={c.commentary.frequencyMin} onChange={v => set('commentary', { ...c.commentary, frequencyMin: v })} />
        </Row>
        <Row label="人格预设" hidden={!matches('人格')}>
          <select value={c.commentary.persona} onChange={e => set('commentary', { ...c.commentary, persona: e.target.value as 'cheeky' })}>
            <option value="cheeky">贱贱的</option><option value="gentle">温和</option>
            <option value="venom">毒舌</option><option value="minimal">极简</option>
          </select>
        </Row>
        <Row label="弹幕行数" hidden={!matches('弹幕行数')}>
          <select value={c.commentary.tickerLines} onChange={e => set('commentary', { ...c.commentary, tickerLines: Number(e.target.value) as 5 })}>
            <option value={3}>3</option><option value={4}>4</option><option value={5}>5</option>
          </select>
        </Row>
        <Row label="悬停暂停" hidden={!matches('悬停暂停')}>
          <Bool value={c.commentary.hoverPause} onChange={v => set('commentary', { ...c.commentary, hoverPause: v })} />
        </Row>
        <Row label="里程碑触发" hidden={!matches('里程碑触发')}>
          <Bool value={c.commentary.milestoneTrigger} onChange={v => set('commentary', { ...c.commentary, milestoneTrigger: v })} />
        </Row>
        <Row label="历史保留条数" hidden={!matches('历史保留')}>
          <Num value={c.commentary.historyLimit} onChange={v => set('commentary', { ...c.commentary, historyLimit: v })} />
        </Row>
      </>)
      case 'G': return (<>
        <Row label="项目根目录" hidden={!matches('项目根目录')}>
          <input value={c.paths.projectRoot} onChange={e => set('paths', { ...c.paths, projectRoot: e.target.value })} />
        </Row>
        <Row label="缓存目录" hidden={!matches('缓存目录')}>
          <input value={c.paths.cacheDir} onChange={e => set('paths', { ...c.paths, cacheDir: e.target.value })} />
        </Row>
        <Row label="索引刷新" hidden={!matches('索引刷新')}>
          <select value={c.paths.indexMode} onChange={e => set('paths', { ...c.paths, indexMode: e.target.value as 'full' })}>
            <option value="incremental">增量</option><option value="full">全量</option>
          </select>
        </Row>
        <Row label="日志级别" hidden={!matches('日志级别')}>
          <select value={c.paths.logLevel} onChange={e => set('paths', { ...c.paths, logLevel: e.target.value as 'info' })}>
            <option value="error">error</option><option value="warn">warn</option>
            <option value="info">info</option><option value="debug">debug</option>
          </select>
        </Row>
        <Row label="目录规范" tip="修 13：state/ 与 cache/ 必须 gitignore" hidden={!matches('目录规范')}>
          <span className="cfg-note">.rtlcockpit/ 规范与 .gitignore 模板已内置（见 core/config.ts）</span>
        </Row>
      </>)
      case 'H': return (<>
        <Row label="使用模型" tip="用户明确要求：不单独配置模型">
          <span className="cfg-note">
            Vibe Coding 与吐槽 LLM 统一使用 DeepSeek Harness 当前配置的模型（经宿主 ctx.llm 调用）；
            独立网页形态自动降级为离线演示，不产生外部请求。
          </span>
        </Row>
        <Row label="自动附带当前文件" tip="总开关：发送时是否把当前编辑器文件作为上下文" hidden={!matches('附带')}>
          <Bool value={c.vibeChat.autoIncludeFile}
                onChange={v => set('vibeChat', { ...c.vibeChat, autoIncludeFile: v })} />
        </Row>
        <Row label="附带粒度" hidden={!matches('附带')} tip="整文件=默认，助手能看到当前文件的全部内容；光标附近=只带光标前后 80 行 + 模块端口表（省 token）；不带=仅对话">
          <Sel value={c.vibeChat.includeFileMode}
               options={[['full', '整文件（默认）'], ['cursor', '光标附近'], ['off', '不带']]}
               onChange={v => set('vibeChat', { ...c.vibeChat, includeFileMode: v })} />
        </Row>
        <Row label="原生工具（agent）" hidden={!matches('工具')}
             tip="让助手自己 read_file / search_project / list_files / module_summary / create_file：模型要工具 → 本地执行 → 再问，最多跑下面那个步数。新建文件仅限工程根内且不覆盖已有文件">
          <Bool value={c.vibeChat.agentTools}
                onChange={v => set('vibeChat', { ...c.vibeChat, agentTools: v })} />
        </Row>
        <Row label="工具最大步数" hidden={!matches('步数')}
             tip="一轮提问内最多几次工具调用；超过就停在当前结果上（防止无限循环烧 token）">
          <Num value={c.vibeChat.agentMaxSteps} step={1} min={1}
               onChange={v => set('vibeChat', { ...c.vibeChat, agentMaxSteps: Math.max(1, Math.min(20, v)) })} />
        </Row>
        <Row label="全工程检索" hidden={!matches('工程检索')}
             tip="提问里出现当前文件没有的标识符时，自动在整个工程内整词搜索，把命中位置（文件:行）附给模型。关掉后助手只能看到当前文件">
          <Bool value={c.vibeChat.projectSearch}
                onChange={v => set('vibeChat', { ...c.vibeChat, projectSearch: v })} />
        </Row>
        <Row label="上下文预算(tokens)" hidden={!matches('预算')}
             tip="单轮请求的粗估上限；超出时按「旧历史 → 文件区间 → 整段文件」顺序裁剪，并在对话区显示裁剪说明">
          <Num value={c.vibeChat.maxContextTokens} step={1000} min={2000}
               onChange={v => set('vibeChat', { ...c.vibeChat, maxContextTokens: Math.max(2000, v) })} />
        </Row>
        <Row label="至少保留历史轮数" hidden={!matches('历史')} tip="裁历史时的下限：最近这么多条消息一定保留">
          <Num value={c.vibeChat.historyKeepRounds} step={1} min={0}
               onChange={v => set('vibeChat', { ...c.vibeChat, historyKeepRounds: Math.max(0, v) })} />
        </Row>
        <Row label="默认高度(%)" tip="对话区占左侧编辑区高度比例，运行时也可拖动分隔条" hidden={!matches('高度')}>
          <Num value={Math.round(c.vibeChat.defaultHeightRatio * 100)} step={2} min={20}
               onChange={v => set('vibeChat', { ...c.vibeChat, defaultHeightRatio: Math.min(0.8, Math.max(0.2, v / 100)) })} />
        </Row>
        <Row label="历史保留条数" hidden={!matches('历史')}>
          <Num value={c.vibeChat.historyLimit} min={10}
               onChange={v => set('vibeChat', { ...c.vibeChat, historyLimit: Math.max(10, v) })} />
        </Row>
      </>)
    }
  }, [section, c, search])

  return (
    <div className="config-overlay">
      <div className="config-page">
        <div className="config-header">
          <b>RTLCockpit 设置</b>
          <input placeholder="搜索配置项…" value={search} onChange={e => setSearch(e.target.value)} />
          <span className="spacer" />
          <button className="mini-btn" onClick={exportCfg}>导出</button>
          <label className="mini-btn">导入
            <input type="file" accept=".json" style={{ display: 'none' }}
                   onChange={e => {
                     const f = e.target.files?.[0]
                     if (!f) return
                     f.text().then(t => { try { p.onChange({ ...defaultConfig(), ...JSON.parse(t) }) } catch { alert('配置文件格式错误') } })
                     e.target.value = ''
                   }} />
          </label>
          <button className="mini-btn" onClick={() => p.onChange(defaultConfig())}>恢复默认</button>
          <button className="mini-btn" onClick={p.onClose}>关闭</button>
        </div>
        <div className="config-body">
          <div className="config-nav">
            {SECTIONS.map(s => (
              <button key={s.key} className={s.key === section ? 'nav-item active' : 'nav-item'}
                      onClick={() => setSection(s.key)}>
                {s.key}. {s.name}
              </button>
            ))}
          </div>
          <div className="config-form">{body}</div>
        </div>
        <div className="config-footer">配置按 workspace 保存，热生效，无需重启（v1.2 §5.4）</div>
      </div>
    </div>
  )
}
