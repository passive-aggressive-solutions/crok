-- Drawing vault upload sessions and the per-shop file size cap.
-- Chunks land on the engineering-files volume. This file stores no file bytes.
-- max_bytes defaults to 100 MB. The hard cap is 2 GB.
-- 0156 is reserved. 0178 is unused. 0239 is the vault tables. This is 0240.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table drawing_vault_settings add column if not exists max_bytes bigint not null default 104857600;
alter table drawing_vault_settings drop constraint if exists drawing_vault_settings_max_bytes_check;
alter table drawing_vault_settings add constraint drawing_vault_settings_max_bytes_check
  check (max_bytes between 1 and 2147483648);

create table if not exists drawing_uploads (
  id text primary key,
  shop_id text not null,
  user_id text not null,
  intent text not null,
  kind text not null,
  drawing_id bigint references drawings (id) on delete cascade,
  field_job_id int references field_jobs (id) on delete cascade,
  filename text not null,
  total_bytes bigint not null,
  next_offset bigint not null default 0,
  volume_id int not null,
  volume_key text not null,
  comment text not null default '',
  title text,
  drawing_number text,
  discipline text,
  revision_label text,
  ready boolean not null default false,
  created_at timestamptz not null default now(),
  constraint drawing_uploads_intent_check check (intent in ('store', 'checkin', 'plot')),
  constraint drawing_uploads_kind_check check (kind in ('dwg', 'plot')),
  constraint drawing_uploads_size_check check (total_bytes > 0 and next_offset >= 0)
);

create index if not exists drawing_uploads_shop_idx on drawing_uploads (shop_id, user_id, created_at desc);

alter table drawing_uploads enable row level security;
alter table drawing_uploads force row level security;
drop policy if exists drawing_uploads_shop on drawing_uploads;
create policy drawing_uploads_shop on drawing_uploads
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));
