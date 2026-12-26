import { useState } from 'react'
import { Link, useLocation } from 'wouter'
import { count, percent, rupees, useCanEdit, useGet, useSend, when } from '../api.ts'
import { Loaded, Meter, Page, Panel, Problem, Section, Table, Tag } from '../ui.tsx'

export function Teams() {
  const [, go] = useLocation()
  const [name, setName] = useState('')
  const [showEval, setShowEval] = useState(false)
  const canEdit = useCanEdit()
  const create = useSend((t) => go(`/teams/${t.id}`))
  return (
    <Page title="Teams" about="Each team has its own keys, budget, routing policy and cache." actions={canEdit && <form className="inline" onSubmit={(e) => { e.preventDefault(); create.mutate(['POST', '/api/teams', { name }]) }}>
      <input aria-label="New team name" placeholder="New team name" required minLength={2} style={{ width: 200 }} value={name} onChange={(e) => setName(e.target.value)} /><button className="primary">Create team</button>
    </form>}>
      <Problem error={create.error} />
      <Panel title="This month" aside={<label className="check"><input type="checkbox" checked={showEval} onChange={(e) => setShowEval(e.target.checked)} />Show automated test teams</label>}>
        <Loaded query={useGet<any[]>('/api/teams', 10_000)}>{(teams) => (
          <Table rows={teams.filter((t) => showEval || !t.is_eval)} rowKey={(t) => t.id} onRow={(t) => go(`/teams/${t.id}`)} empty="No teams yet." columns={[
            { head: 'Team', cell: (t) => <span className="name">{t.name}</span> },
            { head: 'Policy', cell: (t) => t.policy.strategy },
            { head: 'Budget used', cell: (t) => (t.budget_inr === null ? <>{rupees(t.spent_inr)} <span className="muted">no limit</span></> : <>
              {rupees(t.spent_inr)} <span className="muted">of {rupees(t.budget_inr)}</span> {t.spent_inr >= t.budget_inr ? <Tag tone="bad">used up</Tag> : t.spent_inr >= t.budget_inr * 0.8 && <Tag tone="warn">{percent(t.spent_inr, t.budget_inr)}</Tag>}
              <Meter value={t.spent_inr} max={t.budget_inr} tone={t.spent_inr >= t.budget_inr ? 'bad' : t.spent_inr >= t.budget_inr * 0.8 ? 'warn' : ''} /></>) },
            { head: 'Tokens', num: true, cell: (t) => count(t.spent_tokens) },
            { head: 'Requests/min', num: true, cell: (t) => count(t.rpm) },
            { head: 'Keys', num: true, cell: (t) => t.keys },
          ]} />
        )}</Loaded>
      </Panel>
    </Page>
  )
}

export const Team = ({ id }: { id: string }) => {
  const query = useGet(`/api/teams/${id}`)
  return <Loaded query={query}>{(team) => (
    <Page title={team.name} back={['/teams', 'All teams']} actions={<Link className="btn" href={`/traces?team_id=${id}`}>View traces</Link>}>
      <Settings key={id} team={team} />
      <Keys team={team} />
    </Page>
  )}</Loaded>
}

const optional = (s: string) => (s.trim() === '' ? null : Number(s))
const list = (s: string) => s.split(/[,\n]/).map((x) => x.trim()).filter(Boolean)

