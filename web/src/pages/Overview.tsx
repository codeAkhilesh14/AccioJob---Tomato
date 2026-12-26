import { useState } from 'react'
import { useLocation } from 'wouter'
import { count, ms, percent, rupees, useGet } from '../api.ts'
import { LineChart, Loaded, Page, Panel, Pick, Table } from '../ui.tsx'

export function Overview() {
  const [hours, setHours] = useState(24)
  const [, go] = useLocation()
  const query = useGet(`/api/overview?hours=${hours}`, 10_000)
  return (
    <Page title="Overview" actions={<Pick label="Time range" value={hours} onChange={setHours} options={[[1, '1 hour'], [24, '24 hours'], [168, '7 days'], [720, '30 days']]} />}>
      <Loaded query={query}>{({ totals: t, teams, models, series }) => {
        const most = Math.max(...teams.map((x: any) => x.cost_inr), 0)
        return <>
          <dl className="stats">
            <Stat name="Requests" value={count(t.requests)} note={`${count(t.rejected)} refused by policy or limits`} />
            <Stat name="Error rate" value={percent(t.errors, t.requests)} note={`${count(t.fallbacks)} saved by fallback`} />
            <Stat name="Latency p50" value={ms(t.p50_ms)} note={`p95 ${ms(t.p95_ms)}`} />
            <Stat name="Gateway overhead p95" value={ms(t.overhead_p95_ms)} note="provider time excluded" />
            <Stat name="Spend" value={rupees(t.cost_inr)} note={`${count(t.tokens)} tokens`} />
            <Stat name="Cache hit rate" value={percent(t.cache_hits, t.cache_eligible)} note={`${count(t.cache_hits)} of ${count(t.cache_eligible)} cacheable`} />
          </dl>
          <div className="cols">
            <Panel title="Latency"><LineChart points={series} format={ms} lines={[{ key: 'p50_ms', name: 'p50', color: 'var(--s1)' }, { key: 'p95_ms', name: 'p95', color: 'var(--s2)' }]} /></Panel>
            <Panel title="Requests"><LineChart points={series} format={(n) => count(Math.round(n * 10) / 10)} lines={[{ key: 'requests', name: 'all requests', color: 'var(--s1)' }, { key: 'errors', name: 'errors', color: 'var(--s2)' }]} /></Panel>
          </div>
          <Panel title="Spend by team" aside={`Topic classifier, paid by the platform: ${rupees(t.guardrail_cost_inr)}`}>
            <Table rows={teams} rowKey={(r: any) => r.id} onRow={(r) => go(`/teams/${r.id}`)} empty="No requests in this period. Create a team key and send the first one." columns={[
              { head: 'Team', cell: (r) => <>{r.team}<div className="bar" style={{ width: `${most ? (r.cost_inr / most) * 100 : 0}%` }} /></> },
              { head: 'Spend', num: true, cell: (r) => rupees(r.cost_inr) },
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

const Stat = ({ name, value, note }: { name: string; value: string; note: string }) => <div><dt>{name}</dt><dd>{value}<small>{note}</small></dd></div>
