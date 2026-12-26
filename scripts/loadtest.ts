/**
 * 50 concurrent streams through the gateway, compared with the same calls made straight to the
 * mock provider. Needs a stack with MOCK_PROVIDER_URL (npm run test:e2e -- --hold gives one).
 *   GATEWAY=http://127.0.0.1:4200 CONTROL=http://127.0.0.1:4201 MOCK=http://127.0.0.1:4300 npm run loadtest
 */
const { GATEWAY = 'http://127.0.0.1:4200', CONTROL = 'http://127.0.0.1:4201', MOCK = 'http://127.0.0.1:4300' } = process.env
const STREAMS = Number(process.env.STREAMS ?? 50)
const SECONDS = Number(process.env.SECONDS ?? 15)

const WORDS = 'refund order pizza biryani rider coupon wallet address delivery invoice payment restaurant kitchen spoon packet bag offer rating menu tax'.split(' ')
const question = () => `Explain ${Array.from({ length: 8 }, () => WORDS[Math.floor(Math.random() * WORDS.length)]).join(' ')} please`
const q = (list: number[], p: number) => list.sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))] ?? NaN

async function stream(url: string, key: string) {
  const t0 = performance.now()
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` }, body: JSON.stringify({ model: 'auto', stream: true, messages: [{ role: 'user', content: question() }] }) })
  const reader = res.body!.getReader()
  await reader.read()
  const first = performance.now() - t0
  while (!(await reader.read()).done);
  return { ok: res.status === 200, first, total: performance.now() - t0, id: res.headers.get('x-tomato-request-id') }
}

async function load(url: string, key: string) {
  const end = Date.now() + SECONDS * 1000
  const all: Awaited<ReturnType<typeof stream>>[] = []
  await Promise.all(Array.from({ length: STREAMS }, async () => { while (Date.now() < end) all.push(await stream(url, key)) }))
  return all
}

const { api_key } = await (await fetch(`${CONTROL}/api/eval/team`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"rpm":1000000,"budget_inr":100000}' })).json() as { api_key: string }
await stream(`${GATEWAY}/v1/chat/completions`, api_key)
const direct = await load(`${MOCK}/a/v1/chat/completions`, 'x')
const through = await load(`${GATEWAY}/v1/chat/completions`, api_key)

const row = (name: string, r: typeof direct) => ({ path: name, requests: r.length, failed: r.filter((x) => !x.ok).length, 'req/s': Math.round(r.length / SECONDS), 'first token p50': +q(r.map((x) => x.first), 0.5).toFixed(1), 'first token p95': +q(r.map((x) => x.first), 0.95).toFixed(1), 'total p95': +q(r.map((x) => x.total), 0.95).toFixed(1) })
console.table([row('direct to provider', direct), row('through gateway', through)])

const login = await fetch(`${CONTROL}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: process.env.ADMIN_EMAIL ?? 'admin@tomato.local', password: process.env.ADMIN_PASSWORD ?? 'admin-dev' }) })
await new Promise((r) => setTimeout(r, 3000))
const traces: { overhead_ms: number }[] = await Promise.all(through.filter((_, i) => i % Math.ceil(through.length / 200) === 0).map(async (t) => (await fetch(`${CONTROL}/api/traces/${t.id}`, { headers: { cookie: login.headers.get('set-cookie')!.split(';')[0] } })).json() as Promise<{ overhead_ms: number }>))
const overhead = traces.map((t) => t.overhead_ms).filter(Number.isFinite)
console.log(`gateway overhead, measured inside the gateway over ${overhead.length} requests: p50 ${q(overhead, 0.5).toFixed(1)} ms, p95 ${q(overhead, 0.95).toFixed(1)} ms`)
