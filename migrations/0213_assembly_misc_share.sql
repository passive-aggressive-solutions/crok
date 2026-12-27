-- Draft assembly lines store the children's misc share of the line unit
-- price, not the catalog dollars of those children. A stored assembly price
-- can be far below the member rollup, and the allowance was using the rollup.
-- The base is never above the line unit price.
-- Submitted, published, and accepted lines stay as stored. Jobs stay as stored.
-- 0156 is reserved. 0178 is unused. 0212 is the draft rate and the first recompute.

do $share$
begin
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'projects' and column_name = 'bid_state'
  ) then
    return;
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'line_items' and column_name = 'misc_base'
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
             coalesce(bool_or(
               coalesce(ch.misc_applies, true) and not coalesce(m.customer_supplied, false)
             ), false) as any_on,
             coalesce(sum(
               case when not coalesce(m.customer_supplied, false) then m.qty * ch.unit_cost else 0 end
             ), 0) as all_ext,
             coalesce(sum(
               case
                 when coalesce(ch.misc_applies, true) and not coalesce(m.customer_supplied, false)
                 then m.qty * ch.unit_cost
                 else 0
               end
             ), 0) as misc_ext
        from chosen c
        join assembly_members m on m.assembly_id = c.part_id
        join parts ch on ch.id = m.component_id
       where c.is_assembly
       group by c.line_id
    )
    update line_items li
       set misc_applies = case when c.is_assembly then coalesce(b.any_on, false) else c.misc_applies end,
           misc_base = case
             when not c.is_assembly then null
             when coalesce(b.any_on, false) and coalesce(b.all_ext, 0) > 0 and li.unit_cost > 0
               then least(li.unit_cost, li.unit_cost * least(1, b.misc_ext / b.all_ext))
             else 0
           end
      from chosen c
      left join child_base b on b.line_id = c.line_id
     where li.id = c.line_id
  $refresh$;
end
$share$;
