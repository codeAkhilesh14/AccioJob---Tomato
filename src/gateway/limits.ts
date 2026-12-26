import { sql } from '../shared/db.ts'
import { log } from '../shared/log.ts'
import { redis } from '../shared/redis.ts'
import { ApiError } from './errors.ts'
import type { Caller } from './teams.ts'

/**
 * One atomic script decides everything: sliding-window requests per key, then team budgets.
 * Requests in flight hold a reservation, so a burst cannot slip past a nearly spent budget.
 */
const ADMIT = `
local rate, spend, held = KEYS[1], KEYS[2], KEYS[3]
local now, rpm, id = tonumber(ARGV[1]), tonumber(ARGV[2]), ARGV[3]
local maxInr, maxTok = tonumber(ARGV[4]), tonumber(ARGV[5])
if rpm >= 0 then
  redis.call('ZREMRANGEBYSCORE', rate, '-inf', now - 60000)
  if redis.call('ZCARD', rate) >= rpm then
    local oldest = redis.call('ZRANGE', rate, 0, 0, 'WITHSCORES')[2] or now
    return {'rpm', tostring(oldest + 60000 - now)}
  end
end
if redis.call('EXISTS', spend) == 0 then return {'seed'} end
local function used(field)
  return tonumber(redis.call('HGET', spend, field) or '0'), tonumber(redis.call('HGET', held, field) or '0')
end
local inr, inrHeld = used('inr')
local tok, tokHeld = used('tok')
if maxInr >= 0 and inr + inrHeld >= maxInr then return {'budget_inr', tostring(inr)} end
if maxTok >= 0 and tok + tokHeld >= maxTok then return {'budget_tokens', tostring(tok)} end
if rpm >= 0 then
  redis.call('ZADD', rate, now, id)
  redis.call('PEXPIRE', rate, 60000)
end
redis.call('HINCRBYFLOAT', held, 'inr', ARGV[6])
redis.call('HINCRBYFLOAT', held, 'tok', ARGV[7])
redis.call('EXPIRE', held, 180)
return {'ok'}`

/** Budgets reset on the 1st, Indian time. */
const month = (d = new Date()) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7)
const spendKey = (teamId: string) => `spend:${teamId}:${month()}`
const heldKey = (teamId: string) => `held:${teamId}`

/** After a Redis restart the counters are rebuilt from the trace store. */
async function seed(teamId: string) {
  const [row] = await sql<{ inr: number; tok: number }[]>`
    select coalesce(sum(cost_inr), 0)::float8 as inr, coalesce(sum(tokens_in + tokens_out), 0) as tok from traces
    where team_id = ${teamId} and kind in ('chat', 'eval') and ts >= date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'`
  const key = spendKey(teamId)
  await redis.multi().hsetnx(key, 'inr', row.inr).hsetnx(key, 'tok', row.tok).expire(key, 40 * 86400).exec()
}

export interface Reservation { settle: (costInr: number, tokens: number) => Promise<void> }

export async function admit(caller: Caller, requestId: string, estimate: { inr: number; tokens: number }): Promise<Reservation> {
  const { team, keyId, rpm } = caller
  const run = () => redis.eval(ADMIT, 3, `rate:${keyId}`, spendKey(team.id), heldKey(team.id),
    Date.now(), rpm ?? -1, requestId, team.budget_inr ?? -1, team.budget_tokens ?? -1, estimate.inr, estimate.tokens) as Promise<string[]>
  let verdict: string[]
  try {
    verdict = await run()
    if (verdict[0] === 'seed') { await seed(team.id); verdict = await run() }
  } catch (err) {
    // Availability over strictness: without Redis we serve traffic unmetered rather than go down.
    log.error({ err }, 'limits unavailable, admitting request')
    return { settle: async () => {} }
  }
  const [result, detail] = verdict
  if (result === 'rpm') {
    const seconds = Math.max(1, Math.ceil(Number(detail) / 1000))
    throw new ApiError(429, 'rate_limit_exceeded', `This key is limited to ${rpm} requests per minute. Retry in ${seconds}s.`,
      { 'retry-after': String(seconds), 'x-ratelimit-limit-requests': String(rpm), 'x-ratelimit-remaining-requests': '0' })
  }
  if (result === 'budget_inr') throw new ApiError(429, 'budget_exceeded', `Team "${team.name}" has used ₹${Number(detail).toFixed(2)} of its ₹${team.budget_inr} budget this month.`)
  if (result === 'budget_tokens') throw new ApiError(429, 'budget_exceeded', `Team "${team.name}" has used ${detail} of its ${team.budget_tokens} token budget this month.`)

  let settled = false
  return {
    settle: async (inr, tokens) => {
      if (settled) return
      settled = true
      await redis.multi()
        .hincrbyfloat(spendKey(team.id), 'inr', inr).hincrbyfloat(spendKey(team.id), 'tok', tokens)
        .hincrbyfloat(heldKey(team.id), 'inr', -estimate.inr).hincrbyfloat(heldKey(team.id), 'tok', -estimate.tokens)
        .exec().catch((err) => log.error({ err, team: team.id }, 'could not settle spend'))
    },
  }
}
