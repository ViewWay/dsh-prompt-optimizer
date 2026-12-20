/** Evidence pack: rewrite-plus-judge comparison over the bundled samples, with metric rows. */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'
import LlmRuntime, { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import PromptOptimizer from '../src/index.ts'
import type { Config } from '../src/index.ts'
import { EVAL_MAX_SAMPLES, EVAL_SAMPLES, evaluationPair, selectEvalSamples } from '../src/eval-pack.ts'
import { createSession, mountSessionStore } from './session-fixture.ts'

const CONFIG: Config = {
  maxInputBytes: 2_000, maxOutputTokens: 512, timeoutMs: 1_000, verifyTimeoutMs: 2_000,
  domainPriors: false, skillAware: false, skipCheck: false, metrics: true, precedents: false,
}

/**
 * Adapter serving a fixed script: every odd round returns a rewrite envelope,
 * every even round a judge block scoring A(raw)=6/6/6 and B(rewrite)=8/7/9.
 */
class EvalAdapter extends LlmAdapter {
  private round = 0
  readonly judgeInputs: string[] = []

  constructor(private readonly judgeFails = false) {
    super()
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.round += 1
    const judgeIndex = Math.floor((this.round - 1) / 2)
    const rawLabel = judgeIndex % 2 === 0 ? 'A' : 'B'
    const optimizedLabel = rawLabel === 'A' ? 'B' : 'A'
    if (this.round % 2 === 0) {
      const first = options.messages[0]?.content[0]
      if (first?.type === 'text') this.judgeInputs.push(first.text)
    }
    const text = this.round % 2 === 1
      ? '<<<OPTIMIZED_PROMPT>>>\n优化后的规格\n<<<CHANGES>>>\n- 补充了约束\n<<<AC>>>\n- 脚本存在 `ls script.sh`'
      : this.judgeFails
        ? '评审轮不可读的输出'
        : `<<<JUDGE>>>\n${rawLabel}: faithfulness=6 completeness=6 clarity=6 — raw\n${optimizedLabel}: faithfulness=8 completeness=7 clarity=9 — rewrite\nBEST: ${optimizedLabel}`
    yield * [
      { type: 'block-start', index: 0, blockType: 'text' },
      { type: 'text-delta', index: 0, text },
      { type: 'finish', reason: { kind: 'stop' } },
    ] as never as readonly StreamChunk[]
  }
}

async function withEvalPack(judgeFails = false): Promise<{ ctx: Context; sessionId: SessionId; adapter: EvalAdapter }> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountSessionStore(ctx)
  await ctx.plugin(LlmRuntime)
  const adapter = new EvalAdapter(judgeFails)
  ctx.llm.registerAdapter(['current-route'], adapter)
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
  session.append('request/header', {
    header: { config: { provider: 'current-route', model: 'current-model' } },
    reason: 'initial',
  })
  return { ctx, sessionId: session.id, adapter }
}

describe('the bundled sample pack', () => {
  it('interleaves domains so every prefix covers as many domains as it can', () => {
    expect(EVAL_SAMPLES.length).toBeGreaterThanOrEqual(10)
    const firstFive = selectEvalSamples(5).map(sample => sample.domain)
    expect(new Set(firstFive).size).toBe(5)
    expect(new Set(selectEvalSamples(6).map(sample => sample.domain)).size).toBe(6)
    expect(selectEvalSamples(EVAL_MAX_SAMPLES)).toHaveLength(EVAL_SAMPLES.length)
    expect(selectEvalSamples(3)).toEqual(EVAL_SAMPLES.slice(0, 3))
  })

  it('counterbalances raw and rewritten positions while keeping their labels explicit', () => {
    const pairs = selectEvalSamples(EVAL_MAX_SAMPLES).map((sample, index) => evaluationPair(index, sample.draft, 'rewritten'))

    expect(pairs.filter(pair => pair.rawLabel === 'A')).toHaveLength(6)
    expect(pairs.filter(pair => pair.rawLabel === 'B')).toHaveLength(6)
    expect(pairs[0]).toEqual({
      candidates: [
        { label: 'A', text: EVAL_SAMPLES[0]!.draft },
        { label: 'B', text: 'rewritten' },
      ],
      rawLabel: 'A',
      optimizedLabel: 'B',
    })
    expect(pairs[1]).toEqual({
      candidates: [
        { label: 'A', text: 'rewritten' },
        { label: 'B', text: EVAL_SAMPLES[1]!.draft },
      ],
      rawLabel: 'B',
      optimizedLabel: 'A',
    })
  })
})

