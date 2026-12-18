/** The next-step prediction waiting in the built-in empty editor for Tab. */
import { useEffect, useRef } from 'react'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { OptimizeButtonInjected } from './OptimizeButton.tsx'
import css from './SuggestionPlaceholder.module.css'

/** The injected face the prediction acts with: retiring the suggestion and the state hook sources. */
export type SuggestionPlaceholderInjected = Pick<OptimizeButtonInjected, 'clearSuggestion' | 'hooks'>

/** Standard Session input props plus the injected face; the chain elects the entry only for a session whose suggestion waits. */
export type SuggestionPlaceholderProps =
  Pick<PropsRuntime<'conversation.input.placeholder'>, 'sessionId' | 'inputActions'>
  & PropsLocale<'prompt-optimizer'> & InjectFace<SuggestionPlaceholderInjected>

/**
 * Whether a key event is the plain Tab that accepts a prediction: unmodified,
 * not already handled, and outside an input-method composition.
 * @param event - keydown reaching the document.
 */
function isAcceptTab(event: KeyboardEvent): boolean {
  return event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey
    && !event.defaultPrevented && !event.isComposing
}

/**
 * Render the session's waiting suggestion as the empty editor's grey text,
 * and turn a plain Tab typed in that editor into the draft. The harness gives
 * a plugin no seat for the Tab key (its editor keymap hands Tab to native
 * focus traversal), so the prediction listens on the document's capture
 * phase, ahead of the editor, and answers only for the editable surface of
 * its own composer card.
 * @param props - the session, its input actions, and the injected face.
 * @returns the prediction line, or nothing while no suggestion waits.
 */
export function SuggestionPlaceholder(
  { sessionId, inputActions, clearSuggestion, useSuggestion, t }: SuggestionPlaceholderProps,
) {
  const suggestion = useSuggestion(snapshot => snapshot[sessionId])
  const text = suggestion?.text ?? ''
  const anchor = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    if (text === '') return
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target
      const card = anchor.current?.closest('[data-composer-card]') ?? null
      // The attribute is read rather than `isContentEditable`, which some engines (and jsdom) leave out.
      const surface = target instanceof HTMLElement ? target.closest('[contenteditable]') : null
      if (!isAcceptTab(event) || card === null || surface === null) return
      if (surface.getAttribute('contenteditable') === 'false' || !card.contains(surface)) return
      event.preventDefault()
      event.stopPropagation()
      clearSuggestion(sessionId)
      inputActions.setDraft(text)
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => { document.removeEventListener('keydown', onKeyDown, true) }
  }, [text, sessionId, inputActions, clearSuggestion])
  if (text === '') return null
  return (
    <span ref={anchor} data-testid="suggestion-prediction">
      {/* The placeholder names the textbox, so the hint must precede the text it quotes. */}
      <span className={css.hidden}>{t('suggestionAcceptHint')}</span>
      {text}
    </span>
  )
}
