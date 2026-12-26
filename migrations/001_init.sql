create extension if not exists vector;

create table users (
  email      text primary key,
  pass_hash  text not null,
  role       text not null check (role in ('admin', 'viewer'))
);

create table teams (
  id             uuid primary key default gen_random_uuid(),
  name           text not null unique,
  rpm            int not null default 60 check (rpm >= 0),
  budget_inr     numeric check (budget_inr >= 0),
  budget_tokens  bigint check (budget_tokens >= 0),
  policy         jsonb not null default '{"strategy":"cheapest"}',
  blocked_topics text[] not null default '{}',
  cache          jsonb not null default '{"enabled":true,"threshold":0.88,"ttl_s":3600}',
  is_eval        boolean not null default false,
  created_at     timestamptz not null default now()
);

-- Only a SHA-256 of the key is stored. Keys are 192-bit random, so a slow hash adds nothing.
create table api_keys (
  id         uuid primary key default gen_random_uuid(),
  team_id    uuid not null references teams on delete cascade,
  name       text not null,
  hash       text not null unique,
  prefix     text not null,
  rpm        int check (rpm >= 0),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create index on api_keys (team_id);

create table prompts (
  id           uuid primary key default gen_random_uuid(),
  team_id      uuid not null references teams on delete cascade,
  name         text not null,
  live_version int not null default 1,
  created_at   timestamptz not null default now(),
  unique (team_id, name)
);

-- Versions are immutable: a change is always a new row.
create table prompt_versions (
  prompt_id  uuid not null references prompts on delete cascade,
  version    int not null,
  template   text not null,
  note       text not null default '',
  created_by text not null,
  created_at timestamptz not null default now(),
  primary key (prompt_id, version)
);

create table semantic_cache (
  id         bigint generated always as identity primary key,
  team_id    uuid not null references teams on delete cascade,
  context    text not null,
  text_hash  text not null,
  query      text not null,
  embedding  vector(384) not null,
  answer     jsonb not null,
  hits       int not null default 0,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  -- Also the lookup index. (team, context) narrows to few rows, so distances are computed exactly.
  unique (team_id, context, text_hash)
);
create index on semantic_cache (expires_at);

create table traces (
  id               uuid primary key,
  ts               timestamptz not null,
  kind             text not null,
  team_id          uuid references teams on delete cascade,
  key_id           uuid,
  group_id         text,
  requested_model  text,
  route            text,
  strategy         text,
  provider         text,
  model            text,
  prompt_name      text,
  prompt_version   int,
  variant          text,
  stream           boolean not null,
  status           int not null,
  error            text,
  tokens_in        int not null,
  tokens_out       int not null,
  usage_estimated  boolean not null,
  cost_inr         numeric(14, 6) not null,
  latency_ms       int not null,
  ttft_ms          int,
  overhead_ms      real not null,
  cache            text not null,
  cache_similarity real,
  fallback         boolean not null,
  repaired         boolean not null,
  attempts         jsonb not null,
  pii              jsonb not null,
  request          jsonb,
  response         jsonb,
  feedback         real
);
create index on traces (ts desc);
create index on traces (team_id, ts desc);
create index on traces (group_id) where group_id is not null;

create table datasets (
  id         uuid primary key default gen_random_uuid(),
  team_id    uuid not null references teams on delete cascade,
  name       text not null,
  scorer     text not null check (scorer in ('exact', 'contains', 'json', 'judge')),
  items      jsonb not null,
  created_at timestamptz not null default now(),
  unique (team_id, name)
);

create table eval_runs (
  id          uuid primary key default gen_random_uuid(),
  team_id     uuid not null references teams on delete cascade,
  prompt_id   uuid not null references prompts on delete cascade,
  dataset_id  uuid not null references datasets on delete cascade,
  versions    int[] not null,
  models      text[] not null,
  status      text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  error       text,
  created_by  text not null,
  created_at  timestamptz not null default now(),
  started_at  timestamptz,
  finished_at timestamptz
);

create table eval_results (
  run_id     uuid not null references eval_runs on delete cascade,
  version    int not null,
  model      text not null,
  item       int not null,
  output     text,
  score      real not null,
  latency_ms int,
  tokens     int,
  cost_inr   numeric(14, 6),
  error      text,
  primary key (run_id, version, model, item)
);

create table shadow_results (
  trace_id             uuid primary key,
  team_id              uuid not null references teams on delete cascade,
  ts                   timestamptz not null default now(),
  primary_model        text not null,
  candidate_model      text not null,
  primary_output       text,
  candidate_output     text,
  primary_latency_ms   int,
  candidate_latency_ms int,
  primary_cost_inr     numeric(14, 6),
  candidate_cost_inr   numeric(14, 6),
  similarity           real,
  error                text
);
create index on shadow_results (team_id, ts desc);

create table audit_log (
  id     bigint generated always as identity primary key,
  at     timestamptz not null default now(),
  actor  text not null,
  action text not null,
  target text not null,
  detail jsonb not null
);

-- Mock order system used by the refund agent. Times are relative so the demo never goes stale.
create schema shop;
create table shop.orders (
  id                  text primary key,
  customer            text not null,
  restaurant          text not null,
  items               jsonb not null,
  total_inr           int not null,
  status              text not null,
  delivered_hours_ago numeric,
  minutes_late        int not null default 0
);
create table shop.refunds (
  id         uuid primary key default gen_random_uuid(),
  order_id   text not null unique references shop.orders,
  reason     text not null,
  amount_inr int not null check (amount_inr > 0),
  created_at timestamptz not null default now()
);
create table shop.escalations (
  id         uuid primary key default gen_random_uuid(),
  order_id   text not null references shop.orders,
  summary    text not null,
  created_at timestamptz not null default now()
);
