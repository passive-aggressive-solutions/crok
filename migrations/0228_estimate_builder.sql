-- Estimate builder. Defaults live on the catalog part. Assemblies are parts
-- with is_assembly, and they keep their own defaults (nothing is summed).
-- Placed items, copied attributes, and links live on the estimate.
-- Lines the builder writes are marked with line_items.builder_item_id.
-- This file only adds columns, tables, and indexes. It does not delete rows.
-- load_amps defaults to 99 so existing parts and assemblies have a test value.
-- Re-running is safe: ADD COLUMN and CREATE use IF NOT EXISTS, and checks
-- are dropped before they are added.
-- Rollback is the previous deb plus a dump restore. Do not drop these tables
-- on a shop that has already saved a builder.
-- 0156 is reserved. 0178 is unused. 0227 is grok. This is 0228.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table parts add column if not exists belongs_to text not null default '';
alter table parts add column if not exists power_zone text not null default '';
alter table parts add column if not exists load_amps double precision not null default 99;
alter table parts add column if not exists load_type text not null default 'AC';
alter table parts add column if not exists receives_from_1 text not null default '';
alter table parts add column if not exists receives_from_2 text not null default '';
alter table parts add column if not exists receives_from_3 text not null default '';
alter table parts add column if not exists receives_from_4 text not null default '';
alter table parts add column if not exists receives_from_5 text not null default '';
alter table parts add column if not exists sends_to_1 text not null default '';
alter table parts add column if not exists sends_to_2 text not null default '';
alter table parts add column if not exists sends_to_3 text not null default '';
alter table parts add column if not exists sends_to_4 text not null default '';
alter table parts add column if not exists sends_to_5 text not null default '';

alter table parts drop constraint if exists parts_builder_load_type_chk;
alter table parts add constraint parts_builder_load_type_chk check (load_type in ('AC', 'DC'));

create table if not exists part_builder_capabilities (
  part_id int not null references parts(id) on delete cascade,
  slot smallint not null check (slot between 1 and 5),
  attr_key text not null default '',
  attr_value text not null default '',
  primary key (part_id, slot)
);

create table if not exists estimate_builder_items (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  part_id int references parts(id) on delete set null,
  source_kind text not null default 'part',
  part_number text not null default '',
  name text not null default '',
  pos_x double precision not null default 0,
  pos_y double precision not null default 0,
  unit text not null default 'ea',
  unit_cost double precision not null default 0,
  belongs_to text not null default '',
  power_zone text not null default '',
  load_amps double precision not null default 99,
  load_type text not null default 'AC',
  receives_from_1 text not null default '',
  receives_from_2 text not null default '',
  receives_from_3 text not null default '',
  receives_from_4 text not null default '',
  receives_from_5 text not null default '',
  sends_to_1 text not null default '',
  sends_to_2 text not null default '',
  sends_to_3 text not null default '',
  sends_to_4 text not null default '',
  sends_to_5 text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table estimate_builder_items drop constraint if exists estimate_builder_items_kind_chk;
alter table estimate_builder_items add constraint estimate_builder_items_kind_chk
  check (source_kind in ('part', 'assembly'));

alter table estimate_builder_items drop constraint if exists estimate_builder_items_load_type_chk;
alter table estimate_builder_items add constraint estimate_builder_items_load_type_chk
  check (load_type in ('AC', 'DC'));

create index if not exists estimate_builder_items_project_idx
  on estimate_builder_items (project_id, id);

create table if not exists estimate_builder_capabilities (
  item_id int not null references estimate_builder_items(id) on delete cascade,
  slot smallint not null check (slot between 1 and 5),
  attr_key text not null default '',
  attr_value text not null default '',
  primary key (item_id, slot)
);

create table if not exists estimate_builder_links (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  from_item_id int not null references estimate_builder_items(id) on delete cascade,
  to_item_id int not null references estimate_builder_items(id) on delete cascade,
  from_slot smallint not null,
  to_slot smallint not null
);

alter table estimate_builder_links drop constraint if exists estimate_builder_links_slots_chk;
alter table estimate_builder_links add constraint estimate_builder_links_slots_chk
  check (
    from_slot between 1 and 5
    and to_slot between 1 and 5
    and from_item_id <> to_item_id
  );

create unique index if not exists estimate_builder_links_from_slot_idx
  on estimate_builder_links (from_item_id, from_slot);
create unique index if not exists estimate_builder_links_to_slot_idx
  on estimate_builder_links (to_item_id, to_slot);
create unique index if not exists estimate_builder_links_pair_idx
  on estimate_builder_links (from_item_id, to_item_id);
create index if not exists estimate_builder_links_project_idx
  on estimate_builder_links (project_id);

alter table line_items add column if not exists builder_item_id int;
create unique index if not exists line_items_builder_item_uidx
  on line_items (project_id, builder_item_id)
  where builder_item_id is not null;
