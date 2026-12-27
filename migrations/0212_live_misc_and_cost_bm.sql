-- A draft estimate with a misc rate of 0 moves to 4.5%.
-- A submitted, published, or accepted estimate stays at its stored rate.
-- A job (won, active, or closed) stays at its stored rate.
-- The revision snapshot in estimate_revisions is not rewritten.
-- Draft assembly lines are re-derived from the children's flags. A published
-- or accepted line is left as stored.
-- estimate_cost_rows.bm_pct stays. Totals no longer add it. 0156 is reserved.
-- 0178 is unused. 0211 is the catalog flag.

do $rate$
declare
  n integer := 0;
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'projects' and column_name = 'bid_state'
  ) then
    return;
  end if;
  update projects
     set misc_pct = 0.045
   where status = 'estimate'
     and bid_state = 'draft'
     and misc_pct = 0;
  get diagnostics n = row_count;
  raise notice '0212 misc rate estimates updated: %', n;
end
$rate$;

do $lines$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'projects' and column_name = 'bid_state'
  ) then
    return;
  end if;
  execute $refresh$
    with ranked as (
      select li.id as line_id,
             p.id as part_id,
             coalesce(p.is_assembly, false) as is_assembly,
             coalesce(p.misc_applies, true) as misc_applies,
             row_number() over (
               partition by li.id
               order by (
                 select count(*) from assembly_members m
                  where m.user_id = p.user_id and m.assembly_id = p.id
               ) desc, p.id
             ) as rn
        from line_items li
        join projects pr on pr.id = li.project_id
        join parts p
          on p.user_id = li.user_id
         and lower(btrim(p.part_number)) = lower(btrim(li.part_number))
       where pr.status = 'estimate'
         and pr.bid_state = 'draft'
         and btrim(coalesce(li.part_number, '')) <> ''
         and (li.section = 'Material' or li.section like 'Material %')
    ),
    chosen as (
      select line_id, part_id, is_assembly, misc_applies from ranked where rn = 1
    ),
    child_base as (
      select c.line_id,
             coalesce(bool_or(coalesce(ch.misc_applies, true)), false) as any_on,
             coalesce(sum(case when coalesce(ch.misc_applies, true) then m.qty * ch.unit_cost else 0 end), 0) as base
        from chosen c
        join assembly_members m on m.assembly_id = c.part_id
        join parts ch on ch.id = m.component_id
       where c.is_assembly
       group by c.line_id
    )
    update line_items li
       set misc_applies = case when c.is_assembly then coalesce(b.any_on, false) else c.misc_applies end,
           misc_base = case when c.is_assembly then coalesce(b.base, 0) else null end
      from chosen c
      left join child_base b on b.line_id = c.line_id
     where li.id = c.line_id
  $refresh$;
end
$lines$;
