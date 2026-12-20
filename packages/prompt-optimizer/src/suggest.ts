/**
 * Next-step suggestion: the decision to stay silent or offer the prompt the
 * user is most likely to send next, the deterministic template that writes
 * it, and the model round that writes it instead when one is composed. Pure —
 * no Context, no model call — so the rules and the wording are testable on
 * their own.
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

/** Session state one suggestion decision reads; todo and goal state may be absent when their plugins are not composed. */
export interface SuggestStateInput {
  readonly todos: SuggestTodosView | undefined
  readonly goal: SuggestGoalView | undefined
  /** Whether the agent's inbox still holds a queued message. */
  readonly inboxPending: boolean
  /** Whether plan mode is in force. */
  readonly planActive: boolean
  /** Nonempty user and agent text messages in the session, oldest first. */
  readonly exchange: readonly SuggestExchangeLine[]
}

/** Offer a prompt, and the state it continues. */
export interface SuggestOffer {
  readonly kind: 'offer'
  readonly basis: PromptSuggestBasis
  /** Todo entries that are not completed, in list order. */
  readonly unfinished: readonly SuggestTodo[]
  /** The stalled goal; absent for todo and ordinary conversation offers. */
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
 * over the todo list (it names the work the todos belong to). Open todos win
 * over an ordinary conversation offer. With no unfinished work, a completed
 * exchange can still produce a conversation-based offer; an empty session stays
 * silent.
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
  if (unfinished.length > 0) return { kind: 'offer', basis: 'todos', unfinished, goal: undefined }
  const hasUserMessage = input.exchange.some(line => line.role === 'user' && line.text.trim() !== '')
  const hasAgentMessage = input.exchange.some(line => line.role === 'agent' && line.text.trim() !== '')
  if (hasUserMessage && hasAgentMessage) {
    return { kind: 'offer', basis: 'conversation', unfinished: [], goal: undefined }
  }
  return { kind: 'silence', reason: 'nothing-unfinished' }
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
  /** Heading of the ordinary-session template. */
  ordinaryHeading: string
  /** Instruction of the ordinary-session template. */
  ordinaryNext: string
  /** Closing sentence of the ordinary-session template. */
  ordinaryClosing: string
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
  ordinaryHeading: '继续推进刚才的工作。',
  ordinaryNext: '请根据上一轮的结果采取下一步具体行动，必要时检查相关文件、测试或运行结果。',
  ordinaryClosing: '完成后说明做了什么、验证结果，以及还需要我决定或补充什么。',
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
  ordinaryHeading: 'Continue from the last exchange.',
  ordinaryNext: "Take the next concrete action based on the agent's result, and verify the relevant files, tests, or runtime behavior as needed.",
  ordinaryClosing: 'When done, report what changed, what you verified, and anything you still need from me.',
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
  if (offer.basis === 'conversation') {
    return [wording.ordinaryHeading, '', wording.ordinaryNext, wording.ordinaryClosing].join('\n')
  }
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

/** Model-visible marker for "nothing should be put in the user's mouth". */
export const NO_SUGGESTION_MARKER = '<<<NO_SUGGESTION>>>'

/** Most messages of the exchange one suggestion round quotes. */
const MAX_EXCHANGE_MESSAGES = 6
/** Longest quoted message one suggestion round carries. */
const EXCHANGE_MESSAGE_MAX_CHARS = 1200
/** Longest suggestion accepted from a model, in characters. */
const SUGGESTION_MAX_CHARS = 1500
/** Labels a model tends to put in front of the prompt itself. */
const LEADING_LABEL = /^(?:next prompt|prompt|提示词|下一条提示词)\s*[:：]\s*/i
/** A fenced block wrapping the whole response. */
const WRAPPING_FENCE = /^```[^\n]*\n([\s\S]*?)\n?```$/
/** Quote pairs a model tends to wrap the whole prompt in. */
const WRAPPING_QUOTES: readonly (readonly [string, string])[] = [['"', '"'], ['“', '”'], ['「', '」'], ["'", "'"]]

/** One quoted message of the exchange that led to the stop. */
export interface SuggestExchangeLine {
  readonly role: 'user' | 'agent'
  readonly text: string
}

/** Session state one suggestion round frames for the model. */
export interface SuggestionRoundInput {
  /** The session goal; absent when the session has none. */
  readonly goal: SuggestGoalView | undefined
  /** The complete todo list, done items included. */
  readonly todos: readonly SuggestTodo[]
  /** Last messages between the user and the agent, oldest first. */
  readonly exchange: readonly SuggestExchangeLine[]
  /** The suggestion already offered for this stop; present when another one is asked for. */
  readonly previous?: string | undefined
}

/** What a suggestion round's response yields. */
export type SuggestDraft =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'declined' }
  | { readonly kind: 'unusable' }

/**
 * Reduce a session's messages to the tail of the exchange one round quotes:
 * the last few messages, each clipped, oldest first.
 * @param messages - every user and agent text message of the session, oldest first.
 * @returns the quoted tail.
 */
