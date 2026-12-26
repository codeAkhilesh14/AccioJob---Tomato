# Architecture

```mermaid
flowchart LR
  app[Product teams] -->|/v1| gw
  agent[Refund agent] -->|/v1| gw
  subgraph hot[Hot path]
    gw[Gateway]
  end
  gw --> groq[Groq] & gemini[Gemini]
  gw <-->|limits, budgets| redis[(Redis)]
  gw <-->|cache, config on a miss| pg[(Postgres + pgvector)]
  gw -.->|traces, shadow jobs| q[[Redis queue]]
  q -.-> worker[Worker]
  worker -.-> pg
  worker -.->|eval runs| gw
  ui[Admin UI] --> cp[Control plane]
  mcp[MCP clients] --> cp
  cp --> pg
  cp -.->|config changed| redis
```

Dotted lines are never awaited by a caller. Everything is one TypeScript codebase and one Docker image. Each service is a separate process with its own entrypoint, so the gateway scales and fails on its own.

| Service | Job | If it stops |
|---|---|---|
| `src/gateway` | the hot path | LLM calls stop. Run several copies, it holds no state that matters |
| `src/control` | admin API, UI, test hooks, MCP | no config changes. Traffic continues |
| `src/worker` | stores traces, runs evals and shadow calls | traces wait in the queue. Traffic continues |
| `src/agent` | the refund agent, an ordinary API customer | only the agent |

## One request

1. **Authenticate.** The key's SHA-256 is looked up in memory, then in Postgres. If Postgres is down, known teams keep working from memory.
2. **Redact.** Phone, email, Aadhaar, PAN and Hindi names are replaced in messages, tool definitions, schemas and stop words before anything is sent, cached or logged. Values are not put back into the answer.
3. **Plan.** Models that fit the request are sorted by the policy. The first is the choice, the rest are the fallback order.
4. **Admit.** One Lua script checks requests per minute and both budgets, and holds a reservation.
5. **Check topics.** Only for teams with a policy: exact name, remembered verdict, then a small model.
6. **Look in the cache.**
7. **Call providers**, with fallback, and stream the answer.
8. **Settle** the real cost, then queue the trace.

**The hot path ends** when the last byte is written and the spend is settled. The trace, the cache write and shadow traffic all come after. If the queue is down, the trace is dropped and counted in the logs; the request is not affected.

## Decisions

### Fallback

| Failure | Response |
|---|---|
| 5xx, network error | one retry after a jittered 100 to 200 ms, then another provider |
| timeout, rejected credentials | another provider at once |
| 429 | that model rests for `Retry-After`, the next model takes over |
| other 4xx | one more provider, because some rejections are provider quirks. If it agrees, the caller gets the error |

A stream can fall back until its first useful chunk, because nothing has been sent to the client before that. After it, a failure ends the stream with an error event: joining two models' half answers would be worse.

### Circuit breaker

One circuit per model, in [breaker.ts](src/gateway/breaker.ts). It was per provider until a real test in which one overloaded Gemini model would have blocked two healthy ones.

- **Closed** is normal. It **opens** after 5 failures in a row, which is a hard outage. It also opens when at least 5 of the last 30 seconds' calls failed and they are at least half of all calls, which is a flaky provider. A few scattered errors on heavy traffic do neither.
- **Open** skips the provider for 15 seconds, so a dead provider costs no waiting.
- **Half-open** lets one probe through. Success closes the circuit, failure opens it again. A probe that never reports back stops blocking after 30 seconds.

429s do not count, since a rate limit is not an outage. Failures injected by the chaos header use a circuit of their own per team. The breaker is really exercised, but one team's test cannot cut off everyone else.

State is per gateway process. Each copy learns separately, and no request waits on a shared store.

### Stopping wrong cache answers

Similarity alone is not safe. With our model, "cancel **after** dispatch" and "cancel **before** dispatch" score 0.98. A hit needs all of these:

