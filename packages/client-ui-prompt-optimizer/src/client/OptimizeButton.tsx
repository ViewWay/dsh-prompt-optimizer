/** Compact composer trigger: starts one optimization round for the draft. */
import { useEffect, useMemo, useState } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Button, IconArchiveOutlineMedium, IconCheckOutlineMedium, IconChecklistOutlineMedium, IconCloseOutlineMedium, IconQuestionOutlineMedium, IconRefreshOutlineMedium, IconSparkleMedium, IconThinkOutlineMedium, ShortcutKeys, StateDot, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  PromptRoleRecommendation,
  PromptRoleSummary,
} from '@yimiliya/dsh-prompt-optimizer/types'
import type { OptimizationSnapshot, QueueItemId } from './optimization.ts'
import type { SuggestionSnapshot } from './suggestion.ts'
import css from './OptimizeButton.module.css'

/** One queued message the trigger can optimize in place. */
export interface QueueItemPreview {
  readonly id: QueueItemId
  readonly text: string
}

/** Longest waiting suggestion the hover preview quotes in full. */
const PREVIEW_MAX_CHARS = 500

/**
 * The hover preview of a waiting suggestion: the composer shows one line of
 * it, so the tag quotes its head when it runs long.
 * @param text - complete suggestion.
 * @returns the text, or its head followed by an ellipsis.
 */
function previewOf(text: string): string {
  return text.length > PREVIEW_MAX_CHARS ? `${text.slice(0, PREVIEW_MAX_CHARS)}…` : text
}

/**
 * Project one pending queue onto id-plus-text previews: only messages whose
 * content is entirely text blocks are offered, so an image queue item never
 * reaches the optimizer.
 */
export function queuePreviews(queue: readonly {
  readonly id: QueueItemId
  readonly content: readonly { readonly type: string }[]
}[]): readonly QueueItemPreview[] {
  return queue.flatMap((message) => {
    const texts = message.content
      .filter((block): block is { type: 'text'; text: string } => block.type === 'text')
      .map(block => block.text)
    const text = texts.join('\n').trim()
    return message.content.every(block => block.type === 'text') && text !== ''
      ? [{ id: message.id, text }]
      : []
  })
}

/** Host verbs injected by the mount: round lifecycle over the Remote. */
export interface OptimizeButtonActions {
  /** Start one round for the current draft; `apply` replaces the draft on acceptance.
   * @param sessionId - Session owning the draft.
   * @param text - complete current draft text.
   * @param apply - draft replacement registered by this triggering entry.
   * @param role - optional role slug styling the round.
   */
  start: (sessionId: SessionId, text: string, apply: (text: string) => void, role?: string) => void
  /** Rewrite one pending queue item in place through the conversation service.
   * @param sessionId - Session owning the pending item.
   * @param itemId - pending inbox occurrence identity.
   * @param text - complete queued message text.
   * @param role - optional role slug styling the round.
   */
  startQueued: (sessionId: SessionId, itemId: QueueItemId, text: string, role?: string) => void
  /** Interview the user about the current draft before rewriting it; `apply` replaces the draft on acceptance.
   * @param sessionId - Session owning the draft.
   * @param text - complete current draft text.
   * @param apply - draft replacement registered by this triggering entry.
   * @param role - optional role slug styling the eventual round.
   */
  startInterview: (sessionId: SessionId, text: string, apply: (text: string) => void, role?: string) => void
  /** Interview the user about one pending queue item before rewriting it in place.
   * @param sessionId - Session owning the pending item.
   * @param itemId - pending inbox occurrence identity.
   * @param text - complete queued message text.
   * @param role - optional role slug styling the eventual round.
   */
  startInterviewQueued: (sessionId: SessionId, itemId: QueueItemId, text: string, role?: string) => void
  /** Run the acceptance-first interview on the current draft: the first question pins the definition of done.
   * @param sessionId - Session owning the draft.
   * @param text - complete current draft text.
   * @param apply - draft replacement registered by this triggering entry.
   */
  startGoalInterview: (sessionId: SessionId, text: string, apply: (text: string) => void) => void
  /** Run the acceptance-first interview on one pending queue item.
   * @param sessionId - Session owning the pending item.
   * @param itemId - pending inbox occurrence identity.
   * @param text - complete queued message text.
   */
  startGoalInterviewQueued: (sessionId: SessionId, itemId: QueueItemId, text: string) => void
  /** List the host's selectable role definitions; a failing or empty listing hides the recommendation chips. */
  loadRoles: () => Promise<readonly PromptRoleSummary[]>
  /** Rank roles for the draft plus pending inbox context; a failing call hides the chips. */
  recommendRoles: (sessionId: SessionId, text: string) => Promise<readonly PromptRoleRecommendation[]>
  /** Open the prompt-library panel; `insert` replaces the composer draft when a stored entry is picked. */
  openLibrary: (sessionId: SessionId, insert: (text: string) => void) => void
  /** Open the deterministic context-checkup panel for the Session. */
  openContext: (sessionId: SessionId) => void
  /** Forget the suggestion waiting in the Session's composer; its prediction line and tag go with it. */
  clearSuggestion: (sessionId: SessionId) => void
  /** Ask the host for another suggestion; it replaces the waiting one only while that one still waits. */
  regenerateSuggestion: (sessionId: SessionId) => Promise<void>
}

