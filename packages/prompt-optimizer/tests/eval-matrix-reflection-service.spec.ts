/** eval-matrix and reflection service flows: route bounds, call-budget truncation, failure-driven evolution. */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'
import LlmRuntime, { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import PromptOptimizer from '../src/index.ts'
import type { Config } from '../src/index.ts'
import { createSession, mountSessionStore } from './session-fixture.ts'

const CONFIG: Config = {
  maxInputBytes: 1_000, maxOutputTokens: 4_096, timeoutMs: 1_000, verifyTimeoutMs: 2_000,
  domainPriors: false, skillAware: false, skipCheck: false, metrics: false, precedents: false,
}

/** Adapter streaming a fixed plain completion, then fixed rewrite envelopes. */
class ScriptedAdapter extends LlmAdapter {
  private round = 0

  constructor(private readonly plain: string, private readonly rewrites: readonly string[]) {
    super()
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.round += 1
    const text = this.rewrites[this.round - 1] ?? this.plain
    void options
    yield * [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text },
      { type: 'finish', reason: { kind: 'stop' } },
    ] as never as readonly StreamChunk[]
  }
}

async function withMatrix(rewrites: readonly string[] = []): Promise<{ ctx: Context; sessionId: SessionId }> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountSessionStore(ctx)
  await ctx.plugin(LlmRuntime)
  ctx.llm.registerAdapter(['current-route'], new ScriptedAdapter('输出: OK\n结果正确', rewrites))
  const tables = new Map<string, Map<string, unknown>>()
  ctx.provide('storageDomain', {
    open: async () => ({
      table: (name: string) => {
        const table = tables.get(name) ?? new Map()
        tables.set(name, table)
        return {
          get: (key: string) => table.get(key),
          put: async (key: string, value: unknown) => { table.set(key, value) },
          delete: async (key: string) => table.delete(key),
          entries: () => table.entries(),
        }
      },
    }),
  } as never)
  await ctx.plugin(PromptOptimizer, CONFIG)
  const session = await createSession(ctx, SessionId('matrix-session'))
  session.append('request/header', {
    header: { config: { provider: 'current-route', model: 'current-model' } },
    reason: 'initial',
  })
  return { ctx, sessionId: session.id }
}

describe('eval matrix service', () => {
  it('rejects out-of-bounds routes, duplicate routes, and optimization-split cases', async () => {
    const { ctx, sessionId } = await withMatrix()
    const service = ctx.promptOptimizer
    const signal = new AbortController().signal
    const saved = await service.saveEvalCase({ sessionId, title: 't', prompt: 'p', split: 'optimization' }, signal)
    const nine = Array.from({ length: 9 }, (_, index) => ({ provider: 'p', model: `m${String(index)}` }))
    await expect(service.runEvalMatrix({ sessionId, routes: nine, caseIds: [saved.id], candidatePrompt: 'c', maxCalls: 10 }, signal))
      .rejects.toThrow(/outside supported bounds/)
    await expect(service.runEvalMatrix({
      sessionId, routes: [{ provider: 'p', model: 'm' }, { provider: 'p', model: 'm' }], caseIds: [saved.id], candidatePrompt: 'c', maxCalls: 10,
    }, signal)).rejects.toThrow(/non-empty and unique/)
    await expect(service.runEvalMatrix({
      sessionId, routes: [{ provider: 'p', model: 'm' }], caseIds: [saved.id], candidatePrompt: 'c', maxCalls: 10,
    }, signal)).rejects.toThrow(/validation and test cases only/)
    await expect(service.runEvalMatrix({
      sessionId, routes: [{ provider: 'p', model: 'm' }], caseIds: [saved.id], candidatePrompt: 'c', maxCalls: 0,
    }, signal)).rejects.toThrow(/outside supported bounds/)
  })

  it('evaluates real outputs against case assertions and reports per-row results', async () => {
    const { ctx, sessionId } = await withMatrix()
    const service = ctx.promptOptimizer
    const signal = new AbortController().signal
    const saved = await service.saveEvalCase({
      sessionId, title: 't', prompt: '产出 OK', split: 'validation',
      assertions: [{ kind: 'contains', value: 'OK' }],
    }, signal)
    const result = await service.runEvalMatrix({
      sessionId, routes: [{ provider: 'current-route', model: 'current-model' }],
      caseIds: [saved.id], candidatePrompt: '严格回答', maxCalls: 5,
    }, signal)
    expect(result.requestedCalls).toBe(1)
    expect(result.calls).toBe(1)
    expect(result.rows[0]).toMatchObject({ caseId: saved.id, status: 'ok', passedAssertions: 1, totalAssertions: 1 })
    expect(result.rows[0]!.output).toContain('OK')
  })

  it('stops at the call budget and reports requested versus executed calls', async () => {
    const { ctx, sessionId } = await withMatrix()
    const service = ctx.promptOptimizer
    const signal = new AbortController().signal
    const cases = await Promise.all([1, 2].map(index => service.saveEvalCase({
      sessionId, title: `t${String(index)}`, prompt: `p${String(index)}`, split: 'validation',
      assertions: [{ kind: 'contains', value: 'OK' }],
    }, signal)))
    const result = await service.runEvalMatrix({
      sessionId, routes: [{ provider: 'current-route', model: 'current-model' }],
      caseIds: cases.map(entry => entry.id), candidatePrompt: '严格回答', maxCalls: 1,
    }, signal)
    expect(result.requestedCalls).toBe(2)
    expect(result.calls).toBe(1)
    expect(result.rows).toHaveLength(1)
  })
})

