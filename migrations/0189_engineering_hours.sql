-- Hour types for an assembly template. Row 1 holds per-unit hours:
--   DA Eng, DB Eng OT, DC Shop, DD SU/DB, DE SU/DB OT, DF SB, DG SB OT, DH Shop Wire.
-- A blank cell is 0. Values are filled by a later import, not by this file.
--
-- parts.labor_hours stays the shop-hours column that list column I and the
-- column M check already use. This file does not read or update it, and it
-- does not match parts to list rows. 0186 hung on that kind of join.
--
-- 0187 is claimed by unmerged work. 0188 is part types. This is 0189.
-- Applied once, in basename order, by scripts/migrate.mjs. A second run
-- creates nothing new and inserts a type only when that company lacks it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists hour_types (
  id serial primary key,
  company_id text not null,
  code text not null,
  label text not null,
  sort_order int not null default 0,
  source_column text not null default '',
  active boolean not null default true,
  adjustment_pct double precision not null default 0,
  constraint hour_types_code_len check (char_length(btrim(code)) between 1 and 40),
  constraint hour_types_label_len check (char_length(btrim(label)) between 1 and 80),
  constraint hour_types_column_chk check (source_column = '' or source_column ~ '^[A-Z]{1,3}$'),
  constraint hour_types_adjustment_chk check (adjustment_pct >= 0 and adjustment_pct <= 1)
);

create unique index if not exists hour_types_company_code_uq
  on hour_types (company_id, lower(btrim(code)));

create index if not exists hour_types_company_sort_idx
  on hour_types (company_id, active, sort_order, id);

create table if not exists part_hours (
  id serial primary key,
  company_id text not null,
  part_id int not null,
  hour_type_id int not null,
  hours double precision not null default 0,
  constraint part_hours_hours_chk check (hours >= 0)
);

create unique index if not exists part_hours_part_type_uq
  on part_hours (company_id, part_id, hour_type_id);

create index if not exists part_hours_company_part_idx
  on part_hours (company_id, part_id);

create table if not exists price_list_row_hours (
  id serial primary key,
  row_id int not null,
  hour_type_id int not null,
  hours double precision,
  constraint price_list_row_hours_hours_chk check (hours is null or hours >= 0)
);

create unique index if not exists price_list_row_hours_row_type_uq
  on price_list_row_hours (row_id, hour_type_id);

create index if not exists price_list_row_hours_row_idx
  on price_list_row_hours (row_id);

-- One insert for every company that already has parts, people, or print settings.
-- The type list is eight rows wide. It does not walk parts.
insert into hour_types (company_id, code, label, sort_order, source_column, active, adjustment_pct)
select companies.company_id, types.code, types.label, types.sort_order, types.source_column, true, 0
from (
  select distinct user_id as company_id from parts where btrim(user_id) <> ''
  union
  select distinct shop_id from employees where btrim(coalesce(shop_id, '')) <> ''
  union
  select distinct user_id from print_prefs where btrim(user_id) <> ''
) companies
cross join (
  values
    ('eng', 'Eng Hours', 1, 'DA'),
    ('eng_ot', 'Eng OT Hours', 2, 'DB'),
    ('shop', 'Shop Hours', 3, 'DC'),
    ('su_db', 'SU/DB Hours', 4, 'DD'),
    ('su_db_ot', 'SU/DB OT Hours', 5, 'DE'),
    ('sb', 'SB Hours', 6, 'DF'),
    ('sb_ot', 'SB OT Hours', 7, 'DG'),
    ('shop_wire', 'Shop Wire Hours', 8, 'DH')
) as types(code, label, sort_order, source_column)
where not exists (
  select 1 from hour_types existing
  where existing.company_id = companies.company_id
    and lower(btrim(existing.code)) = lower(types.code)
);