/** Inject face shared by the mount: round verbs plus the state hook sources. */
export interface OptimizeButtonInjected extends OptimizeButtonActions {
  hooks: {
    optimization: { getSnapshot(): OptimizationSnapshot; subscribe(listener: () => void): () => void }
    suggestion: { getSnapshot(): SuggestionSnapshot; subscribe(listener: () => void): () => void }
  }
}

/** Standard Session props plus the injected round verbs. */
export type OptimizeButtonProps =
  Pick<PropsRuntime<'conversation.input.right'>, 'sessionId' | 'useInput' | 'inputActions'>
  & PropsLocale<'prompt-optimizer'> & InjectFace<OptimizeButtonInjected>

/** Render the toolbar trigger; the preview panel owns everything after the click. */
export function OptimizeButton(
  { sessionId, useInput, inputActions, start, startQueued, startInterview, startInterviewQueued, startGoalInterview, startGoalInterviewQueued, loadRoles, recommendRoles, openLibrary, openContext, clearSuggestion, regenerateSuggestion, useOptimization, useSuggestion, t }: OptimizeButtonProps,
) {
  const draft = useInput(input => input.draft)
  const rawQueue = useInput(input => input.queue)
  const queued = useMemo(() => queuePreviews(rawQueue), [rawQueue])
  const busy = useOptimization(snapshot => snapshot[sessionId]?.phase === 'running')
  const suggestion = useSuggestion(snapshot => snapshot[sessionId])
  // The tag follows a waiting prediction; once Tab or the tag accepts it, the draft is the user's own.
  const suggested = suggestion !== undefined
  const [regenerating, setRegenerating] = useState(false)
  const [roles, setRoles] = useState<readonly PromptRoleSummary[]>([])
  const [recommendations, setRecommendations] = useState<readonly PromptRoleRecommendation[]>([])
  useEffect(() => {
    let alive = true
    // A failing roles listing keeps the generic optimizer; the chips stay hidden.
    void loadRoles().then(
      (summaries) => { if (alive) setRoles(summaries) },
      (error: unknown) => { void error; if (alive) setRoles([]) },
    )
    return () => { alive = false }
  }, [loadRoles])
  const firstQueued = queued[0]
  const contextText = draft.trim() === '' && firstQueued !== undefined ? firstQueued.text : draft
  useEffect(() => {
    if (roles.length === 0 || contextText.trim() === '' || suggested) {
      setRecommendations([])
      return
    }
    let alive = true
    // A failing recommendation keeps the plain trigger; the chips stay hidden.
    void recommendRoles(sessionId, contextText).then(
      (ranked) => { if (alive) setRecommendations(ranked) },
      (error: unknown) => { void error; if (alive) setRecommendations([]) },
    )
    return () => { alive = false }
  }, [roles.length, contextText, recommendRoles, sessionId, suggested])
  const draftReady = draft.trim() !== ''
  const queueReady = !draftReady && queued.length > 0
  const disabled = busy || (!draftReady && !queueReady)

  const startWith = (role?: string): void => {
    if (disabled) return
    if (draftReady) {
      start(sessionId, draft, (text) => { inputActions.setDraft(text) }, role)
      return
    }
    const item = queued[0]
    if (item !== undefined) startQueued(sessionId, item.id, item.text, role)
  }

  const interviewWith = (): void => {
    if (disabled) return
    if (draftReady) {
      startInterview(sessionId, draft, (text) => { inputActions.setDraft(text) })
      return
    }
    const item = queued[0]
    if (item !== undefined) startInterviewQueued(sessionId, item.id, item.text)
  }

  const goalInterviewWith = (): void => {
    if (disabled) return
    if (draftReady) {
      startGoalInterview(sessionId, draft, (text) => { inputActions.setDraft(text) })
      return
    }
    const item = queued[0]
    if (item !== undefined) startGoalInterviewQueued(sessionId, item.id, item.text)
  }

  const renew = (): void => {
    setRegenerating(true)
    void regenerateSuggestion(sessionId).then(
      () => { setRegenerating(false) },
      (error: unknown) => { void error; setRegenerating(false) },
    )
  }

  return (
    <Tooltip label={t(busy ? 'optimizing' : draftReady || queueReady ? 'optimize' : 'optimizeDisabled')} side="top" portal>
      <span className={css.triggerAnchor}>
        {suggested && (
          <span className={css.suggestion} data-testid="suggestion-badge">
            <Tooltip label={previewOf(suggestion.text)} side="top" maxWidth={360} portal>
              <button
                type="button" className={css.suggestionAccept} aria-label={t('suggestionAccept')} data-testid="accept-suggestion"
                onClick={() => { clearSuggestion(sessionId); inputActions.setDraft(suggestion.text) }}
              >
                <IconSparkleMedium size={14} />
                <span>{t('suggestionBadge')}</span>
                <ShortcutKeys keys={['Tab']} />
              </button>
            </Tooltip>
            {/* Only a model-written suggestion has another wording to offer. */}
            {suggestion.source === 'llm' && (
              <button
                type="button" className={css.suggestionClear} aria-label={t('suggestionRegenerate')} data-testid="regenerate-suggestion"
                disabled={regenerating} onClick={renew}
              >
                {regenerating ? <StateDot state="ongoing" /> : <IconRefreshOutlineMedium size={14} />}
              </button>
            )}
            <button
              type="button" className={css.suggestionClear} aria-label={t('suggestionClear')} data-testid="clear-suggestion"
              onClick={() => { clearSuggestion(sessionId) }}
            >
              <IconCloseOutlineMedium size={14} />
            </button>
          </span>
        )}
        {recommendations.length > 0 && !busy && !suggested && (
          <span className={css.recommendRow}>
            {recommendations.map(recommendation => (
              <button
                key={recommendation.id} type="button" className={css.recommendChip}
                aria-label={t('recommendRole', { name: recommendation.name })}
                onClick={() => { startWith(recommendation.id) }}
              >
                {recommendation.name}
              </button>
            ))}
          </span>
        )}
        <Tooltip label={t('contextOpen')} side="top" portal>
          <Button
            className={css.trigger} size="sm" aria-label={t('contextOpen')} data-testid="open-context"
            onClick={() => { openContext(sessionId) }}
          >
            <IconCheckOutlineMedium size={20} />
          </Button>
        </Tooltip>
        <Tooltip label={t('libraryOpen')} side="top" portal>
          <Button
            className={css.trigger} size="sm" aria-label={t('libraryOpen')} data-testid="open-library"
            onClick={() => { openLibrary(sessionId, text => { inputActions.setDraft(text) }) }}
          >
            <IconArchiveOutlineMedium size={20} />
          </Button>
        </Tooltip>
        <Tooltip label={t('interview')} side="top" portal>
          <Button
            className={css.trigger} size="sm" disabled={disabled} aria-label={t('interview')} data-testid="start-interview"
            onClick={() => { interviewWith() }}
          >
            <IconQuestionOutlineMedium size={20} />
          </Button>
        </Tooltip>
        <Tooltip label={t('goalInterview')} side="top" portal>
          <Button
            className={css.trigger} size="sm" disabled={disabled} aria-label={t('goalInterview')} data-testid="start-goal-interview"
            onClick={() => { goalInterviewWith() }}
          >
            <IconChecklistOutlineMedium size={20} />
          </Button>
        </Tooltip>
        <Button className={css.trigger} size="sm" disabled={disabled} aria-label={t('optimize')} onClick={() => { startWith() }}>
          {busy ? <StateDot state="ongoing" /> : <IconThinkOutlineMedium size={20} />}
        </Button>
      </span>
    </Tooltip>
  )
}
