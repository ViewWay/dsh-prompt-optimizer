/** Staged default-role and next-step-suggestion preferences using the shared Plugins form model. */
import { SettingsFormModel, settingsTextField, type SettingsFieldSpec,
  type SettingsFieldState, type SettingsFormActions, type SettingsFormScope, type SettingsFormShell } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { PromptOptimizerSettings } from '@yimiliya/dsh-prompt-optimizer/types'

/** Slug shape a staged default-role draft must have before the save leaves it. */
const ROLE_SLUG = /^[a-z0-9][a-z0-9-]*$/

/** Draft texts the boolean control offers; the form model stages every field as text. */
const ON = 'true'
const OFF = 'false'

/**
 * A boolean field staged as `true` or `false`. An empty draft clears the
 * field; any other text blocks the save.
 * @param field - field name inside the namespace section.
 * @returns the field's conversion spec.
 */
function settingsBooleanField(field: string): SettingsFieldSpec {
  return {
    field,
    format: (value) => typeof value === 'boolean' ? String(value) : '',
    parse: (text) => {
      if (text === ON) return { kind: 'set', value: true }
      if (text === OFF) return { kind: 'set', value: false }
      return text.trim() === '' ? { kind: 'clear' } : undefined
    },
  }
}

/** Current drafts and the shared form status. */
export interface PromptOptimizerFormState extends SettingsFormShell {
  defaultRole: SettingsFieldState
  autoSuggest: SettingsFieldState
}

/** Registration-side form observable and edit callbacks. */
export interface PromptOptimizerFormInjected extends SettingsFormActions {
  hooks: { settingsForm: SnapshotStore<PromptOptimizerFormState> }
}

/**
 * Stages default-role edits until the reader saves them. An empty draft clears
 * the override; the host's `PROMPT_OPTIMIZER_ROLE_NOT_FOUND` remains the
 * authority on whether a slug names a listed role. The next-step-suggestion
 * switch stages the same way over a boolean control.
 */
export class PromptOptimizerSettingsForm {
  private readonly form: SettingsFormModel<PromptOptimizerSettings>
  private readonly state: SnapshotStore<PromptOptimizerFormState>

  /** @param scope - Host-backed configuration form for the `prompt-optimizer` namespace. */
  constructor(private readonly scope: SettingsFormScope<PromptOptimizerSettings>) {
    this.form = new SettingsFormModel(scope, [{
      ...settingsTextField('defaultRole'),
      parse: (text) => {
        const role = text.trim()
        return role === '' ? { kind: 'clear' } : ROLE_SLUG.test(role) ? { kind: 'set', value: role } : undefined
      },
    }, settingsBooleanField('autoSuggest')])
    this.state = this.form.bind(() => ({
      ...this.form.shell(),
      defaultRole: this.form.field('defaultRole'),
      autoSuggest: this.form.field('autoSuggest'),
    }))
  }

  /**
   * Read the section the host last accepted, schema defaults included. The
   * suggestion trigger reads the switch here instead of mirroring it.
   * @returns the accepted settings, or undefined before the first acceptance.
   */
  accepted(): PromptOptimizerSettings | undefined { return this.scope.getSnapshot().value }

  /**
   * Build the registration face for the settings card.
   * @returns draft observable and shared edit/save actions.
   */
  inject(): PromptOptimizerFormInjected { return { hooks: { settingsForm: this.state }, ...this.form.actions() } }
  /** Release the accepted-value subscription. */
  dispose(): void { this.form.dispose() }
}
