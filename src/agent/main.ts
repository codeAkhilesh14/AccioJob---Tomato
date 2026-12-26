import cookie from '@fastify/cookie'
import Fastify from 'fastify'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { COOKIE, readSession } from '../shared/auth.ts'
import { config } from '../shared/config.ts'
import { sql } from '../shared/db.ts'
import { log } from '../shared/log.ts'
import type { Completion, Message } from '../shared/providers.ts'
import { redactDeep } from '../shared/pii.ts'
import { redis } from '../shared/redis.ts'
import { shutdownOnSignal } from '../shared/service.ts'
import { customerGave, runTool, toolSpecs, type Decision } from './tools.ts'

const MAX_STEPS = 8
const SESSION_TTL = 3600

interface Step { tool: string; args: { order_id?: string }; result: unknown }

/** An order whose refund was approved in this turn but never issued. */
const unpaidOrder = (steps: Step[]) => steps.find((s) => s.tool === 'check_refund' && (s.result as Partial<Decision>).decision === 'approve'
  && !steps.some((i) => i.tool === 'issue_refund' && i.args.order_id === s.args.order_id))?.args.order_id

/** The agent's only way to an LLM is the platform's public API, with an ordinary team key. */
async function callGateway(sessionId: string, messages: Message[]) {
  const res = await fetch(`${config.gatewayUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${config.agentKey}`, 'x-tomato-group': sessionId },
    body: JSON.stringify({ model: 'auto', prompt: { id: 'refund-agent', variables: { channel: 'web chat' } }, messages, tools: toolSpecs, temperature: 0.2 }),
  })
  const data = (await res.json()) as Completion & { error?: { message: string; code: string } }
  if (!res.ok) throw Object.assign(new Error(data.error?.message ?? 'The gateway did not answer.'), { statusCode: res.status >= 500 ? 503 : res.status })
  return data.choices[0].message
}

async function chat(sessionId: string, text: string) {
  const key = `agent:${sessionId}`
  const messages: Message[] = JSON.parse((await redis.get(key)) ?? '[]')
  messages.push({ role: 'user', content: redactDeep(text) })
  const steps: Step[] = []
  let reply = ''
  let reminded = false
  for (let i = 0; i < MAX_STEPS; i++) {
    const answer = await callGateway(sessionId, messages)
    if (!answer.tool_calls?.length) {
      // Models sometimes announce a refund they never issued. Such a reply must not reach the customer.
      const unpaid = unpaidOrder(steps)
      if (unpaid && !reminded) {
        reminded = true
        messages.push({ role: 'system', content: `You have not called issue_refund for ${unpaid}, so no money has moved. Call it now.` })
        continue
      }
      reply = unpaid ? `Your refund for ${unpaid} is approved, but I could not complete it. No money has been sent yet. Please try again.` : String(answer.content ?? '')
      messages.push(unpaid ? { role: 'assistant', content: reply } : answer)
      break
    }
    messages.push(answer)
    for (const call of answer.tool_calls) {
      let args: Parameters<typeof runTool>[1]
      let result: unknown
      try {
        args = JSON.parse(call.function.arguments || '{}')
        const said = messages.filter((m) => m.role === 'user').map((m) => String(m.content))
        result = customerGave(args.order_id, said) ? await runTool(call.function.name!, args) : { error: 'The customer has not given this order ID. Ask them for it.' }
      } catch (err) {
        args ??= {} as typeof args
        result = { error: `Tool failed: ${(err as Error).message}` }
      }
      steps.push({ tool: call.function.name!, args, result })
      messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) })
    }
  }
  reply ||= 'I could not finish this on my own. Please contact support and mention this chat.'
  await redis.set(key, JSON.stringify(messages), 'EX', SESSION_TTL)
  return { session_id: sessionId, reply, steps }
}

const app = Fastify({ trustProxy: true })
await app.register(cookie)
app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
  const status = err instanceof z.ZodError ? 400 : err.statusCode ?? 500
  if (status >= 500) log.error({ err }, 'agent request failed')
  return reply.code(status).send({ error: status === 500 ? 'Something went wrong on our side.' : err instanceof z.ZodError ? z.prettifyError(err) : err.message })
})
app.get('/healthz', async () => ({ ok: true }))

await app.register(async (api) => {
  api.addHook('onRequest', async (req, reply) => {
    if (!readSession(req.cookies[COOKIE])) return reply.code(401).send({ error: 'Please sign in.' })
  })
  api.post('/api/agent/chat', async (req) => {
    const body = z.object({ message: z.string().trim().min(1).max(2000), session_id: z.uuid().optional() }).parse(req.body)
    return chat(body.session_id ?? randomUUID(), body.message)
  })
  api.get('/api/agent/orders', async () => sql`
    select o.*, r.amount_inr as refunded_inr, r.reason as refund_reason, exists (select 1 from shop.escalations e where e.order_id = o.id) as escalated
    from shop.orders o left join shop.refunds r on r.order_id = o.id order by o.id`)
  /** Puts the mock orders back to their starting state. Touches demo tables only. */
  api.post('/api/agent/reset', async () => {
    await sql`truncate shop.refunds, shop.escalations`
    return { ok: true }
  })
})

await app.listen({ port: config.ports.agent, host: config.skipLogin ? '127.0.0.1' : '0.0.0.0' })
log.info({ port: config.ports.agent }, 'refund agent ready')
shutdownOnSignal(() => app.close())
