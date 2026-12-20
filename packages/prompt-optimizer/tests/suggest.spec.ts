/** Next-step suggestion: the decision rules, the template wording, the model round's prompt and parser, and the service read path. */
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { createAssistantMessage, createUserMessage, LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Session, SessionEvent } from '@deepseek-ai/dsh-session'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import { describe, expect, it, onTestFinished } from 'vitest'
import PromptOptimizer from '../src/index.ts'
import type { Config, PromptOptimizerSuggestedEventData } from '../src/index.ts'
import {
  NO_SUGGESTION_MARKER,
  decideSuggestion,
  parseSuggestionResponse,
  recentExchange,
  renderSuggestion,
  suggestionSystemPrompt,
  suggestionUserInput,
} from '../src/suggest.ts'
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

const IDLE: SuggestStateInput = { todos: undefined, goal: undefined, inboxPending: false, planActive: false, exchange: [] }
const EXCHANGE = [{ role: 'user', text: '请检查登录功能' }, { role: 'agent', text: '登录功能已经完成并通过测试。' }] as const
const OPEN: readonly SuggestTodo[] = [todo('实现登录接口', 'in_progress'), todo('补充集成测试'), todo('搭建项目脚手架', 'completed')]
const OPEN_TEXT: readonly SuggestTodo[] = [todo('实现登录接口', 'in_progress'), todo('补充集成测试')]

