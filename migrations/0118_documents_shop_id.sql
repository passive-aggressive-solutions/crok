-- Step 1 of the local AI design: every new queue row belongs to one shop.
-- Existing rows are backfilled only when the shop is unambiguous. A blank
-- shop_id is not a guess. Receipt and job screens still match documents.user_id
-- (and the ledger), not documents.shop_id, so a blank shop stays visible.
-- The queue still claims a blank shop_id so an older worker can finish it.
-- documents has no folder column. Shelf files live on shop_files (0116).

alter table documents add column if not exists shop_id text not null default '';

create index if not exists documents_shop_status_idx on documents (shop_id, status, id);

do $$
declare
  src text;
  col text;
  pair text;
  leftover int;
  has_employee boolean;
  has_project boolean;
begin
  create temp table if not exists _crok_0118_shops (shop_id text primary key);
  truncate _crok_0118_shops;

  -- projects.user_id is added later, and only when it is already a shop or the
  -- owner has no employee seat. An employee who owns an estimate is not a shop.
  foreach pair in array ARRAY[
    'employees.shop_id',
    'company.shop_id',
    'shop_roles.shop_id',
    'field_jobs.shop_id'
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
      'insert into _crok_0118_shops (shop_id)
       select distinct btrim(%I::text)
       from %I
       where %I is not null
         and btrim(%I::text) <> ''''
         and btrim(%I::text) <> ''*''
       on conflict do nothing',
      col, src, col, col, col
    );
  end loop;

  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'documents' and column_name = 'employee_id'
  ) into has_employee;
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'documents' and column_name = 'project_id'
  ) into has_project;

  -- 1. The seated employee on the document, even when that person also sits in another shop.
  if has_employee and to_regclass('public.employees') is not null then
    execute $u$
      update documents d
         set shop_id = btrim(e.shop_id)
        from employees e
       where coalesce(btrim(d.shop_id), '') = ''
         and d.employee_id is not null
         and d.employee_id = e.id
         and coalesce(btrim(e.shop_id), '') <> ''
    $u$;
  end if;

  -- 2. The uploader belongs to exactly one shop. Two shops are left blank.
  if to_regclass('public.employees') is not null then
    execute $u$
      update documents d
         set shop_id = s.shop_id
        from (
          select user_id, min(btrim(shop_id)) as shop_id
            from employees
           where user_id is not null
             and coalesce(btrim(shop_id), '') <> ''
           group by user_id
          having count(distinct btrim(shop_id)) = 1
        ) s
       where coalesce(btrim(d.shop_id), '') = ''
         and d.user_id = s.user_id
    $u$;
  end if;

  -- 3. The estimate's field job, when every job for that estimate names one shop.
  if has_project and to_regclass('public.field_jobs') is not null
     and exists (
       select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'field_jobs' and column_name = 'source_project_id'
     ) then
    execute $u$
      update documents d
         set shop_id = j.shop_id
        from (
          select source_project_id, min(btrim(shop_id)) as shop_id
            from field_jobs
           where source_project_id is not null
             and coalesce(btrim(shop_id), '') <> ''
           group by source_project_id
          having count(distinct btrim(shop_id)) = 1
        ) j
       where coalesce(btrim(d.shop_id), '') = ''
         and d.project_id = j.source_project_id
    $u$;
  end if;

  -- An estimate's user_id is the shop when that id is already a shop, or when
  -- that person has no employee seat (the owner id is the shop).
  if to_regclass('public.projects') is not null then
    if to_regclass('public.employees') is not null then
      execute $u$
        insert into _crok_0118_shops (shop_id)
        select distinct btrim(p.user_id)
          from projects p
         where coalesce(btrim(p.user_id), '') <> ''
           and btrim(p.user_id) <> '*'
           and (
             exists (select 1 from _crok_0118_shops k where k.shop_id = btrim(p.user_id))
             or not exists (
               select 1 from employees e
                where e.user_id = p.user_id
                  and coalesce(btrim(e.shop_id), '') <> ''
             )
           )
        on conflict do nothing
      $u$;
    else
      execute $u$
        insert into _crok_0118_shops (shop_id)
        select distinct btrim(user_id)
          from projects
         where coalesce(btrim(user_id), '') <> ''
           and btrim(user_id) <> '*'
        on conflict do nothing
      $u$;
    end if;
  end if;

  -- 4. The estimate owner is a known shop id.
  if has_project and to_regclass('public.projects') is not null then
    execute $u$
      update documents d
         set shop_id = btrim(p.user_id)
        from projects p
       where coalesce(btrim(d.shop_id), '') = ''
         and d.project_id = p.id
         and exists (select 1 from _crok_0118_shops k where k.shop_id = btrim(p.user_id))
    $u$;
  end if;

  -- 5. The estimate owner sits in exactly one shop.
  if has_project and to_regclass('public.projects') is not null and to_regclass('public.employees') is not null then
    execute $u$
      update documents d
         set shop_id = e.shop_id
        from projects p
        join (
          select user_id, min(btrim(shop_id)) as shop_id
            from employees
           where user_id is not null
             and coalesce(btrim(shop_id), '') <> ''
           group by user_id
          having count(distinct btrim(shop_id)) = 1
        ) e on e.user_id = p.user_id
       where coalesce(btrim(d.shop_id), '') = ''
         and d.project_id = p.id
    $u$;
  end if;

  -- 6. The uploader id is itself a shop (the owner, who may have no employees row).
  update documents d
     set shop_id = btrim(d.user_id)
   where coalesce(btrim(d.shop_id), '') = ''
     and coalesce(btrim(d.user_id), '') <> ''
     and exists (select 1 from _crok_0118_shops k where k.shop_id = btrim(d.user_id));

  -- 7. A linked expense whose job resolves to one shop, including when documents.project_id is empty.
  if to_regclass('public.expense_items') is not null and to_regclass('public.projects') is not null then
    execute $u$
      update documents d
         set shop_id = s.shop_id
        from (
          select x.document_id, min(btrim(p.user_id)) as shop_id
            from expense_items x
            join projects p on p.id = x.project_id
           where x.document_id is not null
             and exists (select 1 from _crok_0118_shops k where k.shop_id = btrim(p.user_id))
           group by x.document_id
          having count(distinct btrim(p.user_id)) = 1
        ) s
       where coalesce(btrim(d.shop_id), '') = ''
         and d.id = s.document_id
    $u$;
    if to_regclass('public.employees') is not null then
      execute $u$
        update documents d
           set shop_id = s.shop_id
          from (
            select x.document_id, min(e.shop_id) as shop_id
              from expense_items x
              join projects p on p.id = x.project_id
              join (
                select user_id, min(btrim(shop_id)) as shop_id
                  from employees
                 where user_id is not null
                   and coalesce(btrim(shop_id), '') <> ''
                 group by user_id
                having count(distinct btrim(shop_id)) = 1
              ) e on e.user_id = p.user_id
             where x.document_id is not null
             group by x.document_id
            having count(distinct e.shop_id) = 1
          ) s
         where coalesce(btrim(d.shop_id), '') = ''
           and d.id = s.document_id
      $u$;
    end if;
  end if;

  -- 8. A linked account line's employee seat, when that seat is one shop.
  if to_regclass('public.account_items') is not null and to_regclass('public.employees') is not null then
    execute $u$
      update documents d
         set shop_id = s.shop_id
        from (
          select a.document_id, min(btrim(e.shop_id)) as shop_id
            from account_items a
            join employees e on e.id = a.employee_id
           where a.document_id is not null
             and a.employee_id is not null
             and coalesce(btrim(e.shop_id), '') <> ''
           group by a.document_id
          having count(distinct btrim(e.shop_id)) = 1
        ) s
       where coalesce(btrim(d.shop_id), '') = ''
         and d.id = s.document_id
    $u$;
  end if;

  select count(*)::int into leftover
    from documents
   where coalesce(btrim(shop_id), '') = '';
  raise notice 'documents shop_id still blank: %', leftover;

  drop table if exists _crok_0118_shops;
end $$;

create or replace function documents_require_shop() returns trigger
language plpgsql as $$
begin
  if tg_op = 'INSERT'
     or (tg_op = 'UPDATE' and new.shop_id is distinct from old.shop_id) then
    if new.shop_id is null or btrim(new.shop_id) = '' then
      raise exception 'A document needs a shop';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists documents_require_shop on documents;
create trigger documents_require_shop
  before insert or update on documents
  for each row execute function documents_require_shop();
