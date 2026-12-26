import type { FastifyPluginAsync } from 'fastify'
import { z } from 'zod'
import { enabledProviders, models, priceOf } from '../shared/catalog.ts'
import { audit, json, sql } from '../shared/db.ts'
import { announceConfigChange, queueDepth, redis } from '../shared/redis.ts'
import { createKey } from './keys.ts'

const Id = z.object({ id: z.uuid() })
const ModelId = z.string().refine((id) => models.some((m) => m.id === id), 'unknown model')
const Strategy = z.enum(['cheapest', 'fastest', 'quality'])
const Split = z.object({ model: ModelId, percent: z.number().int().min(1).max(100) }).optional()

const TeamPatch = z.strictObject({
  name: z.string().trim().min(2).max(60),
  rpm: z.number().int().min(0).max(100_000),
  budget_inr: z.number().min(0).nullable(),
  budget_tokens: z.number().int().min(0).nullable(),
  blocked_topics: z.array(z.string().trim().min(1).max(100)).max(20),
  cache: z.strictObject({ enabled: z.boolean(), threshold: z.number().min(0.7).max(1), ttl_s: z.number().int().min(10).max(30 * 86400) }),
  policy: z.strictObject({ strategy: Strategy, routes: z.record(z.string().regex(/^[\w-]{1,40}$/), Strategy).optional(), allow: z.array(ModelId).optional(), ab: Split, shadow: Split }),
}).partial()

const NewPrompt = z.object({ team_id: z.uuid(), name: z.string().regex(/^[a-z0-9-]{2,60}$/, 'use lowercase letters, digits and dashes'), template: z.string().min(1).max(50_000) })
const NewVersion = z.object({ template: z.string().min(1).max(50_000), note: z.string().max(300).default('') })
const NewDataset = z.object({
  team_id: z.uuid(), name: z.string().trim().min(2).max(60), scorer: z.enum(['exact', 'contains', 'json', 'judge']),
  items: z.array(z.object({ variables: z.record(z.string(), z.string()), expected: z.unknown().optional() })).min(1).max(200),
})
const NewRun = z.object({ prompt_id: z.uuid(), dataset_id: z.uuid(), versions: z.array(z.number().int().positive()).min(1).max(4), models: z.array(ModelId).min(1).max(4) })

const notFound = (what: string) => Object.assign(new Error(`${what} not found.`), { statusCode: 404 })

