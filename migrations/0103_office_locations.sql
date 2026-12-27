-- 0103. Office locations.
--
-- 0102 belongs to the estimate terms and letterhead backfill. This file does
-- not edit it. Another change may take 0103 in parallel; if that lands first,
-- renumber this file to the next free migration. Do not reuse a number.
--
-- Each shop can have any number of offices. One of them is the main office.
-- The first office created for a shop is main. People and field jobs can point
-- at an office. An office is archived, not deleted, once anything references
-- it. This file never deletes a row.
--
-- Existing real shops get one main office named Main office. Address, phone, and
-- email are copied only when a company or shop table already has those
-- columns, and only into fields that are still blank. People with no home
-- office, and field jobs with no owning office, are pointed at that main
-- office. A value already stored is left alone.
--
-- Running this again does not add a second main office and does not overwrite
-- a home office, a job office, or an address field that is already stored.
-- Blank ones are filled. A database with no shops is left with the empty
-- table. No operator step.

create table if not exists office_locations (
  id serial primary key,
  shop_id text not null,
  name text not null,
  code text,
  address_line1 text not null default '',
  address_line2 text not null default '',
  city text not null default '',
  region text not null default '',
  postal_code text not null default '',
  country text not null default '',
  phone text not null default '',
  email text,
  is_main boolean not null default false,
  active boolean not null default true,
  sort_order int not null default 0,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  constraint office_locations_name_len check (char_length(btrim(name)) between 1 and 120),
  constraint office_locations_code_fmt check (code is null or code ~ '^[A-Za-z0-9-]{1,10}$')
);

alter table office_locations add column if not exists shop_id text;
alter table office_locations add column if not exists name text;
alter table office_locations add column if not exists code text;
alter table office_locations add column if not exists address_line1 text not null default '';
alter table office_locations add column if not exists address_line2 text not null default '';
alter table office_locations add column if not exists city text not null default '';
alter table office_locations add column if not exists region text not null default '';
alter table office_locations add column if not exists postal_code text not null default '';
alter table office_locations add column if not exists country text not null default '';
alter table office_locations add column if not exists phone text not null default '';
alter table office_locations add column if not exists email text;
alter table office_locations add column if not exists is_main boolean not null default false;
alter table office_locations add column if not exists active boolean not null default true;
alter table office_locations add column if not exists sort_order int not null default 0;
alter table office_locations add column if not exists created_by text not null default '';
alter table office_locations add column if not exists created_at timestamptz not null default now();
alter table office_locations add column if not exists updated_by text not null default '';
alter table office_locations add column if not exists updated_at timestamptz not null default now();

create unique index if not exists office_locations_shop_name_uq
  on office_locations (shop_id, lower(btrim(name)));
create unique index if not exists office_locations_shop_code_uq
  on office_locations (shop_id, lower(code))
  where code is not null;
create unique index if not exists office_locations_one_main_uq
  on office_locations (shop_id)
  where is_main;
create index if not exists office_locations_shop_sort_idx
  on office_locations (shop_id, sort_order, id);

do $$
begin
  if to_regclass('public.employees') is not null then
    alter table employees add column if not exists home_office_id int;
  end if;
  if to_regclass('public.field_jobs') is not null then
    alter table field_jobs add column if not exists office_id int;
  end if;
end $$;

drop table if exists _crok_0103_shops;
create temp table _crok_0103_shops (shop_id text primary key);

-- Real shops only. A shop is a seated person, the company record, shop roles,
-- a field job, or an estimate (projects.user_id). '*' is the company-wide
-- settings sentinel. A device reading such as ups_readings.shop_id = 'shop'
-- is not a shop and does not get an office.
do $$
declare
  src text;
  col text;
  pair text;
