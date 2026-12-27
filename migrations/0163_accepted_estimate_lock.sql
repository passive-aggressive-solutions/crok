-- An accepted estimate is frozen. Status leaves 'estimate' only when the bid is
-- accepted (or otherwise closed out). That transition still writes, because the
-- row is an estimate until the statement lands. After that, proposal columns,
-- lines, part lists, legacy attachments, and revision snapshots cannot change.
-- Job dates and a later job status (won, active, closed) can. Change orders and
-- the schedule stay writable: they are how a job moves after the bid is locked.
-- A new shelf file may still be stored on the job (a receipt). Files already on
-- the accepted estimate cannot be edited or removed.
-- 0156 stays unused. 0162 is left for other work.

alter table projects add column if not exists revised_from int;

create or replace function crok_accepted_estimate_frozen() returns trigger
language plpgsql as $accepted$
declare
  parent_id int;
  parent_status text;
  prior_status text;
begin
  if tg_table_name = 'projects' then
    if tg_op = 'DELETE' then
      if old.status is distinct from 'estimate' then
        raise exception 'This estimate was accepted and is locked. Create a revision to change it.';
      end if;
      return old;
    end if;
    if new.status = 'estimate' and old.status is distinct from 'estimate' then
      raise exception 'This estimate was accepted and is locked. Create a revision to change it.';
    end if;
    if old.status = 'estimate' then
      return new;
    end if;
    if (to_jsonb(old) - 'status' - 'job_start' - 'job_finish')
       is distinct from
       (to_jsonb(new) - 'status' - 'job_start' - 'job_finish') then
      raise exception 'This estimate was accepted and is locked. Create a revision to change it.';
    end if;
    return new;
  end if;

  if tg_table_name = 'shop_files' then
    if tg_op = 'INSERT' then
      return new;
    end if;
    if old.project_id is null then
      if tg_op = 'UPDATE' and new.project_id is not null then
        select status into parent_status from projects where id = new.project_id;
        if parent_status is not null and parent_status <> 'estimate' then
          raise exception 'This estimate was accepted and is locked. Create a revision to change it.';
        end if;
      end if;
      return case when tg_op = 'DELETE' then old else new end;
    end if;
    select status into parent_status from projects where id = old.project_id;
    if parent_status is null or parent_status = 'estimate' then
      if tg_op = 'UPDATE' and new.project_id is distinct from old.project_id then
        select status into parent_status from projects where id = new.project_id;
        if parent_status is not null and parent_status <> 'estimate' then
          raise exception 'This estimate was accepted and is locked. Create a revision to change it.';
        end if;
      end if;
      return case when tg_op = 'DELETE' then old else new end;
    end if;
    if tg_op = 'DELETE' or new.project_id is distinct from old.project_id then
      raise exception 'This estimate was accepted and is locked. Create a revision to change it.';
    end if;
    if (to_jsonb(old) - 'data' - 'host_id' - 'sha256' - 'moved_at' - 'volume_id' - 'volume_shop' - 'shop_id')
       is distinct from
       (to_jsonb(new) - 'data' - 'host_id' - 'sha256' - 'moved_at' - 'volume_id' - 'volume_shop' - 'shop_id') then
      raise exception 'This estimate was accepted and is locked. Create a revision to change it.';
    end if;
    return new;
  end if;

  if tg_table_name = 'estimate_revisions' then
    if tg_op = 'INSERT' then
      return new;
    end if;
    select status into parent_status from projects where id = old.project_id;
    if parent_status is null or parent_status = 'estimate' then
      return case when tg_op = 'DELETE' then old else new end;
    end if;
    if tg_op = 'DELETE' then
      raise exception 'This estimate was accepted and is locked. Create a revision to change it.';
    end if;
    if (to_jsonb(old) - 'status') is distinct from (to_jsonb(new) - 'status') then
      raise exception 'This estimate was accepted and is locked. Create a revision to change it.';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    parent_id := old.project_id;
  else
    parent_id := new.project_id;
  end if;
  select status into parent_status from projects where id = parent_id;
  if tg_op = 'UPDATE' then
    select status into prior_status from projects where id = old.project_id;
  end if;
  if (parent_status is not null and parent_status <> 'estimate')
     or (prior_status is not null and prior_status <> 'estimate') then
    if tg_table_name = 'attachments'
       and tg_op = 'UPDATE'
       and old.project_id = new.project_id
       and (to_jsonb(old) - 'data' - 'storage_key' - 'volume_id' - 'volume_key' - 'file_sha256')
           is not distinct from
           (to_jsonb(new) - 'data' - 'storage_key' - 'volume_id' - 'volume_key' - 'file_sha256') then
      return new;
    end if;
    raise exception 'This estimate was accepted and is locked. Create a revision to change it.';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end
$accepted$;

drop trigger if exists projects_accepted_estimate_frozen on projects;
create trigger projects_accepted_estimate_frozen
  before update or delete on projects
  for each row execute function crok_accepted_estimate_frozen();

drop trigger if exists line_items_accepted_estimate_frozen on line_items;
create trigger line_items_accepted_estimate_frozen
  before insert or update or delete on line_items
  for each row execute function crok_accepted_estimate_frozen();

drop trigger if exists part_lists_accepted_estimate_frozen on part_lists;
create trigger part_lists_accepted_estimate_frozen
  before insert or update or delete on part_lists
  for each row execute function crok_accepted_estimate_frozen();

drop trigger if exists attachments_accepted_estimate_frozen on attachments;
create trigger attachments_accepted_estimate_frozen
  before insert or update or delete on attachments
  for each row execute function crok_accepted_estimate_frozen();

drop trigger if exists shop_files_accepted_estimate_frozen on shop_files;
create trigger shop_files_accepted_estimate_frozen
  before insert or update or delete on shop_files
  for each row execute function crok_accepted_estimate_frozen();

drop trigger if exists estimate_revisions_accepted_estimate_frozen on estimate_revisions;
create trigger estimate_revisions_accepted_estimate_frozen
  before insert or update or delete on estimate_revisions
  for each row execute function crok_accepted_estimate_frozen();
