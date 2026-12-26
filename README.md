# Tomato AI Platform

One OpenAI-compatible gateway for all of Tomato's teams. It routes each request to the right model, falls back when a provider fails, caches by meaning, removes personal data, enforces rupee budgets and records a trace of everything. A refund agent runs on top of it as proof.

```bash
curl $SITE/v1/chat/completions -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"model": "auto", "messages": [{"role": "user", "content": "Write a push message for free delivery"}]}'
```

Any OpenAI SDK works: set `base_url` to `$SITE/v1` and use a team key. How it is built and why: [ARCHITECTURE.md](ARCHITECTURE.md).

## Run it

You need Node 24 or later. On your own machine you also need `redis-server`; Postgres is included as [PGlite](https://pglite.dev), so Docker is not required.

```bash
npm install
npm run init-env     # creates .env with random secrets
npm run dev          # admin UI on http://localhost:5173, gateway on http://localhost:4000/v1
```

Add `GROQ_API_KEY` and `GEMINI_API_KEY` to `.env` for real answers. With neither key, a local mock provider pair answers, so everything can still be explored. The mock is refused when `NODE_ENV=production`.

On a server, with Docker:

```bash
npm run init-env     # or copy .env.example and fill it in
docker compose up -d --build --wait
```

For HTTPS set `SITE_ADDRESS` to your domain, `HTTP_BIND=80` and `HTTPS_BIND=443`. If nginx already owns those ports, use [infra/nginx-site.conf.example](infra/nginx-site.conf.example). All settings are explained in [.env.example](.env.example).

### Logins

| Role | Email | Password | Can |
|---|---|---|---|
| Admin | `admin@tomato.local` | `ADMIN_PASSWORD` in `.env` | everything |
| Viewer | `viewer@tomato.local` | `VIEWER_PASSWORD` in `.env` | look at everything, use the refund agent |

## Use it

| Send | To get |
|---|---|
| `"model": "auto"` or any unknown name | the team's default policy |
| `"model": "cheapest"`, `"fastest"` or `"quality"` | that policy for this request |
| `"model": "<route name>"` | a route the team defined, such as `live-chat` |
| `"model": "groq/openai/gpt-oss-20b"` | that model first, others only as fallback |
| `"prompt": {"id": "classify-ticket", "variables": {…}}` | the live version of a registry prompt |
| `"response_format": {"type": "json_schema", …}` | validated JSON, with one repair attempt |
| header `X-Tomato-Chaos: fail-provider=groq` | that provider treated as down for this request |
| header `X-Tomato-Cache: bypass` | a fresh answer |
| `POST /v1/feedback {"id", "score"}` | a quality score on an earlier answer, used in A/B reports |

Responses carry `x-tomato-provider`, `x-tomato-model`, `x-tomato-cache`, `x-tomato-fallback` and `x-tomato-request-id`, the id to look up under Traces.

| Status | `error.code` | Meaning |
|---|---|---|
| 400 | `blocked_topic` | the team blocks this subject |
| 401 | `invalid_api_key`, `missing_api_key` | |
| 422 | `output_schema_mismatch` | output still broke the schema after the repair |
| 429 | `rate_limit_exceeded`, `budget_exceeded` | the first one has `Retry-After` |
| 503 | `providers_unavailable` | every provider failed |

Test hooks, on when `EVAL_HOOKS=true`: `POST /api/eval/team` and `GET /api/eval/providers`. They need no login, so hook-created teams always have a budget, creation is limited per address, and keys expire after 7 days.

MCP server: `POST /mcp` with `Authorization: Bearer $MCP_TOKEN`.

```bash
claude mcp add --transport http tomato $SITE/mcp --header "Authorization: Bearer $MCP_TOKEN"
```

## Feature status

| | Feature | Status |
|---|---|---|
| M1 | Chat completions, SSE, tool calls, team keys | done |
| M2 | Policies, fallback, retries with backoff, circuit breaker, chaos header | done |
| M3 | ₹ and token budgets, requests per minute, usage accounting | done |
| M4 | Semantic cache with wrong-answer checks | done |
| M5 | PII redaction, blocked topics, schema validation and repair | done |
| M6 | Prompt versions, datasets, comparison runs, promotion | done |
| M7 | Traces and dashboard | done |
| M8 | Refund agent | done |
| G1 | Admin UI | done |
| G2 | Load test | runs; the 50 ms target is not met reliably on a laptop, server not measured |
| G3 | Shadow traffic and report | done |
| Bonus | MCP server, A/B routing with online metrics, Hindi PII | done |

"Done" means covered by the automated tests against the mock providers. On 26 Dec 2026 these were also checked by hand on real Groq and Gemini models:

- Plain, streamed, tool-call and JSON-schema requests on both providers.
- The chaos header on each provider in turn: 8 of 8 requests answered by the other one, including plain, stream, tools and schema.
- A tool conversation that switches provider halfway, in both directions.
- Blocked topics: 13 of 13 English, Hindi and Hinglish messages judged correctly.
- The refund agent: one refund issued, a second one refused, no refund without an order ID, a demand to break policy refused.
- `classify-ticket` on 14 tickets: v1 scored 0.00 and 0.07, v2 scored 1.00 on both `gpt-oss-20b` and `gpt-oss-120b`.

**Not yet verified:** the Docker image, CI, and the live deployment.

**Known limits:** Groq's free tier allowed 10 requests per minute and 100 per day per model on our key, so sustained use needs a paid tier. A provider that hangs costs up to 10 seconds on a stream and 20 seconds otherwise before the fallback starts.

## Tests

```bash
npm run test:unit    # redaction, breaker, cache checks with the real embedding model, refund policy
npm run test:e2e     # starts every service on throwaway databases and tests over HTTP
```

CI runs both against real Postgres and Redis, plus type checks, a dependency audit, an image build and a secret scan.

## Load test

50 concurrent streams, 300 ms to first token, about one second per stream. Every question is new, which is the cache's worst case.

Laptop with a 2-core i3-10110U, PGlite, and the load generator on the same machine:

| Run | Requests | Failed | Overhead p50 | Overhead p95 |
|---|---|---|---|---|
| 1 | 410 | 0 | 25 ms | 79 ms |
| 2 | 450 | 0 | 20 ms | 49 ms |
| 3 | 401 | 0 | 17 ms | 48 ms |
| Server | | | to be measured | to be measured |

The target of p95 under 50 ms is not proven yet. Three earlier runs with a 1 second provider timeout gave p95 86, 215 and 61 ms, and 4 of 1,200 requests failed when the laptop stalled past that timeout. The default timeout is 10 seconds. Most of the overhead is the cache lookup: with the cache bypassed, p95 was 7 ms. To repeat:

```bash
MOCK_DELAY_MS=300 MOCK_CHUNK_DELAY_MS=60 npm run test:e2e -- --hold    # terminal 1
npm run loadtest                                                       # terminal 2
```

## Deployment

Work happens on `dev`. A merge to `main` runs CI, copies the release to the server and calls [infra/deploy.sh](infra/deploy.sh), which backs up the database, migrates, waits for health checks and returns to the previous image if they fail.

GitHub needs the secrets `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS` and the variables `SITE_URL`, `APP_DIR`.

## AI usage log

| Date | Tool | Used for |
|---|---|---|
| 26 Dec 2026 | Claude Code (Claude Opus 5.6) | Architecture, code, tests, UI, deployment files and these documents were written by Claude from the brief. The project owner chose the providers, hosting and domain. |
