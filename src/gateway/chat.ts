import type { FastifyReply, FastifyRequest } from 'fastify'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { z } from 'zod'
import { costInr, findModel, priceOf, type Model, type Usage } from '../shared/catalog.ts'
import { config } from '../shared/config.ts'
import { log } from '../shared/log.ts'
import { redactDeep, redactJsonString, type PiiCounts } from '../shared/pii.ts'
import { complete, estimateTokens, estimateUsage, openStream, textOf, UpstreamError, type Chunk, type Completion, type Message, type ToolCall } from '../shared/providers.ts'
import { enqueue } from '../shared/redis.ts'
import type { QueueItem, ShadowJob, Trace } from '../shared/trace.ts'
import { cacheSlot, lookup, store, type CacheSlot } from './cache.ts'
import { ApiError } from './errors.ts'
import { admit, type Reservation } from './limits.ts'
import { plan, withFallback, type Attempt, type RunOptions } from './router.ts'
import { outputCheck, schemaInstruction, type OutputCheck, type ResponseFormat } from './schema.ts'
import { authenticate, renderPrompt, type Caller, type Team } from './teams.ts'
import { blockedTopic } from './topics.ts'

const Body = z.object({
  model: z.string().min(1).default('auto'),
  messages: z.array(z.looseObject({ role: z.enum(['system', 'developer', 'user', 'assistant', 'tool', 'function']) })).default([]),
  stream: z.boolean().nullish(),
  stream_options: z.object({ include_usage: z.boolean().optional() }).nullish(),
  prompt: z.object({ id: z.string(), version: z.number().int().positive().optional(), variables: z.record(z.string(), z.union([z.string(), z.number()])).optional() }).optional(),
  max_tokens: z.number().int().positive().nullish(),
  max_completion_tokens: z.number().int().positive().nullish(),
  temperature: z.number().min(0).max(2).nullish(),
  top_p: z.number().min(0).max(1).nullish(),
  stop: z.union([z.string(), z.array(z.string())]).nullish(),
  seed: z.number().int().nullish(),
  n: z.number().int().min(1).max(1, 'only n=1 is supported').nullish(),
  presence_penalty: z.number().nullish(),
  frequency_penalty: z.number().nullish(),
  tools: z.array(z.looseObject({ type: z.string() })).nullish(),
  tool_choice: z.unknown().optional(),
  parallel_tool_calls: z.boolean().nullish(),
  response_format: z.looseObject({ type: z.enum(['text', 'json_object', 'json_schema']) }).nullish(),
  reasoning_effort: z.string().nullish(),
  user: z.string().nullish(),
})
type Body = z.infer<typeof Body>

const DEFAULT_OUTPUT_ESTIMATE = 512

/** Everything one request accumulates on its way through the pipeline. */
interface Ctx {
  reply: FastifyReply
  signal: AbortSignal
  started: number
  providerMs: number
  trace: Trace
  body: Body
  team: Team
  upstream: Record<string, unknown>
  reservation?: Reservation
  usage: Usage
  cost: number
}

let inFlight = 0

export async function chatCompletions(req: FastifyRequest, reply: FastifyReply) {
  const abort = new AbortController()
  reply.raw.on('close', () => { if (!reply.raw.writableEnded) abort.abort() })
  const ctx: Ctx = {
    reply, signal: abort.signal, started: performance.now(), providerMs: 0,
    trace: newTrace(req), body: undefined!, team: undefined!, upstream: {},
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }, cost: 0,
  }
  reply.raw.setHeader('x-tomato-request-id', ctx.trace.id)
  let known = false
  inFlight++
  try {
    const caller = await authenticate(req.headers)
    known = true
    await handle(req, ctx, caller)
  } catch (err) {
    fail(ctx, err)
  } finally {
    inFlight--
    await ctx.reservation?.settle(ctx.cost, ctx.usage.total_tokens)
    if (known) emitTrace(ctx)
  }
  return reply
}

