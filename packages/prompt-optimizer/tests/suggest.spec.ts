/** Next-step suggestion: the decision rules, the template wording, and the service read path. */
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { describe, expect, it, onTestFinished } from 'vitest'
import PromptOptimizer from '../src/index.ts'
import type { Config } from '../src/index.ts'
import { decideSuggestion, renderSuggestion } from '../src/suggest.ts'
import type { SuggestGoalView, SuggestStateInput, SuggestTodo } from '../src/suggest.ts'
import { createSession, mountSessionStore } from './session-fixture.ts'

function todo(content: string, status: SuggestTodo['status'] = 'pending'): SuggestTodo {
  return { content, status }
}

function goal(phase: SuggestGoalView['phase'], activation?: SuggestGoalView['activation']): SuggestGoalView {
  return { objective: '让登录接口支持验证码登录', phase, ...(activation === undefined ? {} : { activation }) }
}

/** Narrow a decision the test knows is an offer, so its fields read without guards. */
function offerOf(input: SuggestStateInput): Extract<ReturnType<typeof decideSuggestion>, { kind: 'offer' }> {
  const decision = decideSuggestion(input)
  if (decision.kind !== 'offer') throw new Error('the fixture must yield an offer')
  return decision
}

const IDLE: SuggestStateInput = { todos: undefined, goal: undefined, inboxPending: false, planActive: false }
const OPEN: readonly SuggestTodo[] = [todo('实现登录接口', 'in_progress'), todo('补充集成测试'), todo('搭建项目脚手架', 'completed')]
const OPEN_TEXT: readonly SuggestTodo[] = [todo('实现登录接口', 'in_progress'), todo('补充集成测试')]

describe('decideSuggestion', () => {
  it('offers the unfinished todos when nothing else claims the session', () => {
    expect(decideSuggestion({ ...IDLE, todos: OPEN })).toEqual({ kind: 'offer', basis: 'todos', unfinished: OPEN_TEXT, goal: undefined })
  })

  it('stays silent when the list is absent, empty, or entirely complete', () => {
    for (const todos of [undefined, null, [], [todo('已完成', 'completed')]]) {
      expect(decideSuggestion({ ...IDLE, todos })).toEqual({ kind: 'silence', reason: 'nothing-unfinished' })
    }
  })

  it('lets a queued message and plan mode win over unfinished work', () => {
    expect(decideSuggestion({ ...IDLE, todos: OPEN, inboxPending: true })).toEqual({ kind: 'silence', reason: 'inbox-pending' })
    expect(decideSuggestion({ ...IDLE, todos: OPEN, planActive: true })).toEqual({ kind: 'silence', reason: 'plan-mode' })
  })

  it('stays silent for an armed goal, whose idle is only the gap between automatic rounds', () => {
    expect(decideSuggestion({ ...IDLE, todos: OPEN, goal: goal('active', 'armed') })).toEqual({ kind: 'silence', reason: 'goal-armed' })
    // An unreadable activation counts as armed: a wrong suggestion costs more than a missed one.
    expect(decideSuggestion({ ...IDLE, todos: OPEN, goal: goal('active') })).toEqual({ kind: 'silence', reason: 'goal-armed' })
  })

  it('offers a stalled goal ahead of the todo list and keeps the open todos on the offer', () => {
    for (const stalled of [goal('paused'), goal('blocked'), goal('active', 'disarmed')]) {
      expect(decideSuggestion({ ...IDLE, todos: OPEN, goal: stalled })).toEqual({ kind: 'offer', basis: 'goal', unfinished: OPEN_TEXT, goal: stalled })
    }
    expect(decideSuggestion({ ...IDLE, goal: goal('paused') })).toMatchObject({ kind: 'offer', basis: 'goal', unfinished: [] })
  })

  it('falls back to the todo list once the goal is complete', () => {
    expect(decideSuggestion({ ...IDLE, todos: OPEN, goal: goal('complete', 'disarmed') })).toEqual({
      kind: 'offer', basis: 'todos', unfinished: OPEN_TEXT, goal: undefined,
    })
    expect(decideSuggestion({ ...IDLE, goal: goal('complete', 'disarmed') })).toEqual({ kind: 'silence', reason: 'nothing-unfinished' })
  })
})

