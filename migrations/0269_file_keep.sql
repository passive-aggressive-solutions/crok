-- Files do not expire unless a person configured a retention for that object.
-- This file adds the audit of a delete and the shop prefix a drawing's bytes
-- were written under. It does not delete a row or a file.
-- volume_shop stays blank here. A backfill from shop_id would record the new
-- shop after a move, which is the prefix the bytes are not in.
-- 0156 is reserved. 0178 is unused. 0267 is the shop wipe. 0268 is module scope. This is 0269.
--
-- Down path is not in this file. crok migrate does not run a down script.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table drawing_revisions add column if not exists volume_shop text;

create table if not exists file_delete_audit (
  id bigserial primary key,
  shop_id text not null,
  actor text not null,
  reason text not null,
  object_key text not null,
  created_at timestamptz not null default now()
);

create index if not exists file_delete_audit_shop_idx
  on file_delete_audit (shop_id, created_at desc);

alter table file_delete_audit enable row level security;
alter table file_delete_audit force row level security;
drop policy if exists file_delete_audit_shop on file_delete_audit;
create policy file_delete_audit_shop on file_delete_audit
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

create or replace function file_delete_audit_freeze()
returns trigger
language plpgsql as $$
begin
  raise exception 'file_delete_audit is append-only';
end $$;

drop trigger if exists file_delete_audit_freeze on file_delete_audit;
create trigger file_delete_audit_freeze
  before update or delete on file_delete_audit
  for each row execute function file_delete_audit_freeze();
