-- Part lists: user-named charge lists (1-10 letters/digits, stored uppercase)
-- on an estimate or job. Purely additive: new tables plus nullable/defaulted
-- columns on line_items. Existing rows keep part_list_id null and behave as before.
-- The app creates the same shape lazily (ensurePartLists in src/lib/part-lists.ts).
create table if not exists part_lists (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  name text not null,
  sort_order int not null default 0,
  created_by text not null default '',
  created_at timestamptz not null default now()
);
create unique index if not exists part_lists_project_name_idx on part_lists (project_id, upper(name));
create index if not exists part_lists_user_idx on part_lists (user_id);

alter table line_items add column if not exists part_list_id int references part_lists(id) on delete cascade;
alter table line_items add column if not exists line_notes text not null default '';
alter table line_items add column if not exists purchased boolean not null default false;
alter table line_items add column if not exists purchased_at timestamptz;
alter table line_items add column if not exists purchased_by text;
create index if not exists line_items_part_list_idx on line_items (part_list_id) where part_list_id is not null;

create table if not exists part_list_events (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  part_list_id int,
  line_id int,
  action text not null,
  detail text not null default '',
  by_user text not null default '',
  at timestamptz not null default now()
);
create index if not exists part_list_events_list_idx on part_list_events (part_list_id, at desc);
