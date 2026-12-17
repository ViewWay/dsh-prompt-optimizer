/** Session fixtures for the optimizer suites: the Memory Session data service, the Session Store, and live sessions. */
import type { Context } from '@deepseek-ai/cordis'
import { createLiveSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { Session, SessionId } from '@deepseek-ai/dsh-session'
import SessionStore from '@deepseek-ai/dsh-session-store'

/**
 * Mount the Memory Session data service ahead of the Session Store, which registers the kernel states Session reads.
 * @param ctx - calling test Context.
 */
export async function mountSessionStore(ctx: Context): Promise<void> {
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionStore)
}

/**
 * Create one store-owned Session that has entered the Store and completed its
 * creation announcement — the state the optimizer meets when it looks a Session
 * up by id.
 * @param ctx - calling test Context with the store mounted by {@link mountSessionStore}.
 * @param id - Session identity.
 * @returns the live Session.
 */
export function createSession(ctx: Context, id: SessionId): Promise<Session> {
  return createLiveSession(ctx, { id })
}
