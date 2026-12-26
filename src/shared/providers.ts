import { config } from './config.ts'
import { providerByName, type Model, type Usage } from './catalog.ts'

export type FailureKind = 'server' | 'timeout' | 'network' | 'rate_limit' | 'auth' | 'client'

export class UpstreamError extends Error {
  kind: FailureKind
  status: number
  retryAfterMs: number
  constructor(kind: FailureKind, status: number, message: string, retryAfterMs = 0) {
    super(message)
    this.kind = kind
    this.status = status
    this.retryAfterMs = retryAfterMs
  }
}

export interface ToolCall { index?: number; id?: string; type?: string; function: { name?: string; arguments?: string } }
export interface Message { role: string; content?: unknown; tool_calls?: ToolCall[]; tool_call_id?: string; name?: string }
export interface Completion {
  id: string
  object: string
  created: number
  model: string
  choices: { index: number; message: Message; finish_reason: string | null }[]
  usage: Usage
}
export interface Chunk {
  id: string
  object: string
  created: number
  model: string
  choices: { index: number; delta: Partial<Message> & { reasoning?: unknown; reasoning_content?: unknown }; finish_reason: string | null }[]
  usage?: Usage | null
  error?: { message?: string }
}

const REASONING_HEADROOM = 1024

/**
 * Gemini rejects tool calls without its own signature, which a call made by another provider never
 * has. Google's documented placeholder keeps a conversation alive when it falls back to Gemini.
 */
const signToolCalls = (messages: Message[]) => messages.map((msg) => {
  const [first, ...rest] = msg.tool_calls ?? []
  if (!first || (first as { extra_content?: unknown }).extra_content) return msg
  return { ...msg, tool_calls: [{ ...first, extra_content: { google: { thought_signature: 'skip_thought_signature_validator' } } }, ...rest] }
})

export function upstreamBody(m: Model, body: Record<string, unknown>) {
  const out: Record<string, unknown> = { ...m.defaults, ...body, model: m.name }
  if (m.provider === 'gemini') out.messages = signToolCalls(body.messages as Message[])
  // max_tokens means visible tokens. Without headroom a thinking model spends the whole
  // allowance on thoughts and returns an empty answer. max_completion_tokens stays strict.
  if (m.reasoning && typeof out.max_tokens === 'number') out.max_tokens += REASONING_HEADROOM
  return out
}

/** Aborts when nothing has arrived for `ms`. Each chunk pushes the deadline back. */
class Watchdog {
  #ctrl = new AbortController()
  #timer?: NodeJS.Timeout
  signal = this.#ctrl.signal
  reset(ms: number) {
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => this.#ctrl.abort(), ms)
  }
  stop() { clearTimeout(this.#timer) }
}

function toUpstreamError(err: unknown, dog: Watchdog, client: AbortSignal): unknown {
  if (err instanceof UpstreamError || client.aborted) return err
  if (dog.signal.aborted) return new UpstreamError('timeout', 504, 'provider timed out')
  return new UpstreamError('network', 502, `network error: ${(err as Error).message}`)
}

async function post(m: Model, body: Record<string, unknown>, signal: AbortSignal) {
  const provider = providerByName.get(m.provider)!
  const res = await fetch(`${provider.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${provider.apiKey}` },
    body: JSON.stringify(upstreamBody(m, body)),
    signal,
  })
  if (res.ok) return res
  const text = (await res.text()).slice(0, 500)
  const kind: FailureKind = res.status === 429 ? 'rate_limit' : res.status >= 500 || res.status === 408 ? 'server' : [401, 403].includes(res.status) ? 'auth' : 'client'
  throw new UpstreamError(kind, res.status, text, Number(res.headers.get('retry-after') ?? 0) * 1000)
}

export async function complete(m: Model, body: Record<string, unknown>, client: AbortSignal): Promise<Completion> {
  const dog = new Watchdog()
  dog.reset(config.timeouts.firstByteMs * 2) // the whole answer has to arrive, not just the first byte
  try {
    const res = await post(m, { ...body, stream: false }, AbortSignal.any([client, dog.signal]))
    const data = (await res.json()) as Completion
    if (!data.choices?.length) throw new UpstreamError('server', 502, 'provider returned no choices')
    for (const c of data.choices) {
      const msg = c.message as Message & { reasoning?: unknown; reasoning_content?: unknown }
      delete msg.reasoning
      delete msg.reasoning_content
    }
    data.usage = data.usage ?? estimateUsage(body.messages, textOf(data.choices[0].message.content))
    return data
  } catch (err) {
    throw toUpstreamError(err, dog, client)
  } finally {
    dog.stop()
  }
}

/**
 * Resolves only once the provider has sent something the caller can use. Until then nothing
 * has gone to the client, so the router is still free to fall back to another provider.
 */
export async function openStream(m: Model, body: Record<string, unknown>, client: AbortSignal): Promise<AsyncGenerator<Chunk>> {
  const dog = new Watchdog()
  dog.reset(config.timeouts.firstByteMs)
  try {
    const res = await post(m, { ...body, stream: true, stream_options: { include_usage: true } }, AbortSignal.any([client, dog.signal]))
    const chunks = readSse(res.body!)
    const head: Chunk[] = []
    let ready = false
    while (!ready) {
      const { value, done } = await chunks.next()
      if (done) throw new UpstreamError('server', 502, 'provider closed the stream before answering')
      head.push(value)
      ready = value.choices?.some((c) => c.delta?.content || c.delta?.tool_calls || c.finish_reason) ?? false
    }
    return (async function* () {
      try {
        yield* head
        dog.reset(config.timeouts.idleMs)
        for await (const chunk of chunks) {
          dog.reset(config.timeouts.idleMs)
          yield chunk
        }
      } catch (err) {
        throw toUpstreamError(err, dog, client)
      } finally {
        dog.stop()
      }
    })()
  } catch (err) {
    dog.stop()
    throw toUpstreamError(err, dog, client)
  }
}

export async function* readSse(stream: ReadableStream<Uint8Array>): AsyncGenerator<Chunk> {
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const bytes of stream) {
    buffer += decoder.decode(bytes, { stream: true })
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop()!
    for (const line of lines) {
      if (!line.startsWith('data:')) continue
      const data = line.slice(5).trim()
      if (data === '[DONE]') return
      if (!data) continue
      const chunk = JSON.parse(data) as Chunk
      if (chunk.error) throw new UpstreamError('server', 502, chunk.error.message ?? 'provider error in stream')
      yield chunk
    }
  }
}

export const textOf = (content: unknown): string =>
  typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((p) => (p?.type === 'text' ? p.text : '')).join('\n')
  : ''

export const estimateTokens = (value: unknown) => Math.ceil((typeof value === 'string' ? value : JSON.stringify(value) ?? '').length / 4)

export const estimateUsage = (prompt: unknown, output: string): Usage => {
  const p = estimateTokens(prompt)
  const c = estimateTokens(output)
  return { prompt_tokens: p, completion_tokens: c, total_tokens: p + c }
}
