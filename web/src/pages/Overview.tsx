import { useState } from 'react'
import { useLocation } from 'wouter'
import { count, ms, percent, rupees, useGet } from '../api.ts'
import { Flow, LineChart, type Stop } from '../charts.tsx'
import { Loaded, Meter, Page, Panel, Pick, Table } from '../ui.tsx'

const RANGES: [number, string][] = [[1, '1 hour'], [24, '24 hours'], [168, '7 days'], [720, '30 days']]
const short = (model: string) => model.split('/').at(-1)!

/** Keeps the largest few and folds the rest into one stop. */
const top = (stops: Stop[], rest: string, max = 5) => {
  const sorted = [...stops].sort((a, b) => b.n - a.n)
  return sorted.length <= max ? sorted : [...sorted.slice(0, max - 1), { name: rest, n: sorted.slice(max - 1).reduce((n, s) => n + s.n, 0) }]
}

export function Overview() {
  const [hours, setHours] = useState(24)
  const [, go] = useLocation()
  const query = useGet(`/api/overview?hours=${hours}`, 10_000)
  return (
    <Page title="Overview" actions={<Pick label="Time range" value={hours} onChange={setHours} options={RANGES} />}>
      <Loaded query={query}>{({ totals: t, teams, models, series }) => {
        const most = Math.max(...teams.map((x: any) => x.cost_inr), 0)
        const sum = (list: any[], key: string) => list.reduce((n, x) => n + x[key], 0)
        const all = sum(teams, 'requests')
        const cached = sum(teams, 'cache_hits')
        const stopped = Math.max(0, all - cached - sum(models, 'requests'))
        const answered = [
          ...top(models.map((m: any) => ({ name: short(m.model), n: m.requests })), 'other models'),
          ...(cached ? [{ name: 'cache', n: cached, color: '#4a90e8' }] : []), ...(stopped ? [{ name: 'refused or failed', n: stopped, color: '#e0612f' }] : []),
        ]
        return <>
          <section className="hero">
            <p className="headline">{!t.requests ? 'No requests in this period' : t.errors ? `${count(t.requests)} requests, ${percent(t.errors, t.requests)} failed` : `${count(t.requests)} requests, none failed`}</p>
            <p>{all ? 'Which teams sent them, and what answered. Evals are included in the map.' : 'Create a team key and send the first one. It will show up here within seconds.'}</p>
            {all > 0 && <Flow from={top(teams.map((x: any) => ({ name: x.team, n: x.requests })), 'other teams')} to={answered} />}
            <dl className="facts" style={all ? undefined : { marginTop: 22 }}>
              <Fact name="Latency p50" value={ms(t.p50_ms)} note={`p95 ${ms(t.p95_ms)}`} />
              <Fact name="Gateway overhead p95" value={ms(t.overhead_p95_ms)} note="provider time excluded" />
              <Fact name="Spend" value={rupees(t.cost_inr)} note={`${count(t.tokens)} tokens`} />
              <Fact name="Cache hit rate" value={percent(t.cache_hits, t.cache_eligible)} note={`${count(t.cache_hits)} of ${count(t.cache_eligible)} cacheable`} />
              <Fact name="Saved by fallback" value={count(t.fallbacks)} note={`${count(t.rejected)} refused by policy or limits`} />
            </dl>
          </section>
          <div className="cols">
            <Panel title="Latency"><LineChart points={series} format={ms} lines={[{ key: 'p50_ms', name: 'p50', color: 'var(--s1)' }, { key: 'p95_ms', name: 'p95', color: 'var(--s2)' }]} /></Panel>
            <Panel title="Requests"><LineChart points={series} format={(n) => count(Math.round(n * 10) / 10)} lines={[{ key: 'requests', name: 'all requests', color: 'var(--s1)' }, { key: 'errors', name: 'errors', color: 'var(--s2)' }]} /></Panel>
          </div>
          <Panel title="Spend by team" aside={`Topic classifier, paid by the platform: ${rupees(t.guardrail_cost_inr)}`}>
            <Table rows={teams} rowKey={(r: any) => r.id} onRow={(r) => go(`/teams/${r.id}`)} empty="No requests in this period. Create a team key and send the first one." columns={[
              { head: 'Team', cell: (r) => <><span className="name">{r.team}</span><Meter value={r.cost_inr} max={most} /></> },
              { head: 'Spend', num: true, cell: (r) => <strong>{rupees(r.cost_inr)}</strong> },
              { head: 'Tokens', num: true, cell: (r) => count(r.tokens) },
              { head: 'Requests', num: true, cell: (r) => count(r.requests) },
              { head: 'Errors', num: true, cell: (r) => percent(r.errors, r.requests) },
              { head: 'p50', num: true, cell: (r) => ms(r.p50_ms) },
              { head: 'p95', num: true, cell: (r) => ms(r.p95_ms) },
              { head: 'Cache hits', num: true, cell: (r) => percent(r.cache_hits, r.cache_eligible) },
            ]} />
          </Panel>
          <Panel title="Models">
            <Table rows={models} rowKey={(r: any) => r.model} empty="No model was called in this period." columns={[
              { head: 'Model', cell: (r) => <code>{r.model}</code> },
              { head: 'Requests', num: true, cell: (r) => count(r.requests) },
              { head: 'Spend', num: true, cell: (r) => rupees(r.cost_inr) },
              { head: 'p50', num: true, cell: (r) => ms(r.p50_ms) },
              { head: 'p95', num: true, cell: (r) => ms(r.p95_ms) },
            ]} />
          </Panel>
        </>
      }}</Loaded>
    </Page>
  )
}

const Fact = ({ name, value, note }: { name: string; value: string; note: string }) => <div><dt>{name}</dt><dd>{value}<small>{note}</small></dd></div>
