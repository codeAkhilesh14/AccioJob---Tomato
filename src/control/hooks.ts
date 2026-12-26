import type { FastifyPluginAsync, FastifyRequest } from 'fastify'
import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { enabledProviders } from '../shared/catalog.ts'
import { config } from '../shared/config.ts'
import { sql } from '../shared/db.ts'
import { createKey } from './keys.ts'

type Limit = (req: FastifyRequest, name: string, max: number, seconds: number) => Promise<void>

const EvalTeam = z.object({
  rpm: z.number().int().min(0).nullish(),
  budget_inr: z.number().min(0).nullish(),
  blocked_topics: z.array(z.string().trim().min(1).max(100)).max(20).nullish(),
}).nullish()

/**
 * Hooks for the automated tests, only mounted when EVAL_HOOKS=true. They need no login, so the
 * damage is bounded: creation is limited per address, every team has a budget, keys die after 7 days.
 */
export const evalHooks = (limit: Limit): FastifyPluginAsync => async (app) => {
  // The contract says the body is optional, so an empty JSON body must not be an error.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, text, done) => {
    try { done(null, text ? JSON.parse(text as string) : undefined) } catch { done(Object.assign(new Error('Body is not valid JSON.'), { statusCode: 400 }), undefined) }
  })
  app.post('/api/eval/team', async (req) => {
    await limit(req, 'eval-team', 60, 60)
    const body = EvalTeam.parse(req.body) ?? {}
    const [team] = await sql<{ id: string }[]>`insert into teams ${sql({
      name: `eval-${randomBytes(5).toString('hex')}`, is_eval: true,
      rpm: body.rpm ?? 600, budget_inr: body.budget_inr ?? config.evalTeamBudgetInr, blocked_topics: body.blocked_topics ?? [],
    })} returning id`
    return { api_key: (await createKey(team.id, 'eval')).api_key }
  })
  app.get('/api/eval/providers', async () => ({ providers: enabledProviders.map((p) => p.name) }))
}
