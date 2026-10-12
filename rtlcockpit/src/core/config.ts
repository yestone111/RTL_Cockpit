// 配置模型与持久化（v1.2 §5；web 形态落地为 localStorage，DSH 形态落到 .rtlcockpit/config.json）
// v1.5 修 13：UI 状态与配置分离存放；修 19：能力探测前需用户确认

export interface CockpitConfig {
  version: string
  model: {
    source: 'inherit' | 'manual'
    displayName: string
    strategyOverride: 'auto' | 'strong' | 'weak'
    probeConfirmed: boolean        // 修 19：用户确认后才做能力探测
  }
  sim: {
    defaultBackend: 'icarus' | 'verilator' | 'questa'
    maxSimCycles: number
    processTimeout: number
    msys2Root: string               // Windows 实跑用：MSYS2 安装根（iverilog/verilator 所在）
    questaHome: string              // QuestaSim 安装根（其下应有 bin/vsim）
    testbench: string               // 相对工程根的测试台文件
    sources: string[]               // 相对工程根的 RTL 源文件列表
    top: string                     // 顶层模块名（空 = 工具自行推断）
  }
  enhancements: {
    speclens: { enabled: boolean }
    tokenStats: { enabled: boolean }
    /**
     * 结构闸门（rtl-gate，2026-10-01，R36）：把"生成后、仿真前"的确定性结构检查
     * （15 条启发式规则：CDC 同步 / 组合环 / 锁存器 / 多驱动 / 门控时钟…）接进来。
     * 默认**关闭**（像 SpecLens 一样需要勾选）；关闭时零占用、不跑任何检查。
     */
    /**
     * 证据与验收（2026-10-01，R46）：灵感来自 2609.30266（证据必须独立采集）
     * 与 2609.20812（验收不许自述）。开着时，AI 回复里的"通过/已验证"类结论
     * 必须能对上**独立证据**（工具调用产物），否则在消息上标"自述，未验证"。
     */
    evidence: { enabled: boolean }
    gate: {
      enabled: boolean
      strict: boolean
      /** 选用的 SDC 文件（工程内相对路径；空串＝自动用找到的第一份） */
      sdcFile: string
      /**
       * 逐条规则的**覆盖**（只存用户改过的）：`{ R1: { enabled: false, params: { max_ops: 10 } } }`。
       * 空对象＝全部规则按内置默认值与阈值跑。
       */
      rules: Record<string, { enabled?: boolean; params?: Record<string, number | string> }>
    }
  }
  diagram: {
    followHighlight: 'same-file'       // 修 15：仅同文件实例
    overviewInitial: 'top-only'
    nodeLimit: number
    groupSize: number                  // 修 14：同层分组阈值
    clockDomainColor: boolean
    clockTree: boolean
    resetTree: boolean
    dataFlow: boolean
    linkStyle: 'curve' | 'straight'
    animation: boolean
    autoScrollToCurrent: boolean
  }
  schedule: {
    milestones: { id: string; name: string; date: string }[]
    riskBuffer: number
    excludeWeekends: boolean
    holidays: string[]
    rateSource: 'llm' | 'manual'
    manualRate: number | null          // 模块/天；null = 无历史数据
    defaultExpanded: boolean
  }
  commentary: {
    frequencyMin: number
    persona: 'cheeky' | 'gentle' | 'venom' | 'minimal'
    customPersona: string
    milestoneTrigger: boolean
    progressTrigger: boolean
    behindTrigger: boolean
    persistHistory: boolean
    historyLimit: number
    tickerLines: 3 | 4 | 5
    hoverPause: boolean
    kaomojiLevel: 'low' | 'mid' | 'high'
  }
  progress: {
    confirmedTotalModules: number | null   // 修 6：用户确认的分母
    showInstanceCount: boolean
    dimensions: { code: boolean; sim: boolean; timing: boolean }
  }
  /**
   * Vibe Coding 对话区（编辑器下方）。
   * 模型策略：不可在此配置 —— 统一使用 DSH 当前模型（独立 Web 形态为离线演示）。
   */
  vibeChat: {
    autoIncludeFile: boolean              // 总开关：发送时是否附带当前文件
    /** 附带粒度：off（不带）/ cursor（光标附近 + 模块头，默认）/ full（整文件） */
    includeFileMode: 'off' | 'cursor' | 'full'
    /**
     * 全工程检索（2026-10-01）：提问里出现**当前文件里没有的标识符**时，
     * 在整个工程内整词搜索，把命中位置附给模型（默认开）。
     * 关掉后助手只能看到当前文件（省 token）。
     */
    projectSearch: boolean
    /**
     * 原生工具（2026-10-01）：把 read_file / search_project / list_files /
     * module_summary / create_file 作为**按调用下发**的工具给模型，并跑"模型要工具 → 本地执行 → 再问"
     * 的循环。默认开（用户明确要求"像正常 agent 那样工作"）。
     * 关掉后助手只能看到当前文件 + 全工程检索结果（旧的单轮行为）。
     */
    agentTools: boolean
    /** 一轮提问内最多几轮工具调用（防止无限循环烧 token） */
    agentMaxSteps: number
    /** 单轮上下文预算（本地粗估口径）；超限按 历史→文件区间→丢文件 的顺序裁剪 */
    maxContextTokens: number
    /** 至少保留最近几轮历史（超出才裁最旧的） */
    historyKeepRounds: number
    defaultHeightRatio: number            // 对话区占左侧高度比例（0.2–0.8）
    historyLimit: number                  // 历史消息保留条数
  }
  paths: {
    projectRoot: string
    cacheDir: string
    indexMode: 'full' | 'incremental'
    logLevel: 'error' | 'warn' | 'info' | 'debug'
  }
}

