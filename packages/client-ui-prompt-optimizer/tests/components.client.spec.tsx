// @vitest-environment jsdom
/** Trigger and panel behavior with directly-fed props and stub framework hooks. */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bindSnapshotSelector, stubConfigForm } from '@deepseek-ai/dsh-client-test-runtime'
import type { PromptOptimizerSettings as PromptOptimizerSettingsSection } from '@yimiliya/dsh-prompt-optimizer/types'
import { PromptOptimizerSettingsForm } from '../src/client/settings-form.ts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { InputActions, InputState } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { OptimizeButton, type OptimizeButtonProps } from '../src/client/OptimizeButton.tsx'
import { QueueItemOptimizeEntry, type QueueItemOptimizeEntryProps } from '../src/client/QueueItemOptimizeEntry.tsx'
import { ContextPanel } from '../src/client/ContextPanel.tsx'
import { PreviewPanel, type PreviewPanelProps } from '../src/client/PreviewPanel.tsx'
import { LibraryPanel, type LibraryPanelInjected, type LibraryPanelProps } from '../src/client/LibraryPanel.tsx'
import { PromptOptimizerSettings, type PromptOptimizerSettingsProps } from '../src/client/PromptOptimizerSettings.tsx'
import { EvalDatasetPanel } from '../src/client/EvalDatasetPanel.tsx'
import { createOptimizationStore, PromptContextPreview, PromptLibraryPreview, PromptOptimizationPreview, type OptimizationSnapshot, type OptimizationState } from '../src/client/optimization.ts'
import { zh } from '../src/client/locales.ts'
import { zh as commonZh } from '@deepseek-ai/dsh-client-locale/src/locales/zh.ts'
import type { PromptEvalCase, PromptEvalReflectionResult, PromptEvalSignal, PromptOptimizeResult } from '@yimiliya/dsh-prompt-optimizer/types'

const SESSION = 'session-1' as SessionId
/** Zeroed metrics aggregate the settings fixture serves by default. */
const EMPTY_METRICS = {
  adopted: 0, rejected: 0, declined: 0, declineOverridden: 0,
  interviewQuestions: 0, clarifiedRounds: 0, verifyPassed: 0, verifyFailed: 0,
  candidatesRounds: 0, judgedRounds: 0, judgeAverage: null, distills: 0, evolutions: 0, evalRuns: 0, evalWins: 0,
  adoptionRate: null, verifyPassRate: null, rows: 0,
}
const t: OptimizeButtonProps['t'] = (key, params) => {
  const template = (zh as Record<string, string>)[key] ?? (commonZh as Record<string, string>)[key] ?? key
  let text = template
  for (const [name, value] of Object.entries(params ?? {})) text = text.replaceAll(`{${name}}`, String(value))
  return text
}
afterEach(cleanup)

function inputActions(setDraft = vi.fn()): InputActions {
  return {
    captureInsertion: () => { throw new Error('unused') },
    insertText: () => false,
    setDraft,
    persistDraft: () => {},
    addAttachments: () => false,
    removeAttachment: () => {},
    pruneAttachments: () => {},
    submit: () => {},
  }
}

type StartMock = ReturnType<typeof vi.fn<(sessionId: SessionId, text: string, apply: (text: string) => void, role?: string) => void>>

function buttonProps(overrides: Partial<OptimizeButtonProps> & { draft?: string; state?: OptimizationState | undefined } = {}): {
  props: OptimizeButtonProps
  start: StartMock
  setDraft: ReturnType<typeof vi.fn>
} {
  const store = createOptimizationStore()
  if (overrides.state !== undefined) {
    store.update((draft) => { draft[SESSION] = overrides.state! })
  }
  const start = vi.fn<(sessionId: SessionId, text: string, apply: (text: string) => void, role?: string) => void>(), setDraft = vi.fn()
  const inputState: InputState = {
    draft: overrides.draft ?? '',
    attachmentIds: [],
    draftRev: 0,
    phase: 'plain',
    occurrences: [],
    queue: [],
  }
  const props: OptimizeButtonProps = {
    sessionId: SESSION,
    useInput: selector => selector(inputState),
    inputActions: inputActions(setDraft),
    start,
    startQueued: vi.fn(),
    startInterview: vi.fn(),
    startInterviewQueued: vi.fn(),
    loadRoles: vi.fn(async () => []),
    recommendRoles: vi.fn(async () => []),
    openLibrary: vi.fn(),
    openContext: vi.fn(),
    useOptimization: <T,>(selector: (snapshot: OptimizationSnapshot) => T): T => selector(store.getSnapshot()),
    t,
    ...Object.fromEntries(Object.entries(overrides).filter(([key]) => !['draft', 'state'].includes(key))),
  }
  return { props, start, setDraft }
}

describe('OptimizeButton', () => {
  it('disables without draft text and starts a round once draft exists', () => {
    const { props } = buttonProps({ draft: '   ' })
    const { rerender } = render(<OptimizeButton {...props} />)
    const button = screen.getByRole('button', { name: zh.optimize })
    expect(button.hasAttribute('disabled')).toBe(true)

    const ready = buttonProps({ draft: '帮我写脚本', start: props.start })
    rerender(<OptimizeButton {...ready.props} />)
    const enabled = screen.getByRole('button', { name: zh.optimize })
    expect(enabled.hasAttribute('disabled')).toBe(false)
    enabled.click()
    expect(props.start).toHaveBeenCalledExactlyOnceWith(SESSION, '帮我写脚本', expect.any(Function), undefined)
  })

  it('keeps the optimize tooltip off the main trigger and recommendation chips', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      disconnect() {}
      unobserve() {}
    })
    try {
      const { props } = buttonProps({
        draft: '帮我看看这段代码',
        loadRoles: vi.fn(async () => [{ id: 'imp-code-reviewer', name: '代码评审员' }]),
        recommendRoles: vi.fn(async () => [{ id: 'imp-code-reviewer', name: '代码评审员', score: 9, matched: ['代码'] }]),
      })
      render(<OptimizeButton {...props} />)
      const chip = await waitFor(() => screen.getByRole('button', { name: '推荐角色：代码评审员' }))
      const toolbar = chip.parentElement?.parentElement
      expect(toolbar).not.toBeNull()
      fireEvent.pointerEnter(toolbar!, { pointerType: 'mouse' })
      expect(document.querySelector('[role="tooltip"]')).toBeNull()
      fireEvent.pointerLeave(toolbar!, { pointerType: 'mouse' })
      fireEvent.pointerEnter(screen.getByRole('button', { name: zh.optimize }), { pointerType: 'mouse' })
      expect(document.querySelector('[role="tooltip"]')).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('starts a styled round straight from a recommendation chip', async () => {
    const { props } = buttonProps({
      draft: '帮我看看这段代码',
      loadRoles: vi.fn(async () => [{ id: 'imp-code-reviewer', name: '代码评审员' }]),
      recommendRoles: vi.fn(async () => [{ id: 'imp-code-reviewer', name: '代码评审员', score: 9, matched: ['代码'] }]),
    })
    render(<OptimizeButton {...props} />)
    const chip = await waitFor(() => screen.getByRole('button', { name: '推荐角色：代码评审员' }))
    fireEvent.click(chip)
    expect(props.start).toHaveBeenCalledExactlyOnceWith(SESSION, '帮我看看这段代码', expect.any(Function), 'imp-code-reviewer')
  })

  it('styles the first queued item straight from a recommendation chip when the draft is empty', async () => {
    const queueItem = { id: 'msg-9' as never, role: 'user', content: [{ type: 'text', text: '排队中的请求' }] }
    const startQueued = vi.fn()
    const { props } = buttonProps({
      draft: '',
      startQueued,
      loadRoles: vi.fn(async () => [{ id: 'imp-code-reviewer', name: '代码评审员' }]),
      recommendRoles: vi.fn(async () => [{ id: 'imp-code-reviewer', name: '代码评审员', score: 9, matched: ['请求'] }]),
    })
    const queuedProps: OptimizeButtonProps = { ...props, useInput: selector => selector({
      draft: '', attachmentIds: [], draftRev: 0, phase: 'plain', occurrences: [], queue: [queueItem],
    } as never) }
    render(<OptimizeButton {...queuedProps} />)
    const chip = await waitFor(() => screen.getByRole('button', { name: '推荐角色：代码评审员' }))
    fireEvent.click(chip)
    expect(startQueued).toHaveBeenCalledExactlyOnceWith(SESSION, 'msg-9', '排队中的请求', 'imp-code-reviewer')
  })

  it('optimizes the first queued item when the draft is empty', () => {
    const queueItem = { id: 'msg-9' as never, role: 'user', content: [{ type: 'text', text: '排队中的请求' }] }
    const startQueued = vi.fn()
    const { props } = buttonProps({ draft: '', startQueued })
    const queuedProps: OptimizeButtonProps = { ...props, useInput: selector => selector({
      draft: '', attachmentIds: [], draftRev: 0, phase: 'plain', occurrences: [], queue: [queueItem],
    } as never) }
    render(<OptimizeButton {...queuedProps} />)
    const button = screen.getByRole('button', { name: zh.optimize })
    expect(button.hasAttribute('disabled')).toBe(false)
    button.click()
    expect(startQueued).toHaveBeenCalledExactlyOnceWith(SESSION, 'msg-9', '排队中的请求', undefined)
  })

  it('renders a recommendation chip row from context ranking', async () => {
    const { props } = buttonProps({
      draft: '审阅这段 C++ 高性能代码',
      loadRoles: vi.fn(async () => [{ id: 'sys-cpp-systems-engineer', name: 'C++ 高性能系统工程师' }]),
      recommendRoles: vi.fn(async () => [{ id: 'sys-cpp-systems-engineer', name: 'C++ 高性能系统工程师', score: 7, matched: ['c++'] }]),
    })
    render(<OptimizeButton {...props} />)
    const chip = await waitFor(() => screen.getByRole('button', { name: '推荐角色：C++ 高性能系统工程师' }))
    expect(chip.textContent).toContain('C++ 高性能系统工程师')
  })

  it('hides the recommendation chips when the roles listing is empty', () => {
    const { props } = buttonProps({
      draft: '草稿',
      loadRoles: vi.fn(async () => { throw new Error('rolesDir unset') }),
      recommendRoles: vi.fn(async () => [{ id: 'imp-code-reviewer', name: '代码评审员', score: 9, matched: [] }]),
    })
    render(<OptimizeButton {...props} />)
    return waitFor(() => { expect(screen.queryByRole('button', { name: /推荐角色/ })).toBeNull() })
  })

  it('disables while a round for the session is running', () => {
    const { props } = buttonProps({ draft: 'draft', state: { phase: 'running', draft: 'draft', previousAttempts: [], role: undefined, result: undefined, error: undefined, apply: () => {} } })
    render(<OptimizeButton {...props} />)
    expect(screen.getByRole('button', { name: zh.optimize }).hasAttribute('disabled')).toBe(true)
  })

  it('registers a draft replacement that forwards to inputActions.setDraft', () => {
    const { props, start, setDraft } = buttonProps({ draft: 'draft' })
    render(<OptimizeButton {...props} />)
    screen.getByRole('button', { name: zh.optimize }).click()
    for (const call of start.mock.calls) call[2]('替换文本')
    expect(setDraft).toHaveBeenCalledWith('替换文本')
  })
  it('opens the library with a draft insert on the archive button', () => {
    const openLibrary = vi.fn()
    const { props } = buttonProps({ draft: '帮我写脚本', openLibrary })
    render(<OptimizeButton {...props} />)
    screen.getByRole('button', { name: zh.libraryOpen }).click()
    expect(openLibrary).toHaveBeenCalledExactlyOnceWith(SESSION, expect.any(Function))
  })
  it('starts an interview round from the clarify trigger', () => {
    const startInterview = vi.fn()
    const { props } = buttonProps({ draft: '帮我写单片机固件', startInterview })
    render(<OptimizeButton {...props} />)
    screen.getByRole('button', { name: zh.interview }).click()
    expect(startInterview).toHaveBeenCalledExactlyOnceWith(SESSION, '帮我写单片机固件', expect.any(Function))
  })
})

