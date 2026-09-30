// 吐槽引擎（v1.5 修 10：事件驱动 + 活动检测；模板 + 槽位填充先行，LLM 接口预留；
// v1.0 §8.4：持久化历史 + 连贯记忆）

export type TriggerType = 'timer' | 'milestone' | 'progress' | 'behind' | 'manual'
export type Tone = 'green' | 'yellow' | 'red' | 'gray'
export type Persona = 'cheeky' | 'gentle' | 'venom' | 'minimal'

export interface CommentaryContext {
  trigger: TriggerType
  /** 事件主题（如模块名、约束编号），用于连贯记忆 */
  subject?: string
  /** 事件细节（进度、失败次数等） */
  detail?: string
  progress?: { code: number | null; sim: number | null; timing: number | null }
  daysLeft?: number
}

export interface CommentaryRecord {
  id: string
  at: number
  text: string
  trigger: TriggerType
  tone: Tone
  subject?: string
}

/** LLM 生成接口预留（阶段 6d 接入），第一版用模板实现 */
export interface CommentaryGenerator {
  generate(ctx: CommentaryContext, history: CommentaryRecord[]): string
}

interface Slot { text: string; tone: Tone }

const CHEEKY = {
  progressGood: [
    '(￣▽￣)ノ 本 AI 今天状态爆棚，照这个速度，提前收工不是梦！',
    '( ﾟ▽ﾟ)/ 进展喜人，老板今晚必须加鸡腿！',
  ],
  progressSlow: [
    '(；一_一) 进度有点磨蹭啊……（其实本 AI 只是想摸鱼）',
    '(¬_¬) 今天的工作量，本 AI 的才华无处安放。',
  ],
  behind: [
    '(╯°□°）╯︵ ┻━┻ 每日要求超标了！老板你这是要把本 AI 当驴使唤吗',
    '(｡•́︿•̀｡) 工期告急，本 AI 申请外援……',
  ],
  milestone: [
    '(≧∇≦)ﾉ 里程碑达成！本 AI 果然天才！',
    'o(￣▽￣)ｄ 又过一关，鸡腿呢？',
  ],
  recall: [
    '(；一_一) 又是 {subject}……本 AI 记得它之前就闹过一次，这个点不容易。',
    '(¬_¬) {subject} 梅开二度，本 AI 都替它不好意思。',
  ],
  idle: [
    '(￣▽￣) 太轻松了，本 AI 的才华无处安放。',
    '（其实本 AI 只是想摸鱼，但工期不允许 (；一_一)）',
  ],
  manual: [
    '(ﾟ∀ﾟ) 叫本 AI 干嘛？活都干完了吗？',
    '(￣▽￣)ノ 来了来了，本 AI 随叫随到。',
  ],
}

const GENTLE = {
  progressGood: ['进展顺利，继续保持。'],
  progressSlow: ['进度平稳，注意休息。'],
  behind: ['当前计划偏紧，建议调整里程碑或增加投入。'],
  milestone: ['里程碑达成，辛苦了。'],
  recall: ['{subject} 再次出现问题，建议重点关注。'],
  idle: ['今日任务已完成，可以休息。'],
  manual: ['在的，有什么可以帮你？'],
}

const VENOM = {
  progressGood: ['居然没出岔子，太阳打西边出来了。'],
  progressSlow: ['这个速度，树懒看了都摇头。'],
  behind: ['每日要求超过能力上限，这计划是拍脑袋定的吧。'],
  milestone: ['里程碑达成。别得意，下一个更难。'],
  recall: ['{subject} 又双叒出问题了。要不重写吧。'],
  idle: ['没事干？代码 review 了吗？'],
  manual: ['说。'],
}

const MINIMAL = {
  progressGood: ['进度正常。'],
  progressSlow: ['进度偏慢。'],
  behind: ['工期风险。'],
  milestone: ['里程碑达成。'],
  recall: ['{subject} 复发。'],
  idle: ['空闲。'],
  manual: ['在。'],
}

const PERSONAS: Record<Persona, typeof CHEEKY> = {
  cheeky: CHEEKY, gentle: GENTLE, venom: VENOM, minimal: MINIMAL,
}

function pick<T>(arr: T[], seed: number): T {
  return arr[Math.abs(seed) % arr.length]
}

export class TemplateCommentary implements CommentaryGenerator {
  constructor(private persona: Persona = 'cheeky') {}

  generate(ctx: CommentaryContext, history: CommentaryRecord[]): string {
    const P = PERSONAS[this.persona]
    const seed = history.length * 31 + (ctx.subject?.length ?? 0)

    // 连贯记忆：同一主题在历史上出现过 → 用 recall 模板（v1.0 §8.4）
    if (ctx.subject && history.some(h => h.subject === ctx.subject)) {
      return pick(P.recall, seed).replace('{subject}', ctx.subject)
    }

    let slot: Slot
    switch (ctx.trigger) {
      case 'milestone':
        slot = { text: pick(P.milestone, seed), tone: 'green' }; break
      case 'behind':
        slot = { text: pick(P.behind, seed), tone: 'red' }; break
      case 'progress': {
        const code = ctx.progress?.code ?? null
        slot = code != null && code > 0.5
          ? { text: pick(P.progressGood, seed), tone: 'green' }
          : { text: pick(P.progressSlow, seed), tone: 'yellow' }
        break
      }
      case 'manual':
        slot = { text: pick(P.manual, seed), tone: 'gray' }; break
      case 'timer':
      default:
        slot = { text: pick(P.idle, seed), tone: 'gray' }; break
    }
    if (ctx.detail) slot.text += `（${ctx.detail}）`
    return slot.text
  }

  toneOf(ctx: CommentaryContext): Tone {
    if (ctx.trigger === 'milestone') return 'green'
    if (ctx.trigger === 'behind') return 'red'
    if (ctx.trigger === 'progress') return (ctx.progress?.code ?? 0) > 0.5 ? 'green' : 'yellow'
    return 'gray'
  }
}

/** 活动检测定时器状态（修 10：空闲 15 分钟暂停计时） */
export class ActivityClock {
  private lastActivity = Date.now()
  private accumulated = 0
  private tickStart: number | null = null

  activity(): void { this.lastActivity = Date.now() }

  /** 每拍调用；返回自上次触发以来是否攒够了 intervalMs 的"活跃时间" */
  tick(intervalMs: number, idleTimeoutMs = 15 * 60 * 1000): boolean {
    const now = Date.now()
    const idle = now - this.lastActivity > idleTimeoutMs
    if (!idle) {
      if (this.tickStart == null) this.tickStart = now
      this.accumulated += now - this.tickStart
      this.tickStart = now
    } else {
      this.tickStart = null
    }
    if (this.accumulated >= intervalMs) {
      this.accumulated = 0
      return true
    }
    return false
  }
}