function Settings({ team }: { team: any }) {
  const canEdit = useCanEdit()
  const models: string[] = (useGet('/api/providers').data?.models ?? []).map((m: any) => m.id)
  const save = useSend()
  const split = (s?: { model: string; percent: number }) => ({ model: s?.model ?? '', percent: String(s?.percent ?? 10) })
  const [f, setF] = useState({
    rpm: String(team.rpm), budget_inr: String(team.budget_inr ?? ''), budget_tokens: String(team.budget_tokens ?? ''), topics: team.blocked_topics.join(', '),
    strategy: team.policy.strategy, routes: Object.entries(team.policy.routes ?? {}).map(([k, v]) => `${k}=${v}`).join(', '), allow: (team.policy.allow ?? []) as string[],
    ab: split(team.policy.ab), shadow: split(team.policy.shadow), cache: team.cache.enabled, threshold: String(team.cache.threshold), ttl: String(team.cache.ttl_s),
  })
  const field = (key: keyof typeof f) => ({ value: f[key] as string, onChange: (e: { target: { value: string } }) => setF({ ...f, [key]: e.target.value }) })
  const submit = () => save.mutate(['PATCH', `/api/teams/${team.id}`, {
    rpm: Number(f.rpm), budget_inr: optional(f.budget_inr), budget_tokens: optional(f.budget_tokens), blocked_topics: list(f.topics),
    cache: { enabled: f.cache, threshold: Number(f.threshold), ttl_s: Number(f.ttl) },
    policy: {
      strategy: f.strategy, ...(f.allow.length && { allow: f.allow }),
      ...(f.routes.trim() && { routes: Object.fromEntries(list(f.routes).map((r) => r.split('=').map((x) => x.trim()))) }),
      ...(f.ab.model && { ab: { model: f.ab.model, percent: Number(f.ab.percent) } }), ...(f.shadow.model && { shadow: { model: f.shadow.model, percent: Number(f.shadow.percent) } }),
    },
  }])
  const splitField = (key: 'ab' | 'shadow', name: string, help: string) => (
    <label>{name}<select value={f[key].model} onChange={(e) => setF({ ...f, [key]: { ...f[key], model: e.target.value } })}><option value="">Off</option>{models.map((m) => <option key={m}>{m}</option>)}</select>
      {f[key].model && <input type="number" min={1} max={100} aria-label={`${name} percent of traffic`} value={f[key].percent} onChange={(e) => setF({ ...f, [key]: { ...f[key], percent: e.target.value } })} />}<small>{help}</small></label>
  )
  return (
    <Panel title="Settings" aside="Changes apply to the next request, no deploy needed">
      <form onSubmit={(e) => { e.preventDefault(); submit() }}><fieldset disabled={!canEdit || save.isPending}>
        <Section title="Limits" help="Requests over a limit get a clear 429.">
        <label>Requests per minute<input type="number" min={0} required {...field('rpm')} /><small>Per key, unless a key sets its own</small></label>
        <label>Monthly budget (₹)<input type="number" min={0} step="any" placeholder="No limit" {...field('budget_inr')} /></label>
        <label>Monthly token budget<input type="number" min={0} placeholder="No limit" {...field('budget_tokens')} /></label>
        </Section><Section title="Routing" help="Which model is tried first. The others are fallbacks.">
        <label>Default routing<select {...field('strategy')}><option value="cheapest">Cheapest</option><option value="fastest">Fastest</option><option value="quality">Best quality</option></select></label>
        <label className="wide">Named routes<input placeholder="live-chat=fastest, summary=quality" {...field('routes')} /><small>Send the route name as the model. Each is cheapest, fastest or quality</small></label>
        <fieldset className="wide checks"><legend>Allowed models <span className="hint">none ticked means all</span></legend>
          {models.map((m) => <label key={m} className="check"><input type="checkbox" checked={f.allow.includes(m)} onChange={(e) => setF({ ...f, allow: e.target.checked ? [...f.allow, m] : f.allow.filter((x) => x !== m) })} /><code>{m}</code></label>)}
        </fieldset>
        </Section><Section title="Guardrails" help="Personal data is always removed, for every team.">
        <label className="wide">Blocked topics<input placeholder="politics, medical advice" {...field('topics')} /><small>Separate with commas. Matched by meaning, in any language</small></label>
        </Section><Section title="Experiments" help="Try another model before you switch to it.">
        {splitField('ab', 'A/B challenger', 'Share of live traffic answered by this model')}
        {splitField('shadow', 'Shadow model', 'Share of requests replayed in the background, never shown to users')}
        </Section><Section title="Cache" help="Repeated questions are answered from this team's earlier answers.">
        <label className="check wide"><input type="checkbox" checked={f.cache} onChange={(e) => setF({ ...f, cache: e.target.checked })} />Answer from the cache when it is safe</label>
        <label>Similarity needed<input type="number" min={0.7} max={1} step={0.01} required {...field('threshold')} /><small>Higher is stricter</small></label>
        <label>Lifetime (seconds)<input type="number" min={10} required {...field('ttl')} /></label>
        </Section>
        <Problem error={save.error} />
        {canEdit && <div className="row" style={{ paddingTop: 20 }}><button className="primary">Save settings</button>{save.isSuccess && <span role="status" className="muted">Saved</span>}</div>}
      </fieldset></form>
    </Panel>
  )
}

function Keys({ team }: { team: any }) {
  const canEdit = useCanEdit()
  const [name, setName] = useState('')
  const [fresh, setFresh] = useState('')
  const create = useSend((k) => { setFresh(k.api_key); setName('') })
  const revoke = useSend()
  return (
    <Panel title="API keys" aside={canEdit && <form className="inline" onSubmit={(e) => { e.preventDefault(); create.mutate(['POST', `/api/teams/${team.id}/keys`, { name }]) }}>
      <input aria-label="Key name" placeholder="Key name, e.g. production" required style={{ width: 210 }} value={name} onChange={(e) => setName(e.target.value)} /><button>Create key</button>
    </form>}>
      <div className="stack">
        <Problem error={create.error ?? revoke.error} />
        {fresh && <div className="note good row between" role="status"><span>Copy this key now, it is not shown again: <code>{fresh}</code></span><button onClick={() => navigator.clipboard.writeText(fresh)}>Copy</button></div>}
        <Table rows={team.keys as any[]} rowKey={(k) => k.id} empty="No keys yet. This team cannot call the gateway until it has one." columns={[
          { head: 'Name', cell: (k) => <span className="name">{k.name}</span> },
          { head: 'Key', cell: (k) => <code>{k.prefix}…</code> },
          { head: 'Created', cell: (k) => when(k.created_at) },
          { head: 'Status', cell: (k) => (k.revoked_at ? <Tag>revoked</Tag> : <Tag tone="good">active</Tag>) },
          { head: '', num: true, cell: (k) => canEdit && !k.revoked_at && <button onClick={() => confirm(`Revoke "${k.name}"? Apps using it stop working at once.`) && revoke.mutate(['DELETE', `/api/keys/${k.id}`])}>Revoke</button> },
        ]} />
      </div>
    </Panel>
  )
}
