-- Per-module file volumes. Bytes move off Postgres and off the app host disk
-- onto the volume mapped in company_module_volume. Adding a column that is
-- already there is a no-op. Nothing here runs from a request.
--
-- 0141 through 0143 are reserved. This file is 0144.

set local lock_timeout = '2s';

alter table documents add column if not exists volume_id int;
alter table documents add column if not exists volume_key text;
alter table documents add column if not exists file_sha256 text;

alter table attachments add column if not exists volume_id int;
alter table attachments add column if not exists volume_key text;
alter table attachments add column if not exists file_sha256 text;
alter table attachments add column if not exists storage_key text;

alter table shop_files add column if not exists volume_id int;
alter table shop_files add column if not exists volume_shop text;

alter table field_files add column if not exists volume_id int;
alter table field_files add column if not exists volume_shop text;

alter table ai_images add column if not exists volume_key text;
alter table ai_images add column if not exists file_sha256 text;

do $$
begin
  if to_regclass('public.ai_message_images') is not null then
    alter table ai_message_images add column if not exists volume_key text;
    alter table ai_message_images add column if not exists file_sha256 text;
  end if;
end $$;

alter table seeker_file add column if not exists volume_key text;
alter table seeker_file add column if not exists storage text not null default 'db';

alter table recruit_careers_pending add column if not exists volume_key text;

alter table vault_files add column if not exists volume_id int;
alter table vault_files add column if not exists volume_key text;
alter table vault_files add column if not exists shop_id text;

alter table shop_drops add column if not exists volume_id int;
alter table shop_drops add column if not exists volume_key text;
alter table shop_drops add column if not exists shop_id text;

alter table knox_drops add column if not exists volume_id int;
alter table knox_drops add column if not exists shop_id text;

do $$
begin
  if to_regclass('public.shop_drops') is not null
     and exists (
       select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'shop_drops'
          and column_name = 'cipher' and is_nullable = 'NO'
     ) then
    alter table shop_drops alter column cipher drop not null;
  end if;
end $$;

create table if not exists module_file_backfill_log (
  id bigserial primary key,
  module_id text not null default '',
  source text not null,
  source_key text not null,
  volume_id int,
  volume_key text,
  sha256 text,
  bytes int not null default 0,
  ok boolean not null default false,
  dry_run boolean not null default false,
  error text,
  moved_by text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists module_file_backfill_log_source_idx
  on module_file_backfill_log (source, source_key);
