/** eval-dataset service flows: case CRUD validation, deterministic and human signals, listing. */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import PromptOptimizer from '../src/index.ts'
import type { Config } from '../src/index.ts'
import { createSession, mountSessionStore } from './session-fixture.ts'

const CONFIG: Config = {
  maxInputBytes: 1_000, maxOutputTokens: 4_096, timeoutMs: 1_000, verifyTimeoutMs: 2_000,
  domainPriors: false, skillAware: false, skipCheck: false, metrics: false, precedents: false,
}

async function withEvalDataset(): Promise<{ ctx: Context; sessionId: SessionId; tables: Map<string, Map<string, unknown>> }> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountSessionStore(ctx)
  await ctx.plugin(LlmRuntime)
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
  const session = await createSession(ctx, SessionId('eval-session'))
  return { ctx, sessionId: session.id, tables }
}

describe('eval dataset service', () => {
  it('saves a case with defaults, updates it in place, and lists partition counts', async () => {
    const { ctx, sessionId } = await withEvalDataset()
    const signal = new AbortController().signal
    const saved = await ctx.promptOptimizer.saveEvalCase({
      sessionId, title: ' 错误处理 ', prompt: ' 为请求函数补充 try/catch ', split: 'optimization',
      assertions: [{ kind: 'contains', value: 'try' }],
    }, signal)
    expect(saved.id).toBeTruthy()
    expect(saved.title).toBe('错误处理')
    expect(saved.prompt).toBe('为请求函数补充 try/catch')
    expect(saved.createdAt).toBe(saved.updatedAt)

    const updated = await ctx.promptOptimizer.saveEvalCase({
      sessionId, id: saved.id, title: '错误处理 v2', prompt: '补充 try/catch', split: 'validation',
      assertions: [],
    }, signal)
    expect(updated.createdAt).toBe(saved.createdAt)
    expect(updated.updatedAt >= saved.updatedAt).toBe(true)
    expect(updated.split).toBe('validation')

    const dataset = await ctx.promptOptimizer.listEvalCases(signal)
    expect(dataset.cases).toHaveLength(1)
    expect(dataset.counts).toEqual({ optimization: 0, validation: 1, test: 0 })
  })

  it('rejects empty titles, oversized prompts, unknown splits, bad assertions, and unknown ids', async () => {
    const { ctx, sessionId } = await withEvalDataset()
    const signal = new AbortController().signal
    await expect(ctx.promptOptimizer.saveEvalCase({ sessionId, title: '  ', prompt: 'x', split: 'optimization' }, signal))
      .rejects.toThrow(/title and prompt/)
    await expect(ctx.promptOptimizer.saveEvalCase({ sessionId, title: 't', prompt: 'x', split: ' quarantined ' as never }, signal))
      .rejects.toThrow(/unknown evaluation split/)
    await expect(ctx.promptOptimizer.saveEvalCase({
      sessionId, title: 't', prompt: 'x'.repeat(65 * 1024), split: 'optimization',
    }, signal)).rejects.toThrow(/too large/)
    await expect(ctx.promptOptimizer.saveEvalCase({
      sessionId, title: 't', prompt: 'x', split: 'optimization',
      assertions: [{ kind: 'regex' as never, value: 'y' }],
    }, signal)).rejects.toThrow(/supported kind/)
    await expect(ctx.promptOptimizer.saveEvalCase({
      sessionId, title: 't', prompt: 'x', split: 'optimization',
      assertions: [{ kind: 'contains', value: '  ' }],
    }, signal)).rejects.toThrow(/supported kind/)
    await expect(ctx.promptOptimizer.saveEvalCase({
      sessionId, id: 'missing', title: 't', prompt: 'x', split: 'optimization',
    }, signal)).rejects.toThrow(/no evaluation case carries id "missing"/)
  })

  it('deletes a case together with its recorded signals', async () => {
    const { ctx, sessionId, tables } = await withEvalDataset()
    const signal = new AbortController().signal
    const saved = await ctx.promptOptimizer.saveEvalCase({ sessionId, title: 't', prompt: 'p', split: 'test' }, signal)
    const recorded = await ctx.promptOptimizer.runDeterministicEval({ sessionId, caseId: saved.id, candidatePrompt: 'p' }, signal)
    expect(recorded.kind).toBe('deterministic')
    expect(recorded.passed).toBe(true)
    expect(await ctx.promptOptimizer.listEvalSignals(signal)).toEqual({ signals: [recorded] })

    await ctx.promptOptimizer.deleteEvalCase({ sessionId, id: saved.id }, signal)
    expect(tables.get('cases')!.size).toBe(0)
    expect(await ctx.promptOptimizer.listEvalSignals(signal)).toEqual({ signals: [] })
    await expect(ctx.promptOptimizer.deleteEvalCase({ sessionId, id: saved.id }, signal))
      .rejects.toThrow(/no evaluation case carries id/)
  })

  it('records deterministic scores from assertion ratios and failed notes', async () => {
    const { ctx, sessionId } = await withEvalDataset()
    const signal = new AbortController().signal
    const saved = await ctx.promptOptimizer.saveEvalCase({
      sessionId, title: 't', prompt: 'p', split: 'validation',
      assertions: [{ kind: 'contains', value: 'keep' }, { kind: 'not-contains', value: 'drop' }],
    }, signal)
    const failed = await ctx.promptOptimizer.runDeterministicEval({ sessionId, caseId: saved.id, candidatePrompt: 'keep the drop marker' }, signal)
    expect(failed.passed).toBe(false)
    expect(failed.score).toBe(50)
    expect(failed.note).toContain('not-contains:drop')
    expect(failed.split).toBe('validation')

    const passing = await ctx.promptOptimizer.runDeterministicEval({ sessionId, caseId: saved.id, candidatePrompt: 'keep only' }, signal)
    expect(passing.passed).toBe(true)
    expect(passing.score).toBe(100)
  })

  it('validates human scores and keeps the case split on the signal', async () => {
    const { ctx, sessionId } = await withEvalDataset()
    const signal = new AbortController().signal
    const saved = await ctx.promptOptimizer.saveEvalCase({ sessionId, title: 't', prompt: 'p', split: 'validation' }, signal)
    await expect(ctx.promptOptimizer.reportEvalHumanSignal({ sessionId, caseId: saved.id, score: 101 }, signal))
      .rejects.toThrow(/0 to 100/)
    await expect(ctx.promptOptimizer.reportEvalHumanSignal({ sessionId, caseId: saved.id, score: 1.5 }, signal))
      .rejects.toThrow(/integer/)
    await expect(ctx.promptOptimizer.reportEvalHumanSignal({ sessionId, caseId: saved.id, score: 1, note: 'n'.repeat(65 * 1024) }, signal))
      .rejects.toThrow(/too large/)
    await expect(ctx.promptOptimizer.reportEvalHumanSignal({ sessionId, caseId: 'missing', score: 1 }, signal))
      .rejects.toThrow(/no evaluation case carries id/)

    const recorded = await ctx.promptOptimizer.reportEvalHumanSignal({ sessionId, caseId: saved.id, score: 80, note: 'ok' }, signal)
    expect(recorded.kind).toBe('human')
    expect(recorded.split).toBe('validation')
    expect(recorded.score).toBe(80)
    const listed = await ctx.promptOptimizer.listEvalSignals(signal)
    expect(listed.signals).toHaveLength(1)
    expect(listed.signals[0]!.id).toBe(recorded.id)
  })

  it('fails loudly without a storage-domain service', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountSessionStore(ctx)
    await ctx.plugin(LlmRuntime)
    await ctx.plugin(PromptOptimizer, CONFIG)
    await expect(ctx.promptOptimizer.listEvalCases(new AbortController().signal))
      .rejects.toThrow(/no storage-domain service/)
  })
})
