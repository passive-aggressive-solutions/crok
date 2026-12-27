-- The accepted estimate and the job are different rows.
--
-- Until this migration, Accept turned the estimate row into the job: same id,
-- same lines, same files, same part lists. The job number replaced projects.number
-- and the old number was kept in estimate_number. A published revision did not
-- lock that row. Status other than 'estimate' locked it, so the job was frozen.
--
-- 0174 does not rewrite a bid. It copies.
-- A won, active, or closed row that still has a distinct estimate number stays
-- as the job, byte for byte, except the new source_estimate_id link. A new
-- estimate row is inserted with that estimate number, status 'estimate', and
-- bid_state 'accepted'. Its lines, part lists, attachments, shelf files, and
-- revision snapshots are inserts copied from the job. Change orders, the
-- schedule, and the field job stay on the job row. Terms text is not rewritten.
-- Both rows point at the same terms document they already used.
--
-- An estimate that already has a published or purchased revision gets
-- bid_state 'published'. That is a flag. Names, prices, and lines are not updated.
-- A draft with no published revision stays a draft.
--
-- A row whose number is already the estimate number, or whose estimate number
-- is already another row's number, is left as the job and not copied. There is
-- no free number to give the estimate copy without renaming the job.
--
-- 0156 is reserved and unused. 0173 is reserved for other work. This file is 0174.
-- Applied once, in basename order, by scripts/migrate.mjs. the owner and the deploy operator run
-- that on deploy. This file does not connect to a shop database by itself.
--
-- Running this file again does not insert a second copy. A job that already
-- has source_estimate_id is skipped. A section name that already exists on
-- that project is skipped. A line that already has a section is left alone.
-- A bid_state that is already published or accepted is not set again.
--
-- Every row this file inserts is recorded in crok_0174_row (action insert).
-- The two updates of rows that already existed are recorded there too
-- (project_link and project_published, action update). To put the data back,
-- run the commented block at the bottom of this file. That deletes the
-- inserted rows and clears those two updates. It does not drop the new
-- columns or the trigger.

alter table projects add column if not exists bid_state text not null default 'draft';
alter table projects drop constraint if exists projects_bid_state_chk;
alter table projects add constraint projects_bid_state_chk
  check (bid_state in ('draft', 'published', 'accepted'));

alter table projects add column if not exists source_estimate_id int;

create index if not exists projects_source_estimate_idx
  on projects (source_estimate_id)
  where source_estimate_id is not null;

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

-- Named sections and how the proposal prints. Existing lines keep a section
-- named for their current group (Labor, Material, …), and the print mode stays
-- itemized, so an accepted bid still prints the schedule it has now.
alter table projects add column if not exists proposal_show text not null default 'itemized';
alter table projects drop constraint if exists projects_proposal_show_chk;
alter table projects add constraint projects_proposal_show_chk
  check (proposal_show in ('lump', 'section', 'itemized'));

create table if not exists estimate_sections (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  name text not null,
  sort_order int not null default 0,
  is_default boolean not null default false
);
create unique index if not exists estimate_sections_project_name_idx
  on estimate_sections (project_id, lower(btrim(name)));
create index if not exists estimate_sections_project_idx
  on estimate_sections (project_id, sort_order, id);

alter table line_items add column if not exists estimate_section_id int references estimate_sections(id) on delete set null;
create index if not exists line_items_estimate_section_idx
  on line_items (estimate_section_id) where estimate_section_id is not null;

alter table job_materials add column if not exists section text not null default '';

-- Marker for the rows this file inserts, and for the two updates of rows
-- that were already there. Re-running inserts nothing that is already marked.
create table if not exists crok_0174_row (
  kind text not null,
  row_id int not null,
  action text not null check (action in ('insert', 'update')),
  primary key (kind, row_id, action)
);

with ins as (
insert into estimate_sections (user_id, project_id, name, sort_order, is_default)
select p.user_id, p.id, g.name, g.ord, false
  from projects p
  join (
    values
      ('Labor', 0),
      ('Material', 1),
      ('Equipment', 2),
      ('Subcontract', 3),
      ('Freight', 4),
      ('Permits & Fees', 5),
      ('Rental', 6),
      ('Demo', 7),
      ('Mobilization', 8),
      ('Travel', 9),
      ('Supervision', 10),
      ('Consumables', 11),
      ('Cleanup', 12),
      ('Bond', 13),
      ('Misc', 14)
  ) as g(name, ord) on true
 where exists (
   select 1 from line_items li
    where li.project_id = p.id
      and (li.section = g.name or li.section like g.name || ' %')
 )
   and not exists (
     select 1 from estimate_sections s
      where s.project_id = p.id and lower(btrim(s.name)) = lower(g.name)
   )
 returning id
)
insert into crok_0174_row (kind, row_id, action)
select 'estimate_section', id, 'insert' from ins
on conflict do nothing;

