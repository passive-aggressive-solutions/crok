-- Shared importer: one staging pipeline for every module.
-- source_format on each committed row (null = not an import). xero stays out of Local AI.
-- Accounting tables keep the check from 0108. These columns allow the takeoff formats too.

create or replace function crok_source_format_ok(fmt text) returns boolean
language sql immutable as $$
  select fmt is null or fmt in (
    'crok', 'qbo', 'qbd', 'xero', 'sage', 'freshbooks', 'wave', 'stack', 'planswift', 'bluebeam'
  )
$$;

alter table crm_accounts add column if not exists source_format text;
alter table crm_contacts add column if not exists source_format text;
alter table crm_opportunities add column if not exists source_format text;
alter table field_jobs add column if not exists source_format text;
alter table job_cost_codes add column if not exists source_format text;
alter table line_items add column if not exists source_format text;
alter table time_segments add column if not exists source_format text;
alter table employees add column if not exists source_format text;
alter table employees add column if not exists labor_rate numeric(10, 2);
alter table expense_items add column if not exists source_format text;
alter table recruit_candidate add column if not exists source_format text;
alter table parts add column if not exists source_format text;
alter table assembly_members add column if not exists source_format text;

alter table employees drop constraint if exists employees_labor_rate_chk;
alter table employees add constraint employees_labor_rate_chk check (labor_rate is null or labor_rate >= 0);

alter table crm_accounts drop constraint if exists crm_accounts_source_format_chk;
alter table crm_accounts add constraint crm_accounts_source_format_chk check (crok_source_format_ok(source_format));
alter table crm_contacts drop constraint if exists crm_contacts_source_format_chk;
alter table crm_contacts add constraint crm_contacts_source_format_chk check (crok_source_format_ok(source_format));
alter table crm_opportunities drop constraint if exists crm_opportunities_source_format_chk;
alter table crm_opportunities add constraint crm_opportunities_source_format_chk check (crok_source_format_ok(source_format));
alter table field_jobs drop constraint if exists field_jobs_source_format_chk;
alter table field_jobs add constraint field_jobs_source_format_chk check (crok_source_format_ok(source_format));
alter table job_cost_codes drop constraint if exists job_cost_codes_source_format_chk;
alter table job_cost_codes add constraint job_cost_codes_source_format_chk check (crok_source_format_ok(source_format));
alter table line_items drop constraint if exists line_items_source_format_chk;
alter table line_items add constraint line_items_source_format_chk check (crok_source_format_ok(source_format));
alter table time_segments drop constraint if exists time_segments_source_format_chk;
alter table time_segments add constraint time_segments_source_format_chk check (crok_source_format_ok(source_format));
alter table employees drop constraint if exists employees_source_format_chk;
alter table employees add constraint employees_source_format_chk check (crok_source_format_ok(source_format));
alter table expense_items drop constraint if exists expense_items_source_format_chk;
alter table expense_items add constraint expense_items_source_format_chk check (crok_source_format_ok(source_format));
alter table recruit_candidate drop constraint if exists recruit_candidate_source_format_chk;
alter table recruit_candidate add constraint recruit_candidate_source_format_chk check (crok_source_format_ok(source_format));
alter table parts drop constraint if exists parts_source_format_chk;
alter table parts add constraint parts_source_format_chk check (crok_source_format_ok(source_format));
alter table assembly_members drop constraint if exists assembly_members_source_format_chk;
alter table assembly_members add constraint assembly_members_source_format_chk check (crok_source_format_ok(source_format));

-- A named list of cost codes, not yet on a job.
create table if not exists cost_code_templates (
  id serial primary key,
  shop_id text not null,
  name text not null check (char_length(name) between 1 and 80),
  code text not null check (code ~ '^[A-Za-z0-9-]{1,10}$'),
  description text not null default '' check (char_length(description) <= 200),
  source_format text,
  created_by text not null default '',
  created_at timestamptz not null default now()
);
create unique index if not exists cost_code_templates_uq on cost_code_templates (shop_id, lower(name), lower(code));
alter table cost_code_templates drop constraint if exists cost_code_templates_source_format_chk;
alter table cost_code_templates add constraint cost_code_templates_source_format_chk check (crok_source_format_ok(source_format));

create table if not exists shop_import_batches (
  id bigserial primary key,
  shop_id text not null,
  kind text not null,
  filename text not null default '',
  source_format text not null default 'crok',
  status text not null default 'staged' check (status in ('staged', 'committed', 'discarded', 'undone')),
  headers jsonb not null default '[]',
  mapping jsonb not null default '{}',
  options jsonb not null default '{}',
  row_count int not null default 0,
  error_count int not null default 0,
  summary jsonb not null default '{}',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  committed_at timestamptz,
  undone_at timestamptz
);
create index if not exists shop_import_batches_shop_idx on shop_import_batches (shop_id, created_at desc);
alter table shop_import_batches drop constraint if exists shop_import_batches_source_format_chk;
alter table shop_import_batches add constraint shop_import_batches_source_format_chk
  check (source_format in ('crok', 'qbo', 'qbd', 'xero', 'sage', 'freshbooks', 'wave', 'stack', 'planswift', 'bluebeam'));

create table if not exists shop_import_rows (
  id bigserial primary key,
  batch_id bigint not null references shop_import_batches(id) on delete cascade,
  shop_id text not null,
  row_no int not null,
  raw jsonb not null default '[]',
  status text not null default 'staged' check (status in ('staged', 'imported', 'skipped', 'error', 'flagged')),
  message text not null default '',
  entity_table text not null default '',
  entity_id text not null default '',
  entity_ids jsonb not null default '[]',
  unique (batch_id, row_no)
);
create index if not exists shop_import_rows_batch_idx on shop_import_rows (batch_id, row_no);

create table if not exists shop_import_templates (
  id serial primary key,
  shop_id text not null,
  kind text not null,
  name text not null check (char_length(name) between 1 and 80),
  source_format text not null,
  mapping jsonb not null default '{}',
  created_by text not null default '',
  created_at timestamptz not null default now()
);
create unique index if not exists shop_import_templates_name_idx on shop_import_templates (shop_id, kind, lower(name));

create table if not exists shop_import_log (
  id bigserial primary key,
  shop_id text not null,
  batch_id bigint,
  actor_id text not null,
  action text not null,
  detail text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists shop_import_log_shop_idx on shop_import_log (shop_id, created_at desc);

-- One row per imported entity, so Local AI can exclude xero without guessing the table.
create table if not exists import_source_stamps (
  id bigserial primary key,
  shop_id text not null,
  entity_table text not null,
  entity_id text not null,
  source_format text not null,
  batch_id bigint,
  created_at timestamptz not null default now(),
  unique (shop_id, entity_table, entity_id)
);
create index if not exists import_source_stamps_xero_idx on import_source_stamps (shop_id, source_format);

-- Receipt images and resumes staged with a batch. Infected bytes are not kept.
create table if not exists shop_import_files (
  id bigserial primary key,
  shop_id text not null,
  batch_id bigint not null references shop_import_batches(id) on delete cascade,
  filename text not null,
  mime text not null default '',
  bytes bytea,
  scan_status text not null default 'pending' check (scan_status in ('pending', 'clean', 'infected', 'error', 'skipped')),
  matched_row int,
  created_at timestamptz not null default now()
);
create index if not exists shop_import_files_batch_idx on shop_import_files (batch_id);
