/**
 * Link smoke against an installed dsh runtime (opt-in: set `DSH_RUNTIME_ROOT` or
 * `DSH_RUNTIME_ASAR`, see runtime-fixture.ts). Unit tests link the built code
 * against the repository's own dependency copies, so they cannot see an export
 * the runtime dropped — the failure that left the controller unavailable on
 * 0.3.0-rc.4. Run `pnpm run build` first: the smoke imports `lib/` artifacts.
 */
import { rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, onTestFinished } from 'vitest'
import { buildSandbox, ensureRuntime, planRuntime } from './runtime-fixture.ts'

interface RuntimeModule {
  readonly default?: unknown
  readonly [name: string]: unknown
}

interface RuntimeContext {
  provide(name: string, value: unknown): unknown
  plugin(plugin: unknown): Promise<unknown>
  get(name: string): unknown
  fiber: { dispose(): Promise<unknown> }
}

const plan = planRuntime()

describe.skipIf(plan === undefined)('built artifacts against an installed dsh runtime', () => {
  it('link the host and api bundles and bring the controller live', async () => {
    const active = plan!
    await ensureRuntime(active)
    const sandbox = await buildSandbox(active)
    onTestFinished(() => rm(sandbox, { recursive: true, force: true }))
    const require = createRequire(join(sandbox, 'package.json'))
    const load = (specifier: string): Promise<RuntimeModule> =>
      import(pathToFileURL(require.resolve(specifier)).href) as Promise<RuntimeModule>

    const host = await load('@yimiliya/dsh-prompt-optimizer')
    const api = await load('@yimiliya/dsh-api-prompt-optimizer')
    const typert = await load('@yimiliya/dsh-api-prompt-optimizer/typert')
    const store = await load('@deepseek-ai/dsh-session-store')
    expect(typeof host.default, 'host bundle links against the runtime').toBe('function')
    expect(typeof api.default, 'api bundle links against the runtime').toBe('function')
    expect(typeof store.appendPluginRecord, 'runtime exports the record writer the host imports').toBe('function')
    const services = (typert.TYPERT as { model: { services: { key: string }[] } }).model.services.map(service => service.key)
    expect(services).toContain('promptOptimizerController')

    const summary = { adopted: 1, rejected: 0, declined: 0, declineOverridden: 0, interviewQuestions: 0, clarifiedRounds: 0 }
    const { Context } = await load('@deepseek-ai/cordis') as { Context: new() => RuntimeContext }
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    ctx.provide('promptOptimizer', { listMetrics: async () => summary })
    ctx.provide('typert', {})
    await ctx.plugin(api.default)
    expect(typeof ctx.get('promptOptimizerController'), 'the service the gateway looks up is live').toBe('object')
    await expect((ctx.get('promptOptimizerController') as { listMetrics(signal: AbortSignal): Promise<unknown> })
      .listMetrics(new AbortController().signal)).resolves.toEqual(summary)
  }, 120_000)
})
