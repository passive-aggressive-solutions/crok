-- Owner-only shop wipe.
-- The accepted-estimate trigger allows a delete only for an expired demo, or
-- while this wipe is open. An ordinary edit or delete of an accepted estimate
-- stays refused. Setting the transaction flag by hand does not open the wipe:
-- the trigger also requires a gate row that only this function writes.
-- The function is security definer so it can open that gate. Execute is
-- granted to the migration role only. A non-owner call is refused.
-- Future cleanups call crok_wipe_shop(shop_id). They do not set
-- session_replication_role.
--
-- 0265 is the Estimating company column. 0266 is the module API core.
-- 0156 is reserved. 0178 is unused. This file is 0267.
-- Applied once, in basename order, by scripts/migrate.mjs.
-- Down path is not in this file. crok migrate does not run a down script.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists shop_wipe_audit (
  id bigserial primary key,
  shop_id text not null,
  actor text not null,
  note text not null default '',
  started_at timestamptz not null default now()
);

create table if not exists crok_shop_wipe_gate (
  shop_id text primary key,
  opened_at timestamptz not null default now()
);

revoke all on table shop_wipe_audit from public;
revoke all on table crok_shop_wipe_gate from public;
revoke all on sequence shop_wipe_audit_id_seq from public;

-- Install bookkeeping. No shop column. Only an install-scoped transaction sees them.
alter table shop_wipe_audit enable row level security;
alter table shop_wipe_audit force row level security;
drop policy if exists shop_wipe_audit_install on shop_wipe_audit;
create policy shop_wipe_audit_install on shop_wipe_audit
  using (current_setting('crok.install_scope', true) = 'on')
  with check (current_setting('crok.install_scope', true) = 'on');

alter table crok_shop_wipe_gate enable row level security;
alter table crok_shop_wipe_gate force row level security;
drop policy if exists crok_shop_wipe_gate_install on crok_shop_wipe_gate;
create policy crok_shop_wipe_gate_install on crok_shop_wipe_gate
  using (current_setting('crok.install_scope', true) = 'on')
  with check (current_setting('crok.install_scope', true) = 'on');

do $shop_wipe_grants$
begin
  if exists (select 1 from pg_roles where rolname = 'crok_app') then
    execute 'revoke all on table shop_wipe_audit from crok_app';
    execute 'revoke all on table crok_shop_wipe_gate from crok_app';
    execute 'revoke all on sequence shop_wipe_audit_id_seq from crok_app';
  end if;
end
$shop_wipe_grants$;

create or replace function shop_wipe_audit_freeze() returns trigger
language plpgsql as $freeze$
begin
  raise exception 'shop_wipe_audit is append-only';
end
$freeze$;

drop trigger if exists shop_wipe_audit_freeze on shop_wipe_audit;
create trigger shop_wipe_audit_freeze
  before update or delete on shop_wipe_audit
  for each row execute function shop_wipe_audit_freeze();

-- True only while crok_wipe_shop has opened the gate for this row's shop
-- and set the transaction-local flag. A hand-set flag matches nothing.
create or replace function crok_shop_wipe_matches(row_data jsonb)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $wipe_match$
declare
  shop text;
  gate text;
  project_id bigint;
  job_id bigint;
begin
  if current_setting('crok.shop_wipe', true) is distinct from 'on' then
    return false;
  end if;
  select g.shop_id into gate from crok_shop_wipe_gate g limit 1;
  if gate is null or row_data is null then
    return false;
  end if;
  shop := nullif(btrim(row_data ->> 'shop_id'), '');
  if shop = gate then
    return true;
  end if;
  shop := nullif(btrim(row_data ->> 'user_id'), '');
  if shop = gate then
    return true;
  end if;
  begin
    if nullif(btrim(row_data ->> 'project_id'), '') is not null then
      project_id := (row_data ->> 'project_id')::bigint;
      select coalesce(nullif(btrim(p.shop_id), ''), nullif(btrim(p.user_id), ''))
        into shop
        from projects p
       where p.id = project_id;
      if shop = gate then
        return true;
      end if;
    end if;
    if nullif(btrim(row_data ->> 'field_job_id'), '') is not null then
      job_id := (row_data ->> 'field_job_id')::bigint;
      select j.shop_id into shop from field_jobs j where j.id = job_id;
      if shop = gate then
        return true;
      end if;
    end if;
  exception
    when invalid_text_representation or numeric_value_out_of_range then
      return false;
  end;
  return false;
end
$wipe_match$;

create or replace function crok_wipe_shop_run(target_shop text)
returns void
language plpgsql
security definer
set search_path = public
as $wipe_run$
declare
  rel record;
  pass int;
