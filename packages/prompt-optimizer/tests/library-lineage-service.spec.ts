/** library lineage service flows: parent validation, restore, export/import remap with compensation. */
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

async function withLibrary(opt: { readonly failWritesAfter?: number } = {}): Promise<{
  ctx: Context
  sessionId: SessionId
  writes: number
}> {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await mountSessionStore(ctx)
  await ctx.plugin(LlmRuntime)
  const tables = new Map<string, Map<string, unknown>>()
  let writes = 0
  ctx.provide('storageDomain', {
    open: async () => ({
      table: (name: string) => {
        const table = tables.get(name) ?? new Map()
        tables.set(name, table)
        return {
          get: (key: string) => table.get(key),
          put: async (key: string, value: unknown) => {
            if (opt.failWritesAfter !== undefined && writes >= opt.failWritesAfter) throw new Error('storage gone')
            writes += 1
            table.set(key, value)
          },
          delete: async (key: string) => table.delete(key),
          entries: () => table.entries(),
        }
      },
    }),
  } as never)
  await ctx.plugin(PromptOptimizer, CONFIG)
  const session = await createSession(ctx, SessionId('library-session'))
  return { ctx, sessionId: session.id, writes }
}

describe('library lineage service', () => {
  it('saves a lineage chain, validates parent ownership, and restores the head as a new child', async () => {
    const { ctx, sessionId } = await withLibrary()
    const signal = new AbortController().signal
    const root = await ctx.promptOptimizer.savePrompt({ sessionId, title: 'v1', text: '第一版' }, signal)
    const child = await ctx.promptOptimizer.savePrompt({
      sessionId, title: 'v2', text: '第二版', parentVersionId: root.id,
    }, signal)
    expect(child.promptId).toBe(root.promptId)
    expect(child.parentVersionId).toBe(root.id)
    await expect(ctx.promptOptimizer.savePrompt({
      sessionId, title: ' alien ', text: 'x', parentVersionId: root.id, promptId: 'other-lineage',
    }, signal)).rejects.toThrow(/same prompt lineage/)
    await expect(ctx.promptOptimizer.savePrompt({
      sessionId, title: 'v3', text: 'x', parentVersionId: 'missing',
    }, signal)).rejects.toThrow(/no parent version carries id/)
    await expect(ctx.promptOptimizer.savePrompt({
      sessionId, title: 'v3', text: 'x', provider: 'p',
    }, signal)).rejects.toThrow(/supplied together/)
    await expect(ctx.promptOptimizer.savePrompt({
      sessionId, title: 'v3', text: 'x', promptId: '  ',
    }, signal)).rejects.toThrow(/cannot be empty/)

    const restored = await ctx.promptOptimizer.restorePrompt({ sessionId, versionId: root.id }, signal)
    expect(restored.id).not.toBe(root.id)
    expect(restored.text).toBe(root.text)
    expect(restored.promptId).toBe(root.promptId)
    expect(restored.parentVersionId).toBe(child.id)
    expect(restored.restoredFromVersionId).toBe(root.id)
  })

  it('continues an existing lineage when saving with an explicit prompt id', async () => {
    const { ctx, sessionId } = await withLibrary()
    const signal = new AbortController().signal
    const root = await ctx.promptOptimizer.savePrompt({ sessionId, title: 'v1', text: '第一版' }, signal)
    const promptId = root.promptId
    const continued = await ctx.promptOptimizer.savePrompt({ sessionId, title: '续写版本', text: '第二版', promptId }, signal)
    expect(continued.parentVersionId).toBe(root.id)
    expect(continued.promptId).toBe(promptId)
    const again = await ctx.promptOptimizer.savePrompt({ sessionId, title: '再续写', text: '第三版', promptId }, signal)
    expect(again.parentVersionId).toBe(continued.id)
    const lineage = (await ctx.promptOptimizer.listPrompts(signal)).filter(entry => entry.promptId === promptId)
    expect(lineage).toHaveLength(3)
    expect(lineage.find(entry => entry.id === root.id)!.parentVersionId).toBeUndefined()
    expect(lineage.find(entry => entry.id === continued.id)!.parentVersionId).toBe(root.id)
    expect(lineage.find(entry => entry.id === again.id)!.parentVersionId).toBe(continued.id)
  })

  it('keeps an explicit prompt id for an unknown lineage as a parentless root', async () => {
    const { ctx, sessionId } = await withLibrary()
    const signal = new AbortController().signal
    const entry = await ctx.promptOptimizer.savePrompt({ sessionId, title: '新谱系', text: '根', promptId: 'fresh-lineage' }, signal)
    expect(entry.promptId).toBe('fresh-lineage')
    expect(entry.parentVersionId).toBeUndefined()
  })

  it('exports the portable envelope sorted by id', async () => {
    const { ctx, sessionId } = await withLibrary()
    const signal = new AbortController().signal
    const root = await ctx.promptOptimizer.savePrompt({ sessionId, title: 'v1', text: '第一版' }, signal)
    await ctx.promptOptimizer.savePrompt({ sessionId, title: 'v2', text: '第二版', parentVersionId: root.id }, signal)
    const exported = await ctx.promptOptimizer.exportPromptLibrary(signal)
    expect(exported.format).toBe('dsh-prompt-library')
    expect(exported.schemaVersion).toBe(1)
    expect(exported.entries.map(entry => entry.title)).toEqual([...exported.entries].map(entry => entry.title))
    const ids = exported.entries.map(entry => entry.id)
    expect(ids).toEqual([...ids].sort((left, right) => left.localeCompare(right)))
  })

  it('imports a payload with fresh ids, remapped lineage, and preserves nothing of the source ids', async () => {
    const { ctx, sessionId } = await withLibrary()
    const signal = new AbortController().signal
    const payload = JSON.stringify({
      format: 'dsh-prompt-library', schemaVersion: 1,
      entries: [
        { id: 'src-1', title: 'v1', text: '第一版', createdAt: '2026-10-24T12:34:56.000Z', sourceSessionId: 'elsewhere' },
        { id: 'src-2', title: 'v2', text: '第二版', createdAt: '2026-10-25T12:34:56.000Z', sourceSessionId: 'elsewhere', parentVersionId: 'src-1', promptId: 'src-1' },
      ],
    })
    const result = await ctx.promptOptimizer.importPromptLibrary({ sessionId, payload }, signal)
    expect(result.imported).toHaveLength(2)
    for (const entry of result.imported) {
      expect(entry.id).not.toMatch(/^src-/)
      expect(entry.sourceSessionId).toBe(sessionId)
    }
    const child = result.imported[1]!
    expect(result.idMap['src-2']).toBe(child.id)
    expect(child.parentVersionId).toBe(result.idMap['src-1'])
    expect(child.promptId).toBe(result.imported[0]!.promptId)
    const listed = await ctx.promptOptimizer.listPrompts(signal)
    expect(listed).toHaveLength(2)
  })

  it('re-importing the same lineage remaps both ids and prompt ids onto a second copy', async () => {
    const { ctx, sessionId } = await withLibrary()
    const signal = new AbortController().signal
    const payload = JSON.stringify({
      format: 'dsh-prompt-library', schemaVersion: 1,
      entries: [
        { id: 'src-1', title: 'v1', text: '第一版', createdAt: '2026-10-24T12:34:56.000Z', sourceSessionId: 'elsewhere', promptId: 'shared' },
        { id: 'src-2', title: 'v2', text: '第二版', createdAt: '2026-10-25T12:34:56.000Z', sourceSessionId: 'elsewhere', parentVersionId: 'src-1', promptId: 'shared' },
      ],
    })
    const first = await ctx.promptOptimizer.importPromptLibrary({ sessionId, payload }, signal)
    const second = await ctx.promptOptimizer.importPromptLibrary({ sessionId, payload }, signal)
    expect(second.imported[0]!.promptId).not.toBe(first.imported[0]!.promptId)
    expect(second.imported[1]!.promptId).toBe(second.imported[0]!.promptId)
    expect((await ctx.promptOptimizer.listPrompts(signal))).toHaveLength(4)
  })

  it('rejects malformed envelopes, duplicate ids, missing parents, and cycles', async () => {
    const { ctx, sessionId } = await withLibrary()
    const signal = new AbortController().signal
    const rejects = async (payload: unknown, message: RegExp): Promise<void> => {
      await expect(ctx.promptOptimizer.importPromptLibrary({ sessionId, payload: JSON.stringify(payload) }, signal)).rejects.toThrow(message)
    }
    await expect(ctx.promptOptimizer.importPromptLibrary({ sessionId, payload: '{bad' }, signal)).rejects.toThrow(/not valid JSON/)
    await rejects({ format: 'other', schemaVersion: 1, entries: [] }, /supported envelope/)
    await rejects({
      format: 'dsh-prompt-library', schemaVersion: 1,
      entries: [
        { id: 'a', title: 't', text: 'x', createdAt: '2026-10-24T12:34:56.000Z', sourceSessionId: 's' },
        { id: 'a', title: 't2', text: 'y', createdAt: '2026-10-24T12:34:56.000Z', sourceSessionId: 's' },
      ],
    }, /duplicate ids or missing parents/)
    await rejects({
      format: 'dsh-prompt-library', schemaVersion: 1,
      entries: [
        { id: 'a', title: 't', text: 'x', createdAt: '2026-10-24T12:34:56.000Z', sourceSessionId: 's', parentVersionId: 'ghost' },
      ],
    }, /duplicate ids or missing parents/)
    await rejects({
      format: 'dsh-prompt-library', schemaVersion: 1,
      entries: [
        { id: 'a', title: 't', text: 'x', createdAt: '2026-10-24T12:34:56.000Z', sourceSessionId: 's', parentVersionId: 'b' },
        { id: 'b', title: 't', text: 'x', createdAt: '2026-10-24T12:34:56.000Z', sourceSessionId: 's', parentVersionId: 'a' },
      ],
    }, /cycle/)
    const oversized = '{"format":"dsh-prompt-library","schemaVersion":1,"entries":[],"pad":"' + 'x'.repeat(2_100_000) + '"}'
    await expect(ctx.promptOptimizer.importPromptLibrary({ sessionId, payload: oversized }, signal))
      .rejects.toThrow(/2 MB/)
  })

  it('rolls back partial writes when storage fails mid-import', async () => {
    const { ctx, sessionId } = await withLibrary({ failWritesAfter: 1 })
    const signal = new AbortController().signal
    const payload = JSON.stringify({
      format: 'dsh-prompt-library', schemaVersion: 1,
      entries: [
        { id: 'src-1', title: 'v1', text: '第一版', createdAt: '2026-10-24T12:34:56.000Z', sourceSessionId: 'elsewhere' },
        { id: 'src-2', title: 'v2', text: '第二版', createdAt: '2026-10-25T12:34:56.000Z', sourceSessionId: 'elsewhere', parentVersionId: 'src-1', promptId: 'src-1' },
      ],
    })
    await expect(ctx.promptOptimizer.importPromptLibrary({ sessionId, payload }, signal)).rejects.toThrow(/storage gone/)
    const listed = await ctx.promptOptimizer.listPrompts(signal)
    expect(listed.filter(entry => entry.sourceSessionId === sessionId)).toHaveLength(0)
  })
})
