import { useState } from 'react'
import { Link, useLocation } from 'wouter'
import { useCanEdit, useGet, useSend, when } from '../api.ts'
import { Loaded, Marked, Page, Panel, Problem, Table, Tag } from '../ui.tsx'

export function Prompts() {
  const [, go] = useLocation()
  const canEdit = useCanEdit()
  const teams = useGet<any[]>('/api/teams').data?.filter((t) => !t.is_eval) ?? []
  const [f, setF] = useState({ team_id: '', name: '', template: '' })
  const create = useSend((p) => go(`/prompts/${p.id}`))
  return (
    <Page title="Prompts" about="Versions never change. Promoting one makes it live without a deploy.">
      <Panel><Loaded query={useGet<any[]>('/api/prompts')}>{(prompts) => (
        <Table rows={prompts} rowKey={(p) => p.id} onRow={(p) => go(`/prompts/${p.id}`)} empty="No prompts yet." columns={[
          { head: 'Prompt', cell: (p) => <span className="name">{p.name}</span> }, { head: 'Team', cell: (p) => p.team },
          { head: 'Live', cell: (p) => <Tag tone="good">v{p.live_version}</Tag> }, { head: 'Latest', cell: (p) => `v${p.latest}` },
        ]} />
      )}</Loaded></Panel>
      {canEdit && <Panel title="New prompt">
        <form className="form" onSubmit={(e) => { e.preventDefault(); create.mutate(['POST', '/api/prompts', f]) }}>
          <label>Team<select required value={f.team_id} onChange={(e) => setF({ ...f, team_id: e.target.value })}><option value="">Choose…</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <label>Name<input required pattern="[a-z0-9\-]{2,60}" title="Lowercase letters, digits and dashes" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="wide">Template<textarea required value={f.template} onChange={(e) => setF({ ...f, template: e.target.value })} /><small>Write variables as {'{{name}}'}</small></label>
          <Problem error={create.error} /><div><button className="primary">Create prompt</button></div>
        </form>
      </Panel>}
    </Page>
  )
}

export function Prompt({ id }: { id: string }) {
  const canEdit = useCanEdit()
  const query = useGet(`/api/prompts/${id}`)
  const send = useSend()
  const [draft, setDraft] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const add = useSend(() => { setDraft(null); setNote('') })
  return <Loaded query={query}>{(p) => (
    <Page title={p.name} back={['/prompts', 'All prompts']} actions={<Link className="btn" href="/evals">Compare versions</Link>}
      about={<>Team {p.team}. Call it with <code>{`"prompt": {"id": "${p.name}", "variables": {…}}`}</code>. Requests use the live version unless they name one.</>}>
      <Problem error={send.error} />
      {canEdit && (draft === null ? <div><button className="primary" onClick={() => setDraft(p.versions[0].template)}>Write version {p.versions[0].version + 1}</button></div> : (
        <Panel title={`Version ${p.versions[0].version + 1}`}><form className="form" onSubmit={(e) => { e.preventDefault(); add.mutate(['POST', `/api/prompts/${id}/versions`, { template: draft, note }]) }}>
          <label className="wide">Template<textarea required style={{ minHeight: 240 }} value={draft} onChange={(e) => setDraft(e.target.value)} /></label>
          <label className="wide">What changed<input value={note} onChange={(e) => setNote(e.target.value)} /></label>
          <Problem error={add.error} /><div className="row wide"><button className="primary">Save version</button><button type="button" onClick={() => setDraft(null)}>Discard</button><span className="muted small">Saving does not make it live.</span></div>
        </form></Panel>
      ))}
      {p.versions.map((v: any) => (
        <Panel key={v.version} title={<>Version {v.version} {v.version === p.live_version && <Tag tone="good">live</Tag>}</>} aside={`${v.note ? `${v.note}. ` : ''}${v.created_by}, ${when(v.created_at)}`}>
          <div className="stack"><pre><Marked text={v.template} /></pre>
            {canEdit && v.version !== p.live_version && <div><button disabled={send.isPending} onClick={() => send.mutate(['POST', `/api/prompts/${id}/promote`, { version: v.version }])}>{v.version > p.live_version ? 'Promote' : 'Roll back to'} version {v.version}</button></div>}</div>
        </Panel>
      ))}
      {p.history.length > 0 && <Panel title="Promotion history"><Table rows={p.history as any[]} rowKey={(h) => h.at} empty="" columns={[
        { head: 'When', cell: (h) => when(h.at) }, { head: 'Who', cell: (h) => h.actor }, { head: 'Change', cell: (h) => `v${h.detail.from} to v${h.detail.to}` },
      ]} /></Panel>}
    </Page>
  )}</Loaded>
}
