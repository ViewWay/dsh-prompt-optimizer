/** The optional namespace, round lifecycle, and preview seat follow plugin disposal. */
import { Context, Service } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError, type TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type {} from '@yimiliya/dsh-api-prompt-optimizer/types'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { mountPromptOptimizer, inject } from '../src/client/mount.ts'
import { apply as hostApply } from '../src/index.ts'
import { OptimizeButton } from '../src/client/OptimizeButton.tsx'
import { PreviewPanel } from '../src/client/PreviewPanel.tsx'
import { QueueItemOptimizeEntry } from '../src/client/QueueItemOptimizeEntry.tsx'
import { SuggestionPlaceholder } from '../src/client/SuggestionPlaceholder.tsx'
import {
  PromptOptimizerSettings, type PromptOptimizerSettingsInjected, type PromptOptimizerSettingsProps,
} from '../src/client/PromptOptimizerSettings.tsx'
import { en, type PromptOptimizerKey } from '../src/client/locales.ts'
import type { OptimizationSnapshot, OptimizationState } from '../src/client/optimization.ts'
import type { SuggestionSnapshot } from '../src/client/suggestion.ts'

afterEach(cleanup)

const REMOTE: TypertRemoteContribution = {
  package: '@yimiliya/dsh-api-prompt-optimizer',
  descriptors: [],
}
const SESSION = 'session-1' as SessionId
/** Zeroed metrics aggregate the default remote stub serves. */
const EMPTY_METRICS = {
  adopted: 0, rejected: 0, declined: 0, declineOverridden: 0,
  interviewQuestions: 0, clarifiedRounds: 0, verifyPassed: 0, verifyFailed: 0,
  candidatesRounds: 0, judgedRounds: 0, judgeAverage: null, distills: 0, evolutions: 0, evalRuns: 0, evalWins: 0,
  adoptionRate: null, verifyPassRate: null, rows: 0,
}
const RESULT = {
  optimizedText: '优化后的提示词',
  changes: ['补充了输出格式'],
  provider: 'current-route',
  model: 'current-model',
  usage: undefined,
} as const

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

interface Published {
  readonly interaction: { key: string; kind: string; sessionId: SessionId }
  readonly delegate: () => Promise<void>
  readonly unpublish: () => void
}

/** Locale snapshot a stub locale runtime republishes; pins single- or mis-rooted catalogs. */
interface StubLocaleSnapshot {
  readonly active: string
  readonly locales: readonly { readonly id: string; readonly label: string }[]
  readonly revision: number
}

/** Tiny observable the sessions, pending-interaction, and settings stubs serve; only what the suggestion trigger reads. */
function observable<T>(initial: T): {
  getSnapshot: () => T
  subscribe: (listener: () => void) => () => void
  set: (next: T) => void
} {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    set: (next) => { value = next; for (const listener of listeners) listener() },
  }
}

/** One session row as the list stub lists it; `mainView` retention marks the viewed session. */
interface StubRow { readonly id: SessionId; readonly retainedBy: { readonly mainView?: number } }

/** Lifecycle snapshot of the one session the sessions stub serves. */
interface StubView { readonly running: boolean; readonly subagent: { readonly address: string } | null }

/** Composer state of the one session the conversation stub serves: the input machine's published snapshot. */
interface StubComposer { readonly draft: string; readonly attachmentIds: readonly string[] }

/** Knobs the stubs expose to the suggestion-trigger tests. */
interface StubSessions {
  readonly view: ReturnType<typeof observable<StubView>>
  readonly rows: ReturnType<typeof observable<Record<string, StubRow>>>
  readonly pending: ReturnType<typeof observable<ReadonlySet<SessionId>>>
  readonly composer: ReturnType<typeof observable<StubComposer>>
}

async function fixture(
  optimize?: (request: unknown, signal: AbortSignal) => Promise<unknown>,
  localeSnapshot?: () => StubLocaleSnapshot,
  declareQueueSlot = true,
  remoteExtra: Record<string, unknown> = {},
) {
  const ctx = new Context(), unmount = vi.fn(async () => {})
  class Remote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount(contribution: TypertRemoteContribution) {
      expect(contribution).toBe(REMOTE)
      return unmount
    }
  }
  new Remote()
  const published: Published[] = []
  const view = observable<StubView>({ running: false, subagent: null })
  const rows = observable<Record<string, StubRow>>({})
  const pending = observable<ReadonlySet<SessionId>>(new Set())
  const composer = observable<StubComposer>({ draft: '', attachmentIds: [] })
  ctx.provide('uiSession', {
    registerPendingInteraction:
      <T extends { key: string }>(precedence: (interaction: T) => number) =>
        (interaction: T & { kind: string; sessionId: SessionId }, delegate: () => Promise<void>) => {
          expect(precedence(interaction)).toBe(0)
          const entry: Published = { interaction, delegate, unpublish: vi.fn() }
          published.push(entry)
          return () => { published.splice(published.indexOf(entry), 1) }
        },
    pendingInteractions: {
      getSnapshot: () => ({ has: (sessionId: SessionId) => pending.getSnapshot().has(sessionId) }),
      subscribe: pending.subscribe,
    },
  } as never)
  const round = vi.fn(async () => ({ ok: true as const, value: RESULT }))
  const reportMetric = vi.fn(async () => ({ ok: true as const, value: undefined }))
  ctx.provide('remote.promptOptimizer', {
    optimize: optimize ?? round,
    reportMetric,
    listMetrics: vi.fn(async () => ({ ok: true as const, value: { ...EMPTY_METRICS } })),
    ...remoteExtra,
  } as never)
  // Identity-stable per session, like the real sessions service: the trigger recognizes "same session" by object identity.
  const bindings = new Map<SessionId, { sessionId: SessionId; session: typeof view }>()
  ctx.provide('sessions', {
    list: { getSnapshot: () => ({ byId: rows.getSnapshot() }), subscribe: rows.subscribe },
    binding: (id: SessionId) => {
      if (!Object.values(rows.getSnapshot()).some(row => row.id === id)) return undefined
      let binding = bindings.get(id)
      if (binding === undefined) {
        binding = { sessionId: id, session: view }
        bindings.set(id, binding)
      }
      return binding
    },
    scope: () => ({
      get: (name: string) => name === 'conversation' ? { input: { for: () => ({ state: composer }) } } : undefined,
    }),
  } as never)
  let settings: Record<string, unknown> | undefined
  ctx.provide('configForms', {
    get: () => ({
      getSnapshot: () => ({ status: 'loading', value: settings, base: {}, user: {}, writable: false, revision: 0 }),
      subscribe: () => () => {},
      mutate: async () => false,
    }),
  } as never)
  ctx.provide('locale', (localeSnapshot === undefined
    ? new LocaleRuntime(ctx)
    : { getLocale: localeSnapshot, register: () => () => {}, setLocale: () => {} }) as never)
  ctx.locale.setLocale('en')
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: {
    'conversation.input.right': { kind: 'list', scope: 'session' },
    'conversation.input.placeholder': { kind: 'chain', scope: 'session', inline: true },
    ...(declareQueueSlot ? { 'conversation.input.dock.queue.item': { kind: 'list', scope: 'session' } } : {}),
    'conversation.composer': { kind: 'chain', scope: 'session' },
    'plugins.bundle.config': { kind: 'keyed', scope: 'root' },
  } } as never,
  () => null)
  return {
    ctx, unmount, published, round,
    sessions: { view, rows, pending, composer } satisfies StubSessions,
    setSettings: (next: Record<string, unknown> | undefined): void => { settings = next },
  }
}

