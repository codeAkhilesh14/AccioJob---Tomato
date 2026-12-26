import { sql } from '../shared/db.ts'

/** Read models shared by the dashboard and the MCP server, so both always give the same answer. */
const since = (hours: number) => sql`ts >= now() - ${hours} * interval '1 hour'`
const p = (q: number, col = sql`latency_ms`) => sql`coalesce(percentile_cont(${q}::float8) within group (order by ${col}), 0)::float8`
/** 4xx caused by the caller (bad key, budget, policy) are not platform errors. */
const failed = sql`(status >= 500 or error = 'providers_rate_limited')`

export const totals = async (hours: number) => (await sql`
  select count(*) as requests, count(*) filter (where ${failed}) as errors, count(*) filter (where status between 400 and 498) as rejected,
    ${p(0.5)} as p50_ms, ${p(0.95)} as p95_ms, ${p(0.95, sql`overhead_ms`)} as overhead_p95_ms,
    coalesce(sum(cost_inr), 0)::float8 as cost_inr, coalesce(sum(tokens_in + tokens_out), 0) as tokens,
    count(*) filter (where cache = 'hit') as cache_hits, count(*) filter (where cache in ('hit', 'miss')) as cache_eligible,
    count(*) filter (where fallback) as fallbacks, count(*) filter (where pii <> '{}') as redacted
  from traces where ${since(hours)} and kind = 'chat'`)[0]

export const guardrailCost = async (hours: number) =>
  (await sql<{ cost: number }[]>`select coalesce(sum(cost_inr), 0)::float8 as cost from traces where ${since(hours)} and kind = 'guardrail'`)[0].cost

export const byTeam = (hours: number) => sql`
  select t.id, t.name as team, count(*) as requests, sum(cost_inr)::float8 as cost_inr, sum(tokens_in + tokens_out) as tokens,
    ${p(0.5)} as p50_ms, ${p(0.95)} as p95_ms, count(*) filter (where ${failed}) as errors,
    count(*) filter (where traces.cache = 'hit') as cache_hits, count(*) filter (where traces.cache in ('hit', 'miss')) as cache_eligible
  from traces join teams t on t.id = team_id where ${since(hours)} and kind in ('chat', 'eval')
  group by t.id order by cost_inr desc, requests desc limit 40`

export const byModel = (hours: number) => sql`
  select model, provider, count(*) as requests, sum(cost_inr)::float8 as cost_inr, ${p(0.5)} as p50_ms, ${p(0.95)} as p95_ms
  from traces where ${since(hours)} and kind in ('chat', 'eval') and model is not null and cache <> 'hit'
  group by model, provider order by requests desc`

export const series = (hours: number) => {
  const step = hours <= 2 ? 120 : hours <= 24 ? 1800 : 10800 // seconds per point
  return sql`
    with buckets as (
      select generate_series(floor(extract(epoch from now() - ${hours} * interval '1 hour') / ${step}::int), floor(extract(epoch from now()) / ${step}::int))::bigint as b)
    select b * ${step}::int * 1000 as t, count(id) as requests, count(id) filter (where ${failed}) as errors,
      percentile_cont(0.5) within group (order by latency_ms)::float8 as p50_ms, percentile_cont(0.95) within group (order by latency_ms)::float8 as p95_ms
    from buckets left join traces on floor(extract(epoch from ts) / ${step}::int) = b and kind = 'chat' and ${since(hours + 1)}
    group by b order by b`
}

/** Calendar-day spend in Indian time, for questions like "who spent the most yesterday?". */
export const spendOn = (day: string) => sql`
  select t.name as team, count(*) as requests, sum(cost_inr)::float8 as cost_inr, sum(tokens_in + tokens_out) as tokens
  from traces join teams t on t.id = team_id
  where kind in ('chat', 'eval') and ts >= ${day}::date::timestamp at time zone 'Asia/Kolkata' and ts < (${day}::date + 1)::timestamp at time zone 'Asia/Kolkata'
  group by t.name order by cost_inr desc`

export const abReport = (hours: number) => sql`
  select t.name as team, t.policy -> 'ab' ->> 'model' as challenger, variant, count(*) as requests,
    ${p(0.5)} as p50_ms, ${p(0.95)} as p95_ms, avg(cost_inr)::float8 as avg_cost_inr,
    count(*) filter (where ${failed}) as errors, avg(feedback)::float8 as feedback, count(feedback) as feedback_count
  from traces join teams t on t.id = team_id where ${since(hours)} and variant is not null and kind = 'chat' and traces.cache <> 'hit'
  group by t.id, variant order by team, variant`

export const shadowReport = (hours: number) => sql`
  select t.name as team, primary_model, candidate_model, count(*) as compared, count(error) as errors,
    avg(similarity)::float8 as similarity,
    percentile_cont(0.5) within group (order by primary_latency_ms) filter (where error is null)::float8 as primary_p50_ms,
    percentile_cont(0.5) within group (order by candidate_latency_ms) filter (where error is null)::float8 as candidate_p50_ms,
    avg(primary_cost_inr) filter (where error is null)::float8 as primary_cost_inr, avg(candidate_cost_inr)::float8 as candidate_cost_inr
  from shadow_results join teams t on t.id = team_id where ${since(hours)}
  group by t.name, primary_model, candidate_model order by compared desc`

export interface TraceFilter { team_id?: string; group_id?: string; model?: string; only?: string; before?: string; limit: number }

export const listTraces = (f: TraceFilter) => sql`
  select x.id, x.ts, x.kind, x.group_id, t.name as team, x.requested_model, x.route, x.strategy, x.provider, x.model, x.status, x.error, x.stream, x.variant,
    x.tokens_in, x.tokens_out, x.cost_inr::float8 as cost_inr, x.latency_ms, x.ttft_ms, x.cache, x.fallback, x.repaired, x.pii, x.prompt_name, x.prompt_version
  from traces x left join teams t on t.id = x.team_id
  where true
    ${f.team_id ? sql`and x.team_id = ${f.team_id}` : sql``}
    ${f.group_id ? sql`and x.group_id = ${f.group_id}` : sql``}
    ${f.model ? sql`and x.model = ${f.model}` : sql``}
    ${f.before ? sql`and x.ts < ${f.before}` : sql``}
    ${f.only === 'errors' ? sql`and x.status >= 400` : f.only === 'fallback' ? sql`and x.fallback` : f.only === 'cache' ? sql`and x.cache = 'hit'` : f.only === 'pii' ? sql`and x.pii <> '{}'` : sql``}
  order by x.ts desc limit ${f.limit}`
