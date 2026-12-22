/** Composer takeover: original/optimized comparison with apply, retry, cancel, runnable checks, library save. */
import { useState } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Button, IconCheckOutlineRegular, IconCloseOutlineRegular, IconRefreshOutlineRegular, StateDot } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ModelTier, PromptClarification, PromptDistillResult, PromptOptimizeDirection, PromptRoleEvolveResult, PromptRoleSummary, PromptVerifyResult } from '@yimiliya/dsh-prompt-optimizer/types'
import type { PromptOptimizationPreview, OptimizationSnapshot } from './optimization.ts'
import type { PromptOptimizerKey } from './locales.ts'
import { usePromptRoles } from './use-prompt-roles.ts'
import { RoleSelector } from './RoleSelector.tsx'
import css from './PreviewPanel.module.css'

/** Every direction a round may be steered toward, chip order. */
const PROMPT_DIRECTIONS: readonly PromptOptimizeDirection[] = ['concise', 'detailed', 'technical', 'structured', 'acceptance']

/** Locale key naming each direction's chip. */
const DIRECTION_LABEL_KEYS: Readonly<Record<PromptOptimizeDirection, PromptOptimizerKey>> = {
  concise: 'directionConcise',
  detailed: 'directionDetailed',
  technical: 'directionTechnical',
  structured: 'directionStructured',
  acceptance: 'directionAcceptance',
}

/** Non-standard target-model tiers worth a badge; `standard` stays unmarked. */
const TIER_LABEL_KEYS: Readonly<Partial<Record<ModelTier, PromptOptimizerKey>>> = {
  reasoning: 'tierReasoning',
  'local-small': 'tierLocalSmall',
}

/** Locale key explaining each stable skip reason. */
const SKIP_ADVICE_KEYS: Readonly<Record<string, PromptOptimizerKey>> = {
  'reasoning-short-clear': 'skipAdviceReasoningShort',
}

