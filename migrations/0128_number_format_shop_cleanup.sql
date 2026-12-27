-- Number-format rows keyed by a user id, not a shop, and that never issued a
-- number, are removed. A real shop is a seated shop, the company record, or a
-- shop role. A counter that has moved, or a shop id that already has an
-- estimate or a job, stays. Running this again deletes nothing further.
--
-- Field jobs with no shop are listed and left in place. This does not delete
-- them and does not change their numbers.

do $$
declare
  r record;
  removed int := 0;
begin
  if to_regclass('public.field_jobs') is not null then
    for r in
      select id, number, user_id, name
        from field_jobs
       where shop_id is null or btrim(shop_id) = ''
       order by id
    loop
      raise notice 'field job % number % user % (%) has no shop and was left in place',
        r.id, r.number, r.user_id, r.name;
    end loop;
  end if;

  if to_regclass('public.estimate_number_formats') is null then
    return;
  end if;

  -- The table owner bypasses row security only while force is off. Force is
  -- put back before this migration commits.
  execute 'alter table estimate_number_formats no force row level security';

  create temp table if not exists _crok_0128_shops (shop_id text primary key);
  truncate _crok_0128_shops;

  if to_regclass('public.employees') is not null then
    insert into _crok_0128_shops (shop_id)
    select distinct btrim(shop_id)
      from employees
     where shop_id is not null and btrim(shop_id) <> ''
    on conflict do nothing;
  end if;
  if to_regclass('public.company') is not null then
    insert into _crok_0128_shops (shop_id)
    select distinct btrim(shop_id)
      from company
     where shop_id is not null and btrim(shop_id) <> ''
    on conflict do nothing;
  end if;
  if to_regclass('public.shop_roles') is not null then
    insert into _crok_0128_shops (shop_id)
    select distinct btrim(shop_id)
      from shop_roles
     where shop_id is not null and btrim(shop_id) <> ''
    on conflict do nothing;
  end if;

  if not exists (select 1 from _crok_0128_shops) then
    raise notice 'no shop list, so number formats were left in place';
    execute 'alter table estimate_number_formats force row level security';
    return;
  end if;

  delete from estimate_number_formats f
   where not exists (select 1 from _crok_0128_shops s where s.shop_id = f.shop_id)
     and f.next_seq = 1
     and not exists (
       select 1 from projects p
        where p.user_id = f.shop_id
     )
     and (
       to_regclass('public.field_jobs') is null
       or not exists (
         select 1 from field_jobs j
          where coalesce(nullif(btrim(j.shop_id), ''), j.user_id) = f.shop_id
       )
     );
  get diagnostics removed = row_count;
  raise notice 'unused number formats that were not a shop: % removed', removed;

  execute 'alter table estimate_number_formats force row level security';
end $$;
