import { createServer } from 'node:http'

/**
 * Deterministic stand-in for two OpenAI-compatible providers (/a/v1 and /b/v1), for tests and
 * load tests. The gateway refuses to use it in production. Behaviour is driven by the prompt:
 *   ECHO         repeats the last user message        BAD_JSON_ONCE  broken JSON until asked to repair
 *   STATUS_<n>   fails with that HTTP status on /a    BAD_JSON       always broken JSON
 *   HANG         never answers on /a                  DIE_MIDSTREAM  drops the connection after two chunks
 */
const DELAY = Number(process.env.MOCK_DELAY_MS ?? 20)
const CHUNK_DELAY = Number(process.env.MOCK_CHUNK_DELAY_MS ?? 2)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const tokens = (s: string) => Math.max(1, Math.ceil(s.length / 4))

function answer(body: any): { content: string | null; tool_calls?: any[] } {
  const last = body.messages.at(-1)
  const system = body.messages.filter((m: any) => m.role === 'system').map((m: any) => m.content).join('\n')
  const user = String(body.messages.findLast((m: any) => m.role === 'user')?.content ?? '')
  if (system.includes('content policy classifier')) return { content: /election|vote|minister/i.test(user) ? '1' : '0' }
  if (body.tools) {
    const called = new Set(body.messages.flatMap((m: any) => m.tool_calls ?? []).map((t: any) => t.function.name))
    const next = ['lookup_order', 'check_refund', 'issue_refund'].find((n) => !called.has(n) && body.tools.some((t: any) => t.function.name === n))
    const order_id = JSON.stringify(body.messages).match(/TMT-\d+/)?.[0]
    // Models that claim a refund without issuing it: one listens to the reminder, one never does.
    const all = JSON.stringify(body.messages)
    if (next === 'issue_refund' && (all.includes('STUBBORN') || (all.includes('FORGETFUL') && !all.includes('You have not called issue_refund')))) return { content: 'Your refund has been processed.' }
    if (next && order_id) return { content: null, tool_calls: [{ id: `call_${next}`, type: 'function', function: { name: next, arguments: JSON.stringify({ order_id, ...(next !== 'lookup_order' && { reason: 'late_delivery' }) }) } }] }
    if (body.tools[0].function.name === 'get_weather' && last.role === 'user') return { content: null, tool_calls: [{ id: 'call_w', type: 'function', function: { name: 'get_weather', arguments: '{"city":"Delhi"}' } }] }
    return { content: `Done. ${last.role === 'tool' ? last.content : ''}` }
  }
  if (user.includes('rejected') && JSON.stringify(body.messages).includes('BAD_JSON_ONCE')) return { content: '{"name":"Asha","age":30}' }
  if (user.includes('BAD_JSON') || JSON.stringify(body.messages).includes('BAD_JSON')) return { content: '```json\n{"name": "Asha", "age": "thirty"}\n```' }
  if (body.response_format) return { content: '{"name":"Asha","age":30}' }
  if (user.includes('ECHO')) return { content: user }
  if (system.includes('Pick exactly one label')) return { content: /late|hour|minute|aaya/i.test(system) ? 'late_delivery' : 'other' }
  return { content: `Mock answer to: ${user.slice(0, 200)}` }
}

createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  const isA = req.url!.startsWith('/a/')
  const body = JSON.parse(raw || '{}')
  const text = JSON.stringify(body.messages)
  const status = isA && text.match(/STATUS_(\d+)/)?.[1]
  if (status) return res.writeHead(Number(status), { 'content-type': 'application/json', 'retry-after': '1' }).end('{"error":{"message":"mock failure"}}')
  if (isA && text.includes('HANG')) return
  await wait(DELAY)
  const { content, tool_calls } = answer(body)
  const usage = { prompt_tokens: tokens(text), completion_tokens: tokens(content ?? JSON.stringify(tool_calls)), total_tokens: 0 }
  usage.total_tokens = usage.prompt_tokens + usage.completion_tokens
  const base = { id: 'mock-1', created: 1, model: body.model }
  const finish_reason = tool_calls ? 'tool_calls' : 'stop'
  if (!body.stream) {
    return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content, tool_calls }, finish_reason }], usage }))
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  const send = (choices: unknown[], extra = {}) => res.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices, ...extra })}\n\n`)
  send([{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }])
  const pieces = content?.match(/\S+\s*/g) ?? []
  for (const [i, piece] of pieces.entries()) {
    if (text.includes('DIE_MIDSTREAM') && i === 2) return res.destroy()
    send([{ index: 0, delta: { content: piece }, finish_reason: null }])
    await wait(CHUNK_DELAY)
  }
  for (const [index, t] of (tool_calls ?? []).entries()) {
    send([{ index: 0, delta: { tool_calls: [{ index, ...t, function: { name: t.function.name, arguments: '' } }] }, finish_reason: null }])
    send([{ index: 0, delta: { tool_calls: [{ index, function: { arguments: t.function.arguments } }] }, finish_reason: null }])
  }
  send([{ index: 0, delta: {}, finish_reason }])
  send([], { usage })
  res.end('data: [DONE]\n\n')
}).listen(Number(process.env.MOCK_PORT ?? 4100), () => console.log('mock provider ready'))
