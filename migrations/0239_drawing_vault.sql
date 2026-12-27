-- Engineering drawing vault. Shop rows only. File bytes stay on the engineering-files
-- volume. This file does not store file bytes.
-- drawing_number, title, discipline, and revision_label are free text.
-- They are not unique. Two drawings in one shop may share any of them.
-- checkout_expiry_seconds null is Off. Otherwise 1 hour through 90 days.
-- The default is 7 days. retention_mode defaults to keep_all.
-- 0156 is reserved. 0178 is unused. 0238 is the app role. This is 0239.
--
-- Down path is not in this file. crok migrate does not run a down script.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists drawings (
  id bigserial primary key,
  shop_id text not null,
  field_job_id int not null references field_jobs (id) on delete cascade,
  drawing_number text,
  title text,
  discipline text,
  revision_label text,
  cost_code_id int references job_cost_codes (id) on delete set null,
  status text not null default 'draft',
  checked_out_by text,
  checked_out_at timestamptz,
  checkout_expires_at timestamptz,
  deleted_at timestamptz,
  deleted_by text,
  legal_hold boolean not null default false,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint drawings_status_check check (status in ('draft', 'review', 'approved', 'issued', 'superseded'))
);

create index if not exists drawings_shop_job_idx on drawings (shop_id, field_job_id);
create index if not exists drawings_shop_open_idx on drawings (shop_id, updated_at desc) where deleted_at is null;

create table if not exists drawing_revisions (
  id bigserial primary key,
  shop_id text not null,
  drawing_id bigint not null references drawings (id) on delete cascade,
  volume_id int,
  volume_key text,
  sha256 text,
  size_bytes bigint,
  original_filename text,
  comment text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  plot_volume_id int,
  plot_volume_key text,
  constraint drawing_revisions_sha256_check check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  constraint drawing_revisions_size_check check (size_bytes is null or size_bytes >= 0)
);

create index if not exists drawing_revisions_drawing_idx on drawing_revisions (drawing_id, created_at desc);
create index if not exists drawing_revisions_shop_idx on drawing_revisions (shop_id);

create table if not exists drawing_events (
  id bigserial primary key,
  shop_id text not null,
  drawing_id bigint references drawings (id) on delete cascade,
  revision_id bigint references drawing_revisions (id) on delete set null,
  action text not null,
  actor text not null default '',
  detail text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists drawing_events_shop_idx on drawing_events (shop_id, created_at desc);
create index if not exists drawing_events_drawing_idx on drawing_events (drawing_id, created_at desc);

create table if not exists drawing_vault_settings (
  shop_id text primary key,
  checkout_expiry_seconds integer default 604800,
  retention_mode text not null default 'keep_all',
  draft_prune_days integer not null default 90,
  keep_last_n integer not null default 3,
  years_after_close integer not null default 7,
  updated_at timestamptz not null default now(),
  constraint drawing_vault_settings_checkout_check check (
    checkout_expiry_seconds is null
    or checkout_expiry_seconds between 3600 and 7776000
  ),
  constraint drawing_vault_settings_retention_check check (
    retention_mode in ('keep_all', 'draft_prune', 'keep_last_n', 'years_after_close')
  ),
  constraint drawing_vault_settings_draft_prune_check check (draft_prune_days between 1 and 3650),
  constraint drawing_vault_settings_keep_last_check check (keep_last_n between 1 and 500),
  constraint drawing_vault_settings_years_check check (years_after_close between 1 and 100)
);

create table if not exists drawing_holds (
  id bigserial primary key,
  shop_id text not null,
  drawing_id bigint references drawings (id) on delete cascade,
  field_job_id int references field_jobs (id) on delete cascade,
  reason text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  released_at timestamptz,
  released_by text,
  constraint drawing_holds_target_check check (
    (drawing_id is not null and field_job_id is null)
    or (drawing_id is null and field_job_id is not null)
  )
);

create index if not exists drawing_holds_drawing_idx on drawing_holds (shop_id, drawing_id) where drawing_id is not null;
create index if not exists drawing_holds_job_idx on drawing_holds (shop_id, field_job_id) where field_job_id is not null;

alter table drawings enable row level security;
alter table drawings force row level security;
drop policy if exists drawings_shop on drawings;
create policy drawings_shop on drawings
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

alter table drawing_revisions enable row level security;
alter table drawing_revisions force row level security;
drop policy if exists drawing_revisions_shop on drawing_revisions;
create policy drawing_revisions_shop on drawing_revisions
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

alter table drawing_events enable row level security;
alter table drawing_events force row level security;
drop policy if exists drawing_events_shop on drawing_events;
create policy drawing_events_shop on drawing_events
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

alter table drawing_vault_settings enable row level security;
alter table drawing_vault_settings force row level security;
drop policy if exists drawing_vault_settings_shop on drawing_vault_settings;
create policy drawing_vault_settings_shop on drawing_vault_settings
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

alter table drawing_holds enable row level security;
alter table drawing_holds force row level security;
drop policy if exists drawing_holds_shop on drawing_holds;
create policy drawing_holds_shop on drawing_holds
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));
