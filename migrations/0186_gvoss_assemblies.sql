-- GVOSS All Templates is a list of assemblies. A part number may also stay
-- a plain part on PARTLIST or SpecialPricing, so an assembly and a part may
-- share a part number. Tab labels are per company.
--
-- There is no 30,000 part cap. A price-list row that never became a part is
-- inserted here. Nothing is deleted.
--
-- The first text of this file matched
-- lower(part_number) = lower(left(btrim(row.part_number), 120))
-- with no index on that expression. On a shop with about 30,000 parts and
-- about 57,600 PARTLIST rows, the missing-part insert seq-scanned parts for
-- every list row and held an exclusive lock for more than 26 minutes.
-- Production rolled that attempt back, so this name is not recorded there.
-- Expression indexes are built before any list row is matched. Normalised
-- list rows are copied into a temp table once, indexed, and analyzed. The
-- inserts and updates join that table.
--
-- scripts/migrate.mjs records the file name in _migrations. It does not
-- store or compare a checksum. Staging already recorded this name. That
-- apply inserted nothing, because staging has no PARTLIST, SpecialPricing,
-- or GVOSS list. Staging will not run this text again. There is no checksum
-- to accept. A database that does run the text twice lands on the same rows.
--
-- lock_timeout is 5 seconds and statement_timeout is 10 minutes, local to
-- the migrator's transaction. A lock wait rolls this file back and leaves
-- the name unrecorded.
--
-- 0156 is reserved. 0178 is unused. 0187 is claimed elsewhere and is not
-- used. This file is 0186.
-- Applied once, in basename order, by scripts/migrate.mjs.

set local lock_timeout = '5s';
set local statement_timeout = '10min';

-- The old unique index forbids an assembly and a plain part from sharing a
-- part number. Drop it before the expression indexes so the exclusive lock
-- is taken first. The expression indexes are what the part-number match uses.
drop index if exists parts_user_number_idx;

create unique index if not exists parts_user_material_number_idx
  on parts (user_id, part_number)
  where part_number <> '' and coalesce(is_assembly, false) = false;

create unique index if not exists parts_user_assembly_number_idx
  on parts (user_id, part_number)
  where part_number <> '' and coalesce(is_assembly, false) = true;

create index if not exists parts_user_lower_material_idx
  on parts (user_id, lower(part_number))
  where not is_assembly;

create index if not exists parts_user_lower_assembly_idx
  on parts (user_id, lower(part_number))
  where is_assembly;

create table if not exists assembly_tab_labels (
  shop_id text not null,
  tab_key text not null,
  label text not null,
  primary key (shop_id, tab_key),
  constraint assembly_tab_labels_label_len check (char_length(label) between 1 and 80),
  constraint assembly_tab_labels_key_len check (char_length(tab_key) between 1 and 120)
);

analyze parts;

drop table if exists mig_0186_assemblies;
drop table if exists mig_0186_material_canon;
drop table if exists mig_0186_lined;
drop table if exists mig_0186_any_canon;
drop table if exists mig_0186_parts;
drop table if exists mig_0186_price_winners;
drop table if exists mig_0186_part_catalogs;
drop table if exists mig_0186_materials;
drop table if exists mig_0186_existing_materials;
drop table if exists mig_0186_gvoss;
drop table if exists mig_0186_part_winners;
drop table if exists mig_0186_src;

-- One pass over the lists. part_key is the match key used everywhere below.
create temp table mig_0186_src (
  kind text not null,
  shop_id text not null,
  catalog text not null,
  part_key text not null,
  part_number text not null,
  description text not null,
  manufacturer text not null,
  vendor text not null,
  uom text not null,
  unit_cost double precision not null,
  list_price double precision not null,
  labor_hours double precision not null,
  list_id int not null,
  row_id int not null,
  applied_at timestamptz
);