type MountedActions = {
  start: (sessionId: SessionId, text: string, apply: (text: string) => void) => void
  apply: (sessionId: SessionId) => void
  regenerate: (sessionId: SessionId) => void
  regenerateAsRole: (sessionId: SessionId, role: string | undefined) => void
  regenerateCandidates: (sessionId: SessionId) => void
  selectCandidate: (sessionId: SessionId, index: number) => void
  reInterview: (sessionId: SessionId) => void
  distillSkill: (sessionId: SessionId, draft: string, optimized: string, clarifications?: readonly { question: string; answer: string }[], confirm?: boolean) => Promise<unknown>
  startInterview: (sessionId: SessionId, text: string, apply: (text: string) => void, role?: string) => void
  answerInterview: (sessionId: SessionId, index: number, value: string) => void
  submitInterview: (sessionId: SessionId) => void
  skipInterview: (sessionId: SessionId) => void
  clearSuggestion: (sessionId: SessionId) => void
  regenerateSuggestion: (sessionId: SessionId) => Promise<void>
  cancel: (sessionId: SessionId) => void
  hooks: {
    optimization: { getSnapshot(): OptimizationSnapshot; subscribe(listener: () => void): () => void }
    suggestion: { getSnapshot(): SuggestionSnapshot; subscribe(listener: () => void): () => void }
  }
}

/** The actions both entries inject; each registration closes over the same mount. */
function actionsOf(ctx: Context): MountedActions {
  const item = ctx.slots.entries('conversation.input.right').find(candidate => candidate.component === OptimizeButton)
    ?? ctx.slots.entries('conversation.composer').find(candidate => candidate.component === PreviewPanel)
  return item!.inject!() as MountedActions
}

/** Read one session's state through the entry-injected hook source. */
function stateOf(ctx: Context): OptimizationState | undefined {
  return actionsOf(ctx).hooks.optimization.getSnapshot()[SESSION]
}

/** Simulate a host where the queue-item inject rejects (a declared slot failing registration). */
function rejectQueueItemSlot(ctx: Context): void {
  const slots = ctx.slots as unknown as { inject: (key: string, callback: () => unknown) => () => void }
  const realInject = slots.inject
  slots.inject = (key, callback) => {
    if (key === 'conversation.input.dock.queue.item') {
      throw new Error(`slot "${key}" is not declared (a parent entry's children table must declare it)`)
    }
    return realInject.call(ctx.slots, key, callback)
  }
}

/** Page-view props for the mounted settings card: its real injected face plus the runtime share. */
function settingsPageProps(ctx: Context): PromptOptimizerSettingsProps {
  const entry = ctx.slots.entries('plugins.bundle.config').find(candidate => candidate.component === PromptOptimizerSettings)
  if (entry?.inject === undefined) throw new Error('settings entry not registered')
  const { hooks, ...actions } = entry.inject() as PromptOptimizerSettingsInjected
  return {
    view: 'page', ...actions,
    useSettingsForm: bindSnapshotSelector(hooks.settingsForm),
    t: (key: PromptOptimizerKey) => en[key],
  } as PromptOptimizerSettingsProps
}