export const adminRoutes: FastifyPluginAsync = async (app) => {
  // ---- teams and keys ----
  app.get('/api/teams', async () => sql`
    select t.*, (select count(*) from api_keys k where k.team_id = t.id and k.revoked_at is null) as keys,
      coalesce(s.cost, 0)::float8 as spent_inr, coalesce(s.tokens, 0) as spent_tokens
    from teams t left join lateral (
      select sum(cost_inr) as cost, sum(tokens_in + tokens_out) as tokens from traces
      where team_id = t.id and kind in ('chat', 'eval') and ts >= date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'
    ) s on true
    order by t.is_eval, t.created_at desc limit 200`)

  app.post('/api/teams', async (req) => {
    const body = TeamPatch.required({ name: true }).parse(req.body)
    const [team] = await sql`insert into teams ${sql(columns(body))} returning *`
    await audit(req.session.email, 'team.create', team.name)
    return team
  })

  app.get('/api/teams/:id', async (req) => {
    const { id } = Id.parse(req.params)
    const [team] = await sql`select * from teams where id = ${id}`
    if (!team) throw notFound('Team')
    const keys = await sql`select id, name, prefix, rpm, created_at, revoked_at from api_keys where team_id = ${id} order by created_at desc`
    return { ...team, keys }
  })

  app.patch('/api/teams/:id', async (req) => {
    const { id } = Id.parse(req.params)
    const body = TeamPatch.parse(req.body)
    const [team] = await sql`update teams set ${sql(columns(body))} where id = ${id} returning *`
    if (!team) throw notFound('Team')
    await audit(req.session.email, 'team.update', team.name, body)
    await announceConfigChange()
    return team
  })

  app.post('/api/teams/:id/keys', async (req) => {
    const { id } = Id.parse(req.params)
    const body = z.object({ name: z.string().trim().min(1).max(60), rpm: z.number().int().min(0).nullish() }).parse(req.body)
    const key = await createKey(id, body.name, body.rpm ?? null)
    await audit(req.session.email, 'key.create', body.name, { team: id })
    return key
  })

  app.delete('/api/keys/:id', async (req) => {
    const { id } = Id.parse(req.params)
    const [key] = await sql`update api_keys set revoked_at = now() where id = ${id} and revoked_at is null returning name, team_id`
    if (!key) throw notFound('Key')
    await audit(req.session.email, 'key.revoke', key.name, { team: key.team_id })
    await announceConfigChange()
    return { ok: true }
  })

  // ---- providers ----
  app.get('/api/providers', async () => {
    const circuits = await redis.hgetall('breakers')
    return {
      providers: enabledProviders.map((p) => ({ name: p.name, circuit: circuits[p.name] ? JSON.parse(circuits[p.name]) : { state: 'closed' } })),
      chaos: Object.entries(circuits).filter(([k]) => k.startsWith('chaos:')).map(([k, v]) => ({ provider: k.split(':')[2], team_id: k.split(':')[1], ...JSON.parse(v) })),
      models: models.map((m) => ({ id: m.id, provider: m.provider, price: priceOf(m), quality: m.quality, context: m.context })),
      queue: { traces: await queueDepth('traces'), shadow: await queueDepth('shadow') },
    }
  })

  // ---- prompt registry ----
  app.get('/api/prompts', async () => sql`
    select p.*, t.name as team, (select max(version) from prompt_versions v where v.prompt_id = p.id) as latest
    from prompts p join teams t on t.id = p.team_id order by t.name, p.name`)

  app.get('/api/prompts/:id', async (req) => {
    const { id } = Id.parse(req.params)
    const [prompt] = await sql`select p.*, t.name as team from prompts p join teams t on t.id = p.team_id where p.id = ${id}`
    if (!prompt) throw notFound('Prompt')
    const versions = await sql`select version, template, note, created_by, created_at from prompt_versions where prompt_id = ${id} order by version desc`
    const history = await sql`select at, actor, detail from audit_log where action = 'prompt.promote' and target = ${id} order by at desc limit 20`
    return { ...prompt, versions, history }
  })

  app.post('/api/prompts', async (req) => {
    const body = NewPrompt.parse(req.body)
    return sql.begin(async (tx) => {
      const [prompt] = await tx`insert into prompts ${tx({ team_id: body.team_id, name: body.name })} returning *`
      await tx`insert into prompt_versions ${tx({ prompt_id: prompt.id, version: 1, template: body.template, note: 'First version', created_by: req.session.email })}`
      return prompt
    })
  })

  app.post('/api/prompts/:id/versions', async (req) => {
    const { id } = Id.parse(req.params)
    const body = NewVersion.parse(req.body)
    const [row] = await sql`
      insert into prompt_versions (prompt_id, version, template, note, created_by)
      select ${id}, coalesce(max(version), 0) + 1, ${body.template}, ${body.note}, ${req.session.email} from prompt_versions where prompt_id = ${id}
      returning version`
    return row
  })

  app.post('/api/prompts/:id/promote', async (req) => {
    const { id } = Id.parse(req.params)
    const { version } = z.object({ version: z.number().int().positive() }).parse(req.body)
    const [row] = await sql`
      update prompts p set live_version = ${version} from prompts old
      where p.id = ${id} and old.id = p.id and exists (select 1 from prompt_versions where prompt_id = ${id} and version = ${version})
      returning old.live_version as previous`
    if (!row) throw notFound('Prompt version')
    await audit(req.session.email, 'prompt.promote', id, { from: row.previous, to: version })
    await announceConfigChange()
    return { live_version: version, previous: row.previous }
  })

  // ---- datasets and eval runs ----
  app.get('/api/datasets', async () => sql`select d.*, t.name as team from datasets d join teams t on t.id = d.team_id order by d.created_at desc`)
  app.post('/api/datasets', async (req) => {
    const body = NewDataset.parse(req.body)
    const [row] = await sql`insert into datasets ${sql({ ...body, items: json(body.items) })} returning id`
    return row
  })

  app.get('/api/evals', async () => sql`
    select r.id, r.status, r.error, r.versions, r.models, r.created_at, r.finished_at, r.created_by, p.name as prompt, d.name as dataset,
      (select count(*) from eval_results x where x.run_id = r.id) as done,
      cardinality(r.versions) * cardinality(r.models) * jsonb_array_length(d.items) as total
    from eval_runs r join prompts p on p.id = r.prompt_id join datasets d on d.id = r.dataset_id order by r.created_at desc limit 50`)

  app.post('/api/evals', async (req) => {
    const body = NewRun.parse(req.body)
    const [row] = await sql`
      insert into eval_runs (team_id, prompt_id, dataset_id, versions, models, created_by)
      select p.team_id, p.id, d.id, ${body.versions}, ${body.models}, ${req.session.email}
      from prompts p join datasets d on d.team_id = p.team_id where p.id = ${body.prompt_id} and d.id = ${body.dataset_id} returning id`
    if (!row) throw Object.assign(new Error('The dataset and the prompt must belong to the same team.'), { statusCode: 400 })
    return row
  })

  app.get('/api/evals/:id', async (req) => {
    const { id } = Id.parse(req.params)
    const [run] = await sql`
      select r.*, p.name as prompt, p.live_version, d.name as dataset, d.scorer, d.items
      from eval_runs r join prompts p on p.id = r.prompt_id join datasets d on d.id = r.dataset_id where r.id = ${id}`
    if (!run) throw notFound('Eval run')
    // Cells that errored are reported on their own. Counting them as wrong would blame the prompt.
    const summary = await sql`
      select version, model, count(*) as items, count(error) as errors,
        avg(score) filter (where error is null)::float8 as accuracy,
        percentile_cont(0.5) within group (order by latency_ms)::float8 as p50_ms,
        percentile_cont(0.95) within group (order by latency_ms)::float8 as p95_ms,
        sum(cost_inr)::float8 as cost_inr, sum(tokens) as tokens
      from eval_results where run_id = ${id} group by version, model order by version, model`
    const results = await sql`select version, model, item, output, score, latency_ms, error from eval_results where run_id = ${id} order by item, version, model`
    return { ...run, summary, results }
  })

  app.get('/api/audit', async () => sql`select at, actor, action, target, detail from audit_log order by at desc limit 100`)
}

/** Objects go to jsonb columns, everything else maps straight through. */
const columns = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined).map(([k, v]) => [k, v && typeof v === 'object' && !Array.isArray(v) ? json(v) : v])) as Record<string, string>
