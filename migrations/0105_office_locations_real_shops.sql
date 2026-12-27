-- 0105. Drop main offices that 0103 created for ids that are not shops.
--
-- 0103 once treated every shop_id column as a shop. A UPS reading stored
-- shop_id 'shop', so production gained a Main office for that id. This file
-- deletes that kind of row only: created by migration 0103, named Main office,
-- and the id is not a real shop. A real shop is a seated person, the company
-- record, shop roles, a field job, or an estimate (projects.user_id).
--
-- A row that anything references stays, including a home office or a job
-- office. A second office on the same id stays, and so does its main office,
-- so a shop is never left with offices and no main. A Main office someone
-- created by hand stays. Running this again deletes nothing further.
-- No operator step.

do $$
declare
  src text;
  col text;
  pair text;
  stmt text;
begin
  if to_regclass('public.office_locations') is null then
    return;
  end if;

  create temp table if not exists _crok_0105_real (shop_id text primary key);
  truncate _crok_0105_real;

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
      'insert into _crok_0105_real (shop_id)
       select distinct btrim(%I::text)
       from %I
       where %I is not null
         and btrim(%I::text) <> ''''
         and btrim(%I::text) <> ''*''
       on conflict do nothing',
      col, src, col, col, col
    );
  end loop;

  stmt := $sql$
    delete from office_locations o
    where o.created_by = 'migration 0103'
      and lower(btrim(o.name)) = 'main office'
      and not exists (select 1 from _crok_0105_real r where r.shop_id = o.shop_id)
      and not exists (
        select 1 from office_locations other
        where other.shop_id = o.shop_id and other.id <> o.id
      )
  $sql$;

  if to_regclass('public.employees') is not null
     and exists (
       select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'employees' and column_name = 'home_office_id'
     ) then
    stmt := stmt || ' and not exists (select 1 from employees e where e.home_office_id = o.id)';
  end if;

  if to_regclass('public.field_jobs') is not null
     and exists (
       select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'field_jobs' and column_name = 'office_id'
     ) then
    stmt := stmt || ' and not exists (select 1 from field_jobs j where j.office_id = o.id)';
  end if;

  execute stmt;
  drop table if exists _crok_0105_real;
end $$;