describe('QueueItemOptimizeEntry', () => {
  function entryProps(overrides: Partial<QueueItemOptimizeEntryProps> & {
    state?: OptimizationState | undefined
    item?: QueueItemOptimizeEntryProps['item']
  } = {}): { props: QueueItemOptimizeEntryProps; startQueued: ReturnType<typeof vi.fn> } {
    const store = createOptimizationStore()
    if (overrides.state !== undefined) store.update((draft) => { draft[SESSION] = overrides.state! })
    const startQueued = vi.fn()
    const item = overrides.item ?? { id: 'msg-9' as never, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '排队中的请求' }] }
    const props: QueueItemOptimizeEntryProps = {
      sessionId: SESSION,
      item,
      startQueued,
      useOptimization: <T,>(selector: (snapshot: OptimizationSnapshot) => T): T => selector(store.getSnapshot()),
      t,
      ...Object.fromEntries(Object.entries(overrides).filter(([key]) => !['state', 'item'].includes(key))),
    }
    return { props, startQueued }
  }

  it('starts a queued round for the text-only item on click', () => {
    const { props, startQueued } = entryProps()
    render(<QueueItemOptimizeEntry {...props} />)
    screen.getByRole('button', { name: zh.queueOptimize }).click()
    expect(startQueued).toHaveBeenCalledExactlyOnceWith(SESSION, 'msg-9', '排队中的请求')
  })

  it('renders nothing for an item that is not entirely text blocks', () => {
    const { container } = render(<QueueItemOptimizeEntry {...entryProps({
      item: { id: 'msg-8' as never, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '看图' }, { type: 'image', data: 'x' } as never] },
    }).props} />)
    expect(container.childElementCount).toBe(0)
  })

  it('disables while a round for the session is running', () => {
    const { props } = entryProps({ state: { phase: 'running', draft: 'd', previousAttempts: [], role: undefined, result: undefined, error: undefined, apply: () => {} } })
    render(<QueueItemOptimizeEntry {...props} />)
    expect(screen.getByRole('button', { name: zh.queueOptimize }).hasAttribute('disabled')).toBe(true)
  })
})

const RESULT: PromptOptimizeResult = {
  optimizedText: '优化后的提示词',
  changes: ['补充了输出格式'],
  acceptance: [
    { text: '脚本存在且可运行', kind: 'mechanical', commandTemplate: 'ls script.sh' },
    { text: '与用户确认了日志格式', kind: 'llm' },
  ],
  provider: 'current-route',
  model: 'current-model',
}

function panelProps(state: OptimizationState | undefined, actions: Partial<PreviewPanelProps> = {}): PreviewPanelProps {
  const store = createOptimizationStore()
  if (state !== undefined) store.update((draft) => { draft[SESSION] = state })
  return {
    sessionId: SESSION,
    matched: new PromptOptimizationPreview(SESSION),
    apply: vi.fn(),
    regenerate: vi.fn(),
    regenerateAsSystem: vi.fn(),
    regenerateAsRole: vi.fn(),
    regenerateWithDirection: vi.fn(),
    regenerateCandidates: vi.fn(),
    selectCandidate: vi.fn(),
    distillSkill: vi.fn(async () => ({ name: 'uart-debugging', description: 'd', bytes: 96, targetDir: '/proj/.dsh/skills' })),
    regenerateForced: vi.fn(),
    reInterview: vi.fn(),
    answerInterview: vi.fn(),
    submitInterview: vi.fn(),
    skipInterview: vi.fn(),
    cancel: vi.fn(),
    loadRoles: vi.fn(async () => []),
    verifyCheck: vi.fn(async () => ({ passed: true, exitCode: 0, timedOut: false, output: '', durationMs: 0 })),
    saveToLibrary: vi.fn(async () => {}),
    evolveRole: vi.fn(async () => ({ role: 'imp-code-reviewer', name: '代码评审员', bytes: 96 })),
    useOptimization: <T,>(selector: (snapshot: OptimizationSnapshot) => T): T => selector(store.getSnapshot()),
    t,
    ...actions,
  }
}

const READY: OptimizationState = { phase: 'ready', draft: '原始草稿', previousAttempts: [], role: undefined, result: RESULT, error: undefined, apply: () => {} }

describe('PromptOptimizerSettings', () => {
  const ROLES = [{ id: 'imp-code-reviewer', name: '代码评审员' }, { id: 'qa-engineer', name: '测试工程师' }]

  it('renders the local metrics card from the host aggregate', async () => {
    const summary = {
      adopted: 3, rejected: 1, declined: 2, declineOverridden: 1,
      interviewQuestions: 5, clarifiedRounds: 2, verifyPassed: 4, verifyFailed: 1,
      candidatesRounds: 2, judgedRounds: 2, judgeAverage: 24.5,
      adoptionRate: 0.75, verifyPassRate: 0.8, rows: 17,
    }
    const base = settingsProps()
    const props = { ...base.props, loadMetrics: vi.fn(async () => summary) }
    render(<PromptOptimizerSettings {...props} />)
    const card = await waitFor(() => screen.getByTestId('metrics-card'))
    expect(card.textContent).toContain(zh.settingsMetricsAdoption.replace('{value}', '75%'))
    expect(card.textContent).toContain(zh.settingsMetricsVerify.replace('{value}', '80%'))
    expect(card.textContent).toContain('劝退轮次：2（被推翻 1）')
    expect(card.textContent).toContain('澄清问题 5 个，带澄清改写 2 轮')
    expect(card.textContent).toContain('多候选 2 轮，推荐候选平均分 24.5')
  })

  function settingsProps(section: { defaultRole?: string } = {}, roles: readonly { id: string; name: string }[] = ROLES): {
    props: PromptOptimizerSettingsProps
    scope: ReturnType<typeof stubConfigForm<PromptOptimizerSettingsSection>>
    form: PromptOptimizerSettingsForm
  } {
    const scope = stubConfigForm<PromptOptimizerSettingsSection>()
    scope.publish({ status: 'ready', value: section, base: {}, user: {}, writable: true, revision: 7 })
    const form = new PromptOptimizerSettingsForm(scope.scope)
    const { hooks, ...actions } = form.inject()
    const props = {
      view: 'page' as const, ...actions,
      loadRoles: vi.fn(async () => roles),
      loadMetrics: vi.fn(async () => EMPTY_METRICS),
      useSettingsForm: bindSnapshotSelector(hooks.settingsForm),
      t,
    } as PromptOptimizerSettingsProps
    return { props, scope, form }
  }

  it('offers the listed roles and stages a picked default until the save', async () => {
    const { props, scope } = settingsProps()
    render(<PromptOptimizerSettings {...props} />)
    const select = await waitFor(() => screen.getByLabelText(zh.settingsDefaultRole))
    expect(select.textContent).toContain(zh.roleNone)
    expect(select.textContent).toContain('代码评审员')
    fireEvent.change(select, { target: { value: 'imp-code-reviewer' } })
    screen.getByRole('button', { name: zh.settingsSave }).click()
    await waitFor(() => { expect(scope.mutate).toHaveBeenCalledExactlyOnceWith(
      [{ op: 'set', path: ['defaultRole'], value: 'imp-code-reviewer' }], 7,
    ) })
  })

  it('marks a stored slug that no longer resolves as unavailable', async () => {
    const { props } = settingsProps({ defaultRole: 'imp-gone' }, [{ id: 'qa-engineer', name: '测试工程师' }])
    render(<PromptOptimizerSettings {...props} />)
    const select = await waitFor(() => screen.getByLabelText(zh.settingsDefaultRole))
    expect(select.textContent).toContain(zh.settingsRoleUnavailableOption.replace('{role}', 'imp-gone'))
    expect(select).toHaveProperty('value', 'imp-gone')
  })

  it('reports the roles listing failure with rolesDir guidance, without blocking the form', async () => {
    const { props } = settingsProps()
    ;(props.loadRoles as unknown as ReturnType<typeof vi.fn>) = vi.fn(async () => { throw new Error('rolesDir unset') })
    render(<PromptOptimizerSettings {...props} />)
    await waitFor(() => { expect(screen.getByText(zh.settingsRolesDirGuide)).toBeTruthy() })
    expect(screen.getByLabelText(zh.settingsDefaultRole).textContent).toContain(zh.settingsRolesPlaceholder)
    expect(screen.getByRole('button', { name: zh.settingsSave })).toBeTruthy()
  })

  it('shows the disabled placeholder and the guidance when the listing resolves no roles', async () => {
    const { props } = settingsProps({}, [])
    render(<PromptOptimizerSettings {...props} />)
    const select = screen.getByLabelText(zh.settingsDefaultRole)
    await waitFor(() => { expect(select.textContent).toContain(zh.settingsRolesPlaceholder) })
    expect(screen.getByText(zh.settingsRolesDirGuide)).toBeTruthy()
    expect(screen.getByRole('option', { name: zh.settingsRolesPlaceholder }).hasAttribute('disabled')).toBe(true)
  })

  it('renders neither the placeholder nor the guidance once roles are listed', async () => {
    const { props } = settingsProps()
    render(<PromptOptimizerSettings {...props} />)
    const select = screen.getByLabelText(zh.settingsDefaultRole)
    await waitFor(() => { expect(select.textContent).toContain('代码评审员') })
    expect(select.textContent).not.toContain(zh.settingsRolesPlaceholder)
    expect(screen.queryByText(zh.settingsRolesDirGuide)).toBeNull()
  })
})