insert into mig_0186_src (
  kind, shop_id, catalog, part_key, part_number, description,
  manufacturer, vendor, uom, unit_cost, list_price, labor_hours,
  list_id, row_id, applied_at
)
select
  case when l.catalog = 'GVOSS All Templates' then 'gvoss' else 'part' end,
  l.shop_id,
  btrim(l.catalog),
  lower(left(btrim(r.part_number), 120)),
  left(btrim(r.part_number), 120),
  left(coalesce(nullif(btrim(r.description), ''), btrim(r.part_number)), 500),
  left(coalesce(r.manufacturer, ''), 200),
  left(coalesce(r.vendor, ''), 200),
  coalesce(nullif(btrim(r.uom), ''), 'ea'),
  coalesce(r.unit_cost, 0),
  coalesce(r.list_price, r.unit_cost, 0),
  greatest(coalesce(r.labor_hours, 0), 0),
  l.id,
  r.id,
  l.applied_at
from price_lists l
join price_list_rows r on r.list_id = l.id
where l.catalog in ('PARTLIST', 'SpecialPricing', 'GVOSS All Templates')
  and l.status <> 'rejected'
  and (l.status = 'applied' or l.import_batch_id is not null)
  and r.action in ('insert', 'update')
  and btrim(r.part_number) <> '';

create index if not exists mig_0186_src_part_idx
  on mig_0186_src (kind, shop_id, part_key);
create index if not exists mig_0186_src_price_idx
  on mig_0186_src (kind, shop_id, catalog, part_key);
analyze mig_0186_src;

-- Latest PARTLIST / SpecialPricing row per shop and part key.
-- Order matches the old distinct on (shop, key) by list id, then row id.
create temp table mig_0186_part_winners as
select distinct on (shop_id, part_key)
  shop_id,
  part_key,
  part_number,
  description,
  manufacturer,
  vendor,
  uom,
  unit_cost,
  list_price,
  labor_hours
from mig_0186_src
where kind = 'part'
order by shop_id, part_key, list_id desc, row_id desc;

create index if not exists mig_0186_part_winners_idx
  on mig_0186_part_winners (shop_id, part_key);
analyze mig_0186_part_winners;

create temp table mig_0186_existing_materials as
select id, user_id, lower(part_number) as part_key
from parts
where not is_assembly;

create index if not exists mig_0186_existing_materials_idx
  on mig_0186_existing_materials (user_id, part_key);
analyze mig_0186_existing_materials;

-- Plain parts for PARTLIST and SpecialPricing rows that never landed.
insert into parts (
  user_id, part_number, description, part_type, section, manufacturer, vendor, uom, unit,
  unit_cost, list_price, notes, active, is_assembly, labor_hours, source_format, catalogs
)
select
  w.shop_id,
  w.part_number,
  w.description,
  'Material',
  'Material',
  w.manufacturer,
  w.vendor,
  w.uom,
  w.uom,
  w.unit_cost,
  w.list_price,
  '',
  true,
  false,
  w.labor_hours,
  'estimating',
  '[]'
from mig_0186_part_winners w
where not exists (
  select 1
  from mig_0186_existing_materials k
  where k.user_id = w.shop_id
    and k.part_key = w.part_key
);

create temp table mig_0186_materials as
select id, user_id, lower(part_number) as part_key
from parts
where not is_assembly;

create index if not exists mig_0186_materials_idx
  on mig_0186_materials (user_id, part_key);
analyze mig_0186_materials;

create temp table mig_0186_part_catalogs as
select m.id as part_id, array_agg(distinct s.catalog) as names
from mig_0186_src s
join mig_0186_materials m
  on m.user_id = s.shop_id
 and m.part_key = s.part_key
where s.kind = 'part'
  and s.catalog <> ''
group by m.id;

create index if not exists mig_0186_part_catalogs_idx
  on mig_0186_part_catalogs (part_id);
analyze mig_0186_part_catalogs;