it('mounts both seats, runs a round, replaces the draft on apply, and withdraws on disposal', async () => {
  hostApply()
  const b = await fixture()
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    expect(b.ctx.slots.entries('conversation.input.right').find(item => item.component === OptimizeButton)).toMatchObject({ locale: 'prompt-optimizer' })
    expect(b.ctx.slots.entries('conversation.composer').find(item => item.component === PreviewPanel)).toMatchObject({ locale: 'prompt-optimizer' })

    const actions = actionsOf(b.ctx)
    const applied: string[] = []
    actions.start(SESSION, '帮我写脚本', (text) => { applied.push(text) })
    expect(b.published).toHaveLength(1)
    expect(b.published[0]!.interaction).toMatchObject({ key: `prompt-optimization:${SESSION}`, kind: 'prompt-optimization' })
    await vi.waitFor(() => { expect(stateOf(b.ctx)?.phase).toBe('ready') })
    expect(b.round).toHaveBeenCalledExactlyOnceWith({ sessionId: SESSION, text: '帮我写脚本', language: 'English' }, expect.any(AbortSignal))

    actions.apply(SESSION)
    expect(applied).toEqual(['优化后的提示词'])
    expect(b.published).toHaveLength(0)
    expect(stateOf(b.ctx)).toBeUndefined()

    await fiber.dispose()
    expect(b.ctx.slots.entries('conversation.input.right')).toHaveLength(0)
    expect(b.ctx.slots.entries('conversation.composer')).toHaveLength(0)
    expect(b.unmount).toHaveBeenCalledOnce()
  } finally { await b.ctx.fiber.dispose() }
})

