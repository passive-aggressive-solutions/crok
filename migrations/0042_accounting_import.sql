-- Accounting phase 2: import framework. Files are staged row by row, mapped to CROK fields
-- (mappings can be saved as templates), validated in a preview, then committed. Additive, idempotent.

create table if not exists acct_import_templates (
  id serial primary key,
  shop_id text not null,
  kind text not null check (kind in ('accounts', 'vendors', 'customers', 'open_ap', 'open_ar', 'opening_tb')),
  name text not null check (char_length(name) between 1 and 80),
  source_format text not null default 'crok',
  mapping jsonb not null default '{}',
  created_by text not null default '',
  created_at timestamptz not null default now()
);
create unique index if not exists acct_import_templates_name_idx on acct_import_templates (shop_id, kind, lower(name));

create table if not exists acct_import_batches (
  id serial primary key,
  shop_id text not null,
  kind text not null check (kind in ('accounts', 'vendors', 'customers', 'open_ap', 'open_ar', 'opening_tb')),
  filename text not null default '',
  source_format text not null default 'crok',
  status text not null default 'staged' check (status in ('staged', 'committed', 'discarded')),
  headers jsonb not null default '[]',
  mapping jsonb not null default '{}',
  as_of date,
  row_count int not null default 0,
  error_count int not null default 0,
  summary jsonb not null default '{}',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  committed_at timestamptz
);
create index if not exists acct_import_batches_shop_idx on acct_import_batches (shop_id, created_at desc);

create table if not exists acct_import_rows (
  id serial primary key,
  batch_id int not null references acct_import_batches(id) on delete cascade,
  row_no int not null,
  raw jsonb not null default '[]',
  status text not null default 'staged' check (status in ('staged', 'imported', 'skipped', 'error')),
  message text not null default ''
);
create index if not exists acct_import_rows_batch_idx on acct_import_rows (batch_id, row_no);
