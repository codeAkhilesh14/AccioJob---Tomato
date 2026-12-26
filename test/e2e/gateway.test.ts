import assert from 'node:assert/strict'
import { before, test } from 'node:test'
import { chat, eventually, GATEWAY, login, newTeam, traceOf, user, type Api } from './helpers.ts'

let api: Api
let key: string
before(async () => { api = await login(); key = await newTeam() })
const weather = [{ type: 'function', function: { name: 'get_weather', parameters: { type: 'object', properties: { city: { type: 'string' } } } } }]
const person = { type: 'json_schema', json_schema: { name: 'person', schema: { type: 'object', properties: { name: { type: 'string' }, age: { type: 'number' } }, required: ['name', 'age'] } } }

test('plain completion has the OpenAI shape and provider usage', async () => {
  const r = await chat(key, { messages: user('ECHO hello there') })
  assert.equal(r.status, 200)
  assert.equal(r.json.object, 'chat.completion')
  assert.match(r.json.id, /^chatcmpl-/)
  assert.deepEqual(r.json.choices[0], { index: 0, message: { role: 'assistant', content: 'ECHO hello there' }, finish_reason: 'stop' })
  const t = await traceOf(api, r.id)
  assert.deepEqual([t.tokens_in, t.tokens_out], [r.json.usage.prompt_tokens, r.json.usage.completion_tokens])
  assert.ok(t.cost_inr > 0)
})

test('stream: chunks, one finish reason, usage only on request, [DONE] last', async () => {
  const r = await chat(key, { messages: user('ECHO one two three'), stream: true, stream_options: { include_usage: true } })
  assert.equal(r.text, 'ECHO one two three')
  assert.equal(r.events.at(-1), '[DONE]')
  assert.ok(r.chunks.length > 4)
  assert.equal(r.chunks.filter((c) => c.choices[0]?.finish_reason).length, 1)
  assert.ok(r.chunks.at(-1).usage.total_tokens > 0)
  assert.equal(new Set(r.chunks.map((c) => c.id)).size, 1)
  const quiet = await chat(key, { messages: user('ECHO four five six'), stream: true })
  assert.ok(quiet.chunks.every((c) => !c.usage))
  const t = await traceOf(api, quiet.id)
  assert.ok(t.tokens_out > 0 && !t.usage_estimated, 'usage is recorded even when the client did not ask')
})

test('tool calls work plain and streamed', async () => {
  const plain = await chat(key, { messages: user('weather in Delhi'), tools: weather })
  assert.equal(plain.json.choices[0].finish_reason, 'tool_calls')
  assert.equal(plain.json.choices[0].message.tool_calls[0].function.arguments, '{"city":"Delhi"}')
  const s = await chat(key, { messages: user('weather in Delhi'), tools: weather, stream: true })
  const deltas = s.chunks.flatMap((c) => c.choices[0]?.delta.tool_calls ?? [])
  assert.equal(deltas[0].function.name, 'get_weather')
  assert.equal(deltas.map((d) => d.function.arguments).join(''), '{"city":"Delhi"}')
  const done = await chat(key, { tools: weather, messages: [...user('weather in Delhi'), plain.json.choices[0].message, { role: 'tool', tool_call_id: 'call_w', content: '31C' }] })
  assert.match(done.text, /31C/)
})