describe('PreviewPanel', () => {
  it('renders nothing without session state', () => {
    const { container } = render(<PreviewPanel {...panelProps(undefined)} />)
    expect(container.childElementCount).toBe(0)
  })

  it('shows both texts, the change notes, and applies the accepted result', () => {
    const apply = vi.fn()
    render(<PreviewPanel {...panelProps(READY, { apply })} />)
    expect(screen.getByTestId('optimization-original').textContent).toBe('原始草稿')
    expect(screen.getByTestId('optimization-result').textContent).toBe('优化后的提示词')
    expect(screen.getByTestId('optimization-changes').textContent).toContain('补充了输出格式')
    screen.getByRole('button', { name: new RegExp(zh.apply) }).click()
    expect(apply).toHaveBeenCalledExactlyOnceWith(SESSION)
  })

  it('shows the skill hints that conditioned the round', () => {
    render(<PreviewPanel {...panelProps({ ...READY, result: { ...RESULT, skills: ['dsh-pre-push-checks', 'xget'] } })} />)
    expect(screen.getByTestId('optimization-skills').textContent)
      .toBe('参考技能：dsh-pre-push-checks, xget')
  })

  it('omits the skill line when the round had no hints', () => {
    render(<PreviewPanel {...panelProps(READY)} />)
    expect(screen.queryByTestId('optimization-skills')).toBeNull()
  })

  it('annotates mechanical acceptance criteria with their check command', () => {
    render(<PreviewPanel {...panelProps(READY)} />)
    const acceptance = screen.getByTestId('optimization-acceptance')
    expect(acceptance.textContent).toContain('脚本存在且可运行（命令核验：ls script.sh）')
    expect(acceptance.textContent).toContain('与用户确认了日志格式（人工核验）')
    expect(screen.getByTestId('criterion-check').textContent).toContain(zh.verifyNotice)
  })

  it('omits the acceptance list for a criterion-free result', () => {
    render(<PreviewPanel {...panelProps({ ...READY, result: { ...RESULT, acceptance: [] } })} />)
    expect(screen.queryByTestId('optimization-acceptance')).toBeNull()
  })

  it('carries the running state without an apply button enabled', () => {
    const running: OptimizationState = { phase: 'running', draft: 'd', previousAttempts: [], role: undefined, result: undefined, error: undefined, apply: () => {} }
    render(<PreviewPanel {...panelProps(running)} />)
    expect(screen.getByTestId('optimization-pending').textContent).toBe(zh.optimizing)
    expect(screen.getByRole('button', { name: new RegExp(zh.apply) }).hasAttribute('disabled')).toBe(true)
  })

  it('reports failure and offers regenerate', () => {
    const regenerate = vi.fn()
    const failed: OptimizationState = { phase: 'failed', draft: 'd', previousAttempts: [], role: undefined, result: undefined, error: '断网', apply: () => {} }
    render(<PreviewPanel {...panelProps(failed, { regenerate })} />)
    expect(screen.getByTestId('optimization-error').textContent).toContain('断网')
    screen.getByRole('button', { name: new RegExp(zh.regenerate) }).click()
    expect(regenerate).toHaveBeenCalledExactlyOnceWith(SESSION)
  })

  it('falls back to the role badge for a role-styled round when no roles are listed', () => {
    render(<PreviewPanel {...panelProps({ ...READY, role: 'imp-code-reviewer' })} />)
    expect(screen.getByTestId('optimization-role').textContent).toBe('角色风格：imp-code-reviewer')
  })

  it('omits the role-evolution button when the round used no role', () => {
    render(<PreviewPanel {...panelProps(READY)} />)
    expect(screen.queryByRole('button', { name: zh.evolveRole })).toBeNull()
  })

  it('evolves the used role on demand, reports the new name, and reloads roles', async () => {
    const evolveRole = vi.fn(async () => ({ role: 'imp-code-reviewer', name: '资深代码评审员', bytes: 420 }))
    const loadRoles = vi.fn(async () => [{ id: 'imp-code-reviewer', name: '代码评审员' }])
    render(<PreviewPanel {...panelProps({ ...READY, role: 'imp-code-reviewer' }, { evolveRole, loadRoles })} />)
    fireEvent.click(screen.getByRole('button', { name: zh.evolveRole }))
    await waitFor(() => { expect(screen.getByTestId('evolve-role-done').textContent).toBe('已更新角色：资深代码评审员') })
    expect(evolveRole).toHaveBeenCalledExactlyOnceWith(SESSION, 'imp-code-reviewer', '原始草稿', '优化后的提示词')
    await waitFor(() => { expect(loadRoles).toHaveBeenCalledTimes(2) })
  })

  it('reports a role-evolution failure as a status line', async () => {
    const evolveRole = vi.fn(async () => { throw new Error('no adapter') })
    render(<PreviewPanel {...panelProps({ ...READY, role: 'imp-code-reviewer' }, { evolveRole })} />)
    fireEvent.click(screen.getByRole('button', { name: zh.evolveRole }))
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe(zh.evolveRoleFailed) })
  })

  it('stages the rewritten definition for review instead of writing on the first call', async () => {
    const definition = '# 代码评审员\n待确认的新定义'
    const evolveRole = vi.fn(async () => ({ role: 'imp-code-reviewer', name: '资深代码评审员', bytes: 420, pendingDefinition: definition }))
    render(<PreviewPanel {...panelProps({ ...READY, role: 'imp-code-reviewer' }, { evolveRole })} />)
    fireEvent.click(screen.getByRole('button', { name: zh.evolveRole }))
    await waitFor(() => { expect(screen.getByTestId('evolve-review-definition').textContent).toBe(definition) })
    expect(evolveRole).toHaveBeenCalledExactlyOnceWith(SESSION, 'imp-code-reviewer', '原始草稿', '优化后的提示词')
    expect(screen.queryByTestId('evolve-role-done')).toBeNull()
    expect(screen.getByRole('button', { name: zh.evolveConfirm })).toBeTruthy()
    expect(screen.getByRole('button', { name: zh.evolveDiscard })).toBeTruthy()
    expect(screen.getByRole('button', { name: zh.evolveRole }).hasAttribute('disabled')).toBe(true)
  })

  it('writes only when the review is confirmed by a second confirm call', async () => {
    const definition = '# 代码评审员\n待确认的新定义'
    const evolveRole = vi.fn(async (...args: unknown[]) => args[4] === true
      ? { role: 'imp-code-reviewer', name: '资深代码评审员', bytes: 420 }
      : { role: 'imp-code-reviewer', name: '资深代码评审员', bytes: 420, pendingDefinition: definition })
    render(<PreviewPanel {...panelProps({ ...READY, role: 'imp-code-reviewer' }, { evolveRole })} />)
    fireEvent.click(screen.getByRole('button', { name: zh.evolveRole }))
    await waitFor(() => { expect(screen.getByTestId('evolve-review-definition').textContent).toBe(definition) })
    fireEvent.click(screen.getByRole('button', { name: zh.evolveConfirm }))
    await waitFor(() => { expect(screen.getByTestId('evolve-role-done').textContent).toBe('已更新角色：资深代码评审员') })
    expect(evolveRole).toHaveBeenCalledTimes(2)
    expect(evolveRole).toHaveBeenNthCalledWith(2, SESSION, 'imp-code-reviewer', '原始草稿', '优化后的提示词', true)
    expect(screen.queryByTestId('evolve-review')).toBeNull()
  })

  it('discards the staged review without a confirm call', async () => {
    const definition = '# 代码评审员\n待确认的新定义'
    const evolveRole = vi.fn(async () => ({ role: 'imp-code-reviewer', name: '资深代码评审员', bytes: 420, pendingDefinition: definition }))
    render(<PreviewPanel {...panelProps({ ...READY, role: 'imp-code-reviewer' }, { evolveRole })} />)
    fireEvent.click(screen.getByRole('button', { name: zh.evolveRole }))
    await waitFor(() => { expect(screen.getByTestId('evolve-review-definition').textContent).toBe(definition) })
    fireEvent.click(screen.getByRole('button', { name: zh.evolveDiscard }))
    expect(screen.queryByTestId('evolve-review')).toBeNull()
    expect(evolveRole).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('evolve-role-done')).toBeNull()
    expect(screen.getByRole('button', { name: zh.evolveRole }).hasAttribute('disabled')).toBe(false)
  })

  it('offers the header role picker and re-runs the round on change', async () => {
    const regenerateAsRole = vi.fn()
    const loadRoles = vi.fn(async () => [
      { id: 'imp-code-reviewer', name: '代码评审员' },
      { id: 'qa-engineer', name: '测试工程师' },
    ])
    render(<PreviewPanel {...panelProps(READY, { regenerateAsRole, loadRoles })} />)
    const select = await waitFor(() => screen.getByLabelText(zh.roleLabel))
    expect(select.textContent).toContain(zh.roleNone)
    expect(select.textContent).toContain('代码评审员')
    expect(select.textContent).toContain('测试工程师')
    fireEvent.change(select, { target: { value: 'qa-engineer' } })
    expect(regenerateAsRole).toHaveBeenCalledExactlyOnceWith(SESSION, 'qa-engineer')
    fireEvent.change(select, { target: { value: '' } })
    expect(regenerateAsRole).toHaveBeenLastCalledWith(SESSION, undefined)
  })

  it('marks the resolved role selected in the picker', async () => {
    const loadRoles = vi.fn(async () => [{ id: 'imp-code-reviewer', name: '代码评审员' }])
    render(<PreviewPanel {...panelProps({ ...READY, role: 'imp-code-reviewer' }, { loadRoles })} />)
    const select = await waitFor(() => screen.getByLabelText(zh.roleLabel))
    expect(select).toHaveProperty('value', 'imp-code-reviewer')
  })

  it('disables the picker while a round is running', async () => {
    const running: OptimizationState = { phase: 'running', draft: 'd', previousAttempts: [], role: 'imp-code-reviewer', result: undefined, error: undefined, apply: () => {} }
    const loadRoles = vi.fn(async () => [{ id: 'imp-code-reviewer', name: '代码评审员' }])
    render(<PreviewPanel {...panelProps(running, { loadRoles })} />)
    const select = await waitFor(() => screen.getByLabelText(zh.roleLabel))
    expect(select.hasAttribute('disabled')).toBe(true)
  })

  /** Roles-heavy listing: the first two are architects, the rest are plain workers. */
  function burstRoles(count: number): { id: string; name: string }[] {
    return Array.from({ length: count }, (_, index) => index < 2
      ? { id: `sys-architect-${index}`, name: `架构师${index}` }
      : { id: `dev-worker-${index}`, name: `码农${index}` })
  }

  // jsdom's .focus() dispatches no event; React's onFocus listens for bubbled focusin.
  function focusInput(input: HTMLElement): void {
    fireEvent(input, new window.FocusEvent('focusin', { bubbles: true }))
  }

  it('keeps the native select at exactly the threshold of 60 roles', async () => {
    const loadRoles = vi.fn(async () => burstRoles(60))
    render(<PreviewPanel {...panelProps(READY, { loadRoles })} />)
    const select = await waitFor(() => screen.getByLabelText(zh.roleLabel))
    expect(select.tagName).toBe('SELECT')
    expect(screen.getAllByRole('option')).toHaveLength(61)
  })

  it('swaps to the filterable picker past 60 roles and narrows by name or slug', async () => {
    const loadRoles = vi.fn(async () => burstRoles(61))
    render(<PreviewPanel {...panelProps(READY, { loadRoles })} />)
    const input = await waitFor(() => screen.getByLabelText(zh.roleLabel))
    expect(input.tagName).toBe('INPUT')
    focusInput(input)
    expect(screen.getAllByRole('option')).toHaveLength(62)
    fireEvent.change(input, { target: { value: 'ARCHITECT-1' } })
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['架构师1'])
    fireEvent.change(input, { target: { value: '架构师' } })
    expect(screen.getAllByRole('option').map(option => option.textContent)).toEqual(['架构师0', '架构师1'])
    fireEvent.change(input, { target: { value: '' } })
    expect(screen.getAllByRole('option')).toHaveLength(62)
    fireEvent.change(input, { target: { value: '架构师' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect((input as HTMLInputElement).value).toBe('')
    expect(screen.getAllByRole('option')).toHaveLength(62)
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('option')).toBeNull()
  })

  it('moves the active option with arrows and commits it with Enter', async () => {
    const regenerateAsRole = vi.fn()
    const loadRoles = vi.fn(async () => burstRoles(61))
    render(<PreviewPanel {...panelProps(READY, { regenerateAsRole, loadRoles })} />)
    const input = await waitFor(() => screen.getByLabelText(zh.roleLabel))
    fireEvent.change(input, { target: { value: 'architect' } })
    const narrowed = screen.getAllByRole('option')
    expect(narrowed).toHaveLength(2)
    expect(narrowed[0].getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(screen.getAllByRole('option')[1].getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(input, { key: 'ArrowUp' })
    expect(screen.getAllByRole('option')[0].getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(regenerateAsRole).toHaveBeenCalledExactlyOnceWith(SESSION, 'sys-architect-1')
  })

  it('keeps the no-role entry reachable and maps it to undefined', async () => {
    const regenerateAsRole = vi.fn()
    const loadRoles = vi.fn(async () => burstRoles(61))
    render(<PreviewPanel {...panelProps(READY, { regenerateAsRole, loadRoles })} />)
    const input = await waitFor(() => screen.getByLabelText(zh.roleLabel))
    focusInput(input)
    const options = screen.getAllByRole('option')
    expect(options[0].textContent).toBe(zh.roleNone)
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(screen.getAllByRole('option')[0].getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(regenerateAsRole).toHaveBeenCalledExactlyOnceWith(SESSION, undefined)
  })

  it('picks a filtered role with the mouse without losing the list to blur', async () => {
    const regenerateAsRole = vi.fn()
    const loadRoles = vi.fn(async () => burstRoles(61))
    render(<PreviewPanel {...panelProps(READY, { regenerateAsRole, loadRoles })} />)
    const input = await waitFor(() => screen.getByLabelText(zh.roleLabel))
    fireEvent.change(input, { target: { value: 'dev-worker-7' } })
    fireEvent.mouseDown(screen.getAllByRole('option')[0])
    expect(regenerateAsRole).toHaveBeenCalledExactlyOnceWith(SESSION, 'dev-worker-7')
  })

  it('disables the filterable picker while a round is running', async () => {
    const running: OptimizationState = { phase: 'running', draft: 'd', previousAttempts: [], role: undefined, result: undefined, error: undefined, apply: () => {} }
    const loadRoles = vi.fn(async () => burstRoles(61))
    render(<PreviewPanel {...panelProps(running, { loadRoles })} />)
    const input = await waitFor(() => screen.getByLabelText(zh.roleLabel))
    expect(input.tagName).toBe('INPUT')
    expect(input.hasAttribute('disabled')).toBe(true)
    expect(screen.queryByRole('option')).toBeNull()
  })

  it('ignores picker keys while an IME composition confirms its candidate', async () => {
    const regenerateAsRole = vi.fn()
    const loadRoles = vi.fn(async () => burstRoles(61))
    render(<PreviewPanel {...panelProps(READY, { regenerateAsRole, loadRoles })} />)
    const input = await waitFor(() => screen.getByLabelText(zh.roleLabel))
    fireEvent.change(input, { target: { value: '架构师' } })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(regenerateAsRole).not.toHaveBeenCalled()
    expect(screen.getAllByRole('option')).toHaveLength(2)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(regenerateAsRole).toHaveBeenCalledExactlyOnceWith(SESSION, 'sys-architect-1')
  })

  it('renders a disabled empty-state row when nothing matches the filter', async () => {
    const loadRoles = vi.fn(async () => burstRoles(61))
    render(<PreviewPanel {...panelProps(READY, { loadRoles })} />)
    const input = await waitFor(() => screen.getByLabelText(zh.roleLabel))
    fireEvent.change(input, { target: { value: 'zzz-no-such-role' } })
    const empty = screen.getByRole('option')
    expect(empty.textContent).toBe(zh.roleNoMatches)
    expect(empty.getAttribute('aria-disabled')).toBe('true')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByRole('option').textContent).toBe(zh.roleNoMatches)
  })

  it('omits the changes list and notes its absence for a note-free result', () => {
    render(<PreviewPanel {...panelProps({ ...READY, result: { ...RESULT, changes: [] } })} />)
    expect(screen.queryByTestId('optimization-changes')).toBeNull()
    expect(screen.getByText(zh.emptyChanges).textContent).toBe(zh.emptyChanges)
  })

  it('cancels through the dismiss verb', () => {
    const cancel = vi.fn()
    render(<PreviewPanel {...panelProps(READY, { cancel })} />)
    screen.getByRole('button', { name: zh.cancel }).click()
    expect(cancel).toHaveBeenCalledExactlyOnceWith(SESSION)
  })

  it('renders critique revisions when a system-mode result carries them', () => {
    render(<PreviewPanel {...panelProps({ ...READY, result: { ...RESULT, critique: ['消除了模糊表述'] } })} />)
    expect(screen.getByTestId('optimization-critique').textContent).toContain('评审修订：消除了模糊表述')
  })

  it('copies every critique entry in display order without the display prefix', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(<PreviewPanel {...panelProps({ ...READY, result: { ...RESULT, critique: ['第一条', '第二条'] } })} />)
    fireEvent.click(screen.getByRole('button', { name: zh.copyCritique }))
    await waitFor(() => { expect(writeText).toHaveBeenCalledExactlyOnceWith('- 第一条\n- 第二条') })
  })

  it('omits the copy button when the critique list is empty', () => {
    render(<PreviewPanel {...panelProps({ ...READY, result: { ...RESULT, critique: [] } })} />)
    expect(screen.queryByTestId('optimization-critique')).toBeNull()
    expect(screen.queryByRole('button', { name: zh.copyCritique })).toBeNull()
  })

  it('notes a clipboard failure without crashing', async () => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn(async () => { throw new Error('denied') }) },
      configurable: true,
    })
    render(<PreviewPanel {...panelProps({ ...READY, result: { ...RESULT, critique: ['一条'] } })} />)
    fireEvent.click(screen.getByRole('button', { name: zh.copyCritique }))
    await waitFor(() => { expect(screen.getByTestId('critique-copy-error').textContent).toBe(zh.copyCritiqueFailed) })
  })

  it('reruns the same draft through the system-prompt loop on demand', () => {
    const regenerateAsSystem = vi.fn()
    render(<PreviewPanel {...panelProps(READY, { regenerateAsSystem })} />)
    screen.getByRole('button', { name: zh.optimizeAsSystem }).click()
    expect(regenerateAsSystem).toHaveBeenCalledExactlyOnceWith(SESSION)
  })

  it('saves the accepted result to the library on demand', async () => {
    const saveToLibrary = vi.fn(async () => {})
    render(<PreviewPanel {...panelProps(READY, { saveToLibrary })} />)
    screen.getByTestId('save-library').click()
    await waitFor(() => { expect(screen.getByTestId('save-library').textContent).toBe(zh.savedLibrary) })
    expect(saveToLibrary).toHaveBeenCalledExactlyOnceWith(SESSION, '优化后的提示词', '优化后的提示词')
  })

  it('surfaces a library save failure inline', async () => {
    const saveToLibrary = vi.fn(async () => { throw new Error('没有存储域') })
    render(<PreviewPanel {...panelProps(READY, { saveToLibrary })} />)
    screen.getByTestId('save-library').click()
    await waitFor(() => { expect(screen.getByTestId('library-error').textContent).toContain('没有存储域') })
    expect(screen.getByTestId('save-library').textContent).toBe(zh.saveLibrary)
  })

  it('keeps the run button disabled until every placeholder is filled', () => {
    const templated: OptimizationState = {
      ...READY,
      result: { ...RESULT, acceptance: [{ text: '脚本能跑通', kind: 'mechanical', commandTemplate: 'python <script>.py' }] },
    }
    render(<PreviewPanel {...panelProps(templated)} />)
    expect(screen.getByRole('button', { name: zh.runCheck }).hasAttribute('disabled')).toBe(true)
    fireEvent.change(screen.getByLabelText('script'), { target: { value: 'main.py' } })
    expect(screen.getByRole('button', { name: zh.runCheck }).hasAttribute('disabled')).toBe(false)
  })

  it('fills command placeholders, runs the check, and shows the pass badge', async () => {
    const verifyCheck = vi.fn(async () => ({ passed: true, exitCode: 0, timedOut: false, output: '$ python main.py run.log\nok', durationMs: 4 }))
    const templated: OptimizationState = {
      ...READY,
      result: { ...RESULT, acceptance: [{ text: '脚本能跑通', kind: 'mechanical', commandTemplate: 'python <script>.py <log_file>' }] },
    }
    render(<PreviewPanel {...panelProps(templated, { verifyCheck })} />)
    fireEvent.change(screen.getByLabelText('script'), { target: { value: 'main' } })
    fireEvent.change(screen.getByLabelText('log_file'), { target: { value: 'run.log' } })
    screen.getByRole('button', { name: zh.runCheck }).click()
    await waitFor(() => { expect(screen.getByTestId('criterion-check-result').textContent).toBe(zh.checkPassed) })
    expect(verifyCheck).toHaveBeenCalledExactlyOnceWith(SESSION, '脚本能跑通', 'python main.py run.log')
    expect(screen.getByTestId('criterion-check-output').textContent).toContain('ok')
  })

  it('shows a failed badge for a nonzero exit', async () => {
    const verifyCheck = vi.fn(async () => ({ passed: false, exitCode: 2, timedOut: false, output: '$ ls missing.sh\nls: missing.sh: No such file', durationMs: 3 }))
    render(<PreviewPanel {...panelProps(READY, { verifyCheck })} />)
    screen.getByRole('button', { name: zh.runCheck }).click()
    await waitFor(() => { expect(screen.getByTestId('criterion-check-result').textContent).toBe(zh.checkFailed) })
  })

  it('surfaces the safety-policy block as an alert while the command stays visible', async () => {
    const verifyCheck = vi.fn(async () => {
      throw Object.assign(
        new Error('prompt-optimizer: check command rejected by safety policy: network egress'),
        { code: 'prompt-optimizer/verify-blocked' },
      )
    })
    render(<PreviewPanel {...panelProps(READY, { verifyCheck })} />)
    expect(screen.getByTestId('criterion-check-command').textContent).toBe('ls script.sh')
    screen.getByRole('button', { name: zh.runCheck }).click()
    await waitFor(() => { expect(screen.getByTestId('criterion-check-blocked').textContent).toBe(zh.checkBlocked) })
    expect(screen.getByRole('alert').textContent).toBe(zh.checkBlocked)
    expect(screen.getByTestId('criterion-check').textContent).toContain('network egress')
  })

  it('offers direction chips that rerun with the picked direction', () => {
    const regenerateWithDirection = vi.fn()
    render(<PreviewPanel {...panelProps(READY, { regenerateWithDirection })} />)
    fireEvent.click(screen.getByTestId('direction-concise'))
    expect(regenerateWithDirection).toHaveBeenCalledExactlyOnceWith(SESSION, 'concise')
  })

  it('marks the active direction chip from the round result and hides chips while running', () => {
    const directed: OptimizationState = { ...READY, result: { ...RESULT, direction: 'structured' } }
    render(<PreviewPanel {...panelProps(directed)} />)
    expect(screen.getByTestId('direction-structured').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByTestId('direction-concise').getAttribute('aria-pressed')).toBe('false')

    const running: OptimizationState = { phase: 'running', draft: 'd', previousAttempts: [], role: undefined, result: undefined, error: undefined, apply: () => {} }
    cleanup()
    render(<PreviewPanel {...panelProps(running)} />)
    expect(screen.queryByTestId('optimization-directions')).toBeNull()
  })

  it('renders interview questions, records picks, and submits the round', () => {
    const answerInterview = vi.fn(), submitInterview = vi.fn(), skipInterview = vi.fn()
    const interviewing: OptimizationState = {
      phase: 'interviewing', draft: '帮我写单片机固件', previousAttempts: [], role: undefined,
      questions: [{ text: '目标芯片型号？', options: ['STM32F103', 'ESP32'] }], answers: {},
      result: undefined, error: undefined, apply: () => {},
    }
    render(<PreviewPanel {...panelProps(interviewing, { answerInterview, submitInterview, skipInterview })} />)

    expect(screen.getByText('目标芯片型号？')).toBeTruthy()
    screen.getByRole('button', { name: 'ESP32' }).click()
    expect(answerInterview).toHaveBeenCalledExactlyOnceWith(SESSION, 0, 'ESP32')

    screen.getByTestId('interview-submit').click()
    expect(submitInterview).toHaveBeenCalledExactlyOnceWith(SESSION)

    screen.getByTestId('interview-skip').click()
    expect(skipInterview).toHaveBeenCalledExactlyOnceWith(SESSION)
    expect(screen.queryByTestId('optimization-directions')).toBeNull()
  })

  it('shows the clarify-again action on a completed round', () => {
    const reInterview = vi.fn()
    render(<PreviewPanel {...panelProps(READY, { reInterview })} />)
    screen.getByTestId('reinterview').click()
    expect(reInterview).toHaveBeenCalledExactlyOnceWith(SESSION)
  })
})