it('notifies the unavailable queue-item slot once on the settings page while other entries still mount', async () => {
  const b = await fixture()
  try {
    rejectQueueItemSlot(b.ctx)
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    expect(b.ctx.slots.entries('conversation.input.dock.queue.item')).toHaveLength(0)
    expect(b.ctx.slots.entries('conversation.input.right').find(item => item.component === OptimizeButton)).toBeTruthy()
    expect(b.ctx.slots.entries('conversation.composer').find(item => item.component === PreviewPanel)).toBeTruthy()
    const settings = b.ctx.slots.entries('plugins.bundle.config').find(item => item.component === PromptOptimizerSettings)
    expect(settings?.inject?.()).toMatchObject({ queueEntryUnavailable: true })
    render(createElement(PromptOptimizerSettings, settingsPageProps(b.ctx)))
    expect(screen.getAllByText(en.settingsQueueEntryUnavailable)).toHaveLength(1)
    await fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})

it('notifies the never-declared queue-item slot once while inject stays pending and other entries still mount', async () => {
  const b = await fixture(undefined, undefined, false)
  try {
    const injectKeys: string[] = []
    const slots = b.ctx.slots as unknown as { inject: (key: string, callback: () => unknown) => () => void }
    const realInject = slots.inject
    slots.inject = (key, callback) => { injectKeys.push(key); return realInject.call(b.ctx.slots, key, callback) }
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    expect(injectKeys).toContain('conversation.input.dock.queue.item')
    expect(b.ctx.slots.entries('conversation.input.dock.queue.item')).toHaveLength(0)
    expect(b.ctx.slots.entries('conversation.input.right').find(item => item.component === OptimizeButton)).toBeTruthy()
    expect(b.ctx.slots.entries('conversation.composer').find(item => item.component === PreviewPanel)).toBeTruthy()
    const settings = b.ctx.slots.entries('plugins.bundle.config').find(item => item.component === PromptOptimizerSettings)
    expect(settings?.inject?.()).toMatchObject({ queueEntryUnavailable: true })
    render(createElement(PromptOptimizerSettings, settingsPageProps(b.ctx)))
    expect(screen.getAllByText(en.settingsQueueEntryUnavailable)).toHaveLength(1)
    await fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})

it('keeps the settings page free of the queue-entry notice when the host declares the slot', async () => {
  const b = await fixture()
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    expect(b.ctx.slots.entries('conversation.input.dock.queue.item')
      .find(item => item.component === QueueItemOptimizeEntry)).toBeTruthy()
    const settings = b.ctx.slots.entries('plugins.bundle.config').find(item => item.component === PromptOptimizerSettings)
    expect(settings?.inject?.()).toMatchObject({ queueEntryUnavailable: false })
    render(createElement(PromptOptimizerSettings, settingsPageProps(b.ctx)))
    expect(screen.queryByText(en.settingsQueueEntryUnavailable)).toBeNull()
    await fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})

it('accumulates rejected results into the next round and cancels cleanly', async () => {
  const b = await fixture()
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    const actions = actionsOf(b.ctx)
    actions.start(SESSION, 'draft', () => {})
    await vi.waitFor(() => { expect(stateOf(b.ctx)?.phase).toBe('ready') })

    actions.regenerate(SESSION)
    await vi.waitFor(() => { expect(b.round).toHaveBeenCalledTimes(2) })
    expect(b.round).toHaveBeenLastCalledWith({ sessionId: SESSION, text: 'draft', previousAttempts: ['优化后的提示词'], language: 'English', force: true }, expect.any(AbortSignal))

    actions.cancel(SESSION)
    expect(b.published).toHaveLength(0)
    expect(stateOf(b.ctx)).toBeUndefined()
    await fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})

it('keeps a dismissed session cleared when its in-flight request rejects after cancel', async () => {
  const pending = deferred<unknown>()
  const optimize = vi.fn((_request: unknown, signal: AbortSignal) => {
    signal.addEventListener('abort', () => { pending.reject(signal.reason) }, { once: true })
    return pending.promise
  })
  const b = await fixture(optimize)
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    const actions = actionsOf(b.ctx)
    actions.start(SESSION, 'draft', () => {})
    await vi.waitFor(() => { expect(optimize).toHaveBeenCalledOnce() })

    actions.cancel(SESSION)
    await pending.promise.catch(() => undefined)
    expect(stateOf(b.ctx)).toBeUndefined()
    await fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})

it('does not let a superseded request overwrite the newer running round', async () => {
  const first = deferred<unknown>(), second = deferred<unknown>()
  let calls = 0
  const optimize = vi.fn((_request: unknown, signal: AbortSignal) => {
    const pending = calls++ === 0 ? first : second
    signal.addEventListener('abort', () => { pending.reject(signal.reason) }, { once: true })
    return pending.promise
  })
  const b = await fixture(optimize)
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    const actions = actionsOf(b.ctx)
    actions.start(SESSION, 'old draft', () => {})
    actions.start(SESSION, 'new draft', () => {})
    await vi.waitFor(() => { expect(optimize).toHaveBeenCalledTimes(2) })

    await first.promise.catch(() => undefined)
    expect(stateOf(b.ctx)).toMatchObject({ phase: 'running', draft: 'new draft' })
    second.resolve({ ok: true as const, value: { ...RESULT, optimizedText: 'new result' } })
    await vi.waitFor(() => { expect(stateOf(b.ctx)).toMatchObject({ phase: 'ready', draft: 'new draft' }) })
    await fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})

it('re-runs with a newly picked role and adopts the host-resolved role into the state', async () => {
  const styled = {
    optimize: vi.fn(async () => ({ ok: true as const, value: { ...RESULT, role: 'imp-code-reviewer' } })),
  }
  const b = await fixture(styled.optimize)
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    const actions = actionsOf(b.ctx)
    actions.start(SESSION, 'draft', () => {})
    await vi.waitFor(() => { expect(stateOf(b.ctx)?.phase).toBe('ready') })
    expect(stateOf(b.ctx)?.role).toBe('imp-code-reviewer')

    actions.regenerateAsRole(SESSION, 'qa-engineer')
    await vi.waitFor(() => { expect(styled.optimize).toHaveBeenCalledTimes(2) })
    expect(styled.optimize).toHaveBeenLastCalledWith({
      sessionId: SESSION, text: 'draft', previousAttempts: ['优化后的提示词'], role: 'qa-engineer', language: 'English', force: true,
    }, expect.any(AbortSignal))
    await vi.waitFor(() => { expect(stateOf(b.ctx)?.phase).toBe('ready') })

    actions.regenerateAsRole(SESSION, undefined)
    await vi.waitFor(() => { expect(styled.optimize).toHaveBeenCalledTimes(3) })
    expect(styled.optimize).toHaveBeenLastCalledWith({
      sessionId: SESSION, text: 'draft',
      previousAttempts: ['优化后的提示词', '优化后的提示词'], role: undefined, language: 'English', force: true,
    }, expect.any(AbortSignal))
    await fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})

it('carries the active agent-locale label as the round language', async () => {
  const styled = {
    optimize: vi.fn(async () => ({ ok: true as const, value: RESULT })),
  }
  const b = await fixture(styled.optimize)
  try {
    b.ctx.locale.setLocale('zh')
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    actionsOf(b.ctx).start(SESSION, 'draft', () => {})
    await vi.waitFor(() => { expect(styled.optimize).toHaveBeenCalledTimes(1) })
    expect(styled.optimize).toHaveBeenCalledWith({
      sessionId: SESSION, text: 'draft', language: '中文',
    }, expect.any(AbortSignal))
    await fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})

it('omits the round language when the interface offers a single language', async () => {
  let request: unknown
  const styled = {
    optimize: vi.fn(async (payload: unknown) => { request = payload; return { ok: true as const, value: RESULT } }),
  }
  const b = await fixture(styled.optimize, () => ({ active: 'en', locales: [{ id: 'en', label: 'English' }], revision: 0 }))
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    actionsOf(b.ctx).start(SESSION, 'draft', () => {})
    await vi.waitFor(() => { expect(styled.optimize).toHaveBeenCalledTimes(1) })
    expect(request).not.toHaveProperty('language')
    await fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})

it('omits the round language when the multi-language catalog lacks the active label', async () => {
  let request: unknown
  const styled = {
    optimize: vi.fn(async (payload: unknown) => { request = payload; return { ok: true as const, value: RESULT } }),
  }
  const b = await fixture(styled.optimize, () => ({
    active: 'fr', locales: [{ id: 'en', label: 'English' }, { id: 'zh', label: '中文' }], revision: 0,
  }))
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    actionsOf(b.ctx).start(SESSION, 'draft', () => {})
    await vi.waitFor(() => { expect(styled.optimize).toHaveBeenCalledTimes(1) })
    expect(request).not.toHaveProperty('language')
    await fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})

it('records a failed round for retry', async () => {
  const failing = {
    optimize: async () => ({ ok: false as const, error: new RemoteError('prompt-optimizer/optimization-failed', '断网', { reason: '断网' }) }),
  }
  const b = await fixture(failing.optimize)
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    const actions = actionsOf(b.ctx)
    actions.start(SESSION, 'draft', () => {})
    await vi.waitFor(() => { expect(stateOf(b.ctx)?.phase).toBe('failed') })
    expect(stateOf(b.ctx)?.error).toBe('断网')
    await fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})

it('rolls back the Remote when a slot registration fails', async () => {
  const ctx = new Context(), unmount = vi.fn(async () => {})
  class Remote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount(contribution: TypertRemoteContribution) {
      expect(contribution).toBe(REMOTE)
      return unmount
    }
  }
  new Remote()
  ctx.provide('uiSession', { registerPendingInteraction: () => () => () => {} } as never)
  ctx.provide('sessions', { list: { getSnapshot: () => ({ byId: {} }), subscribe: () => () => {} } } as never)
  ctx.provide('remote.promptOptimizer', { optimize: async () => ({ ok: true as const, value: RESULT }) } as never)
  ctx.provide('configForms', { get: () => ({
    getSnapshot: () => ({ status: 'loading', value: undefined, base: {}, user: {}, writable: false, revision: 0 }),
    subscribe: () => () => {},
    mutate: async () => false,
  }) } as never)
  ctx.provide('locale', new LocaleRuntime(ctx))
  ctx.provide('slots', { inject: () => { throw new Error('slot failed') } } as never)
  try {
    await expect(mountPromptOptimizer(ctx, REMOTE)).rejects.toThrow('slot failed')
    expect(unmount).toHaveBeenCalledOnce()
  } finally { await ctx.fiber.dispose() }
})

it('runs the acceptance-first interview: mode goal rides in, the first answer compiles into goalCriteria', async () => {
  const interview = vi.fn(async () => ({
    ok: true as const,
    value: {
      questions: [
        { text: '什么算完成？', options: ['脚本零退出；输出两列数据'] },
        { text: '目标芯片型号？', options: ['STM32F103'] },
      ],
      provider: 'current-route',
      model: 'current-model',
    },
  }))
  const optimize = vi.fn(async () => ({ ok: true as const, value: RESULT }))
  const b = await fixture(optimize, undefined, true, { interview })
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    const actions = actionsOf(b.ctx)

    actions.startGoalInterview(SESSION, '帮我写解析脚本', () => {})
    await vi.waitFor(() => { expect(stateOf(b.ctx)?.phase).toBe('interviewing') })
    await vi.waitFor(() => { expect(interview).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ sessionId: SESSION, text: '帮我写解析脚本', mode: 'goal' }), expect.any(AbortSignal),
    ) })

    actions.answerInterview(SESSION, 0, '脚本零退出；输出两列数据')
    actions.answerInterview(SESSION, 1, 'STM32F103')
    actions.submitInterview(SESSION)
    await vi.waitFor(() => { expect(optimize).toHaveBeenCalledTimes(1) })
    expect(optimize).toHaveBeenLastCalledWith(expect.objectContaining({
      force: true,
      goalCriteria: ['脚本零退出', '输出两列数据'],
      clarifications: [{ question: '目标芯片型号？', answer: 'STM32F103' }],
    }), expect.any(AbortSignal))
    await vi.waitFor(() => { expect(stateOf(b.ctx)?.phase).toBe('ready') })

    actions.reInterview(SESSION)
    await vi.waitFor(() => { expect(interview).toHaveBeenCalledTimes(2) })
    expect(interview).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: SESSION, mode: 'goal' }), expect.any(AbortSignal),
    )
    actions.submitInterview(SESSION)
    await vi.waitFor(() => { expect(optimize).toHaveBeenCalledTimes(2) })
    expect(optimize).toHaveBeenLastCalledWith(expect.objectContaining({
      goalCriteria: ['脚本零退出', '输出两列数据'],
    }), expect.any(AbortSignal))
    await vi.waitFor(() => { expect(stateOf(b.ctx)?.phase).toBe('ready') })
    await fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})

