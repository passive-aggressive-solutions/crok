-- Fill engineering hours on estimate lines that were saved as 0.
-- Own DA / eng hours win. A kit with none of its own uses qty times each sub-part.
-- A line that already has hours is left alone. A line with no matching part is left alone.
-- Shop hours are not touched. Nothing is deleted. A second run changes nothing.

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
