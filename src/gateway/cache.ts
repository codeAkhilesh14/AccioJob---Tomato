import { createHash } from 'node:crypto'
import type { Usage } from '../shared/catalog.ts'
import { config } from '../shared/config.ts'
import { json, sql } from '../shared/db.ts'
import { log } from '../shared/log.ts'
import { textOf, type Message } from '../shared/providers.ts'
import { isVolatile, sameQuestion } from './cache-guard.ts'
import { embed, embedderBusy, similarity } from './embed.ts'
import type { Team } from './teams.ts'

export interface CachedAnswer { content: string; model: string; provider: string; usage: Usage }
export interface CacheSlot { team: Team; context: string; textHash: string; text: string }

const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/**
 * Only the last user message is compared by meaning. Everything else that shapes the answer
 * (system prompt, history, model, parameters) must match exactly, through the context hash.
 * Returns undefined when this request must not be cached.
 */
export function cacheSlot(team: Team, body: Record<string, unknown>, piiFound: boolean): CacheSlot | undefined {
  const { messages, stream: _s, stream_options: _o, user: _u, ...params } = body as { messages: Message[] } & Record<string, unknown>
  const last = messages.at(-1)
  const text = last?.role === 'user' ? textOf(last.content).trim() : ''
  if (!team.cache.enabled || !text || params.tools || Number(params.n ?? 1) > 1) return
  if (typeof last!.content !== 'string') return // images are invisible to the embedding
  // Two people's redacted messages look identical, and volatile questions change under us.
  if (piiFound || isVolatile(text)) return
  return { team, text, context: sha([messages.slice(0, -1), params]), textHash: sha(text.toLowerCase().replace(/\s+/g, ' ')) }
}

/**
 * The cache may never make a busy gateway slow. A quiet gateway waits for the lookup, a busy one
 * gives it 20 ms, and with too many lookups still running it goes straight to the provider.
 */
let active = 0
const MAX_ACTIVE = 4
const BUSY_REQUESTS = 10
const BUSY_TIMEOUT_MS = 20

export async function lookup(slot: CacheSlot, requestsInFlight: number): Promise<{ answer: CachedAnswer; similarity: number } | undefined> {
  if (active >= MAX_ACTIVE) return
  const limit = requestsInFlight > BUSY_REQUESTS ? BUSY_TIMEOUT_MS : config.timeouts.cacheLookupMs
  active++
  const search = find(slot)
    .catch((err) => { log.warn({ err }, 'cache lookup failed'); return undefined })
    .finally(() => { active-- })
  return Promise.race([search, new Promise<undefined>((r) => setTimeout(r, limit, undefined).unref())])
}

async function find({ team, context, textHash, text }: CacheSlot) {
  const scope = sql`team_id = ${team.id} and context = ${context} and expires_at > now()`
  type Row = { id: string; query: string; answer: CachedAnswer; score: number }
  let [row] = await sql<Row[]>`select id, query, answer, 1::float8 as score from semantic_cache where ${scope} and text_hash = ${textHash} limit 1`
  if (!row && !embedderBusy()) {
    const vector = `[${(await embed(text)).join(',')}]`
    const near = await sql<Row[]>`
      select id, query, answer, 1 - (embedding <=> ${vector}::vector) as score from semantic_cache
      where ${scope} order by embedding <=> ${vector}::vector limit 3`
    for (const r of near) {
      if (r.score < team.cache.threshold) break
      if (await sameQuestion(text, r.query, r.score, similarity)) { row = r; break }
    }
  }
  if (!row) return
  sql`update semantic_cache set hits = hits + 1 where id = ${row.id}`.catch(() => {})
  return { answer: row.answer, similarity: row.score }
}

export async function store({ team, context, textHash, text }: CacheSlot, answer: CachedAnswer) {
  try {
    const vector = `[${(await embed(text, { background: true })).join(',')}]`
    await sql`
      insert into semantic_cache (team_id, context, text_hash, query, embedding, answer, expires_at)
      values (${team.id}, ${context}, ${textHash}, ${text}, ${vector}::vector, ${json(answer)}, now() + ${team.cache.ttl_s} * interval '1 second')
      on conflict (team_id, context, text_hash) do update set answer = excluded.answer, expires_at = excluded.expires_at`
  } catch (err) {
    log.warn({ err }, 'cache store failed')
  }
}