it('interviews before optimizing: answered questions ride into the forced round', async () => {
  const interview = vi.fn(async () => ({
    ok: true as const,
    value: {
      questions: [
        { text: '目标芯片型号？', options: ['STM32F103', 'ESP32'] },
        { text: '成功标准？', options: [] },
      ],
      provider: 'current-route',
      model: 'current-model',
    },
  }))
  const optimize = vi.fn(async () => ({ ok: true as const, value: RESULT }))
  const b = await fixture(optimize, undefined, true, { interview })
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    const actions = actionsOf(b.ctx)

    actions.startInterview(SESSION, '帮我写单片机固件', () => {})
    await vi.waitFor(() => { expect(stateOf(b.ctx)?.phase).toBe('interviewing') })
    await vi.waitFor(() => { expect(interview).toHaveBeenCalledTimes(1) })
    expect(stateOf(b.ctx)?.questions).toHaveLength(2)

    actions.answerInterview(SESSION, 0, 'ESP32')
    actions.answerInterview(SESSION, 1, '编译通过')
    actions.submitInterview(SESSION)
    await vi.waitFor(() => { expect(optimize).toHaveBeenCalledTimes(1) })
    expect(optimize).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: SESSION,
      text: '帮我写单片机固件',
      force: true,
      clarifications: [
        { question: '目标芯片型号？', answer: 'ESP32' },
        { question: '成功标准？', answer: '编译通过' },
      ],
    }), expect.any(AbortSignal))
    await vi.waitFor(() => { expect(stateOf(b.ctx)?.phase).toBe('ready') })
    // A later explicit rerun keeps the answers in the round.
    actions.regenerate(SESSION)
    await vi.waitFor(() => { expect(optimize).toHaveBeenCalledTimes(2) })
    expect(optimize).toHaveBeenLastCalledWith(expect.objectContaining({
      previousAttempts: ['优化后的提示词'],
      clarifications: [
        { question: '目标芯片型号？', answer: 'ESP32' },
        { question: '成功标准？', answer: '编译通过' },
      ],
    }), expect.any(AbortSignal))
    await fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})

it('falls straight into a plain round when the interview finds nothing to ask', async () => {
  const interview = vi.fn(async () => ({ ok: true as const, value: { questions: [], provider: 'current-route', model: 'current-model' } }))
  const optimize = vi.fn(async () => ({ ok: true as const, value: RESULT }))
  const b = await fixture(optimize, undefined, true, { interview })
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    const actions = actionsOf(b.ctx)

    actions.startInterview(SESSION, '这份草稿已经很明确', () => {})
    await vi.waitFor(() => { expect(optimize).toHaveBeenCalledTimes(1) })
    expect(interview).toHaveBeenCalledTimes(1)
    const plainRequest = optimize.mock.calls[0]![0] as Record<string, unknown>
    expect(plainRequest).not.toHaveProperty('force')
    expect(plainRequest).not.toHaveProperty('clarifications')
    await vi.waitFor(() => { expect(stateOf(b.ctx)?.phase).toBe('ready') })
    await fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})

