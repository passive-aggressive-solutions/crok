-- 0094. 0092 and 0093 belong to other open changes.
--
-- employee_access has no created_at, and 0091 wrote no marker on the rows it
-- inserted. A real owner in the sample shop (prod employee 1) received 12
-- extra admin grants because 0091 selected by shop. Those rows cannot be
-- told apart from grants someone saved: the same 12 modules at the seed
-- level is also what a person can set. This migration therefore deletes
-- nothing from employee_access. It does not update employee_access either.
-- The owner's account=admin row and every pre-existing grant stay.
--
-- The repair below is the future run of that insert. It targets sample-seed
-- people only (email ending in @sample.invalid, or a known sample user id),
-- never shop membership, and only inserts a module row that is missing.
--
-- chief_estimator role defaults on upgraded installs omit Time. Add time=edit
-- only where the key is absent. An explicit time value on the role, and every
-- per-user employee_access row (including time=none), is left alone.

do $$
declare
  role_row record;
  j jsonb;
begin
  if to_regclass('public.shop_roles') is not null then
    for role_row in
      select shop_id, slug, defaults
        from shop_roles
       where slug = 'chief_estimator'
    loop
      begin
        j := coalesce(nullif(btrim(role_row.defaults), ''), '{}')::jsonb;
        if jsonb_typeof(j) = 'object' and not (j ? 'time') then
          update shop_roles
             set defaults = (j || jsonb_build_object('time', 'edit'))::text
           where shop_id = role_row.shop_id and slug = role_row.slug;
        end if;
      exception when others then
        -- Unparseable defaults: leave the row.
        null;
      end;
    end loop;
  end if;
end $$;

