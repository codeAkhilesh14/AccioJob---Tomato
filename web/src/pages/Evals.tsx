import { useState } from 'react'
import { useLocation } from 'wouter'
import { count, ms, percent, rupees, useCanEdit, useGet, useSend, when } from '../api.ts'
import { Loaded, Meter, Page, Panel, Problem, Table, Tag } from '../ui.tsx'

const Status = ({ s }: { s: string }) => <Tag tone={s === 'done' ? 'good' : s === 'failed' ? 'bad' : 'warn'}>{s}</Tag>

export function Evals() {
  const [, go] = useLocation()
  const canEdit = useCanEdit()
  return (
    <Page title="Evals" about="Run two prompt versions on several models and compare accuracy, speed and cost.">
      {canEdit && <><NewRun /><NewDataset /></>}
      <Panel title="Runs"><Loaded query={useGet<any[]>('/api/evals', 3000)}>{(runs) => (
        <Table rows={runs} rowKey={(r) => r.id} onRow={(r) => go(`/evals/${r.id}`)} empty="No runs yet. Pick a prompt and a dataset above." columns={[
          { head: 'Prompt', cell: (r) => <span className="name">{r.prompt}</span> }, { head: 'Versions', cell: (r) => r.versions.map((v: number) => `v${v}`).join(', ') },
          { head: 'Models', cell: (r) => r.models.join(', ') }, { head: 'Dataset', cell: (r) => r.dataset },
          { head: 'Status', cell: (r) => <><Status s={r.status} /> {r.status === 'running' && `${r.done}/${r.total}`}</> }, { head: 'Started', cell: (r) => when(r.created_at) },
        ]} />
      )}</Loaded></Panel>
    </Page>
  )
}

const toggle = <T,>(list: T[], x: T) => (list.includes(x) ? list.filter((y) => y !== x) : [...list, x])

function NewRun() {
  const [, go] = useLocation()
  const prompts = useGet<any[]>('/api/prompts').data ?? []
  const datasets = useGet<any[]>('/api/datasets').data ?? []
  const models: any[] = useGet('/api/providers').data?.models ?? []
  const [f, setF] = useState({ prompt_id: '', dataset_id: '', versions: [] as number[], models: [] as string[] })
  const run = useSend((r) => go(`/evals/${r.id}`))
  const prompt = prompts.find((p) => p.id === f.prompt_id)
  const matching = datasets.filter((d) => d.team_id === prompt?.team_id)
  const choose = (id: string) => {
    const p = prompts.find((x) => x.id === id)
    setF({ ...f, prompt_id: id, dataset_id: datasets.find((d) => d.team_id === p?.team_id)?.id ?? '', versions: p ? [...new Set([p.live_version, p.latest])].sort() : [] })
  }
  return (
    <Panel title="Compare versions"><form className="form" onSubmit={(e) => { e.preventDefault(); run.mutate(['POST', '/api/evals', f]) }}>
      <label>Prompt<select required value={f.prompt_id} onChange={(e) => choose(e.target.value)}><option value="">Choose…</option>{prompts.map((p) => <option key={p.id} value={p.id}>{p.team} / {p.name}</option>)}</select></label>
      <label>Dataset<select required disabled={!prompt} value={f.dataset_id} onChange={(e) => setF({ ...f, dataset_id: e.target.value })}><option value="">{prompt && !matching.length ? 'This team has no dataset' : 'Choose…'}</option>{matching.map((d) => <option key={d.id} value={d.id}>{d.name} ({d.items.length})</option>)}</select></label>
      {prompt && <div className="wide checks" role="group" aria-label="Versions"><p>Versions</p>{Array.from({ length: prompt.latest }, (_, i) => i + 1).map((v) => <label key={v} className="check"><input type="checkbox" checked={f.versions.includes(v)} onChange={() => setF({ ...f, versions: toggle(f.versions, v).sort() })} />v{v}</label>)}</div>}
      <div className="wide checks" role="group" aria-label="Models"><p>Models</p>{models.map((m) => <label key={m.id} className="check"><input type="checkbox" checked={f.models.includes(m.id)} onChange={() => setF({ ...f, models: toggle(f.models, m.id) })} /><code>{m.id}</code></label>)}</div>
      <Problem error={run.error} />
      <div><button className="primary" disabled={!f.dataset_id || !f.versions.length || !f.models.length || run.isPending}>Run eval</button></div>
    </form></Panel>
  )
}

