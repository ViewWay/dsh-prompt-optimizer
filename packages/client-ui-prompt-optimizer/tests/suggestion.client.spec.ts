/** The idle trigger — when it asks the host, what it skips, and what it leaves alone — and the prediction line it feeds. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PromptSuggestResult } from '@yimiliya/dsh-prompt-optimizer/types'
import { en, type PromptOptimizerKey } from '../src/client/locales.ts'
import { SuggestionPlaceholder, type SuggestionPlaceholderProps } from '../src/client/SuggestionPlaceholder.tsx'
import {
  createSuggestionTrigger,
  type SuggestionSessionView,
  type SuggestionSnapshot,
  type SuggestionState,
  type SuggestionTarget,
  type SuggestionTriggerDeps,
} from '../src/client/suggestion.ts'

const SESSION = 'session-1' as SessionId
const OFFERED: PromptSuggestResult = { text: '继续推进当前任务', basis: 'conversation', source: 'template' }
const SILENT: PromptSuggestResult = { text: '', skipped: true, skipReason: 'nothing-unfinished' }
const WAITING: SuggestionState = { text: OFFERED.text, basis: 'conversation', source: 'template' }

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
})

/** Tiny observable standing in for a session's lifecycle snapshot. */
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

/** One stub session whose lifecycle the test flips by hand; it starts running. */
function stubSession(id: SessionId): SuggestionTarget & { readonly view: ReturnType<typeof observable<SuggestionSessionView>> } {
  const view = observable<SuggestionSessionView>({ running: true, subagent: null })
  return { sessionId: id, session: view, view }
}

/** Knobs and records the trigger's dependencies expose. */
function harness(running = true) {
  const first = stubSession(SESSION)
  first.view.set({ running, subagent: null })
  let viewed: SuggestionTarget | undefined = first
  const viewListeners = new Set<() => void>()
  const state = {
    awaitsUser: false,
    enabled: true,
    vacant: true,
    offered: new Map<SessionId, SuggestionState>(),
    retracted: [] as SessionId[],
    warnings: [] as string[],
    vacancies: [] as SuggestionTarget[],
  }
  const request = vi.fn(async (): Promise<PromptSuggestResult> => OFFERED)
  const deps: SuggestionTriggerDeps = {
    viewed: () => viewed,
    subscribeViewed: (listener) => { viewListeners.add(listener); return () => { viewListeners.delete(listener) } },
    awaitsUser: () => state.awaitsUser,
    enabled: () => state.enabled,
    request,
    vacant: (target) => { state.vacancies.push(target); return state.vacant },
    offered: (id, suggestion) => { state.offered.set(id, suggestion) },
    retract: (id) => { state.retracted.push(id) },
    warn: (message) => { state.warnings.push(message) },
  }
  const dispose = createSuggestionTrigger(deps)
  return {
    state, request, dispose, first,
    view: (next: SuggestionTarget | undefined): void => {
      viewed = next
      for (const listener of viewListeners) listener()
    },
  }
}

type StubSession = ReturnType<typeof stubSession>
const stop = (target: StubSession): void => { target.view.set({ running: false, subagent: null }) }
const start = (target: StubSession): void => { target.view.set({ running: true, subagent: null }) }

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** Let the settle time pass and every promise the trigger queued settle. */
async function settle(): Promise<void> { await vi.advanceTimersByTimeAsync(1_000) }

