export const GATEWAY = `http://127.0.0.1:${process.env.GATEWAY_PORT}`
export const CONTROL = `http://127.0.0.1:${process.env.CONTROL_PORT}`
export const AGENT = `http://127.0.0.1:${process.env.AGENT_PORT}`

export const newTeam = async (body?: object): Promise<string> => {
  const res = await fetch(`${CONTROL}/api/eval/team`, { method: 'POST', ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) })
  if (!res.ok) throw new Error(await res.text())
  return ((await res.json()) as { api_key: string }).api_key
}

export const user = (content: string) => [{ role: 'user', content }]

export const chat = async (key: string, body: object, headers: Record<string, string> = {}) => {
  const res = await fetch(`${GATEWAY}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, ...headers }, body: JSON.stringify({ model: 'auto', ...body }) })
  const text = await res.text()
  const sse = res.headers.get('content-type')?.startsWith('text/event-stream')
  const events = sse ? text.split('\n\n').filter(Boolean).map((l) => l.replace('data: ', '')) : []
  const chunks = events.filter((e) => e !== '[DONE]').map((e) => JSON.parse(e))
  return {
    status: res.status, headers: res.headers, json: sse ? undefined : JSON.parse(text), events, chunks,
    text: sse ? chunks.map((c) => c.choices?.[0]?.delta?.content ?? '').join('') : JSON.parse(text).choices?.[0]?.message?.content,
    id: res.headers.get('x-tomato-request-id')!,
  }
}

export const login = async (role: 'admin' | 'viewer' = 'admin') => {
  const res = await fetch(`${CONTROL}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `${role}@tomato.local`, password: `${role}-dev` }) })
  const cookie = res.headers.get('set-cookie')!.split(';')[0]
  return async (method: string, path: string, body?: object, base = CONTROL) => {
    const r = await fetch(base + path, { method, headers: { cookie, ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) })
    return { status: r.status, data: await r.json() as any }
  }
}
export type Api = Awaited<ReturnType<typeof login>>

export const eventually = async <T>(get: () => Promise<T | undefined | false>, ms = 15_000): Promise<T> => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) {
    const value = await get()
    if (value) return value
  }
  throw new Error('condition was not met in time')
}
export const traceOf = (api: Api, id: string) => eventually(async () => { const r = await api('GET', `/api/traces/${id}`); return r.status === 200 && r.data })
