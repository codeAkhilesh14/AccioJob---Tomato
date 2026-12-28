# Tomato AI Platform

[![CI/CD](https://github.com/codeAkhilesh14/AccioJob---Tomato/actions/workflows/deploy.yml/badge.svg?branch=main)](https://github.com/codeAkhilesh14/AccioJob---Tomato/actions/workflows/deploy.yml)
![Node 24+](https://img.shields.io/badge/node-%E2%89%A5%2024-339933)
![TypeScript](https://img.shields.io/badge/TypeScript-7-3178c6)
![PostgreSQL + pgvector](https://img.shields.io/badge/PostgreSQL-17%20%2B%20pgvector-4169e1)
![Redis](https://img.shields.io/badge/Redis-8-dc382d)

One OpenAI-compatible gateway for every product team at Tomato, a food delivery company. It picks the right model for each request, switches provider when one fails, keeps teams inside their rupee budgets, removes personal data before it leaves, and records a trace of every call.

**Live:** [tomato.thornique.in](https://tomato.thornique.in), OpenAI base URL `https://tomato.thornique.in/v1`

| Live demo login | |
|---|---|
| Email | `admin@tomato.local` |
| Password | `ADMIN_PASSWORD=` (the `=` at the end is part of it) |

![Overview page: a map of requests from teams through the gateway to models and cache, with latency, spend and cache hit rate](docs/screenshots/overview.png)

**Contents:** [Features](#features) · [Architecture](#architecture) · [Quick start](#quick-start) · [Using the API](#using-the-api) · [Admin UI](#admin-ui) · [Configuration](#configuration) · [Testing](#testing) · [Performance](#performance) · [Deployment](#deployment) · [Security](#security) · [Status and limits](#status-and-limits)

## Features

| Area | What you get |
|---|---|
| **Gateway** | OpenAI-compatible chat completions with streaming and tool calls, across Groq and Gemini |
| **Routing** | Cheapest, fastest or best-quality policy per team and per named route |
| **Resilience** | Retries with backoff, fallback on 429, 5xx and timeouts, a circuit breaker per model, a chaos header for testing |
| **Budgets** | Monthly ₹ and token budgets per team, requests per minute per key |
| **Semantic cache** | Matches by meaning, isolated per team, with extra checks that refuse near-miss questions |
| **Guardrails** | Redaction of phone, email, Aadhaar, PAN and Hindi names; blocked topics; JSON schema validation with one repair |
| **Prompt registry** | Immutable versions with variables, datasets, comparison runs, promotion without a deploy |
| **Observability** | A trace per request, p50 and p95 latency, error rate, spend by team |
| **Experiments** | A/B routing with online metrics, shadow traffic with a comparison report |
| **Integrations** | An MCP server over the platform's data, and a refund agent that runs entirely on the gateway |

## Architecture

```mermaid
flowchart LR
  teams[Product teams] --> gw[Gateway]
  agent[Refund agent] --> gw
  gw --> groq[Groq] & gemini[Gemini]
  gw <--> redis[(Redis<br/>limits, budgets, queue)]
  gw <--> pg[(Postgres + pgvector<br/>config, cache, traces)]
  redis -.-> worker[Worker<br/>traces, evals, shadow]
  worker -.-> pg
  ui[Admin UI and MCP] --> control[Control plane] --> pg
```

The gateway is the only service on the hot path. If the control plane or the worker stops, requests keep flowing and traces wait in the queue. Data model, failure handling and trade-offs are in [ARCHITECTURE.md](ARCHITECTURE.md).

```text
src/gateway    hot path: auth, redaction, routing, limits, cache, streaming
src/control    admin API, serves the UI, test hooks, MCP server
src/worker     stores traces, runs evals and shadow traffic
src/agent      reference refund agent
src/shared     config, database, Redis, providers, PII patterns
web            admin UI (React, Vite)
migrations     database schema
infra          Caddy, deploy script, nginx example
test           unit and end-to-end tests
```

## Quick start

**You need** Node 24 or later and `redis-server`. Postgres is not needed on your machine: development uses [PGlite](https://pglite.dev), so Docker is optional too.

```bash
git clone https://github.com/codeAkhilesh14/AccioJob---Tomato.git tomato
cd tomato
npm install
npm run init-env     # creates .env with random secrets
npm run dev
```

| Open | At |
|---|---|
| Admin UI | http://localhost:5173 |
| Gateway | http://localhost:4000/v1 |

Put `GROQ_API_KEY` and `GEMINI_API_KEY` in `.env` for real answers. With neither key, two local mock providers answer, so you can still explore everything. The mocks are refused when `NODE_ENV=production`.

### Test logins

For your own copy. The login for the live site is at the [top of this page](#tomato-ai-platform).

| Role | Email | Password | Can |
|---|---|---|---|
| Admin | `admin@tomato.local` | `ADMIN_PASSWORD` in your `.env` | everything |
| Viewer | `viewer@tomato.local` | `VIEWER_PASSWORD` in your `.env` | see everything, use the refund agent |

On your own machine, `QUICK_LOGIN=true` in `.env` adds one-click sign-in for both roles. It is ignored in production.

## Using the API

Create a team and a key in the admin UI, then point any OpenAI SDK at the gateway:

```python
from openai import OpenAI

client = OpenAI(base_url="http://localhost:4000/v1", api_key="tk_...")
reply = client.chat.completions.create(
    model="auto",
    messages=[{"role": "user", "content": "Write a push message for free delivery"}],
)
print(reply.choices[0].message.content)
```

```bash
curl http://localhost:4000/v1/chat/completions \
  -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
  -d '{"model": "auto", "stream": true, "messages": [{"role": "user", "content": "Hello"}]}'
```

### Choosing a model

| `model` | Result |
|---|---|
| `auto`, or any unknown name | the team's default policy |
| `cheapest`, `fastest`, `quality` | that policy for this request |
| a route name, such as `live-chat` | the policy the team gave that route |
| `groq/openai/gpt-oss-20b` | that model first, others only as fallback |

### Request options

| Send | To get |
|---|---|
| `"prompt": {"id": "classify-ticket", "variables": {…}}` | the live version of a registry prompt |
| `"response_format": {"type": "json_schema", …}` | validated JSON, with one repair attempt |
| header `X-Tomato-Chaos: fail-provider=groq` | that provider treated as down for this request |
| header `X-Tomato-Cache: bypass` | a fresh answer |
| `POST /v1/feedback {"id", "score"}` | a quality score on an earlier answer, used in A/B reports |

Responses carry `x-tomato-provider`, `x-tomato-model`, `x-tomato-cache`, `x-tomato-fallback` and `x-tomato-request-id`. Look the last one up under Traces.

### Errors

Errors use OpenAI's format, so SDKs raise their usual exceptions.

| Status | `error.code` | Meaning |
|---|---|---|
| 400 | `blocked_topic` | the team blocks this subject |
| 401 | `missing_api_key`, `invalid_api_key` | no key, or an unknown or revoked one |
| 422 | `output_schema_mismatch` | the output still broke the schema after the repair |
| 429 | `rate_limit_exceeded` | too many requests per minute, see `Retry-After` |
| 429 | `budget_exceeded` | the team's monthly budget is used up |
| 429 | `providers_rate_limited` | every provider is limiting us, see `Retry-After` |
| 503 | `providers_unavailable` | every provider failed |

### Test hooks

Active when `EVAL_HOOKS=true`.

| Endpoint | Returns |
|---|---|
| `POST /api/eval/team` with optional `{"rpm", "budget_inr", "blocked_topics"}` | `{"api_key": "tk_..."}` |
| `GET /api/eval/providers` | `{"providers": ["groq", "gemini"]}`, the names the chaos header accepts |

They need no login. So every team they create has a budget, creation is limited per address, and keys expire after 7 days.

### MCP server

Ask questions such as "which team spent the most yesterday?" from any MCP client:

```bash
claude mcp add --transport http tomato $SITE/mcp --header "Authorization: Bearer $MCP_TOKEN"
```

## Admin UI

A request whose first provider failed. The trace shows each attempt, and the phone number was removed before anything was sent:

![Trace page with two failed attempts, a successful fallback and a redacted phone number](docs/screenshots/trace-fallback.png)

The refund agent. The model chooses the tools; code decides the amount and whether money moves:

![Refund agent chat with three tool calls and a ₹149 refund](docs/screenshots/refund-agent.png)

The overview and trace screenshots show made-up sample data. The refund chat is a real run on a local setup.

## Configuration

`npm run init-env` fills in every secret. The full list with comments is in [.env.example](.env.example).

| Variable | Purpose |
|---|---|
| `GROQ_API_KEY`, `GEMINI_API_KEY` | provider keys; both are needed for real fallback |
| `POSTGRES_PASSWORD`, `SESSION_SECRET`, `INTERNAL_KEY`, `AGENT_API_KEY`, `MCP_TOKEN` | secrets, generated for you |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `VIEWER_EMAIL`, `VIEWER_PASSWORD` | logins. A changed password applies on the next start |
| `EVAL_HOOKS`, `EVAL_TEAM_BUDGET_INR` | test hooks, and the budget cap for the teams they create |
| `USD_INR` | conversion rate for all rupee amounts |
| `SITE_ADDRESS`, `HTTP_BIND`, `HTTPS_BIND` | domain and ports |
| `FIRST_BYTE_TIMEOUT_MS` | how long to wait for a provider before falling back, 10 seconds by default |

Team policies, budgets, blocked topics, cache threshold and TTL are set in the admin UI and apply at once. Models and prices are in [catalog.ts](src/shared/catalog.ts).

## Testing

```bash
npm run typecheck
npm run test:unit    # redaction, breaker, cache checks with the real embedding model, refund policy
npm run test:e2e     # starts every service on throwaway databases and tests over HTTP
```

The tests use mock providers, so they need no keys and cost nothing. CI runs them against real Postgres and Redis, and adds a dependency audit, an image build and a secret scan.

## Performance

50 concurrent streams for 10 seconds, 300 ms to the first token, about one second per stream. Every question is new, which is the cache's worst case. Measured on a laptop with a 2-core i3-10110U, with PGlite and the load generator on the same machine:

| Run | Requests | Failed | Overhead p50 | Overhead p95 |
|---|---|---|---|---|
| 1 | 410 | 0 | 25 ms | 79 ms |
| 2 | 450 | 0 | 20 ms | 49 ms |
| 3 | 401 | 0 | 17 ms | 48 ms |

Overhead is time spent in the gateway, without the provider's. The target is a p95 under 50 ms, which **these runs do not prove**: one is above it, and three earlier runs with a 1 second provider timeout gave 86, 215 and 61 ms, with 4 of 1,200 requests failing when the laptop stalled. Server numbers are still to be measured. Most of the overhead is the cache lookup: with the cache bypassed, p95 was 7 ms.

```bash
MOCK_DELAY_MS=300 MOCK_CHUNK_DELAY_MS=60 npm run test:e2e -- --hold    # terminal 1
SECONDS=10 npm run loadtest                                            # terminal 2
```

## Deployment

On a server with Docker:

```bash
npm run init-env     # or copy .env.example and fill it in
docker compose up -d --build --wait
```

For HTTPS set `SITE_ADDRESS` to your domain, `HTTP_BIND=80` and `HTTPS_BIND=443`; Caddy gets the certificate. If nginx already owns those ports, start from [nginx-site.conf.example](infra/nginx-site.conf.example). If that nginx runs in Docker next to other projects, as on our server, use [shared-server.yml](infra/shared-server.yml), [nginx-shared-http.conf](infra/nginx-shared-http.conf) and [nginx-shared-https.conf](infra/nginx-shared-https.conf).

**Continuous deployment.** A push to `main` runs all checks, copies the release to the server and calls [deploy.sh](infra/deploy.sh). The script backs up the database, migrates, waits for health checks, and returns to the previous image if they fail. Set these in the GitHub repository; without `SITE_URL` the deploy step is skipped.

| Kind | Names |
|---|---|
| Secrets | `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS` |
| Variables | `SITE_URL`, `APP_DIR` |

## Security

- Gateway keys are stored as SHA-256 hashes and shown once. A revoked key stops working at once.
- Personal data is replaced before a request is sent, cached or logged, including inside tool arguments and schemas.
- Every cache entry belongs to one team.
- The refund agent cannot set an amount, pay twice, or act on an order ID the customer did not write.
- Production refuses to start without its secrets. `.env` is ignored by git, and CI scans the history for leaked keys.

## Status and limits

| | Requirement | Status |
|---|---|---|
| M1 | Chat completions, streaming, tool calls, team keys | done |
| M2 | Policies, fallback, retries, circuit breaker, chaos header | done |
| M3 | ₹ and token budgets, requests per minute, usage accounting | done |
| M4 | Semantic cache | done |
| M5 | PII redaction, blocked topics, schema repair | done |
| M6 | Prompt registry, datasets, comparison runs, promotion | done |
| M7 | Traces and dashboard | done |
| M8 | Refund agent | done |
| G1 | Admin UI | done |
| G2 | Load test | runs; the 50 ms target is not proven, see [Performance](#performance) |
| G3 | Shadow traffic and report | done |
| Bonus | MCP server, A/B routing with online metrics, Hindi PII | done |

"Done" means covered by the automated tests on mock providers. On 26 December 2026 these were also checked by hand on real Groq and Gemini models:

- Plain, streamed, tool-call and JSON schema requests on both providers.
- The chaos header on each provider in turn: 8 of 8 requests were answered by the other one.
- A tool conversation that switches provider halfway, in both directions.
- Blocked topics: 13 of 13 English, Hindi and Hinglish messages judged correctly.
- The refund agent: one refund issued, a second refused, nothing refunded without an order ID.
- The `classify-ticket` prompt on 14 tickets: version 1 scored 0% and 7%, version 2 scored 100% on both `gpt-oss-20b` and `gpt-oss-120b`.

The live site was checked the same day over HTTPS: both logins, chat, streaming, fallback with each provider failed in turn, phone redaction in the stored trace, and a refund. Load on that server has not been measured.

**Known limits**

- Groq's free tier allowed 10 requests per minute and 100 per day per model on our key. Sustained use needs a paid tier.
- A provider that hangs costs up to 10 seconds on a stream, and 20 seconds otherwise, before the fallback starts.
- If Redis is unreachable, requests are still answered but limits are not enforced. The reasons are in [ARCHITECTURE.md](ARCHITECTURE.md#budgets).

## AI usage log

| Date | Tool | Used for |
|---|---|---|
| 26 Dec 2026 | Claude Code (Claude Opus 5.6) | Architecture, code, tests, UI, deployment files and these documents were written by Claude from the brief. The project owner chose the providers, hosting and domain. |