update estimate_sections s
   set is_default = true
 where not s.is_default
   and s.id = (
     select x.id from estimate_sections x
      where x.project_id = s.project_id
      order by x.sort_order, x.id
      limit 1
   )
   and not exists (
     select 1 from estimate_sections d
      where d.project_id = s.project_id and d.is_default and d.id <> s.id
   );

update line_items li
   set estimate_section_id = picked.id
  from (
    select distinct on (li2.id) li2.id as line_id, s.id
      from line_items li2
      join estimate_sections s
        on s.project_id = li2.project_id
       and (li2.section = s.name or li2.section like s.name || ' %')
     where li2.estimate_section_id is null
     order by li2.id, char_length(s.name) desc, s.id
  ) picked
 where li.id = picked.line_id;

-- Copy each combined won row into an accepted estimate. The job row is not rewritten
-- except for source_estimate_id, which is a new column and starts null.
do $$
declare
  job record;
  archive_id int;
  lst record;
  new_list int;
  erev record;
  new_rev int;
  sec record;
  new_sec int;
begin
  create temp table if not exists _crok_0174_list (
    old_id int primary key,
    new_id int not null
  ) on commit drop;
  create temp table if not exists _crok_0174_sec (
    old_id int primary key,
    new_id int not null
  ) on commit drop;

  for job in
    select *
      from projects p
     where p.status <> 'estimate'
       and nullif(btrim(p.estimate_number), '') is not null
       and p.number is distinct from btrim(p.estimate_number)
       and p.source_estimate_id is null
       and not exists (
         select 1 from projects o
          where o.user_id = p.user_id
            and o.id <> p.id
            and o.number = btrim(p.estimate_number)
       )
     order by p.id
  loop
    insert into projects (
      user_id, year, seq, number, name, client, description,
      overhead_pct, profit_pct, tax_pct, tax_exempt,
      print_show_parts, print_show_notes, print_show_sigs, print_valid_days,
      status, pm_owner, pm_notes, terms_id, business_pct, business_tabs,
      print_logo_id, accred_logo_ids, accred_placement, created_by, is_test,
      crm_account_id, revised_from, bid_state, proposal_show, created_at
    )
    select
      user_id, year, seq, btrim(estimate_number), name, client, description,
      overhead_pct, profit_pct, tax_pct, tax_exempt,
      print_show_parts, print_show_notes, print_show_sigs, print_valid_days,
      'estimate', pm_owner, pm_notes, terms_id, business_pct, business_tabs,
      print_logo_id, accred_logo_ids, accred_placement, created_by, is_test,
      crm_account_id, revised_from, 'draft', proposal_show, created_at
      from projects
     where id = job.id
    returning id into archive_id;

    insert into crok_0174_row (kind, row_id, action)
    values ('project', archive_id, 'insert')
    on conflict do nothing;

    delete from _crok_0174_list;
    delete from _crok_0174_sec;
    for sec in
      select id, user_id, name, sort_order, is_default
        from estimate_sections
       where project_id = job.id
       order by sort_order, id
    loop
      insert into estimate_sections (user_id, project_id, name, sort_order, is_default)
      values (sec.user_id, archive_id, sec.name, sec.sort_order, sec.is_default)
      returning id into new_sec;
      insert into _crok_0174_sec (old_id, new_id) values (sec.id, new_sec);
      insert into crok_0174_row (kind, row_id, action)
      values ('estimate_section', new_sec, 'insert')
      on conflict do nothing;
    end loop;
    for lst in
      select id, user_id, name, sort_order, created_by
        from part_lists
       where project_id = job.id
       order by id
    loop
      insert into part_lists (user_id, project_id, name, sort_order, created_by)
      values (lst.user_id, archive_id, lst.name, lst.sort_order, lst.created_by)
      returning id into new_list;
      insert into _crok_0174_list (old_id, new_id) values (lst.id, new_list);
      insert into crok_0174_row (kind, row_id, action)
      values ('part_list', new_list, 'insert')
      on conflict do nothing;
    end loop;

    with ins as (
      insert into line_items (
        user_id, project_id, section, part_number, description, qty, unit, unit_cost, sort_order,
        part_list_id, line_notes, purchased, purchased_at, purchased_by, source_format, estimate_section_id
      )
      select
        user_id, archive_id, section, part_number, description, qty, unit, unit_cost, sort_order,
        (select m.new_id from _crok_0174_list m where m.old_id = li.part_list_id),
        line_notes, purchased, purchased_at, purchased_by, source_format,
        (select m.new_id from _crok_0174_sec m where m.old_id = li.estimate_section_id)
        from line_items li
       where li.project_id = job.id
       order by li.sort_order, li.id
      returning id
    )
    insert into crok_0174_row (kind, row_id, action)
    select 'line_item', id, 'insert' from ins
    on conflict do nothing;

    with ins as (
    insert into attachments (
      user_id, project_id, filename, content_type, size, is_text, data, created_at,
      storage_key, volume_id, volume_key, file_sha256
    )
    select
      user_id, archive_id, filename, content_type, size, is_text, data, created_at,
      storage_key, volume_id, volume_key, file_sha256
      from attachments
     where project_id = job.id
     order by id
    returning id
    )
    insert into crok_0174_row (kind, row_id, action)
    select 'attachment', id, 'insert' from ins
    on conflict do nothing;

    with ins as (
    insert into shop_files (
      user_id, filename, content_type, size, data, doc_class, rev, status,
      pocket_id, project_id, field_job_id, supersedes_id, shop_id, host_id, sha256, moved_at,
      created_by, created_at, locked_by, locked_at, issued_by, issued_at, volume_id, volume_shop
    )
    select
      user_id, filename, content_type, size, data, doc_class, rev, status,
      pocket_id, archive_id, null, supersedes_id, shop_id, host_id, sha256, moved_at,
      created_by, created_at, locked_by, locked_at, issued_by, issued_at, volume_id, volume_shop
      from shop_files
     where project_id = job.id
     order by id
    returning id
    )
    insert into crok_0174_row (kind, row_id, action)
    select 'shop_file', id, 'insert' from ins
    on conflict do nothing;

    for erev in
      select id, user_id, rev, status, notes, baseline, snapshot, published_at, published_by
        from estimate_revisions
       where project_id = job.id
       order by rev, id
    loop
      insert into estimate_revisions (
        user_id, project_id, rev, status, notes, baseline, snapshot, published_at, published_by
      )
      values (
        erev.user_id, archive_id, erev.rev, erev.status, erev.notes, erev.baseline, erev.snapshot,
        erev.published_at, erev.published_by
      )
      returning id into new_rev;

      insert into crok_0174_row (kind, row_id, action)
      values ('estimate_revision', new_rev, 'insert')
      on conflict do nothing;

      with ins as (
        insert into estimate_signoffs (
          revision_id, project_id, status, amount, band_from, decided_by, decided_at, reason
        )
        select new_rev, archive_id, status, amount, band_from, decided_by, decided_at, reason
          from estimate_signoffs
         where revision_id = erev.id
        returning id
      )
      insert into crok_0174_row (kind, row_id, action)
      select 'estimate_signoff', id, 'insert' from ins
      on conflict do nothing;
    end loop;

    update projects set bid_state = 'accepted' where id = archive_id and bid_state = 'draft';
    update projects set source_estimate_id = archive_id where id = job.id and source_estimate_id is null;
    insert into crok_0174_row (kind, row_id, action)
    values ('project_link', job.id, 'update')
    on conflict do nothing;
  end loop;
