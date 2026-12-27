create table if not exists tab_items (
  id serial primary key,
  user_id text not null,
  section text not null,
  code text not null default '',
  name text not null,
  description text not null default '',
  uom text not null default 'ea',
  unit_cost double precision not null default 85,
  sort_order int not null default 0,
  active boolean not null default true
);
create index if not exists tab_items_user_section_idx on tab_items (user_id, section, sort_order);