describe('PromptOptimizer.runEvalPack', () => {
  it('defaults to one sample from every bundled domain', async () => {
    const { ctx, sessionId } = await withEvalPack()

    const result = await ctx.promptOptimizer.runEvalPack({ sessionId }, new AbortController().signal)

    expect(result.samples).toHaveLength(6)
    expect(new Set(result.samples.map(sample => sample.domain)).size).toBe(6)
  })

  it('judges every sample raw against rewritten and records run and win metrics', async () => {
    const { ctx, sessionId, adapter } = await withEvalPack()

    const result = await ctx.promptOptimizer.runEvalPack({ sessionId, count: 2 }, new AbortController().signal)

    expect(result.samples).toHaveLength(2)
    expect(result.samples[0]).toMatchObject({ id: 'embedded-uart', domain: 'embedded', rawTotal: 18, optimizedTotal: 24, improved: true })
    expect(result.samples[1]).toMatchObject({ id: 'systems-build', rawTotal: 18, optimizedTotal: 24, improved: true })
    expect(adapter.judgeInputs[0]).toContain(`--- candidate A ---\n${EVAL_SAMPLES[0]!.draft}`)
    expect(adapter.judgeInputs[1]).toContain(`--- candidate A ---\n优化后的规格`)
    expect(adapter.judgeInputs[1]).toContain(`--- candidate B ---\n${EVAL_SAMPLES[1]!.draft}`)
    expect(result.improved).toBe(2)
    expect(result.judged).toBe(2)
    expect(result.provider).toBe('current-route')

    const summary = await ctx.promptOptimizer.listMetrics(new AbortController().signal)
    expect(summary.evalRuns).toBe(1)
    expect(summary.evalWins).toBe(2)
  })

  it('runs the complete balanced pack when all twelve samples are requested', async () => {
    const { ctx, sessionId } = await withEvalPack()

    const result = await ctx.promptOptimizer.runEvalPack({ sessionId, count: 12 }, new AbortController().signal)

    expect(result.samples).toHaveLength(12)
    expect(result.judged).toBe(12)
    expect(result.improved).toBe(12)
  })

  it('degrades a sample to unscored when its judge round is unreadable', async () => {
    const { ctx, sessionId } = await withEvalPack(true)

    const result = await ctx.promptOptimizer.runEvalPack({ sessionId, count: 1 }, new AbortController().signal)

    expect(result.samples[0]).toMatchObject({ id: 'embedded-uart', improved: false })
    expect(result.samples[0]!.rawTotal).toBeUndefined()
    expect(result.samples[0]!.optimizedTotal).toBeUndefined()
    expect(result.improved).toBe(0)
    expect(result.judged).toBe(0)
  })

  it('rejects an out-of-range count before any dispatch, and a missing session fails at route resolution', async () => {
    const { ctx, sessionId } = await withEvalPack()
    await expect(ctx.promptOptimizer.runEvalPack({ sessionId, count: 13 }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'PROMPT_OPTIMIZER_BAD_EVAL_COUNT' })
    await expect(ctx.promptOptimizer.runEvalPack({ sessionId, count: 0 }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'PROMPT_OPTIMIZER_BAD_EVAL_COUNT' })
    await expect(ctx.promptOptimizer.runEvalPack({ sessionId: SessionId('gone') }, new AbortController().signal))
      .rejects.toMatchObject({ code: 'PROMPT_OPTIMIZER_NO_ROUTE' })
  })
})
