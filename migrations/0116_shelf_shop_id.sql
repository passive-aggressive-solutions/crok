-- 0116. 0115 filled shop_files.shop_id from employees.user_id. A shelf row whose
-- user_id is the shop id itself (sample-owner) has no employees row and no
-- user row, so shop_id stayed blank and the file is hidden from every shop.
-- Stamp shop_id from that user_id when the user_id is a real shop id.
-- A shop id is the same set as 0105: a seated shop, the company record, shop
-- roles, a field job, or an estimate (projects.user_id). Rows that are still
-- blank are counted in a NOTICE. Running this again changes nothing.

do $$
declare
  src text;
  col text;
  pair text;
  leftover int;
begin
  if to_regclass('public.shop_files') is null then
    raise notice 'shelf shop_id still null: 0';
    return;
  end if;

  create temp table if not exists _crok_0116_shops (shop_id text primary key);
  truncate _crok_0116_shops;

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
      'insert into _crok_0116_shops (shop_id)
       select distinct btrim(%I::text)
       from %I
       where %I is not null
         and btrim(%I::text) <> ''''
         and btrim(%I::text) <> ''*''
       on conflict do nothing',
      col, src, col, col, col
    );
  end loop;

  update shop_files s
  set shop_id = btrim(s.user_id)
  where coalesce(btrim(s.shop_id), '') = ''
    and coalesce(btrim(s.user_id), '') <> ''
    and exists (
      select 1 from _crok_0116_shops r
      where r.shop_id = btrim(s.user_id)
    );

  select count(*)::int into leftover
  from shop_files
  where coalesce(btrim(shop_id), '') = '';

  raise notice 'shelf shop_id still null: %', leftover;

  drop table if exists _crok_0116_shops;
end $$;
