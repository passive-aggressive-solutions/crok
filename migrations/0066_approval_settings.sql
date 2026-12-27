-- Installer phase 0: the "approvals on" setting moves out of Accounting into core, so Approvals
-- and Time work with Accounting switched off. shop_id '*' is the company-wide default; a row per
-- shop may override it. Existing behaviour is carried over: approvals are on exactly where the
-- 0045 approval columns exist (that was the old switch). Additive and idempotent.

create table if not exists approval_settings (
  shop_id text primary key,
  enabled boolean not null default true,
  timesheets boolean not null default true,
  receipts boolean not null default true,
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

insert into approval_settings (shop_id, enabled, updated_by)
select '*',
       (select count(*) from information_schema.columns
         where (table_name, column_name) in (('expense_items', 'approval_status'), ('account_items', 'approval_status'),
                                             ('time_weeks', 'status'), ('employees', 'supervisor_employee_id'))) >= 4,
       'migration 0066'
on conflict (shop_id) do nothing;
