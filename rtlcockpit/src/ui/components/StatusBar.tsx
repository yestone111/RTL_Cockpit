// 状态栏（v1.1 §5：指示灯 + 呼吸光晕；v1.2 §4.6：模型与策略显示；修 4：无语音）

import type { CockpitConfig } from '../../core/config'

interface Props {
  cfg: CockpitConfig
  speclensRunning?: boolean
  onToggleSpeclens: () => void
  onToggleTokenStats: () => void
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
      <span className="model-info" title="模型统一继承 DSH（v1.2 原则一）；DSH 接入后自动侦测">
        模型: {p.cfg.model.displayName}（{strong ? '强' : '弱'}）
      </span>
      <span className="spacer" />
      <button className="gear" onClick={p.onOpenConfig} title="打开配置页">⚙️</button>
    </div>
  )
}