/** Host verbs injected by the mount; each takes the Session whose preview is open. */
export interface PreviewPanelActions {
  /** Replace the draft with the accepted result and close the preview. */
  apply: (sessionId: PromptOptimizationPreview['sessionId']) => void
  /** Discard the current result and run another round over the same draft. */
  regenerate: (sessionId: PromptOptimizationPreview['sessionId']) => void
  /** Re-run the same draft through the system-prompt critique loop. */
  regenerateAsSystem: (sessionId: PromptOptimizationPreview['sessionId']) => void
  /** Re-run after overriding a decline: reports the override, then reruns with force. */
  regenerateForced: (sessionId: PromptOptimizationPreview['sessionId']) => void
  /** Re-run the same draft styled as one role; undefined returns to a generic rewrite.
   * @param sessionId - Session whose preview is open.
   * @param role - role slug to style the round with, or undefined for no role.
   */
  regenerateAsRole: (sessionId: PromptOptimizationPreview['sessionId'], role: string | undefined) => void
  /** Re-run the same draft pushing toward one direction; the picked direction stays for later reruns.
   * @param sessionId - Session whose preview is open.
   * @param direction - direction the next rewrite must push toward.
   */
  regenerateWithDirection: (sessionId: PromptOptimizationPreview['sessionId'], direction: PromptOptimizeDirection) => void
  /** Re-run the preview's draft as one N-candidate round with a judge scoring pass; the recommended
   * candidate becomes the result and the scored list sits beside it for comparison.
   * @param sessionId - Session whose preview is open.
   */
  regenerateCandidates: (sessionId: PromptOptimizationPreview['sessionId']) => void
  /** Switch the preview to one candidate of the open candidates round.
   * @param sessionId - Session whose preview is open.
   * @param index - index into the preview's candidate list.
   */
  selectCandidate: (sessionId: PromptOptimizationPreview['sessionId'], index: number) => void
  /** Interview the user about the preview's draft again: fresh questions replace the current result.
   * @param sessionId - Session whose preview is open.
   */
  reInterview: (sessionId: PromptOptimizationPreview['sessionId']) => void
  /** Record one answer for the open interview: a picked option or free text.
   * @param sessionId - Session whose interview is open.
   * @param index - question index within the open interview.
   * @param value - the answer to record.
   */
  answerInterview: (sessionId: PromptOptimizationPreview['sessionId'], index: number, value: string) => void
  /** Optimize the draft now, folding the answered interview questions into the round.
   * @param sessionId - Session whose interview is open.
   */
  submitInterview: (sessionId: PromptOptimizationPreview['sessionId']) => void
  /** Drop the interview and optimize the draft plainly.
   * @param sessionId - Session whose interview is open.
   */
  skipInterview: (sessionId: PromptOptimizationPreview['sessionId']) => void
  /** Abort any in-flight round and close the preview. */
  cancel: (sessionId: PromptOptimizationPreview['sessionId']) => void
  /** List the host's selectable role definitions; a failing or empty listing keeps the read-only role badge. */
  loadRoles: () => Promise<readonly PromptRoleSummary[]>
  /** Execute one substituted check command in the Session workspace. */
  verifyCheck: (sessionId: PromptOptimizationPreview['sessionId'], criterion: string, command: string) => Promise<PromptVerifyResult>
  /** Save the accepted result into the durable prompt library. */
  saveToLibrary: (sessionId: PromptOptimizationPreview['sessionId'], title: string, text: string) => Promise<void>
  /** Rewrite the round's role definition from the round's materials; without confirm it only
   * stages a preview (result.pendingDefinition) and writes nothing, with confirm it commits.
   * @param sessionId - Session whose preview is open.
   * @param role - role slug whose definition the round styled and the rewrite targets.
   * @param draft - complete draft text the round optimized.
   * @param optimized - complete optimized text the round produced.
   * @param confirm - true commits the staged preview; absent requests a preview only.
   */
  evolveRole: (
    sessionId: PromptOptimizationPreview['sessionId'],
    role: string,
    draft: string,
    optimized: string,
    confirm?: boolean,
  ) => Promise<PromptRoleEvolveResult>
  /** Distill the round into a durable agent skill file; without confirm it only stages a preview
   * (result.pendingDefinition) and writes nothing, with confirm it commits.
   * @param sessionId - Session whose preview is open.
   * @param draft - complete draft text the round optimized.
   * @param optimized - complete optimized text the round produced.
   * @param clarifications - interview answers the round carried; they condition the skill.
   * @param evolveOf - kebab-case name of an existing distilled skill this round updates instead of distilling a fresh one.
   * @param confirm - true commits the staged preview; absent requests a preview only.
   */
  distillSkill: (
    sessionId: PromptOptimizationPreview['sessionId'],
    draft: string,
    optimized: string,
    clarifications?: readonly PromptClarification[],
    evolveOf?: string,
    confirm?: boolean,
  ) => Promise<PromptDistillResult>
}

/** Inject face shared by the mount: preview verbs plus the state hook source. */
export interface PreviewPanelInjected extends PreviewPanelActions {
  hooks: { optimization: { getSnapshot(): OptimizationSnapshot; subscribe(listener: () => void): () => void } }
}

/** Composer-chain owner props plus the injected preview verbs. */
export type PreviewPanelProps =
  Pick<PropsRuntime<'conversation.composer'>, 'sessionId'>
  & { matched: PromptOptimizationPreview }
  & PropsLocale<'prompt-optimizer'> & InjectFace<PreviewPanelInjected>

/** `<placeholder>` tokens a check command template may carry. */
const PLACEHOLDER_PATTERN = /<([A-Za-z_][A-Za-z0-9_.-]*)>/g

/** Longest auto-derived library title. */
const TITLE_MAX_CHARS = 30

/**
 * Unique placeholder names a command template declares.
 * @param command - check command template from an acceptance criterion.
 * @returns distinct `<name>` tokens in first-appearance order.
 */
function placeholdersOf(command: string): readonly string[] {
  return [...new Set([...command.matchAll(PLACEHOLDER_PATTERN)]
    .map(match => match[1])
    .filter((name): name is string => name !== undefined))]
}

/**
 * Substitute filled values into a command template; unfilled tokens stay verbatim.
 * @param command - check command template.
 * @param values - filled placeholder values by name.
 * @returns the command with every filled token replaced.
 */
