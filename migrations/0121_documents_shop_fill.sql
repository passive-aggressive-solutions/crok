-- Rolling the app back to the pre-shop upload (d89feda) omits shop_id.
-- The 0118 trigger then rejects the insert and receipts and bids stop.
-- Fill shop_id from the same unambiguous rules as 0118, and reject only when
-- none of them apply. A legacy blank row can still change its other columns.
-- If a rollback still cannot place a row, disable this trigger (see the
-- self-host runbook) rather than guessing a shop.

create or replace function documents_shop_known(p_id text)
returns boolean
language plpgsql stable as $$
declare
  ok boolean := false;
  key text := btrim(coalesce(p_id, ''));
begin
  if key = '' or key = '*' then
    return false;
  end if;
  if to_regclass('public.employees') is not null then
    select exists (select 1 from employees where btrim(shop_id) = key) into ok;
    if ok then return true; end if;
  end if;
  if to_regclass('public.company') is not null then
    select exists (select 1 from company where btrim(shop_id::text) = key) into ok;
    if ok then return true; end if;
  end if;
  if to_regclass('public.shop_roles') is not null then
    select exists (select 1 from shop_roles where btrim(shop_id::text) = key) into ok;
    if ok then return true; end if;
  end if;
  if to_regclass('public.field_jobs') is not null then
    select exists (select 1 from field_jobs where btrim(shop_id) = key) into ok;
    if ok then return true; end if;
  end if;
  if to_regclass('public.projects') is not null then
    if to_regclass('public.employees') is not null then
      select exists (
        select 1 from projects p
         where btrim(p.user_id) = key
           and not exists (
             select 1 from employees e
              where e.user_id = p.user_id
                and coalesce(btrim(e.shop_id), '') <> ''
           )
      ) into ok;
    else
      select exists (select 1 from projects where btrim(user_id) = key) into ok;
    end if;
    if ok then return true; end if;
  end if;
  return false;
end $$;

create or replace function documents_resolve_shop(p_user_id text, p_employee_id int, p_project_id int)
returns text
language plpgsql stable as $$
declare
  found text;
  n int;
  proj_user text;
begin
  if p_employee_id is not null and to_regclass('public.employees') is not null then
    select btrim(shop_id) into found
      from employees
     where id = p_employee_id
       and coalesce(btrim(shop_id), '') <> '';
    if coalesce(found, '') <> '' then
      return found;
    end if;
  end if;

  if coalesce(btrim(p_user_id), '') <> '' and to_regclass('public.employees') is not null then
    select min(btrim(shop_id)), count(distinct btrim(shop_id))::int
      into found, n
      from employees
     where user_id = p_user_id
       and coalesce(btrim(shop_id), '') <> '';
    if n = 1 and coalesce(found, '') <> '' then
      return found;
    end if;
  end if;

  if p_project_id is not null and to_regclass('public.field_jobs') is not null then
    select min(btrim(shop_id)), count(distinct btrim(shop_id))::int
      into found, n
      from field_jobs
     where source_project_id = p_project_id
       and coalesce(btrim(shop_id), '') <> '';
    if n = 1 and coalesce(found, '') <> '' then
      return found;
    end if;
  end if;

  if p_project_id is not null and to_regclass('public.projects') is not null then
    select btrim(user_id) into proj_user from projects where id = p_project_id;
    if coalesce(proj_user, '') <> '' and documents_shop_known(proj_user) then
      return proj_user;
    end if;
    if coalesce(proj_user, '') <> '' and to_regclass('public.employees') is not null then
      select min(btrim(shop_id)), count(distinct btrim(shop_id))::int
        into found, n
        from employees
       where user_id = proj_user
         and coalesce(btrim(shop_id), '') <> '';
      if n = 1 and coalesce(found, '') <> '' then
        return found;
      end if;
    end if;
  end if;

  if coalesce(btrim(p_user_id), '') <> '' and documents_shop_known(p_user_id) then
    return btrim(p_user_id);
  end if;

  return '';
end $$;

create or replace function documents_require_shop() returns trigger
language plpgsql as $$
declare
  filled text;
begin
  if tg_op = 'INSERT'
     or (tg_op = 'UPDATE' and new.shop_id is distinct from old.shop_id) then
    if new.shop_id is null or btrim(new.shop_id) = '' then
      filled := documents_resolve_shop(new.user_id, new.employee_id, new.project_id);
      if coalesce(btrim(filled), '') = '' then
        raise exception 'A document needs a shop';
      end if;
      new.shop_id := btrim(filled);
    end if;
  end if;
  return new;
end $$;