describe('decideSuggestion', () => {
  it('offers the unfinished todos when nothing else claims the session', () => {
    expect(decideSuggestion({ ...IDLE, todos: OPEN })).toEqual({ kind: 'offer', basis: 'todos', unfinished: OPEN_TEXT, goal: undefined })
  })

  it('offers an ordinary next step only after user and agent text exchange', () => {
    for (const todos of [undefined, null, []]) {
      expect(decideSuggestion({ ...IDLE, todos, exchange: EXCHANGE })).toEqual({
        kind: 'offer', basis: 'conversation', unfinished: [], goal: undefined,
      })
    }
    for (const exchange of [
      [],
      [{ role: 'user', text: '请检查登录功能' }],
      [{ role: 'agent', text: '登录功能已经完成。' }],
      [{ role: 'user', text: '   ' }, { role: 'agent', text: '登录功能已经完成。' }],
    ] as const) {
      expect(decideSuggestion({ ...IDLE, exchange })).toEqual({ kind: 'silence', reason: 'nothing-unfinished' })
    }
  })

  it('offers completed work as a conversation follow-up when an exchange exists', () => {
    for (const state of [
      { todos: [todo('已完成', 'completed')], goal: undefined },
      { todos: undefined, goal: goal('complete', 'disarmed') },
    ]) {
      expect(decideSuggestion({ ...IDLE, ...state, exchange: EXCHANGE })).toEqual({
        kind: 'offer', basis: 'conversation', unfinished: [], goal: undefined,
      })
    }
  })

  it('stays silent when every todo is complete or the goal is complete and there is no exchange', () => {
    expect(decideSuggestion({ ...IDLE, todos: [todo('已完成', 'completed')] })).toEqual({ kind: 'silence', reason: 'nothing-unfinished' })
    expect(decideSuggestion({ ...IDLE, goal: goal('complete', 'disarmed') })).toEqual({ kind: 'silence', reason: 'nothing-unfinished' })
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

  it('writes an ordinary-session next-step template without a zero-todo heading', () => {
    const offer = offerOf({ ...IDLE, exchange: EXCHANGE })
    expect(renderSuggestion(offer, '中文')).toBe([
      '继续推进刚才的工作。',
      '',
      '请根据上一轮的结果采取下一步具体行动，必要时检查相关文件、测试或运行结果。',
      '完成后说明做了什么、验证结果，以及还需要我决定或补充什么。',
    ].join('\n'))
    expect(renderSuggestion(offer, undefined)).toBe([
      'Continue from the last exchange.',
      '',
      "Take the next concrete action based on the agent's result, and verify the relevant files, tests, or runtime behavior as needed.",
      'When done, report what changed, what you verified, and anything you still need from me.',
    ].join('\n'))
    expect(renderSuggestion(offer, '中文')).not.toContain('0 项')
    expect(renderSuggestion(offer, undefined)).not.toContain('0 items')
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

describe('suggestion round prompt', () => {
  it('pins the requested language, or has the model follow the user when none is named', () => {
    expect(suggestionSystemPrompt('中文')).toContain('1. Write the prompt in 中文. Keep code identifiers, file paths, commands, and quoted text unchanged.')
    expect(suggestionSystemPrompt(undefined)).toContain("1. Write the prompt in the language of the user's own messages.")
    for (const language of ['中文', undefined]) {
      const prompt = suggestionSystemPrompt(language)
      expect(prompt).toContain(`output exactly ${NO_SUGGESTION_MARKER} instead of answering on the user's behalf`)
      expect(prompt).toContain('Output only the prompt text itself')
      expect(prompt).toContain('Never invent requirements, decisions, file paths, results, or facts')
    }
  })

  it('frames the goal, the complete todo list, the exchange, and the suggestion to differ from', () => {
    const full = suggestionUserInput({
      goal: { ...goal('blocked'), blockedReason: { code: 'missing-credentials', message: '发布缺少测试环境的密钥' } },
      todos: OPEN,
      exchange: [{ role: 'user', text: '让登录接口支持验证码' }, { role: 'agent', text: '我已经搭好了登录路由' }],
      previous: '先补完校验逻辑',
    })
    expect(full).toBe([
      'Write the next prompt for this session.',
      '',
      '--- goal ---',
      'objective: 让登录接口支持验证码登录',
      'state: blocked — 发布缺少测试环境的密钥 (missing-credentials)',
      '',
      '--- todo list ---',
      '[in progress] 实现登录接口',
      '[to do] 补充集成测试',
      '[done] 搭建项目脚手架',
      '',
      '--- last messages, oldest first ---',
      'user: 让登录接口支持验证码',
      'agent: 我已经搭好了登录路由',
      '',
      '--- suggestion already offered; write a meaningfully different one ---',
      '先补完校验逻辑',
      '',
      'Output only the next prompt.',
    ].join('\n'))
    for (const [phase, state] of [['active', 'active, automatic continuation off'], ['paused', 'paused'], ['complete', 'complete']] as const) {
      expect(suggestionUserInput({ goal: goal(phase), todos: [], exchange: [] })).toContain(`state: ${state}`)
    }
    expect(suggestionUserInput({ goal: undefined, todos: [], exchange: [] })).not.toContain('--- goal ---')
  })

  it('keeps only the last few messages and clips each one', () => {
    const exchange = Array.from({ length: 8 }, (_, index) => ({ role: 'user' as const, text: `消息 ${String(index)}` }))
    exchange.push({ role: 'agent', text: '长'.repeat(1300) })
    const quoted = recentExchange(exchange)
    expect(quoted.map(line => line.text)).toEqual(['消息 3', '消息 4', '消息 5', '消息 6', '消息 7', `${'长'.repeat(1200)}…`])
    expect(quoted.at(-1)?.role).toBe('agent')
  })
})

describe('parseSuggestionResponse', () => {
  it('reads the prompt itself, dropping the chrome models add around it', () => {
    const prompt = '先补完登录接口的验证码校验，再跑一遍登录相关的测试。'
    expect(parseSuggestionResponse(prompt)).toEqual({ kind: 'text', text: prompt })
    expect(parseSuggestionResponse(`\n${prompt}\n`)).toEqual({ kind: 'text', text: prompt })
    expect(parseSuggestionResponse(`\`\`\`\n${prompt}\n\`\`\``)).toEqual({ kind: 'text', text: prompt })
    expect(parseSuggestionResponse(`“${prompt}”`)).toEqual({ kind: 'text', text: prompt })
    expect(parseSuggestionResponse(`Next prompt: ${prompt}`)).toEqual({ kind: 'text', text: prompt })
    expect(parseSuggestionResponse(`提示词：${prompt}`)).toEqual({ kind: 'text', text: prompt })
  })

  it('reports a refusal wherever the marker appears', () => {
    expect(parseSuggestionResponse(NO_SUGGESTION_MARKER)).toEqual({ kind: 'declined' })
    expect(parseSuggestionResponse(`The agent asked the user to choose.\n${NO_SUGGESTION_MARKER}`)).toEqual({ kind: 'declined' })
  })

  it('treats an empty or oversized response as unusable', () => {
    expect(parseSuggestionResponse('')).toEqual({ kind: 'unusable' })
    expect(parseSuggestionResponse('```\n```')).toEqual({ kind: 'unusable' })
    expect(parseSuggestionResponse('“”')).toEqual({ kind: 'unusable' })
    expect(parseSuggestionResponse('长'.repeat(1501))).toEqual({ kind: 'unusable' })
  })
})

class RecordingAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  constructor(
    private readonly script: readonly StreamChunk[],
    private readonly onDispatch?: () => void,
  ) {
    super()
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.onDispatch?.()
    this.requests.push(options)
    yield * this.script
  }
}

/** A stream that finishes with `text`. */
function reply(text: string): StreamChunk[] {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
}

const CONFIG: Config = {
  maxInputBytes: 1_000, maxOutputTokens: 64, timeoutMs: 1_000, verifyTimeoutMs: 2_000,
  domainPriors: true, skillAware: false, skipCheck: false, metrics: false, precedents: false,
  autoSuggest: true, suggestMode: 'template',
}
const LLM: Config = { ...CONFIG, suggestMode: 'llm' }
const QUEUED = { 'next-turn': [{ content: [{ type: 'text', text: '接着做' }] }], 'next-step': [] }
const signal = (): AbortSignal => new AbortController().signal

/** Mount the optimizer over a projection stub serving `values`, and optionally a goal service and a model route. */
async function withState(
  values: Readonly<Record<string, unknown>>,
  options: {
    readonly config?: Config
    readonly goalOf?: () => SuggestGoalView | undefined
    /** Registers the route and gives the session a request header that selects it. */
    readonly adapter?: RecordingAdapter
  } = {},
): Promise<{ ctx: Context; session: Session; sessionId: SessionId; keys: string[][]; goalReads: unknown[] }> {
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
  const adapter = options.adapter
  if (adapter !== undefined) ctx.llm.registerAdapter(['current-route'], adapter)
  await ctx.plugin(PromptOptimizer, options.config ?? CONFIG)
  const session = await createSession(ctx, SessionId('suggest-call'))
  if (adapter !== undefined) {
    session.append('request/header', {
      header: { config: { provider: 'current-route', model: 'current-model' } },
      reason: 'initial',
    })
  }
  return { ctx, session, sessionId: session.id, keys, goalReads }
}

/** Committed suggestion-round record payloads in `events`, oldest first. */
function suggestedRecords(events: readonly SessionEvent[]): PromptOptimizerSuggestedEventData[] {
  return events.flatMap(event => {
    const record = pluginRecordOf(event)
    return record?.type === 'plugin:prompt-optimizer/suggested' ? [record.data as PromptOptimizerSuggestedEventData] : []
  })
}

/** Append one human message and one agent message to the session's exchange. */
function appendExchange(session: Session, user: string, agent: string): void {
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text: user }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('assistant/message', {
    turn: 1, step: 1, stream: [],
    message: createAssistantMessage({ content: [{ type: 'text', text: agent }], source: { provider: 'fixture', model: 'fixture' } }),
  }, { surfaceOp: 'append' })
}

/** The user-input text of one recorded suggestion request. */
function inputOf(options: GenerateOptions): string {
  return options.messages[0]!.content
    .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
    .map(block => block.text)
    .join('')
}

describe('PromptOptimizer.suggest', () => {
  it('offers the todo template over unfinished todos, in the requested language, without a model round', async () => {
    const adapter = new RecordingAdapter(reply('模型写的内容'))
    const { ctx, sessionId, keys } = await withState({ todos: OPEN }, { adapter })

    const result = await ctx.promptOptimizer.suggest({ sessionId, language: '中文' }, signal())

    expect(result).toEqual({
      text: renderSuggestion(offerOf({ ...IDLE, todos: OPEN }), '中文'),
      basis: 'todos',
      source: 'template',
    })
    expect(result.text).toContain('继续推进当前任务，待办清单里还有 2 项未完成：')
    expect(keys).toEqual([['todos', 'plan', 'inbox']])
    expect(adapter.requests).toEqual([])
  })

  it('offers ordinary templates after a user-agent exchange and stays silent without one', async () => {
    for (const values of [{ todos: null }, {}] as const) {
      const state = await withState(values)
      appendExchange(state.session, '请检查登录功能', '登录功能已经完成并通过测试。')
      expect(await state.ctx.promptOptimizer.suggest({ sessionId: state.sessionId }, signal())).toEqual({
        text: renderSuggestion(offerOf({ ...IDLE, exchange: EXCHANGE }), undefined), basis: 'conversation', source: 'template',
      })
    }
    const blank = await withState({})
    expect(await blank.ctx.promptOptimizer.suggest({ sessionId: blank.sessionId }, signal())).toEqual({
      text: '', skipped: true, skipReason: 'nothing-unfinished',
    })
    const complete = await withState({ todos: [todo('已完成', 'completed')] })
    expect(await complete.ctx.promptOptimizer.suggest({ sessionId: complete.sessionId }, signal())).toEqual({
      text: '', skipped: true, skipReason: 'nothing-unfinished',
    })
    const completedExchange = await withState({ todos: [todo('已完成', 'completed')] })
    appendExchange(completedExchange.session, '请检查登录功能', '登录功能已经完成并通过测试。')
    expect(await completedExchange.ctx.promptOptimizer.suggest({ sessionId: completedExchange.sessionId }, signal()))
      .toMatchObject({ basis: 'conversation', source: 'template' })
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

  it('withholds a repeated suggestion, and a regeneration that can only repeat it', async () => {
    const { ctx, sessionId } = await withState({ todos: OPEN })
    const first = await ctx.promptOptimizer.suggest({ sessionId }, signal())

    expect(await ctx.promptOptimizer.suggest({ sessionId }, signal())).toEqual({ text: '', skipped: true, skipReason: 'repeated' })
    // The template has one wording for this state, so asking for another changes nothing.
    expect(await ctx.promptOptimizer.suggest({ sessionId, regenerate: true }, signal())).toEqual({ text: '', skipped: true, skipReason: 'repeated' })
    expect(first.source).toBe('template')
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

describe('PromptOptimizer.suggest with a model', () => {
  const WRITTEN = '先把登录接口的验证码校验补完，再跑一遍登录相关的测试，通过后告诉我结果。'

  it('has the model draft the text and reports the llm source with its route', async () => {
    const adapter = new RecordingAdapter(reply(WRITTEN))
    const { ctx, sessionId } = await withState({ todos: OPEN }, { config: LLM, adapter })

    const result = await ctx.promptOptimizer.suggest({ sessionId, language: '中文' }, signal())

    expect(result).toEqual({
      text: WRITTEN, basis: 'todos', source: 'llm', provider: 'current-route', model: 'current-model', tier: 'standard',
    })
    expect(adapter.requests[0]).toMatchObject({ provider: 'current-route', model: 'current-model', maxTokens: 400, sessionId })
  })

  it('uses the recent exchange to draft an ordinary-session follow-up', async () => {
    const adapter = new RecordingAdapter(reply(WRITTEN))
    const state = await withState({}, { config: LLM, adapter })
    appendExchange(state.session, '请检查登录功能', '登录功能已经完成并通过测试。')

    const result = await state.ctx.promptOptimizer.suggest({ sessionId: state.sessionId, language: '中文' }, signal())

    expect(result).toEqual({
      text: WRITTEN, basis: 'conversation', source: 'llm', provider: 'current-route', model: 'current-model', tier: 'standard',
    })
    expect(inputOf(adapter.requests[0]!)).toContain('user: 请检查登录功能')
    expect(inputOf(adapter.requests[0]!)).toContain('agent: 登录功能已经完成并通过测试。')
  })

  it('frames the goal, the todo list, and the user–agent exchange, and logs the request before dispatch', async () => {
    let loggedAtDispatch = false
    let recordsBefore = 0
    const adapter = new RecordingAdapter(reply(WRITTEN), () => {
      loggedAtDispatch = suggestedRecords(state.session.snapshotEvents()).length > recordsBefore
    })
    const state = await withState({ todos: OPEN }, { config: LLM, adapter, goalOf: () => goal('paused') })
    appendExchange(state.session, '让登录接口支持验证码', '我已经搭好了登录路由，校验还没写')
    // An automatic goal round is not something the user typed; it stays out of the exchange.
    state.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: '自动续轮的提示' }], source: { kind: 'goal', goalId: 'goal-x' as never, revision: 1, round: 1 },
    }), { surfaceOp: 'append' })
    recordsBefore = suggestedRecords(state.session.snapshotEvents()).length

    const result = await state.ctx.promptOptimizer.suggest({ sessionId: state.sessionId, language: '中文' }, signal())

    expect(result.source).toBe('llm')
    expect(loggedAtDispatch).toBe(true)
    const options = adapter.requests[0]!
    expect(options).toMatchObject({ provider: 'current-route', model: 'current-model', maxTokens: 400, sessionId: state.sessionId })
    expect(options.system).toContain('1. Write the prompt in 中文.')
    const input = inputOf(options)
    expect(input).toContain('objective: 让登录接口支持验证码登录')
    expect(input).toContain('state: paused')
    expect(input).toContain('[in progress] 实现登录接口')
    expect(input).toContain('[done] 搭建项目脚手架')
    expect(input).toContain('user: 让登录接口支持验证码')
    expect(input).toContain('agent: 我已经搭好了登录路由，校验还没写')
    expect(input).not.toContain('自动续轮的提示')
    expect(input.endsWith('Output only the next prompt.')).toBe(true)
    const logged = suggestedRecords(state.session.snapshotEvents()).at(-1)
    expect(logged).toMatchObject({
      route: { provider: 'current-route', model: 'current-model' },
      maxTokens: 400,
      inputBytes: Buffer.byteLength(input, 'utf8'),
      basis: 'goal',
      regenerate: false,
      tier: 'standard',
    })
    expect(logged?.system).toBe(options.system)
    expect(logged?.messages).toEqual(options.messages)
  })

  it('falls back to the template whenever the model round yields no usable prompt', async () => {
    const template = renderSuggestion(offerOf({ ...IDLE, todos: OPEN }), '中文')
    const cases: readonly [string, StreamChunk[]][] = [
      ['an empty answer', reply('')],
      ['a quoted nothing', reply('“”')],
      ['an oversized answer', reply('长'.repeat(1501))],
      ['a cut-off answer', [
        { type: 'block-start', index: 0, blockType: 'text' },
        { type: 'text-delta', index: 0, text: '先补完' },
        { type: 'finish', reason: { kind: 'max-tokens' } },
      ]],
      ['a failed stream', [
        { type: 'block-start', index: 0, blockType: 'text' },
        { type: 'finish', reason: { kind: 'error', failure: { message: 'provider failed', code: 'SERVER' } } },
      ]],
    ]
    for (const [label, script] of cases) {
      const { ctx, sessionId } = await withState({ todos: OPEN }, { config: LLM, adapter: new RecordingAdapter(script) })
      expect(await ctx.promptOptimizer.suggest({ sessionId, language: '中文' }, signal()), label).toEqual({
        text: template, basis: 'todos', source: 'template',
      })
    }
  })

  it('falls back to the template when no model route resolves', async () => {
    const { ctx, sessionId } = await withState({ todos: OPEN }, { config: LLM })

    const result = await ctx.promptOptimizer.suggest({ sessionId, language: '中文' }, signal())

    expect(result).toMatchObject({ basis: 'todos', source: 'template' })
    expect(result.text).toContain('继续推进当前任务')
    expect(suggestedRecords(ctx.sessions.get(sessionId)!.snapshotEvents())).toEqual([])
  })

  it('stays silent when the model refuses because the agent waits on the user', async () => {
    const { ctx, sessionId } = await withState({ todos: OPEN }, { config: LLM, adapter: new RecordingAdapter(reply(NO_SUGGESTION_MARKER)) })

    expect(await ctx.promptOptimizer.suggest({ sessionId }, signal())).toEqual({ text: '', skipped: true, skipReason: 'model-declined' })
  })

  it('still lets the model decline an ordinary follow-up when the agent waits on the user', async () => {
    const { ctx, sessionId, session } = await withState({}, {
      config: LLM, adapter: new RecordingAdapter(reply(NO_SUGGESTION_MARKER)),
    })
    appendExchange(session, '请检查登录状态', '登录功能已完成。你希望我继续部署还是先补文档？')

    expect(await ctx.promptOptimizer.suggest({ sessionId }, signal())).toEqual({ text: '', skipped: true, skipReason: 'model-declined' })
  })

  it('names the offered suggestion on regenerate and returns a different one', async () => {
    const first = new RecordingAdapter(reply(WRITTEN))
    const state = await withState({ todos: OPEN }, { config: LLM, adapter: first })
    const offered = await state.ctx.promptOptimizer.suggest({ sessionId: state.sessionId }, signal())

    // The same answer again is a repeat, withheld; a different one is offered.
    const again = await state.ctx.promptOptimizer.suggest({ sessionId: state.sessionId }, signal())
    expect(again).toEqual({ text: '', skipped: true, skipReason: 'repeated' })

    const other = new RecordingAdapter(reply('换个方向：先补集成测试，再回头写校验。'))
    state.ctx.llm.registerAdapter(['other-route'], other)
    state.session.append('request/header', {
      header: { config: { provider: 'other-route', model: 'other-model' } }, reason: 'initial',
    })
    expect(inputOf(first.requests[0]!)).not.toContain('suggestion already offered')

    const regenerated = await state.ctx.promptOptimizer.suggest({ sessionId: state.sessionId, regenerate: true }, signal())

    expect(regenerated).toMatchObject({ text: '换个方向：先补集成测试，再回头写校验。', source: 'llm', provider: 'other-route' })
    expect(inputOf(other.requests[0]!)).toContain(`--- suggestion already offered; write a meaningfully different one ---\n${offered.text}`)
    expect(suggestedRecords(state.session.snapshotEvents()).at(-1)).toMatchObject({ regenerate: true })
  })

  it('propagates a caller abort instead of falling back', async () => {
    const controller = new AbortController()
    const { ctx, sessionId } = await withState({ todos: OPEN }, {
      config: LLM, adapter: new RecordingAdapter(reply(WRITTEN), () => { controller.abort(new Error('stopped')) }),
    })

    await expect(ctx.promptOptimizer.suggest({ sessionId }, controller.signal)).rejects.toThrow('stopped')
  })
})
