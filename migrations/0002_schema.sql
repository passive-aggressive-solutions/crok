-- Open PM / estimate desk — per-user shop data
create table if not exists projects (
  id serial primary key,
  user_id text not null,
  year int not null,
  seq int not null,
  number text not null,
  name text not null,
  client text not null default '',
  description text not null default '',
  overhead_pct double precision not null default 0.10,
  profit_pct double precision not null default 0.15,
  tax_pct double precision not null default 0.0825,
  tax_exempt boolean not null default false,
  print_show_parts boolean not null default true,
  print_show_notes boolean not null default true,
  print_show_sigs boolean not null default true,
  print_valid_days int not null default 30,
  created_at timestamptz not null default now(),
  status text not null default 'estimate',
  job_start date,
  job_finish date,
  pm_owner text not null default '',
  pm_notes text not null default ''
);
create unique index if not exists projects_user_number_idx on projects (user_id, number);
create index if not exists projects_user_id_idx on projects (user_id);
create index if not exists projects_user_status_idx on projects (user_id, status);

create table if not exists line_items (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  section text not null default 'Labor',
  part_number text not null default '',
  description text not null,
  qty double precision not null default 1,
  unit text not null default 'ea',
  unit_cost double precision not null default 0,
  sort_order int not null default 0
);
create index if not exists line_items_project_idx on line_items (project_id);
create index if not exists line_items_user_idx on line_items (user_id);

create table if not exists change_orders (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  number text not null default '',
  title text not null,
  amount double precision not null default 0,
  status text not null default 'open',
  notes text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists change_orders_project_idx on change_orders (project_id);

create table if not exists schedule_items (
  id serial primary key,
  user_id text not null,
  project_id int not null references projects(id) on delete cascade,
  name text not null,
  start_on date,
  finish_on date,
  pct double precision not null default 0,
  notes text not null default ''
);
create index if not exists schedule_items_project_idx on schedule_items (project_id);