it('reports rejected and adopted decisions as local metrics', async () => {
  const reportMetric = vi.fn(async () => ({ ok: true as const, value: undefined }))
  const optimize = vi.fn(async () => ({ ok: true as const, value: RESULT }))
  const b = await fixture(optimize, undefined, true, { reportMetric })
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    const actions = actionsOf(b.ctx)

    actions.start(SESSION, 'draft', () => {})
    await vi.waitFor(() => { expect(stateOf(b.ctx)?.phase).toBe('ready') })

    actions.regenerate(SESSION)
    await vi.waitFor(() => {
      expect(reportMetric).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'rejected', provider: 'current-route', model: 'current-model' }),
        expect.any(AbortSignal),
      )
    })
    await vi.waitFor(() => { expect(stateOf(b.ctx)?.phase).toBe('ready') })

    actions.apply(SESSION)
    await vi.waitFor(() => {
      expect(reportMetric).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'adopted', provider: 'current-route', model: 'current-model' }),
        expect.any(AbortSignal),
      )
    })
    await fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})

it('runs a candidates round, reports the discarded result, and switches the picked candidate', async () => {
  const CANDIDATES = {
    candidates: [
      { label: 'A', optimizedText: '候选甲', changes: [], acceptance: [], scores: { faithfulness: 8, completeness: 8, clarity: 9 }, total: 25, pareto: true, recommended: false },
      { label: 'B', optimizedText: '候选乙', changes: [], acceptance: [], scores: { faithfulness: 9, completeness: 7, clarity: 9 }, total: 25, pareto: true, recommended: true },
    ],
    recommended: 1,
    provider: 'current-route',
    model: 'current-model',
    suggestDistill: true,
    suggestEvolve: { name: 'existing-skill' },
  }
  const optimizeCandidates = vi.fn(async () => ({ ok: true as const, value: CANDIDATES }))
  const reportMetric = vi.fn(async () => ({ ok: true as const, value: undefined }))
  const b = await fixture(undefined, undefined, true, { optimizeCandidates, reportMetric })
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    const actions = actionsOf(b.ctx)
    const applied: string[] = []
    actions.start(SESSION, 'draft', (text) => { applied.push(text) })
    await vi.waitFor(() => { expect(stateOf(b.ctx)?.phase).toBe('ready') })

    actions.regenerateCandidates(SESSION)
    await vi.waitFor(() => { expect(optimizeCandidates).toHaveBeenCalledTimes(1) })
    expect(optimizeCandidates).toHaveBeenCalledWith({ sessionId: SESSION, text: 'draft', language: 'English', force: true }, expect.any(AbortSignal))
    await vi.waitFor(() => {
      expect(reportMetric).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'rejected', provider: 'current-route', model: 'current-model' }),
        expect.any(AbortSignal),
      )
    })
    await vi.waitFor(() => { expect(stateOf(b.ctx)?.phase).toBe('ready') })
    expect(stateOf(b.ctx)?.result?.optimizedText).toBe('候选乙')
    expect(stateOf(b.ctx)?.selectedCandidate).toBe(1)
    expect(stateOf(b.ctx)?.result?.suggestDistill).toBe(true)
    expect(stateOf(b.ctx)?.result?.suggestEvolve).toEqual({ name: 'existing-skill' })

    actions.selectCandidate(SESSION, 0)
    expect(stateOf(b.ctx)?.result?.optimizedText).toBe('候选甲')
    expect(stateOf(b.ctx)?.selectedCandidate).toBe(0)
    expect(stateOf(b.ctx)?.result?.suggestDistill).toBe(true)
    expect(stateOf(b.ctx)?.result?.suggestEvolve).toEqual({ name: 'existing-skill' })

    actions.apply(SESSION)
    expect(applied).toEqual(['候选甲'])
    await fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})

it('distills a suggested round through the preview-then-confirm flow', async () => {
  const DISTILL_PREVIEW = {
    name: 'uart-debugging',
    description: 'Draft UART debugging prompts',
    bytes: 210,
    targetDir: '/proj/.dsh/skills',
    pendingDefinition: '---\nname: uart-debugging\ndescription: d\n---\n\n# 技能',
  }
  const distillSkill = vi.fn(async (_request: unknown, _signal?: AbortSignal) =>
    _signal === undefined || (_request as { confirm?: boolean }).confirm !== true
      ? { ok: true as const, value: DISTILL_PREVIEW }
      : { ok: true as const, value: { name: 'uart-debugging', description: 'Draft UART debugging prompts', bytes: 210, targetDir: '/proj/.dsh/skills' } })
  const suggested = {
    optimize: vi.fn(async () => ({ ok: true as const, value: { ...RESULT, suggestDistill: true } })),
  }
  const b = await fixture(suggested.optimize, undefined, true, { distillSkill })
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    const actions = actionsOf(b.ctx)
    actions.start(SESSION, 'draft', () => {})
    await vi.waitFor(() => { expect(stateOf(b.ctx)?.phase).toBe('ready') })
    expect(stateOf(b.ctx)?.result?.suggestDistill).toBe(true)

    const preview = await actions.distillSkill(SESSION, 'draft', '优化后的提示词', [{ question: '芯片？', answer: 'STM32' }])
    expect(distillSkill).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: SESSION, draft: 'draft', optimized: '优化后的提示词', clarifications: [{ question: '芯片？', answer: 'STM32' }],
    }), expect.any(AbortSignal))
    expect((preview as { pendingDefinition?: string }).pendingDefinition).toBeDefined()

    await actions.distillSkill(SESSION, 'draft', '优化后的提示词', undefined, undefined, true)
    expect(distillSkill).toHaveBeenLastCalledWith(expect.objectContaining({ confirm: true }), expect.any(AbortSignal))
    await fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})

