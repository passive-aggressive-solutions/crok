-- Estimate builder hierarchy. Area contains systems, a system contains
-- zones, and a zone contains shells. A shell is one estimate section.
-- Muscles are the labor boxes on a shell's perimeter. Flow links order
-- shells and systems. This file only adds tables, columns, and indexes.
-- It does not delete rows.
-- 0174 creates estimate_sections. A check that applies later files first
-- must not fail here. A normal apply already has that table, and the
-- section foreign key is added then.
-- Re-running is safe: CREATE and ADD use IF NOT EXISTS, and checks are
-- dropped before they are added.
-- Rollback, after a dump restore if any of these rows should stay:
--   alter table estimate_builder_items drop constraint if exists estimate_builder_items_shell_fk;
--   alter table estimate_builder_items drop column if exists shell_id;
--   drop table if exists estimate_builder_flow_links;
--   drop table if exists estimate_builder_muscle_links;
--   drop table if exists estimate_builder_muscle_entries;
--   drop table if exists estimate_builder_muscles;
--   drop table if exists estimate_builder_shell_attrs;
--   drop table if exists estimate_builder_shells;
--   drop table if exists estimate_builder_zones;
--   drop table if exists estimate_builder_systems;
--   drop table if exists estimate_builder_areas;
-- 0156 is reserved. 0178 is unused. 0229 is builder quantity. This is 0230.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists estimate_builder_areas (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  name text not null default 'Area 1',
  pos_x double precision not null default 0,
  pos_y double precision not null default 0,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists estimate_builder_areas_project_idx
  on estimate_builder_areas (project_id, sort_order, id);

create table if not exists estimate_builder_systems (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  area_id int not null references estimate_builder_areas(id) on delete cascade,
  name text not null default 'System 1',
  pos_x double precision not null default 0,
  pos_y double precision not null default 0,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists estimate_builder_systems_project_idx
  on estimate_builder_systems (project_id, area_id, sort_order, id);

create table if not exists estimate_builder_zones (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  system_id int not null references estimate_builder_systems(id) on delete cascade,
  name text not null default 'Zone 1',
  pos_x double precision not null default 0,
  pos_y double precision not null default 0,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists estimate_builder_zones_project_idx
  on estimate_builder_zones (project_id, system_id, sort_order, id);

create table if not exists estimate_builder_shells (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  zone_id int not null references estimate_builder_zones(id) on delete cascade,
  section_id int,
  name text not null default '',
  shell_type text not null default 'conveyor',
  pos_x double precision not null default 0,
  pos_y double precision not null default 0,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table estimate_builder_shells drop constraint if exists estimate_builder_shells_type_chk;
alter table estimate_builder_shells add constraint estimate_builder_shells_type_chk
  check (char_length(btrim(shell_type)) between 1 and 40);

create index if not exists estimate_builder_shells_project_idx
  on estimate_builder_shells (project_id, zone_id, sort_order, id);
create index if not exists estimate_builder_shells_section_idx
  on estimate_builder_shells (section_id);

do $$
begin
  if to_regclass('public.estimate_sections') is null then
    return;
  end if;
  alter table estimate_builder_shells drop constraint if exists estimate_builder_shells_section_fk;
  alter table estimate_builder_shells
    add constraint estimate_builder_shells_section_fk
    foreign key (section_id) references estimate_sections(id) on delete set null;
end $$;

create table if not exists estimate_builder_shell_attrs (
  shell_id int not null references estimate_builder_shells(id) on delete cascade,
  slot smallint not null check (slot between 1 and 12),
  attr_key text not null default '',
  attr_value text not null default '',
  primary key (shell_id, slot)
);

create table if not exists estimate_builder_muscles (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  shell_id int not null references estimate_builder_shells(id) on delete cascade,
  labor_key text not null,
  label text not null default '',
  pos_x double precision not null default 0,
  pos_y double precision not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists estimate_builder_muscles_shell_key_idx
  on estimate_builder_muscles (shell_id, labor_key);
create index if not exists estimate_builder_muscles_project_idx
  on estimate_builder_muscles (project_id, shell_id);

create table if not exists estimate_builder_muscle_entries (
  id serial primary key,
  muscle_id int not null references estimate_builder_muscles(id) on delete cascade,
  item_id int references estimate_builder_items(id) on delete cascade,
  source text not null default 'bucket',
  hours double precision not null default 0,
  qty double precision not null default 1,
  label text not null default ''
);

alter table estimate_builder_muscle_entries drop constraint if exists estimate_builder_muscle_entries_source_chk;
alter table estimate_builder_muscle_entries add constraint estimate_builder_muscle_entries_source_chk
  check (source in ('bucket', 'standalone'));

create unique index if not exists estimate_builder_muscle_entries_item_idx
  on estimate_builder_muscle_entries (muscle_id, item_id);

create table if not exists estimate_builder_muscle_links (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  from_muscle_id int not null references estimate_builder_muscles(id) on delete cascade,
  to_muscle_id int not null references estimate_builder_muscles(id) on delete cascade,
  complement_pct smallint not null default 50
);

alter table estimate_builder_muscle_links drop constraint if exists estimate_builder_muscle_links_pct_chk;
alter table estimate_builder_muscle_links add constraint estimate_builder_muscle_links_pct_chk
  check (complement_pct > 0 and complement_pct < 100 and from_muscle_id <> to_muscle_id);

create unique index if not exists estimate_builder_muscle_links_pair_idx
  on estimate_builder_muscle_links (from_muscle_id, to_muscle_id);
create index if not exists estimate_builder_muscle_links_project_idx
  on estimate_builder_muscle_links (project_id);

create table if not exists estimate_builder_flow_links (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  kind text not null,
  from_shell_id int references estimate_builder_shells(id) on delete cascade,
  to_shell_id int references estimate_builder_shells(id) on delete cascade,
  from_system_id int references estimate_builder_systems(id) on delete cascade,
  to_system_id int references estimate_builder_systems(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table estimate_builder_flow_links drop constraint if exists estimate_builder_flow_links_kind_chk;
alter table estimate_builder_flow_links add constraint estimate_builder_flow_links_kind_chk
  check (
    (
      kind = 'shell'
      and from_shell_id is not null
      and to_shell_id is not null
      and from_shell_id <> to_shell_id
      and from_system_id is null
      and to_system_id is null
    )
    or (
      kind = 'system'
      and from_system_id is not null
      and to_system_id is not null
      and from_system_id <> to_system_id
      and from_shell_id is null
      and to_shell_id is null
    )
  );

create unique index if not exists estimate_builder_flow_shell_pair_idx
  on estimate_builder_flow_links (from_shell_id, to_shell_id)
  where kind = 'shell';
create unique index if not exists estimate_builder_flow_system_pair_idx
  on estimate_builder_flow_links (from_system_id, to_system_id)
  where kind = 'system';
create index if not exists estimate_builder_flow_project_idx
  on estimate_builder_flow_links (project_id, kind);

alter table estimate_builder_items add column if not exists shell_id int;

alter table estimate_builder_items drop constraint if exists estimate_builder_items_shell_fk;
alter table estimate_builder_items
  add constraint estimate_builder_items_shell_fk
  foreign key (shell_id) references estimate_builder_shells(id) on delete set null;

create index if not exists estimate_builder_items_shell_idx
  on estimate_builder_items (shell_id);
