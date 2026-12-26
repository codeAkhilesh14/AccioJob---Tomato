import { isDeepStrictEqual } from 'node:util'
import { config } from '../shared/config.ts'
import { sql } from '../shared/db.ts'
import { log } from '../shared/log.ts'
import type { Completion } from '../shared/providers.ts'
import { sleep } from '../shared/redis.ts'

interface Run { id: string; team_id: string; prompt: string; scorer: Scorer; items: Item[]; versions: number[]; models: string[] }
interface Item { variables: Record<string, string>; expected: unknown }
type Scorer = 'exact' | 'contains' | 'json' | 'judge'

const PARALLEL = 3
const RATE_LIMIT_RETRIES = 12

/** Takes one queued run. SKIP LOCKED lets several workers share the queue safely. */
export async function runNextEval(signal: AbortSignal): Promise<boolean> {
  const [run] = await sql<Run[]>`
    with next as (select id from eval_runs where status = 'queued' order by created_at limit 1 for update skip locked)
    update eval_runs r set status = 'running', started_at = now(), error = null
    from next, prompts p, datasets d
    where r.id = next.id and p.id = r.prompt_id and d.id = r.dataset_id
    returning r.id, r.team_id, r.versions, r.models, p.name as prompt, d.scorer, d.items`
  if (!run) return false
  try {
    // A resumed run keeps the results it already has.
    const done = new Set((await sql`select version, model, item from eval_results where run_id = ${run.id}`).map((r) => `${r.version}|${r.model}|${r.item}`))
    const cells = run.versions.flatMap((version) => run.models.flatMap((model) => run.items.map((_, item) => ({ version, model, item }))))
      .filter((c) => !done.has(`${c.version}|${c.model}|${c.item}`))
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      for (let c = cells.shift(); c && !signal.aborted; c = cells.shift()) await runCell(run, c)
    }))
    if (signal.aborted) await sql`update eval_runs set status = 'queued' where id = ${run.id}`
    else await sql`update eval_runs set status = 'done', finished_at = now() where id = ${run.id}`
  } catch (err) {
    log.error({ err, run: run.id }, 'eval run failed')
    await sql`update eval_runs set status = 'failed', error = ${(err as Error).message}, finished_at = now() where id = ${run.id}`
  }
  return true
}

async function runCell(run: Run, cell: { version: number; model: string; item: number }) {
  const { variables, expected } = run.items[cell.item]
  const row = { run_id: run.id, ...cell, output: null as string | null, score: 0, latency_ms: null as number | null, tokens: null as number | null, cost_inr: null as number | null, error: null as string | null }
  try {
    const r = await ask(run, { model: cell.model, temperature: 0, prompt: { id: run.prompt, version: cell.version, variables }, messages: [{ role: 'user', content: 'Follow the instructions above.' }] })
    Object.assign(row, { output: r.text, latency_ms: r.ms, tokens: r.tokens, cost_inr: r.cost })
    row.score = await score(run, expected, r.text)
  } catch (err) {
    row.error = (err as Error).message.slice(0, 300)
  }
  await sql`insert into eval_results ${sql(row)} on conflict do nothing`
}

/** Evals go through the gateway like any other traffic: pinned model, no fallback, no cache. */
async function ask(run: Run, body: object) {
  for (let attempt = 0; ; attempt++) {
    const t0 = performance.now()
    const res = await fetch(`${config.gatewayUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${config.internalKey}`, 'x-tomato-team': run.team_id, 'x-tomato-group': `eval:${run.id}`, 'x-tomato-cache': 'bypass', 'x-tomato-fallback': 'off' },
      body: JSON.stringify(body),
    })
    const data = (await res.json()) as Completion & { error?: { message: string; code: string } }
    if (res.ok) return { text: String(data.choices[0].message.content ?? ''), ms: Math.round(performance.now() - t0), tokens: data.usage.total_tokens, cost: Number(res.headers.get('x-tomato-cost-inr')) }
    // Free tiers allow few requests per minute. Waiting is right here, a wrong score is not.
    if (data.error?.code !== 'providers_rate_limited' || attempt >= RATE_LIMIT_RETRIES) throw new Error(data.error?.message ?? `HTTP ${res.status}`)
    await sleep(Math.min(Number(res.headers.get('retry-after') ?? 5), 60) * 1000)
  }
}

const normal = (s: unknown) => String(s).trim().toLowerCase().replace(/^["'`]+|["'`.]+$/g, '')

async function score(run: Run, expected: unknown, output: string): Promise<number> {
  switch (run.scorer) {
    case 'exact': return Number(normal(output) === normal(expected))
    case 'contains': return Number(normal(output).includes(normal(expected)))
    case 'json': {
      const got = parse(output) as Record<string, unknown> | undefined
      return Number(!!got && Object.entries(expected as object).every(([k, v]) => isDeepStrictEqual(got[k], v)))
    }
    case 'judge': {
      const r = await ask(run, {
        model: 'quality', temperature: 0, response_format: { type: 'json_schema', json_schema: { name: 'verdict', schema: { type: 'object', properties: { score: { type: 'number', minimum: 0, maximum: 1 } }, required: ['score'], additionalProperties: false } } },
        messages: [{ role: 'user', content: `Score from 0 to 1 how well the answer satisfies the reference. Judge meaning, not wording.\n\n<reference>\n${expected}\n</reference>\n<answer>\n${output}\n</answer>` }],
      })
      return (parse(r.text) as { score: number }).score
    }
  }
}

const parse = (s: string): unknown => { try { return JSON.parse(s.replace(/^```(?:json)?\s*|\s*```$/g, '')) } catch { return undefined } }
