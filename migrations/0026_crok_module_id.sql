-- Round 2 of the BOSS -> CROK rename: the CrokPit module id moves from 'boss' to 'crok'.
-- Idempotent. Every table is guarded because several are created inline by the app.
-- Where a 'crok' row already exists for the same key, it wins and the old 'boss' row is dropped.
-- The app keeps reading 'boss' as 'crok' (normalizeModuleId), so rows written by an old tab are fine.
do $$
declare
  r record;
  j jsonb;
begin
  if to_regclass('employee_access') is not null then
    update employee_access a set module_id = 'crok'
     where a.module_id = 'boss'
       and not exists (
         select 1 from employee_access c where c.employee_id = a.employee_id and c.module_id = 'crok'
       );
    delete from employee_access where module_id = 'boss';
  end if;

  if to_regclass('assistant_prefs') is not null then
    update assistant_prefs a set module_id = 'crok'
     where a.module_id = 'boss'
       and not exists (
         select 1 from assistant_prefs c where c.user_id = a.user_id and c.module_id = 'crok'
       );
    delete from assistant_prefs where module_id = 'boss';
  end if;

  if to_regclass('catalog_prefs') is not null then
    update catalog_prefs a set module_id = 'crok'
     where a.module_id = 'boss'
       and not exists (
         select 1 from catalog_prefs c where c.user_id = a.user_id and c.module_id = 'crok'
       );
    delete from catalog_prefs where module_id = 'boss';
  end if;

  if to_regclass('company_module') is not null then
    update company_module set module_id = 'crok'
     where module_id = 'boss'
       and not exists (select 1 from company_module c where c.module_id = 'crok');
    delete from company_module where module_id = 'boss';
  end if;

  -- Role defaults are JSON text like {"estimate":"edit",...,"boss":"none"}.
  if to_regclass('shop_roles') is not null then
    for r in select id, defaults from shop_roles where defaults like '%"boss"%' loop
      begin
        j := r.defaults::jsonb;
        if jsonb_typeof(j) = 'object' and j ? 'boss' then
          if not (j ? 'crok') then
            j := j || jsonb_build_object('crok', j -> 'boss');
          end if;
          j := j - 'boss';
          update shop_roles set defaults = j::text where id = r.id;
        end if;
      exception when others then
        -- Unparseable defaults: leave the row; the app still reads 'boss' as 'crok'.
        null;
      end;
    end loop;
  end if;
end $$;