const LIBRARY_ENTRY = {
  id: 'entry-1',
  title: '登录页提示词',
  text: '目标：实现登录页',
  createdAt: '2026-10-24T12:34:56.000Z',
  sourceSessionId: 'session-1' as never,
}

function libraryProps(overrides: Partial<LibraryPanelInjected> = {}): LibraryPanelProps {
  const LIBRARY_CHILD: PromptLibraryEntry = {
    id: 'entry-child', title: '登录页 v2', text: '目标：实现登录页面\n带错误处理',
    createdAt: '2026-10-25T09:00:00.000Z', sourceSessionId: 'session-1' as never,
    promptId: 'entry-1', parentVersionId: 'entry-1',
  }
  return {
    sessionId: SESSION,
    matched: new PromptLibraryPreview(SESSION),
    listLibrary: vi.fn(async () => [LIBRARY_CHILD, LIBRARY_ENTRY]),
    deleteLibraryEntry: vi.fn(async () => {}),
    restoreLibraryEntry: vi.fn(async (_session, versionId) => ({ ...LIBRARY_ENTRY, id: versionId, parentVersionId: versionId })),
    exportLibrary: vi.fn(async () => JSON.stringify({ format: 'dsh-prompt-library', schemaVersion: 1, entries: [LIBRARY_ENTRY] }, null, 2)),
    importLibrary: vi.fn(async () => [LIBRARY_ENTRY]),
    insertDraft: vi.fn(),
    reoptimize: vi.fn(),
    closeLibrary: vi.fn(),
    t,
    ...overrides,
  }
}