describe('createSuggestionTrigger', () => {
  it('asks once the viewed session has stayed idle for the settle time, then publishes for its still-empty composer', async () => {
    const h = harness()
    stop(h.first)
    await vi.advanceTimersByTimeAsync(999)
    expect(h.request).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)

    expect(h.request).toHaveBeenCalledExactlyOnceWith(SESSION, expect.any(AbortSignal))
    expect(h.state.vacancies).toEqual([h.first])
    expect(h.state.offered.get(SESSION)).toEqual({ text: OFFERED.text, basis: 'conversation', source: 'template' })
    h.dispose()
  })

  it('leaves alone a session that was already idle when it came into view', async () => {
    const h = harness(false)
    await settle()
    expect(h.request).not.toHaveBeenCalled()
    h.dispose()
  })

  it('does not ask when the session starts running again before the settle time', async () => {
    const h = harness()
    stop(h.first)
    await vi.advanceTimersByTimeAsync(500)
    start(h.first)
    await settle()
    expect(h.request).not.toHaveBeenCalled()
    h.dispose()
  })

  it('asks once per witnessed stop, however many idle events follow', async () => {
    const h = harness()
    stop(h.first)
    stop(h.first)
    await settle()
    expect(h.request).toHaveBeenCalledOnce()

    start(h.first)
    await settle()
    stop(h.first)
    await settle()
    expect(h.request).toHaveBeenCalledTimes(2)
    h.dispose()
  })

  it('abandons the request and retracts when the session runs again', async () => {
    const h = harness()
    let resolve!: (value: PromptSuggestResult) => void
    h.request.mockImplementationOnce(() => new Promise<PromptSuggestResult>((res) => { resolve = res }))
    stop(h.first)
    await settle()
    expect(h.request).toHaveBeenCalledOnce()

    start(h.first)
    resolve(OFFERED)
    await settle()

    expect(h.request.mock.calls[0]?.[1].aborted).toBe(true)
    expect(h.state.vacancies).toEqual([])
    expect(h.state.retracted).toEqual([SESSION])
    h.dispose()
  })

  it('skips subagent sessions, sessions awaiting the user, and switched-off deployments', async () => {
    const subagent = harness()
    subagent.first.view.set({ running: false, subagent: { address: 'child' } })
    await settle()
    expect(subagent.request).not.toHaveBeenCalled()
    subagent.dispose()

    for (const switchOff of [(h: ReturnType<typeof harness>) => { h.state.awaitsUser = true }, (h: ReturnType<typeof harness>) => { h.state.enabled = false }]) {
      const h = harness()
      switchOff(h)
      stop(h.first)
      await settle()
      expect(h.request).not.toHaveBeenCalled()
      h.dispose()
    }
  })

  it('publishes nothing when the host stays silent or the composer is taken', async () => {
    const silent = harness()
    silent.request.mockResolvedValue(SILENT)
    stop(silent.first)
    await settle()
    expect(silent.state.vacancies).toEqual([])
    expect(silent.state.offered.size).toBe(0)
    silent.dispose()

    const taken = harness()
    taken.state.vacant = false
    stop(taken.first)
    await settle()
    expect(taken.state.vacancies).toEqual([taken.first])
    expect(taken.state.offered.size).toBe(0)
    taken.dispose()
  })

  it('publishes nothing when the user writes into the composer while the host is writing', async () => {
    const h = harness()
    let resolve!: (value: PromptSuggestResult) => void
    h.request.mockImplementationOnce(() => new Promise<PromptSuggestResult>((res) => { resolve = res }))
    stop(h.first)
    await settle()

    h.state.vacant = false
    resolve(OFFERED)
    await settle()

    expect(h.state.offered.size).toBe(0)
    h.dispose()
  })

  it('drops a suggestion that arrives after the view moved on to another session', async () => {
    const h = harness()
    let resolve!: (value: PromptSuggestResult) => void
    h.request.mockImplementationOnce(() => new Promise<PromptSuggestResult>((res) => { resolve = res }))
    stop(h.first)
    await settle()
    const other = stubSession('session-2' as SessionId)
    h.view(other)

    resolve(OFFERED)
    await settle()

    expect(h.state.vacancies).toEqual([])
    expect(h.state.offered.size).toBe(0)
    h.dispose()
  })

  it('follows the viewed session: a stop of the newly viewed session is the one that counts', async () => {
    const h = harness()
    const other = stubSession('session-2' as SessionId)
    h.view(other)
    stop(h.first)
    await settle()
    expect(h.request).not.toHaveBeenCalled()

    stop(other)
    await settle()
    expect(h.request).toHaveBeenCalledExactlyOnceWith('session-2' as SessionId, expect.any(AbortSignal))
    h.dispose()
  })

  it('reports a failed request, publishes nothing, and asks again on the next stop', async () => {
    const h = harness()
    h.request.mockRejectedValueOnce(new Error('gateway closed'))
    stop(h.first)
    await settle()
    expect(h.state.warnings).toEqual(['prompt optimizer: requesting a suggestion failed: gateway closed'])
    expect(h.state.offered.size).toBe(0)

    start(h.first)
    stop(h.first)
    await settle()
    expect(h.request).toHaveBeenCalledTimes(2)
    expect(h.state.offered.size).toBe(1)
    h.dispose()
  })

  it('stops following the viewed session once disposed', async () => {
    const h = harness()
    h.dispose()
    stop(h.first)
    await settle()
    expect(h.request).not.toHaveBeenCalled()
  })
})