async function handle(req: FastifyRequest, ctx: Ctx, caller: Caller) {
  const { trace, signal } = ctx
  const team = (ctx.team = caller.team)
  Object.assign(trace, { team_id: team.id, key_id: caller.keyId, kind: caller.keyId ? 'chat' : 'eval' })

  const parsed = Body.safeParse(req.body)
  if (!parsed.success) throw new ApiError(400, 'invalid_request', z.prettifyError(parsed.error))
  const body = (ctx.body = parsed.data)
  trace.requested_model = body.model
  trace.stream = !!body.stream

  let messages = body.messages as unknown as Message[]
  if (body.prompt) {
    const prompt = await renderPrompt(team, body.prompt)
    messages = [{ role: 'system', content: prompt.text }, ...messages]
    Object.assign(trace, { prompt_name: body.prompt.id, prompt_version: prompt.version })
  }
  if (!messages.length) throw new ApiError(400, 'invalid_request', 'messages must not be empty.')

  // --- PII leaves here, before anything is sent, cached or logged ---
  messages = redactMessages(messages, trace.pii)
  // Tool and schema definitions are prompt text too. Their numbers are limits like "maximum", so those stay.
  for (const key of ['tools', 'response_format', 'stop'] as const) body[key] = redactDeep<any>(body[key], trace.pii, { stringsOnly: true })
  trace.request = { messages: withoutImages(messages), tools: body.tools?.map((t) => (t.function as { name?: string })?.name) }
  const check = outputCheck(body.response_format as ResponseFormat | undefined)
  ctx.upstream = upstreamParams(body, messages)

  // --- Route ---
  const chaos = new Set(String(req.headers['x-tomato-chaos'] ?? '').split(/[;,]/).map((p) => p.trim().match(/^fail-provider=(.+)$/i)?.[1]).filter((p) => !!p) as string[])
  const contextTokens = estimateTokens(messages) + (body.max_tokens ?? body.max_completion_tokens ?? DEFAULT_OUTPUT_ESTIMATE)
  const routed = plan(body.model, team.policy, { contextTokens, stream: trace.stream })
  let { candidates } = routed
  if (!candidates.length) throw new ApiError(503, 'no_model_available', 'No enabled model fits this request and the team policy.')
  const ab = team.policy.ab
  const challenger = ab && routed.route !== 'pinned' ? findModel(ab.model) : undefined
  if (ab && challenger) {
    trace.variant = inBucket(body.user ?? trace.id, ab.percent) ? 'B' : 'A'
    candidates = candidates.filter((m) => m !== challenger)
    if (trace.variant === 'B' || !candidates.length) candidates.unshift(challenger)
  }
  if (req.headers['x-tomato-fallback'] === 'off') candidates = candidates.slice(0, 1)
  Object.assign(trace, { route: routed.route, strategy: routed.strategy })

  // --- Limits ---
  const estTokens = estimateTokens(messages) + Math.min(body.max_tokens ?? body.max_completion_tokens ?? DEFAULT_OUTPUT_ESTIMATE, 4096)
  const estInr = (estTokens * priceOf(candidates[0]).out * config.usdInr) / 1e6
  ctx.reservation = await admit(caller, trace.id, { inr: estInr, tokens: estTokens })

  const attempts = trace.attempts as Attempt[]
  const run: RunOptions = { attempts, signal, chaos, stream: trace.stream && !check, teamId: team.id }

  // --- Topic policy ---
  const verdict = await timeProvider(ctx, () => blockedTopic(team, messages, run))
  if (verdict?.usage) emitGuardrailTrace(ctx, verdict.model!, verdict.usage, verdict.cost!)
  if (verdict?.topic) throw new ApiError(400, 'blocked_topic', `This request is about "${verdict.topic}", which is blocked for team "${team.name}".`)

  // --- Semantic cache. A chaos request skips it, otherwise it would not test the fallback. ---
  const noCache = req.headers['x-tomato-cache'] === 'bypass' || /no-cache|no-store/.test(String(req.headers['cache-control'] ?? '')) || chaos.size > 0
  const slot = noCache ? undefined : cacheSlot(team, { ...ctx.upstream, model: body.model, prompt: body.prompt }, Object.keys(trace.pii).length > 0)
  if (slot) {
    trace.cache = 'miss'
    const hit = await lookup(slot, inFlight)
    if (hit) {
      const model = findModel(hit.answer.model)
      Object.assign(trace, { cache: 'hit', cache_similarity: hit.similarity, provider: hit.answer.provider, model: model?.id ?? hit.answer.model })
      return await sendCompletion(ctx, { message: { role: 'assistant', content: hit.answer.content }, finish: 'stop', usage: hit.answer.usage })
    }
  }

  if (body.stream && !check) await relayStream(ctx, candidates, run, slot)
  else await answerWhole(ctx, candidates, run, slot, check)
}

