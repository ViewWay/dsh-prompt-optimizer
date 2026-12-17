/**
 * The optimizer reads Session state through projection wire views. 0.3.0 moved
 * the `inbox` lanes under `queues` in the projection's internal state, so the
 * deprecated `stateOf` read handed back a shape without `next-turn` and every
 * round failed with "inbox.next-turn is not iterable" while the stubbed suites
 * stayed green. These tests mount the real agent-loop projections instead.
 */
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, onTestFinished } from 'vitest'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { LlmAdapter, createUserMessage } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import PromptOptimizer from '../src/index.ts'
import type { Config } from '../src/index.ts'
import { OPTIMIZED_MARKER, CHANGES_MARKER, AC_MARKER } from '../src/meta-prompt.ts'
import { createSession } from './session-fixture.ts'

class RecordingAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []

  constructor() {
    super()
  }

  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model })
  }

  override async * stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(options)
    const text = [OPTIMIZED_MARKER, '重写后的草稿', CHANGES_MARKER, '- 补充了输出格式', AC_MARKER, '- 脚本存在且可运行'].join('\n')
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

const CONFIG: Config = {
  maxInputBytes: 10_000, maxOutputTokens: 64, timeoutMs: 1_000, verifyTimeoutMs: 2_000,
  domainPriors: true, skillAware: false, skipCheck: false, metrics: false, precedents: false,
}

/** Mount the harness services, the real AgentLoop projections, and the optimizer over two roles. */
async function withRealProjections(): Promise<{ ctx: Context; adapter: RecordingAdapter }> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountAgentLoopTestDependencies(ctx)
  await mountAgentLoopTestHarness(ctx)
  const adapter = new RecordingAdapter()
  ctx.llm.registerAdapter(['picker-route', 'current-route'], adapter)
  const roles = new Map([
    ['imp-code-reviewer.md', '# 代码评审员\n\n## 角色设定\n你是一名代码评审员，负责审查代码变更。\n'],
    ['oc-mechanical-engineer.md', '# 机械工程师\n结构设计与强度校核。\n'],
  ])
  ctx.provide('fs', {
    resolve: async (path: string) => path,
    listDir: async (dir: string) => [...roles.keys()].map(name => ({ name, type: 'file', target: `${dir}/${name}` })),
    readText: async (target: string) => {
      const text = roles.get(target.slice('/roles/'.length))
      if (text === undefined) throw new Error(`ENOENT: ${target}`)
      return text
    },
  } as never)
  await ctx.plugin(PromptOptimizer, { ...CONFIG, rolesDir: '/roles' })
  return { ctx, adapter }
}

describe('PromptOptimizer against the real agent-loop projections', () => {
  it('joins the queued messages of the real inbox projection into the ranking context', async () => {
    const { ctx } = await withRealProjections()
    const session = await createSession(ctx, SessionId('inbox-wire'))
    session.append('agent/inbox/spliced', {
      target: 'next-turn',
      start: 0,
      inserted: [createUserMessage({ content: [{ type: 'text', text: '排队中的机械结构校核请求' }], source: { kind: 'user' } })],
    })
    // The wire view stays flat; only the internal state nests its lanes under `queues`.
    expect(ctx.sessionProjections.getProjections(session, ['inbox']).values.inbox).toMatchObject({
      'next-turn': [{ content: [{ type: 'text', text: '排队中的机械结构校核请求' }] }],
      'next-step': [],
    })

    const ranked = await ctx.promptOptimizer.recommendRoles(
      { sessionId: session.id, text: '帮我看看图纸' }, new AbortController().signal,
    )

    expect(ranked[0]).toMatchObject({ id: 'oc-mechanical-engineer' })
    expect(ranked[0]!.score).toBeGreaterThan(0)
  })

  it('routes the round through the next selection of the real modelSelection projection', async () => {
    const { ctx, adapter } = await withRealProjections()
    const session = await createSession(ctx, SessionId('selection-wire'))
    session.append('model/selection', { provider: 'picker-route', model: 'picker-model' })

    const result = await ctx.promptOptimizer.optimize(
      { sessionId: session.id, text: '帮我写个脚本' }, new AbortController().signal,
    )

    expect(result.provider).toBe('picker-route')
    expect(adapter.requests[0]).toMatchObject({ provider: 'picker-route', model: 'picker-model' })
    expect(ctx.sessionProjections.getProjections(session, ['inbox']).values.inbox).toBeDefined()
  })
})
