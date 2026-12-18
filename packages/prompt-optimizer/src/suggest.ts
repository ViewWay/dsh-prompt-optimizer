/**
 * Next-step suggestion: the decision to stay silent or offer the prompt the
 * user is most likely to send next, and the deterministic template that
 * writes it. Pure — no Context, no model — so the rules and the wording are
 * testable on their own.
 * @module @yimiliya/dsh-prompt-optimizer
 */

import type { PromptSuggestBasis, PromptSuggestResult, PromptSuggestSkipReason } from './types.ts'

/** One entry of the harness `todos` projection: the todo tool's whole-list snapshot. */
export interface SuggestTodo {
  readonly content: string
  readonly status: 'pending' | 'in_progress' | 'completed'
}

/** Wire view of the `todos` projection: the agent's current whole list, or null before its first write. */
export type SuggestTodosView = readonly SuggestTodo[] | null

/** Goal state as the harness goal service reports it for the session's live agent. */
export interface SuggestGoalView {
  readonly objective: string
  readonly phase: 'active' | 'paused' | 'blocked' | 'complete'
  readonly blockedReason?: { readonly code: string; readonly message: string }
  /** Process-local continuation eligibility; absent when the caller could not read it. */
  readonly activation?: 'armed' | 'disarmed'
}

/** Session state one suggestion decision reads; any member may be absent on a host without that plugin. */
export interface SuggestStateInput {
  readonly todos: SuggestTodosView | undefined
  readonly goal: SuggestGoalView | undefined
  /** Whether the agent's inbox still holds a queued message. */
  readonly inboxPending: boolean
  /** Whether plan mode is in force. */
  readonly planActive: boolean
}

/** Offer a prompt, and the state it continues. */
export interface SuggestOffer {
  readonly kind: 'offer'
  readonly basis: PromptSuggestBasis
  /** Todo entries that are not completed, in list order. */
  readonly unfinished: readonly SuggestTodo[]
  /** The stalled goal; present exactly when `basis` is `goal`. */
  readonly goal: SuggestGoalView | undefined
}

/** Stay silent, and why. */
export interface SuggestSilence {
  readonly kind: 'silence'
  readonly reason: PromptSuggestSkipReason
}

/** What one idle session deserves: a suggestion, or silence. */
export type SuggestDecision = SuggestOffer | SuggestSilence

/** Most todo entries one suggestion lists. */
const MAX_LISTED_TODOS = 12
/** Longest todo line one suggestion quotes. */
const TODO_MAX_CHARS = 200
/** Longest goal objective one suggestion quotes. */
const OBJECTIVE_MAX_CHARS = 500
/** Longest block reason one suggestion quotes. */
const REASON_MAX_CHARS = 300

/**
 * Whether a goal waits on the human: paused, blocked, or active with its
 * automatic continuation switched off.
 * @param goal - goal state as read for the session.
 * @returns true exactly when the goal is stalled.
 */
function isStalled(goal: SuggestGoalView): boolean {
  switch (goal.phase) {
    case 'paused':
    case 'blocked':
      return true
    case 'active':
      return goal.activation === 'disarmed'
    case 'complete':
      return false
  }
}

/**
 * Decide what one idle session deserves. Queued messages and plan mode win
 * over everything (the user already spoke, or the agent is planning); an
 * armed goal wins over the todo list (the harness continues it by itself, so
 * the momentary idle between its rounds is not a stall); a stalled goal wins
 * over the todo list (it names the work the todos belong to).
 * @param input - projections and goal state read for the session.
 * @returns the offer to write, or the reason to stay silent.
 */
export function decideSuggestion(input: SuggestStateInput): SuggestDecision {
  if (input.inboxPending) return { kind: 'silence', reason: 'inbox-pending' }
  if (input.planActive) return { kind: 'silence', reason: 'plan-mode' }
  const goal = input.goal
  if (goal !== undefined && goal.phase === 'active' && goal.activation !== 'disarmed') {
    return { kind: 'silence', reason: 'goal-armed' }
  }
  const unfinished = (input.todos ?? []).filter(todo => todo.status !== 'completed')
  if (goal !== undefined && isStalled(goal)) {
    return { kind: 'offer', basis: 'goal', unfinished, goal }
  }
  if (unfinished.length === 0) return { kind: 'silence', reason: 'nothing-unfinished' }
  return { kind: 'offer', basis: 'todos', unfinished, goal: undefined }
}

/**
 * Build the result for a session that gets no suggestion.
 * @param reason - stable reason the caller stayed silent.
 * @returns the skipped result the client reads.
 */
export function skippedSuggestion(reason: PromptSuggestSkipReason): PromptSuggestResult {
  return { text: '', skipped: true, skipReason: reason }
}

/**
 * Whether a requested output language names Chinese, by its own label
 * (`中文`) or its tag (`zh-CN`); every other language reads as English.
 * @param language - self-describing language name from the request.
 * @returns true exactly when the Chinese template applies.
 */
function isChinese(language: string | undefined): boolean {
  return language !== undefined && /中文|汉语|汉字|\bzh\b|chinese|\bhan\b/i.test(language)
}

/**
 * Quote one line of session content without letting a long entry swamp the
 * suggestion.
 * @param text - todo content, objective, or block reason.
 * @param maxChars - longest quoted length.
 * @returns the text, or its head followed by an ellipsis.
 */
function clip(text: string, maxChars: number): string {
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text
}

/**
 * List the open todos as bullet lines, capped, in list order.
 * @param unfinished - open todo entries.
 * @param labels - status labels for in-progress and pending entries.
 * @param more - wording for the entries past the cap; receives their count.
 * @returns the bullet lines.
 */
