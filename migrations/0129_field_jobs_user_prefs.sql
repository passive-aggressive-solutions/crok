-- Field-job tables and preference columns used to be created on the first
-- request. ALTER TABLE takes an exclusive lock even when the column is
-- already there, and a second copy of the server module would run it again
-- while an accept held a read lock. That waited out the statement timeout,
-- rolled back, and left the next accept to do the same thing.
--
-- These statements are the old request setup. Production may already have
-- every table and column. Each one is skipped when it is already there.
-- Numbers on existing jobs are not changed.

create table if not exists field_jobs (
  id serial primary key,
  user_id text not null,
  number text not null,
  name text not null,
  client text not null default '',
  industry text not null default 'General',
  source_ref text not null default '',
  source_rev int not null default 0,
  snapshot text not null default '{}',
  created_at timestamptz not null default now()
);
alter table field_jobs add column if not exists year int;
alter table field_jobs add column if not exists shop_id text;
alter table field_jobs add column if not exists office_id int;

update field_jobs
   set year = extract(year from (created_at at time zone 'America/New_York'))::int
 where year is null;

create index if not exists field_jobs_year_idx on field_jobs (year, created_at desc);

create table if not exists field_folders (
  id serial primary key,
  job_id int not null references field_jobs(id) on delete cascade,
  name text not null,
  locked boolean not null default false,
  parent_id int
);
alter table field_folders add column if not exists parent_id int;
alter table field_folders add column if not exists deleted_at timestamptz;
alter table field_folders add column if not exists deleted_by text;
alter table field_folders add column if not exists trash_batch text;
alter table field_folders add column if not exists trash_root boolean not null default false;

create table if not exists field_my_jobs (
  user_id text not null,
  job_id int not null references field_jobs(id) on delete cascade,
  primary key (user_id, job_id)
);

insert into field_my_jobs (user_id, job_id)
select user_id, id from field_jobs
on conflict do nothing;

create table if not exists field_files (
  id serial primary key,
  job_id int not null references field_jobs(id) on delete cascade,
  folder_id int not null references field_folders(id) on delete cascade,
  filename text not null,
  body text not null default '',
  size int not null default 0,
  created_at timestamptz not null default now()
);
alter table field_files add column if not exists content_type text not null default 'text/plain';
alter table field_files add column if not exists data bytea;
alter table field_files add column if not exists locked_by text;
alter table field_files add column if not exists locked_at timestamptz;
alter table field_files add column if not exists created_by text not null default '';
alter table field_files add column if not exists shelf_id int;
alter table field_files add column if not exists sha256 text;
alter table field_files add column if not exists moved_at timestamptz;
alter table field_files add column if not exists deleted_at timestamptz;
alter table field_files add column if not exists deleted_by text;
alter table field_files add column if not exists trash_batch text;
alter table field_files add column if not exists trash_root boolean not null default false;

create table if not exists field_folder_rules (
  id serial primary key,
  user_id text not null,
  industry text not null,
  name text not null,
  locked boolean not null default false
);

create table if not exists field_industries (
  id serial primary key,
  user_id text not null,
  name text not null,
  locked boolean not null default false,
  sort_order int not null default 0,
  unique (user_id, name)
);

create table if not exists field_upload (
  id text primary key,
  user_id text not null,
  data bytea not null,
  size int not null
);

-- 0080 and 0092 already add these. Repeated so a database that missed them
-- is healed here, and so a request never alters user_prefs.
create table if not exists user_prefs (
  user_id text primary key,
  temp_unit text not null default 'F'
);
alter table user_prefs add column if not exists pinned_modules text;
alter table user_prefs add column if not exists menu_pinned boolean;
