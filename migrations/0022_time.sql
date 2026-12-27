-- Shop time. Punches and hour blocks, charged to a job, a proposal, or a numbered task.
create table if not exists time_codes (
  id serial primary key,
  code int not null unique,
  name text not null,
  active boolean not null default true,
  sort_order int not null default 0
);

create table if not exists time_segments (
  id serial primary key,
  user_id text not null,
  work_date date not null,
  in_min int,
  out_min int,
  hours double precision not null default 0,
  pay text not null,
  charge text not null,
  project_id int,
  code_id int not null,
  note text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists time_segments_user_date_idx on time_segments (user_id, work_date);