export const CONFIG_VERSION = '1.7.5'

/** 版本号比较（仅用于配置迁移判断） */
function versionLt(a: string, b: string): boolean {
  const pa = a.split('.').map(n => Number(n) || 0)
  const pb = b.split('.').map(n => Number(n) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d < 0
  }
  return false
}

export function defaultConfig(): CockpitConfig {
  return {
    version: CONFIG_VERSION,
    model: { source: 'inherit', displayName: 'DSH 当前模型（未接入）', strategyOverride: 'auto', probeConfirmed: false },
    sim: {
      defaultBackend: 'questa', maxSimCycles: 10000, processTimeout: 120,
      msys2Root: 'G:/msys64', questaHome: '/opt/questasim/questasim',
      testbench: 'sim/tb_smoke.sv',
      sources: ['sim/top_dut.v', 'adder.v', 'reg.v', 'cdc_sync.v', 'fifo.v', 'alu.sv'],
      top: 'tb_smoke',
    },
    // 1.6.0 起 tokenStats 默认开启（评审 4.3：让用户对 AI 改码的上下文规模有感知）
    enhancements: {
      speclens: { enabled: false },
      tokenStats: { enabled: true },
      evidence: { enabled: false },
      gate: { enabled: false, strict: false, sdcFile: '', rules: {} },
    },
    diagram: {
      followHighlight: 'same-file', overviewInitial: 'top-only', nodeLimit: 400,
      groupSize: 20, clockDomainColor: true, clockTree: true, resetTree: true,
      dataFlow: false, linkStyle: 'curve', animation: true, autoScrollToCurrent: true,
    },
    schedule: {
      milestones: [
        { id: 'coding', name: '编码完成', date: '' },
        { id: 'sim', name: '仿真通过', date: '' },
        { id: 'timing', name: '时序收敛', date: '' },
      ],
      riskBuffer: 0.25, excludeWeekends: true, holidays: [],
      rateSource: 'manual', manualRate: null, defaultExpanded: false,
    },
    commentary: {
      frequencyMin: 45, persona: 'cheeky', customPersona: '',
      milestoneTrigger: true, progressTrigger: true, behindTrigger: true,
      persistHistory: true, historyLimit: 100, tickerLines: 3,
      hoverPause: true, kaomojiLevel: 'mid',
    },
    progress: { confirmedTotalModules: null, showInstanceCount: true, dimensions: { code: true, sim: true, timing: true } },
    vibeChat: {
      autoIncludeFile: true,          // 总开关：是否附带当前文件
      // 1.6.1（P1a-3）：附带粒度与上下文预算 —— 默认 cursor 档，
      // 只带光标附近 + 模块头，避免"每轮整文件"导致成本线性上涨（评审 4.3）。
      includeFileMode: 'full' as const,
      projectSearch: true,
      agentTools: true,
      agentMaxSteps: 12,
      maxContextTokens: 64000,
      historyKeepRounds: 4,
      defaultHeightRatio: 0.36, historyLimit: 200,
    },
    paths: { projectRoot: 'sample-rtl/', cacheDir: '.rtlcockpit/cache', indexMode: 'incremental', logLevel: 'info' },
  }
}

