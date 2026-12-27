/**
 * Assembly cost and labor rollup.
 * Material skips customer-supplied members. Labor hours include every member.
 * The SQL is one statement so a request never changes the schema.
 */

export const ASSEMBLY_ROLLUP_SQL = `update parts set
  unit_cost = coalesce((
    select sum(m.qty * c.unit_cost)
    from assembly_members m
    join parts c on c.id = m.component_id
    where m.assembly_id = $1 and coalesce(m.customer_supplied, false) = false
  ), 0),
  list_price = coalesce((
    select sum(m.qty * c.unit_cost)
    from assembly_members m
    join parts c on c.id = m.component_id
    where m.assembly_id = $1 and coalesce(m.customer_supplied, false) = false
  ), 0),
  labor_hours = coalesce((
    select sum(m.qty * coalesce(c.labor_hours, 0))
    from assembly_members m
    join parts c on c.id = m.component_id
    where m.assembly_id = $1
  ), 0)
where id = $1`;
