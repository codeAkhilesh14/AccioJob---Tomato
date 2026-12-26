import { findModel, models, type Model } from '../shared/catalog.ts'
import { UpstreamError } from '../shared/providers.ts'
import { log } from '../shared/log.ts'
import { redis, sleep } from '../shared/redis.ts'
import { CircuitBreaker } from './breaker.ts'

export type Strategy = 'cheapest' | 'fastest' | 'quality'
export interface Policy {
  strategy: Strategy
  /** Named routes: a team can send model "support" and tune its strategy here. */
  routes?: Record<string, Strategy>
  /** Restricts the team to these model ids. */
  allow?: string[]
  ab?: { model: string; percent: number }
  shadow?: { model: string; percent: number }
}
export interface Attempt { model: string; provider: string; ok: boolean; error?: string; status?: number; ms: number }
export interface Needs { contextTokens: number; stream: boolean }

const BUILT_IN: Record<string, Strategy> = { cheapest: 'cheapest', fastest: 'fastest', quality: 'quality', best: 'quality' }

// ---- live latency, used by "fastest" ----
const LATENCY_TTL = 5 * 60_000
const latency = new Map<string, { ms: number; at: number }>()
const latencyKey = (m: Model, stream: boolean) => `${m.id}:${stream}`
const latencyOf = (m: Model, stream: boolean) => {
  const seen = latency.get(latencyKey(m, stream))
  // Old measurements expire, so a model that was slow once gets another chance.
  return seen && Date.now() - seen.at < LATENCY_TTL ? seen.ms : m.latencyMs
}
const observeLatency = (m: Model, stream: boolean, ms: number) => {
  latency.set(latencyKey(m, stream), { ms: latencyOf(m, stream) * 0.7 + ms * 0.3, at: Date.now() })
}

const blendedPrice = (m: Model) => (m.price.in * 3 + m.price.out) / 4

/** Orders every usable model for this request. The first is the choice, the rest are fallbacks. */
export function plan(requested: string, policy: Policy, needs: Needs): { route: string; strategy: Strategy; candidates: Model[] } {
  const strategy = policy.routes?.[requested] ?? BUILT_IN[requested] ?? policy.strategy
  const score: Record<Strategy, (m: Model) => number> = {
    cheapest: blendedPrice,
    fastest: (m) => latencyOf(m, needs.stream),
    quality: (m) => -m.quality,
  }
  const candidates = models
    .filter((m) => m.context >= needs.contextTokens && (!policy.allow?.length || policy.allow.includes(m.id)))
    .sort((a, b) => score[strategy](a) - score[strategy](b))
  const pinned = findModel(requested)
  const first = pinned && candidates.find((m) => m.id === pinned.id)
  return {
    route: policy.routes?.[requested] || BUILT_IN[requested] ? requested : first ? 'pinned' : 'default',
    strategy,
    candidates: first ? [first, ...candidates.filter((m) => m !== first)] : candidates,
  }
}

// ---- resilience ----
const publishState = (key: string, state: string) => {
  log.warn({ circuit: key, state }, 'circuit breaker changed state')
  redis.multi().hset('breakers', key, JSON.stringify({ state, at: Date.now() })).expire('breakers', 3600).exec().catch(() => {})
}
export const breaker = new CircuitBreaker(publishState)
const rateLimitedUntil = new Map<string, number>()
const MAX_RETRIES = 1

export interface RunOptions {
  attempts: Attempt[]
  signal: AbortSignal
  stream: boolean
  chaos: Set<string>
  teamId: string
}

/**
 * Tries candidates in order until one answers.
 *  - 5xx and network errors: one retry with jittered backoff, then another provider.
 *  - timeouts and bad provider credentials: straight to another provider.
 *  - 429: that model rests for Retry-After, next model takes over.
 *  - other 4xx: one more provider gets a try, since some rejections are provider quirks.
 */
export async function withFallback<T>(candidates: Model[], run: (m: Model) => Promise<T>, o: RunOptions): Promise<{ value: T; model: Model }> {
  const queue = [...candidates]
  const failedProviders = new Set<string>()
  let clientError: UpstreamError | undefined
  const note = (m: Model, ms: number, err?: UpstreamError | string) =>
    o.attempts.push({
      model: m.id, provider: m.provider, ok: !err, ms: Math.round(ms),
      ...(typeof err === 'string' ? { error: err } : err && { error: err.kind, status: err.status }),
    })

  while (queue.length) {
    const other = queue.findIndex((m) => !failedProviders.has(m.provider))
    const [m] = queue.splice(Math.max(other, 0), 1)

    if ((rateLimitedUntil.get(m.id) ?? 0) > Date.now()) { note(m, 0, 'resting_after_429'); continue }
    // One circuit per model: an overloaded model must not take its healthy siblings down with it.
    // Injected failures use the team's own circuit. A chaos test exercises the breaker for real
    // without ever cutting other teams off from a healthy provider.
    const circuit = o.chaos.has(m.provider) ? `chaos:${o.teamId}:${m.provider}` : m.id
    if (!breaker.allow(circuit)) {
      note(m, 0, 'circuit_open')
      failedProviders.add(m.provider)
      continue
    }

    for (let retry = 0; retry <= MAX_RETRIES; retry++) {
      if (retry) await sleep(100 * 2 ** retry * (0.5 + Math.random() / 2))
      const t0 = performance.now()
      try {
        if (o.chaos.has(m.provider)) throw new UpstreamError('server', 503, 'injected by X-Tomato-Chaos')
        const value = await run(m)
        const ms = performance.now() - t0
        breaker.success(circuit)
        observeLatency(m, o.stream, ms)
        note(m, ms)
        return { value, model: m }
      } catch (err) {
        if (o.signal.aborted || !(err instanceof UpstreamError)) throw err
        note(m, performance.now() - t0, err)
        log.warn({ model: m.id, kind: err.kind, status: err.status, detail: err.message }, 'provider attempt failed')
        if (err.kind === 'client') {
          breaker.success(circuit) // the provider is up, it just disliked the request
          if (clientError) throw clientError
          clientError = err
        } else if (err.kind === 'rate_limit') {
          breaker.success(circuit)
          rateLimitedUntil.set(m.id, Date.now() + (err.retryAfterMs || 5000))
          break
        } else {
          breaker.failure(circuit)
          if (['server', 'network'].includes(err.kind) && retry < MAX_RETRIES && breaker.state(circuit) === 'closed') continue
        }
        failedProviders.add(m.provider)
        break
      }
    }
  }
  if (clientError) throw clientError
  const resting = candidates.map((m) => (rateLimitedUntil.get(m.id) ?? 0) - Date.now()).filter((ms) => ms > 0)
  if (resting.length === candidates.length) throw new UpstreamError('rate_limit', 429, 'every provider is rate limiting us', Math.min(...resting))
  throw new UpstreamError('server', 503, 'every provider failed')
}
