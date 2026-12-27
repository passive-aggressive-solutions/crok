-- Estimating workbook import: sealed file name, held bytes, chunked upload,
-- undo journal, and the estimating source format.
-- Commit is resumable by chunk. Each finished chunk has matching undo rows.

alter table shop_import_batches add column if not exists filename_sealed text not null default '';

do $$
declare r record;
begin
  for r in
    select conname from pg_constraint
    where conrelid = 'shop_import_batches'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%status%'
  loop
    execute format('alter table shop_import_batches drop constraint %I', r.conname);
  end loop;
end $$;

alter table shop_import_batches add constraint shop_import_batches_status_check
  check (status in ('staged', 'committing', 'committed', 'discarded', 'undone'));

create or replace function crok_source_format_ok(fmt text) returns boolean
language sql immutable as $$
  select fmt is null or fmt in (
    'crok', 'qbo', 'qbd', 'xero', 'sage', 'freshbooks', 'wave', 'stack', 'planswift', 'bluebeam',
    'qbtime', 'procore', 'jobnimbus', 'fishbowl', 'katana', 'estimating'
  )
$$;

create table if not exists estimating_workbook_hold (
  batch_id bigint primary key references shop_import_batches (id) on delete cascade,
  shop_id text not null,
  ext text not null check (ext in ('xlsx', 'xlsb')),
  bytes bytea not null
);

create table if not exists estimating_import_undo (
  id bigserial primary key,
  batch_id bigint not null references shop_import_batches (id) on delete cascade,
  shop_id text not null,
  seq int not null,
  action text not null check (action in ('insert', 'update', 'delete')),
  entity_table text not null,
  entity_id text not null,
  before jsonb,
  unique (batch_id, seq)
);

create index if not exists estimating_import_undo_batch_idx
  on estimating_import_undo (batch_id, seq);

create table if not exists estimating_upload_sessions (
  id text primary key,
  shop_id text not null,
  user_id text not null,
  filename_sealed text not null,
  ext text not null check (ext in ('xlsx', 'xlsb')),
  total_chunks int not null,
  created_at timestamptz not null default now()
);

create table if not exists estimating_upload_chunks (
  upload_id text not null references estimating_upload_sessions (id) on delete cascade,
  seq int not null,
  data bytea not null,
  primary key (upload_id, seq)
);
