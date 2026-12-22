/** User-owned evaluation cases, evaluator signals, and bounded reflection controls. */
import { useEffect, useState } from 'react'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  PromptEvalCase,
  PromptEvalSignalKind,
  PromptEvalMatrixResult,
  PromptEvalRoute,
  PromptEvalReflectionResult,
  PromptEvalSignal,
} from '@yimiliya/dsh-prompt-optimizer/types'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ContextPanelInjected } from './ContextPanel.tsx'
import css from './ContextPanel.module.css'

type EvalActions = Pick<ContextPanelInjected,
  'listEvalCases' | 'listEvalSignals' | 'saveEvalCase' | 'deleteEvalCase'
  | 'evaluateCase' | 'judgeCase' | 'runEvalMatrix' | 'contextCheck' | 'evolveFromEval' | 'reportHumanEval'>

type Assertion = { readonly kind: 'contains' | 'not-contains'; readonly value: string }
type Split = 'optimization' | 'validation' | 'test'

/** Keep case authoring, JSON import and evaluation state outside the context scan panel. */
export function EvalDatasetPanel({ sessionId, t, ...actions }: { readonly sessionId: SessionId } & PropsLocale<'prompt-optimizer'> & EvalActions) {
  const [evalCases, setEvalCases] = useState<readonly PromptEvalCase[]>([])
  const [caseTitle, setCaseTitle] = useState('')
  const [casePrompt, setCasePrompt] = useState('')
  const [candidatePrompt, setCandidatePrompt] = useState('')
  const [caseSplit, setCaseSplit] = useState<Split>('optimization')
  const [caseAssertion, setCaseAssertion] = useState('')
  const [caseImportText, setCaseImportText] = useState('')
  const [caseError, setCaseError] = useState<string | undefined>()
  const [caseBusy, setCaseBusy] = useState(false)
  const [caseSignals, setCaseSignals] = useState<Readonly<Record<string, Partial<Record<PromptEvalSignalKind, PromptEvalSignal>>>>>({})
  const [humanScores, setHumanScores] = useState<Readonly<Record<string, string>>>({})
  const [reflection, setReflection] = useState<PromptEvalReflectionResult | undefined>()
  const [reflectionBusy, setReflectionBusy] = useState(false)
  const [matrixRoutesText, setMatrixRoutesText] = useState('')
  const [matrixBusy, setMatrixBusy] = useState(false)
  const [matrixResult, setMatrixResult] = useState<PromptEvalMatrixResult | undefined>()
  const [matrixCapacity, setMatrixCapacity] = useState<Awaited<ReturnType<ContextPanelInjected['contextCheck']>>['routeBudgets']>()

  useEffect(() => {
    let alive = true
    void actions.listEvalCases().then(dataset => { if (alive) setEvalCases(dataset.cases) }, () => { if (alive) setEvalCases([]) })
    void actions.listEvalSignals().then(result => {
      if (!alive) return
      const latest: Record<string, Partial<Record<PromptEvalSignalKind, PromptEvalSignal>>> = {}
      for (const signal of result.signals) {
        const perCase = latest[signal.caseId] ?? {}
        if (perCase[signal.kind] === undefined) perCase[signal.kind] = signal
        latest[signal.caseId] = perCase
      }
      setCaseSignals(latest)
    }, () => {})
    return () => { alive = false }
  }, [actions.listEvalCases, actions.listEvalSignals, sessionId])

  const addCase = (): void => {
    if (caseBusy) return
    setCaseBusy(true)
    setCaseError(undefined)
    const value = caseAssertion.trim()
    const assertions: Assertion[] = value === '' ? [] : [{ kind: value.startsWith('!') ? 'not-contains' : 'contains', value: value.startsWith('!') ? value.slice(1) : value }]
    void actions.saveEvalCase(sessionId, caseTitle, casePrompt, caseSplit, assertions).then(entry => {
      setEvalCases(current => [entry, ...current])
      setCaseTitle('')
      setCasePrompt('')
      setCaseAssertion('')
    }, failure => setCaseError(failure instanceof Error ? failure.message : String(failure))).finally(() => setCaseBusy(false))
  }

  const importCases = (): void => {
    let payload: unknown
    try { payload = JSON.parse(caseImportText) } catch { setCaseError(t('evalImportInvalid')); return }
    const rows = Array.isArray(payload) ? payload : [payload]
    const parsed: { title: string; prompt: string; split: Split; assertions: Assertion[] }[] = []
    for (const item of rows) {
      if (typeof item !== 'object' || item === null) { setCaseError(t('evalImportInvalid')); return }
      const entry = item as { title?: unknown; prompt?: unknown; split?: unknown; assertions?: unknown }
      if (typeof entry.title !== 'string' || typeof entry.prompt !== 'string' || !['optimization', 'validation', 'test'].includes(String(entry.split)) || (entry.assertions !== undefined && !Array.isArray(entry.assertions))) {
        setCaseError(t('evalImportInvalid'))
        return
      }
      const assertions: Assertion[] = []
      for (const assertion of (entry.assertions ?? []) as unknown[]) {
        if (typeof assertion !== 'object' || assertion === null) { setCaseError(t('evalImportInvalid')); return }
        const value = assertion as { kind?: unknown; value?: unknown }
        if (!['contains', 'not-contains'].includes(String(value.kind)) || typeof value.value !== 'string') { setCaseError(t('evalImportInvalid')); return }
        assertions.push({ kind: value.kind as Assertion['kind'], value: value.value })
      }
      parsed.push({ title: entry.title, prompt: entry.prompt, split: entry.split as Split, assertions })
    }
    if (parsed.length === 0) { setCaseError(t('evalImportInvalid')); return }
    setCaseBusy(true)
    setCaseError(undefined)
    void (async () => {
      try {
        for (const entry of parsed) {
          const saved = await actions.saveEvalCase(sessionId, entry.title, entry.prompt, entry.split, entry.assertions)
          setEvalCases(current => [saved, ...current.filter(existing => existing.id !== saved.id)])
        }
        setCaseImportText('')
      } catch (failure) { setCaseError(failure instanceof Error ? failure.message : String(failure)) }
      finally { setCaseBusy(false) }
    })()
  }

  const evaluate = (sample: PromptEvalCase, mode: 'deterministic' | 'model'): void => {
    if (candidatePrompt.trim() === '') { setCaseError(t('evalCandidateRequired')); return }
    const request = mode === 'deterministic'
      ? actions.evaluateCase(sessionId, sample.id, candidatePrompt)
      : actions.judgeCase(sessionId, sample.id, candidatePrompt)
    void request.then(value => setCaseSignals(current => ({ ...current, [sample.id]: { ...current[sample.id], [value.kind]: value } })), failure => {
      setCaseError(failure instanceof Error ? failure.message : String(failure))
    })
  }

  const evolve = (): void => {
    if (candidatePrompt.trim() === '' || reflectionBusy) return
    setReflectionBusy(true)
    setCaseError(undefined)
    void actions.evolveFromEval(sessionId, candidatePrompt, 3, 12).then(result => {
      setReflection(result)
      setCandidatePrompt(result.candidatePrompt)
    }, failure => setCaseError(failure instanceof Error ? failure.message : String(failure))).finally(() => setReflectionBusy(false))
  }

  const saveHuman = (sample: PromptEvalCase): void => {
    const score = Number(humanScores[sample.id])
    if (!Number.isInteger(score) || score < 0 || score > 100) return
    void actions.reportHumanEval(sessionId, sample.id, score)
      .then(value => setCaseSignals(current => ({ ...current, [sample.id]: { ...current[sample.id], human: value } })))
  }

  const runMatrix = (): void => {
    const entries = matrixRoutesText.split(/[\n,]+/).map(value => value.trim()).filter(Boolean)
    const routes: PromptEvalRoute[] = entries.map(value => {
      const separator = value.indexOf('/')
      if (separator <= 0 || separator === value.length - 1) return { provider: '', model: '' }
      return { provider: value.slice(0, separator), model: value.slice(separator + 1) }
    })
    if (routes.length === 0 || routes.some(route => route.provider === '' || route.model === '')) {
      setCaseError(t('evalMatrixRoutesInvalid'))
      return
    }
    const caseIds = evalCases.filter(sample => sample.split !== 'optimization').map(sample => sample.id)
    if (caseIds.length === 0) { setCaseError(t('evalMatrixCasesRequired')); return }
    if (candidatePrompt.trim() === '') { setCaseError(t('evalCandidateRequired')); return }
    setMatrixBusy(true)
    setCaseError(undefined)
    void Promise.all([
      actions.runEvalMatrix(sessionId, routes, caseIds, candidatePrompt, 12),
      actions.contextCheck(sessionId, routes),
    ]).then(([result, context]) => { setMatrixResult(result); setMatrixCapacity(context.routeBudgets) }, failure => {
      setCaseError(failure instanceof Error ? failure.message : String(failure))
    }).finally(() => setMatrixBusy(false))
  }

  return <div className={css.hint} data-testid="user-eval-cases">
    <span className={css.sectionTitle}>{t('evalDatasetTitle')}</span>
    <span>{t('evalModelQualityNote')}</span>
    <span>{t('evalSplitCounts', {
      optimization: String(evalCases.filter(sample => sample.split === 'optimization').length),
      validation: String(evalCases.filter(sample => sample.split === 'validation').length),
      test: String(evalCases.filter(sample => sample.split === 'test').length),
    })}</span>
    <input aria-label={t('evalCaseTitle')} value={caseTitle} onChange={event => { setCaseTitle(event.currentTarget.value) }} />
    <textarea aria-label={t('evalCasePrompt')} value={casePrompt} onChange={event => { setCasePrompt(event.currentTarget.value) }} />
    <select aria-label={t('evalCaseSplit')} value={caseSplit} onChange={event => { setCaseSplit(event.currentTarget.value as Split) }}>
      <option value="optimization">{t('evalSplitOptimization')}</option>
      <option value="validation">{t('evalSplitValidation')}</option>
      <option value="test">{t('evalSplitTest')}</option>
    </select>
    <input aria-label={t('evalCaseAssertion')} value={caseAssertion} onChange={event => { setCaseAssertion(event.currentTarget.value) }} />
    <Button size="sm" type="button" disabled={caseBusy} onClick={() => { addCase() }}>{t('evalCaseAdd')}</Button>
    <textarea aria-label={t('evalImportJson')} placeholder={t('evalImportPlaceholder')} value={caseImportText} onChange={event => { setCaseImportText(event.currentTarget.value) }} />
    <Button size="sm" type="button" disabled={caseBusy || caseImportText.trim() === ''} onClick={() => { importCases() }}>{t('evalImportRun')}</Button>
    {caseError !== undefined ? <p className={css.failedText} role="alert">{t('evalFailed', { message: caseError })}</p> : null}
    <label>{t('evalCandidatePrompt')}<textarea value={candidatePrompt} onChange={event => { setCandidatePrompt(event.currentTarget.value) }} /></label>
    <Button size="sm" type="button" disabled={reflectionBusy || candidatePrompt.trim() === ''} onClick={() => { evolve() }}>{reflectionBusy ? t('evalReflectionRunning') : t('evalReflectionRun')}</Button>
    {reflection !== undefined
      ? <span data-testid="eval-reflection-result">{t('evalReflectionSummary', {
        rounds: String(reflection.steps.length), calls: String(reflection.calls), stop: t(reflection.stoppedBy === 'all-passed' ? 'evalStopAllPassed' : reflection.stoppedBy === 'no-improvement' ? 'evalStopNoImprovement' : reflection.stoppedBy === 'max-calls' ? 'evalStopMaxCalls' : reflection.stoppedBy === 'no-optimization-cases' ? 'evalStopNoCases' : 'evalStopMaxRounds'),
      })}</span>
      : null}
    <label>{t('evalMatrixRoutes')}<textarea value={matrixRoutesText} placeholder={t('evalMatrixRoutesPlaceholder')} onChange={event => { setMatrixRoutesText(event.currentTarget.value) }} /></label>
    <Button size="sm" type="button" disabled={matrixBusy || candidatePrompt.trim() === ''} onClick={() => { runMatrix() }}>{matrixBusy ? t('evalMatrixRunning') : t('evalMatrixRun')}</Button>
    {matrixCapacity !== undefined
      ? <ul className={css.list} data-testid="eval-matrix-capacity">{matrixCapacity.map(route => <li key={`${route.provider}/${route.model}`}>
        {route.provider}/{route.model}: {route.status === 'known' ? t('evalMatrixCapacityKnown', { used: String(route.estimatedTokens), remaining: String(route.estimatedRemainingTokens), capacity: String(route.contextWindow) }) : t('evalMatrixCapacityUnknown')}
      </li>)}</ul>
      : null}
    {matrixResult !== undefined
      ? <div data-testid="eval-matrix-result">
        <span>{t('evalMatrixSummary', { calls: String(matrixResult.calls), requested: String(matrixResult.requestedCalls) })}</span>
        <ul className={css.list}>{matrixResult.rows.map(row => <li key={`${row.caseId}:${row.route.provider}:${row.route.model}:${row.repetition}`}>
          {row.route.provider}/{row.route.model} · {row.caseId} · {row.status === 'ok'
            ? t('evalMatrixRow', { passed: String(row.passedAssertions ?? 0), total: String(row.totalAssertions ?? 0), ms: String(row.durationMs), output: row.output ?? '' })
            : t('evalMatrixRowFailed', { error: row.error ?? '' })}
        </li>)}</ul>
      </div>
      : null}
    {reflection !== undefined
      ? <span>{t('evalValidationSummary', { passed: String(reflection.validationSignals.filter(item => item.passed).length), total: String(reflection.validationSignals.length) })}</span>
      : null}
    <ul className={css.list}>
      {evalCases.map(sample => <li key={sample.id}>
        <span>{sample.title} · {t(sample.split === 'optimization' ? 'evalSplitOptimization' : sample.split === 'validation' ? 'evalSplitValidation' : 'evalSplitTest')}</span>
        <Button size="sm" type="button" onClick={() => { evaluate(sample, 'deterministic') }}>{t('evalCaseDeterministic')}</Button>
        <Button size="sm" type="button" onClick={() => { evaluate(sample, 'model') }}>{t('evalCaseModel')}</Button>
        <input aria-label={t('evalHumanScore')} type="number" min={0} max={100} value={humanScores[sample.id] ?? ''} onChange={event => { setHumanScores(current => ({ ...current, [sample.id]: event.currentTarget.value })) }} />
        <Button size="sm" type="button" onClick={() => { saveHuman(sample) }}>{t('evalCaseHuman')}</Button>
        {(() => {
          const perCase = caseSignals[sample.id]
          if (perCase === undefined) return null
          const parts = (['deterministic', 'model-prompt-quality', 'human'] as const)
            .map(kind => perCase[kind])
            .filter(row => row !== undefined)
            .map(row => `${row.kind}: ${row.score ?? (row.passed ? 100 : 0)}`)
          const human = perCase.human?.score
          const model = perCase['model-prompt-quality']?.score
          return <span>
            {parts.join(' · ')}
            {human !== undefined && model !== undefined && Math.abs(human - model) >= 20
              ? <span className={css.failedText} data-testid={`eval-divergence-${sample.id}`}>
                {t('evalDivergenceHint', { human: String(human), model: String(model) })}
              </span>
              : null}
          </span>
        })()}
        <Button size="sm" type="button" disabled={caseBusy} onClick={() => { void actions.deleteEvalCase(sessionId, sample.id).then(() => { setEvalCases(current => current.filter(item => item.id !== sample.id)) }, failure => setCaseError(failure instanceof Error ? failure.message : String(failure))) }}>{t('libraryDelete')}</Button>
      </li>)}
    </ul>
  </div>
}
