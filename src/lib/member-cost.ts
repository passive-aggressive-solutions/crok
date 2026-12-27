/**
 * Sub-parts total for one catalog row.
 *
 * Correlates to the outer `parts` row. The sum is quantity times each
 * sub-part's cost. It is not written onto that row. An estimate copies
 * parts.unit_cost / list_price. A new line keeps that stored price when it
 * is above zero. Saved lines stay as stored.
 */

export const MEMBER_COST_SELECT = `(
  select coalesce(sum(m.qty * child.unit_cost), 0)
  from assembly_members m
  join parts child on child.id = m.component_id
  where m.user_id = parts.user_id and m.assembly_id = parts.id
    and coalesce(m.customer_supplied, false) = false
)`;

export const MEMBER_COUNT_SELECT = `(
  select count(*)::int
  from assembly_members m
  where m.user_id = parts.user_id and m.assembly_id = parts.id
)`;

/** Qty × each sub-part's install hours. Not written back onto the parent. */
export const MEMBER_HOURS_SELECT = `(
  select coalesce(sum(m.qty * coalesce(child.labor_hours, 0)), 0)
  from assembly_members m
  join parts child on child.id = m.component_id
  where m.user_id = parts.user_id and m.assembly_id = parts.id
)`;

/**
 * Engineering hours for one catalog row. Own DA / eng hours win.
 * A kit with none of its own uses qty times each sub-part's DA / eng hours.
 * Shop hours stay on parts.labor_hours. This is not written back onto the part.
 */
export const ENG_HOURS_SELECT = `coalesce(
  nullif((
    select ph.hours
    from part_hours ph
    join hour_types ht on ht.id = ph.hour_type_id
      and (lower(btrim(ht.code)) = 'eng' or upper(btrim(ht.source_column)) = 'DA')
    where ph.part_id = parts.id
      and (ph.company_id = parts.user_id or ht.company_id = parts.user_id)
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
    where m.user_id = parts.user_id and m.assembly_id = parts.id
  ),
  0
)`;
