/** What the gateway puts on the queue and the worker stores. Field names match table columns. */
export interface Trace {
  id: string
  ts: string
  kind: 'chat' | 'eval' | 'guardrail'
  team_id: string | null
  key_id: string | null
  group_id: string | null
  requested_model: string
  route: string | null
  strategy: string | null
  provider: string | null
  model: string | null
  prompt_name: string | null
  prompt_version: number | null
  variant: string | null
  stream: boolean
  status: number
  error: string | null
  tokens_in: number
  tokens_out: number
  usage_estimated: boolean
  cost_inr: number
  latency_ms: number
  ttft_ms: number | null
  overhead_ms: number
  cache: 'hit' | 'miss' | 'bypass'
  cache_similarity: number | null
  fallback: boolean
  repaired: boolean
  attempts: unknown[]
  pii: Record<string, number>
  request: unknown
  response: unknown
}

export type QueueItem =
  | { type: 'trace'; trace: Trace }
  | { type: 'feedback'; id: string; team_id: string; score: number }

export interface ShadowJob {
  trace_id: string
  team_id: string
  candidate: string
  body: Record<string, unknown>
  primary: { model: string; output: string; latency_ms: number; cost_inr: number }
}