/** Buffered path: plain JSON responses, and anything whose output must be validated first. */
async function answerWhole(ctx: Ctx, candidates: Model[], run: RunOptions, slot: CacheSlot | undefined, check: OutputCheck | undefined) {
  const ask = (models: Model[], messages: Message[]) =>
    timeProvider(ctx, () => withFallback(models, (m) => complete(m, { ...ctx.upstream, messages, ...jsonParams(ctx.body, m, check) }, ctx.signal), run))
  const bill = (m: Model, u: Usage) => {
    ctx.cost += costInr(m, u)
    ctx.usage = { prompt_tokens: ctx.usage.prompt_tokens + u.prompt_tokens, completion_tokens: ctx.usage.completion_tokens + u.completion_tokens, total_tokens: ctx.usage.total_tokens + u.total_tokens }
  }

  let messages = ctx.upstream.messages as Message[]
  if (check) messages = [{ role: 'system', content: schemaInstruction(check.schema) }, ...messages]
  let { value, model } = await ask(candidates, messages)
  bill(model, value.usage)
  let choice = value.choices[0]

  if (check && !choice.message.tool_calls?.length) {
    let result = check.check(textOf(choice.message.content))
    if ('problem' in result) {
      ctx.trace.repaired = true
      const retry = await ask([model, ...candidates.filter((m) => m !== model)], [
        ...messages,
        { role: 'assistant', content: textOf(choice.message.content) || '(empty)' },
        { role: 'user', content: `That output was rejected: ${result.problem}. Reply again with only the corrected JSON.` },
      ])
      ;({ model } = retry)
      bill(model, retry.value.usage)
      choice = retry.value.choices[0]
      result = check.check(textOf(choice.message.content))
      if ('problem' in result) {
        recordModel(ctx, model)
        throw new ApiError(422, 'output_schema_mismatch', `The model's output did not match the schema, even after one repair attempt: ${result.problem}`)
      }
    }
    choice.message.content = result.json
  }

  recordModel(ctx, model)
  await sendCompletion(ctx, { message: choice.message, finish: choice.finish_reason, usage: ctx.usage })
  afterAnswer(ctx, slot, textOf(choice.message.content), choice.finish_reason, !!choice.message.tool_calls?.length)
}

/** Live path: chunks go to the client as they arrive. Fallback is possible until the first one. */
async function relayStream(ctx: Ctx, candidates: Model[], run: RunOptions, slot: CacheSlot | undefined) {
  const { value: chunks, model } = await timeProvider(ctx, () => withFallback(candidates, (m) => openStream(m, ctx.upstream, ctx.signal), run))
  recordModel(ctx, model)
  const overhead = performance.now() - ctx.started - ctx.providerMs
  let content = ''
  let finish: string | null = null
  let usage: Usage | undefined
  const tools: ToolCall[] = []
  try {
    await startSse(ctx)
    for await (const chunk of chunks) {
      if (chunk.usage) usage = chunk.usage
      const choices = (chunk.choices ?? []).flatMap((c) => {
        const { reasoning: _r, reasoning_content: _c, ...delta } = c.delta ?? {}
        content += textOf(delta.content)
        collectToolCalls(tools, delta.tool_calls)
        finish = c.finish_reason ?? finish
        return Object.keys(delta).length || c.finish_reason ? [{ index: c.index ?? 0, delta, finish_reason: c.finish_reason ?? null }] : []
      })
      if (choices.length) await writeSse(ctx, chunkOf(ctx, model.name, choices))
    }
  } finally {
    // Also runs when the client hangs up: tokens already produced are still paid for.
    ctx.trace.usage_estimated = !usage
    ctx.usage = usage ?? estimateUsage(ctx.upstream.messages, content + JSON.stringify(tools))
    ctx.cost = costInr(model, ctx.usage)
    ctx.trace.response = { content, tool_calls: tools }
    await ctx.reservation?.settle(ctx.cost, ctx.usage.total_tokens)
    ctx.trace.overhead_ms = overhead
  }
  await endSse(ctx, model.name, ctx.usage)
  afterAnswer(ctx, slot, content, finish, tools.length > 0)
}

// ---- after the answer: nothing below is awaited by the client ----

function afterAnswer(ctx: Ctx, slot: CacheSlot | undefined, content: string, finish: string | null, usedTools: boolean) {
  const { trace, team } = ctx
  if (slot && content && finish === 'stop' && !usedTools) void store(slot, { content, model: trace.model!, provider: trace.provider!, usage: ctx.usage })
  const shadow = team.policy.shadow
  if (shadow && trace.kind === 'chat' && content && shadow.model !== trace.model && inBucket(`shadow${trace.id}`, shadow.percent)) {
    const job: ShadowJob = {
      trace_id: trace.id, team_id: team.id, candidate: shadow.model, body: ctx.upstream,
      primary: { model: trace.model!, output: redactDeep(content), latency_ms: Math.round(performance.now() - ctx.started), cost_inr: ctx.cost },
    }
    void push('shadow', job)
  }
}