describe('OptimizeButton context entry', () => {
  it('opens the checkup panel on click', () => {
    const openContext = vi.fn()
    const { props } = buttonProps({ draft: '草稿', openContext })
    render(<OptimizeButton {...props} />)
    screen.getByTestId('open-context').click()
    expect(openContext).toHaveBeenCalledExactlyOnceWith(SESSION)
  })
})

describe('PreviewPanel staleness note', () => {
  it('renders the model-switch notice with both routes', () => {
    render(<PreviewPanel {...panelProps({
      ...READY,
      result: { ...RESULT, systemPromptStale: { from: 'gateway/old-model', to: 'gateway/new-model' } },
    })} />)
    const note = screen.getByTestId('system-stale')
    expect(note.textContent).toContain('gateway/old-model')
    expect(note.textContent).toContain('gateway/new-model')
    expect(note.textContent).toContain(zh.systemPromptStale.slice(0, 6))
  })

  it('stays silent without the flag', () => {
    render(<PreviewPanel {...panelProps(READY)} />)
    expect(screen.queryByTestId('system-stale')).toBeNull()
  })
})

describe('ContextPanel', () => {
  const REPORT = {
    systemPrompt: {
      totalChars: 3000,
      estimatedTokens: 750,
      sections: [{ name: 'identity', chars: 1000, share: 1 / 3 }, { name: 'persona', chars: 2000, share: 2 / 3 }],
    },
    skills: { count: 5, modelInvocable: 4, scannedBodies: 2, totalBodyChars: 800 },
    findings: [{ kind: 'stale-skill-reference', subject: 'ref-skill', detail: 'references "gone.md", which does not exist' }],
  }

  function contextProps(overrides: Record<string, unknown> = {}) {
    return {
      sessionId: SESSION,
      matched: new PromptContextPreview(SESSION),
      contextCheck: vi.fn(async () => REPORT),
      contextFix: vi.fn(async () => ({
        kind: 'stale-skill-reference', subject: 'ref-skill', advisory: false,
        proposal: 'repaired body', targetFile: '/proj/.dsh/skills/ref-skill/SKILL.md',
      })),
      listEvalCases: vi.fn(async () => ({ cases: [], counts: { optimization: 0, validation: 0, test: 0 } })),
      listEvalSignals: vi.fn(async () => ({ signals: [] })),
      saveEvalCase: vi.fn(async () => ({
        id: 'case-1', title: 'case', prompt: 'prompt', split: 'optimization', assertions: [],
        createdAt: '2026-10-24T12:34:56.000Z', updatedAt: '2026-10-24T12:34:56.000Z',
      })),
      deleteEvalCase: vi.fn(async () => {}),
      evaluateCase: vi.fn(async () => ({
        id: 'signal-deterministic', caseId: 'case-1', kind: 'deterministic', passed: true,
        split: 'optimization', createdAt: '2026-10-24T12:34:56.000Z',
      })),
      judgeCase: vi.fn(async () => ({
        id: 'signal-model', caseId: 'case-1', kind: 'model-prompt-quality', score: 80,
        split: 'optimization', createdAt: '2026-10-24T12:34:56.000Z',
      })),
      evolveFromEval: vi.fn(async (_session, candidatePrompt) => ({
        candidatePrompt, steps: [], calls: 0, stoppedBy: 'no-optimization-cases', validationSignals: [],
      })),
      reportHumanEval: vi.fn(async (_session, caseId, score) => ({
        id: 'signal-human', caseId, kind: 'human', score, split: 'optimization', createdAt: '2026-10-24T12:34:56.000Z',
      })),
      closeContext: vi.fn(),
      t,
      ...overrides,
    } as never
  }

  it('renders the sizing report and localized findings', async () => {
    render(<ContextPanel {...contextProps()} />)
    const system = await waitFor(() => screen.getByTestId('context-system'))
    expect(system.textContent).toContain(zh.contextSystemTitle)
    expect(system.textContent).toContain('identity：1000 字符（33%）')
    expect(screen.getByTestId('context-skills').textContent).toContain('技能 5 个')
    const findings = screen.getByTestId('context-findings')
    expect(findings.textContent).toContain(zh.findingStaleReference)
    expect(findings.textContent).toContain('ref-skill')
    expect(findings.textContent).toContain('gone.md')
  })

  it('defaults to domain-wide evidence coverage and passes the selected sample count', async () => {
    const runEvalPack = vi.fn(async () => ({
      samples: [], improved: 0, judged: 0, provider: 'provider', model: 'model',
    }))
    render(<ContextPanel {...contextProps({ runEvalPack })} />)
    await waitFor(() => { expect(screen.getByTestId('context-system')).toBeTruthy() })
    const count = screen.getByRole('combobox', { name: zh.evalSampleCount })
    expect((count as HTMLSelectElement).value).toBe('6')
    expect(screen.getByTestId('eval-trigger').textContent).toBe(zh.evalRun.replace('{count}', '6'))

    fireEvent.change(count, { target: { value: '12' } })
    screen.getByTestId('eval-trigger').click()

    await waitFor(() => { expect(runEvalPack).toHaveBeenCalledExactlyOnceWith(SESSION, 12) })
  })

  it('shows the clean state and closes through the injected verb', async () => {
    const closeContext = vi.fn()
    render(<ContextPanel {...contextProps({
      contextCheck: vi.fn(async () => ({ ...REPORT, findings: [] })),
      closeContext,
    })} />)
    await waitFor(() => { expect(screen.getByTestId('context-clean').textContent).toBe(zh.contextNoFindings) })
    screen.getByRole('button', { name: zh.cancel }).click()
    expect(closeContext).toHaveBeenCalledExactlyOnceWith(SESSION)
  })

  it('surfaces a failed scan with a retry', async () => {
    const failing = vi.fn(async () => { throw new Error('skills unreadable') })
    render(<ContextPanel {...contextProps({ contextCheck: failing })} />)
    const error = await waitFor(() => screen.getByTestId('context-error'))
    expect(error.textContent).toContain(zh.contextError.replace('{message}', 'skills unreadable'))
    screen.getByRole('button', { name: zh.contextRerun }).click()
    await waitFor(() => { expect(failing).toHaveBeenCalledTimes(2) })
  })

  it('previews a repair from the finding row and confirms it, then rescans', async () => {
    const finding = REPORT.findings[0]!
    const contextFix = vi.fn(async () => ({
      kind: 'stale-skill-reference', subject: 'ref-skill', advisory: false,
      proposal: 'repaired body', targetFile: '/proj/.dsh/skills/ref-skill/SKILL.md',
    }))
    const contextCheck = vi.fn(async () => REPORT)
    render(<ContextPanel {...contextProps({ contextCheck, contextFix })} />)
    await waitFor(() => { expect(screen.getByTestId('context-findings').textContent).toContain('ref-skill') })

    screen.getByTestId('context-fix-trigger:stale-skill-reference').click()
    await waitFor(() => { expect(screen.getByTestId('context-fix-proposal').textContent).toBe('repaired body') })
    expect(contextFix).toHaveBeenCalledExactlyOnceWith(SESSION, 'stale-skill-reference', finding.subject, finding.detail)

    screen.getByTestId('context-fix-confirm').click()
    await waitFor(() => { expect(contextFix).toHaveBeenCalledTimes(2) })
    expect(contextFix).toHaveBeenLastCalledWith(SESSION, 'stale-skill-reference', finding.subject, finding.detail, true)
    await waitFor(() => { expect(screen.getByTestId('context-fix-done').textContent).toBe(zh.contextFixDone) })
    await waitFor(() => { expect(contextCheck).toHaveBeenCalledTimes(2) })
  })

  it('renders an advisory repair with copy-only actions and no confirm button', async () => {
    const contextFix = vi.fn(async () => ({
      kind: 'duplicate-section', subject: 'left ≈ right', advisory: true, proposal: 'merged section text',
    }))
    render(<ContextPanel {...contextProps({
      contextCheck: vi.fn(async () => ({ ...REPORT, findings: [{ kind: 'duplicate-section', subject: 'left ≈ right', detail: 'word overlap 85%' }] })),
      contextFix,
    })} />)
    await waitFor(() => { expect(screen.getByTestId('context-findings').textContent).toContain('left ≈ right') })

    screen.getByTestId('context-fix-trigger:duplicate-section').click()
    await waitFor(() => { expect(screen.getByTestId('context-fix-proposal').textContent).toBe('merged section text') })
    expect(screen.getByTestId('context-fix').textContent).toContain(zh.contextFixAdvisory.slice(0, 6))
    expect(screen.getByRole('button', { name: zh.contextFixCopy })).toBeTruthy()
    expect(screen.queryByTestId('context-fix-confirm')).toBeNull()
  })
})

