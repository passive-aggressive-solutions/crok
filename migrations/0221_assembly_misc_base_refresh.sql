-- Draft assembly lines store the shop-mode children's cost as misc_base.
-- A zero block adds nothing. A custom percent is scaled so the base times the
-- shop rate is that percent of the child cost. Customer-supplied children are
-- left out. Published and accepted estimates are not updated.
-- 0156 is reserved. 0178 is unused. 0220 is the contract review signers.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

do $base$
begin
  if to_regclass('public.assembly_blocks') is null then
    return;
  end if;
  if to_regclass('public.assembly_members') is null then
    return;
  end if;
  if not exists (
    select 1 from information_schema.columns
     where table_schema = 'public' and table_name = 'line_items' and column_name = 'misc_base'
  ) then
    return;
  end if;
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
             pr.misc_pct as shop_pct,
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
         and coalesce(p.is_assembly, false)
       where pr.status = 'estimate'
         and pr.bid_state = 'draft'
         and btrim(coalesce(li.part_number, '')) <> ''
         and (li.section = 'Material' or li.section like 'Material %')
    ),
    chosen as (
      select line_id, part_id, shop_pct from ranked where rn = 1
    ),
    kids as (
      select c.line_id,
             c.shop_pct,
             m.qty as member_qty,
             ch.unit_cost as child_cost,
             coalesce(m.customer_supplied, false) as supplied,
             coalesce(ch.misc_applies, true) as misc_applies,
             b.id as block_id,
             b.mode as block_mode,
             b.misc_pct as block_pct
        from chosen c
        join assembly_members m on m.assembly_id = c.part_id
        join parts ch on ch.id = m.component_id
        left join assembly_blocks b on b.id = m.block_id
    ),
    rolled as (
      select line_id,
             bool_or(block_id is not null and not supplied and member_qty > 0) as any_block,
             coalesce(sum(
               case
                 when supplied or not (member_qty > 0) then 0
                 when block_id is null then case when misc_applies then member_qty * child_cost else 0 end
                 when block_mode = 'zero' then 0
                 when block_mode = 'rate' and shop_pct > 0 then member_qty * child_cost * coalesce(block_pct, 0) / shop_pct
                 when block_mode = 'rate' then 0
                 else member_qty * child_cost
               end
             ), 0) as base_ext
        from kids
       group by line_id
    )
    update line_items li
       set misc_applies = coalesce(r.base_ext, 0) > 0,
           misc_resolved = true,
           misc_base = coalesce(r.base_ext, 0)
      from chosen c
      join rolled r on r.line_id = c.line_id
     where li.id = c.line_id
       and coalesce(r.any_block, false)
  $refresh$;
end
$base$;
