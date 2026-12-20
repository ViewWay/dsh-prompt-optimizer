// @vitest-environment jsdom
/** The prediction inside the harness's real composer: its placeholder seat, and Tab on the real editor. */
import { createElement, useSyncExternalStore } from 'react'
import type { ComponentType } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import type { InboxState } from '@deepseek-ai/dsh-agent/types'
import type { SessionListState, SessionSnapshot } from '@deepseek-ai/dsh-api-session-controller/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import {
  allowAllAccess, bindSnapshotSelector, contextMenuHook, conversationSnapshot, makeTranslate, responsiveHooks,
  sessionSnapshot, themeHooks,
} from '@deepseek-ai/dsh-client-test-runtime'
import type { GlobalStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { TypertRemoteContribution } from '@deepseek-ai/dsh-typert-protocol'
import type { SubmitOutcome } from '@deepseek-ai/dsh-client-ui-conversation/src/client/contract/input.ts'
import { createComposerFileIntake } from '@deepseek-ai/dsh-client-ui-conversation/src/client/input/file-intake.ts'
import { SessionInputShell } from '@deepseek-ai/dsh-client-ui-conversation/src/client/input/facade.ts'
import { zh as composerZh } from '@deepseek-ai/dsh-client-ui-conversation/src/client/locales.ts'
import { InputBar, type InputBarProps } from '@deepseek-ai/dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx'
import type { DraftAttachmentId } from '@deepseek-ai/dsh-client-ui-conversation/src/client/contract/input.ts'
import { en } from '../src/client/locales.ts'
import { inject, mountPromptOptimizer } from '../src/client/mount.ts'
import type { OptimizeButtonInjected } from '../src/client/OptimizeButton.tsx'
import { SuggestionPlaceholder } from '../src/client/SuggestionPlaceholder.tsx'

const SESSION = 'session-1' as SessionId
const SCTX = {} as Context
const REMOTE: TypertRemoteContribution = { package: '@yimiliya/dsh-api-prompt-optimizer', descriptors: [] }
const SUGGESTION = { text: '继续推进当前任务，待办清单里还有 2 项未完成：', basis: 'conversation', source: 'template' } as const

// jsdom leaves out what the composer measures: resize notifications, font-loading events, and Range geometry.
class ResizeObserverStub implements ResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, writable: true, value: ResizeObserverStub })
Object.defineProperty(document, 'fonts', { configurable: true, value: new EventTarget() })
Range.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 0 }) as DOMRect

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

/** Tiny observable standing in for the sessions stub's list and lifecycle snapshot. */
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

/** The composer's placeholder chain, dispatched the way the harness renderer does over the live registry. */
function usePlaceholderChain(ctx: Context, face: object): InputBarProps['renderSlotChain'] {
  const key = 'conversation.input.placeholder'
  useSyncExternalStore(
    (listener) => ctx.slots.subscribe(key, listener),
    () => ctx.slots.getVersion(key),
    () => ctx.slots.getVersion(key),
  )
  return (_slot, owner, options) => {
    for (const entry of ctx.slots.entries(key)) {
      const matched = (entry.select as (owner: object) => unknown)(owner)
      if (matched === null) continue
      return createElement(entry.component as ComponentType<Record<string, never>>, { ...owner, matched, ...face } as never)
    }
    return options?.fallback ?? null
  }
}

/** The harness composer over the real input machine, wired to the plugin's live placeholder entries. */
function ComposerBar({ ctx, shell }: { readonly ctx: Context; readonly shell: SessionInputShell }) {
  const entries = ctx.slots.entries('conversation.input.placeholder')
  const injected = entries.find(entry => entry.component === SuggestionPlaceholder)?.inject?.() as OptimizeButtonInjected | undefined
  const renderSlotChain = usePlaceholderChain(ctx, {
    sessionId: SESSION,
    inputActions: shell.actions,
    useInput: bindSnapshotSelector(shell.state),
    t: (key: keyof typeof en) => en[key],
    clearSuggestion: injected?.clearSuggestion,
    useSuggestion: (selector: (snapshot: unknown) => unknown) => selector(injected?.hooks.suggestion.getSnapshot()),
  })
  return createElement(InputBar, composerProps(shell, renderSlotChain))
}