describe('PreviewPanel distillation', () => {
  const DISTILL = { name: 'uart-debugging', description: 'Draft UART debugging prompts', bytes: 210, targetDir: '/proj/.dsh/skills' }

  it('renders the suggestion with a trigger only when the host suggested it', () => {
    render(<PreviewPanel {...panelProps({ ...READY, result: { ...RESULT, suggestDistill: true } })} />)
    expect(screen.getByTestId('distill-suggest').textContent).toContain(zh.distillSuggest.slice(0, 8))
    expect(screen.getByTestId('distill-trigger')).toBeTruthy()
    cleanup()
    render(<PreviewPanel {...panelProps(READY)} />)
    expect(screen.queryByTestId('distill-suggest')).toBeNull()
  })

  it('previews the distilled definition and confirms through the two-step flow', async () => {
    const distillSkill = vi.fn(async (_session: never, _draft: string, _optimized: string, _clarifications?: never, confirm?: boolean) =>
      confirm === true
        ? { ...DISTILL }
        : { ...DISTILL, pendingDefinition: '---\nname: uart-debugging\n---\n\n# 技能' })
    render(<PreviewPanel {...panelProps(
      { ...READY, clarifications: [{ question: '芯片？', answer: 'STM32' }], result: { ...RESULT, suggestDistill: true } },
      { distillSkill: distillSkill as never },
    )} />)
    screen.getByTestId('distill-trigger').click()
    const review = await waitFor(() => screen.getByTestId('distill-review'))
    expect(review.textContent).toContain('/proj/.dsh/skills')
    expect(screen.getByTestId('distill-review-definition').textContent).toContain('name: uart-debugging')
    expect(distillSkill).toHaveBeenCalledExactlyOnceWith(SESSION, '原始草稿', '优化后的提示词', [{ question: '芯片？', answer: 'STM32' }], undefined)

    screen.getByTestId('distill-confirm').click()
    await waitFor(() => { expect(screen.getByTestId('distill-done').textContent).toContain('uart-debugging') })
    expect(distillSkill).toHaveBeenLastCalledWith(SESSION, '原始草稿', '优化后的提示词', [{ question: '芯片？', answer: 'STM32' }], undefined, true)
  })

  it('discards a staged definition without writing', async () => {
    const distillSkill = vi.fn(async () => ({ ...DISTILL, pendingDefinition: '---\nname: uart-debugging\n---\n\n# 技能' }))
    render(<PreviewPanel {...panelProps(
      { ...READY, result: { ...RESULT, suggestDistill: true } },
      { distillSkill: distillSkill as never },
    )} />)
    screen.getByTestId('distill-trigger').click()
    await waitFor(() => { expect(screen.getByTestId('distill-review')).toBeTruthy() })
    screen.getByTestId('distill-discard').click()
    await waitFor(() => { expect(screen.queryByTestId('distill-review')).toBeNull() })
    expect(distillSkill).toHaveBeenCalledTimes(1)
  })
})

describe('PreviewPanel candidates', () => {
  const CANDIDATES = [
    { label: 'A', optimizedText: '候选甲', changes: [], acceptance: [], scores: { faithfulness: 8, completeness: 8, clarity: 9 }, total: 25, pareto: true, recommended: false },
    { label: 'B', optimizedText: '候选乙', changes: [], acceptance: [], scores: { faithfulness: 9, completeness: 7, clarity: 9 }, total: 25, pareto: true, recommended: true },
  ]

  it('renders the candidate chips with totals, stars, and per-dimension titles', () => {
    render(<PreviewPanel {...panelProps({
      ...READY,
      candidates: CANDIDATES,
      selectedCandidate: 1,
      result: { ...RESULT, optimizedText: '候选乙' },
    })} />)
    const strip = screen.getByTestId('optimization-candidates')
    expect(strip.textContent).toContain(zh.candidatesLabel)
    const chipA = screen.getByTestId('candidate-A')
    expect(chipA.textContent).toContain('A · 25 ★')
    expect(chipA.getAttribute('title')).toContain('忠实 8')
    expect(screen.getByTestId('candidate-B').getAttribute('aria-pressed')).toBe('true')
    // The recommended candidate mirrors into the result column.
    expect(screen.getByTestId('optimization-result').textContent).toBe('候选乙')
  })

  it('switches the preview result when a candidate is picked', () => {
    const selectCandidate = vi.fn()
    render(<PreviewPanel {...panelProps(
      { ...READY, candidates: CANDIDATES, selectedCandidate: 1 },
      { selectCandidate },
    )} />)
    screen.getByTestId('candidate-A').click()
    expect(selectCandidate).toHaveBeenCalledExactlyOnceWith(SESSION, 0)
  })

  it('triggers a candidates round from the ready footer', () => {
    const regenerateCandidates = vi.fn()
    render(<PreviewPanel {...panelProps(READY, { regenerateCandidates })} />)
    screen.getByRole('button', { name: zh.candidatesTrigger }).click()
    expect(regenerateCandidates).toHaveBeenCalledExactlyOnceWith(SESSION)
  })

  it('notes when the judge round left the candidates unscored', () => {
    render(<PreviewPanel {...panelProps({
      ...READY,
      candidates: [
        { label: 'A', optimizedText: '候选甲', changes: [], acceptance: [], pareto: false, recommended: true },
        { label: 'B', optimizedText: '候选乙', changes: [], acceptance: [], pareto: false, recommended: false },
      ],
      selectedCandidate: 0,
    })} />)
    expect(screen.getByTestId('candidates-unjudged').textContent).toBe(zh.judgeUnavailable)
  })

  it('warns when the selected candidate drops critical constraints', () => {
    render(<PreviewPanel {...panelProps({
      ...READY,
      candidates: [
        { label: 'A', optimizedText: '候选甲', changes: [], acceptance: [], scores: { faithfulness: 5, completeness: 8, clarity: 9 }, total: 22, pareto: false, recommended: true },
        { label: 'B', optimizedText: '候选乙', changes: [], acceptance: [], scores: { faithfulness: 9, completeness: 7, clarity: 9 }, total: 25, pareto: true, recommended: false },
      ],
      selectedCandidate: 0,
      result: { ...RESULT, optimizedText: '候选甲' },
    })} />)
    expect(screen.getByTestId('constraint-retention-warning').textContent)
      .toBe(zh.constraintRetentionWarning.replace('{label}', 'A'))
  })

  it('keeps the retention warning hidden for faithful candidates', () => {
    render(<PreviewPanel {...panelProps({
      ...READY,
      candidates: CANDIDATES,
      selectedCandidate: 0,
      result: { ...RESULT, optimizedText: '候选甲' },
    })} />)
    expect(screen.queryByTestId('constraint-retention-warning')).toBeNull()
  })

  it('keeps the candidates trigger hidden while a round is running', () => {
    render(<PreviewPanel {...panelProps({
      phase: 'running', draft: 'd', previousAttempts: [], role: undefined, result: undefined, error: undefined, apply: () => {},
    })} />)
    expect(screen.queryByRole('button', { name: zh.candidatesTrigger })).toBeNull()
  })
})