describe('renderSuggestion', () => {
  it('writes the todo template in Chinese for a Chinese language name and in English otherwise', () => {
    const offer = offerOf({ ...IDLE, todos: OPEN })
    expect(renderSuggestion(offer, '中文')).toBe([
      '继续推进当前任务，待办清单里还有 2 项未完成：',
      '',
      '- [进行中] 实现登录接口',
      '- [待处理] 补充集成测试',
      '',
      '请先接着完成进行中的项，再按顺序处理其余待办。',
      '每完成一项就更新待办清单；全部完成后运行相关检查确认结果，并简要汇报改了什么。',
    ].join('\n'))
    expect(renderSuggestion(offer, undefined)).toBe([
      'Continue the current task — 2 items are still open:',
      '',
      '- [in progress] 实现登录接口',
      '- [to do] 补充集成测试',
      '',
      'Finish the in-progress item first, then work through the rest in order.',
      'Update the todo list as each item completes; once everything is done, run the relevant checks to confirm the result and briefly report what changed.',
    ].join('\n'))
    expect(renderSuggestion(offer, 'zh-CN')).toBe(renderSuggestion(offer, '中文'))
  })

  it('starts from the top of the list when nothing is in progress', () => {
    const offer = offerOf({ ...IDLE, todos: [todo('补充集成测试')] })
    expect(renderSuggestion(offer, 'English')).toBe([
      'Continue the current task — 1 item is still open:',
      '',
      '- [to do] 补充集成测试',
      '',
      'Start with the first item on the list and work down in order.',
      'Update the todo list as each item completes; once everything is done, run the relevant checks to confirm the result and briefly report what changed.',
    ].join('\n'))
  })

  it('names the goal phase of a stalled goal and lists its open todos', () => {
    const cases: readonly [SuggestGoalView, string][] = [
      [goal('active', 'disarmed'), '这个目标的自动续轮已停止。'],
      [goal('paused'), '这个目标目前处于暂停状态。'],
      [{ ...goal('blocked'), blockedReason: { code: 'missing-credentials', message: '发布缺少测试环境的密钥' } }, '这个目标目前被阻塞：发布缺少测试环境的密钥'],
    ]
    for (const [stalled, status] of cases) {
      const text = renderSuggestion(offerOf({ ...IDLE, todos: OPEN, goal: stalled }), '中文')
      expect(text.startsWith(`继续推进目标：让登录接口支持验证码登录。\n${status}\n`)).toBe(true)
      expect(text).toContain('当前待办（2 项未完成）：')
      expect(text.split('\n')).toContain('- [进行中] 实现登录接口')
      expect(text).toContain(stalled.phase === 'blocked'
        ? '先判断这个阻塞现在是否仍然成立'
        : '先核对工作区和待办清单的实际进度')
    }
  })

  it('writes a goal without open todos as a goal-only prompt', () => {
    expect(renderSuggestion(offerOf({ ...IDLE, goal: goal('paused') }), 'English')).toBe([
      'Continue working toward the goal: 让登录接口支持验证码登录.',
      'The goal is currently paused.',
      '',
      'First check the actual state of the workspace and the todo list, then pick up where the work stopped without redoing what is already done.',
      '',
      'Update the todo list as each step completes; when this turn ends, say whether the goal is met and, if not, what is still missing.',
    ].join('\n'))
  })

  it('caps the listed todos and clips long lines', () => {
    const many = Array.from({ length: 15 }, (_, index) => todo(`第 ${String(index + 1)} 项`))
    const long = todo('x'.repeat(250))
    const lines = renderSuggestion(offerOf({ ...IDLE, todos: [long, ...many] }), '中文').split('\n')
    expect(lines[0]).toBe('继续推进当前任务，待办清单里还有 16 项未完成：')
    expect(lines.filter(line => line.startsWith('- [待处理] 第'))).toHaveLength(11)
    expect(lines).toContain(`- [待处理] ${'x'.repeat(200)}…`)
    expect(lines).toContain('- ……另有 4 项')
  })
})

const CONFIG: Config = {
  maxInputBytes: 1_000, maxOutputTokens: 64, timeoutMs: 1_000, verifyTimeoutMs: 2_000,
  domainPriors: true, skillAware: false, skipCheck: false, metrics: false, precedents: false,
  autoSuggest: true,
}

/** Mount the optimizer over a projection stub serving `values`, and optionally a goal service answering `goalOf`. */
async function withState(
  values: Readonly<Record<string, unknown>>,
  options: { readonly config?: Config; readonly goalOf?: () => SuggestGoalView | undefined } = {},
): Promise<{ ctx: Context; sessionId: SessionId; keys: string[][]; goalReads: unknown[] }> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountSessionStore(ctx)
  await ctx.plugin(LlmRuntime)
  const keys: string[][] = []
  ctx.provide('sessionProjections', {
    getProjections: (_session: unknown, requested: readonly string[]) => {
      keys.push([...requested])
      return { values }
    },
  } as never)
  const goalReads: unknown[] = []
  const goalOf = options.goalOf
  if (goalOf !== undefined) {
    ctx.provide('agents', { get: (id: SessionId) => ({ id }) } as never)
    ctx.provide('goals', {
      get: (agent: unknown) => { goalReads.push(agent); return goalOf() },
    } as never)
  }
  await ctx.plugin(PromptOptimizer, options.config ?? CONFIG)
  const session = await createSession(ctx, SessionId('suggest-call'))
  return { ctx, sessionId: session.id, keys, goalReads }
}