const CONFIG_KEY = 'rtlcockpit.config'
const STATE_KEY = 'rtlcockpit.state'

export function loadConfig(): CockpitConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY)
    if (!raw) return defaultConfig()
    const j = JSON.parse(raw)
    // 版本迁移：简单合并默认值，缺失字段补齐
    const base = defaultConfig()
    const merged = { ...base, ...j, version: CONFIG_VERSION }
    for (const k of Object.keys(base) as (keyof CockpitConfig)[])
      if (typeof base[k] === 'object' && base[k] !== null && !Array.isArray(base[k]))
        (merged as Record<string, unknown>)[k] = { ...(base[k] as object), ...(j[k] ?? {}) }

    /**
     * 增强模块是**两层**结构（`enhancements.gate.rules` / `enhancements.gate.sdcFile` …）：
     * 上面那层浅合并只会补 `enhancements` 的第一层键，**后来新增的子字段仍然缺失** →
     * 界面一旦读到 `gate.rules[r.id]` 就抛异常、整页白屏
     * （用户实测：在增强模块里点开「结构闸门」→ 页面变白 ✗）。这里对每个增强模块再合并一层。
     */
    const enhBase = base.enhancements as unknown as Record<string, unknown>
    const enhSaved = (j.enhancements ?? {}) as Record<string, unknown>
    const enhMerged = (merged.enhancements ?? {}) as Record<string, unknown>
    for (const k of Object.keys(enhBase)) {
      const b = enhBase[k]
      const saved = enhSaved[k]
      enhMerged[k] = (b && typeof b === 'object')
        ? { ...(b as object), ...((saved && typeof saved === 'object') ? saved : {}) }
        : (saved ?? b)
    }
    merged.enhancements = enhMerged as typeof base.enhancements

    // 弹幕区默认行数逐步缩短（只迁移“沿用旧默认值”的配置，逐级链式生效）：
    //   1.5.1：默认 5 → 4，整体缩短一行
    //   1.5.2：默认 4 → 3，再缩短一行
    const stored = typeof j.version === 'string' ? j.version : '0'
    let lines = merged.commentary.tickerLines
    if (versionLt(stored, '1.5.1') && lines === 5) lines = 4
    if (versionLt(stored, '1.5.2') && lines === 4) lines = 3
    if (lines !== merged.commentary.tickerLines) {
      merged.commentary = { ...merged.commentary, tickerLines: lines }
    }
    // 1.6.0：tokenStats 默认值 false → true。
    // 沿用既有口径：只迁移「仍是旧默认值」的存档；用户手改过（值为 true）不动。
    // 注意：无法区分“显式关掉”与“沿用旧默认”，这是本迁移链固有的取舍；
    // 被迁移的用户会看到用量标记，仍可在配置页关掉。
    if (versionLt(stored, '1.6.0') && merged.enhancements.tokenStats.enabled === false) {
      merged.enhancements = { ...merged.enhancements, tokenStats: { enabled: true } }
    }
    // 1.6.1（P1a-3）：上下文预算三件套是**新增字段**，靠上面的默认值合并即生效，
    // 无需重写老存档。这里只保留一条显式说明，避免后来者误以为漏了迁移：
    //   · maxContextTokens / historyKeepRounds 按默认值生效。
    //
    // 1.7.0（2026-10-01）：`includeFileMode` 默认 'cursor' → 'full'。
    // 原因：用户反馈"默认针对当前文件提问"却只看到**光标附近几十行**，
    // 以为助手看不到整份文件。默认改成整文件后，大文件仍由上下文预算裁剪（并有可见提示）。
    // 沿用既有口径：只迁移「仍是旧默认值 cursor」的存档；用户手改过就尊重其选择。
    if (versionLt(stored, '1.7.0') && merged.vibeChat.includeFileMode === 'cursor') {
      merged.vibeChat = { ...merged.vibeChat, includeFileMode: 'full' }
    }
    // 1.7.1（2026-10-01）：上下文预算默认 12000 → 64000。
    // 原因：用户报"vibe coding 看不到代码"，实测 1217 行的真实 RTL 文件 ≈ 15k tokens，
    // 超预算后被裁成**第 1–41 行**送到模型那里 —— 看起来就是"AI 没拿到文件"。
    // 12000 当初是 P1a-3 的成本守门值，对真实 RTL 文件明显偏小；64000 仍留有充分余量
    // （当前模型上下文远大于此），且**用户手改过的值不动**。
    if (versionLt(stored, '1.7.1') && merged.vibeChat.maxContextTokens === 12000) {
      merged.vibeChat = { ...merged.vibeChat, maxContextTokens: 64000 }
    }
    // 1.7.2（2026-10-01）：原生工具的步数上限默认 6 → 12。
    // 原因：用户报"已达工具步数上限（6 步）"。实测（真实模型 + 真实工程）一个稍宽的问题
    // 会让模型连续 6–8 步**只调工具、一个字都不输出**（读文件/搜索），6 步根本不够。
    // 同时客户端在到顶后会**强制收尾作答**（见 VibeChat），所以上调默认值是安全的。
    // 沿用既有口径：只迁移「仍是旧默认值 6」的存档；用户手改过就尊重其选择。
    if (versionLt(stored, '1.7.2') && merged.vibeChat.agentMaxSteps === 6) {
      merged.vibeChat = { ...merged.vibeChat, agentMaxSteps: 12 }
    }
    return merged
  } catch {
    return defaultConfig()
  }
}