end
$$;

-- A published bid that is still an estimate stops taking edits. The row's
-- proposal columns are not part of this update. Only rows that were still
-- draft are marked, so a second run does not record them again.
with upd as (
  update projects p
     set bid_state = 'published'
   where p.status = 'estimate'
     and p.bid_state = 'draft'
     and exists (
       select 1 from estimate_revisions r
        where r.project_id = p.id
          and r.status in ('published', 'purchased')
     )
  returning p.id
)
insert into crok_0174_row (kind, row_id, action)
select 'project_published', id, 'update' from upd
on conflict do nothing;

drop trigger if exists estimate_sections_accepted_estimate_frozen on estimate_sections;
create trigger estimate_sections_accepted_estimate_frozen
  before insert or update or delete on estimate_sections
  for each row execute function crok_accepted_estimate_frozen();

-- Roll back the data this file added. Do not run this as part of migrate.
-- Run it by hand, in one transaction, only if the copies have not been edited
-- since deploy. It deletes rows listed in crok_0174_row and clears the two
-- updates of rows that already existed. New columns and the trigger stay.
--
-- begin;
-- delete from estimate_signoffs
--  where id in (select row_id from crok_0174_row where kind = 'estimate_signoff' and action = 'insert');
-- delete from estimate_revisions
--  where id in (select row_id from crok_0174_row where kind = 'estimate_revision' and action = 'insert');
-- delete from shop_files
--  where id in (select row_id from crok_0174_row where kind = 'shop_file' and action = 'insert');
-- delete from attachments
--  where id in (select row_id from crok_0174_row where kind = 'attachment' and action = 'insert');
-- delete from line_items
--  where id in (select row_id from crok_0174_row where kind = 'line_item' and action = 'insert');
-- delete from part_lists
--  where id in (select row_id from crok_0174_row where kind = 'part_list' and action = 'insert');
-- delete from estimate_sections
--  where id in (select row_id from crok_0174_row where kind = 'estimate_section' and action = 'insert');
-- update projects set source_estimate_id = null
--  where id in (select row_id from crok_0174_row where kind = 'project_link' and action = 'update');
-- update projects set bid_state = 'draft'
--  where bid_state = 'published'
--    and id in (select row_id from crok_0174_row where kind = 'project_published' and action = 'update');
-- delete from projects
--  where id in (select row_id from crok_0174_row where kind = 'project' and action = 'insert');
-- delete from crok_0174_row;
-- commit;