const QUEUED = { 'next-turn': [{ content: [{ type: 'text', text: '接着做' }] }], 'next-step': [] }
const signal = (): AbortSignal => new AbortController().signal

describe('PromptOptimizer.suggest', () => {
  it('offers the todo template over unfinished todos, in the requested language', async () => {
    const { ctx, sessionId, keys } = await withState({ todos: OPEN })

    const result = await ctx.promptOptimizer.suggest({ sessionId, language: '中文' }, signal())

    expect(result).toEqual({
      text: renderSuggestion(offerOf({ ...IDLE, todos: OPEN }), '中文'),
      basis: 'todos',
      source: 'template',
    })
    expect(result.text).toContain('继续推进当前任务，待办清单里还有 2 项未完成：')
    expect(keys).toEqual([['todos', 'plan', 'inbox']])
  })

  it('stays silent when every todo is complete or no todo plugin is composed', async () => {
    for (const values of [{ todos: [todo('已完成', 'completed')] }, { todos: null }, {}]) {
      const { ctx, sessionId } = await withState(values)
      expect(await ctx.promptOptimizer.suggest({ sessionId }, signal())).toEqual({ text: '', skipped: true, skipReason: 'nothing-unfinished' })
    }
  })

  it('stays silent while a message is queued or plan mode is in force', async () => {
    const queued = await withState({ todos: OPEN, inbox: QUEUED })
    expect(await queued.ctx.promptOptimizer.suggest({ sessionId: queued.sessionId }, signal())).toMatchObject({ skipped: true, skipReason: 'inbox-pending' })
    const planning = await withState({ todos: OPEN, plan: { active: true, pending: false } })
    expect(await planning.ctx.promptOptimizer.suggest({ sessionId: planning.sessionId }, signal())).toMatchObject({ skipped: true, skipReason: 'plan-mode' })
  })

  it('reads the goal through the goal service of the session agent and offers a stalled one', async () => {
    const { ctx, sessionId, goalReads } = await withState({ todos: OPEN }, { goalOf: () => goal('active', 'disarmed') })

    const result = await ctx.promptOptimizer.suggest({ sessionId }, signal())

    expect(result).toMatchObject({ basis: 'goal', source: 'template' })
    expect(result.text).toContain('让登录接口支持验证码登录')
    expect(result.text).toContain('Automatic continuation is currently off for this goal.')
    expect(goalReads).toEqual([{ id: sessionId }])
  })

  it('stays silent for an armed goal and for a goal the service cannot read', async () => {
    const armed = await withState({ todos: OPEN }, { goalOf: () => goal('active', 'armed') })
    expect(await armed.ctx.promptOptimizer.suggest({ sessionId: armed.sessionId }, signal())).toEqual({ text: '', skipped: true, skipReason: 'goal-armed' })
    const unreadable = await withState({ todos: OPEN }, { goalOf: () => { throw new Error('agent is not live') } })
    expect(await unreadable.ctx.promptOptimizer.suggest({ sessionId: unreadable.sessionId }, signal())).toMatchObject({ basis: 'todos' })
  })

  it('withholds a repeated suggestion until asked for another', async () => {
    const { ctx, sessionId } = await withState({ todos: OPEN })
    const first = await ctx.promptOptimizer.suggest({ sessionId }, signal())

    expect(await ctx.promptOptimizer.suggest({ sessionId }, signal())).toEqual({ text: '', skipped: true, skipReason: 'repeated' })
    expect(await ctx.promptOptimizer.suggest({ sessionId, regenerate: true }, signal())).toEqual(first)
  })

  it('offers again once the todo list moved on', async () => {
    const values: Record<string, unknown> = { todos: [todo('实现登录接口', 'in_progress')] }
    const { ctx, sessionId } = await withState(values)
    const first = await ctx.promptOptimizer.suggest({ sessionId }, signal())

    values.todos = [todo('补充集成测试', 'in_progress')]
    const second = await ctx.promptOptimizer.suggest({ sessionId }, signal())

    expect(first.text).toContain('实现登录接口')
    expect(second.text).not.toBe(first.text)
    expect(second.text).toContain('补充集成测试')
  })

  it('is switched off by the deployment configuration without reading the session', async () => {
    const { ctx, sessionId, keys } = await withState({ todos: OPEN }, { config: { ...CONFIG, autoSuggest: false } })

    expect(await ctx.promptOptimizer.suggest({ sessionId }, signal())).toEqual({ text: '', skipped: true, skipReason: 'disabled' })
    expect(keys).toEqual([])
  })

  it('answers session-unavailable for a session the host does not hold', async () => {
    const { ctx, keys } = await withState({ todos: OPEN })

    expect(await ctx.promptOptimizer.suggest({ sessionId: SessionId('missing-session') }, signal()))
      .toEqual({ text: '', skipped: true, skipReason: 'session-unavailable' })
    expect(keys).toEqual([])
  })
})
