import { Link, useLocation, useSearchParams } from 'wouter'
import { count, ms, rupees, useGet, when } from '../api.ts'
import { Loaded, Marked, Page, Panel, Pick, Table, Tag } from '../ui.tsx'

const Flags = ({ t }: { t: any }) => <span className="row" style={{ gap: 5 }}>
  {t.cache === 'hit' && <Tag tone="good">cache hit</Tag>}{t.fallback && <Tag tone="warn">fallback</Tag>}{t.repaired && <Tag tone="warn">repaired</Tag>}
  {Object.keys(t.pii).length > 0 && <Tag>redacted</Tag>}{t.variant && <Tag>{t.variant}</Tag>}{t.kind !== 'chat' && <Tag>{t.kind}</Tag>}
</span>
const Status = ({ t }: { t: any }) => <Tag tone={t.status < 400 ? 'good' : t.status < 500 ? 'warn' : 'bad'}>{t.status}{t.error && ` ${t.error}`}</Tag>

export function Traces() {
  const [, go] = useLocation()
  const [params, setParams] = useSearchParams()
  const only = params.get('only') ?? ''
  const set = (k: string, v: string) => setParams((p) => { if (v) p.set(k, v); else p.delete(k); if (k !== 'before') p.delete('before'); return p })
  const teams = useGet<any[]>('/api/teams').data ?? []
  return (
    <Page title="Traces" about="Every request that reached the gateway, newest first." actions={<>
      <select aria-label="Team" style={{ width: 190 }} value={params.get('team_id') ?? ''} onChange={(e) => set('team_id', e.target.value)}><option value="">All teams</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
      <Pick label="Show" value={only} onChange={(v) => set('only', v)} options={[['', 'All'], ['errors', 'Errors'], ['fallback', 'Fallback'], ['cache', 'Cache hits'], ['pii', 'Redacted']]} />
    </>}>
      {params.get('group_id') && <p className="note">Showing one conversation or run. <button className="plain" onClick={() => set('group_id', '')}>Show all</button></p>}
      <Panel><Loaded query={useGet<any[]>(`/api/traces?${params}`, params.get('before') ? false : 5000)}>{(rows) => <>
        <Table rows={rows} rowKey={(t) => t.id} onRow={(t) => go(`/traces/${t.id}`)} empty="No traces match." columns={[
          { head: 'Time', cell: (t) => <span style={{ whiteSpace: 'nowrap' }}>{when(t.ts)}</span> }, { head: 'Team', cell: (t) => <span className="name">{t.team}</span> }, { head: 'Status', cell: (t) => <Status t={t} /> },
          { head: 'Route', cell: (t) => t.route }, { head: 'Model', cell: (t) => <code>{t.model ?? '–'}</code> }, { head: '', cell: (t) => <Flags t={t} /> },
          { head: 'Tokens', num: true, cell: (t) => count(t.tokens_in + t.tokens_out) }, { head: 'Cost', num: true, cell: (t) => rupees(t.cost_inr) }, { head: 'Latency', num: true, cell: (t) => ms(t.latency_ms) },
        ]} />
        {rows.length === 50 && <p style={{ marginTop: 14 }}><button onClick={() => set('before', rows.at(-1).ts)}>Older</button></p>}
      </>}</Loaded></Panel>
    </Page>
  )
}

type Step = [title: string, detail: string, tone: '' | 'good' | 'warn' | 'bad', time?: string]

