-- Job cost codes: per job (field_jobs, the Job screen), user-created, not used in estimating.
-- field_jobs is created on demand by the Job screen, so there is no FK to it here.
create table if not exists job_cost_codes (
  id serial primary key,
  field_job_id int not null,
  code text not null check (code ~ '^[A-Za-z0-9][A-Za-z0-9.-]{0,9}$'),
  description text not null default '' check (char_length(description) <= 200),
  active boolean not null default true,
  sort_order double precision not null default 0,
  is_test boolean not null default false,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists job_cost_codes_job_code_uq on job_cost_codes (field_job_id, lower(code));
create index if not exists job_cost_codes_job_idx on job_cost_codes (field_job_id, sort_order);

-- Time: the cost code a segment was charged to, plus the code text at the time (renames keep history).
alter table time_segments add column if not exists cost_code_id int references job_cost_codes (id) on delete set null;
alter table time_segments add column if not exists cost_code text not null default '';
