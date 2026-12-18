/**
 * Next-step suggestion: the per-session state the composer entry shows, and
 * the idle trigger that asks the host for a suggestion and fills the empty
 * composer with it.
 * @module @yimiliya/dsh-client-ui-prompt-optimizer/client
 */

import { createSnapshotStore, type ObservableSnapshot, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PromptSuggestBasis, PromptSuggestResult, PromptSuggestSource } from '@yimiliya/dsh-prompt-optimizer/types'

/** One suggestion sitting untouched in a session's composer. */
export interface SuggestionState {
  /** Complete prompt text the composer holds. */
  readonly text: string
  /** Session state the suggestion continues. */
  readonly basis: PromptSuggestBasis
  /** How the text was produced. */
  readonly source: PromptSuggestSource
}

/** One suggestion per live session, keyed by session id; deep-frozen snapshots, writable drafts. */
export type SuggestionSnapshot = Partial<Record<SessionId, SuggestionState>>

/** What the trigger reads of one viewed session's lifecycle. */
export interface SuggestionSessionView {
  readonly running: boolean
  /** Address of the subagent this session runs as; null for an ordinary session. */
  readonly subagent: unknown
}

/** One viewed session as the trigger follows it. */
export interface SuggestionTarget {
  readonly sessionId: SessionId
  readonly session: ObservableSnapshot<SuggestionSessionView>
}

/** Everything the trigger does besides following the session; the mount binds each member to a client service. */
export interface SuggestionTriggerDeps {
  /** The viewed session; undefined while no session is viewed. */
  readonly viewed: () => SuggestionTarget | undefined
  /** Observe which session is viewed.
   * @param listener - called after the viewed session may have changed.
   * @returns the disposer. */
  readonly subscribeViewed: (listener: () => void) => () => void
  /** Whether the session awaits the user's own answer or approval.
   * @param sessionId - session to inspect. */
  readonly awaitsUser: (sessionId: SessionId) => boolean
  /** Whether the deployment lets suggestions be offered at all. */
  readonly enabled: () => boolean
  /** Ask the host what the session deserves.
   * @param sessionId - session that stopped.
   * @param signal - cancelled when the request is superseded. */
  readonly request: (sessionId: SessionId, signal: AbortSignal) => Promise<PromptSuggestResult>
  /** Put `text` into the session's composer when it is empty.
   * @param target - viewed session whose composer receives the text.
   * @param text - complete suggestion.
   * @returns whether the composer adopted the text. */
  readonly fill: (target: SuggestionTarget, text: string) => boolean
  /** Publish one suggestion for the composer entry.
   * @param sessionId - session whose composer holds the text.
   * @param state - the offered suggestion. */
  readonly offered: (sessionId: SessionId, state: SuggestionState) => void
  /** Drop one session's suggestion, because the session runs again.
   * @param sessionId - session whose suggestion is stale. */
  readonly retract: (sessionId: SessionId) => void
  /** Report one failed request; suggestions are best-effort and never surface as errors.
   * @param message - diagnostic text. */
  readonly warn: (message: string) => void
  /** How long a session must stay idle before the host is asked; defaults to one second. */
  readonly settleMs?: number
}

/** Default idle settle time: long enough for an armed goal to start its next round and for the user's first keystroke. */
export const SUGGESTION_SETTLE_MS = 1_000

/**
 * Create the suggestion store owned by one mount.
 * @returns the store; mutation belongs to the mount's trigger and actions only.
 */
export function createSuggestionStore(): SnapshotStore<SuggestionSnapshot> {
  return createSnapshotStore<SuggestionSnapshot>({})
}

/**
 * Follow the viewed session and, each time it stops running, ask the host
 * for its next-step prompt once the stop has settled; an accepted suggestion
 * fills the empty composer and is published to the composer entry. A session
 * that is idle when it comes into view gets nothing — only a stop the trigger
 * witnessed counts, so opening an old session never puts words in the box.
 * @param deps - the viewed session and everything the trigger does with it.
 * @returns the disposer releasing every subscription, timer, and request.
 */
export function createSuggestionTrigger(deps: SuggestionTriggerDeps): () => void {
  const settleMs = deps.settleMs ?? SUGGESTION_SETTLE_MS
  let target: SuggestionTarget | undefined
  let release: () => void = () => {}
  let wasRunning = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let inFlight: AbortController | undefined

  const cancelTimer = (): void => {
    if (timer === undefined) return
    clearTimeout(timer)
    timer = undefined
  }

  /** Abandon whatever was under way for the current stop. */
  const reset = (): void => {
    cancelTimer()
    inFlight?.abort(new Error('the suggestion request was superseded'))
    inFlight = undefined
  }

  const request = async (stopped: SuggestionTarget): Promise<void> => {
    if (deps.viewed() !== stopped) return
    const view = stopped.session.getSnapshot()
    if (view.running || view.subagent !== null) return
    if (deps.awaitsUser(stopped.sessionId) || !deps.enabled()) return
    const controller = new AbortController()
    reset()
    inFlight = controller
    let result: PromptSuggestResult
    try {
      result = await deps.request(stopped.sessionId, controller.signal)
    } catch (failure) {
      if (!controller.signal.aborted) {
        deps.warn(`prompt optimizer: requesting a suggestion failed: ${failure instanceof Error ? failure.message : String(failure)}`)
      }
      return
    }
    if (controller.signal.aborted || inFlight !== controller) return
    inFlight = undefined
    if (result.skipped === true || result.text.trim() === '') return
    // The wire type makes these optional only so a skip can omit them.
    if (result.basis === undefined || result.source === undefined) return
    if (deps.viewed() !== stopped || stopped.session.getSnapshot().running) return
    let adopted = false
    try {
      adopted = deps.fill(stopped, result.text)
    } catch (failure) {
      deps.warn(`prompt optimizer: filling the composer with a suggestion failed: ${failure instanceof Error ? failure.message : String(failure)}`)
      return
    }
    if (adopted) {
      deps.offered(stopped.sessionId, { text: result.text, basis: result.basis, source: result.source })
    }
  }

  const schedule = (stopped: SuggestionTarget): void => {
    cancelTimer()
    timer = setTimeout(() => {
      timer = undefined
      void request(stopped)
    }, settleMs)
  }

  const follow = (): void => {
    const next = deps.viewed()
    if (next === target) return
    reset()
    release()
    target = next
    wasRunning = next?.session.getSnapshot().running ?? false
    if (next === undefined) {
      release = () => {}
      return
    }
    release = next.session.subscribe(() => {
      const running = next.session.getSnapshot().running
      if (running) {
        if (wasRunning) return
        wasRunning = true
        reset()
        deps.retract(next.sessionId)
        return
      }
      if (!wasRunning) return
      wasRunning = false
      schedule(next)
    })
  }

  const unsubscribe = deps.subscribeViewed(follow)
  follow()
  return () => {
    unsubscribe()
    reset()
    release()
  }
}
