import type { FastifyPluginAsync } from 'fastify'
import { z } from 'zod'
import { sql } from '../shared/db.ts'
import * as q from './queries.ts'

const Hours = z.object({ hours: z.coerce.number().int().min(1).max(24 * 31).default(24) })
const Filter = z.object({
  team_id: z.uuid().optional(), group_id: z.string().optional(), model: z.string().optional(),
  only: z.enum(['errors', 'fallback', 'cache', 'pii']).optional(), before: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
})

export const reportRoutes: FastifyPluginAsync = async (app) => {
  app.get('/api/overview', async (req) => {
    const { hours } = Hours.parse(req.query)
    const [totals, guardrail_cost_inr, teams, models, series] = await Promise.all([q.totals(hours), q.guardrailCost(hours), q.byTeam(hours), q.byModel(hours), q.series(hours)])
    return { totals: { ...totals, guardrail_cost_inr }, teams, models, series }
  })
  app.get('/api/experiments', async (req) => {
    const { hours } = Hours.parse(req.query)
    const [ab, shadow] = await Promise.all([q.abReport(hours), q.shadowReport(hours)])
    return { ab, shadow }
  })
  app.get('/api/traces', async (req) => q.listTraces(Filter.parse(req.query)))
  app.get('/api/traces/:id', async (req, reply) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    const [trace] = await sql`select x.*, x.cost_inr::float8 as cost_inr, t.name as team from traces x left join teams t on t.id = x.team_id where x.id = ${id}`
    return trace ?? reply.code(404).send({ error: 'This trace is not stored yet, or never existed.' })
  })
}
