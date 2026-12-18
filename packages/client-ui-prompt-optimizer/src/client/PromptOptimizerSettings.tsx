/** Bundle configuration: the default role, the next-step-suggestion switch, and the host roles listing that feeds the picker. */
import { useEffect, useId, useState } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type { PromptMetricsSummary, PromptRoleSummary } from '@yimiliya/dsh-prompt-optimizer/types'
import { Button, SettingsForm, Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { NS } from './locales.ts'
import { SUGGEST_MODES } from './settings-form.ts'
import type { PromptOptimizerFormInjected } from './settings-form.ts'
import css from './PromptOptimizerSettings.module.css'

/** Settings form plus the host roles listing that feeds the picker. */
export interface PromptOptimizerSettingsInjected extends PromptOptimizerFormInjected {
  /** List the host's selectable role definitions; a failing listing keeps the staged text editable. */
  loadRoles: () => Promise<readonly PromptRoleSummary[]>
  /** Aggregate the host's local metrics; a failing aggregate hides the card's numbers. */
  loadMetrics: () => Promise<PromptMetricsSummary>
  /** Whether this activation's queue-item entry degraded on a host lacking its slot. */
  queueEntryUnavailable: boolean
}

/** Bundle-config owner share plus the injected form and roles verb. */
export type PromptOptimizerSettingsProps =
  PropsRuntime<'plugins.bundle.config'> & PropsLocale<typeof NS> & InjectFace<PromptOptimizerSettingsInjected>

/** Value of the disabled placeholder option; underscores keep it outside the host's role-slug shape so it can never stage as a role. */
const ROLES_UNAVAILABLE_VALUE = '__roles_unavailable__'

/**
 * Render the staged default-role preference — a picker over the host's listed
 * roles with an unstyled default and a marked option for a stored slug that no
 * longer resolves — followed by the next-step-suggestion switch.
 * @param props - staged form state, save actions, and the roles verb.
 * @returns the bundle's default-role card.
 */
export function PromptOptimizerSettings(props: PromptOptimizerSettingsProps) {
  const { t } = props
  const roleId = useId()
  const suggestId = useId()
  const modeId = useId()
  const state = props.useSettingsForm(value => value)
  const [roles, setRoles] = useState<readonly PromptRoleSummary[]>([])
  const [rolesFailed, setRolesFailed] = useState(false)
  const [rolesLoaded, setRolesLoaded] = useState(false)
  const [metrics, setMetrics] = useState<PromptMetricsSummary | undefined>(undefined)
  useEffect(() => {
    let alive = true
    // A failing aggregate keeps the card's numbers hidden; the card stays titled.
    void props.loadMetrics().then(
      (summary) => { if (alive) setMetrics(summary) },
      (error: unknown) => { void error; if (alive) setMetrics(undefined) },
    )
    return () => { alive = false }
  }, [props.loadMetrics])
  useEffect(() => {
    let alive = true
    // A failing listing keeps the field a plain staged slug; the card stays usable.
    void props.loadRoles().then(
      (summaries) => { if (alive) { setRoles(summaries); setRolesFailed(false); setRolesLoaded(true) } },
      (error: unknown) => { void error; if (alive) { setRoles([]); setRolesFailed(true); setRolesLoaded(true) } },
    )
    return () => { alive = false }
  }, [props.loadRoles])
  const disabled = !state.writable || state.saving
  const stored = state.defaultRole.text.trim()
  const missingRole = stored !== '' && !roles.some(summary => summary.id === stored)
  // Decided only after the listing settles: an empty or failing listing means rolesDir is unset or holds no definitions.
  const rolesUnavailable = rolesLoaded && (rolesFailed || roles.length === 0)
  return <>
    {props.queueEntryUnavailable && <p role="status" className={css.hint}>{t('settingsQueueEntryUnavailable')}</p>}
    <SettingsForm labels={{
      unavailable: t('settingsUnavailable'), readOnly: t('settingsReadOnly'), saveFailed: t('settingsSaveFailed'),
      save: t('settingsSave'), saving: t('settingsSaving'),
    }} state={state} onSave={props.save} onDiscard={props.discard}>
    <div className={css.field}>
      <div className={css.toolbar}>
        <label htmlFor={roleId}>{t('settingsDefaultRole')}</label>
        {state.defaultRole.overridden
          ? <><Tag tone="neutral">{t('settingsDefaultRoleHint')}</Tag>
            <Button size="sm" disabled={disabled} onClick={() => { props.resetField('defaultRole') }}>{t('settingsReset')}</Button></>
          : <span className={css.hint}>{t('settingsDefaultRoleHint')}</span>}
      </div>
      <select id={roleId} value={stored} disabled={disabled} aria-invalid={state.defaultRole.invalid || undefined}
        onChange={(event) => { props.edit('defaultRole', event.target.value) }}>
        <option value="">{t('roleNone')}</option>
        {rolesUnavailable && <option value={ROLES_UNAVAILABLE_VALUE} disabled>{t('settingsRolesPlaceholder')}</option>}
        {missingRole && <option value={stored} disabled>{t('settingsRoleUnavailableOption', { role: stored })}</option>}
        {roles.map(summary => <option key={summary.id} value={summary.id}>{summary.name}</option>)}
      </select>
      {state.defaultRole.invalid && <p role="status">{t('settingsRoleUnavailableOption', { role: stored })}</p>}
      {rolesUnavailable && !state.defaultRole.invalid && <p role="status" className={css.hint}>{t('settingsRolesDirGuide')}</p>}
    </div>
    <div className={css.field} data-testid="auto-suggest-field">
      <div className={css.toolbar}>
        <label htmlFor={suggestId}>{t('settingsAutoSuggest')}</label>
        {state.autoSuggest.overridden
          ? <><Tag tone="neutral">{t('settingsAutoSuggestHint')}</Tag>
            <Button size="sm" disabled={disabled} onClick={() => { props.resetField('autoSuggest') }}>{t('settingsReset')}</Button></>
          : <span className={css.hint}>{t('settingsAutoSuggestHint')}</span>}
      </div>
      <select id={suggestId} value={state.autoSuggest.text} disabled={disabled}
        onChange={(event) => { props.edit('autoSuggest', event.target.value) }}>
        {/* A host that serves no value, or a staged reset, shows the deployment default as picked. */}
        {state.autoSuggest.text === '' && <option value="" disabled>{t('settingsAutoSuggestDefault')}</option>}
        <option value="true">{t('settingsAutoSuggestOn')}</option>
        <option value="false">{t('settingsAutoSuggestOff')}</option>
      </select>
    </div>
    <div className={css.field} data-testid="suggest-mode-field">
      <div className={css.toolbar}>
        <label htmlFor={modeId}>{t('settingsSuggestMode')}</label>
        {state.suggestMode.overridden
          ? <><Tag tone="neutral">{t('settingsSuggestModeHint')}</Tag>
            <Button size="sm" disabled={disabled} onClick={() => { props.resetField('suggestMode') }}>{t('settingsReset')}</Button></>
          : <span className={css.hint}>{t('settingsSuggestModeHint')}</span>}
      </div>
      <select id={modeId} value={state.suggestMode.text} disabled={disabled}
        onChange={(event) => { props.edit('suggestMode', event.target.value) }}>
        {state.suggestMode.text === '' && <option value="" disabled>{t('settingsSuggestModeDefault')}</option>}
        {/* A stored value this build does not know stays visible instead of silently showing another choice. */}
        {state.suggestMode.text !== '' && !SUGGEST_MODES.includes(state.suggestMode.text)
          && <option value={state.suggestMode.text} disabled>{state.suggestMode.text}</option>}
        <option value="llm">{t('settingsSuggestModeLlm')}</option>
        <option value="template">{t('settingsSuggestModeTemplate')}</option>
      </select>
    </div>
    </SettingsForm>
    <div className={css.field} data-testid="metrics-card">
      <div className={css.toolbar}>
        <span className={css.hint}>{t('settingsMetricsTitle')}</span>
      </div>
      {metrics === undefined
        ? <p role="status" className={css.hint}>{t('settingsMetricsUnavailable')}</p>
        : metrics.rows === 0
          ? <p role="status" className={css.hint}>{t('settingsMetricsEmpty')}</p>
          : <ul className={css.hint}>
            <li>{t('settingsMetricsAdoption', { value: percentOf(metrics.adoptionRate) })}</li>
            <li>{t('settingsMetricsVerify', { value: percentOf(metrics.verifyPassRate) })}</li>
            <li>{t('settingsMetricsDeclined', { count: String(metrics.declined), overridden: String(metrics.declineOverridden) })}</li>
            <li>{t('settingsMetricsInterview', { questions: String(metrics.interviewQuestions), rounds: String(metrics.clarifiedRounds) })}</li>
            <li>{t('settingsMetricsCandidates', {
              rounds: String(metrics.candidatesRounds),
              average: metrics.judgeAverage === null ? '—' : metrics.judgeAverage.toFixed(1),
            })}</li>
            <li>{t('settingsMetricsDistill', { count: String(metrics.distills) })}</li>
            <li>{t('settingsMetricsEval', { runs: String(metrics.evalRuns), wins: String(metrics.evalWins) })}</li>
          </ul>}
    </div>
  </>
}

/** Percentage rendering for a nullable rate; null shows as an em dash. */
function percentOf(rate: number | null): string {
  return rate === null ? '—' : `${Math.round(rate * 100)}%`
}
