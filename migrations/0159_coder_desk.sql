-- Developer desk on Diagnostics > Deploys.
-- CROK stores the queue. The coder on the coder container polls over HTTPS and reports back.
-- One job may be running. The rest stay queued.
-- The machine credential is stored as a hash. This file does not insert one.
-- 0156 stays unused.

create table if not exists coder_credentials (
  id text primary key,
  label text not null default '',
  token_hash text not null,
  token_prefix text not null default '',
  scopes text[] not null default array['coder']::text[],
  created_by text not null default '',
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  last_used_at timestamptz
);

create unique index if not exists coder_credentials_hash
  on coder_credentials (token_hash);

create table if not exists coder_runner (
  id integer primary key default 1,
  credential_id text not null default '',
  seen_at timestamptz,
  state text not null default 'idle',
  model text not null default '',
  host_label text not null default '',
  opencode_version text not null default '',
  job_id text not null default '',
  constraint coder_runner_singleton check (id = 1),
  constraint coder_runner_state check (state in ('idle', 'busy'))
);

insert into coder_runner (id) values (1) on conflict (id) do nothing;

create table if not exists coder_skill_flags (
  slug text primary key,
  enabled boolean not null default true,
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists coder_jobs (
  id text primary key,
  status text not null default 'queued',
  task text not null,
  skill_slugs text[] not null default '{}',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  cancel_requested boolean not null default false,
  branch text not null default '',
  pr_url text not null default '',
  checks_json jsonb not null default '[]'::jsonb,
  summary text not null default '',
  error text not null default '',
  log_text text not null default '',
  credential_id text not null default '',
  constraint coder_jobs_status check (
    status in ('queued', 'running', 'cancelled', 'succeeded', 'failed')
  )
);

create unique index if not exists coder_jobs_one_running
  on coder_jobs ((true))
  where status = 'running';

create index if not exists coder_jobs_queue
  on coder_jobs (created_at)
  where status = 'queued';
