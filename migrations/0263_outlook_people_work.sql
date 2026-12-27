-- Outlook people import. Additive only.
-- employee_records.address, city, state, postal, and country are the work
-- address. Personal and home addresses are never stored.
-- people_import_* holds the staged work contact for one batch. There is no
-- column for a home or other address, so a personal address cannot be written.
--
-- 0262 is the company map. 0156 is reserved. 0178 is unused.
-- This file is 0263.
--
-- Down path: migrations/down/0263_outlook_people_work.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table employee_records add column if not exists country text not null default '';

comment on column employee_records.address is 'Work street only. Personal and home addresses are never stored.';
comment on column employee_records.city is 'Work city only. Personal and home addresses are never stored.';
comment on column employee_records.state is 'Work state only. Personal and home addresses are never stored.';
comment on column employee_records.postal is 'Work postal code only. Personal and home addresses are never stored.';
comment on column employee_records.country is 'Work country only. Personal and home addresses are never stored.';

create table if not exists people_import_batches (
  id bigserial primary key,
  shop_id text not null,
  filename text not null default '',
  source text not null,
  status text not null default 'staged',
  overwrite boolean not null default false,
  row_count int not null default 0,
  added_count int not null default 0,
  updated_count int not null default 0,
  skipped_count int not null default 0,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  committed_at timestamptz,
  undone_at timestamptz,
  constraint people_import_batches_source_chk check (source in ('outlook_csv', 'vcard', 'paste')),
  constraint people_import_batches_status_chk check (status in ('staged', 'committed', 'discarded', 'undone')),
  constraint people_import_batches_file_len check (char_length(filename) <= 40)
);

create index if not exists people_import_batches_shop_idx on people_import_batches (shop_id, created_at desc);

create table if not exists people_import_rows (
  id bigserial primary key,
  batch_id bigint not null references people_import_batches (id) on delete cascade,
  shop_id text not null,
  row_no int not null,
  name text not null default '',
  email text not null default '',
  phone text not null default '',
  title text not null default '',
  department text not null default '',
  company text not null default '',
  work_street text not null default '',
  work_city text not null default '',
  work_state text not null default '',
  work_postal text not null default '',
  work_country text not null default '',
  action text not null default 'add',
  match_employee_id int,
  note text not null default '',
  entity_id text not null default '',
  prior jsonb not null default '{}',
  unique (batch_id, row_no),
  constraint people_import_rows_action_chk check (action in ('add', 'update', 'skip')),
  constraint people_import_rows_name_len check (char_length(name) <= 200),
  constraint people_import_rows_email_len check (char_length(email) <= 320),
  constraint people_import_rows_phone_len check (char_length(phone) <= 80),
  constraint people_import_rows_title_len check (char_length(title) <= 120),
  constraint people_import_rows_dept_len check (char_length(department) <= 120),
  constraint people_import_rows_company_len check (char_length(company) <= 160),
  constraint people_import_rows_street_len check (char_length(work_street) <= 200),
  constraint people_import_rows_city_len check (char_length(work_city) <= 80),
  constraint people_import_rows_state_len check (char_length(work_state) <= 40),
  constraint people_import_rows_postal_len check (char_length(work_postal) <= 20),
  constraint people_import_rows_country_len check (char_length(work_country) <= 80),
  constraint people_import_rows_note_len check (char_length(note) <= 200)
);

create index if not exists people_import_rows_batch_idx on people_import_rows (batch_id, row_no);

comment on table people_import_rows is 'Work contact for one Outlook import row. Home and other addresses are dropped before insert.';

create table if not exists people_import_log (
  id bigserial primary key,
  shop_id text not null,
  batch_id bigint,
  actor_id text not null,
  action text not null,
  detail text not null default '',
  created_at timestamptz not null default now(),
  constraint people_import_log_action_len check (char_length(action) <= 40),
  constraint people_import_log_detail_len check (char_length(detail) <= 200)
);

create index if not exists people_import_log_shop_idx on people_import_log (shop_id, created_at desc);

alter table people_import_batches enable row level security;
alter table people_import_batches force row level security;
drop policy if exists people_import_batches_shop on people_import_batches;
create policy people_import_batches_shop on people_import_batches
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

alter table people_import_rows enable row level security;
alter table people_import_rows force row level security;
drop policy if exists people_import_rows_shop on people_import_rows;
create policy people_import_rows_shop on people_import_rows
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

alter table people_import_log enable row level security;
alter table people_import_log force row level security;
drop policy if exists people_import_log_shop on people_import_log;
create policy people_import_log_shop on people_import_log
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));
