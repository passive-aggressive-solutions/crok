-- Estimate-level miscellaneous allowance on purchased material.
-- misc_pct is a rate: 0.045 is 4.5%. The default 0 adds nothing.
-- A shop default lives on print_prefs and is copied onto a new estimate.
-- misc_applies is per line. It starts false.
-- Backfill is true only for a Material line whose part number matches a
-- catalog part that is not an assembly, and does not also match an assembly
-- with the same number. A blank part, a labor line, no catalog match, or a
-- number that matches both a catalog part and an assembly stays false.
-- The accepted-estimate lock is off only for that flag, then turned back on.
-- The allowance rate stays 0, so a stored total does not change.
-- Additive only. 0156 is reserved. 0178 is unused. 0208 is module dependencies.

alter table projects add column if not exists misc_pct double precision not null default 0;
alter table print_prefs add column if not exists misc_pct double precision not null default 0;
alter table line_items add column if not exists misc_applies boolean not null default false;

do $misc$
begin
  if to_regclass('public.line_items') is null or to_regclass('public.parts') is null then
    return;
  end if;
  if exists (select 1 from pg_trigger where tgname = 'line_items_accepted_estimate_frozen') then
    alter table line_items disable trigger line_items_accepted_estimate_frozen;
  end if;

  update line_items li
     set misc_applies = true
   where (li.section = 'Material' or li.section like 'Material %')
     and btrim(coalesce(li.part_number, '')) <> ''
     and exists (
       select 1 from parts p
        where p.user_id = li.user_id
          and lower(btrim(p.part_number)) = lower(btrim(li.part_number))
          and coalesce(p.is_assembly, false) = false
     )
     and not exists (
       select 1 from parts p
        where p.user_id = li.user_id
          and lower(btrim(p.part_number)) = lower(btrim(li.part_number))
          and coalesce(p.is_assembly, false) = true
     );

  if exists (select 1 from pg_trigger where tgname = 'line_items_accepted_estimate_frozen') then
    alter table line_items enable trigger line_items_accepted_estimate_frozen;
  end if;
end
$misc$;
