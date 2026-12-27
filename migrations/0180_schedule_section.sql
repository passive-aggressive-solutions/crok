-- A schedule row can belong to one estimate section. Null stays a general
-- row (Onsite and the rest). Existing rows are left null.
--
-- Removing a section on a draft keeps the tasks: the link is set null and
-- the row shows with the general schedule. That is the same rule as
-- line_items.estimate_section_id. Dropping the tasks with the section would
-- hide work the shop already dated. A submitted or accepted estimate
-- already refuses section deletes, so this applies while the bid is a draft.
--
-- No freeze trigger on schedule_items. Change orders and the schedule stay
-- writable on a job after the bid is accepted. A section row on a submitted
-- estimate is refused in the server, with the other estimate edits.
--
-- The section table is created in 0174. The foreign key is added only when
-- that table is already there, so a replay that applies this file first
-- still adds the column. 0156 is reserved and unused. 0178 is left unused.
-- Applied once, in basename order, by scripts/migrate.mjs.

alter table schedule_items
  add column if not exists estimate_section_id int;

do $$
begin
  if to_regclass('public.estimate_sections') is null then
    return;
  end if;
  if exists (
    select 1 from pg_constraint
     where conname = 'schedule_items_estimate_section_id_fkey'
  ) then
    return;
  end if;
  alter table schedule_items
    add constraint schedule_items_estimate_section_id_fkey
    foreign key (estimate_section_id)
    references estimate_sections(id)
    on delete set null;
end $$;

create index if not exists schedule_items_section_idx
  on schedule_items (estimate_section_id)
  where estimate_section_id is not null;
