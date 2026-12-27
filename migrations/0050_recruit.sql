-- Recruit, phase 1: jobs (draft/open/closed), per-company hiring stages, interviewer assignments.
-- Internal only: nothing here is public. Additive and idempotent. Applied once by scripts/migrate.mjs.

create table if not exists recruit_stage (
  id serial primary key,
  shop_id text not null,
  name text not null,
  sort_order integer not null default 0,
  kind text not null default 'active' check (kind in ('active', 'hired', 'rejected')),
  created_at timestamptz not null default now(),
  unique (shop_id, name)
);
create index if not exists recruit_stage_shop_idx on recruit_stage (shop_id, sort_order);

create table if not exists recruit_job (
  id serial primary key,
  shop_id text not null,
  title text not null,
  department text not null default '',
  location text not null default '',
  employment_type text not null default 'full_time',
  pay_min numeric(12,2),
  pay_max numeric(12,2),
  description text not null default '',
  status text not null default 'draft' check (status in ('draft', 'open', 'closed')),
  owner_employee_id integer,
  posted_at timestamptz,
  closes_at date,
  closed_at timestamptz,
  is_demo boolean not null default false,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists recruit_job_shop_idx on recruit_job (shop_id, status);
create index if not exists recruit_job_owner_idx on recruit_job (shop_id, owner_employee_id);

create table if not exists recruit_job_interviewer (
  job_id integer not null references recruit_job(id) on delete cascade,
  employee_id integer not null,
  primary key (job_id, employee_id)
);