export function saveConfig(cfg: CockpitConfig): void {
  localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg, null, 2))
}

/** UI 状态（修 13：与配置分离；对应 .rtlcockpit/state/） */
export interface UiState {
  rightTab: 'diagram' | 'speclens' | 'gate'
  scheduleExpanded: boolean
  tickerCollapsed: boolean
  expandedNodes: string[]
  speclensBlocks: Record<string, boolean>
  taskStatus: Record<string, 'done' | 'skipped'>
  splitRatio: number
  vibeCollapsed: boolean               // Vibe Coding 区是否折叠为一行
  vibeHeightRatio: number              // Vibe Coding 区占左侧高度比例（运行时可拖动）
  explorerWidth: number                // 最左侧文件树列宽度（px）
  explorerCollapsed: boolean           // 文件树列是否折叠为窄条
}

export function loadUiState(): UiState {
  const def: UiState = {
    rightTab: 'diagram', scheduleExpanded: false, tickerCollapsed: false,
    expandedNodes: [], speclensBlocks: {}, taskStatus: {}, splitRatio: 0.5,
    vibeCollapsed: false, vibeHeightRatio: 0.36,
    explorerWidth: 190, explorerCollapsed: false,
  }
  try {
    const raw = localStorage.getItem(STATE_KEY)
    return raw ? { ...def, ...JSON.parse(raw) } : def
  } catch { return def }
}

export function saveUiState(s: UiState): void {
  localStorage.setItem(STATE_KEY, JSON.stringify(s))
}

/** .rtlcockpit/.gitignore 模板（修 13，DSH 形态落盘用） */
export const RTLCOCKPIT_GITIGNORE = `# RTLCockpit 目录规范（v1.5 修 13）
state/
cache/
# config.json 与 reports/ 可按团队需要提交
`