let dropped = 0
const push = (queue: string, item: unknown) =>
  enqueue(queue, item).catch((err) => log.error({ err, queue, dropped: ++dropped }, 'queue unavailable, item dropped'))

function emitTrace(ctx: Ctx) {
  const { trace } = ctx
  trace.latency_ms = Math.round(performance.now() - ctx.started)
  trace.overhead_ms ||= performance.now() - ctx.started - ctx.providerMs
  const billed = trace.cache !== 'hit'
  Object.assign(trace, {
    tokens_in: billed ? ctx.usage.prompt_tokens : 0,
    tokens_out: billed ? ctx.usage.total_tokens - ctx.usage.prompt_tokens : 0,
    cost_inr: ctx.cost,
    fallback: (trace.attempts as Attempt[]).length > 1 && (trace.attempts as Attempt[]).some((a) => !a.ok) && !trace.error,
    response: redactDeep(trace.response),
  })
  void push('traces', { type: 'trace', trace } satisfies QueueItem)
}

/** The platform pays for its own classifier, so this never touches the team's budget. */
function emitGuardrailTrace(ctx: Ctx, model: string, usage: Usage, cost: number) {
  const trace: Trace = {
    ...ctx.trace, id: randomUUID(), kind: 'guardrail', group_id: ctx.trace.id, model, provider: findModel(model)!.provider, status: 200,
    tokens_in: usage.prompt_tokens, tokens_out: usage.total_tokens - usage.prompt_tokens, cost_inr: cost, attempts: [], request: null,
    latency_ms: Math.round(ctx.providerMs),
  }
  void push('traces', { type: 'trace', trace } satisfies QueueItem)
}

// ---- output ----

const headersOf = ({ trace }: Ctx): Record<string, string> => ({
  'x-tomato-cache': trace.cache,
  'x-tomato-provider': trace.provider ?? '',
  'x-tomato-model': trace.model ?? '',
  'x-tomato-fallback': String((trace.attempts as Attempt[]).some((a) => !a.ok)),
})

interface Whole { message: Message; finish: string | null; usage: Usage }

async function sendCompletion(ctx: Ctx, { message, finish, usage }: Whole) {
  const { trace, body } = ctx
  trace.response = { content: message.content, tool_calls: message.tool_calls }
  const name = findModel(trace.model!)?.name ?? trace.model!
  await ctx.reservation?.settle(ctx.cost, ctx.cost || trace.cache !== 'hit' ? usage.total_tokens : 0)
  if (!body.stream) {
    const completion: Completion = {
      id: `chatcmpl-${trace.id}`, object: 'chat.completion', created: Math.floor(Date.now() / 1000), model: name,
      choices: [{ index: 0, message, finish_reason: finish }], usage,
    }
    ctx.reply.headers({ ...headersOf(ctx), 'x-tomato-cost-inr': ctx.cost.toFixed(6) }).send(completion)
    return
  }
  await startSse(ctx)
  const text = textOf(message.content)
  const pieces = text.match(/[\s\S]{1,60}/g) ?? []
  await writeSse(ctx, chunkOf(ctx, name, [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }]))
  for (const content of pieces) await writeSse(ctx, chunkOf(ctx, name, [{ index: 0, delta: { content }, finish_reason: null }]))
  if (message.tool_calls?.length) await writeSse(ctx, chunkOf(ctx, name, [{ index: 0, delta: { tool_calls: message.tool_calls.map((t, index) => ({ index, ...t })) }, finish_reason: null }]))
  await writeSse(ctx, chunkOf(ctx, name, [{ index: 0, delta: {}, finish_reason: finish ?? 'stop' }]))
  await endSse(ctx, name, usage)
}