begin
  if target_shop is null or btrim(target_shop) = '' or char_length(target_shop) > 80 then
    raise exception 'A shop wipe needs a shop id.';
  end if;
  perform set_config('crok.install_scope', 'on', true);
  insert into shop_wipe_audit (shop_id, actor, note)
  values (target_shop, session_user, 'shop wipe');
  delete from crok_shop_wipe_gate;
  insert into crok_shop_wipe_gate (shop_id) values (target_shop);
  perform set_config('crok.shop_wipe', 'on', true);
  perform set_config('crok.shop_id', target_shop, true);
  perform set_config('crok.user_id', session_user, true);

  for pass in 1..12 loop
    for rel in
      select c.relname as name,
             exists (
               select 1 from pg_attribute a
                where a.attrelid = c.oid and a.attname = 'shop_id' and a.attnum > 0 and not a.attisdropped
             ) as has_shop,
             exists (
               select 1 from pg_attribute a
                where a.attrelid = c.oid and a.attname = 'user_id' and a.attnum > 0 and not a.attisdropped
             ) as has_user
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public'
         and c.relkind = 'r'
         and c.relname not in ('shop_wipe_audit', 'crok_shop_wipe_gate', '_migrations')
    loop
      begin
        if rel.has_shop then
          execute format('delete from %I where shop_id = $1', rel.name) using target_shop;
        end if;
        if rel.has_user then
          execute format('delete from %I where user_id = $1', rel.name) using target_shop;
        end if;
      exception
        when foreign_key_violation then
          null;
        when others then
          if sqlerrm ilike '%append-only%' then
            null;
          else
            raise;
          end if;
      end;
    end loop;
  end loop;

  if exists (
    select 1 from projects
     where user_id = target_shop
        or shop_id = target_shop
  ) then
    raise exception 'Shop wipe could not remove estimates for %.', target_shop;
  end if;

  delete from crok_shop_wipe_gate where shop_id = target_shop;
  perform set_config('crok.shop_wipe', '', true);
  perform set_config('crok.install_scope', '', true);
end
$wipe_run$;

-- Security invoker so current_user is the caller. The body runs as the owner.
create or replace function crok_wipe_shop(target_shop text)
returns void
language plpgsql
security invoker
set search_path = public
as $wipe$
declare
  allowed boolean;
begin
  select me.rolsuper or me.oid = p.proowner
    into allowed
    from pg_roles me
    join pg_proc p on p.proname = 'crok_wipe_shop_run'
    join pg_namespace n on n.oid = p.pronamespace
   where me.rolname = current_user
     and n.nspname = 'public';
  if not coalesce(allowed, false) then
    raise exception 'Only the database owner can wipe a shop.';
  end if;
  perform crok_wipe_shop_run(btrim(target_shop));
end
$wipe$;

revoke all on function crok_shop_wipe_matches(jsonb) from public;
revoke all on function crok_wipe_shop_run(text) from public;
revoke all on function crok_wipe_shop(text) from public;
grant execute on function crok_shop_wipe_matches(jsonb) to public;
grant execute on function crok_wipe_shop(text) to current_user;
grant execute on function crok_wipe_shop_run(text) to current_user;

do $shop_wipe_revoke_app$
begin
  if exists (select 1 from pg_roles where rolname = 'crok_app') then
    execute 'revoke all on function crok_wipe_shop(text) from crok_app';
    execute 'revoke all on function crok_wipe_shop_run(text) from crok_app';
  end if;
end
$shop_wipe_revoke_app$;

-- Same body as 0245, plus the wipe check on delete. Updates stay refused.
-- 0174 adds bid_state. A database that has not applied 0174 yet keeps the
-- older function. This file does not replace that function until the column exists.
do $wipe_fn$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'projects' and column_name = 'bid_state'
  ) then
    execute $fn$
create or replace function crok_accepted_estimate_frozen() returns trigger
language plpgsql as $accepted$
declare
  parent_id int;
  parent_state text;
  dest_state text;
  held text;
