-- Shop catalogs can be retired or purged.
--
-- A catalog is a named list (PARTLIST, SpecialPricing, a part type the shop
-- already used, and so on). retired_at makes that list view-only. A purge is
-- a separate manual step: it removes prices and parts that belong only to
-- that name, then leaves a tombstone so the sample file does not bring it back.
--
-- 0156 is reserved. 0178 is unused. This file is 0184.
-- Applied once, in basename order, by scripts/migrate.mjs.

create or replace function crok_catalog_names(raw text)
returns text[]
language sql
immutable
as $$
  select case
    when raw is null or btrim(raw) = '' or left(btrim(raw), 1) <> '[' then array[]::text[]
    else coalesce(
      (
        select array_agg(v)
        from (
          select jsonb_array_elements_text(raw::jsonb) as v
        ) s
        where btrim(v) <> ''
      ),
      array[]::text[]
    )
  end
$$;

create table if not exists shop_catalogs (
  shop_id text not null,
  name text not null,
  retired_at timestamptz,
  retired_by text,
  created_at timestamptz not null default now(),
  primary key (shop_id, name)
);

create table if not exists shop_catalog_tombstones (
  shop_id text not null,
  name text not null,
  purged_at timestamptz not null default now(),
  purged_by text not null default '',
  primary key (shop_id, name)
);

create table if not exists catalog_prices (
  shop_id text not null,
  catalog_name text not null,
  part_id int not null references parts (id) on delete cascade,
  unit_cost double precision not null default 0,
  list_price double precision not null default 0,
  primary key (shop_id, catalog_name, part_id)
);

create index if not exists catalog_prices_part_idx on catalog_prices (part_id);

-- Parts that were filed only by part type join that type's catalog.
-- A part that already names its catalogs (the workbook lists) is left alone.
update parts
set catalogs = to_jsonb(array[btrim(part_type)])::text
where coalesce(is_assembly, false) = false
  and btrim(coalesce(part_type, '')) <> ''
  and btrim(part_type) <> 'Assembly'
  and (
    catalogs is null
    or btrim(catalogs) = ''
    or btrim(catalogs) = '[]'
  );

insert into shop_catalogs (shop_id, name)
select distinct shop_id, name
from (
  select user_id as shop_id, unnest(crok_catalog_names(catalogs)) as name
  from parts
  union
  select shop_id, catalog as name
  from price_lists
  where btrim(catalog) <> ''
  union
  select user_id as shop_id, name
  from part_types
  where name <> 'Assembly'
) names
where btrim(name) <> ''
  and name <> 'Assembly'
on conflict (shop_id, name) do nothing;

insert into catalog_prices (shop_id, catalog_name, part_id, unit_cost, list_price)
select p.user_id, n.name, p.id, p.unit_cost, coalesce(p.list_price, p.unit_cost)
from parts p
cross join lateral unnest(crok_catalog_names(p.catalogs)) as n(name)
where coalesce(p.is_assembly, false) = false
on conflict (shop_id, catalog_name, part_id) do nothing;

insert into catalog_prices (shop_id, catalog_name, part_id, unit_cost, list_price)
select shop_id, catalog, part_id, unit_cost, list_price
from (
  select distinct on (l.shop_id, l.catalog, p.id)
    l.shop_id,
    l.catalog,
    p.id as part_id,
    r.unit_cost,
    r.list_price
  from price_lists l
  join price_list_rows r on r.list_id = l.id
  join parts p
    on p.user_id = l.shop_id
   and lower(p.part_number) = lower(r.part_number)
   and coalesce(p.is_assembly, false) = false
  where l.status = 'applied'
    and r.action in ('insert', 'update')
    and btrim(l.catalog) <> ''
  order by l.shop_id, l.catalog, p.id, l.applied_at desc nulls last, l.id desc
) latest
on conflict (shop_id, catalog_name, part_id) do update
set unit_cost = excluded.unit_cost,
    list_price = excluded.list_price;