insert into employee_access (employee_id, module_id, access)
select e.id, v.module_id, v.access
from employees e
join (
  values
    ('owner', 'estimate', 'admin'),
    ('owner', 'job', 'admin'),
    ('owner', 'time', 'admin'),
    ('owner', 'recruit', 'admin'),
    ('owner', 'account', 'admin'),
    ('owner', 'report', 'admin'),
    ('owner', 'expense', 'admin'),
    ('owner', 'material', 'admin'),
    ('owner', 'manufacture', 'admin'),
    ('owner', 'storage', 'admin'),
    ('owner', 'chat', 'admin'),
    ('owner', 'mail', 'admin'),
    ('owner', 'crok', 'admin'),
    ('developer', 'estimate', 'admin'),
    ('developer', 'job', 'admin'),
    ('developer', 'time', 'admin'),
    ('developer', 'recruit', 'admin'),
    ('developer', 'account', 'admin'),
    ('developer', 'report', 'admin'),
    ('developer', 'expense', 'admin'),
    ('developer', 'material', 'admin'),
    ('developer', 'manufacture', 'admin'),
    ('developer', 'storage', 'admin'),
    ('developer', 'chat', 'admin'),
    ('developer', 'mail', 'admin'),
    ('developer', 'crok', 'admin'),
    ('admin', 'estimate', 'edit'),
    ('admin', 'job', 'edit'),
    ('admin', 'time', 'edit'),
    ('admin', 'recruit', 'edit'),
    ('admin', 'account', 'edit'),
    ('admin', 'report', 'edit'),
    ('admin', 'expense', 'edit'),
    ('admin', 'material', 'edit'),
    ('admin', 'manufacture', 'edit'),
    ('admin', 'storage', 'edit'),
    ('admin', 'chat', 'edit'),
    ('admin', 'mail', 'edit'),
    ('admin', 'crok', 'none'),
    ('it_admin', 'estimate', 'view'),
    ('it_admin', 'job', 'view'),
    ('it_admin', 'time', 'view'),
    ('it_admin', 'recruit', 'none'),
    ('it_admin', 'account', 'none'),
    ('it_admin', 'report', 'view'),
    ('it_admin', 'expense', 'none'),
    ('it_admin', 'material', 'view'),
    ('it_admin', 'manufacture', 'none'),
    ('it_admin', 'storage', 'view'),
    ('it_admin', 'chat', 'view'),
    ('it_admin', 'mail', 'none'),
    ('it_admin', 'crok', 'none'),
    ('it', 'estimate', 'view'),
    ('it', 'job', 'none'),
    ('it', 'time', 'none'),
    ('it', 'recruit', 'none'),
    ('it', 'account', 'none'),
    ('it', 'report', 'view'),
    ('it', 'expense', 'none'),
    ('it', 'material', 'none'),
    ('it', 'manufacture', 'none'),
    ('it', 'storage', 'none'),
    ('it', 'chat', 'view'),
    ('it', 'mail', 'none'),
    ('it', 'crok', 'none'),
    ('chief_estimator', 'estimate', 'admin'),
    ('chief_estimator', 'job', 'edit'),
    ('chief_estimator', 'time', 'edit'),
    ('chief_estimator', 'recruit', 'none'),
    ('chief_estimator', 'account', 'none'),
    ('chief_estimator', 'report', 'view'),
    ('chief_estimator', 'expense', 'none'),
    ('chief_estimator', 'material', 'admin'),
    ('chief_estimator', 'manufacture', 'edit'),
    ('chief_estimator', 'storage', 'view'),
    ('chief_estimator', 'chat', 'edit'),
    ('chief_estimator', 'mail', 'none'),
    ('chief_estimator', 'crok', 'none'),
    ('estimator', 'estimate', 'edit'),
    ('estimator', 'job', 'view'),
    ('estimator', 'time', 'edit'),
    ('estimator', 'recruit', 'none'),
    ('estimator', 'account', 'none'),
    ('estimator', 'report', 'view'),
    ('estimator', 'expense', 'none'),
    ('estimator', 'material', 'view'),
    ('estimator', 'manufacture', 'edit'),
    ('estimator', 'storage', 'view'),
    ('estimator', 'chat', 'edit'),
    ('estimator', 'mail', 'none'),
    ('estimator', 'crok', 'none'),
    ('viewer', 'estimate', 'view'),
    ('viewer', 'job', 'view'),
    ('viewer', 'time', 'edit'),
    ('viewer', 'recruit', 'none'),
    ('viewer', 'account', 'none'),
    ('viewer', 'report', 'view'),
    ('viewer', 'expense', 'none'),
    ('viewer', 'material', 'none'),
    ('viewer', 'manufacture', 'none'),
    ('viewer', 'storage', 'none'),
    ('viewer', 'chat', 'edit'),
    ('viewer', 'mail', 'none'),
    ('viewer', 'crok', 'none'),
    ('project_manager', 'estimate', 'edit'),
    ('project_manager', 'job', 'admin'),
    ('project_manager', 'time', 'edit'),
    ('project_manager', 'recruit', 'none'),
    ('project_manager', 'account', 'none'),
    ('project_manager', 'report', 'view'),
    ('project_manager', 'expense', 'edit'),
    ('project_manager', 'material', 'none'),
    ('project_manager', 'manufacture', 'none'),
    ('project_manager', 'storage', 'edit'),
    ('project_manager', 'chat', 'edit'),
    ('project_manager', 'mail', 'none'),
    ('project_manager', 'crok', 'none')
) as v(role, module_id, access)
  on lower(trim(e.role)) = v.role
where (
    lower(coalesce(e.email, '')) like '%@sample.invalid'
    or e.user_id in (
      'sample-owner',
      'sample-admin',
      'sample-it-admin',
      'sample-it',
      'sample-chief',
      'sample-estimator',
      'sample-foreman',
      'sample-dev',
      'sample-pm',
      'sample-lex-owner',
      'sample-lex-est',
      'sample-owner-retired'
    )
  )
  and not exists (
    select 1
    from employee_access a
    where a.employee_id = e.id
      and a.module_id = v.module_id
  );
