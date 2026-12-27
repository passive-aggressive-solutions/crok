create table if not exists parts (
  id serial primary key,
  user_id text not null,
  part_number text not null default '',
  description text not null,
  section text not null default 'Material',
  unit text not null default 'ea',
  unit_cost double precision not null default 0,
  notes text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists parts_user_idx on parts (user_id);
create index if not exists parts_user_section_idx on parts (user_id, section);
create unique index if not exists parts_user_number_idx
  on parts (user_id, part_number)
  where part_number <> '';
