import { useState } from 'react'
import { count, ms, percent, rupees, useGet } from '../api.ts'
import { Loaded, Page, Panel, Pick, Table } from '../ui.tsx'

export function Experiments() {
  const [hours, setHours] = useState(168)
  return (
    <Page title="Experiments" about="Try a model on real traffic before you switch to it." actions={<Pick label="Time range" value={hours} onChange={setHours} options={[[24, '24 hours'], [168, '7 days'], [720, '30 days']]} />}>
      <Loaded query={useGet(`/api/experiments?hours=${hours}`, 10_000)}>{({ ab, shadow }) => <>
        <Panel title="A/B routing" aside="B is the challenger. Feedback comes from POST /v1/feedback.">
          <Table rows={ab as any[]} rowKey={(r) => r.team + r.variant} empty="No A/B traffic. Choose a challenger in a team's settings." columns={[
            { head: 'Team', cell: (r) => <span className="name">{r.team}</span> }, { head: 'Variant', cell: (r) => (r.variant === 'B' ? <>B <code>{r.challenger}</code></> : 'A, usual routing') },
            { head: 'Requests', num: true, cell: (r) => count(r.requests) }, { head: 'p50', num: true, cell: (r) => ms(r.p50_ms) }, { head: 'p95', num: true, cell: (r) => ms(r.p95_ms) },
            { head: 'Cost each', num: true, cell: (r) => rupees(r.avg_cost_inr) }, { head: 'Errors', num: true, cell: (r) => percent(r.errors, r.requests) },
            { head: 'Feedback', num: true, cell: (r) => (r.feedback_count ? `${percent(r.feedback, 1)} of ${r.feedback_count}` : '–') },
          ]} />
        </Panel>
        <Panel title="Shadow traffic" aside="Similarity compares the meaning of both answers. 100% means the same.">
          <Table rows={shadow as any[]} rowKey={(r) => r.team + r.primary_model + r.candidate_model} empty="No shadow traffic. Choose a shadow model in a team's settings." columns={[
            { head: 'Team', cell: (r) => <span className="name">{r.team}</span> }, { head: 'Live model', cell: (r) => <code>{r.primary_model}</code> }, { head: 'Candidate', cell: (r) => <code>{r.candidate_model}</code> },
            { head: 'Compared', num: true, cell: (r) => count(r.compared) }, { head: 'Similarity', num: true, cell: (r) => (r.similarity === null ? '–' : percent(r.similarity, 1)) },
            { head: 'p50 live', num: true, cell: (r) => ms(r.primary_p50_ms) }, { head: 'p50 candidate', num: true, cell: (r) => ms(r.candidate_p50_ms) },
            { head: 'Cost live', num: true, cell: (r) => rupees(r.primary_cost_inr) }, { head: 'Cost candidate', num: true, cell: (r) => rupees(r.candidate_cost_inr) }, { head: 'Failed', num: true, cell: (r) => r.errors },
          ]} />
        </Panel>
      </>}</Loaded>
    </Page>
  )
}
