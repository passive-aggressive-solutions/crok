-- Every job gets a default cost code, TBD ("Unassigned – recode before submitting").
-- Time can always be charged to it; a week cannot be submitted while any entry uses it.
-- Idempotent: preview builds share the production database.
alter table job_cost_codes add column if not exists is_default boolean not null default false;
create unique index if not exists job_cost_codes_default_uq on job_cost_codes (field_job_id) where is_default;

-- A job that already has a user code named TBD adopts it as the default.
update job_cost_codes c set is_default = true
 where lower(c.code) = 'tbd'
   and not exists (select 1 from job_cost_codes d where d.field_job_id = c.field_job_id and d.is_default);

do $$
begin
  if to_regclass('field_jobs') is not null then
    insert into job_cost_codes (field_job_id, code, description, active, sort_order, is_default, is_test, created_by)
    select f.id, 'TBD', 'Unassigned – recode before submitting', true, 1e9, true,
           coalesce((to_jsonb(f) ->> 'is_test')::boolean, false), 'system'
      from field_jobs f
     where not exists (select 1 from job_cost_codes c where c.field_job_id = f.id and (c.is_default or lower(c.code) = 'tbd'))
    on conflict do nothing;
  end if;
end $$;
