-- Shelf files belong to a shop. Reads and writes match shop_files.shop_id to the
-- caller's shop. Backfill from the uploader's employee row so existing files stay
-- visible to that shop. A user seated in two shops keeps the active seat.
alter table if exists shop_files add column if not exists shop_id text;

do $$
begin
  if to_regclass('shop_files') is not null then
    create index if not exists shop_files_shop_idx on shop_files (shop_id);
  end if;
  if to_regclass('shop_files') is not null and to_regclass('employees') is not null then
    update shop_files s
    set shop_id = sub.shop_id
    from (
      select distinct on (user_id) user_id, shop_id
      from employees
      where user_id is not null and coalesce(btrim(shop_id), '') <> ''
      order by user_id, active desc, id desc
    ) sub
    where coalesce(btrim(s.shop_id), '') = ''
      and s.user_id = sub.user_id;
  end if;
end $$;
