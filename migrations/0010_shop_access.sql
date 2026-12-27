-- Shop-wide employee access (global to the shop) and per-user assistant levels.
create table if not exists employees (
  id serial primary key,
  shop_id text not null,
  user_id text,
  name text not null,
  email text not null default '',
  role text not null default 'estimator',
  active boolean not null default true
);
create index if not exists employees_shop_idx on employees (shop_id);
create unique index if not exists employees_shop_user_idx on employees (shop_id, user_id)
  where user_id is not null;

create table if not exists employee_access (
  employee_id int not null references employees(id) on delete cascade,
  module_id text not null,
  access text not null default 'none',
  primary key (employee_id, module_id)
);

create table if not exists assistant_prefs (
  user_id text not null,
  module_id text not null,
  level int not null default 5,
  primary key (user_id, module_id)
);