describe('LibraryPanel', () => {
  it('lists stored entries, expands one, and shows its stable date label', async () => {
    render(<LibraryPanel {...libraryProps()} />)
    const toggles = await waitFor(() => screen.getAllByTestId('library-entry-toggle'))
    const parent = toggles[1]!
    expect(parent.textContent).toContain(LIBRARY_ENTRY.title)
    expect(parent.textContent).toContain('2026-10-24 12:34')
    expect(parent.textContent).toContain('#1')
    expect(toggles[0]!.textContent).toContain('#2')
    fireEvent.click(parent)
    expect(screen.getByTestId('library-entry-body').textContent).toContain(LIBRARY_ENTRY.text)
  })

  it('inserts a stored entry into the draft', async () => {
    const insertDraft = vi.fn()
    render(<LibraryPanel {...libraryProps({ insertDraft })} />)
    fireEvent.click((await waitFor(() => screen.getAllByTestId('library-entry-toggle')))[1]!)
    screen.getByRole('button', { name: zh.libraryInsert }).click()
    expect(insertDraft).toHaveBeenCalledExactlyOnceWith(SESSION, LIBRARY_ENTRY.text)
  })

  it('starts a re-optimization of a stored entry', async () => {
    const reoptimize = vi.fn()
    render(<LibraryPanel {...libraryProps({ reoptimize })} />)
    fireEvent.click((await waitFor(() => screen.getAllByTestId('library-entry-toggle')))[1]!)
    screen.getByRole('button', { name: zh.libraryReoptimize }).click()
    expect(reoptimize).toHaveBeenCalledExactlyOnceWith(SESSION, LIBRARY_ENTRY.text, LIBRARY_ENTRY.id)
  })

  it('shows the lineage depth badge and a parent diff on the expanded child', async () => {
    render(<LibraryPanel {...libraryProps()} />)
    const toggles = await waitFor(() => screen.getAllByTestId('library-entry-toggle'))
    expect(toggles[0]!.textContent).toContain('#2')
    fireEvent.click(toggles[0]!)
    const diff = screen.getByTestId('library-lineage-diff')
    expect(diff.textContent).toContain('- 目标：实现登录页\n')
    expect(diff.textContent).toContain('+ 目标：实现登录页面\n')
    expect(diff.textContent).toContain('+ 带错误处理')
  })

  it('restores an older version as a new lineage head', async () => {
    const restoreLibraryEntry = vi.fn(async (_session: SessionId, versionId: string) => ({
      ...LIBRARY_ENTRY, id: 'entry-restored', title: '回滚的版本', parentVersionId: 'entry-child', restoredFromVersionId: versionId,
    }))
    render(<LibraryPanel {...libraryProps({ restoreLibraryEntry })} />)
    fireEvent.click((await waitFor(() => screen.getAllByTestId('library-entry-toggle')))[0]!)
    const restore = screen.getAllByTestId('library-restore')[0]!
    fireEvent.click(restore)
    expect(screen.getByRole('button', { name: zh.libraryConfirmRestore })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: zh.libraryConfirmRestore }))
    await waitFor(() => {
      expect(restoreLibraryEntry).toHaveBeenCalledExactlyOnceWith(SESSION, 'entry-child')
    })
    await waitFor(() => {
      expect(screen.getAllByTestId('library-entry-toggle')).toHaveLength(3)
      expect(screen.getAllByTestId('library-entry-toggle')[0]!.textContent).toContain('回滚的版本')
    })
  })

  it('imports a pasted library JSON document and extends the list', async () => {
    const importLibrary = vi.fn(async () => [{ ...LIBRARY_ENTRY, id: 'entry-imported', title: '导入的版本' }])
    render(<LibraryPanel {...libraryProps({ importLibrary })} />)
    fireEvent.change(await waitFor(() => screen.getByLabelText(zh.libraryImportJson)), {
      target: { value: '{"format":"dsh-prompt-library","entries":[]}' },
    })
    fireEvent.click(screen.getByTestId('library-import'))
    await waitFor(() => { expect(importLibrary).toHaveBeenCalledExactlyOnceWith(SESSION, '{"format":"dsh-prompt-library","entries":[]}') })
    expect((screen.getByLabelText(zh.libraryImportJson) as HTMLTextAreaElement).value).toBe('')
  })

  it('deletes through the two-step confirm and empties the list', async () => {
    const deleteLibraryEntry = vi.fn(async () => {})
    render(<LibraryPanel {...libraryProps({ deleteLibraryEntry })} />)
    fireEvent.click((await waitFor(() => screen.getAllByTestId('library-entry-toggle')))[1]!)
    const del = screen.getByTestId('library-delete')
    fireEvent.click(del)
    expect(deleteLibraryEntry).not.toHaveBeenCalled()
    expect(del.textContent).toContain(zh.libraryConfirmDelete)
    fireEvent.click(screen.getByTestId('library-delete'))
    await waitFor(() => { expect(deleteLibraryEntry).toHaveBeenCalledExactlyOnceWith(SESSION, LIBRARY_ENTRY.id) })
    await waitFor(() => {
      expect(screen.getAllByTestId('library-entry-toggle')).toHaveLength(1)
    })
  })

  it('surfaces a failed listing with a retry and shows the empty state', async () => {
    const failing = vi.fn(async () => { throw new Error('no storage domain') })
    const props = libraryProps({ listLibrary: failing })
    render(<LibraryPanel {...props} />)
    await waitFor(() => { expect(screen.getByTestId('library-error')).toBeTruthy() })
    screen.getByRole('button', { name: zh.libraryRetry }).click()
    await waitFor(() => { expect(failing).toHaveBeenCalledTimes(2) })

    cleanup()
    render(<LibraryPanel {...libraryProps({ listLibrary: vi.fn(async () => []) })} />)
    await waitFor(() => { expect(screen.getByTestId('library-empty')).toBeTruthy() })
  })
})