it('opens the checkup panel, runs the deterministic scan, and closes cleanly', async () => {
  const CONTEXT_REPORT = {
    skills: { count: 3, modelInvocable: 3, scannedBodies: 1, totalBodyChars: 400 },
    findings: [{ kind: 'oversized-skill', subject: 'big-skill', detail: 'body is 6001 characters' }],
  }
  const contextCheck = vi.fn(async () => ({ ok: true as const, value: CONTEXT_REPORT }))
  const b = await fixture(undefined, undefined, true, { contextCheck })
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    const actions = actionsOf(b.ctx) as typeof actionsOf extends () => infer T ? T : never
    ;(actions as { openContext: (sessionId: SessionId) => void }).openContext(SESSION)
    expect(b.published).toHaveLength(1)
    expect(b.published[0]!.interaction).toMatchObject({ key: `prompt-context:${SESSION}`, kind: 'prompt-context' })
    const report = await (actions as unknown as { contextCheck: (sessionId: SessionId) => Promise<typeof CONTEXT_REPORT> }).contextCheck(SESSION)
    expect(contextCheck).toHaveBeenCalledExactlyOnceWith({ sessionId: SESSION }, expect.any(AbortSignal))
    expect(report.findings).toHaveLength(1)
    ;(actions as { openContext: (sessionId: SessionId) => void }).openContext(SESSION)
    expect(b.published).toHaveLength(1)
    await b.published[0]!.delegate()
    expect(b.published).toHaveLength(0)
    await fiber.dispose()
  } finally { await b.ctx.fiber.dispose() }
})

/** What the stub host answers for a session that stopped with open work. */
const SUGGESTION = { text: '继续推进当前任务，待办清单里还有 2 项未完成：', basis: 'conversation', source: 'template' } as const

/** A second session, to prove a placeholder entry answers for its own session only. */
const OTHER = 'session-2' as SessionId

type Mounted = Awaited<ReturnType<typeof fixture>>

/** Show the stub session in the main view, let it run, stop it, and wait out the settle time. */
async function stopViewedSession(b: Mounted): Promise<void> {
  b.sessions.rows.set({ [SESSION]: { id: SESSION, retainedBy: { mainView: 1 } } })
  b.sessions.view.set({ running: true, subagent: null })
  b.sessions.view.set({ running: false, subagent: null })
  await vi.advanceTimersByTimeAsync(1_000)
}

/** Mount over the fixture with the trigger's timers under test control, and dispose afterwards. */
async function withTrigger(remoteExtra: Record<string, unknown>, body: (b: Mounted) => Promise<void>): Promise<void> {
  const b = await fixture(undefined, undefined, true, remoteExtra)
  vi.useFakeTimers()
  try {
    await b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await body(b)
  } finally {
    vi.useRealTimers()
    await b.ctx.fiber.dispose()
  }
}

const offeredSuggestions = (b: Mounted): SuggestionSnapshot => actionsOf(b.ctx).hooks.suggestion.getSnapshot()

/** Placeholder entries alive for waiting suggestions: one prediction line per session that has one. */
const placeholderEntries = (b: Mounted) => b.ctx.slots.entries('conversation.input.placeholder')
  .filter(entry => entry.component === SuggestionPlaceholder)

/** What each live placeholder entry elects for one session: its id when the entry answers for it, null when it passes. */
const elects = (b: Mounted, sessionId: SessionId): unknown[] =>
  placeholderEntries(b).map(entry => (entry.select as (owner: { sessionId: SessionId }) => unknown)({ sessionId }))

it('suggests the next step: asks the host once the viewed session stops, and parks the prediction in the empty composer', async () => {
  const suggest = vi.fn(async () => ({ ok: true as const, value: SUGGESTION }))
  await withTrigger({ suggest }, async (b) => {
    await stopViewedSession(b)

    expect(suggest).toHaveBeenCalledExactlyOnceWith({ sessionId: SESSION, language: expect.stringMatching(/^English /) }, expect.any(AbortSignal))
    expect(offeredSuggestions(b)[SESSION]).toEqual(SUGGESTION)
    // The prediction is the composer's placeholder; the draft stays the user's to write.
    expect(elects(b, SESSION)).toEqual([SESSION])
    expect(elects(b, OTHER)).toEqual([null])
    expect(b.sessions.composer.getSnapshot().draft).toBe('')
  })
})

it('suggests the next step: registers nothing when the host answers with silence', async () => {
  const suggest = vi.fn(async () => ({ ok: true as const, value: { text: '', skipped: true, skipReason: 'goal-armed' } }))
  await withTrigger({ suggest }, async (b) => {
    await stopViewedSession(b)

    expect(suggest).toHaveBeenCalledOnce()
    expect(offeredSuggestions(b)).toEqual({})
    expect(placeholderEntries(b)).toEqual([])
  })
})

it('suggests the next step: never asks for a session that awaits the user or a deployment that switched it off', async () => {
  const suggest = vi.fn(async () => ({ ok: true as const, value: SUGGESTION }))
  await withTrigger({ suggest }, async (b) => {
    b.sessions.pending.set(new Set([SESSION]))
    await stopViewedSession(b)
    expect(suggest).not.toHaveBeenCalled()

    b.sessions.pending.set(new Set())
    b.setSettings({ autoSuggest: false })
    b.sessions.view.set({ running: true, subagent: null })
    await stopViewedSession(b)
    expect(suggest).not.toHaveBeenCalled()

    b.setSettings({ autoSuggest: true })
    b.sessions.view.set({ running: true, subagent: null })
    await stopViewedSession(b)
    expect(suggest).toHaveBeenCalledOnce()
  })
})