update parts p
set catalogs = (
  select coalesce(jsonb_agg(to_jsonb(n) order by n), '[]'::jsonb)::text
  from (
    select distinct n
    from unnest(crok_catalog_names(p.catalogs) || src.names) as n
    where btrim(n) <> ''
  ) kept
)
from mig_0186_part_catalogs src
where p.id = src.part_id
  and exists (
    select 1 from unnest(src.names) n
    where not (n = any(crok_catalog_names(p.catalogs)))
  );

-- Latest price per shop, catalog, and plain part.
-- applied_at wins, then list id, then row id. Null applied_at loses to a stamp.
create temp table mig_0186_price_winners as
select distinct on (s.shop_id, s.catalog, m.id)
  s.shop_id,
  s.catalog,
  m.id as part_id,
  s.unit_cost,
  s.list_price
from mig_0186_src s
join mig_0186_materials m
  on m.user_id = s.shop_id
 and m.part_key = s.part_key
where s.kind = 'part'
order by s.shop_id, s.catalog, m.id, s.applied_at desc nulls last, s.list_id desc, s.row_id desc;

analyze mig_0186_price_winners;

insert into catalog_prices (shop_id, catalog_name, part_id, unit_cost, list_price)
select shop_id, catalog, part_id, unit_cost, list_price
from mig_0186_price_winners
on conflict (shop_id, catalog_name, part_id) do update
set unit_cost = excluded.unit_cost,
    list_price = excluded.list_price;

-- Latest GVOSS row per shop and part key.
create temp table mig_0186_gvoss as
select distinct on (shop_id, part_key)
  shop_id,
  part_key,
  part_number,
  description,
  manufacturer,
  vendor,
  unit_cost,
  list_price,
  labor_hours
from mig_0186_src
where kind = 'gvoss'
order by shop_id, part_key, list_id desc, row_id desc;

create index if not exists mig_0186_gvoss_idx
  on mig_0186_gvoss (shop_id, part_key);
analyze mig_0186_gvoss;

-- Parts as they stand after the plain-part insert. Material spelling wins,
-- then the lowest id, which is the old "order by is_assembly, id" lookup.
create temp table mig_0186_parts as
select id, user_id, part_number, lower(part_number) as part_key, is_assembly
from parts
where part_number <> '';

create index if not exists mig_0186_parts_key_idx
  on mig_0186_parts (user_id, part_key, is_assembly, id);
analyze mig_0186_parts;

create temp table mig_0186_any_canon as
select distinct on (user_id, part_key)
  user_id,
  part_key,
  part_number
from mig_0186_parts
order by user_id, part_key, is_assembly, id;

create index if not exists mig_0186_any_canon_idx
  on mig_0186_any_canon (user_id, part_key);
analyze mig_0186_any_canon;

create temp table mig_0186_lined as
select distinct p.user_id, p.part_key
from mig_0186_parts p
join assembly_members am on am.assembly_id = p.id
where p.is_assembly;

create index if not exists mig_0186_lined_idx
  on mig_0186_lined (user_id, part_key);
analyze mig_0186_lined;

-- A GVOSS row with no plain part, and no assembly that already has members,
-- gets a plain part. The part number keeps an existing spelling when there is one.
insert into parts (
  user_id, part_number, description, part_type, section, manufacturer, vendor, uom, unit,
  unit_cost, list_price, notes, active, is_assembly, labor_hours, source_format, catalogs
)
select
  g.shop_id,
  coalesce(c.part_number, g.part_number),
  g.description,
  'Material',
  'Material',
  g.manufacturer,
  g.vendor,
  'ea',
  'ea',
  g.unit_cost,
  g.unit_cost,
  '',
  true,
  false,
  g.labor_hours,
  'estimating',
  '[]'
from mig_0186_gvoss g
left join mig_0186_any_canon c
  on c.user_id = g.shop_id
 and c.part_key = g.part_key
where not exists (
  select 1
  from mig_0186_parts p
  where p.user_id = g.shop_id
    and p.part_key = g.part_key
    and not p.is_assembly
)
  and not exists (
    select 1
    from mig_0186_lined lined
    where lined.user_id = g.shop_id
      and lined.part_key = g.part_key
  );

