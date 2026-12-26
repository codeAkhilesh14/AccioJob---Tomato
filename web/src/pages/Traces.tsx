import { Link, useLocation, useSearchParams } from 'wouter'
import { count, ms, rupees, useGet, when } from '../api.ts'
import { Loaded, Page, Panel, Pick, Table, Tag } from '../ui.tsx'

const Flags = ({ t }: { t: any }) => <span className="row" style={{ gap: 4 }}>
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
    <Page title="Traces" actions={<>
      <select aria-label="Team" style={{ width: 190 }} value={params.get('team_id') ?? ''} onChange={(e) => set('team_id', e.target.value)}><option value="">All teams</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
      <Pick label="Show" value={only} onChange={(v) => set('only', v)} options={[['', 'All'], ['errors', 'Errors'], ['fallback', 'Fallback'], ['cache', 'Cache hits'], ['pii', 'Redacted']]} />
    </>}>
      {params.get('group_id') && <p className="note">Showing one conversation or run. <button className="plain" onClick={() => set('group_id', '')}>Show all</button></p>}
      <Panel><Loaded query={useGet<any[]>(`/api/traces?${params}`, params.get('before') ? false : 5000)}>{(rows) => <>
        <Table rows={rows} rowKey={(t) => t.id} onRow={(t) => go(`/traces/${t.id}`)} empty="No traces match." columns={[
          { head: 'Time', cell: (t) => <span style={{ whiteSpace: 'nowrap' }}>{when(t.ts)}</span> }, { head: 'Team', cell: (t) => t.team }, { head: 'Status', cell: (t) => <Status t={t} /> },
          { head: 'Route', cell: (t) => t.route }, { head: 'Model', cell: (t) => <code>{t.model ?? '–'}</code> }, { head: '', cell: (t) => <Flags t={t} /> },
          { head: 'Tokens', num: true, cell: (t) => count(t.tokens_in + t.tokens_out) }, { head: 'Cost', num: true, cell: (t) => rupees(t.cost_inr) }, { head: 'Latency', num: true, cell: (t) => ms(t.latency_ms) },
        ]} />
        {rows.length === 50 && <p style={{ marginTop: 14 }}><button onClick={() => set('before', rows.at(-1).ts)}>Older</button></p>}
      </>}</Loaded></Panel>
    </Page>
  )
}

export const Trace = ({ id }: { id: string }) => {
  const query = useGet(`/api/traces/${id}`)
  return <Loaded query={query}>{(t) => (
    <Page title="Trace" actions={t.group_id && <Link href={`/traces?group_id=${encodeURIComponent(t.group_id)}`}>Whole conversation</Link>}>
      <div className="row"><Status t={t} /><Flags t={t} /><code className="muted">{t.id}</code></div>
      <dl className="stats">{([
        ['Team', t.team], ['Model', t.model ?? '–'], ['Route', `${t.route ?? '–'} (${t.strategy ?? '–'})`], ['Latency', ms(t.latency_ms)], ['First token', ms(t.ttft_ms)], ['Gateway overhead', `${t.overhead_ms.toFixed(1)} ms`],
        ['Tokens in / out', `${count(t.tokens_in)} / ${count(t.tokens_out)}`], ['Cost', rupees(t.cost_inr)], ['Cache', t.cache_similarity ? `${t.cache}, ${t.cache_similarity.toFixed(3)} similar` : t.cache], ['Prompt', t.prompt_name ? `${t.prompt_name} v${t.prompt_version}` : 'none'],
      ] as [string, string][]).map(([k, v]) => <div key={k}><dt>{k}</dt><dd style={{ fontSize: 15, overflowWrap: 'anywhere' }}>{v}</dd></div>)}</dl>
      {t.attempts.length > 0 && <Panel title="Provider attempts"><Table rows={(t.attempts as any[]).map((a, i) => ({ ...a, i }))} rowKey={(a) => String(a.i)} empty="" columns={[
        { head: '#', cell: (a) => a.i + 1 }, { head: 'Model', cell: (a) => <code>{a.model}</code> },
        { head: 'Result', cell: (a) => (a.ok ? <Tag tone="good">answered</Tag> : <Tag tone="bad">{a.error}{a.status && ` ${a.status}`}</Tag>) }, { head: 'Time', num: true, cell: (a) => ms(a.ms) },
      ]} /></Panel>}
      <div className="cols">
        <Panel title="Request" aside={Object.entries(t.pii).map(([k, n]) => `${n} ${k.toLowerCase()} removed`).join(', ')}><pre>{JSON.stringify(t.request, null, 2)}</pre></Panel>
        <Panel title="Response"><pre>{JSON.stringify(t.response, null, 2)}</pre></Panel>
      </div>
    </Page>
  )}</Loaded>
}
