-- Estimate sign-off (approval by dollar band before an estimate is accepted into a job), the
-- Project Manager role's Estimate access, and the race fixes on accept and publish.
-- Additive and idempotent. Existing data is only changed where noted (PM access raised to edit;
-- a later duplicate field job for the same estimate revision leaves the shop's unique indexes).

-- 1. Settings: estimate sign-off on/off and the dollar bands, on the existing approvals settings.
--    A band applies from its "from" amount (inclusive) up to the next band. One sign-off from anyone
--    the band (or a higher band) lists is enough. Roles are role slugs or names; people are user ids.
alter table approval_settings add column if not exists estimates boolean not null default true;
alter table approval_settings add column if not exists estimate_bands jsonb not null default
  '[{"from":25000,"roles":["project_manager","chief_estimator"],"people":[]},{"from":100000,"roles":["owner","admin"],"people":[]}]'::jsonb;

-- 2. Who wrote and who published an estimate (nobody signs off their own).
alter table projects add column if not exists created_by text;
create table if not exists estimate_revisions (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  rev int not null,
  status text not null default 'published',
  notes text not null default '',
  baseline double precision not null default 0,
  snapshot text not null default '{}',
  published_at timestamptz not null default now()
);
create unique index if not exists estimate_revisions_project_rev_idx on estimate_revisions (project_id, rev);
alter table estimate_revisions add column if not exists published_by text;

-- 3. One decision per published revision. Re-publishing makes a new revision, which needs its own.
create table if not exists estimate_signoffs (
  id serial primary key,
  revision_id int not null references estimate_revisions(id) on delete cascade,
  project_id int not null references projects(id) on delete cascade,
  status text not null check (status in ('approved', 'rejected')),
  amount double precision not null default 0,
  band_from double precision not null default 0,
  decided_by text not null,
  decided_at timestamptz not null default now(),
  reason text not null default ''
);
create unique index if not exists estimate_signoffs_revision_uidx on estimate_signoffs (revision_id);
create index if not exists estimate_signoffs_project_idx on estimate_signoffs (project_id);

-- 4. One field job per estimate revision per shop (accepting twice at once opened two jobs).
--    Any existing later duplicate drops out of the shop indexes (shop_id null), like 0077.
update field_jobs f set shop_id = null
 where f.shop_id is not null and f.source_ref <> '' and exists (
   select 1 from field_jobs g
    where g.shop_id = f.shop_id and g.source_ref = f.source_ref and g.source_rev = f.source_rev and g.id < f.id);
create unique index if not exists field_jobs_shop_source_uidx
  on field_jobs (shop_id, source_ref, source_rev) where shop_id is not null and source_ref <> '';

-- 5. Project Managers create and edit estimates. Raise (never lower) Estimate to edit on any role
--    named Project Manager, and on the people in it.
-- shop_roles is created by the app (ensureAccess), not by an earlier migration, so a fresh
-- database skips this. Production has the table. Migration 0026 already leaves a row alone when
-- defaults is not JSON; one statement that casts every Project Manager row aborts the whole
-- migration on the first bad row, and every later request that opens the database fails with it.
do $$
declare
  role_row record;
  j jsonb;
begin
  if to_regclass('public.shop_roles') is not null then
    for role_row in
      select shop_id, slug, defaults
        from shop_roles
       where lower(label) like '%project manager%' or lower(slug) ~ '^project[-_ ]?manager'
    loop
      begin
        j := coalesce(nullif(role_row.defaults, ''), '{}')::jsonb;
        if jsonb_typeof(j) = 'object' and coalesce(j ->> 'estimate', 'none') in ('none', 'view') then
          update shop_roles
             set defaults = (j || '{"estimate":"edit"}'::jsonb)::text
           where shop_id = role_row.shop_id and slug = role_row.slug;
        end if;
      exception when others then
        -- Unparseable defaults: leave the row. One bad role must not take the site down.
        null;
      end;
    end loop;
  end if;
  if to_regclass('public.employee_access') is not null and to_regclass('public.employees') is not null
     and to_regclass('public.shop_roles') is not null then
    update employee_access a set access = 'edit'
      from employees e
      left join shop_roles r on r.shop_id = e.shop_id and r.slug = e.role
     where a.employee_id = e.id and a.module_id = 'estimate' and a.access in ('none', 'view')
       and (lower(coalesce(r.label, '')) like '%project manager%' or lower(e.role) ~ '^project[-_ ]?manager');
  end if;
end $$;
