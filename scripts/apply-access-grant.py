from pathlib import Path
p = Path("src/lib/access.ts")
content = p.read_text()
needle = """  await sql.query(
    `update employee_access a
     set access = 'edit'
     from employees e
     where a.employee_id = e.id
       and a.module_id = 'time'
       and a.access = 'none'
       and e.role in ('estimator', 'chief_estimator', 'viewer', 'admin')`,
  );
  for (const slug of ["estimator", "chief_estimator", "viewer"] as const) {"""
insert = """  await sql.query(
    `update employee_access a
     set access = 'edit'
     from employees e
     where a.employee_id = e.id
       and a.module_id = 'time'
       and a.access = 'none'
       and e.role in ('estimator', 'chief_estimator', 'viewer', 'admin')`,
  );
  for (const slug of ["owner", "developer"] as const) {
    const row = await sql.query<{ defaults: string }>(
      `select defaults from shop_roles where shop_id = $1 and slug = $2 limit 1`,
      [shopId, slug],
    );
    if (!row[0]) continue;
    const cur = parseDefaults(row[0].defaults);
    if (cur.account !== "admin") {
      cur.account = "admin";
      await sql.query(`update shop_roles set defaults = $1 where shop_id = $2 and slug = $3`, [
        JSON.stringify(cur),
        shopId,
        slug,
      ]);
    }
  }
  await sql.query(
    `insert into employee_access (employee_id, module_id, access)
     select e.id, 'account', 'admin'
     from employees e
     where e.active = true
       and (
         e.role in ('owner', 'developer')
         or exists (
           select 1 from employee_access o
           where o.employee_id = e.id and o.access <> 'none'
         )
       )
     on conflict (employee_id, module_id) do update set access = 'admin'
     where employee_access.access = 'none'`,
  );
  for (const slug of ["estimator", "chief_estimator", "viewer"] as const) {"""
if 'for (const slug of ["owner", "developer"] as const)' in content:
    print("grant already present")
elif needle not in content:
    raise SystemExit("needle missing")
else:
    p.write_text(content.replace(needle, insert, 1))
    print("grant inserted")
