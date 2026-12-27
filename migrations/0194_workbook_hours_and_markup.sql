-- Workbook Eng hours again, and estimate markup that keeps today's totals.
-- 0193 already filled eng_hours where it was 0. A re-import writes part_hours
-- after that file has run, so this file runs the same fill once more.
-- The import commit runs it again for the part numbers it just wrote.
-- A line that already has Eng hours is left alone. Nothing is deleted.
--
-- Overhead, profit, and the business multiplier can be a rate or a fixed
-- dollar amount. Existing rows stay on rate, so the percent math is unchanged.
-- The multiplier moves onto each estimate section. Material and Labor start
-- off. A section that the old entire-job or tab multiplier already hit keeps
-- business_rest, so those lines still receive it.
-- Tax on an existing estimate stays on the full marked-up subtotal.
-- A new estimate uses its office rate and can limit tax to Material and Labor.
-- Office tax rate is the per-location default. 0.0825 is 8.25%.

alter table projects add column if not exists overhead_mode text not null default 'rate';
alter table projects add column if not exists overhead_amount double precision not null default 0;
alter table projects add column if not exists profit_mode text not null default 'rate';
alter table projects add column if not exists profit_amount double precision not null default 0;
alter table projects add column if not exists business_mode text not null default 'rate';
alter table projects add column if not exists business_amount double precision not null default 0;
alter table projects add column if not exists business_from_sections boolean not null default false;
alter table projects add column if not exists tax_scope text not null default 'subtotal';
alter table projects add column if not exists tax_material boolean not null default true;
alter table projects add column if not exists tax_labor boolean not null default false;

alter table projects drop constraint if exists projects_overhead_mode_chk;
alter table projects add constraint projects_overhead_mode_chk check (overhead_mode in ('rate', 'fixed'));
alter table projects drop constraint if exists projects_profit_mode_chk;
alter table projects add constraint projects_profit_mode_chk check (profit_mode in ('rate', 'fixed'));
alter table projects drop constraint if exists projects_business_mode_chk;
alter table projects add constraint projects_business_mode_chk check (business_mode in ('rate', 'fixed'));
alter table projects drop constraint if exists projects_tax_scope_chk;
alter table projects add constraint projects_tax_scope_chk check (tax_scope in ('subtotal', 'lines'));

alter table print_prefs add column if not exists overhead_mode text not null default 'rate';
alter table print_prefs add column if not exists overhead_amount double precision not null default 0;
alter table print_prefs add column if not exists profit_mode text not null default 'rate';
alter table print_prefs add column if not exists profit_amount double precision not null default 0;
alter table print_prefs add column if not exists business_mode text not null default 'rate';
alter table print_prefs add column if not exists business_amount double precision not null default 0;
alter table print_prefs add column if not exists tax_material boolean not null default true;
alter table print_prefs add column if not exists tax_labor boolean not null default false;

-- 0174 creates estimate_sections. A check that applies every later file
-- first, then 0174, must not fail here. A normal apply already has the table.
do $$
begin
  if to_regclass('public.estimate_sections') is null then
    return;
  end if;
  alter table estimate_sections add column if not exists business_pct double precision not null default 0;
  alter table estimate_sections add column if not exists business_material boolean not null default false;
  alter table estimate_sections add column if not exists business_labor boolean not null default false;
  alter table estimate_sections add column if not exists business_rest boolean not null default false;
  alter table estimate_sections add column if not exists locked boolean not null default false;
end $$;

alter table office_locations add column if not exists tax_pct double precision not null default 0.0825;

do $$
declare r record;
begin
  for r in
    select conname from pg_constraint
    where conrelid = 'shop_import_batches'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%status%'
  loop
    execute format('alter table shop_import_batches drop constraint %I', r.conname);
  end loop;
end $$;

alter table shop_import_batches add constraint shop_import_batches_status_check
  check (status in ('staged', 'committing', 'committed', 'discarded', 'undone', 'failed'));

-- Copy the old job-level multiplier onto the sections it already hit.
-- Skipped when 0174 has not created the table yet.
do $$
begin
  if to_regclass('public.estimate_sections') is null then
    return;
  end if;
  update estimate_sections s
  set
    business_pct = p.business_pct,
    business_material = lower(btrim(s.name)) = 'material' or lower(btrim(s.name)) like 'material %',
    business_labor = lower(btrim(s.name)) = 'labor' or lower(btrim(s.name)) like 'labor %',
    business_rest = lower(btrim(s.name)) <> 'material'
      and lower(btrim(s.name)) not like 'material %'
      and lower(btrim(s.name)) <> 'labor'
      and lower(btrim(s.name)) not like 'labor %'
  from projects p
  where p.id = s.project_id
    and p.business_from_sections = false
    and coalesce(p.business_pct, 0) > 0
    and s.business_pct = 0
    and s.business_material = false
    and s.business_labor = false
    and s.business_rest = false
    and (
      coalesce(p.business_tabs, '[]') in ('[]', '')
      or position('"' || s.name || '"' in p.business_tabs) > 0
      or (
        (lower(btrim(s.name)) = 'material' or lower(btrim(s.name)) like 'material %')
        and position('"Material"' in p.business_tabs) > 0
      )
      or (
        (lower(btrim(s.name)) = 'labor' or lower(btrim(s.name)) like 'labor %')
        and position('"Labor"' in p.business_tabs) > 0
      )
    );
end $$;

update projects
set business_from_sections = true
where business_from_sections = false
  and coalesce(business_pct, 0) > 0;

update line_items li
set eng_hours = picked.hours
from (
  select distinct on (li2.id)
    li2.id,
    coalesce(
      nullif((
        select ph.hours
        from part_hours ph
        join hour_types ht on ht.id = ph.hour_type_id
          and (lower(btrim(ht.code)) = 'eng' or upper(btrim(ht.source_column)) = 'DA')
        where ph.part_id = p.id
          and (ph.company_id = p.user_id or ht.company_id = p.user_id)
        order by case when lower(btrim(ht.code)) = 'eng' then 0 else 1 end, ph.id
        limit 1
      ), 0),
      (
        select coalesce(sum(m.qty * coalesce(child_eng.hours, 0)), 0)
        from assembly_members m
        join parts child on child.id = m.component_id
        left join lateral (
          select ph.hours
          from part_hours ph
          join hour_types ht on ht.id = ph.hour_type_id
            and (lower(btrim(ht.code)) = 'eng' or upper(btrim(ht.source_column)) = 'DA')
          where ph.part_id = child.id
            and (ph.company_id = child.user_id or ht.company_id = child.user_id)
          order by case when lower(btrim(ht.code)) = 'eng' then 0 else 1 end, ph.id
          limit 1
        ) child_eng on true
        where m.user_id = p.user_id and m.assembly_id = p.id
      ),
      0
    ) as hours
  from line_items li2
  join parts p
    on p.user_id = li2.user_id
   and btrim(coalesce(li2.part_number, '')) <> ''
   and lower(p.part_number) = lower(btrim(li2.part_number))
  where coalesce(li2.eng_hours, 0) = 0
  order by li2.id, coalesce(p.is_assembly, false) desc, p.id
) picked
where li.id = picked.id
  and coalesce(li.eng_hours, 0) = 0
  and picked.hours > 0;