begin
  foreach pair in array ARRAY[
    'employees.shop_id',
    'company.shop_id',
    'shop_roles.shop_id',
    'field_jobs.shop_id',
    'projects.user_id'
  ]
  loop
    src := split_part(pair, '.', 1);
    col := split_part(pair, '.', 2);
    if to_regclass('public.' || src) is null then
      continue;
    end if;
    if not exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = src and column_name = col
    ) then
      continue;
    end if;
    execute format(
      'insert into _crok_0103_shops (shop_id)
       select distinct btrim(%I::text)
       from %I
       where %I is not null
         and btrim(%I::text) <> ''''
         and btrim(%I::text) <> ''*''
       on conflict do nothing',
      col, src, col, col, col
    );
  end loop;
end $$;

-- A shop that already has offices but no main keeps one. The oldest active
-- office becomes main. A shop with no offices gets Main office.
update office_locations o
set is_main = true,
    updated_by = case when updated_by = '' then 'migration 0103' else updated_by end,
    updated_at = now()
where o.id in (
  select distinct on (shop_id) id
  from office_locations
  where shop_id in (select shop_id from _crok_0103_shops)
    and shop_id not in (select shop_id from office_locations where is_main)
  order by shop_id, active desc, sort_order, id
);

insert into office_locations (
  shop_id, name, is_main, active, sort_order, created_by, updated_by
)
select s.shop_id, 'Main office', true, true, 0, 'migration 0103', 'migration 0103'
from _crok_0103_shops s
where not exists (
  select 1 from office_locations o where o.shop_id = s.shop_id and o.is_main
)
and not exists (
  select 1 from office_locations o
  where o.shop_id = s.shop_id and lower(btrim(o.name)) = 'main office'
);

-- Copy company or shop address columns when they exist. Each field is filled
-- on its own, and only while that field on the main office is still blank.
-- A shop table is company, shops, shop, shop_profile, or shop_settings.
do $$
declare
  tabs text[] := array['company', 'shops', 'shop', 'shop_profile', 'shop_settings'];
  tab text;
  shop_col text;
  line1 text;
  line2 text;
  city_col text;
  region_col text;
  postal_col text;
  country_col text;
  phone_col text;
  email_col text;
  sets text;
  pred text;
begin
  foreach tab in array tabs loop
    if to_regclass('public.' || tab) is null then
      continue;
    end if;
    shop_col := null;
    if exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = tab and column_name = 'shop_id'
    ) then
      shop_col := 'shop_id';
    elsif tab in ('shops', 'shop') and exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = tab and column_name = 'id'
        and data_type in ('text', 'character varying')
    ) then
      shop_col := 'id';
    end if;
    if shop_col is null then
      continue;
    end if;

    select column_name into line1
    from information_schema.columns
    where table_schema = 'public' and table_name = tab
      and column_name in ('address_line1', 'address1', 'address_1', 'address', 'street', 'street1', 'line1')
    order by case column_name
      when 'address_line1' then 1
      when 'address1' then 2
      when 'address_1' then 3
      when 'address' then 4
      when 'street' then 5
      else 6
    end
    limit 1;

    select column_name into line2
    from information_schema.columns
    where table_schema = 'public' and table_name = tab
      and column_name in ('address_line2', 'address2', 'address_2', 'street2', 'line2')
    order by case column_name when 'address_line2' then 1 when 'address2' then 2 else 3 end
    limit 1;

    select column_name into city_col
    from information_schema.columns
    where table_schema = 'public' and table_name = tab and column_name = 'city'
    limit 1;

    select column_name into region_col
    from information_schema.columns
    where table_schema = 'public' and table_name = tab
      and column_name in ('region', 'state', 'state_region', 'province')
    order by case column_name when 'region' then 1 when 'state' then 2 when 'state_region' then 3 else 4 end
    limit 1;

    select column_name into postal_col
    from information_schema.columns
    where table_schema = 'public' and table_name = tab
      and column_name in ('postal_code', 'postal', 'zip', 'zip_code')
    order by case column_name when 'postal_code' then 1 when 'postal' then 2 when 'zip' then 3 else 4 end
    limit 1;

    select column_name into country_col
    from information_schema.columns
    where table_schema = 'public' and table_name = tab and column_name = 'country'
    limit 1;

    select column_name into phone_col
    from information_schema.columns
    where table_schema = 'public' and table_name = tab
      and column_name in ('phone', 'main_phone', 'telephone')
    order by case column_name when 'phone' then 1 when 'main_phone' then 2 else 3 end
    limit 1;

    select column_name into email_col
    from information_schema.columns
    where table_schema = 'public' and table_name = tab
      and column_name in ('email', 'main_email')
    order by case column_name when 'email' then 1 else 2 end
    limit 1;

    if line1 is null and line2 is null and city_col is null and region_col is null
       and postal_col is null and country_col is null and phone_col is null and email_col is null then
      continue;
    end if;

    sets := '';
    if line1 is not null then
      sets := sets || format(
        'address_line1 = case when btrim(o.address_line1) = '''' then coalesce(nullif(btrim(s.%I::text), ''''), o.address_line1) else o.address_line1 end, ',
        line1
      );
    end if;
    if line2 is not null then
      sets := sets || format(
        'address_line2 = case when btrim(o.address_line2) = '''' then coalesce(nullif(btrim(s.%I::text), ''''), o.address_line2) else o.address_line2 end, ',
        line2
      );
    end if;
    if city_col is not null then
      sets := sets || format(
        'city = case when btrim(o.city) = '''' then coalesce(nullif(btrim(s.%I::text), ''''), o.city) else o.city end, ',
        city_col
      );
    end if;
    if region_col is not null then
      sets := sets || format(
        'region = case when btrim(o.region) = '''' then coalesce(nullif(btrim(s.%I::text), ''''), o.region) else o.region end, ',
        region_col
      );
    end if;
    if postal_col is not null then
      sets := sets || format(
        'postal_code = case when btrim(o.postal_code) = '''' then coalesce(nullif(btrim(s.%I::text), ''''), o.postal_code) else o.postal_code end, ',
        postal_col
      );
    end if;
    if country_col is not null then
      sets := sets || format(
        'country = case when btrim(o.country) = '''' then coalesce(nullif(btrim(s.%I::text), ''''), o.country) else o.country end, ',
        country_col
      );
    end if;
    if phone_col is not null then
      sets := sets || format(
        'phone = case when btrim(o.phone) = '''' then coalesce(nullif(btrim(s.%I::text), ''''), o.phone) else o.phone end, ',
        phone_col
      );
    end if;
    if email_col is not null then
      sets := sets || format(
        'email = case when o.email is null or btrim(o.email) = '''' then nullif(btrim(s.%I::text), '''') else o.email end, ',
        email_col
      );
    end if;
    sets := left(sets, length(sets) - 2);

    -- Only the main office this migration is responsible for, and only while
    -- at least one copied field is still blank. A saved value stays.
    pred := 'false';
    if line1 is not null then pred := pred || ' or btrim(o.address_line1) = '''''; end if;
    if line2 is not null then pred := pred || ' or btrim(o.address_line2) = '''''; end if;
    if city_col is not null then pred := pred || ' or btrim(o.city) = '''''; end if;
    if region_col is not null then pred := pred || ' or btrim(o.region) = '''''; end if;
    if postal_col is not null then pred := pred || ' or btrim(o.postal_code) = '''''; end if;
    if country_col is not null then pred := pred || ' or btrim(o.country) = '''''; end if;
    if phone_col is not null then pred := pred || ' or btrim(o.phone) = '''''; end if;
    if email_col is not null then pred := pred || ' or o.email is null or btrim(o.email) = '''''; end if;

    execute format(
      'update office_locations o set %s from %I s
        where o.is_main
          and o.shop_id = btrim(s.%I::text)
          and btrim(s.%I::text) <> ''''
          and (%s)',
      sets, tab, shop_col, shop_col, pred
    );
  end loop;