/** Props of the real composer as the harness's own tests hand them over: the real shell behind every input face. */
function composerProps(shell: SessionInputShell, renderSlotChain: InputBarProps['renderSlotChain']): InputBarProps {
  const session = createSnapshotStore<SessionSnapshot>({
    ...sessionSnapshot(SESSION), running: false, subagent: null, removed: false, promptError: null,
  })
  const useResource = (() => ({ status: 'none' as const, value: undefined, failure: undefined })) as GlobalStandardProps['useResource']
  return {
    usePanelInfo: selector => selector({ activePanelId: null }),
    sessionId: SESSION,
    SessionProvider: ({ children }) => children,
    useSession: bindSnapshotSelector(session),
    useConversation: bindSnapshotSelector(createSnapshotStore(conversationSnapshot())),
    useSessionStatus: bindSnapshotSelector(createSnapshotStore(new Map())),
    useSessionRetainInfo: () => undefined,
    useResource,
    useSessions: bindSnapshotSelector(createSnapshotStore<SessionListState>({ ids: [], byId: {}, phase: 'ready', projectionsBySession: {} })),
    useWorkspaces: bindSnapshotSelector(createSnapshotStore({
      items: [], archivedSessionIds: [], pinnedSessionIds: [], state: 'idle', phase: 'ready', error: null,
    })),
    ...allowAllAccess,
    useContextMenu: contextMenuHook(),
    ...responsiveHooks({ mobile: false }), ...themeHooks(),
    useProjection: ((key: string, selector: (value: unknown) => unknown = value => value) =>
      selector(key === 'inbox' ? { 'next-turn': [], 'next-step': [] } : undefined)) as never,
    useInput: bindSnapshotSelector(shell.state),
    inputActions: shell.actions,
    keyboard: shell,
    addFiles: () => null,
    useFileUploads: bindSnapshotSelector(createSnapshotStore<Record<string, never>>({})),
    retryFileUpload: undefined,
    registerFileIntake: createComposerFileIntake(),
    removeAttachment: (id: DraftAttachmentId) => { shell.removeAttachment(id) },
    resolveDraftAttachments: () => [],
    toggleCommandMenu: vi.fn(),
    useBusyEnter: bindSnapshotSelector(createSnapshotStore<'queue' | 'steer'>('queue')),
    retry: vi.fn(),
    useStopShortcut: bindSnapshotSelector(createSnapshotStore<readonly string[]>(['Esc', 'Esc'])),
    useNotices: bindSnapshotSelector(shell.notices),
    useLexicon: bindSnapshotSelector(shell.lexicon),
    useMenuLauncher: bindSnapshotSelector(createSnapshotStore<string | null>(null)),
    stop: vi.fn(),
    t: makeTranslate(composerZh, commonZh),
    renderSlot: (() => null) as never,
    renderSlotChain,
    variant: 'composer',
    occurrence: 'main',
  }
}

/** The plugin mounted over the real composer: its host stubs, the live registry, and the rendered bar. */
async function world(): Promise<{
  readonly ctx: Context
  readonly shell: SessionInputShell
  readonly sink: ReturnType<typeof vi.fn>
  readonly stopSession: () => Promise<void>
  readonly textarea: HTMLElement
  readonly placeholder: () => HTMLElement | null
}> {
  const ctx = new Context()
  class Remote extends Service {
    constructor() { super(ctx, 'remote') }
    async $mount() { return async () => {} }
  }
  new Remote()
  const sink = vi.fn<(...args: unknown[]) => Promise<SubmitOutcome>>(() => Promise.resolve({ kind: 'success' }))
  const shell = new SessionInputShell({
    actx: SCTX,
    defaultSink: sink as never,
    commandAttachments: {
      serialize: () => Promise.resolve([]), release: () => {}, unsupportedNotice: (token: string) => `${token.trim()} attachments-unsupported`,
    },
    inbox: createSnapshotStore<InboxState>({ 'next-turn': [], 'next-step': [] }),
  })
  const rows = observable<Record<string, { readonly id: SessionId; readonly retainedBy: { readonly mainView: number } }>>({})
  const view = observable<{ readonly running: boolean; readonly subagent: null }>({ running: false, subagent: null })
  const bindings = new Map<SessionId, { sessionId: SessionId; session: typeof view }>()
  ctx.provide('uiSession', {
    registerPendingInteraction: () => () => {},
    pendingInteractions: { getSnapshot: () => ({ has: () => false }), subscribe: () => () => {} },
  } as never)
  ctx.provide('remote.promptOptimizer', {
    suggest: vi.fn(async () => ({ ok: true as const, value: SUGGESTION })),
    reportMetric: vi.fn(async () => ({ ok: true as const, value: undefined })),
    listMetrics: vi.fn(async () => ({ ok: true as const, value: {} })),
  } as never)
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
      get: (name: string) => name === 'conversation' ? { input: { for: () => shell } } : undefined,
    }),
  } as never)
  ctx.provide('configForms', {
    get: () => ({
      getSnapshot: () => ({ status: 'loading', value: undefined, base: {}, user: {}, writable: false, revision: 0 }),
      subscribe: () => () => {},
      mutate: async () => false,
    }),
  } as never)
  ctx.provide('locale', new LocaleRuntime(ctx) as never)
  ctx.locale.setLocale('en')
  await ctx.plugin(SlotRegistry)
  ctx.slots.register({ name: 'root', children: {
    'conversation.input.right': { kind: 'list', scope: 'session' },
    'conversation.input.placeholder': { kind: 'chain', scope: 'session', inline: true },
    'conversation.composer': { kind: 'chain', scope: 'session' },
    'plugins.bundle.config': { kind: 'keyed', scope: 'root' },
  } } as never, () => null)
  await ctx.plugin({ inject: [...inject], apply: ctx => mountPromptOptimizer(ctx, REMOTE) })
  const rendered = render(createElement(ComposerBar, { ctx, shell }))
  return {
    ctx, shell, sink,
    textarea: rendered.container.querySelector<HTMLElement>('[data-composer-input]')!,
    placeholder: () => rendered.container.querySelector<HTMLElement>('[data-composer-placeholder]'),
    stopSession: async () => {
      // The session is viewed (`mainView` retention), then runs and stops while the trigger watches.
      rows.set({ [SESSION]: { id: SESSION, retainedBy: { mainView: 1 } } })
      await act(async () => {
        view.set({ running: true, subagent: null })
        view.set({ running: false, subagent: null })
        await vi.advanceTimersByTimeAsync(1_000)
      })
    },
  }
}

