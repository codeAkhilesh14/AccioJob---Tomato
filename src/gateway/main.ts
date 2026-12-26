import Fastify from 'fastify'
import { z } from 'zod'
import { models } from '../shared/catalog.ts'
import { config } from '../shared/config.ts'
import { log } from '../shared/log.ts'
import { enqueue, redis } from '../shared/redis.ts'
import { sql } from '../shared/db.ts'
import { shutdownOnSignal } from '../shared/service.ts'
import type { QueueItem } from '../shared/trace.ts'
import { chatCompletions } from './chat.ts'
import { loadEmbedder, similarity } from './embed.ts'
import { ApiError } from './errors.ts'
import { authenticate, hashKey } from './teams.ts'

const app = Fastify({ bodyLimit: 10 * 1024 * 1024, trustProxy: true })

app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
  const e = err instanceof ApiError ? err : new ApiError(err.statusCode ?? 500, err.statusCode ? 'invalid_request' : 'internal_error', err.statusCode ? err.message : 'Unexpected gateway error.')
  if (e.status >= 500) log.error({ err }, 'request failed')
  reply.code(e.status).headers(e.headers).send(e.body())
})
app.setNotFoundHandler((req, reply) => reply.code(404).send(new ApiError(404, 'not_found', `No route ${req.method} ${req.url}`).body()))

app.post('/v1/chat/completions', chatCompletions)

app.get('/v1/models', async (req) => {
  await authenticate(req.headers)
  return { object: 'list', data: models.map((m) => ({ id: m.id, object: 'model', created: 0, owned_by: m.provider })) }
})

/** Online quality signal for A/B routing: score 0 (bad) to 1 (good) for an earlier answer. */
const Feedback = z.object({ id: z.string().transform((s) => s.replace('chatcmpl-', '')).pipe(z.uuid()), score: z.number().min(0).max(1) })
app.post('/v1/feedback', async (req, reply) => {
  const { team } = await authenticate(req.headers)
  const body = Feedback.safeParse(req.body)
  if (!body.success) throw new ApiError(400, 'invalid_request', z.prettifyError(body.error))
  await enqueue('traces', { type: 'feedback', team_id: team.id, ...body.data } satisfies QueueItem)
  return reply.code(202).send({ ok: true })
})

/** The worker borrows the gateway's embedding model instead of loading its own copy. */
app.post('/internal/similarity', async (req) => {
  if (hashKey(String(req.headers.authorization).replace('Bearer ', '')) !== hashKey(config.internalKey)) throw new ApiError(404, 'not_found', 'Not found.')
  const { a, b } = req.body as { a: string; b: string }
  return { similarity: await similarity(a, b, { background: true }) }
})

app.get('/healthz', async () => ({ ok: true }))
app.get('/readyz', async (_req, reply) => {
  const checks = await Promise.allSettled([sql`select 1`, redis.ping(), loadEmbedder()])
  const [postgres, cache, embedder] = checks.map((c) => c.status === 'fulfilled')
  return reply.code(checks.every((c) => c.status === 'fulfilled') ? 200 : 503).send({ postgres, redis: cache, embedder })
})

await loadEmbedder()
await app.listen({ port: config.ports.gateway, host: '0.0.0.0' })
log.info({ port: config.ports.gateway, models: models.map((m) => m.id) }, 'gateway ready')
shutdownOnSignal(() => app.close())
