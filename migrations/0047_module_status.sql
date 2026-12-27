-- Company Modules: an owner's status override per module (live, beta, in_progress, planned, hidden).
-- Null means "use the built-in status" from src/lib/modules.ts. Additive and idempotent.
create table if not exists company_module (
  module_id text primary key,
  installed boolean not null default false,
  size text not null default 'shop',
  volume text not null default '',
  ready boolean not null default false
);
alter table company_module add column if not exists status text;
alter table company_module drop constraint if exists company_module_status_check;
alter table company_module add constraint company_module_status_check
  check (status is null or status in ('live', 'beta', 'in_progress', 'planned', 'hidden'));
