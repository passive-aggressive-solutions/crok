-- Lab GPU mode and the coder job tier.
-- The tier is the desk choice (fast, heavy, big). The runner maps it to a
-- llama-swap model id. Lab GPU mode is one install switch, default off.
-- 0156 is reserved. 0178 is unused. 0235 is the estimate builder frame size.
-- This is 0236.
--
-- Down path: migrations/down/0236_lab_gpu_coder_tier.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table coder_jobs add column if not exists tier text not null default 'fast';

do $$ begin
  alter table coder_jobs
    add constraint coder_jobs_tier
    check (tier in ('fast', 'heavy', 'big'));
exception when duplicate_object then null;
end $$;

create table if not exists lab_gpu_mode (
  id integer primary key default 1,
  enabled boolean not null default false,
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  constraint lab_gpu_mode_singleton check (id = 1)
);

insert into lab_gpu_mode (id) values (1) on conflict (id) do nothing;

create table if not exists lab_gpu_audit (
  id bigserial primary key,
  at timestamptz not null default now(),
  actor_id text not null default '',
  enabled boolean not null
);

create index if not exists lab_gpu_audit_at_idx
  on lab_gpu_audit (at desc);
