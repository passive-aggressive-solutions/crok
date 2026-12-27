-- Installer phase 0: Jobs gets its own core permission (view / edit / admin), independent of
-- Estimates. Each person's current Jobs data access is what their Estimate access gave them, so
-- it is copied here once (source 'migrated-from-estimate'). While the Estimate module is visible,
-- the app keeps using the old Estimate check (no change for anyone); when Estimates is hidden,
-- Jobs uses this table and the Job tab grant. Additive and idempotent. Nothing is dropped.

create table if not exists job_permission (
  employee_id int primary key references employees(id) on delete cascade,
  level text not null check (level in ('none', 'view', 'edit', 'admin')),
  source text not null default 'admin',
  set_by text not null default '',
  set_at timestamptz not null default now()
);

insert into job_permission (employee_id, level, source, set_by)
select a.employee_id, a.access, 'migrated-from-estimate', 'migration 0067'
  from employee_access a
 where a.module_id = 'estimate' and a.access in ('none', 'view', 'edit', 'admin')
on conflict (employee_id) do nothing;