begin
  if tg_op = 'DELETE' and (
    crok_row_is_expired_demo(to_jsonb(old))
    or (
      current_setting('crok.shop_wipe', true) = 'on'
      and crok_shop_wipe_matches(to_jsonb(old))
    )
  ) then
    return old;
  end if;
  if tg_table_name = 'projects' then
    if tg_op = 'DELETE' then
      if old.bid_state in ('published', 'accepted') then
        if old.bid_state = 'accepted' then
          raise exception 'This estimate was accepted. Create a revision to change it.';
        end if;
        raise exception 'This revision was submitted. Create a revision to change it.';
      end if;
      return old;
    end if;
    if old.status is distinct from 'estimate' and new.status = 'estimate' then
      raise exception 'A job stays a job.';
    end if;
    if old.bid_state = 'accepted' then
      raise exception 'This estimate was accepted. Create a revision to change it.';
    end if;
    if old.bid_state = 'published' then
      if new.bid_state in ('draft', 'accepted')
         and (to_jsonb(old) - 'bid_state') is not distinct from (to_jsonb(new) - 'bid_state') then
        return new;
      end if;
      if new.bid_state is not distinct from old.bid_state
         and (to_jsonb(old) - 'proposal_show') is not distinct from (to_jsonb(new) - 'proposal_show') then
        return new;
      end if;
      raise exception 'This revision was submitted. Create a revision to change it.';
    end if;
    return new;
  end if;

  if tg_table_name = 'shop_files' then
    if tg_op = 'INSERT' then
      if new.project_id is not null then
        select bid_state into parent_state from projects where id = new.project_id;
        if parent_state in ('published', 'accepted') then
          if parent_state = 'accepted' then
            raise exception 'This estimate was accepted. Create a revision to change it.';
          end if;
          raise exception 'This revision was submitted. Create a revision to change it.';
        end if;
      end if;
      return new;
    end if;
    if old.project_id is null then
      if tg_op = 'UPDATE' and new.project_id is not null then
        select bid_state into parent_state from projects where id = new.project_id;
        if parent_state in ('published', 'accepted') then
          if parent_state = 'accepted' then
            raise exception 'This estimate was accepted. Create a revision to change it.';
          end if;
          raise exception 'This revision was submitted. Create a revision to change it.';
        end if;
      end if;
      return case when tg_op = 'DELETE' then old else new end;
    end if;
    select bid_state into parent_state from projects where id = old.project_id;
    if parent_state is null or parent_state = 'draft' then
      if tg_op = 'UPDATE' and new.project_id is distinct from old.project_id and new.project_id is not null then
        select bid_state into dest_state from projects where id = new.project_id;
        if dest_state in ('published', 'accepted') then
          if dest_state = 'accepted' then
            raise exception 'This estimate was accepted. Create a revision to change it.';
          end if;
          raise exception 'This revision was submitted. Create a revision to change it.';
        end if;
      end if;
      return case when tg_op = 'DELETE' then old else new end;
    end if;
    held := case when parent_state = 'accepted'
      then 'This estimate was accepted. Create a revision to change it.'
      else 'This revision was submitted. Create a revision to change it.'
    end;
    if tg_op = 'DELETE' or new.project_id is distinct from old.project_id then
      raise exception '%', held;
    end if;
    if (to_jsonb(old) - 'data' - 'host_id' - 'sha256' - 'moved_at' - 'volume_id' - 'volume_shop' - 'shop_id')
       is distinct from
       (to_jsonb(new) - 'data' - 'host_id' - 'sha256' - 'moved_at' - 'volume_id' - 'volume_shop' - 'shop_id') then
      raise exception '%', held;
    end if;
    return new;
  end if;

  if tg_table_name = 'estimate_revisions' then
    if tg_op = 'INSERT' then
      select bid_state into parent_state from projects where id = new.project_id;
      if parent_state in ('published', 'accepted') then
        if parent_state = 'accepted' then
          raise exception 'This estimate was accepted. Create a revision to change it.';
        end if;
        raise exception 'This revision was submitted. Create a revision to change it.';
      end if;
      return new;
    end if;
    if old.status in ('published', 'purchased') then
      select bid_state into parent_state from projects where id = old.project_id;
      if tg_op = 'DELETE' then
        if old.status = 'purchased' or parent_state = 'accepted' then
          raise exception 'This estimate was accepted. Create a revision to change it.';
        end if;
        raise exception 'This revision was submitted. Create a revision to change it.';
      end if;
      if old.status = 'published' and new.status = 'purchased'
         and (to_jsonb(old) - 'status') is not distinct from (to_jsonb(new) - 'status') then
        return new;
      end if;
      if old.status = 'purchased' or parent_state = 'accepted' then
        raise exception 'This estimate was accepted. Create a revision to change it.';
      end if;
      raise exception 'This revision was submitted. Create a revision to change it.';
    end if;
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_op = 'DELETE' then
    parent_id := old.project_id;
  else
    parent_id := new.project_id;
  end if;
  select bid_state into parent_state from projects where id = parent_id;
  if tg_op = 'UPDATE' and old.project_id is distinct from new.project_id then
    select bid_state into dest_state from projects where id = old.project_id;
    if dest_state in ('published', 'accepted') then
      parent_state := dest_state;
    end if;
  end if;
  if parent_state in ('published', 'accepted') then
    held := case when parent_state = 'accepted'
      then 'This estimate was accepted. Create a revision to change it.'
      else 'This revision was submitted. Create a revision to change it.'
    end;
    if tg_table_name = 'attachments'
       and tg_op = 'UPDATE'
       and old.project_id = new.project_id
       and (to_jsonb(old) - 'data' - 'storage_key' - 'volume_id' - 'volume_key' - 'file_sha256')
           is not distinct from
           (to_jsonb(new) - 'data' - 'storage_key' - 'volume_id' - 'volume_key' - 'file_sha256') then
      return new;
    end if;
    raise exception '%', held;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end
$accepted$;
$fn$;
  end if;
end
$wipe_fn$;

create or replace function crok_estimate_lines_readonly() returns trigger
language plpgsql
as $lines$
begin
  if tg_op = 'DELETE' and (
    crok_row_is_expired_demo(to_jsonb(old))
    or (
      current_setting('crok.shop_wipe', true) = 'on'
      and crok_shop_wipe_matches(to_jsonb(old))
    )
  ) then
    return old;
  end if;
  if tg_op = 'UPDATE' then
    raise exception 'The estimate copy on a job is read-only. Copy lines into job material instead.';
  end if;
  if exists (select 1 from field_jobs where id = old.field_job_id) then
    raise exception 'The estimate copy on a job is read-only. Copy lines into job material instead.';
  end if;
  return old;
end
$lines$;
