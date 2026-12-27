create table if not exists part_types (
  id serial primary key,
  user_id text not null,
  name text not null,
  sort_order int not null default 0
);
create unique index if not exists part_types_user_name_idx on part_types (user_id, name);

alter table parts add column if not exists part_type text;
alter table parts add column if not exists manufacturer text not null default '';
alter table parts add column if not exists mfg_part text not null default '';
alter table parts add column if not exists vendor text not null default '';
alter table parts add column if not exists uom text;
alter table parts add column if not exists list_price double precision not null default 0;
alter table parts add column if not exists active boolean not null default true;
alter table parts add column if not exists is_assembly boolean not null default false;
alter table parts add column if not exists is_locked boolean not null default false;
update parts set part_type = coalesce(nullif(part_type, ''), section, 'Misc');
update parts set uom = coalesce(nullif(uom, ''), unit, 'ea');

create table if not exists assembly_members (
  id serial primary key,
  user_id text not null,
  assembly_id int not null references parts(id) on delete cascade,
  component_id int not null references parts(id) on delete restrict,
  qty double precision not null default 1
);
create index if not exists assembly_members_assembly_idx on assembly_members (assembly_id);
create index if not exists assembly_members_user_idx on assembly_members (user_id);
