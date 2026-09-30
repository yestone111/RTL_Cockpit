// SpecLens 视图（v1.4 §三：六区块 + 折叠）
// 阶段 6b：候选生成仍为 mock（待 6d LLM），但语法筛选已接入真实仿真后端编译；
// 功能列需 LLM 生成专属测试台，6d 之前保持 ⚠️ 估计。

import { useState } from 'react'
import type { CockpitConfig, UiState } from '../../core/config'
import { runLiveSim } from '../simClient'

interface Candidate { name: string; syntax: boolean; func: 'pass' | 'warn'; rtl: string }

const MOCK_RTL = `// SpecLens 生成的候选 RTL（mock）
module speclens_candidate (
    input  wire       clk,
    input  wire       rst_n,
    input  wire [7:0] req,
    output wire [7:0] rsp
);
    reg_val #(8) u_rsp_reg (
        .clk   (clk),
        .rst_n (rst_n),
        .d     (req),
        .q     (rsp)
    );
endmodule
`

const MOCK = {
  stages: [
    { name: 'Stage I   场景-激励构建与预筛选', progress: 1, status: '完成' },
    { name: 'Stage II  熵引导的约束推导', progress: 0.4, status: '迭代 4/10' },
    { name: 'Stage III 最终选择与初始化', progress: 0, status: '等待' },
  ],
  pool: { candidates: 5, clusters: 3, entropyNow: 0.42, entropyInit: 1.58 },
  entropyCurve: [1.58, 1.12, 0.78, 0.81, 0.42],
  timeline: [
    { n: 1, accepted: true, from: 1.58, to: 1.12 },
    { n: 2, accepted: true, from: 1.12, to: 0.78 },
    { n: 3, accepted: false, from: 0.78, to: 0.81 },
    { n: 4, accepted: true, from: 0.78, to: 0.42 },
  ],
  candidates: [
    { name: 'candidate_1.v', syntax: true, func: 'pass' },
    { name: 'candidate_2.v', syntax: true, func: 'warn' },
    { name: 'candidate_3.v', syntax: true, func: 'pass' },
  ] as Candidate[],
}

const BLOCKS = [
  { id: 'spec', name: 'Spec 输入', defaultOpen: true },
  { id: 'stage', name: 'Stage 进度', defaultOpen: true },
  { id: 'pool', name: '候选池状态', defaultOpen: false },
  { id: 'entropy', name: '熵值曲线', defaultOpen: false },
  { id: 'timeline', name: '约束时间线', defaultOpen: false },
  { id: 'candidates', name: '生成的 RTL 候选', defaultOpen: true },
] as const

interface Props {
  blocks: UiState['speclensBlocks']
  cfg: CockpitConfig
  onToggleBlock: (id: string, currentlyOpen: boolean) => void
  onInjectRtl: (fileName: string, content: string) => void
}

