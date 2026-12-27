-- Live connections for the shared importer.
-- 0110 is reserved by the shop time-settings change. Secrets are sealed in the
-- app and only the sealed blob is stored. qbtime, procore and jobnimbus are
-- shop import formats. Accounting books keep their own shorter list.

create or replace function crok_source_format_ok(fmt text) returns boolean
language sql immutable as $$
  select fmt is null or fmt in (
    'crok', 'qbo', 'qbd', 'xero', 'sage', 'freshbooks', 'wave', 'stack', 'planswift', 'bluebeam',
    'qbtime', 'procore', 'jobnimbus'
  )
$$;

alter table shop_import_batches drop constraint if exists shop_import_batches_source_format_chk;
alter table shop_import_batches add constraint shop_import_batches_source_format_chk
  check (crok_source_format_ok(source_format));

create table if not exists shop_import_connections (
  id bigserial primary key,
  shop_id text not null,
  provider text not null check (provider in ('qbo', 'xero', 'qbtime', 'procore', 'jobnimbus')),
  enabled boolean not null default false,
  secrets_sealed text not null default '',
  last_error text not null default '',
  last_pulled_at timestamptz,
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  unique (shop_id, provider)
);
create index if not exists shop_import_connections_shop_idx on shop_import_connections (shop_id);
