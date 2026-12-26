/**
 * Circuit breaker, one circuit per key (a provider name).
 *
 * closed     requests flow. Opens after `minFailures` failures in a row (a hard outage), or when
 *            the window holds that many and they are at least half of all calls (a flaky provider).
 * open       calls are refused for `cooldownMs`, so a dead provider costs no latency.
 * half-open  after the cooldown one probe is let through. Success closes, failure re-opens.
 */
export type BreakerState = 'closed' | 'open' | 'half-open'
interface Circuit { state: BreakerState; openedAt: number; probeAt: number; streak: number; events: { at: number; ok: boolean }[] }

export class CircuitBreaker {
  #circuits = new Map<string, Circuit>()
  #opts = { windowMs: 30_000, minFailures: 5, cooldownMs: 15_000, probeTimeoutMs: 30_000 }
  #now: () => number
  #onChange: (key: string, state: BreakerState) => void

  constructor(onChange: (key: string, state: BreakerState) => void = () => {}, now: () => number = Date.now) {
    this.#onChange = onChange
    this.#now = now
  }

  #get(key: string) {
    let c = this.#circuits.get(key)
    if (!c) this.#circuits.set(key, (c = { state: 'closed', openedAt: 0, probeAt: 0, streak: 0, events: [] }))
    return c
  }

  #set(key: string, c: Circuit, state: BreakerState) {
    if (c.state === state) return
    c.state = state
    this.#onChange(key, state)
  }

  state = (key: string): BreakerState => this.#circuits.get(key)?.state ?? 'closed'

  allow(key: string): boolean {
    const c = this.#get(key)
    const now = this.#now()
    if (c.state === 'closed') return true
    if (c.state === 'open' && now - c.openedAt < this.#opts.cooldownMs) return false
    // A probe that never reported back (client hung up) must not block the circuit for good.
    if (c.state === 'half-open' && now - c.probeAt < this.#opts.probeTimeoutMs) return false
    c.probeAt = now
    this.#set(key, c, 'half-open')
    return true
  }

  success(key: string) {
    const c = this.#get(key)
    if (c.state !== 'closed') c.events = []
    this.#set(key, c, 'closed')
    this.#record(c, true)
  }

  failure(key: string) {
    const c = this.#get(key)
    this.#record(c, false)
    const failures = c.events.filter((e) => !e.ok).length
    if (c.state === 'half-open' || c.streak >= this.#opts.minFailures || (failures >= this.#opts.minFailures && failures * 2 >= c.events.length)) {
      c.openedAt = this.#now()
      this.#set(key, c, 'open')
    }
  }

  #record(c: Circuit, ok: boolean) {
    const now = this.#now()
    c.streak = ok ? 0 : now - (c.events.at(-1)?.at ?? now) < this.#opts.windowMs ? c.streak + 1 : 1
    c.events = c.events.filter((e) => now - e.at < this.#opts.windowMs)
    c.events.push({ at: now, ok })
  }
}