function todoLines(
  unfinished: readonly SuggestTodo[],
  labels: { readonly inProgress: string; readonly pending: string },
  more: (count: number) => string,
): string[] {
  const listed = unfinished.slice(0, MAX_LISTED_TODOS).map(todo =>
    `- [${todo.status === 'in_progress' ? labels.inProgress : labels.pending}] ${clip(todo.content, TODO_MAX_CHARS)}`)
  const rest = unfinished.length - listed.length
  return rest > 0 ? [...listed, `- ${more(rest)}`] : listed
}

/** Wording of one language's template. */
interface Wording {
  readonly labels: { readonly inProgress: string; readonly pending: string }
  more(count: number): string
  /** Heading of the todo template; receives the open count. */
  todoHeading(count: number): string
  /** Instruction of the todo template when an item is in progress. */
  todoResume: string
  /** Instruction of the todo template when nothing is in progress. */
  todoStart: string
  /** Closing sentence of the todo template. */
  todoClosing: string
  /** Heading of the goal template; receives the quoted objective. */
  goalHeading(objective: string): string
  /** Status line of a paused goal. */
  goalPaused: string
  /** Status line of an active goal whose automatic continuation is off. */
  goalStopped: string
  /** Status line of a blocked goal; receives the quoted block reason. */
  goalBlocked(reason: string): string
  goalUnblock: string
  goalResume: string
  goalClosing: string
  /** Heading of the open-todo block inside the goal template; receives the count. */
  openTodos(count: number): string
}

const ZH: Wording = {
  labels: { inProgress: '进行中', pending: '待处理' },
  more: count => `……另有 ${count} 项`,
  todoHeading: count => `继续推进当前任务，待办清单里还有 ${count} 项未完成：`,
  todoResume: '请先接着完成进行中的项，再按顺序处理其余待办。',
  todoStart: '请按清单顺序从第一项开始处理。',
  todoClosing: '每完成一项就更新待办清单；全部完成后运行相关检查确认结果，并简要汇报改了什么。',
  goalHeading: objective => `继续推进目标：${objective}。`,
  goalPaused: '这个目标目前处于暂停状态。',
  goalStopped: '这个目标的自动续轮已停止。',
  goalBlocked: reason => `这个目标目前被阻塞：${reason}`,
  goalUnblock: '先判断这个阻塞现在是否仍然成立：能自行解决的直接解决；需要我决定或补充信息的，一次性列出具体需要什么。解除阻塞后从中断处接着做。',
  goalResume: '先核对工作区和待办清单的实际进度，从中断处接着做，不要重复已经完成的部分。',
  goalClosing: '每完成一步就更新待办清单；本轮结束时说明目标是否已经达成，未达成的话还差什么。',
  openTodos: count => `当前待办（${count} 项未完成）：`,
}

const EN: Wording = {
  labels: { inProgress: 'in progress', pending: 'to do' },
  more: count => `… and ${String(count)} more`,
  todoHeading: count => `Continue the current task — ${String(count)} ${count === 1 ? 'item is' : 'items are'} still open:`,
  todoResume: 'Finish the in-progress item first, then work through the rest in order.',
  todoStart: 'Start with the first item on the list and work down in order.',
  todoClosing: 'Update the todo list as each item completes; once everything is done, run the relevant checks to confirm the result and briefly report what changed.',
  goalHeading: objective => `Continue working toward the goal: ${objective}.`,
  goalPaused: 'The goal is currently paused.',
  goalStopped: 'Automatic continuation is currently off for this goal.',
  goalBlocked: reason => `It is currently blocked: ${reason}`,
  goalUnblock: 'First decide whether the blocker still holds: solve it yourself if you can; if you need a decision or information from me, list exactly what you need in one go. Once it is cleared, pick up where the work stopped.',
  goalResume: 'First check the actual state of the workspace and the todo list, then pick up where the work stopped without redoing what is already done.',
  goalClosing: 'Update the todo list as each step completes; when this turn ends, say whether the goal is met and, if not, what is still missing.',
  openTodos: count => `Open todos (${String(count)}):`,
}

/**
 * Render the template of one language for one offer.
 * @param offer - the state the suggestion continues.
 * @param wording - the language's wording.
 * @returns the complete prompt.
 */
function render(offer: SuggestOffer, wording: Wording): string {
  const todos = offer.unfinished
  const bullets = todoLines(todos, wording.labels, wording.more)
  if (offer.basis === 'todos') {
    return [
      wording.todoHeading(todos.length),
      '',
      ...bullets,
      '',
      todos.some(todo => todo.status === 'in_progress') ? wording.todoResume : wording.todoStart,
      wording.todoClosing,
    ].join('\n')
  }
  const goal = offer.goal
  if (goal === undefined) throw new TypeError('a goal-based suggestion needs its goal')
  const objective = clip(goal.objective, OBJECTIVE_MAX_CHARS)
  const status = goal.phase === 'blocked'
    ? wording.goalBlocked(goal.blockedReason === undefined ? '' : clip(goal.blockedReason.message, REASON_MAX_CHARS))
    : goal.phase === 'paused' ? wording.goalPaused : wording.goalStopped
  return [
    wording.goalHeading(objective),
    status,
    '',
    goal.phase === 'blocked' ? wording.goalUnblock : wording.goalResume,
    ...(bullets.length === 0 ? [] : ['', wording.openTodos(todos.length), ...bullets]),
    '',
    wording.goalClosing,
  ].join('\n')
}

/**
 * Write the deterministic suggestion for one offer.
 * @param offer - the state the suggestion continues.
 * @param language - self-describing language name from the request; Chinese
 * for a Chinese name, English for anything else.
 * @returns the complete prompt.
 */
export function renderSuggestion(offer: SuggestOffer, language: string | undefined): string {
  return render(offer, isChinese(language) ? ZH : EN)
}
