-- Race-safe job numbers (E2E round 2, bugs 5 and 6).
-- field_jobs gets a shop_id. Two field jobs on one shop can no longer share a number in a year:
-- a partial unique index on (shop_id, year, number) where shop_id is set. New jobs opened from an
-- accepted estimate always set shop_id. Sample jobs (seeded per user with fixed numbers) keep
-- shop_id null, so they never trip the index. If existing data already has a duplicate, the
-- oldest row keeps its shop_id and later copies stay null (left out of the index, numbers not
-- changed), so this cannot fail on existing data. Production had no duplicates on 2026-10-15.
-- projects already has a unique index on (user_id, number); createJob now retries on conflict.
-- Additive only.

create table if not exists field_jobs (
  id serial primary key,
  user_id text not null,
  number text not null,
  name text not null,
  client text not null default '',
  industry text not null default 'General',
  source_ref text not null default '',
  source_rev int not null default 0,
  snapshot text not null default '{}',
  created_at timestamptz not null default now()
);
alter table field_jobs add column if not exists year int;
alter table field_jobs add column if not exists shop_id text;

update field_jobs set year = extract(year from (created_at at time zone 'America/New_York'))::int
 where year is null;

do $$
begin
  if to_regclass('public.employees') is not null then
    with mapped as (
      select f.id,
             coalesce(
               (select e.shop_id from employees e
                 where e.user_id = f.user_id and coalesce(e.shop_id, '') <> ''
                 order by e.active desc nulls last limit 1),
               f.user_id) as shop
        from field_jobs f
       where f.shop_id is null and f.snapshot not like '{"sample":true%'
    ), ranked as (
      select m.id, m.shop,
             row_number() over (partition by m.shop, f.year, f.number order by f.id) as rn
        from mapped m join field_jobs f on f.id = m.id
    )
    update field_jobs f set shop_id = r.shop from ranked r
     where f.id = r.id and r.rn = 1
       and not exists (select 1 from field_jobs g where g.shop_id = r.shop and g.year is not distinct from f.year and g.number = f.number);
  else
    with ranked as (
      select id, row_number() over (partition by user_id, year, number order by id) as rn
        from field_jobs where shop_id is null and snapshot not like '{"sample":true%'
    )
    update field_jobs f set shop_id = f.user_id from ranked r
     where f.id = r.id and r.rn = 1
       and not exists (select 1 from field_jobs g where g.shop_id = f.user_id and g.year is not distinct from f.year and g.number = f.number);
  end if;
end $$;

-- Rows another job on the shop already numbered the same (none in production when written).
update field_jobs f set shop_id = null
 where f.shop_id is not null and exists (
   select 1 from field_jobs g
    where g.shop_id = f.shop_id and g.year is not distinct from f.year and g.number = f.number and g.id < f.id);

create unique index if not exists field_jobs_shop_year_number_uidx
  on field_jobs (shop_id, year, number) where shop_id is not null;
