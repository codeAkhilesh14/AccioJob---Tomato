import cookie from '@fastify/cookie'
import serveStatic from '@fastify/static'
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { z } from 'zod'
import { COOKIE, readSession, SESSION_HOURS, signSession, checkPassword, type Session } from '../shared/auth.ts'
import { config } from '../shared/config.ts'
import { sql } from '../shared/db.ts'
import { log } from '../shared/log.ts'
import { redis } from '../shared/redis.ts'
import { shutdownOnSignal } from '../shared/service.ts'
import { adminRoutes } from './admin.ts'
import { evalHooks } from './hooks.ts'
import { mcpRoute } from './mcp.ts'
import { reportRoutes } from './reports.ts'

declare module 'fastify' {
  interface FastifyRequest { session: Session }
}

const app = Fastify({ trustProxy: true })
await app.register(cookie)

app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, _req, reply) => {
  if (err instanceof z.ZodError) return reply.code(400).send({ error: z.prettifyError(err) })
  if (err.code === '23505') return reply.code(409).send({ error: 'That name is already taken.' })
  if (err.code === '23503' || err.code === '22P02') return reply.code(400).send({ error: 'That refers to something that does not exist.' })
  const status = err.statusCode ?? 500
  if (status >= 500) log.error({ err }, 'request failed')
  return reply.code(status).send({ error: status >= 500 ? 'Something went wrong on our side.' : err.message })
})

/** Counts attempts per address in fixed windows. */
async function limit(req: FastifyRequest, name: string, max: number, seconds: number) {
  const key = `limit:${name}:${req.ip}`
  // The window starts at the first attempt. Later attempts must not extend it.
  const [, [, count]] = (await redis.multi().set(key, 0, 'EX', seconds, 'NX').incr(key).exec()) as [unknown, [null, number]]
  if (count > max) throw Object.assign(new Error('Too many attempts. Please wait a minute.'), { statusCode: 429 })
}

app.get('/healthz', async () => ({ ok: true }))

function signIn(req: FastifyRequest, reply: FastifyReply, { email, role }: Pick<Session, 'email' | 'role'>) {
  reply.setCookie(COOKIE, signSession({ email, role }), { path: '/', httpOnly: true, sameSite: 'strict', secure: req.protocol === 'https', maxAge: SESSION_HOURS * 3600 })
  return { email, role }
}

app.post('/api/auth/login', async (req, reply) => {
  await limit(req, 'login', 10, 60)
  const { email, password } = z.object({ email: z.string(), password: z.string().max(200) }).parse(req.body)
  const [user] = await sql<{ email: string; role: Session['role']; pass_hash: string }[]>`select * from users where email = ${email.trim().toLowerCase()}`
  if (!user || !checkPassword(password, user.pass_hash)) return reply.code(401).send({ error: 'Wrong email or password.' })
  return signIn(req, reply, user)
})
app.get('/api/auth/quick', async () => ({ on: config.quickLogin }))
if (config.quickLogin) app.post('/api/auth/quick', async (req, reply) => {
  const { role } = z.object({ role: z.enum(['admin', 'viewer']) }).parse(req.body)
  const [user] = await sql<{ email: string; role: Session['role'] }[]>`select email, role from users where role = ${role} limit 1`
  return user ? signIn(req, reply, user) : reply.code(404).send({ error: `There is no ${role} account.` })
})
app.post('/api/auth/logout', async (_req, reply) => reply.clearCookie(COOKIE, { path: '/' }).send({ ok: true }))

if (config.evalHooks) await app.register(evalHooks(limit))
await app.register(mcpRoute)

// Everything in here needs a login, and changes need the admin role.
await app.register(async (api) => {
  api.addHook('onRequest', async (req, reply) => {
    const session = readSession(req.cookies[COOKIE])
    if (!session) return reply.code(401).send({ error: 'Please sign in.' })
    if (req.method !== 'GET' && session.role !== 'admin') return reply.code(403).send({ error: 'Your account is read-only.' })
    req.session = session
  })
  api.get('/api/me', async (req) => ({ email: req.session.email, role: req.session.role }))
  await api.register(adminRoutes)
  await api.register(reportRoutes)
})

const web = resolve('web/dist')
if (existsSync(web)) {
  await app.register(serveStatic, { root: web, maxAge: '1h', cacheControl: true })
  app.setNotFoundHandler((req, reply) =>
    req.method === 'GET' && !req.url.startsWith('/api') ? reply.header('cache-control', 'no-cache').sendFile('index.html') : reply.code(404).send({ error: 'Not found.' }))
}

await app.listen({ port: config.ports.control, host: config.quickLogin ? '127.0.0.1' : '0.0.0.0' })
log.info({ port: config.ports.control }, 'control plane ready')
shutdownOnSignal(() => app.close())
