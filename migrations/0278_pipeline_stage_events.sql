-- Stage events for the Diagnostics > Deploys > Pipeline timeline (Stages segment).
-- Stages that run off this server (the deb build on the build host, the staging checks, the logged-in
-- checks, the site banner) have no deploys row to hang a step on, so the deploy scripts post a start and an end
-- event per stage to POST /api/deploy-events. The timeline pairs them into a duration bar. A stage with
-- only an end event still draws, as a single mark. Dumps and installs keep coming from deploy_steps.
--
-- Additive only: one new install-wide table. No existing table or row changes. Rows never expire.
-- Row security is forced with an install policy (crok.install_scope = 'on'), like pipeline_live_events.
--
-- Down path: migrations/down/0278_pipeline_stage_events.sql. crok migrate does not run it.
-- Low risk: nothing reads or writes the table until the route is switched on with CROK_DEPLOY_EVENT_TOKEN.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists pipeline_stage_events (
  id bigserial primary key,
  sha text not null,
  stage text not null,
  phase text not null,
  status text not null default 'ok',
  run text not null default '',
  at timestamptz not null default now(),
  actor text not null default '',
  note text not null default '',
  recorded_at timestamptz not null default now(),
  constraint pipeline_stage_events_sha_chk check (sha ~ '^[0-9a-f]{7,40}$'),
  constraint pipeline_stage_events_stage_chk check (stage in (
    'deb', 'staging-checks', 'staging-login-check', 'prod-login-check', 'banner-on', 'banner-off'
  )),
  constraint pipeline_stage_events_phase_chk check (phase in ('start', 'end')),
  constraint pipeline_stage_events_status_chk check (status in ('ok', 'failed'))
);

-- One start and one end per (commit, stage, run). A repeated post is ignored, so a retried curl is safe.
create unique index if not exists pipeline_stage_events_once_idx
  on pipeline_stage_events (sha, stage, run, phase);
create index if not exists pipeline_stage_events_recent_idx
  on pipeline_stage_events (id desc);

alter table pipeline_stage_events enable row level security;
alter table pipeline_stage_events force row level security;
drop policy if exists pipeline_stage_events_install on pipeline_stage_events;
create policy pipeline_stage_events_install on pipeline_stage_events
  using (current_setting('crok.install_scope', true) = 'on')
  with check (current_setting('crok.install_scope', true) = 'on');
