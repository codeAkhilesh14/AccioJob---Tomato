import { createHash, timingSafeEqual } from 'node:crypto'
import { config } from '../shared/config.ts'
import { sql } from '../shared/db.ts'
import { log } from '../shared/log.ts'
import { onConfigChange } from '../shared/redis.ts'
import { ApiError } from './errors.ts'
import type { Policy } from './router.ts'

export interface Team {
  id: string
  name: string
  rpm: number
  budget_inr: number | null
  budget_tokens: number | null
  policy: Policy
  blocked_topics: string[]
  cache: { enabled: boolean; threshold: number; ttl_s: number }
}
export interface Caller { team: Team; keyId: string | null; rpm: number | null }

export const hashKey = (key: string) => createHash('sha256').update(key).digest('hex')

/**
 * Teams and prompts are read from memory on the hot path. Edits clear the cache through Redis
 * pub/sub; the TTL is only the safety net. If Postgres is down we keep serving stale entries.
 */
const TTL = 30_000
const cache = new Map<string, { value: unknown; at: number }>()
let edits = 0
onConfigChange(() => { edits++; for (const e of cache.values()) e.at = 0 }).catch((err) => log.warn({ err }, 'config subscription failed'))

async function cached<T>(key: string, load: () => Promise<T | undefined>): Promise<T | undefined> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL) return hit.value as T
  const before = edits
  try {
    const value = await load()
    if (value === undefined) cache.delete(key) // unknown keys are never remembered, so new ones work at once
    else cache.set(key, { value, at: before === edits ? Date.now() : 0 }) // an edit during the read makes it stale
    return value
  } catch (err) {
    if (!hit) throw err
    log.error({ err }, 'control database unreachable, serving stale config')
    return hit.value as T
  }
}

const TEAM = sql`t.id, t.name, t.rpm, t.budget_inr, t.budget_tokens, t.policy, t.blocked_topics, t.cache`
const isInternal = (key: string) => timingSafeEqual(Buffer.from(hashKey(key)), Buffer.from(hashKey(config.internalKey)))

export async function authenticate(headers: Record<string, unknown>): Promise<Caller> {
  const key = String(headers.authorization ?? '').match(/^Bearer\s+(\S+)$/i)?.[1]
  if (!key) throw new ApiError(401, 'missing_api_key', 'Send your key as "Authorization: Bearer <key>".')

  // The eval runner acts for a team without holding its key.
  if (isInternal(key)) {
    const id = String(headers['x-tomato-team'] ?? '')
    const team = await cached(`team:${id}`, async () => (await sql<Team[]>`select ${TEAM} from teams t where t.id::text = ${id}`)[0])
    if (!team) throw new ApiError(400, 'unknown_team', 'x-tomato-team does not match a team.')
    return { team, keyId: null, rpm: null }
  }

  const hash = hashKey(key)
  const row = await cached(`key:${hash}`, async () =>
    (await sql<(Team & { key_id: string; key_rpm: number | null })[]>`
      select ${TEAM}, k.id as key_id, k.rpm as key_rpm
      from api_keys k join teams t on t.id = k.team_id
      where k.hash = ${hash} and k.revoked_at is null`)[0])
  if (!row) throw new ApiError(401, 'invalid_api_key', 'This API key is not valid or was revoked.')
  return { team: row, keyId: row.key_id, rpm: row.key_rpm ?? row.rpm }
}

export interface PromptRef { id: string; version?: number; variables?: Record<string, string | number> }

/** Renders a registry prompt. Without a version it uses the live one, so promoting needs no deploy. */
export async function renderPrompt(team: Team, ref: PromptRef): Promise<{ text: string; version: number }> {
  const row = await cached(`prompt:${team.id}:${ref.id}:${ref.version ?? 'live'}`, async () =>
    (await sql<{ template: string; version: number }[]>`
      select v.template, v.version from prompts p
      join prompt_versions v on v.prompt_id = p.id and v.version = coalesce(${ref.version ?? null}::int, p.live_version)
      where p.team_id = ${team.id} and p.name = ${ref.id}`)[0])
  if (!row) throw new ApiError(404, 'prompt_not_found', `Prompt "${ref.id}"${ref.version ? ` v${ref.version}` : ''} does not exist for this team.`)
  const missing = new Set<string>()
  const text = row.template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name: string) => {
    const value = ref.variables?.[name]
    if (value === undefined) missing.add(name)
    return String(value ?? '')
  })
  if (missing.size) throw new ApiError(400, 'missing_prompt_variables', `Prompt "${ref.id}" needs: ${[...missing].join(', ')}.`)
  return { text, version: row.version }
}
