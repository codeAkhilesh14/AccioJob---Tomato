import { config } from './config.ts'

export interface Provider { name: string; baseUrl: string; apiKey: string }

export interface Model {
  /** Public id, "<provider>/<upstream name>". */
  id: string
  provider: string
  name: string
  /** USD per 1M tokens. */
  price: { in: number; out: number }
  priceFrom?: { date: string; in: number; out: number }
  /** 0-100, our own ranking used by the "quality" strategy. */
  quality: number
  /** Starting latency guess in ms, replaced by live measurements. */
  latencyMs: number
  context: number
  jsonSchema: boolean
  /** Thinking tokens count against the output limit, so we add headroom. */
  reasoning: boolean
  defaults?: Record<string, unknown>
}

const providers: (Provider | false)[] = [
  !!config.groqKey && { name: 'groq', baseUrl: 'https://api.groq.com/openai/v1', apiKey: config.groqKey },
  !!config.geminiKey && { name: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', apiKey: config.geminiKey },
  !!config.mockProviderUrl && { name: 'mock-a', baseUrl: `${config.mockProviderUrl}/a/v1`, apiKey: 'mock' },
  !!config.mockProviderUrl && { name: 'mock-b', baseUrl: `${config.mockProviderUrl}/b/v1`, apiKey: 'mock' },
]

const model = (provider: string, name: string, m: Omit<Model, 'id' | 'provider' | 'name'>): Model => ({ id: `${provider}/${name}`, provider, name, ...m })
const thinking = { jsonSchema: true, reasoning: true, defaults: { reasoning_effort: 'low' } }

// Prices checked on the providers' docs on 26 Dec 2026.
const catalog: Model[] = [
  model('groq', 'openai/gpt-oss-20b', { price: { in: 0.17, out: 0.36 }, quality: 70, latencyMs: 600, context: 131_072, ...thinking }),
  model('groq', 'openai/gpt-oss-120b', { price: { in: 0.33, out: 0.71 }, quality: 84, latencyMs: 900, context: 131_072, ...thinking }),
  model('groq', 'qwen/qwen3.8-27b', { price: { in: 0.8, out: 4 }, quality: 80, latencyMs: 1000, context: 131_072, jsonSchema: true, reasoning: true }),
  model('gemini', 'gemini-3.1-flash-lite', { price: { in: 0.25, out: 1.5 }, quality: 75, latencyMs: 1200, context: 1_048_576, ...thinking }),
  model('gemini', 'gemini-3.5-flash-lite', { price: { in: 0.3, out: 2.5 }, quality: 82, latencyMs: 1300, context: 1_048_576, ...thinking }),
  model('gemini', 'gemini-3.8-flash', { price: { in: 0.75, out: 3.75 }, priceFrom: { date: '2027-01-01', in: 1.5, out: 7.5 }, quality: 92, latencyMs: 2200, context: 1_048_576, ...thinking }),
  model('mock-a', 'cheap', { price: { in: 0.1, out: 0.2 }, quality: 50, latencyMs: 300, context: 32_000, jsonSchema: true, reasoning: false }),
  model('mock-b', 'smart', { price: { in: 1, out: 2 }, quality: 90, latencyMs: 200, context: 32_000, jsonSchema: false, reasoning: false }),
]

export const enabledProviders = providers.filter((p) => !!p)
export const providerByName = new Map(enabledProviders.map((p) => [p.name, p]))
export const models = catalog.filter((m) => providerByName.has(m.provider))

/** Accepts the full id ("groq/openai/gpt-oss-20b") or the provider's own name. */
export const findModel = (name: string) => models.find((m) => m.id === name || m.name === name)

export const priceOf = (m: Model, now = new Date()) => (m.priceFrom && now >= new Date(m.priceFrom.date) ? m.priceFrom : m.price)

export interface Usage { prompt_tokens: number; completion_tokens: number; total_tokens: number }

export const costInr = (m: Model, u: Usage) => {
  const p = priceOf(m)
  // Gemini reports thinking tokens only in total_tokens, and bills them as output.
  const output = Math.max(u.completion_tokens, u.total_tokens - u.prompt_tokens)
  return ((u.prompt_tokens * p.in + output * p.out) / 1e6) * config.usdInr
}
