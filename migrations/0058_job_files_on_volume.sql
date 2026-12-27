-- Module volumes, phase 6: job file bytes move out of Postgres onto the Job volume
-- (Knox, served by the files host on the files container). Postgres keeps the row; the bytes go to the host.
-- shop_files.host_id / field_files body "host:<id>" point at the copy on the files host.
-- sha256 records the checksum verified after the copy was read back.
-- Additive and idempotent. Applied once by scripts/migrate.mjs. Nothing is dropped.

do $$
begin
  if to_regclass('shop_files') is not null then
    alter table shop_files add column if not exists host_id text;
    alter table shop_files add column if not exists sha256 text;
    alter table shop_files add column if not exists moved_at timestamptz;
    create index if not exists shop_files_inline_idx on shop_files (id) where data is not null;
  end if;
  if to_regclass('field_files') is not null then
    alter table field_files add column if not exists sha256 text;
    alter table field_files add column if not exists moved_at timestamptz;
    create index if not exists field_files_inline_idx on field_files (id) where data is not null;
  end if;
end $$;

-- One line per file copied, so a run can be audited and a failure retried.
create table if not exists job_file_move_log (
  id serial primary key,
  source text not null check (source in ('shop_files', 'field_files')),
  row_id int not null,
  host_id text not null default '',
  bytes bigint not null default 0,
  sha256 text not null default '',
  ok boolean not null default false,
  error text not null default '',
  moved_by text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists job_file_move_log_row_idx on job_file_move_log (source, row_id);