export default function SpecLensView(p: Props) {
  const [specText, setSpecText] = useState('')
  const [running, setRunning] = useState(false)
  // 阶段 6b：真实编译筛选结果（candidate 名 → 状态）
  const [syntaxReal, setSyntaxReal] = useState<Record<string, 'running' | 'pass' | 'fail'>>({})
  const open = (id: string, def: boolean) => p.blocks[id] ?? def

  const screenCandidate = (cd: Candidate) => {
    setSyntaxReal(prev => ({ ...prev, [cd.name]: 'running' }))
    runLiveSim(p.cfg, [], [{ path: cd.name, content: MOCK_RTL }])
      .then(out => setSyntaxReal(prev => ({ ...prev, [cd.name]: out.compileOk ? 'pass' : 'fail' })))
      .catch(() => setSyntaxReal(prev => ({ ...prev, [cd.name]: 'fail' })))
  }

  const block = (id: typeof BLOCKS[number]['id'], def: boolean, content: React.ReactNode) => (
    <div className="sl-block" key={id}>
      <div className="sl-block-header" onClick={() => p.onToggleBlock(id, open(id, def))}>
        {open(id, def) ? '▼' : '▶'} {BLOCKS.find(b => b.id === id)!.name}
        <span className="est-mark" title="当前为 mock 数据，实跑在阶段 6 接入仿真器后实现">mock</span>
      </div>
      {open(id, def) && <div className="sl-block-body">{content}</div>}
    </div>
  )

  const maxE = Math.max(...MOCK.entropyCurve)
  const entropyPoints = MOCK.entropyCurve
    .map((e, i) => `${(i / (MOCK.entropyCurve.length - 1)) * 100},${40 - (e / maxE) * 36}`)
    .join(' ')

  return (
    <div className="speclens-view">
      {block('spec', true, <>
        <textarea placeholder="粘贴或输入 specification 文本…" value={specText}
                  onChange={e => setSpecText(e.target.value)} rows={4} />
        <div>
          <button className="mini-btn" onClick={() => setSpecText('')}>清空</button>
          <button className="mini-btn primary" disabled={running}
                  onClick={() => { setRunning(true); setTimeout(() => setRunning(false), 1500) }}>
            {running ? '生成中…(mock)' : '开始生成 RTL'}
          </button>
        </div>
      </>)}

      {block('stage', true, MOCK.stages.map(s => (
        <div key={s.name} className="sl-stage-row">
          <span className="sl-stage-name">{s.name}</span>
          <span className="pbar-track"><span className="pbar-fill" style={{ width: `${s.progress * 100}%` }} /></span>
          <span className="sl-stage-status">{s.status}</span>
        </div>
      )))}

      {block('pool', false, (
        <div className="sl-pool">
          <span>候选数: {MOCK.pool.candidates}</span>
          <span>聚类数: {MOCK.pool.clusters}</span>
          <span>当前熵: {MOCK.pool.entropyNow}</span>
          <span>初始熵: {MOCK.pool.entropyInit}</span>
          <span>下降: {Math.round((1 - MOCK.pool.entropyNow / MOCK.pool.entropyInit) * 100)}%</span>
        </div>
      ))}

      {block('entropy', false, (
        <svg viewBox="0 0 100 44" className="sl-entropy">
          <polyline points={entropyPoints} fill="none" stroke="#4f8ef7" strokeWidth={1.5} />
          {MOCK.entropyCurve.map((e, i) => (
            <circle key={i} cx={(i / (MOCK.entropyCurve.length - 1)) * 100} cy={40 - (e / maxE) * 36}
                    r={1.8} fill="#4f8ef7">
              <title>#{i + 1}: {e}</title>
            </circle>
          ))}
        </svg>
      ))}

      {block('timeline', false, MOCK.timeline.map(t => (
        <div key={t.n} className="sl-timeline-row">
          <span>#{t.n}</span>
          <span className={t.accepted ? 'sl-accept' : 'sl-reject'}>{t.accepted ? '✅ 接受' : '❌ 拒绝'}</span>
          <span>entropy {t.from} → {t.to}</span>
        </div>
      )))}

      {block('candidates', true, <>
        <div className="cfg-note">
          候选为 mock 生成（待 6d LLM）；语法列可实跑 = 真实仿真器编译筛选；功能列待 LLM 生成测试台（6d）
        </div>
        {MOCK.candidates.map(cd => {
          const sr = syntaxReal[cd.name]
          return (
            <div key={cd.name} className="sl-candidate-row">
              <span className="sl-candidate-name">{cd.name}</span>
              <span title={sr ? '真实仿真器编译结果（阶段 6b）' : 'mock 值，点"实跑筛选"获得真实结果'}>
                语法 {sr === 'running' ? '⏳' : sr ? (sr === 'pass' ? '✅实' : '❌实') : (cd.syntax ? '✅' : '❌')}
              </span>
              <span title="功能评估需 LLM 生成专属测试台，6d 接入">功能 {cd.func === 'pass' ? '✅' : '⚠️'}</span>
              <button className="mini-btn" disabled={sr === 'running'}
                      title={`用 ${p.cfg.sim.defaultBackend} 真实编译该候选`}
                      onClick={() => screenCandidate(cd)}>
                实跑筛选
              </button>
              <button className="mini-btn" onClick={() => p.onInjectRtl(cd.name, MOCK_RTL)}>送入框图</button>
            </div>
          )
        })}
        <div>
          <button className="mini-btn" disabled={Object.values(syntaxReal).some(s => s === 'running')}
                  onClick={() => MOCK.candidates.forEach(screenCandidate)}>
            全部实跑筛选
          </button>
          <button className="mini-btn" onClick={() => MOCK.candidates.forEach(cd => p.onInjectRtl(cd.name, MOCK_RTL))}>
            全部送入框图
          </button>
        </div>
      </>)}
    </div>
  )
}