describe('EvalDatasetPanel', () => {
  const EVAL_CASE: PromptEvalCase = {
    id: 'case-1', title: '保留错误处理', prompt: '为请求函数补充错误处理', split: 'optimization',
    assertions: [{ kind: 'contains', value: 'try/catch' }],
    createdAt: '2026-10-24T12:34:56.000Z', updatedAt: '2026-10-24T12:34:56.000Z',
  }

  function evalProps(overrides: Partial<Parameters<typeof EvalDatasetPanel>[0]> = {}): Parameters<typeof EvalDatasetPanel>[0] {
    return {
      sessionId: SESSION,
      t,
      listEvalCases: vi.fn(async () => ({
        cases: [EVAL_CASE], counts: { optimization: 1, validation: 0, test: 0 },
      })),
      listEvalSignals: vi.fn(async () => ({ signals: [] })),
      saveEvalCase: vi.fn(async (_session, title, prompt, split, assertions) => ({
        ...EVAL_CASE, id: `case-${title}`, title, prompt, split, assertions,
      })),
      deleteEvalCase: vi.fn(async () => {}),
      evaluateCase: vi.fn(async () => ({
        id: 'signal-deterministic', caseId: EVAL_CASE.id, kind: 'deterministic', passed: true,
        split: EVAL_CASE.split, createdAt: EVAL_CASE.createdAt,
      })),
      judgeCase: vi.fn(async () => ({
        id: 'signal-model', caseId: EVAL_CASE.id, kind: 'model-prompt-quality', score: 82,
        split: EVAL_CASE.split, createdAt: EVAL_CASE.createdAt,
      })),
      evolveFromEval: vi.fn(async (_session, candidatePrompt, maxRounds, maxCalls) => ({
        candidatePrompt, steps: [], calls: maxCalls, stoppedBy: 'max-calls', validationSignals: [],
      })),
      reportHumanEval: vi.fn(async (_session, caseId, score) => ({
        id: 'signal-human', caseId, kind: 'human', score, split: EVAL_CASE.split, createdAt: EVAL_CASE.createdAt,
      })),
      runEvalMatrix: vi.fn(async (_session, routes, caseIds) => ({
        rows: caseIds.map(caseId => ({ caseId, route: routes[0]!, repetition: 1, status: 'ok' as const, passedAssertions: 1, totalAssertions: 1, durationMs: 5, output: 'ok' })),
        calls: 1, requestedCalls: caseIds.length * routes.length,
      })),
      contextCheck: vi.fn(async () => ({
        systemPrompt: undefined, skills: { count: 0, modelInvocable: 0, scannedBodies: 0 },
        findings: [], routeBudgets: [],
      })),
      ...overrides,
    }
  }

  it('loads the user dataset, adds a partitioned case, and removes a stored case', async () => {
    const saveEvalCase = vi.fn(async (_session, title, prompt, split, assertions) => ({
      ...EVAL_CASE, id: 'case-2', title, prompt, split, assertions,
    }))
    const deleteEvalCase = vi.fn(async () => {})
    const props = evalProps({ saveEvalCase, deleteEvalCase })
    render(<EvalDatasetPanel {...props} />)

    const title = await waitFor(() => screen.getByLabelText(zh.evalCaseTitle))
    expect(screen.getByTestId('user-eval-cases').textContent).toContain(EVAL_CASE.title)
    expect(screen.getByTestId('user-eval-cases').textContent).toContain(zh.evalSplitCounts.replace('{optimization}', '1').replace('{validation}', '0').replace('{test}', '0'))
    fireEvent.change(title, { target: { value: '验证空输入' } })
    fireEvent.change(screen.getByLabelText(zh.evalCasePrompt), { target: { value: '拒绝空白参数' } })
    fireEvent.change(screen.getByLabelText(zh.evalCaseSplit), { target: { value: 'validation' } })
    fireEvent.change(screen.getByLabelText(zh.evalCaseAssertion), { target: { value: '!忽略错误' } })
    fireEvent.click(screen.getByRole('button', { name: zh.evalCaseAdd }))

    await waitFor(() => { expect(saveEvalCase).toHaveBeenCalledExactlyOnceWith(
      SESSION, '验证空输入', '拒绝空白参数', 'validation', [{ kind: 'not-contains', value: '忽略错误' }],
    ) })
    await waitFor(() => { expect(screen.getByTestId('user-eval-cases').textContent).toContain(zh.evalSplitCounts.replace('{optimization}', '1').replace('{validation}', '1').replace('{test}', '0')) })
    fireEvent.click(screen.getAllByRole('button', { name: zh.libraryDelete })[0]!)
    await waitFor(() => { expect(deleteEvalCase).toHaveBeenCalledExactlyOnceWith(SESSION, 'case-2') })
  })

  it('rejects malformed JSON and imports validated case arrays', async () => {
    const saveEvalCase = vi.fn(async (_session, title, prompt, split, assertions) => ({
      ...EVAL_CASE, id: title, title, prompt, split, assertions,
    }))
    render(<EvalDatasetPanel {...evalProps({ saveEvalCase })} />)
    const importText = await waitFor(() => screen.getByLabelText(zh.evalImportJson))

    fireEvent.change(importText, { target: { value: '{bad json' } })
    fireEvent.click(screen.getByRole('button', { name: zh.evalImportRun }))
    expect(screen.getByRole('alert').textContent).toBe(zh.evalFailed.replace('{message}', zh.evalImportInvalid))
    expect(saveEvalCase).not.toHaveBeenCalled()

    fireEvent.change(importText, { target: { value: JSON.stringify([
      { title: '通过规则', prompt: '检查输出', split: 'validation', assertions: [{ kind: 'contains', value: '结果' }] },
      { title: '隔离测试', prompt: '生成最终答案', split: 'test' },
    ]) } })
    fireEvent.click(screen.getByRole('button', { name: zh.evalImportRun }))
    await waitFor(() => { expect(saveEvalCase).toHaveBeenCalledTimes(2) })
    expect(saveEvalCase).toHaveBeenNthCalledWith(1, SESSION, '通过规则', '检查输出', 'validation', [{ kind: 'contains', value: '结果' }])
    expect(saveEvalCase).toHaveBeenNthCalledWith(2, SESSION, '隔离测试', '生成最终答案', 'test', [])
  })

  it('offers deterministic, model, and human evaluation controls for a candidate prompt', async () => {
    const evaluateCase = vi.fn(async (): Promise<PromptEvalSignal> => ({
      id: 'signal-deterministic', caseId: EVAL_CASE.id, kind: 'deterministic', passed: true,
      split: EVAL_CASE.split, createdAt: EVAL_CASE.createdAt,
    }))
    const judgeCase = vi.fn(async (): Promise<PromptEvalSignal> => ({
      id: 'signal-model', caseId: EVAL_CASE.id, kind: 'model-prompt-quality', score: 82,
      split: EVAL_CASE.split, createdAt: EVAL_CASE.createdAt,
    }))
    render(<EvalDatasetPanel {...evalProps({ evaluateCase, judgeCase })} />)

    const candidate = await waitFor(() => screen.getByLabelText(zh.evalCandidatePrompt))
    fireEvent.change(candidate, { target: { value: '以 JSON 返回结果' } })
    fireEvent.click(screen.getByRole('button', { name: zh.evalCaseDeterministic }))
    await waitFor(() => { expect(screen.getByTestId('user-eval-cases').textContent).toContain('deterministic: 100') })
    fireEvent.click(screen.getByRole('button', { name: zh.evalCaseModel }))
    const humanScore = screen.getByLabelText(zh.evalHumanScore)
    expect(humanScore.getAttribute('min')).toBe('0')
    expect(humanScore.getAttribute('max')).toBe('100')
    expect(screen.getByRole('button', { name: zh.evalCaseHuman })).toBeTruthy()

    await waitFor(() => {
      expect(evaluateCase).toHaveBeenCalledExactlyOnceWith(SESSION, EVAL_CASE.id, '以 JSON 返回结果')
      expect(judgeCase).toHaveBeenCalledExactlyOnceWith(SESSION, EVAL_CASE.id, '以 JSON 返回结果')
    })
    await waitFor(() => {
      expect(screen.getByTestId('user-eval-cases').textContent).toContain('model-prompt-quality: 82')
    })
  })

  it('runs reflection with the fixed round and call budgets and updates its summary', async () => {
    const reflection: PromptEvalReflectionResult = {
      candidatePrompt: '补充后的候选提示词',
      steps: [{ round: 1, parent: '旧提示词', candidate: '补充后的候选提示词', failedCaseIds: ['case-1'], improved: 1 }],
      calls: 4,
      stoppedBy: 'max-calls',
      validationSignals: [{
        id: 'signal-validation', caseId: 'case-validation', kind: 'deterministic', passed: true,
        split: 'validation', createdAt: EVAL_CASE.createdAt,
      }],
    }
    const evolveFromEval = vi.fn(async () => reflection)
    render(<EvalDatasetPanel {...evalProps({ evolveFromEval })} />)
    fireEvent.change(await waitFor(() => screen.getByLabelText(zh.evalCandidatePrompt)), { target: { value: '初始候选提示词' } })
    fireEvent.click(screen.getByRole('button', { name: zh.evalReflectionRun }))

    await waitFor(() => { expect(evolveFromEval).toHaveBeenCalledExactlyOnceWith(SESSION, '初始候选提示词', 3, 12) })
    expect(screen.getByTestId('eval-reflection-result').textContent).toBe(zh.evalReflectionSummary
      .replace('{rounds}', '1').replace('{calls}', '4').replace('{stop}', zh.evalStopMaxCalls))
    expect(screen.getByText(zh.evalValidationSummary.replace('{passed}', '1').replace('{total}', '1'))).toBeTruthy()
    expect((screen.getByLabelText(zh.evalCandidatePrompt) as HTMLTextAreaElement).value).toBe('补充后的候选提示词')
  })

  it('flags human and model score divergence per case', async () => {
    const diverging: PromptEvalSignal[] = [
      { id: 'signal-human', caseId: EVAL_CASE.id, kind: 'human', score: 30, split: EVAL_CASE.split, createdAt: EVAL_CASE.createdAt },
      { id: 'signal-model', caseId: EVAL_CASE.id, kind: 'model-prompt-quality', score: 82, split: EVAL_CASE.split, createdAt: EVAL_CASE.createdAt },
    ]
    render(<EvalDatasetPanel {...evalProps({ listEvalSignals: vi.fn(async () => ({ signals: diverging })) })} />)
    await waitFor(() => {
      expect(screen.getByTestId(`eval-divergence-${EVAL_CASE.id}`).textContent)
        .toBe(zh.evalDivergenceHint.replace('{human}', '30').replace('{model}', '82'))
    })
    expect(screen.getByTestId('user-eval-cases').textContent).toContain('human: 30')
    expect(screen.getByTestId('user-eval-cases').textContent).toContain('model-prompt-quality: 82')
  })

  it('stays silent when human and model scores agree', async () => {
    const agreeing: PromptEvalSignal[] = [
      { id: 'signal-human', caseId: EVAL_CASE.id, kind: 'human', score: 80, split: EVAL_CASE.split, createdAt: EVAL_CASE.createdAt },
      { id: 'signal-model', caseId: EVAL_CASE.id, kind: 'model-prompt-quality', score: 82, split: EVAL_CASE.split, createdAt: EVAL_CASE.createdAt },
    ]
    render(<EvalDatasetPanel {...evalProps({ listEvalSignals: vi.fn(async () => ({ signals: agreeing })) })} />)
    await waitFor(() => {
      expect(screen.getByTestId('user-eval-cases').textContent).toContain('human: 80')
    })
    expect(screen.queryByTestId(`eval-divergence-${EVAL_CASE.id}`)).toBeNull()
  })

  it('runs the model matrix with budget truncation and capacity rows', async () => {
    const testCase: PromptEvalCase = { ...EVAL_CASE, id: 'case-test', title: '最终检查', split: 'test' }
    const runEvalMatrix = vi.fn(async (_session: SessionId, routes: readonly { provider: string; model: string }[], caseIds: readonly string[]) => ({
      rows: caseIds.map(caseId => ({ caseId, route: routes[0]!, repetition: 1, status: 'ok' as const, passedAssertions: 1, totalAssertions: 1, durationMs: 5, output: 'ok' })),
      calls: 1, requestedCalls: 2,
    }))
    const contextCheck = vi.fn(async () => ({
      systemPrompt: undefined, skills: { count: 0, modelInvocable: 0, scannedBodies: 0 },
      findings: [],
      routeBudgets: [{ provider: 'a', model: 'm1', estimatedTokens: 500, status: 'known' as const, contextWindow: 8000, estimatedRemainingTokens: 7500 }],
    }))
    render(<EvalDatasetPanel {...evalProps({
      listEvalCases: vi.fn(async () => ({ cases: [EVAL_CASE, testCase], counts: { optimization: 1, validation: 0, test: 1 } })),
      runEvalMatrix, contextCheck,
    })} />)
    fireEvent.change(await waitFor(() => screen.getByLabelText(zh.evalCandidatePrompt)), { target: { value: '候选提示词' } })
    fireEvent.change(screen.getByLabelText(zh.evalMatrixRoutes), { target: { value: 'a/m1' } })
    fireEvent.click(screen.getByRole('button', { name: zh.evalMatrixRun }))

    await waitFor(() => {
      expect(runEvalMatrix).toHaveBeenCalledExactlyOnceWith(SESSION, [{ provider: 'a', model: 'm1' }], ['case-test'], '候选提示词', 12)
    })
    await waitFor(() => {
      expect(screen.getByTestId('eval-matrix-result').textContent)
        .toContain(zh.evalMatrixSummary.replace('{calls}', '1').replace('{requested}', '2'))
    })
    expect(screen.getByTestId('eval-matrix-capacity').textContent)
      .toContain(zh.evalMatrixCapacityKnown.replace('{used}', '500').replace('{remaining}', '7500').replace('{capacity}', '8000'))
  })

  it('rejects unparsable matrix routes before dispatching', async () => {
    const runEvalMatrix = vi.fn()
    render(<EvalDatasetPanel {...evalProps({ runEvalMatrix })} />)
    fireEvent.change(await waitFor(() => screen.getByLabelText(zh.evalCandidatePrompt)), { target: { value: '候选提示词' } })
    fireEvent.change(screen.getByLabelText(zh.evalMatrixRoutes), { target: { value: 'badroute' } })
    fireEvent.click(screen.getByRole('button', { name: zh.evalMatrixRun }))
    expect(screen.getByRole('alert').textContent).toBe(zh.evalFailed.replace('{message}', zh.evalMatrixRoutesInvalid))
    expect(runEvalMatrix).not.toHaveBeenCalled()
  })
})