/** Whether the registry still holds a prediction entry for the session. */
const predictionEntries = (ctx: Context): unknown[] =>
  ctx.slots.entries('conversation.input.placeholder').filter(entry => entry.component === SuggestionPlaceholder)

describe('the prediction inside the harness composer', () => {
  it('takes the built-in placeholder of the empty editor, and Tab on the real editor turns it into the draft', async () => {
    vi.useFakeTimers()
    const w = await world()
    try {
      // Nothing waits: the editor keeps the harness's own prompt.
      expect(w.placeholder()?.textContent).toBe(composerZh['placeholder.default'])

      await w.stopSession()

      expect(predictionEntries(w.ctx)).toHaveLength(1)
      expect(w.placeholder()?.textContent).toBe(`${en.suggestionAcceptHint}${SUGGESTION.text}`)
      // The placeholder names the textbox, so the hint reaches assistive technology first.
      expect(screen.getByRole('textbox', { name: `${en.suggestionAcceptHint}${SUGGESTION.text}` })).toBe(w.textarea)
      expect(w.shell.state.getSnapshot().draft).toBe('')

      expect(fireEvent.keyDown(w.textarea, { key: 'Tab' })).toBe(false)

      // The whole suggestion is an ordinary draft now; nothing was sent.
      expect(w.shell.state.getSnapshot().draft).toBe(SUGGESTION.text)
      expect(w.placeholder()).toBeNull()
      expect(w.sink).not.toHaveBeenCalled()
      expect(predictionEntries(w.ctx)).toHaveLength(0)
    } finally { cleanup(); await w.ctx.fiber.dispose() }
  })

  it('leaves Shift+Tab to focus traversal and retires the prediction on the first character of the user', async () => {
    vi.useFakeTimers()
    const w = await world()
    try {
      await w.stopSession()
      expect(w.placeholder()?.textContent).toContain(SUGGESTION.text)

      expect(fireEvent.keyDown(w.textarea, { key: 'Tab', shiftKey: true })).toBe(true)
      expect(w.shell.state.getSnapshot().draft).toBe('')

      await act(async () => { w.shell.setDraft('我') })
      expect(w.placeholder()).toBeNull()
      expect(predictionEntries(w.ctx)).toHaveLength(0)

      // The harness prompt is back once the user empties the editor; Tab stays ordinary.
      await act(async () => { w.shell.setDraft('') })
      expect(w.placeholder()?.textContent).toBe(composerZh['placeholder.default'])
      expect(fireEvent.keyDown(w.textarea, { key: 'Tab' })).toBe(true)
      expect(w.shell.state.getSnapshot().draft).toBe('')
    } finally { cleanup(); await w.ctx.fiber.dispose() }
  })
})