/** What happened to the request, in order. Only facts the trace recorded. */
function path(t: any): Step[] {
  const pii = Object.entries(t.pii).map(([k, n]) => `${n} ${k.toLowerCase()}`).join(', ')
  const cache: Record<string, Step> = {
    hit: ['Found in the cache', `A question ${(t.cache_similarity ?? 1).toFixed(3)} similar was answered before, so no model was called.`, 'good'],
    miss: ['Not in the cache', t.cache_similarity ? `The closest earlier question was ${t.cache_similarity.toFixed(3)} similar.` : 'No earlier question was close.', ''],
  }
  return [
    [`${t.team ?? 'A caller'} asked for ${t.route ?? 'a model'}`, t.strategy ? `Policy: ${t.strategy}` : 'Stopped before routing', '', `${t.overhead_ms.toFixed(1)} ms in the gateway`],
    ...(pii ? [['Personal data removed', `${pii}, before anything was sent or stored`, 'good'] as Step] : []),
    ...(cache[t.cache] ? [cache[t.cache]] : []),
    ...t.attempts.map((a: any): Step => a.ok ? [`${a.model} answered`, t.ttft_ms ? `First token after ${ms(t.ttft_ms)}` : 'Full answer in one piece', 'good', ms(a.ms)]
      : [`${a.model} did not answer`, `${a.error === 'server' ? 'server error' : a.error.replaceAll('_', ' ')}${a.status ? `, status ${a.status}` : ''}`, 'bad', ms(a.ms)]),
    t.status < 400 ? ['Answer sent', t.fallback ? 'The caller never saw the failure' : 'No fallback was needed', 'good', ms(t.latency_ms)] : [`Ended with ${t.status}`, (t.error ?? 'no reason recorded').replaceAll('_', ' '), t.status < 500 ? 'warn' : 'bad', ms(t.latency_ms)],
  ]
}

const textOf = (content: any): string => typeof content === 'string' ? content : Array.isArray(content) ? content.map((c) => c.text ?? `[${c.type}]`).join('\n') : ''
const Say = ({ who, m }: { who: string; m: any }) => <div><span>{who}</span>
  {textOf(m.content) && <div className="text"><Marked text={textOf(m.content)} /></div>}
  {m.tool_calls?.map((c: any, i: number) => <code key={i}>{c.function?.name}(<Marked text={c.function?.arguments ?? ''} />)</code>)}
</div>
const Raw = ({ of }: { of: unknown }) => <details style={{ marginTop: 16 }}><summary className="muted small">Raw JSON</summary><pre style={{ marginTop: 8 }}>{JSON.stringify(of, null, 2)}</pre></details>

export const Trace = ({ id }: { id: string }) => {
  const query = useGet(`/api/traces/${id}`)
  return <Loaded query={query}>{(t) => (
    <Page title={t.model ? t.model.split('/').at(-1) : t.cache === 'hit' ? 'Answered from cache' : 'Request stopped'} name="Trace" back={['/traces', 'All traces']}
      about={<span className="row"><Status t={t} /><Flags t={t} /><span>{when(t.ts)}</span></span>}
      actions={t.group_id && <Link className="btn" href={`/traces?group_id=${encodeURIComponent(t.group_id)}`}>Whole conversation</Link>}>
      <div className="lead">
        <Panel title="What happened"><ol className="path">{path(t).map(([title, detail, tone, time], i) => <li key={i} className={tone}>
          <span className="stop">{tone === 'bad' ? '×' : tone === 'good' ? '✓' : tone === 'warn' ? '!' : i + 1}</span><h3>{title}</h3><time className="small muted">{time}</time><p>{detail}</p>
        </li>)}</ol></Panel>
        <section className="bill" aria-label="Cost and usage">
          <h2>Bill</h2><p>{t.id}</p>
          <dl>{([['Team', t.team], ['Model', t.model ?? 'none'], ['Prompt', t.prompt_name ? `${t.prompt_name} v${t.prompt_version}` : 'none'], ['Tokens in', count(t.tokens_in)], ['Tokens out', count(t.tokens_out)]] as [string, string][]).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
            <div className="rule total"><dt>Total</dt><dd>{rupees(t.cost_inr)}</dd></div></dl>
        </section>
      </div>
      <div className="cols">
        <Panel title="Request"><div className="talk">{t.request?.messages?.map((m: any, i: number) => <Say key={i} who={m.role} m={m} />) ?? <p className="muted">Nothing was stored for this request.</p>}</div><Raw of={t.request} /></Panel>
        <Panel title="Response"><div className="talk">{t.response ? <Say who={t.model ?? 'cache'} m={t.response} /> : <p className="muted">There was no answer.</p>}</div><Raw of={t.response} /></Panel>
      </div>
    </Page>
  )}</Loaded>
}