describe('reflection service', () => {
  it('returns the untouched candidate with no-optimization-cases when the split is empty', async () => {
    const { ctx, sessionId } = await withMatrix()
    const result = await ctx.promptOptimizer.evolveFromEval({ sessionId, candidatePrompt: '原候选' }, new AbortController().signal)
    expect(result.stoppedBy).toBe('no-optimization-cases')
    expect(result.candidatePrompt).toBe('原候选')
    expect(result.calls).toBe(0)
    expect(result.steps).toEqual([])
  })

  it('evolves a failing candidate into the rewritten one and stops when everything passes', async () => {
    const { ctx, sessionId } = await withMatrix([
      '<<<OPTIMIZED_PROMPT>>>\n加入 MARK 标记的候选\n<<<CHANGES>>>\n- 补上标记\n<<<AC>>>\n',
    ])
    const service = ctx.promptOptimizer
    const signal = new AbortController().signal
    await service.saveEvalCase({
      sessionId, title: '保留标记', prompt: 'p', split: 'optimization',
      assertions: [{ kind: 'contains', value: 'MARK' }],
    }, signal)
    await service.saveEvalCase({
      sessionId, title: '验证保留', prompt: 'p', split: 'validation',
      assertions: [{ kind: 'contains', value: 'MARK' }],
    }, signal)
    const result = await service.evolveFromEval({ sessionId, candidatePrompt: '不含标记的候选' }, signal)
    expect(result.stoppedBy).toBe('all-passed')
    expect(result.candidatePrompt).toContain('MARK')
    expect(result.calls).toBe(1)
    expect(result.steps).toHaveLength(1)
    expect(result.steps[0]!.failedCaseIds).toHaveLength(1)
    expect(result.validationSignals.every(row => row.passed)).toBe(true)
  })

  it('enforces the round and call budgets', async () => {
    const { ctx, sessionId } = await withMatrix()
    const signal = new AbortController().signal
    await expect(ctx.promptOptimizer.evolveFromEval({ sessionId, candidatePrompt: 'c', maxRounds: 9 }, signal))
      .rejects.toThrow(/1–8 rounds/)
    await expect(ctx.promptOptimizer.evolveFromEval({ sessionId, candidatePrompt: 'c', maxCalls: 0 }, signal))
      .rejects.toThrow(/1–40 model calls/)
    await expect(ctx.promptOptimizer.evolveFromEval({ sessionId, candidatePrompt: '  ' }, signal))
      .rejects.toThrow(/non-empty and within the size cap/)
    await expect(ctx.promptOptimizer.evolveFromEval({ sessionId, candidatePrompt: 'x'.repeat(65 * 1024) }, signal))
      .rejects.toThrow(/within the size cap/)
  })
})