end $$;

-- Drop a home office or owning office that points at another shop or at a
-- missing row, then fill only the blanks with this shop's main office.
do $$
begin
  if to_regclass('public.employees') is not null
     and exists (
       select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'employees' and column_name = 'home_office_id'
     ) then
    update employees e
       set home_office_id = null
     where e.home_office_id is not null
       and not exists (
         select 1 from office_locations o
         where o.id = e.home_office_id and o.shop_id = e.shop_id
       );
    update employees e
       set home_office_id = m.id
      from office_locations m
     where e.home_office_id is null
       and m.shop_id = e.shop_id
       and m.is_main;
  end if;

  if to_regclass('public.field_jobs') is not null
     and exists (
       select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'field_jobs' and column_name = 'office_id'
     ) then
    if to_regclass('public.employees') is not null then
      update field_jobs j
         set office_id = null
       where j.office_id is not null
         and not exists (
           select 1 from office_locations o
           where o.id = j.office_id
             and o.shop_id = coalesce(
               nullif(btrim(j.shop_id), ''),
               (select e.shop_id from employees e
                 where e.user_id = j.user_id and coalesce(e.shop_id, '') <> ''
                 order by e.id limit 1),
               ''
             )
         );
      update field_jobs j
         set office_id = m.id
        from office_locations m
       where j.office_id is null
         and m.is_main
         and m.shop_id = coalesce(
           nullif(btrim(j.shop_id), ''),
           (select e.shop_id from employees e
             where e.user_id = j.user_id and coalesce(e.shop_id, '') <> ''
             order by e.id limit 1)
         );
    else
      update field_jobs j
         set office_id = null
       where j.office_id is not null
         and not exists (
           select 1 from office_locations o
           where o.id = j.office_id and o.shop_id = coalesce(nullif(btrim(j.shop_id), ''), '')
         );
      update field_jobs j
         set office_id = m.id
        from office_locations m
       where j.office_id is null
         and m.is_main
         and m.shop_id = nullif(btrim(j.shop_id), '');
    end if;
  end if;
end $$;

do $$
begin
  if to_regclass('public.employees') is not null
     and exists (
       select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'employees' and column_name = 'home_office_id'
     )
     and not exists (select 1 from pg_constraint where conname = 'employees_home_office_fk') then
    alter table employees
      add constraint employees_home_office_fk
      foreign key (home_office_id) references office_locations (id) on delete restrict;
  end if;
  if to_regclass('public.field_jobs') is not null
     and exists (
       select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'field_jobs' and column_name = 'office_id'
     )
     and not exists (select 1 from pg_constraint where conname = 'field_jobs_office_fk') then
    alter table field_jobs
      add constraint field_jobs_office_fk
      foreign key (office_id) references office_locations (id) on delete restrict;
  end if;
end $$;

do $$
begin
  if to_regclass('public.employees') is not null
     and exists (
       select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'employees' and column_name = 'home_office_id'
     ) then
    create index if not exists employees_home_office_idx on employees (home_office_id);
  end if;
  if to_regclass('public.field_jobs') is not null
     and exists (
       select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'field_jobs' and column_name = 'office_id'
     ) then
    create index if not exists field_jobs_office_idx on field_jobs (office_id);
  end if;
end $$;

drop table if exists _crok_0103_shops;
