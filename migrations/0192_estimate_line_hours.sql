-- Estimate line hours stay on the estimate. The proposal PDF does not print them.
-- A submitted revision can still change proposal_show. An accepted estimate cannot.
-- Money columns are not altered.

alter table line_items add column if not exists eng_hours double precision not null default 0;
alter table line_items add column if not exists shop_hours double precision not null default 0;

-- 0174 owns bid_state. A database that has not applied it yet keeps the older guard.
do $proposal_show$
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
      -- How the proposal prints. Numbers on a submitted revision stay frozen.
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
$proposal_show$;