/** Props of the prediction line over one suggestion snapshot, with the composer verbs it calls recorded. */
function placeholderProps(snapshot: SuggestionSnapshot): {
  props: SuggestionPlaceholderProps
  setDraft: ReturnType<typeof vi.fn>
  clearSuggestion: ReturnType<typeof vi.fn>
} {
  const setDraft = vi.fn<(text: string) => void>()
  const clearSuggestion = vi.fn<(sessionId: SessionId) => void>()
  const props: SuggestionPlaceholderProps = {
    sessionId: SESSION,
    inputActions: { setDraft } as unknown as SuggestionPlaceholderProps['inputActions'],
    clearSuggestion,
    useSuggestion: selector => selector(snapshot),
    t: (key: PromptOptimizerKey) => en[key],
  }
  return { props, setDraft, clearSuggestion }
}

/** Two composer cards as the harness lays them out: the prediction line inside the first, an editable surface and a toolbar control in each. */
function composerWithPrediction(props: SuggestionPlaceholderProps): {
  readonly editor: HTMLElement
  readonly otherEditor: HTMLElement
  readonly button: HTMLElement
  readonly rerender: (next: SuggestionPlaceholderProps) => void
} {
  const page = document.createElement('div')
  page.innerHTML = '<div data-composer-card><span data-testid="seat"></span><button type="button">control</button><div data-testid="editor" contenteditable="true"></div></div>'
    + '<div data-composer-card><div data-testid="other-editor" contenteditable="true"></div></div>'
  document.body.append(page)
  const seat = page.querySelector('[data-testid="seat"]') as HTMLElement
  const view = render(createElement(SuggestionPlaceholder, props), { container: seat })
  return {
    editor: page.querySelector('[data-testid="editor"]') as HTMLElement,
    otherEditor: page.querySelector('[data-testid="other-editor"]') as HTMLElement,
    button: page.querySelector('button') as HTMLElement,
    rerender: next => { view.rerender(createElement(SuggestionPlaceholder, next)) },
  }
}

describe('SuggestionPlaceholder', () => {
  it('shows the waiting suggestion after the hint that names how it is accepted', () => {
    const { props } = placeholderProps({ [SESSION]: WAITING })
    render(createElement(SuggestionPlaceholder, props))

    const line = screen.getByTestId('suggestion-prediction')
    expect(line.textContent).toBe(`${en.suggestionAcceptHint}${WAITING.text}`)
    expect(line.firstElementChild?.textContent).toBe(en.suggestionAcceptHint)
  })

  it('renders nothing while no suggestion waits', () => {
    const { props } = placeholderProps({})
    render(createElement(SuggestionPlaceholder, props))
    expect(screen.queryByTestId('suggestion-prediction')).toBeNull()
  })

  it('turns a plain Tab typed in the composer into the draft and retires the suggestion', () => {
    const { props, setDraft, clearSuggestion } = placeholderProps({ [SESSION]: WAITING })
    const { editor } = composerWithPrediction(props)

    const dispatched = fireEvent.keyDown(editor, { key: 'Tab' })

    expect(dispatched).toBe(false)
    expect(clearSuggestion).toHaveBeenCalledExactlyOnceWith(SESSION)
    expect(setDraft).toHaveBeenCalledExactlyOnceWith(WAITING.text)
  })

  it('leaves a modified Tab, a Tab elsewhere, a Tab during composition, and other keys alone', () => {
    const { props, setDraft, clearSuggestion } = placeholderProps({ [SESSION]: WAITING })
    const { editor, otherEditor, button } = composerWithPrediction(props)

    for (const event of [{ key: 'Tab', shiftKey: true }, { key: 'Tab', ctrlKey: true }, { key: 'Tab', altKey: true }, { key: 'Tab', metaKey: true }, { key: 'Tab', isComposing: true }, { key: 'Enter' }]) {
      expect(fireEvent.keyDown(editor, event)).toBe(true)
    }
    expect(fireEvent.keyDown(otherEditor, { key: 'Tab' })).toBe(true)
    expect(fireEvent.keyDown(button, { key: 'Tab' })).toBe(true)

    expect(setDraft).not.toHaveBeenCalled()
    expect(clearSuggestion).not.toHaveBeenCalled()
  })

  it('stops listening once the suggestion is gone', () => {
    const waiting = placeholderProps({ [SESSION]: WAITING })
    const { editor, rerender } = composerWithPrediction(waiting.props)

    rerender(placeholderProps({}).props)
    expect(screen.queryByTestId('suggestion-prediction')).toBeNull()

    expect(fireEvent.keyDown(editor, { key: 'Tab' })).toBe(true)
    expect(waiting.setDraft).not.toHaveBeenCalled()
  })
})
