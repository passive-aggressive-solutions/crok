-- System import on Diagnostics > Deploys > Developer > Import.
-- An owner brings in material from the system the business runs on today (spreadsheets, exports,
-- notes), answers a short interview, and the local model turns both into a reviewable business model
-- (entities and their fields, workflows, roles, calculations, an autonomy level). An approved model
-- is broken into structured task records that the local coder desk can pick up.
--
-- Additive only: five new install-wide tables. No existing table or row changes.
-- Rows and stored files never expire. Nothing in this file deletes on a timer.
-- Every stored file was virus-scanned before the insert, and adding files spends a
-- system.import step-up grant (passkey first).
-- Row security is forced with an install policy (crok.install_scope = 'on'), like pipeline_live_events.
--
-- 0279 is shipping. 0280-0282 are taken by the other open patent-gap batches. This file is 0283.
-- 0246 stays unused. 0156 is reserved. 0178 is unused.
--
-- Down path: migrations/down/0283_system_import.sql. crok migrate does not run it.
-- Low risk: nothing reads or writes these tables until someone opens the Import tab.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists system_imports (
  id text primary key,
  shop_id text not null default '',
  name text not null,
  status text not null default 'intake',
  synthetic boolean not null default false,
  answers_json jsonb not null default '{}'::jsonb,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint system_imports_status_chk check (status in ('intake', 'modelled', 'approved', 'tasked'))
);

create table if not exists system_import_files (
  id text primary key,
  import_id text not null references system_imports (id),
  filename text not null,
  kind text not null default 'other',
  byte_size integer not null default 0,
  sha256 text not null,
  scan_result text not null default 'clean',
  excerpt text not null default '',
  data bytea not null,
  added_by text not null default '',
  added_at timestamptz not null default now(),
  constraint system_import_files_kind_chk check (kind in ('spreadsheet', 'table', 'document', 'other')),
  constraint system_import_files_scan_chk check (scan_result = 'clean')
);

create index if not exists system_import_files_import_idx on system_import_files (import_id, added_at);
create unique index if not exists system_import_files_once_idx on system_import_files (import_id, sha256);

create table if not exists system_import_models (
  id text primary key,
  import_id text not null references system_imports (id),
  version integer not null,
  model_json jsonb not null,
  source text not null default 'rules',
  model_name text not null default '',
  note text not null default '',
  status text not null default 'draft',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  approved_by text not null default '',
  approved_at timestamptz,
  constraint system_import_models_source_chk check (source in ('local-model', 'rules')),
  constraint system_import_models_status_chk check (status in ('draft', 'approved', 'replaced'))
);

create unique index if not exists system_import_models_version_idx on system_import_models (import_id, version);

-- One structured task record per unit of coder work. autonomy_category and approval_required are the
-- hook for coder autonomy levels: a later change maps the category to what the coder may do alone.
create table if not exists system_import_tasks (
  id text primary key,
  import_id text not null references system_imports (id),
  model_id text not null references system_import_models (id),
  seq integer not null,
  task_key text not null,
  title text not null,
  goal text not null,
  file_areas text[] not null default '{}',
  acceptance text[] not null default '{}',
  risk text not null default 'medium',
  autonomy_category text not null default 'workflow',
  approval_required boolean not null default true,
  depends_on text[] not null default '{}',
  model_refs jsonb not null default '{}'::jsonb,
  status text not null default 'draft',
  coder_job_id text not null default '',
  approved_by text not null default '',
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  constraint system_import_tasks_risk_chk check (risk in ('low', 'medium', 'high')),
  constraint system_import_tasks_status_chk check (status in ('draft', 'approved', 'queued', 'replaced'))
);

create unique index if not exists system_import_tasks_key_idx on system_import_tasks (model_id, task_key);
create index if not exists system_import_tasks_import_idx on system_import_tasks (import_id, seq);

-- Who did what on an import, in order. Never pruned.
create table if not exists system_import_events (
  id bigserial primary key,
  import_id text not null references system_imports (id),
  kind text not null,
  actor text not null default '',
  detail text not null default '',
  at timestamptz not null default now()
);

create index if not exists system_import_events_import_idx on system_import_events (import_id, id);

do $$
declare t text;
begin
  foreach t in array array['system_imports', 'system_import_files', 'system_import_models', 'system_import_tasks', 'system_import_events'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists %I on %I', t || '_install', t);
    execute format(
      'create policy %I on %I using (current_setting(''crok.install_scope'', true) = ''on'') '
      'with check (current_setting(''crok.install_scope'', true) = ''on'')',
      t || '_install', t
    );
  end loop;
end
$$;