it('suggests the next step: leaves a taken composer alone and publishes nothing', async () => {
  const suggest = vi.fn(async () => ({ ok: true as const, value: SUGGESTION }))
  await withTrigger({ suggest }, async (b) => {
    b.sessions.composer.set({ draft: '我自己写下的话', attachmentIds: [] })
    await stopViewedSession(b)

    expect(offeredSuggestions(b)).toEqual({})
    expect(placeholderEntries(b)).toEqual([])
    expect(b.sessions.composer.getSnapshot().draft).toBe('我自己写下的话')

    // An attachment takes the composer as surely as text does.
    b.sessions.composer.set({ draft: '', attachmentIds: ['file-1'] })
    b.sessions.view.set({ running: true, subagent: null })
    await stopViewedSession(b)
    expect(suggest).toHaveBeenCalledTimes(2)
    expect(offeredSuggestions(b)).toEqual({})
    expect(placeholderEntries(b)).toEqual([])
  })
})

it('suggests the next step: forgets the suggestion once the session runs again, and the entry can drop it by hand', async () => {
  const suggest = vi.fn(async () => ({ ok: true as const, value: SUGGESTION }))
  await withTrigger({ suggest }, async (b) => {
    await stopViewedSession(b)
    expect(offeredSuggestions(b)[SESSION]).toEqual(SUGGESTION)
    expect(elects(b, SESSION)).toEqual([SESSION])

    b.sessions.view.set({ running: true, subagent: null })
    expect(offeredSuggestions(b)).toEqual({})
    expect(placeholderEntries(b)).toEqual([])

    await stopViewedSession(b)
    expect(elects(b, SESSION)).toEqual([SESSION])
    actionsOf(b.ctx).clearSuggestion(SESSION)
    expect(offeredSuggestions(b)).toEqual({})
    expect(placeholderEntries(b)).toEqual([])
  })
})

it('suggests the next step: retires the prediction once the user writes into the composer', async () => {
  const suggest = vi.fn(async () => ({ ok: true as const, value: SUGGESTION }))
  await withTrigger({ suggest }, async (b) => {
    await stopViewedSession(b)
    expect(elects(b, SESSION)).toEqual([SESSION])

    b.sessions.composer.set({ draft: '我', attachmentIds: [] })

    expect(offeredSuggestions(b)).toEqual({})
    expect(placeholderEntries(b)).toEqual([])
    expect(b.sessions.composer.getSnapshot().draft).toBe('我')
  })
})

it('suggests the next step: withdraws its placeholder entry and stops asking once the plugin unmounts', async () => {
  const suggest = vi.fn(async () => ({ ok: true as const, value: SUGGESTION }))
  const b = await fixture(undefined, undefined, true, { suggest })
  vi.useFakeTimers()
  try {
    const fiber = b.ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
    await fiber
    await stopViewedSession(b)
    expect(elects(b, SESSION)).toEqual([SESSION])

    await fiber.dispose()
    expect(b.ctx.slots.entries('conversation.input.placeholder')).toHaveLength(0)

    await stopViewedSession(b)
    expect(suggest).toHaveBeenCalledOnce()
  } finally {
    vi.useRealTimers()
    await b.ctx.fiber.dispose()
  }
})

/** A model-written suggestion, as the host reports it after an llm round. */
const WRITTEN = { text: '先把登录接口的验证码校验补完，再跑一遍登录相关的测试。', basis: 'conversation', source: 'llm' } as const

it('suggests the next step: swaps a model-written suggestion for another while it still waits', async () => {
  const answers = [WRITTEN, { ...WRITTEN, text: '换个方向：先补集成测试，再回头写校验。' }]
  const suggest = vi.fn(async () => ({ ok: true as const, value: answers.shift() ?? answers[0] }))
  await withTrigger({ suggest }, async (b) => {
    await stopViewedSession(b)
    expect(offeredSuggestions(b)[SESSION]).toEqual(WRITTEN)

    await actionsOf(b.ctx).regenerateSuggestion(SESSION)

    expect(suggest).toHaveBeenLastCalledWith(
      { sessionId: SESSION, regenerate: true, language: expect.stringMatching(/^English /) }, expect.any(AbortSignal),
    )
    expect(offeredSuggestions(b)[SESSION]).toMatchObject({ text: '换个方向：先补集成测试，再回头写校验。', source: 'llm' })
    // The replacement waits in the same placeholder entry; the draft is still untouched.
    expect(elects(b, SESSION)).toEqual([SESSION])
    expect(b.sessions.composer.getSnapshot().draft).toBe('')
  })
})

it('suggests the next step: asks for nothing once the user has written over the waiting suggestion', async () => {
  const suggest = vi.fn(async () => ({ ok: true as const, value: WRITTEN }))
  await withTrigger({ suggest }, async (b) => {
    await stopViewedSession(b)
    b.sessions.composer.set({ draft: '我自己改过的话', attachmentIds: [] })

    await actionsOf(b.ctx).regenerateSuggestion(SESSION)

    expect(suggest).toHaveBeenCalledOnce()
    expect(offeredSuggestions(b)).toEqual({})
    expect(placeholderEntries(b)).toEqual([])
    expect(b.sessions.composer.getSnapshot().draft).toBe('我自己改过的话')
  })
})

it('suggests the next step: keeps the waiting suggestion when the host withholds another', async () => {
  const answers: unknown[] = [WRITTEN, { text: '', skipped: true, skipReason: 'repeated' }]
  const suggest = vi.fn(async () => ({ ok: true as const, value: answers.shift() }))
  await withTrigger({ suggest }, async (b) => {
    await stopViewedSession(b)

    await actionsOf(b.ctx).regenerateSuggestion(SESSION)

    expect(offeredSuggestions(b)[SESSION]).toMatchObject({ text: WRITTEN.text })
    expect(elects(b, SESSION)).toEqual([SESSION])
    expect(b.sessions.composer.getSnapshot().draft).toBe('')
  })
})
