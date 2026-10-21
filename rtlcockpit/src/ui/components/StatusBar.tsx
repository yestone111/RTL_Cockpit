// 状态栏（v1.1 §5：指示灯 + 呼吸光晕；v1.2 §4.6：模型与策略显示；修 4：无语音）

import type { CockpitConfig } from '../../core/config'

interface Props {
  cfg: CockpitConfig
  speclensRunning?: boolean
  onToggleSpeclens: () => void
  onToggleTokenStats: () => void
  /** 结构闸门（rtl-gate）：开关 + 最近一次运行的错误/告警数（未跑过则为空） */
  onToggleGate: () => void
  /** 打开「全工程体检」浮层（只在闸门开启时显示按钮）——R39：不占右侧框图位置 */
  onOpenGatePanel?: () => void
  gateSummary?: { errors: number; warns: number } | null
  /** 打开「夜间任务」只读浮层（调度在 DSH 宿主，这里只看昨晚跑了什么） */
  onOpenNightPanel?: () => void
  onOpenConfig: () => void
}

function Indicator(props: { on: boolean; label: string; running?: boolean; onClick: () => void; tooltip: string }) {
  return (
    <button className="indicator" onClick={props.onClick} title={props.tooltip}>
      <span className={
        'dot ' + (props.on ? (props.running ? 'on running' : 'on') : 'off')
      } />
      <span className="indicator-label">{props.label}</span>
      <span className="indicator-state">{props.on ? '已开启' : '已关闭'}</span>
    </button>
  )
}

export default function StatusBar(p: Props) {
  const strong = p.cfg.model.strategyOverride !== 'weak'
  return (
    <div className="status-bar">
      <Indicator on label="RTLCockpit" onClick={() => {}} tooltip="核心平台，始终开启" />
      <Indicator
        on={p.cfg.enhancements.speclens.enabled}
        running={p.speclensRunning}
        label="SpecLens"
        onClick={p.onToggleSpeclens}
        tooltip={`SpecLens（spec → RTL），当前${p.cfg.enhancements.speclens.enabled ? '开启' : '关闭'}，点击切换`}
      />
      <Indicator
        on={p.cfg.enhancements.tokenStats.enabled}
        label="TokenStats"
        onClick={p.onToggleTokenStats}
        tooltip="Token 用量统计（占位增强模块，验证扩展性）"
      />
      <Indicator
        on={p.cfg.enhancements.gate.enabled}
        label="闸门"
        onClick={p.onToggleGate}
        tooltip={'结构闸门（rtl-gate，灵感来自 arXiv 2610.11030）：CDC 同步 / 组合环 / 锁存器 / 多驱动 / 门控时钟等 15 条启发式检查，'
          + '"管写法、不管时序"。当前'
          + (p.cfg.enhancements.gate.enabled ? '开启' : '关闭')
          + '，点击切换；'
          + (p.gateSummary
            ? `上次运行：错误 ${p.gateSummary.errors} ｜ 告警 ${p.gateSummary.warns}`
            : '尚未运行')}
      />
      {p.cfg.enhancements.gate.enabled && p.gateSummary && (
        <span className={`gate-chip ${p.gateSummary.errors > 0 ? 'err' : p.gateSummary.warns > 0 ? 'warn' : 'ok'}`}
              data-testid="gate-chip"
              title="结构闸门最近一次结果">
          {p.gateSummary.errors > 0
            ? `${p.gateSummary.errors}E`
            : p.gateSummary.warns > 0 ? `${p.gateSummary.warns}W` : 'PASS'}
        </span>
      )}
      {p.cfg.enhancements.gate.enabled && (
        <button className="mini-btn gate-scan" data-testid="gate-open"
                title="全工程体检：对整个工程跑一遍 15 条结构规则（浮层显示，看完关掉）"
                onClick={() => p.onOpenGatePanel?.()}>
          🧱 体检
        </button>
      )}
      {/* 夜间任务：**常驻**入口（不受任何增强模块开关影响）——用户口径"调度不能放在
          被开发对象里"，但"看结果"必须随时点得到（R39 的教训：别把入口放在分支里）。 */}
      <button className="mini-btn night-open" data-testid="night-open"
              title="夜间任务（只读）：昨晚跑了什么、花了多少、哪里失败。调度在 DSH 宿主；这里只读本机 night-run.sh 写的报告"
              onClick={() => p.onOpenNightPanel?.()}>
        🌙 夜间
      </button>
      <span className="model-info" title="模型统一继承 DSH（v1.2 原则一）；DSH 接入后自动侦测">
        模型: {p.cfg.model.displayName}（{strong ? '强' : '弱'}）
      </span>
      <span className="spacer" />
      <button className="gear" onClick={p.onOpenConfig} title="打开配置页">⚙️</button>
    </div>
  )
}
