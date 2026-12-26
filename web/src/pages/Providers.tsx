import { count, useGet, when } from '../api.ts'
import { Loaded, Page, Panel, Table, Tag } from '../ui.tsx'

const TONE = { closed: 'good', 'half-open': 'warn', open: 'bad' } as const
const TEXT = { closed: 'closed, traffic flows', 'half-open': 'half-open, testing', open: 'open, traffic skips it' }
const Circuit = ({ c }: { c: { state: keyof typeof TONE; at?: number } }) => <><Tag tone={TONE[c.state]}>{TEXT[c.state]}</Tag> {c.at && <span className="muted small">since {when(new Date(c.at).toISOString())}</span>}</>

export const Providers = () => (
  <Page title="Providers">
    <Loaded query={useGet('/api/providers', 3000)}>{({ providers, chaos, models, queue }) => <>
      <Panel title="Circuit breakers" aside="Opens after 5 failures in a row, or when half of the calls in 30 s fail. Tests again after 15 s.">
        <Table rows={providers as any[]} rowKey={(p) => p.name} empty="No provider is configured. Add an API key to the environment." columns={[
          { head: 'Provider', cell: (p) => p.name }, { head: 'Circuit', cell: (p) => <Circuit c={p.circuit} /> },
        ]} />
      </Panel>
      {chaos.length > 0 && <Panel title="Chaos tests" aside="Injected failures only affect the team that sent them">
        <Table rows={chaos as any[]} rowKey={(c) => c.team_id + c.provider} empty="" columns={[
          { head: 'Provider', cell: (c) => c.provider }, { head: 'Team', cell: (c) => <code>{c.team_id.slice(0, 8)}</code> }, { head: 'Circuit', cell: (c) => <Circuit c={c} /> },
        ]} />
      </Panel>}
      <Panel title="Models" aside="Prices in USD per 1M tokens">
        <Table rows={models as any[]} rowKey={(m) => m.id} empty="No models." columns={[
          { head: 'Model', cell: (m) => <code>{m.id}</code> }, { head: 'Input', num: true, cell: (m) => `$${m.price.in}` }, { head: 'Output', num: true, cell: (m) => `$${m.price.out}` },
          { head: 'Quality rank', num: true, cell: (m) => m.quality }, { head: 'Context', num: true, cell: (m) => count(m.context) },
        ]} />
      </Panel>
      <p className="muted small">Waiting in queue: {count(queue.traces)} traces, {count(queue.shadow)} shadow requests.</p>
    </>}</Loaded>
  </Page>
)
