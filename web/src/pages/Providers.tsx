import { count, useGet, when } from '../api.ts'
import { Loaded, Page, Panel, Table } from '../ui.tsx'

const STATE = { closed: ['var(--s1)', 'Taking traffic'], 'half-open': ['var(--s2)', 'Testing one request'], open: ['var(--accent)', 'Skipped'] } as const
const Circuit = ({ c }: { c: { state: keyof typeof STATE; at?: number } }) => <span className="lamp" style={{ '--c': STATE[c.state][0] } as React.CSSProperties}>{STATE[c.state][1]}{c.at && <span className="muted small">since {when(new Date(c.at).toISOString())}</span>}</span>

export const Providers = () => (
  <Page title="Providers" about="Each model has its own circuit breaker. It opens after 5 failures in a row, or when half of the calls in 30 seconds fail, and tests again after 15 seconds.">
    <Loaded query={useGet('/api/providers', 3000)}>{({ providers, chaos, models, queue }) => <>
      {!providers.length && <Panel><Table rows={[]} rowKey={String} columns={[]} empty="No provider is configured. Add an API key to the environment." /></Panel>}
      {providers.map((p: any) => <Panel key={p.name} title={p.name[0].toUpperCase() + p.name.slice(1)} aside="Prices in USD per 1M tokens">
        <Table rows={(models as any[]).filter((m) => m.provider === p.name)} rowKey={(m) => m.id} empty="No models." columns={[
          { head: 'Model', cell: (m) => <code style={{ display: 'inline-block', minWidth: '24ch' }}>{m.id.slice(p.name.length + 1)}</code> }, { head: 'Circuit', cell: (m) => <Circuit c={m.circuit} /> },
          { head: 'Input', num: true, cell: (m) => `$${m.price.in.toFixed(2)}` }, { head: 'Output', num: true, cell: (m) => `$${m.price.out.toFixed(2)}` },
          { head: 'Quality rank', num: true, cell: (m) => m.quality }, { head: 'Context', num: true, cell: (m) => count(m.context) },
        ]} />
      </Panel>)}
      {chaos.length > 0 && <Panel title="Chaos tests" aside="Injected failures only affect the team that sent them">
        <Table rows={chaos as any[]} rowKey={(c) => c.team_id + c.provider} empty="" columns={[
          { head: 'Provider', cell: (c) => <span className="name">{c.provider}</span> }, { head: 'Team', cell: (c) => <code>{c.team_id.slice(0, 8)}</code> }, { head: 'Circuit', cell: (c) => <Circuit c={c} /> },
        ]} />
      </Panel>}
      <p className="muted">Waiting in the queue: {count(queue.traces)} traces, {count(queue.shadow)} shadow requests.</p>
    </>}</Loaded>
  </Page>
)