export function recentExchange(messages: readonly SuggestExchangeLine[]): readonly SuggestExchangeLine[] {
  return messages
    .slice(-MAX_EXCHANGE_MESSAGES)
    .map(line => ({ role: line.role, text: clip(line.text, EXCHANGE_MESSAGE_MAX_CHARS) }))
}

/**
 * The suggestion round's system prompt: the model writes one prompt in the
 * user's voice, grounded in the session state it is given, and refuses when
 * the agent is waiting on the user's own answer.
 * @param language - self-describing language name; absent has the model follow the user's own messages.
 * @returns exact system prompt text for one suggestion round.
 */
export function suggestionSystemPrompt(language: string | undefined): string {
  return [
    'You write the next message a user will send to their coding agent. The agent has just finished a turn and is idle. You receive the session goal, the todo list, and the last messages exchanged. Write the one prompt the user is most likely to send next to move the task forward.',
    '',
    'Rules:',
    language === undefined
      ? "1. Write the prompt in the language of the user's own messages. Keep code identifiers, file paths, commands, and quoted text unchanged."
      : `1. Write the prompt in ${language}. Keep code identifiers, file paths, commands, and quoted text unchanged.`,
    '2. Output only the prompt text itself: no preamble, no explanation, no quotation marks, no code fences, no heading.',
    '3. Write in the user\'s voice as an instruction to the agent. Never answer the agent, never perform the task, never report progress, and never mention that the prompt was suggested.',
    '4. Ground every statement in the given state. Never invent requirements, decisions, file paths, results, or facts the user never stated.',
    '5. Name the concrete next step first — the in-progress item, or the blocker of a stalled goal. When there is no stalled goal and no unfinished todo, use the last exchange to suggest a concrete follow-up that moves the work forward. Then say what to do as items complete and how to verify the result and report at the end.',
    '6. Keep it under about 150 words; a short specific prompt beats a long generic one.',
    `7. When the agent's last message waits on the user — asks for a decision, a choice, or information only the user can give — output exactly ${NO_SUGGESTION_MARKER} instead of answering on the user's behalf.`,
  ].join('\n')
}

/**
 * Describe a goal's state in one line for the round's input.
 * @param goal - goal state as read for the session.
 * @returns the state line.
 */
function goalStateLine(goal: SuggestGoalView): string {
  switch (goal.phase) {
    case 'active':
      return 'active, automatic continuation off'
    case 'paused':
      return 'paused'
    case 'complete':
      return 'complete'
    case 'blocked':
      return goal.blockedReason === undefined
        ? 'blocked'
        : `blocked — ${goal.blockedReason.message} (${goal.blockedReason.code})`
  }
}

/**
 * Label of one todo status as the round's input prints it.
 * @param status - lifecycle state of one todo entry.
 * @returns the label.
 */
function todoLabel(status: SuggestTodo['status']): string {
  switch (status) {
    case 'in_progress':
      return 'in progress'
    case 'pending':
      return 'to do'
    case 'completed':
      return 'done'
  }
}

/**
 * Frame the session state as the suggestion round's user input.
 * @param input - goal, todo list, exchange, and the suggestion to differ from.
 * @returns exact user input for one suggestion round.
 */
export function suggestionUserInput(input: SuggestionRoundInput): string {
  const goal = input.goal
  return [
    'Write the next prompt for this session.',
    '',
    ...(goal === undefined ? [] : ['--- goal ---', `objective: ${goal.objective}`, `state: ${goalStateLine(goal)}`, '']),
    '--- todo list ---',
    ...(input.todos.length === 0 ? ['(empty)'] : input.todos.map(todo => `[${todoLabel(todo.status)}] ${todo.content}`)),
    '',
    '--- last messages, oldest first ---',
    ...(input.exchange.length === 0 ? ['(none)'] : input.exchange.map(line => `${line.role}: ${line.text}`)),
    ...(input.previous === undefined ? [] : ['', '--- suggestion already offered; write a meaningfully different one ---', input.previous]),
    '',
    'Output only the next prompt.',
  ].join('\n')
}

/**
 * Read one suggestion round's response. The refusal marker anywhere means the
 * model judged that nothing should be offered; a response that is empty or
 * oversized once its chrome is stripped is unusable and the caller falls back
 * to the template.
 * @param response - complete assembled suggestion response.
 * @returns the prompt, a refusal, or an unusable result.
 */
export function parseSuggestionResponse(response: string): SuggestDraft {
  if (response.includes(NO_SUGGESTION_MARKER)) return { kind: 'declined' }
  let text = response.trim()
  const fenced = WRAPPING_FENCE.exec(text)
  if (fenced !== null) text = fenced[1]!.trim()
  text = text.replace(LEADING_LABEL, '').trim()
  const quotes = WRAPPING_QUOTES.find(([open, close]) => text.length >= 2 && text.startsWith(open) && text.endsWith(close))
  if (quotes !== undefined) text = text.slice(1, -1).trim()
  if (text === '' || text.length > SUGGESTION_MAX_CHARS) return { kind: 'unusable' }
  return { kind: 'text', text }
}