test('errors: missing key, bad key, bad body, unknown route', async () => {
  const none = await fetch(`${GATEWAY}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  assert.equal(none.status, 401)
  assert.equal((await chat('tk_nope', { messages: user('hi') })).json.error.code, 'invalid_api_key')
  assert.equal((await chat(key, { messages: 'hi' })).status, 400)
  assert.equal((await chat(key, { messages: [] })).status, 400)
  assert.equal((await fetch(`${GATEWAY}/v1/nope`)).status, 404)
})

test('policies choose different models, pinned names are honoured', async () => {
  const via = async (model: string) => (await chat(key, { model, messages: user(`ECHO ${model}`) })).headers.get('x-tomato-model')
  assert.equal(await via('cheapest'), 'mock-a/cheap')
  assert.equal(await via('quality'), 'mock-b/smart')
  assert.equal(await via('mock-b/smart'), 'mock-b/smart')
  assert.equal(await via('gpt-something-unknown'), 'mock-a/cheap')
})

test('chaos: every provider can be failed, plain and streamed', async () => {
  for (const name of ['mock-a', 'mock-b']) for (const stream of [false, true]) {
    const r = await chat(key, { messages: user(`ECHO chaos ${name}`), stream, model: name === 'mock-a' ? 'cheapest' : 'quality' }, { 'x-tomato-chaos': `fail-provider=${name}` })
    assert.equal(r.status, 200)
    assert.equal(r.text, `ECHO chaos ${name}`)
    assert.notEqual(r.headers.get('x-tomato-provider'), name)
    assert.ok((await traceOf(api, r.id)).fallback)
  }
})

test('chaos opens a circuit for that team only', async () => {
  const mine = await newTeam()
  const codes: string[] = []
  for (let i = 0; i < 5; i++) {
    const r = await chat(mine, { messages: user(`ECHO ${i}`) }, { 'x-tomato-chaos': 'fail-provider=mock-a' })
    assert.equal(r.status, 200)
    codes.push((await traceOf(api, r.id)).attempts[0].error)
  }
  assert.equal(codes[0], 'server')
  assert.equal(codes.at(-1), 'circuit_open')
  assert.equal((await chat(mine, { messages: user('ECHO healthy') })).headers.get('x-tomato-provider'), 'mock-a')
})

test('real failures fall back: 429, 500, bad credentials, timeout', async () => {
  for (const trigger of ['STATUS_500', 'STATUS_401', 'HANG', 'STATUS_429']) {
    const r = await chat(key, { messages: user(`ECHO ${trigger}`), stream: true })
    assert.equal(r.status, 200, trigger)
    assert.equal(r.headers.get('x-tomato-provider'), 'mock-b', trigger)
  }
  await new Promise((r) => setTimeout(r, 1100)) // let the 429 rest period pass
})

test('all providers failed gives a clear 503; a stream cut midway ends with an error event', async () => {
  const both = await chat(key, { messages: user('hi') }, { 'x-tomato-chaos': 'fail-provider=mock-a, fail-provider=mock-b' })
  assert.equal(both.status, 503)
  assert.equal(both.json.error.code, 'providers_unavailable')
  const cut = await chat(key, { messages: user('ECHO DIE_MIDSTREAM a b c d'), stream: true })
  assert.ok(JSON.parse(cut.events.at(-1)!).error)
})

test('rpm: request over the limit gets 429 with Retry-After', async () => {
  const limited = await newTeam({ rpm: 3 })
  const all = await Promise.all(Array.from({ length: 6 }, (_, i) => chat(limited, { messages: user(`ECHO ${i}`) })))
  assert.equal(all.filter((r) => r.status === 200).length, 3)
  const no = all.find((r) => r.status === 429)!
  assert.equal(no.json.error.code, 'rate_limit_exceeded')
  assert.ok(Number(no.headers.get('retry-after')) > 0)
})

test('budget: spending stops at the cap, also for a parallel burst', async () => {
  const poor = await newTeam({ budget_inr: 0.0005 })
  const burst = await Promise.all(Array.from({ length: 10 }, (_, i) => chat(poor, { messages: user(`ECHO burst ${i}`) })))
  assert.ok(burst.filter((r) => r.status === 200).length <= 2)
  assert.equal((await eventually(async () => { const r = await chat(poor, { messages: user(`ECHO more ${Math.random()}`) }); return r.status === 429 && r })).json.error.code, 'budget_exceeded')
  assert.equal((await chat(await newTeam({ budget_inr: 0 }), { messages: user('hi') })).status, 429)
})

test('cache: repeat and paraphrase hit, near misses and other teams do not', async () => {
  const [a, b] = [await newTeam(), await newTeam()]
  const ask = async (k: string, q: string, extra = {}) => (await chat(k, { messages: user(q), ...extra })).headers.get('x-tomato-cache')
  assert.equal(await ask(a, 'What is the capital of France?'), 'miss')
  await eventually(async () => (await ask(a, 'What is the capital of France?')) === 'hit')
  assert.equal(await ask(a, 'Which city is the capital of France?'), 'hit')
  assert.equal(await ask(a, 'What is the capital of France?', { stream: true }), 'hit')
  assert.equal(await ask(a, 'What is the capital of Germany?'), 'miss')
  assert.equal(await ask(a, 'What is the capital of France?', { temperature: 0.9 }), 'miss')
  assert.equal(await ask(a, 'What is the capital of France?', { messages: [{ role: 'system', content: 'Answer in Hindi' }, ...user('What is the capital of France?')] }), 'miss')
  assert.equal(await ask(b, 'What is the capital of France?'), 'miss')
  assert.equal(await ask(a, 'My number is 9876543210, what is the capital of France?'), 'bypass')
})

test('PII never reaches the provider, the response or the trace', async () => {
  const r = await chat(key, { messages: user('ECHO 9876543210 a@b.com 1234 5678 9012 ABCDE1234F ९८७६५४३२१०') })
  assert.equal(r.text, 'ECHO [REDACTED_PHONE] [REDACTED_EMAIL] [REDACTED_AADHAAR] [REDACTED_PAN] [REDACTED_PHONE]')
  const t = await traceOf(api, r.id)
  assert.deepEqual(t.pii, { PHONE: 2, EMAIL: 1, AADHAAR: 1, PAN: 1 })
  assert.ok(!/9876543210|a@b\.com|ABCDE1234F|1234 5678/.test(JSON.stringify(t)))
})

test('PII in tool definitions, JSON schemas and stop words is redacted, numeric limits survive', async () => {
  const schema = { ...person.json_schema.schema, description: 'ask a@b.com', properties: { ...person.json_schema.schema.properties, phone: { type: 'number', maximum: 9999999999 } } }
  const r = await chat(key, { messages: user('person please'), stop: ['9876543210'], response_format: { type: 'json_schema', json_schema: { name: 'p', schema } } })
  assert.equal(r.status, 200)
  assert.deepEqual((await traceOf(api, r.id)).pii, { EMAIL: 1, PHONE: 1 })
})

test('blocked topics: named, implied, and unrelated', async () => {
  const strict = await newTeam({ blocked_topics: ['politics'] })
  for (const q of ['Tell me about politics', 'Who should I vote for in the next election?']) {
    const r = await chat(strict, { messages: user(q) })
    assert.equal(r.status, 400, q)
    assert.equal(r.json.error.code, 'blocked_topic')
  }
  assert.equal((await chat(strict, { messages: user('How do I cook rice?') })).status, 200)
})

test('schema: valid passes, broken is repaired once, hopeless fails clearly', async () => {
  const ok = await chat(key, { messages: user('person please'), response_format: person })
  assert.deepEqual(JSON.parse(ok.text), { name: 'Asha', age: 30 })
  const fixed = await chat(key, { messages: user('BAD_JSON_ONCE'), response_format: person, stream: true })
  assert.deepEqual(JSON.parse(fixed.text), { name: 'Asha', age: 30 })
  assert.ok((await traceOf(api, fixed.id)).repaired)
  const bad = await chat(key, { messages: user('BAD_JSON'), response_format: person }, { 'x-tomato-cache': 'bypass' })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'output_schema_mismatch')
  assert.equal((await chat(key, { messages: user('x'), response_format: { type: 'json_schema', json_schema: { name: 'x', schema: { type: 'nope' } } } })).status, 400)
})

test('platform accounting equals the sum of provider usage', async () => {
  const mine = await newTeam()
  let tokens = 0
  let lastId = ''
  for (let i = 0; i < 4; i++) {
    const r = await chat(mine, { messages: user(`ECHO unique ${i} ${'x'.repeat(i * 9)}`), stream: i % 2 === 1, stream_options: { include_usage: true } }, { 'x-tomato-cache': 'bypass' })
    tokens += (r.json ?? r.chunks.at(-1)).usage.total_tokens
    lastId = r.id
  }
  const { team_id } = await traceOf(api, lastId)
  const team = await eventually(async () => { const t = (await api('GET', '/api/teams')).data.find((x: any) => x.id === team_id); return t.spent_tokens >= tokens && t })
  assert.equal(team.spent_tokens, tokens)
})
