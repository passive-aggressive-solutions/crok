-- Accounting phase 2a: shop settings (basis, fiscal year, retainage, labor), payment sources and
-- reimbursements, retainage overrides, labor cost rates. Additive only; every statement is idempotent.
-- src/lib/accounting.ts runs this file on demand behind the same preview guard as 0036.

insert into acct_coa_template (code, name, type, subtype, sort_order) values
  ('1020', 'Petty cash', 'asset', 'cash', 25),
  ('2060', 'Company card 1', 'liability', 'card', 111),
  ('2061', 'Company card 2', 'liability', 'card', 112),
  ('2410', 'Accrued wages (job labor)', 'liability', 'accrued_wages', 161),
  ('3950', 'Opening balance equity', 'equity', 'opening', 215)
on conflict (code) do nothing;

create table if not exists acct_settings (
  shop_id text primary key,
  basis text not null default 'accrual' check (basis in ('accrual', 'cash')),
  fiscal_year_start_month int not null default 1 check (fiscal_year_start_month between 1 and 12),
  retainage_ar_pct numeric(6, 3) not null default 0 check (retainage_ar_pct between 0 and 50),
  retainage_ap_pct numeric(6, 3) not null default 0 check (retainage_ap_pct between 0 and 50),
  labor_burden_pct numeric(6, 2) not null default 0 check (labor_burden_pct between 0 and 300),
  owner_time text not null default 'exclude' check (owner_time in ('exclude', 'rate')),
  owner_rate numeric(10, 2) not null default 0 check (owner_rate >= 0),
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

create table if not exists acct_payment_sources (
  id serial primary key,
  shop_id text not null,
  name text not null check (char_length(name) between 1 and 80),
  kind text not null check (kind in ('card', 'cash', 'personal', 'bank')),
  account_id int not null references acct_accounts(id),
  last4 text not null default '' check (last4 ~ '^[0-9]{0,4}$'),
  is_default boolean not null default false,
  active boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);
create unique index if not exists acct_payment_sources_name_idx on acct_payment_sources (shop_id, lower(name));

alter table expense_items add column if not exists payment_source_id int;
alter table account_items add column if not exists payment_source_id int;
alter table acct_journal_lines add column if not exists employee_id int;
create index if not exists acct_lines_employee_idx on acct_journal_lines (shop_id, employee_id) where employee_id is not null;

-- Paying an employee back for receipts they bought with their own money.
create table if not exists acct_reimbursements (
  id serial primary key,
  shop_id text not null,
  employee_id int not null,
  paid_on date not null,
  amount numeric(14, 2) not null check (amount > 0),
  bank_account_id int not null references acct_accounts(id),
  reference text not null default '',
  journal_id bigint,
  created_by text not null default '',
  created_at timestamptz not null default now()
);

-- Retainage overrides: invoice/bill > job > customer/vendor > shop default.
alter table acct_customers add column if not exists retainage_pct numeric(6, 3);
alter table acct_vendors add column if not exists retainage_pct numeric(6, 3);
create table if not exists acct_job_settings (
  shop_id text not null,
  project_id int not null,
  retainage_ar_pct numeric(6, 3),
  retainage_ap_pct numeric(6, 3),
  primary key (shop_id, project_id)
);

-- AP retainage release (mirrors AR).
alter table acct_bills add column if not exists retainage_released numeric(14, 2) not null default 0;

-- Labor cost: wage per person, burden % (blank = shop default).
create table if not exists acct_labor_rates (
  id serial primary key,
  shop_id text not null,
  user_id text not null,
  wage numeric(10, 2) not null check (wage >= 0),
  burden_pct numeric(6, 2) check (burden_pct between 0 and 300),
  effective_from date not null default '2000-01-01',
  created_by text not null default '',
  created_at timestamptz not null default now()
);
create unique index if not exists acct_labor_rates_idx on acct_labor_rates (shop_id, user_id, effective_from);