1. Same team, and exactly the same system prompt, history, model name and parameters. Only the last user message is compared by meaning.
2. Similarity above the team's threshold, 0.88 by default.
3. The words that differ must be harmless ([cache-guard.ts](src/gateway/cache-guard.ts)): same numbers, same negation and bounding words, same direction in "from A to B". A swapped word must be a synonym, and an added detail must barely move the meaning.

Never cached: tool calls, messages with redacted data (two people's messages would look the same), and questions about "today", "my order" and the like. The tests hold 21 pairs that must never match, some in Hindi.

This gives up some hits. A miss costs a fraction of a rupee, a wrong answer costs a customer.

The embedding model runs inside the gateway, so the cache does not depend on a provider that may be the one that is down. It needs about 10 ms of CPU. When more than 10 requests are in flight a lookup gets 20 ms, and with 4 lookups running new requests skip the cache.

### Budgets

Requests in flight hold an estimate, so 50 parallel calls cannot all pass a nearly empty budget. A request is admitted while `spent + held < budget`, so a team can overshoot by about one request. Afterwards the estimate is replaced by the provider's own token count. If a client hangs up mid-stream there is no count, so tokens are estimated and the trace says so.

Months follow Indian time. If Redis loses its data, spend is rebuilt from the traces. **If Redis is unreachable, requests pass without limits**, about 0.7 seconds slower each. We chose availability, because the outage that started this project cost three hours of customer support.

### Queue on Redis lists

A consumer moves a batch to its own list in one step and deletes it after the insert. If it dies, its heartbeat expires and another consumer takes the batch back. Trace ids are unique, so a repeat changes nothing. Kafka would be more to operate for a volume Redis handles easily.

### Refund agent

The model picks tools, never amounts. `issue_refund` runs the policy again in code, refunds above ₹1000 go to a human, and a unique constraint stops double payment. A prompt injection can at most ask for a refund the policy already allows. If the model announces a refund it never issued, which a real model did in testing, the agent drops that reply, reminds the model once, and otherwise tells the customer that no money was sent. Tools also refuse an order ID that the customer did not write, because a real model once used the example ID from its prompt.

## Data model

| Table | Holds |
|---|---|
| `teams`, `api_keys` | policy, budgets, topics and cache settings; key hashes only |
| `prompts`, `prompt_versions` | versions never change. `prompts.live_version` is the pointer that promotion moves |
| `datasets`, `eval_runs`, `eval_results` | a run is versions × models × examples |
| `traces` | one row per request, with every provider attempt |
| `semantic_cache` | 384-dimension vectors. The unique index on team and context narrows to few rows, so distances are exact and no vector index is needed |
| `shadow_results`, `audit_log`, `users` | |
| `shop.*` | the agent's mock orders. Delivery times are stored as "hours ago" so the demo does not go stale |

Config changes are announced on Redis pub/sub and gateways drop their cached copy. A 30 second expiry covers a missed message.

## What breaks first at 10x

1. **Provider rate limits.** Free-tier limits run out long before our code does. Fix: paid tiers, more keys and providers.
2. **Embedding CPU.** About 100 per second per gateway. The gateway starts skipping cache lookups, so latency holds while the hit rate falls. Fix: more gateway copies, then a separate embedding service.
3. **The trace table.** Dashboard percentiles scan raw rows. Fix: hourly rollups and monthly partitions, then ClickHouse.
4. **Redis**, a single instance. Fix: a replica with failover. Keys are already separated by team.

## Known limits

- Topic checks add one small model call for teams that use them, remembered for a day per text. The platform pays for it, not the team.
- Thinking models can spend all of `max_tokens` before answering, so the gateway adds 1024 tokens of headroom. `max_completion_tokens` is passed on unchanged.
- PII detection uses patterns. It covers the formats above and Hindi names after "मेरा नाम", not names or addresses in general.
- Model prices and quality ranks live in [catalog.ts](src/shared/catalog.ts), checked on 26 December 2026.
- `n` greater than 1 is refused.