function fillPlaceholders(command: string, values: Readonly<Record<string, string>>): string {
  return command.replace(PLACEHOLDER_PATTERN, (token, name: string) => {
    const value = values[name]
    return value !== undefined && value.trim() !== '' ? value : token
  })
}

/** First non-empty line of a text, clipped for use as a library title. */
function titleOf(text: string): string {
  const line = text.split('\n').map(entry => entry.trim()).find(entry => entry !== '') ?? ''
  return line.slice(0, TITLE_MAX_CHARS)
}

/** Live state of one criterion's runnable check. */
interface CheckState {
  readonly values: Readonly<Record<string, string>>
  readonly running: boolean
  readonly result: PromptVerifyResult | undefined
  readonly error: string | undefined
  /** True when the host safety policy refused the command (remote code `prompt-optimizer/verify-blocked`). */
  readonly blocked: boolean
}

const CHECK_IDLE: CheckState = { values: {}, running: false, result: undefined, error: undefined, blocked: false }

/** Library-button view state. */
interface LibraryState {
  readonly saving: boolean
  readonly saved: boolean
  readonly error: string | undefined
}

const LIBRARY_IDLE: LibraryState = { saving: false, saved: false, error: undefined }

/** Role-evolution button view state; `pending` holds the staged definition awaiting review. */
interface EvolutionState {
  readonly running: boolean
  readonly doneName: string | undefined
  readonly error: string | undefined
  readonly pending: string | undefined
}

const EVOLUTION_IDLE: EvolutionState = { running: false, doneName: undefined, error: undefined, pending: undefined }

/** Distill-button view state; `pending` holds the staged SKILL.md awaiting review, `evolveName` marks an evolution. */
interface DistillState {
  readonly running: boolean
  readonly doneName: string | undefined
  readonly error: string | undefined
  readonly pending: PromptDistillResult | undefined
  readonly evolveName: string | undefined
}

const DISTILL_IDLE: DistillState = { running: false, doneName: undefined, error: undefined, pending: undefined, evolveName: undefined }

