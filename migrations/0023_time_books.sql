alter table time_segments add column if not exists field_job_id int;
alter table time_segments add column if not exists task_id int;

create table if not exists time_tasks (
  id serial primary key,
  code int not null unique,
  name text not null,
  active boolean not null default true,
  sort_order int not null default 0
);

create table if not exists time_holidays (
  id serial primary key,
  holiday_key text not null unique,
  on_date date not null,
  name text not null,
  official boolean not null default true,
  note text not null default ''
);
create index if not exists time_holidays_date_idx on time_holidays (on_date);