-- Seen again so the assembly can copy a plain part that the statement above just added.
create temp table mig_0186_material_canon as
select distinct on (user_id, lower(part_number))
  user_id,
  lower(part_number) as part_key,
  part_number
from parts
where not is_assembly
  and part_number <> ''
order by user_id, lower(part_number), id;

create index if not exists mig_0186_material_canon_idx
  on mig_0186_material_canon (user_id, part_key);
analyze mig_0186_material_canon;

insert into parts (
  user_id, part_number, description, part_type, section, manufacturer, vendor, uom, unit,
  unit_cost, list_price, notes, active, is_assembly, labor_hours, source_format, catalogs
)
select
  g.shop_id,
  coalesce(c.part_number, g.part_number),
  g.description,
  'Assembly',
  'Assembly',
  'Assembly',
  'Internal',
  'ea',
  'ea',
  g.unit_cost,
  g.unit_cost,
  '',
  true,
  true,
  g.labor_hours,
  'estimating',
  '["GVOSS All Templates"]'
from mig_0186_gvoss g
left join mig_0186_material_canon c
  on c.user_id = g.shop_id
 and c.part_key = g.part_key
where not exists (
  select 1
  from mig_0186_parts p
  where p.user_id = g.shop_id
    and p.part_key = g.part_key
    and p.is_assembly
);

create temp table mig_0186_assemblies as
select id, user_id, lower(part_number) as part_key
from parts
where is_assembly;

create index if not exists mig_0186_assemblies_idx
  on mig_0186_assemblies (user_id, part_key, id);
analyze mig_0186_assemblies;

update parts p
set
  unit_cost = src.unit_cost,
  list_price = src.list_price,
  catalogs = (
    select coalesce(jsonb_agg(to_jsonb(n) order by n), '[]'::jsonb)::text
    from (
      select distinct n
      from unnest(crok_catalog_names(p.catalogs) || array['GVOSS All Templates']) as n
      where btrim(n) <> ''
    ) kept
  )
from (
  select distinct on (g.shop_id, g.part_key)
    a.id as part_id,
    g.unit_cost,
    g.list_price
  from mig_0186_gvoss g
  join mig_0186_assemblies a
    on a.user_id = g.shop_id
   and a.part_key = g.part_key
  order by g.shop_id, g.part_key, a.id
) src
where p.id = src.part_id;

insert into catalog_prices (shop_id, catalog_name, part_id, unit_cost, list_price)
select p.user_id, 'GVOSS All Templates', p.id, p.unit_cost, p.list_price
from parts p
where coalesce(p.is_assembly, false) = true
  and 'GVOSS All Templates' = any(crok_catalog_names(p.catalogs))
on conflict (shop_id, catalog_name, part_id) do update
set unit_cost = excluded.unit_cost,
    list_price = excluded.list_price;

-- A GVOSS row with no child lines yet is an assembly of one.
insert into assembly_members (user_id, assembly_id, component_id, qty, source_format, customer_supplied, group_label)
select a.user_id, a.id, m.id, 1, 'estimating', false, ''
from parts a
join parts m
  on m.user_id = a.user_id
 and m.part_number = a.part_number
 and coalesce(m.is_assembly, false) = false
where coalesce(a.is_assembly, false) = true
  and 'GVOSS All Templates' = any(crok_catalog_names(a.catalogs))
  and a.id <> m.id
  and not exists (select 1 from assembly_members am where am.assembly_id = a.id);

drop table if exists mig_0186_assemblies;
drop table if exists mig_0186_material_canon;
drop table if exists mig_0186_lined;
drop table if exists mig_0186_any_canon;
drop table if exists mig_0186_parts;
drop table if exists mig_0186_price_winners;
drop table if exists mig_0186_part_catalogs;
drop table if exists mig_0186_materials;
drop table if exists mig_0186_existing_materials;
drop table if exists mig_0186_gvoss;
drop table if exists mig_0186_part_winners;
drop table if exists mig_0186_src;
