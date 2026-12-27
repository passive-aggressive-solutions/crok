-- Live pipeline events for Diagnostics > Deploys > Pipeline > Live.
-- Forgejo (and an optional GitHub push webhook signed the same way) appends rows.
-- CROK-recorded coder jobs and deploys are folded in when the board is read.
-- 0253 is manufacturing notices. 0254 is left unused for the open pull request that claimed it.
-- 0156 is reserved. 0178 is unused.
--
-- Down path: migrations/down/0255_pipeline_live.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists pipeline_live_events (
  id text primary key,
  change_key text not null,
  branch text not null default '',
  sha text not null default '',
  pr_number integer,
  stage text not null,
  status text not null,
  source text not null,
  external boolean not null default false,
  origin text not null default '',
  title text not null default '',
  detail text not null default '',
  occurred_at timestamptz,
  finished_at timestamptz,
  recorded_at timestamptz not null default now(),
  coder_job_id text not null default '',
  agent_id text not null default '',
  history_sha text not null default '',
  delivery_id text not null default '',
  constraint pipeline_live_events_stage_chk check (stage in (
    'agent', 'github-push', 'intake', 'forgejo-pr',
    'ci-schema', 'ci-typecheck', 'ci-tests-1', 'ci-tests-2', 'ci-tests-3',
    'ci-build', 'ci-gate', 'ci-security',
    'merge', 'deb',
    'staging-dump', 'staging-install', 'prod-dump', 'prod-install', 'post-backup'
  )),
  constraint pipeline_live_events_status_chk check (status in (
    'running', 'passed', 'failed', 'waiting', 'not-reported'
  )),
  constraint pipeline_live_events_source_chk check (source in (
    'local-coder', 'cloud-agent', 'manual'
  )),
  constraint pipeline_live_events_origin_chk check (origin in (
    '', 'crok', 'github-push', 'intake-sync', 'forgejo-actions', 'cloud-agent'
  )),
  constraint pipeline_live_events_pr_chk check (pr_number is null or pr_number > 0)
);

create index if not exists pipeline_live_events_recorded_idx
  on pipeline_live_events (recorded_at desc);

create index if not exists pipeline_live_events_change_idx
  on pipeline_live_events (change_key, recorded_at desc);
