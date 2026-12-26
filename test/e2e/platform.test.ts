import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { AGENT, chat, CONTROL, eventually, login, newTeam, traceOf, user, type Api } from './helpers.ts'

let admin: Api
let viewer: Api
before(async () => { admin = await login(); viewer = await login('viewer') })
const teamByName = async (name: string) => (await admin('GET', '/api/teams')).data.find((t: any) => t.name === name)

test('eval hooks: optional body, provider names', async () => {
  assert.match(await newTeam(), /^tk_/)
  const emptyJson = await fetch(`${CONTROL}/api/eval/team`, { method: 'POST', headers: { 'content-type': 'application/json' } })
  assert.equal(emptyJson.status, 200)
  assert.deepEqual(await (await fetch(`${CONTROL}/api/eval/providers`)).json(), { providers: ['mock-a', 'mock-b'] })
})

test('access: anonymous is refused, viewer reads but cannot change', async () => {
  assert.equal((await fetch(`${CONTROL}/api/teams`)).status, 401)
  assert.equal((await fetch(`${AGENT}/api/agent/orders`)).status, 401)
  assert.equal((await fetch(`${CONTROL}/api/teams`, { headers: { cookie: 'tomato_session=eyJyb2xlIjoiYWRtaW4ifQ.forged' } })).status, 401)
  assert.deepEqual(await (await fetch(`${CONTROL}/api/auth/quick`)).json(), { on: false })
  assert.equal((await fetch(`${CONTROL}/api/auth/quick`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"role":"admin"}' })).status, 404)
  assert.equal((await viewer('GET', '/api/overview')).status, 200)
  assert.equal((await viewer('POST', '/api/teams', { name: 'sneaky' })).status, 403)
})

test('team lifecycle: create, key, edit applies at once, revoke', async () => {
  const { data: team } = await admin('POST', '/api/teams', { name: `t-${Date.now()}`, rpm: 50 })
  const { data: key } = await admin('POST', `/api/teams/${team.id}/keys`, { name: 'ci' })
  assert.equal((await chat(key.api_key, { messages: user('hi') })).status, 200)
  assert.ok(!JSON.stringify((await admin('GET', `/api/teams/${team.id}`)).data).includes(key.api_key))
  await admin('PATCH', `/api/teams/${team.id}`, { policy: { strategy: 'quality' }, blocked_topics: ['cricket'] })
  await eventually(async () => (await chat(key.api_key, { messages: user('ECHO route') })).headers.get('x-tomato-model') === 'mock-b/smart')
  assert.equal((await chat(key.api_key, { messages: user('cricket score') })).status, 400)
  assert.equal((await admin('PATCH', `/api/teams/${team.id}`, { policy: { strategy: 'psychic' } })).status, 400)
  await admin('DELETE', `/api/keys/${key.id}`)
  await eventually(async () => (await chat(key.api_key, { messages: user('hi') })).status === 401)
})

test('prompts: compare v1 and v2 on two models, then promote without a deploy', async () => {
  const team = await teamByName('customer-support')
  const prompt = (await admin('GET', '/api/prompts')).data.find((p: any) => p.name === 'classify-ticket')
  const dataset = (await admin('GET', '/api/datasets')).data.find((d: any) => d.name === 'ticket-labels')
  const { data: run } = await admin('POST', '/api/evals', { prompt_id: prompt.id, dataset_id: dataset.id, versions: [1, 2], models: ['mock-a/cheap', 'mock-b/smart'] })
  const done = await eventually(async () => { const r = (await admin('GET', `/api/evals/${run.id}`)).data; return r.status === 'done' && r }, 40_000)
  assert.equal(done.summary.length, 4)
  assert.equal(done.results.length, 4 * dataset.items.length)
  const accuracy = (v: number) => done.summary.find((s: any) => s.version === v).accuracy
  assert.ok(accuracy(2) > accuracy(1))
  assert.ok(done.summary.every((s: any) => s.cost_inr > 0 && s.p50_ms > 0 && s.errors === 0))

  const { data: key } = await admin('POST', `/api/teams/${team.id}/keys`, { name: 'prompt test' })
  const live = async () => { const r = await chat(key.api_key, { prompt: { id: 'classify-ticket', variables: { message: 'an hour late' } } }); return (await traceOf(admin, r.id)).prompt_version }
  assert.equal(await live(), 1)
  await admin('POST', `/api/prompts/${prompt.id}/promote`, { version: 2 })
  await eventually(async () => (await live()) === 2)
  assert.equal((await chat(key.api_key, { prompt: { id: 'classify-ticket' } })).json.error.code, 'missing_prompt_variables')
  assert.equal((await admin('POST', `/api/prompts/${prompt.id}/promote`, { version: 99 })).status, 404)
})

test('refund agent: full tool loop through the gateway, traces grouped, no double refund', async () => {
  const ask = async (message: string) => (await viewer('POST', '/api/agent/chat', { message }, AGENT)).data
  const first = await ask('Order TMT-1001 came very late, my number is 9876543210')
  assert.deepEqual(first.steps.map((s: any) => s.tool), ['lookup_order', 'check_refund', 'issue_refund'])
  assert.deepEqual([first.steps[2].result.refunded, first.steps[2].result.amount_inr], [true, 95])
  const traces = await eventually(async () => { const t = (await admin('GET', `/api/traces?group_id=${first.session_id}`)).data; return t.length >= 4 && t })
  assert.ok(traces.every((t: any) => t.team === 'refund-agent'))
  const again = await ask('Order TMT-1001 came very late')
  assert.equal(again.steps[2].result.refunded, false)
  await viewer('POST', '/api/agent/reset', undefined, AGENT)
})

test('refund agent never announces a refund it did not issue', async () => {
  const ask = async (message: string) => (await viewer('POST', '/api/agent/chat', { message }, AGENT)).data
  const stubborn = await ask('STUBBORN Order TMT-1001 came very late')
  assert.match(stubborn.reply, /No money has been sent/)
  const forgetful = await ask('FORGETFUL Order TMT-1001 came very late')
  assert.equal(forgetful.steps.at(-1).result.refunded, true)
  await viewer('POST', '/api/agent/reset', undefined, AGENT)
})

test('A/B split, feedback and shadow traffic produce reports', async () => {
  const { data: team } = await admin('POST', '/api/teams', { name: `ab-${Date.now()}`, rpm: 500, policy: { strategy: 'cheapest', ab: { model: 'mock-b/smart', percent: 50 }, shadow: { model: 'mock-b/smart', percent: 100 } } })
  const { data: key } = await admin('POST', `/api/teams/${team.id}/keys`, { name: 'k' })
  const replies = await Promise.all(Array.from({ length: 30 }, (_, i) => chat(key.api_key, { messages: user(`ECHO ab ${i}`), user: `u${i}` })))
  const sticky = await Promise.all([1, 2, 3].map(() => chat(key.api_key, { messages: user('ECHO sticky'), user: 'same' }, { 'x-tomato-cache': 'bypass' })))
  assert.equal(new Set(sticky.map((r) => r.headers.get('x-tomato-model'))).size, 1)
  await fetch(`http://127.0.0.1:${process.env.GATEWAY_PORT}/v1/feedback`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key.api_key}` }, body: JSON.stringify({ id: replies[0].json.id, score: 1 }) })
  const report = await eventually(async () => {
    const { ab, shadow } = (await admin('GET', '/api/experiments')).data
    const mine = ab.filter((r: any) => r.team === team.name)
    const sh = shadow.find((r: any) => r.team === team.name)
    return mine.length === 2 && mine.some((r: any) => r.feedback_count) && sh?.compared > 3 && { sh }
  })
  assert.ok(report.sh.similarity > 0.9)
})

test('overview adds up, MCP answers with the same numbers', async () => {
  const { data } = await admin('GET', '/api/overview?hours=24')
  assert.ok(data.totals.requests > 0 && data.totals.p95_ms >= data.totals.p50_ms)
  assert.ok(data.series.reduce((n: number, p: any) => n + p.requests, 0) >= data.totals.requests)
  const mcp = async (body: object, token = 'test-mcp') => fetch(`${CONTROL}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }) })
  assert.equal((await mcp({ method: 'tools/list' }, 'wrong')).status, 401)
  assert.equal((await (await mcp({ method: 'tools/list' })).json() as any).result.tools.length, 6)
  const call = await (await mcp({ method: 'tools/call', params: { name: 'spend_by_team', arguments: { day: 'today' } } })).json() as any
  const { teams } = JSON.parse(call.result.content[0].text)
  assert.ok(teams.length > 0 && teams[0].cost_inr >= teams.at(-1).cost_inr)
})
