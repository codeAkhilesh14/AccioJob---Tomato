import { complete, textOf, UpstreamError } from '../shared/providers.ts'
import { costInr, findModel } from '../shared/catalog.ts'
import { config } from '../shared/config.ts'
import { json, sql } from '../shared/db.ts'
import { log } from '../shared/log.ts'
import { redactText } from '../shared/pii.ts'
import { consume, sleep } from '../shared/redis.ts'
import { shutdownOnSignal } from '../shared/service.ts'
import type { QueueItem, ShadowJob } from '../shared/trace.ts'
import { runNextEval } from './evals.ts'

const stop = new AbortController()

const traceRow = ({ trace: t }: Extract<QueueItem, { type: 'trace' }>) =>
  ({ ...t, attempts: json(t.attempts), pii: json(t.pii), request: json(t.request ?? null), response: json(t.response ?? null) })

async function storeTraces(items: QueueItem[]) {
  const traces = items.filter((i) => i.type === 'trace')
  if (traces.length) {
    try {
      await sql`insert into traces ${sql(traces.map(traceRow))} on conflict do nothing`
    } catch (err) {
      if (!isDataError(err)) throw err // database trouble: the queue retries the whole batch
      // One bad row (say, its team was just deleted) must not hold back the rest.
      for (const t of traces) await sql`insert into traces ${sql(traceRow(t))} on conflict do nothing`.catch((e) => log.error({ err: e, id: t.trace.id }, 'trace rejected'))
    }
  }
  for (const f of items.filter((i) => i.type === 'feedback')) {
    await sql`update traces set feedback = ${f.score} where id = ${f.id} and team_id = ${f.team_id}`
  }
}

/** Postgres classes 22 (bad data) and 23 (constraint) will fail again however often we retry. */
const isDataError = (err: unknown) => /^2[23]/.test(String((err as { code?: string }).code))

/** Replays a finished request on the candidate model. Users never see or wait for this. */
async function runShadow(jobs: ShadowJob[]) {
  await Promise.all(jobs.map(async (job) => {
    const model = findModel(job.candidate)
    if (!model) return
    const row = {
      trace_id: job.trace_id, team_id: job.team_id, primary_model: job.primary.model, candidate_model: model.id,
      primary_output: job.primary.output, primary_latency_ms: job.primary.latency_ms, primary_cost_inr: job.primary.cost_inr,
      candidate_output: null as string | null, candidate_latency_ms: null as number | null, candidate_cost_inr: null as number | null,
      similarity: null as number | null, error: null as string | null,
    }
    const t0 = performance.now()
    try {
      const answer = await complete(model, job.body, stop.signal)
      row.candidate_latency_ms = Math.round(performance.now() - t0)
      row.candidate_cost_inr = costInr(model, answer.usage)
      row.candidate_output = redactText(textOf(answer.choices[0].message.content)).text
      row.similarity = await compare(job.primary.output, row.candidate_output)
    } catch (err) {
      row.error = err instanceof UpstreamError ? `${err.kind} ${err.status}` : 'comparison failed'
    }
    await sql`insert into shadow_results ${sql(row)} on conflict do nothing`
  }))
}

async function compare(a: string, b: string) {
  const res = await fetch(`${config.gatewayUrl}/internal/similarity`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${config.internalKey}` },
    body: JSON.stringify({ a, b }),
  })
  return res.ok ? ((await res.json()) as { similarity: number }).similarity : null
}

async function repeat(name: string, everyMs: number, job: () => Promise<boolean | void>) {
  while (!stop.signal.aborted) {
    const more = await job().catch((err) => log.error({ err, job: name }, 'background job failed'))
    if (!more) await sleep(everyMs)
  }
}

const housekeeping = async () => {
  await sql`delete from semantic_cache where expires_at < now()`
  await sql`delete from traces where ts < now() - interval '45 days'` // longer than a budget month
  await sql`update api_keys k set revoked_at = now() from teams t where t.id = k.team_id and t.is_eval and k.revoked_at is null and k.created_at < now() - interval '7 days'`
  await sql`update eval_runs set status = 'queued' where status = 'running' and started_at < now() - interval '30 minutes'`
}

log.info('worker ready')
void consume<QueueItem>('traces', 200, storeTraces, stop.signal)
void consume<ShadowJob>('shadow', 4, runShadow, stop.signal)
void repeat('evals', 2000, () => runNextEval(stop.signal))
void repeat('housekeeping', 3_600_000, housekeeping)
shutdownOnSignal(async () => { stop.abort(); await sleep(500) })
