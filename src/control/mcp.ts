import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { FastifyPluginAsync } from 'fastify'
import { createHash, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { config } from '../shared/config.ts'
import { redis } from '../shared/redis.ts'
import * as q from './queries.ts'

const sha = (s: string) => createHash('sha256').update(s).digest()
const reply = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 1) }] })
const hours = z.number().int().min(1).max(744).default(24).describe('How many hours back to look')

/** Read-only tools over the same queries the dashboard uses. */
function buildServer() {
  const server = new McpServer({ name: 'tomato-ai-platform', version: '1.0.0' })
  const tool = (name: string, description: string, inputSchema: z.ZodRawShape, run: (args: any) => Promise<unknown>) =>
    server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint: true } }, async (args: any) => reply(await run(args)))

  tool('spend_by_team', 'Rupees, tokens and requests per team for one calendar day in India, highest spender first. Answers "which team spent the most yesterday?"', {
    day: z.string().regex(/^(today|yesterday|\d{4}-\d{2}-\d{2})$/).default('yesterday').describe('today, yesterday or YYYY-MM-DD'),
  }, async ({ day }: { day: string }) => {
    const date = /^\d/.test(day) ? day : new Date(Date.now() - (day === 'yesterday' ? 86_400_000 : 0)).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
    return { day: date, teams: await q.spendOn(date) }
  })
  tool('platform_health', 'Request count, error rate inputs, p50/p95 latency, spend, cache hits and fallbacks, overall and per model.', { hours }, async (a) => ({ totals: await q.totals(a.hours), models: await q.byModel(a.hours) }))
  tool('team_usage', 'Latency, errors, spend and cache use for each team.', { hours }, (a) => q.byTeam(a.hours))
  tool('recent_problems', 'Latest failed or rejected requests with their error codes.', { limit: z.number().int().min(1).max(50).default(10) }, (a) => q.listTraces({ only: 'errors', limit: a.limit }))
  tool('experiment_report', 'A/B routing metrics and shadow traffic comparison.', { hours }, async (a) => ({ ab: await q.abReport(a.hours), shadow: await q.shadowReport(a.hours) }))
  tool('circuit_breakers', 'Providers whose circuit breaker changed state in the last hour.', {}, () => redis.hgetall('breakers'))
  return server
}

export const mcpRoute: FastifyPluginAsync = async (app) => {
  app.post('/mcp', async (req, res) => {
    const token = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
    if (!timingSafeEqual(sha(token), sha(config.mcpToken))) return res.code(401).send({ error: 'Send the MCP token as a bearer token.' })
    // Stateless: a fresh server per call keeps the control plane free of sessions.
    const server = buildServer()
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    res.hijack()
    res.raw.on('close', () => { void transport.close(); void server.close() })
    await server.connect(transport as Parameters<typeof server.connect>[0])
    await transport.handleRequest(req.raw, res.raw, req.body)
  })
}