function NewDataset() {
  const teams = useGet<any[]>('/api/teams').data?.filter((t) => !t.is_eval) ?? []
  const [f, setF] = useState({ team_id: '', name: '', scorer: 'exact', items: '' })
  const [bad, setBad] = useState<Error | null>(null)
  const save = useSend(() => setF({ ...f, name: '', items: '' }))
  const submit = () => {
    try {
      setBad(null)
      save.mutate(['POST', '/api/datasets', { ...f, items: f.items.trim().split('\n').map((l) => JSON.parse(l)) }])
    } catch { setBad(new Error('Each line must be one JSON object with "variables" and "expected".')) }
  }
  return (
    <details className="panel"><summary><strong>Add a dataset</strong></summary><form className="form" style={{ marginTop: 14 }} onSubmit={(e) => { e.preventDefault(); submit() }}>
      <label>Team<select required value={f.team_id} onChange={(e) => setF({ ...f, team_id: e.target.value })}><option value="">Choose…</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
      <label>Name<input required minLength={2} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
      <label>Scoring<select value={f.scorer} onChange={(e) => setF({ ...f, scorer: e.target.value })}><option value="exact">Exact match</option><option value="contains">Contains the answer</option><option value="json">JSON fields match</option><option value="judge">Judged by a model</option></select></label>
      <label className="wide">Examples, one JSON object per line<textarea required placeholder={'{"variables": {"message": "Order is late"}, "expected": "late_delivery"}'} value={f.items} onChange={(e) => setF({ ...f, items: e.target.value })} /></label>
      <Problem error={bad ?? save.error} /><div className="row"><button>Save dataset</button>{save.isSuccess && <span role="status" className="muted">Saved</span>}</div>
    </form></details>
  )
}

export function EvalRun({ id }: { id: string }) {
  const canEdit = useCanEdit()
  const live = useGet('/api/evals').data?.find((r: any) => r.id === id)?.status
  const query = useGet(`/api/evals/${id}`, 2000)
  const promote = useSend()
  return <Loaded query={query}>{(run) => {
    const best = [...run.summary].filter((s: any) => s.accuracy !== null).sort((a: any, b: any) => b.accuracy - a.accuracy || a.cost_inr - b.cost_inr)[0]
    const total = run.versions.length * run.models.length * run.items.length
    return (
      <Page title={`${run.prompt} compared`} back={['/evals', 'All evals']} actions={<><Status s={run.status ?? live} />{run.status !== 'done' && <span className="muted">{run.results.length} of {total}</span>}</>}>
        <Problem error={run.error ? new Error(run.error) : promote.error} />
        {run.status === 'done' && best && <div className="note row between"><span><strong>Version {best.version} on {best.model}</strong> did best: {percent(best.accuracy, 1)} correct for {rupees(best.cost_inr)}.</span>
          {best.version === run.live_version ? <Tag tone="good">already live</Tag> : canEdit && <button className="primary" disabled={promote.isPending} onClick={() => promote.mutate(['POST', `/api/prompts/${run.prompt_id}/promote`, { version: best.version }])}>Promote version {best.version}</button>}</div>}
        <Panel title="Comparison" aside={`${run.dataset}, ${run.items.length} examples, scored by ${run.scorer}`}>
          <Table rows={run.summary as any[]} rowKey={(s) => s.version + s.model} empty="Waiting for the first answers…" columns={[
            { head: 'Version', cell: (s) => <>v{s.version} {s === best && run.status === 'done' && <Tag tone="good">best</Tag>}</> }, { head: 'Model', cell: (s) => <code>{s.model}</code> },
            { head: 'Accuracy', cell: (s) => (s.accuracy === null ? '–' : <><strong>{percent(s.accuracy, 1)}</strong><Meter value={s.accuracy} max={1} /></>) }, { head: 'p50', num: true, cell: (s) => ms(s.p50_ms) }, { head: 'p95', num: true, cell: (s) => ms(s.p95_ms) },
            { head: 'Cost', num: true, cell: (s) => rupees(s.cost_inr) }, { head: 'Tokens', num: true, cell: (s) => count(s.tokens) }, { head: 'Failed calls', num: true, cell: (s) => s.errors },
          ]} />
        </Panel>
        <Panel title="Answers">
          <Table rows={run.items.map((item: any, i: number) => ({ ...item, i }))} rowKey={(r: any) => String(r.i)} empty="" columns={[
            { head: 'Input', cell: (r: any) => Object.values(r.variables).join(' / ') }, { head: 'Expected', cell: (r: any) => (typeof r.expected === 'string' ? r.expected : JSON.stringify(r.expected)) },
            ...run.summary.map((s: any) => ({ head: `v${s.version} ${s.model.split('/').at(-1)}`, cell: (r: any) => {
              const x = run.results.find((y: any) => y.item === r.i && y.version === s.version && y.model === s.model)
              return x && (x.error ? <Tag tone="warn">{x.error.slice(0, 40)}</Tag> : <><Tag tone={x.score >= 0.5 ? 'good' : 'bad'}>{x.score >= 0.5 ? 'right' : 'wrong'}</Tag> <span className="small">{x.output.slice(0, 80)}</span></>)
            } })),
          ]} />
        </Panel>
      </Page>
    )
  }}</Loaded>
}
