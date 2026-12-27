-- 0101. Deploy history for Diagnostics > Deploys.
--
-- scripts/deploy-record.mjs writes these rows from crok update, using the
-- local database (DATABASE_URL). There is no HTTP endpoint for this.
-- Staging and production each have their own database, so each records only
-- its own deploys. Additive and idempotent. Applied once by scripts/migrate.mjs.

create table if not exists deploys (
  id bigserial primary key,
  environment text not null,
  sha text not null default '',
  short_sha text not null default '',
  version text not null default '',
  build_time timestamptz,
  started_by text not null default '',
  source text not null default '',
  trigger_ref text not null default '',
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  result text not null default 'running',
  shipped jsonb not null default '[]'::jsonb
);

create index if not exists deploys_started_idx on deploys (started_at desc);

create table if not exists deploy_steps (
  id bigserial primary key,
  deploy_id bigint not null references deploys (id) on delete cascade,
  name text not null,
  status text not null default 'running',
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  log text not null default ''
);

create unique index if not exists deploy_steps_deploy_name_idx on deploy_steps (deploy_id, name);
create index if not exists deploy_steps_deploy_idx on deploy_steps (deploy_id, id);
