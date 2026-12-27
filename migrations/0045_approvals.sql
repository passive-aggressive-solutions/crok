-- Approvals: a supervisor (or an owner/admin) approves submitted timesheets and receipts before
-- accounting posts them. Additive only. Applied once by scripts/migrate.mjs (production builds).
-- Existing rows are backfilled as approved so the books do not change; new rows then default to
-- awaiting approval.

-- Each employee may have one supervisor (another employee in the same shop).
alter table employees add column if not exists supervisor_employee_id int;

-- time_weeks was created on demand by src/lib/time.ts; make sure it exists before altering it.
create table if not exists time_weeks (
  user_id text not null,
  week_start date not null,
  straight double precision not null,
  ot double precision not null,
  lines text not null default '[]',
  submitted_at timestamptz not null default now(),
  primary key (user_id, week_start)
);
alter table time_weeks add column if not exists status text not null default 'approved';
alter table time_weeks alter column status set default 'submitted';
alter table time_weeks add column if not exists approved_by text;
alter table time_weeks add column if not exists approved_at timestamptz;
alter table time_weeks add column if not exists rejected_by text;
alter table time_weeks add column if not exists rejected_at timestamptz;
alter table time_weeks add column if not exists reject_reason text not null default '';
alter table time_weeks add column if not exists reopened_by text;
alter table time_weeks add column if not exists reopened_at timestamptz;
alter table time_weeks add column if not exists reopen_reason text not null default '';
create index if not exists time_weeks_status_idx on time_weeks (status);

alter table expense_items add column if not exists approval_status text not null default 'approved';
alter table expense_items alter column approval_status set default 'pending';
alter table expense_items add column if not exists approved_by text;
alter table expense_items add column if not exists approved_at timestamptz;
alter table expense_items add column if not exists rejected_by text;
alter table expense_items add column if not exists rejected_at timestamptz;
alter table expense_items add column if not exists reject_reason text not null default '';
alter table expense_items add column if not exists reopened_by text;
alter table expense_items add column if not exists reopened_at timestamptz;
alter table expense_items add column if not exists reopen_reason text not null default '';
create index if not exists expense_items_approval_idx on expense_items (approval_status);

alter table account_items add column if not exists approval_status text not null default 'approved';
alter table account_items alter column approval_status set default 'pending';
alter table account_items add column if not exists approved_by text;
alter table account_items add column if not exists approved_at timestamptz;
alter table account_items add column if not exists rejected_by text;
alter table account_items add column if not exists rejected_at timestamptz;
alter table account_items add column if not exists reject_reason text not null default '';
alter table account_items add column if not exists reopened_by text;
alter table account_items add column if not exists reopened_at timestamptz;
alter table account_items add column if not exists reopen_reason text not null default '';
create index if not exists account_items_approval_idx on account_items (approval_status);