const chunkOf = (ctx: Ctx, model: string, choices: Chunk['choices']): Chunk =>
  ({ id: `chatcmpl-${ctx.trace.id}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model, choices })

async function startSse(ctx: Ctx) {
  ctx.reply.hijack()
  ctx.reply.raw.writeHead(200, { ...headersOf(ctx), 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' })
}

async function writeSse(ctx: Ctx, data: unknown) {
  ctx.trace.ttft_ms ??= Math.round(performance.now() - ctx.started)
  if (!ctx.reply.raw.write(`data: ${JSON.stringify(data)}\n\n`)) await once(ctx.reply.raw, 'drain', { signal: ctx.signal })
}

async function endSse(ctx: Ctx, model: string, usage: Usage) {
  if (ctx.body.stream_options?.include_usage) await writeSse(ctx, { ...chunkOf(ctx, model, []), usage })
  ctx.reply.raw.end('data: [DONE]\n\n')
}

function fail(ctx: Ctx, err: unknown) {
  const { trace, reply } = ctx
  if (ctx.signal.aborted) return void Object.assign(trace, { status: 499, error: 'client_closed' })
  const e = toApiError(err)
  if (e.status === 500) log.error({ err }, 'unexpected gateway error')
  Object.assign(trace, { status: e.status, error: e.code })
  if (reply.raw.headersSent) return void reply.raw.end(`data: ${JSON.stringify(e.body())}\n\n`)
  reply.code(e.status).headers({ ...headersOf(ctx), ...e.headers }).send(e.body())
}

function toApiError(err: unknown): ApiError {
  if (err instanceof ApiError) return err
  if (!(err instanceof UpstreamError)) return new ApiError(500, 'internal_error', 'Unexpected gateway error.')
  if (err.kind === 'client') return new ApiError(err.status, 'provider_rejected_request', err.message)
  if (err.kind === 'rate_limit') return new ApiError(429, 'providers_rate_limited', err.message, { 'retry-after': String(Math.ceil(err.retryAfterMs / 1000) || 5) })
  return new ApiError(503, 'providers_unavailable', 'No provider could answer. Please retry shortly.', { 'retry-after': '5' })
}

// ---- helpers ----

async function timeProvider<T>(ctx: Ctx, fn: () => Promise<T>) {
  const t0 = performance.now()
  try { return await fn() } finally { ctx.providerMs += performance.now() - t0 }
}

const recordModel = (ctx: Ctx, m: Model) => void Object.assign(ctx.trace, { provider: m.provider, model: m.id })

/** Stable split: the same user (or request) always lands in the same bucket. */
const inBucket = (seed: string, percent: number) => {
  let h = 2166136261
  for (const ch of seed) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619)
  return (h >>> 0) % 100 < percent
}

function redactMessages(messages: Message[], counts: PiiCounts): Message[] {
  return messages.map((m) => ({
    ...m,
    ...(typeof m.content === 'string' && { content: redactDeep(m.content, counts) }),
    ...(Array.isArray(m.content) && { content: m.content.map((p) => (p?.type === 'text' ? { ...p, text: redactDeep(p.text, counts) } : p)) }),
    ...(m.name && { name: redactDeep(m.name, counts) }),
    ...(m.tool_calls && { tool_calls: m.tool_calls.map((t) => ({ ...t, function: { ...t.function, arguments: redactJsonString(t.function?.arguments ?? '{}', counts) } })) }),
  }))
}

const withoutImages = (messages: Message[]) =>
  messages.map((m) => (Array.isArray(m.content) ? { ...m, content: m.content.map((p) => (p?.type === 'text' ? p : { type: p?.type, omitted: true })) } : m))

/** Only known, set parameters go upstream. `user` stays home: it is often an email or phone. */
function upstreamParams(body: Body, messages: Message[]) {
  const { model: _m, prompt: _p, messages: _g, stream: _s, stream_options: _o, user: _u, n: _n, ...rest } = body
  return { ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== null && v !== undefined)), messages }
}

function jsonParams(body: Body, m: Model, check: OutputCheck | undefined) {
  if (!check) return {}
  // Providers refuse JSON mode together with tools. The instruction plus validation covers it.
  if (body.tools?.length) return { response_format: undefined }
  return m.jsonSchema || !check.schema ? {} : { response_format: { type: 'json_object' } }
}

function collectToolCalls(into: ToolCall[], deltas: ToolCall[] | undefined) {
  for (const d of deltas ?? []) {
    const t = (into[d.index ?? 0] ??= { id: d.id, type: 'function', function: { name: '', arguments: '' } })
    t.function.name += d.function?.name ?? ''
    t.function.arguments += d.function?.arguments ?? ''
  }
}

const newTrace = (req: FastifyRequest): Trace => ({
  id: randomUUID(), ts: new Date().toISOString(), kind: 'chat', team_id: null, key_id: null,
  group_id: String(req.headers['x-tomato-group'] ?? '').slice(0, 100) || null,
  requested_model: '', route: null, strategy: null, provider: null, model: null, prompt_name: null, prompt_version: null, variant: null,
  stream: false, status: 200, error: null, tokens_in: 0, tokens_out: 0, usage_estimated: false, cost_inr: 0, latency_ms: 0, ttft_ms: null,
  overhead_ms: 0, cache: 'bypass', cache_similarity: null, fallback: false, repaired: false, attempts: [], pii: {}, request: null, response: null,
})