/** Render one Session's optimization preview in the composer seat. */
export function PreviewPanel(props: PreviewPanelProps) {
  const { matched, apply, regenerate, regenerateAsSystem, regenerateForced, regenerateAsRole, regenerateWithDirection, regenerateCandidates, selectCandidate, cancel, loadRoles } = props
  const { verifyCheck, saveToLibrary, evolveRole, distillSkill, reInterview, answerInterview, submitInterview, skipInterview, useOptimization, t } = props
  const state = useOptimization(snapshot => snapshot[matched.sessionId])
  const [rolesRevision, setRolesRevision] = useState(0)
  const roles = usePromptRoles(loadRoles, rolesRevision)
  const [checks, setChecks] = useState<Record<string, CheckState>>({})
  const [library, setLibrary] = useState<LibraryState>(LIBRARY_IDLE)
  const [evolution, setEvolution] = useState<EvolutionState>(EVOLUTION_IDLE)
  const [distillation, setDistillation] = useState<DistillState>(DISTILL_IDLE)
  const [critiqueCopyFailed, setCritiqueCopyFailed] = useState(false)
  if (state === undefined) return null
  const ready = state.phase === 'ready' && state.result !== undefined
  const skipped = ready && state.result.skipped === true
  const tierLabelKey = ready ? TIER_LABEL_KEYS[state.result.tier ?? 'standard'] : undefined
  const interviewing = state.phase === 'interviewing'

  const runCheck = (criterion: string, template: string): void => {
    const current = checks[criterion] ?? CHECK_IDLE
    setChecks(draft => ({ ...draft, [criterion]: { ...current, running: true, error: undefined, blocked: false } }))
    void (async () => {
      try {
        const result = await verifyCheck(matched.sessionId, criterion, fillPlaceholders(template, current.values))
        setChecks(draft => ({ ...draft, [criterion]: { values: current.values, running: false, result, error: undefined, blocked: false } }))
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : String(failure)
        const blocked = (failure as { code?: string }).code === 'prompt-optimizer/verify-blocked'
        setChecks(draft => ({ ...draft, [criterion]: { values: current.values, running: false, result: undefined, error: message, blocked } }))
      }
    })()
  }

  const save = (): void => {
    const result = state.result
    if (result === undefined || library.saving || library.saved) return
    setLibrary({ saving: true, saved: false, error: undefined })
    void (async () => {
      try {
        await saveToLibrary(matched.sessionId, titleOf(result.optimizedText), result.optimizedText)
        setLibrary({ saving: false, saved: true, error: undefined })
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : String(failure)
        setLibrary({ saving: false, saved: false, error: message })
      }
    })()  }

  const copyCritique = (): void => {
    const critique = state.result?.critique ?? []
    setCritiqueCopyFailed(false)
    void (async () => {
      try {
        // Raw entry text only; the localized prefix is display chrome, not checklist content.
        await navigator.clipboard.writeText(critique.map(item => `- ${item}`).join('\n'))
      } catch {
        setCritiqueCopyFailed(true)
      }
    })()
  }

  const evolve = (): void => {
    const role = state.role
    const result = state.result
    if (role === undefined || result === undefined || evolution.running || evolution.pending !== undefined) return
    setEvolution({ running: true, doneName: undefined, error: undefined, pending: undefined })
    void (async () => {
      try {
        const evolved = await evolveRole(matched.sessionId, role, state.draft, result.optimizedText)
        if (evolved.pendingDefinition !== undefined) {
          setEvolution({ running: false, doneName: undefined, error: undefined, pending: evolved.pendingDefinition })
          return
        }
        setEvolution({ running: false, doneName: evolved.name, error: undefined, pending: undefined })
        setRolesRevision(revision => revision + 1)
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : String(failure)
        setEvolution({ running: false, doneName: undefined, error: message, pending: undefined })
      }
    })()
  }

  const evolveConfirm = (): void => {
    const role = state.role
    const result = state.result
    if (role === undefined || result === undefined || evolution.running || evolution.pending === undefined) return
    setEvolution(draft => ({ ...draft, running: true, error: undefined }))
    void (async () => {
      try {
        const evolved = await evolveRole(matched.sessionId, role, state.draft, result.optimizedText, true)
        setEvolution({ running: false, doneName: evolved.name, error: undefined, pending: undefined })
        setRolesRevision(revision => revision + 1)
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : String(failure)
        // Keep the staged text: the failure may be transient and the review must stay readable.
        setEvolution(draft => ({ ...draft, running: false, error: message }))
      }
    })()
  }

  const evolveDiscard = (): void => {
    if (evolution.running) return
    setEvolution(EVOLUTION_IDLE)
  }

  const distill = (evolveOf?: string): void => {
    const result = state.result
    if (result === undefined || distillation.running || distillation.pending !== undefined) return
    setDistillation({ running: true, doneName: undefined, error: undefined, pending: undefined, evolveName: evolveOf })
    void (async () => {
      try {
        const distilled = await distillSkill(matched.sessionId, state.draft, result.optimizedText, state.clarifications, evolveOf)
        if (distilled.pendingDefinition !== undefined) {
          setDistillation({ running: false, doneName: undefined, error: undefined, pending: distilled, evolveName: evolveOf })
          return
        }
        setDistillation({ running: false, doneName: distilled.name, error: undefined, pending: undefined, evolveName: undefined })
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : String(failure)
        setDistillation({ running: false, doneName: undefined, error: message, pending: undefined, evolveName: undefined })
      }
    })()
  }

  const distillConfirm = (): void => {
    const result = state.result
    if (result === undefined || distillation.running || distillation.pending === undefined) return
    setDistillation(draft => ({ ...draft, running: true, error: undefined }))
    void (async () => {
      try {
        const distilled = await distillSkill(matched.sessionId, state.draft, result.optimizedText, state.clarifications, distillation.evolveName, true)
        setDistillation({ running: false, doneName: distilled.name, error: undefined, pending: undefined, evolveName: undefined })
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : String(failure)
        // Keep the staged definition: the failure may be transient and the review must stay readable.
        setDistillation(draft => ({ ...draft, running: false, error: message }))
      }
    })()
  }

  const distillDiscard = (): void => {
    if (distillation.running) return
    setDistillation(DISTILL_IDLE)
  }

  return (
    <div className={css.frame}>
      <section className={css.card} aria-label={t('previewTitle')}>
        <header className={css.header}>
          {state.phase === 'running' || interviewing ? <StateDot state="ongoing" /> : null}
          <span className={css.title}>{interviewing ? t('interviewTitle') : t('previewTitle')}</span>
          {state.queueItemId !== undefined
            ? <span className={css.roleBadge} data-testid="optimization-queue">{t('queueBadge')}</span>
            : null}
          {tierLabelKey !== undefined
            ? <span className={css.roleBadge} data-testid="optimization-tier">{t(tierLabelKey)}</span>
            : null}
          {roles.length > 0
            ? <RoleSelector
              roles={roles}
              selected={state.role}
              disabled={state.phase === 'running' || interviewing}
              label={t('roleLabel')}
              noneLabel={t('roleNone')}
              noMatchesLabel={t('roleNoMatches')}
              onPick={(role) => { regenerateAsRole(matched.sessionId, role) }}
            />
            : state.role !== undefined
              ? <span className={css.roleBadge} data-testid="optimization-role">{t('roleUsed', { role: state.role })}</span>
              : null}
          {state.role !== undefined
            ? <>
              <Button
                size="sm" type="button"
                disabled={!ready || evolution.running || evolution.pending !== undefined}
                onClick={() => { evolve() }}
                data-testid="evolve-role"
              >
                {t('evolveRole')}
              </Button>
              {evolution.doneName !== undefined
                ? <span className={css.passed} data-testid="evolve-role-done">{t('evolveRoleDone', { name: evolution.doneName })}</span>
                : null}
              {evolution.error !== undefined
                ? <span className={css.failed} role="alert" data-testid="evolve-role-error">{t('evolveRoleFailed')}</span>
                : null}
            </>
            : null}
        </header>
        {interviewing
          ? <div className={css.body} data-testid="interview-body">
            {state.questions === undefined
              ? <div className={css.text} data-testid="interview-pending">{t('interviewing')}</div>
              : <div className={css.column}>
                {state.questions.map((question, index) => {
                  const answers = state.answers ?? {}
                  const answer = answers[index] ?? ''
                  const picked = question.options.includes(answer) ? answer : undefined
                  return (
                    <div key={question.text} className={css.criterion}>
                      <span>{question.text}</span>
                      <div className={css.checkRow} data-testid={`interview-question-${String(index)}`}>
                        {question.options.map(option => (
                          <button
                            key={option} type="button"
                            className={picked === option ? css.directionChipActive : css.directionChip}
                            aria-pressed={picked === option}
                            onClick={() => { answerInterview(matched.sessionId, index, option) }}
                          >
                            {option}
                          </button>
                        ))}
                        <input
                          className={css.checkInput} aria-label={question.text}
                          placeholder={t('clarifyQuestionFree')}
                          value={picked === undefined ? answer : ''}
                          onChange={(event) => { answerInterview(matched.sessionId, index, event.target.value) }}
                        />
                      </div>
                    </div>
                  )
                })}
              </div>}
          </div>
          : <div className={css.body}>
            <div className={css.column}>
              <h4 className={css.columnTitle}>{t('original')}</h4>
              <pre className={css.text} data-testid="optimization-original">{state.draft}</pre>
            </div>
            <div className={css.column}>
              <h4 className={css.columnTitle}>{t('optimized')}</h4>
              {ready
                ? <pre className={css.text} data-testid="optimization-result">{state.result.optimizedText}</pre>
                : <div className={css.text} data-testid="optimization-pending">
                  {state.phase === 'running' ? t('optimizing') : t('failed', { message: state.error ?? '' })}
                </div>}
            </div>
          </div>}
        {(ready && !skipped) || state.phase === 'failed'
          ? <div className={css.directionRow} data-testid="optimization-directions">
            <span className={css.directionLabel}>{t('directionLabel')}</span>
            {PROMPT_DIRECTIONS.map(id => {
              const active = (state.direction ?? state.result?.direction) === id
              return (
                <button
                  key={id} type="button"
                  className={active ? css.directionChipActive : css.directionChip}
                  aria-pressed={active}
                  data-testid={`direction-${id}`}
                  onClick={() => { regenerateWithDirection(matched.sessionId, id) }}
                >
                  {t(DIRECTION_LABEL_KEYS[id])}
                </button>
              )
            })}
          </div>
          : null}
        {ready && state.candidates !== undefined && state.candidates.length > 0
          ? <div className={css.directionRow} data-testid="optimization-candidates">
            <span className={css.directionLabel}>{t('candidatesLabel')}</span>
            {state.candidates.map((candidate, index) => {
              const selected = index === state.selectedCandidate
              const detail = candidate.scores === undefined
                ? undefined
                : `${t('candidateScores', {
                  label: candidate.label,
                  faithfulness: candidate.scores.faithfulness,
                  completeness: candidate.scores.completeness,
                  clarity: candidate.scores.clarity,
                })}${candidate.pareto ? ` · ${t('candidatePareto')}` : ''}`
              return (
                <button
                  key={candidate.label} type="button"
                  className={selected ? css.directionChipActive : css.directionChip}
                  aria-pressed={selected}
                  title={detail}
                  data-testid={`candidate-${candidate.label}`}
                  onClick={() => { selectCandidate(matched.sessionId, index) }}
                >
                  {`${candidate.label}${candidate.total !== undefined ? ` · ${String(candidate.total)}` : ''}${candidate.pareto ? ' ★' : ''}`}
                </button>
              )
            })}
          </div>
          : null}
        {ready && state.candidates !== undefined && state.candidates.length > 0
          && state.candidates.every(candidate => candidate.scores === undefined)
          ? <p className={css.noChanges} data-testid="candidates-unjudged">{t('judgeUnavailable')}</p>
          : null}
        {(() => {
          const selected = state.selectedCandidate === undefined ? undefined : state.candidates?.[state.selectedCandidate]
          return selected?.scores !== undefined && selected.scores.faithfulness < 7
            ? <p className={css.noChanges} data-testid="constraint-retention-warning">
              {t('constraintRetentionWarning', { label: selected.label })}
            </p>
            : null
        })()}
        {ready && !skipped && state.result.suggestDistill === true && distillation.pending === undefined && distillation.doneName === undefined
          ? <div className={css.critique} data-testid="distill-suggest">
            <p className={css.noChanges}>{t('distillSuggest')}</p>
            <div className={css.critiqueActions}>
              <Button
                size="sm" type="button"
                disabled={distillation.running}
                onClick={() => { distill() }}
                data-testid="distill-trigger"
              >
                {t('distillTrigger')}
              </Button>
              {distillation.error !== undefined
                ? <span className={css.failed} role="alert" data-testid="distill-error">{t('distillFailed')}</span>
                : null}
            </div>
          </div>
          : null}
        {ready && !skipped && state.result.suggestEvolve !== undefined && distillation.pending === undefined && distillation.doneName === undefined
          ? <div className={css.critique} data-testid="evolve-suggest">
            <p className={css.noChanges}>{t('evolveSuggest', { name: state.result.suggestEvolve.name })}</p>
            <div className={css.critiqueActions}>
              <Button
                size="sm" type="button"
                disabled={distillation.running}
                onClick={() => { distill(state.result?.suggestEvolve?.name) }}
                data-testid="evolve-trigger"
              >
                {t('evolveTrigger')}
              </Button>
              {distillation.error !== undefined
                ? <span className={css.failed} role="alert" data-testid="distill-error">{t('distillFailed')}</span>
                : null}
            </div>
          </div>
          : null}
        {distillation.pending !== undefined
          ? <div className={css.critique} data-testid="distill-review">
            <span className={css.columnTitle}>{t('distillPreviewTitle')}</span>
            <p className={css.noChanges}>{t('distillTarget', { dir: distillation.pending.targetDir })}</p>
            <pre className={css.checkOutput} data-testid="distill-review-definition">{distillation.pending.pendingDefinition}</pre>
            <div className={css.critiqueActions}>
              <Button
                size="sm" type="button" disabled={distillation.running}
                onClick={() => { distillConfirm() }} data-testid="distill-confirm"
              >
                {t('distillConfirm')}
              </Button>
              <Button
                size="sm" type="button" disabled={distillation.running}
                onClick={() => { distillDiscard() }} data-testid="distill-discard"
              >
                {t('distillDiscard')}
              </Button>
            </div>
          </div>
          : null}
        {distillation.doneName !== undefined
          ? <p className={css.passed} data-testid="distill-done">{t('distillDone', { name: distillation.doneName })}</p>
          : null}
        {distillation.pending === undefined && distillation.doneName === undefined && distillation.error !== undefined
          ? <p className={css.error} data-testid="distill-failed" role="alert">{t('distillFailed')}</p>
          : null}
        {skipped && state.result.skipReason !== undefined
          ? <div className={css.critique} data-testid="optimization-skip">
            <p className={css.noChanges}>{t(SKIP_ADVICE_KEYS[state.result.skipReason] ?? 'skipAdviceReasoningShort')}</p>
            <div className={css.critiqueActions}>
              <Button
                size="sm" type="button"
                onClick={() => { regenerateForced(matched.sessionId) }}
                data-testid="skip-force"
              >
                {t('skipForce')}
              </Button>
            </div>
          </div>
          : null}
        {ready && state.result.changes.length > 0
          ? <ul className={css.changes} data-testid="optimization-changes">
            {state.result.changes.map(change => <li key={change}>{change}</li>)}
          </ul>
          : null}
        {ready && state.result.skills !== undefined && state.result.skills.length > 0
          ? <p className={css.noChanges} data-testid="optimization-skills">
            {t('skillsUsed', { skills: state.result.skills.join(', ') })}
          </p>
          : null}
        {ready && state.result.systemPromptStale !== undefined
          ? <p className={css.noChanges} data-testid="system-stale">
            {t('systemPromptStale', { from: state.result.systemPromptStale.from, to: state.result.systemPromptStale.to })}
          </p>
          : null}
        {ready && state.result.critique !== undefined && state.result.critique.length > 0
          ? <div className={css.critique}>
            <ul className={css.changes} data-testid="optimization-critique">
              {state.result.critique.map(item => <li key={item}>{t('critiqueItem', { text: item })}</li>)}
            </ul>
            <div className={css.critiqueActions}>
              <Button size="sm" type="button" onClick={() => { copyCritique() }}>
                {t('copyCritique')}
              </Button>
              {critiqueCopyFailed
                ? <span className={css.failed} data-testid="critique-copy-error" role="alert">{t('copyCritiqueFailed')}</span>
                : null}
            </div>
          </div>
          : null}
        {ready && state.result.acceptance.length > 0
          ? <ul className={css.changes} data-testid="optimization-acceptance">
            {state.result.acceptance.map((criterion) => {
              const mechanical = criterion.kind === 'mechanical' && criterion.commandTemplate !== undefined
              const check = mechanical ? checks[criterion.text] ?? CHECK_IDLE : undefined
              const template = criterion.commandTemplate ?? ''
              const names = check === undefined ? [] : placeholdersOf(template)
              const unfilled = names.some(name => (check?.values[name] ?? '').trim() === '')
              return (
                <li key={criterion.text} className={css.criterion}>
                  <span>
                    {mechanical
                      ? t('acceptanceMechanical', { text: criterion.text, command: criterion.commandTemplate })
                      : t('acceptanceLlm', { text: criterion.text })}
                  </span>
                  {check !== undefined
                    ? <div className={css.checkRow} data-testid="criterion-check">
                      <span className={css.checkNotice}>{t('verifyNotice')}</span>
                      <code className={css.checkCommand} data-testid="criterion-check-command">
                        {fillPlaceholders(template, check.values)}
                      </code>
                      {names.map(name => (
                        <input
                          key={name} className={css.checkInput} aria-label={name} placeholder={name}
                          value={check.values[name] ?? ''}
                          onChange={(event) => {
                            setChecks(draft => ({
                              ...draft,
                              [criterion.text]: {
                                values: { ...draft[criterion.text]?.values, [name]: event.target.value },
                                running: false,
                                result: undefined,
                                error: undefined,
                                blocked: false,
                              },
                            }))
                          }}
                        />
                      ))}
                      <Button
                        size="sm" type="button" disabled={check.running || unfilled}
                        onClick={() => { runCheck(criterion.text, template) }}
                      >
                        {check.running ? t('verifying') : t('runCheck')}
                      </Button>
                      {check.result !== undefined
                        ? <span
                          className={check.result.passed ? css.passed : css.failed}
                          data-testid="criterion-check-result"
                        >
                          {check.result.passed ? t('checkPassed') : t('checkFailed')}
                        </span>
                        : null}
                      {check.blocked
                        ? <span className={css.failed} role="alert" data-testid="criterion-check-blocked">{t('checkBlocked')}</span>
                        : null}
                      {check.error !== undefined ? <span className={css.failed}>{check.error}</span> : null}
                      {check.result !== undefined
                        ? <pre className={css.checkOutput} data-testid="criterion-check-output">{check.result.output}</pre>
                        : null}
                    </div>
                    : null}
                </li>
              )
            })}
          </ul>
          : null}
        {evolution.pending !== undefined
          ? <div className={css.critique} data-testid="evolve-review">
            <span className={css.columnTitle}>{t('evolvePreviewTitle')}</span>
            <pre className={css.checkOutput} data-testid="evolve-review-definition">{evolution.pending}</pre>
            <div className={css.critiqueActions}>
              <Button
                size="sm" type="button" disabled={evolution.running}
                onClick={() => { evolveConfirm() }} data-testid="evolve-confirm"
              >
                {t('evolveConfirm')}
              </Button>
              <Button
                size="sm" type="button" disabled={evolution.running}
                onClick={() => { evolveDiscard() }} data-testid="evolve-discard"
              >
                {t('evolveDiscard')}
              </Button>
            </div>
          </div>
          : null}
        {ready && !skipped && state.result.changes.length === 0
          ? <p className={css.noChanges}>{t('emptyChanges')}</p>
          : null}
        {state.phase === 'failed'
          ? <p className={css.error} data-testid="optimization-error" role="alert">
            {t('failed', { message: state.error ?? '' })}
          </p>
          : null}
        {library.error !== undefined
          ? <p className={css.error} data-testid="library-error" role="alert">
            {t('saveLibraryError', { message: library.error })}
          </p>
          : null}
        <footer className={css.footer}>
          <Button size="sm" type="button" onClick={() => { cancel(matched.sessionId) }} aria-label={t('cancel')}>
            <IconCloseOutlineRegular size={14} />
          </Button>
          {state.phase === 'failed'
            ? <Button size="sm" type="button" onClick={() => { regenerate(matched.sessionId) }}>
              <IconRefreshOutlineRegular size={14} />
              {t('regenerate')}
            </Button>
            : null}
          {interviewing
            ? <>
              <Button size="sm" type="button" onClick={() => { skipInterview(matched.sessionId) }} data-testid="interview-skip">
                {t('clarifySkip')}
              </Button>
              <Button
                size="sm" type="button" variant="primary" className={css.primary}
                disabled={state.questions === undefined}
                onClick={() => { submitInterview(matched.sessionId) }}
                data-testid="interview-submit"
              >
                {t('clarifySubmit')}
              </Button>
            </>
            : null}
          {ready
            ? <Button size="sm" type="button" onClick={() => { reInterview(matched.sessionId) }} data-testid="reinterview">
              {t('reinterview')}
            </Button>
            : null}
          {ready && !skipped
            ? <Button size="sm" type="button" onClick={() => { regenerateCandidates(matched.sessionId) }} data-testid="optimize-candidates">
              {t('candidatesTrigger')}
            </Button>
            : null}
          {ready
            ? <Button size="sm" type="button" onClick={() => { regenerateAsSystem(matched.sessionId) }}>
              {t('optimizeAsSystem')}
            </Button>
            : null}
          {ready
            ? <Button
              size="sm" type="button"
              disabled={library.saving || library.saved}
              onClick={() => { save() }}
              data-testid="save-library"
            >
              {library.saved ? t('savedLibrary') : t('saveLibrary')}
            </Button>
            : null}
          <Button
            size="sm" type="button" variant="primary" className={css.primary}
            disabled={!ready || skipped || (state.apply === undefined && state.queueItemId === undefined)}
            onClick={() => { apply(matched.sessionId) }}
          >
            <IconCheckOutlineRegular size={14} />
            {t(state.queueItemId === undefined ? 'apply' : 'queueApply')}
          </Button>
        </footer>
      </section>
    </div>
  )
}
