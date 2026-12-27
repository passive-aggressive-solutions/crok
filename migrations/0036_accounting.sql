-- Accounting phase 1: double-entry general ledger, vendors/customers, AP bills, AR invoices.
-- Additive only: new acct_* tables, one new nullable column on expense_items, and a
-- chart-of-accounts template. Nothing existing is dropped or rewritten. Preview builds share the
-- production database, so every statement is idempotent. src/lib/accounting.ts also runs this file
-- on demand (imported raw), so a preview that skipped migrations still finds its tables.

-- Contractor chart of accounts template. Each shop gets its own copy (acct_accounts) on first use.
create table if not exists acct_coa_template (
  code text primary key,
  name text not null,
  type text not null check (type in ('asset', 'liability', 'equity', 'income', 'expense')),
  subtype text not null default '',
  sort_order int not null default 0
);
insert into acct_coa_template (code, name, type, subtype, sort_order) values
  ('1000', 'Operating checking', 'asset', 'bank', 10),
  ('1010', 'Payroll checking', 'asset', 'bank', 20),
  ('1100', 'Accounts receivable', 'asset', 'ar', 30),
  ('1150', 'Retainage receivable', 'asset', 'retainage_ar', 40),
  ('1200', 'Costs in excess of billings', 'asset', 'wip', 50),
  ('1300', 'Prepaid expenses', 'asset', '', 60),
  ('1500', 'Vehicles and equipment', 'asset', 'fixed', 70),
  ('1590', 'Accumulated depreciation', 'asset', 'contra', 80),
  ('2000', 'Accounts payable', 'liability', 'ap', 100),
  ('2050', 'Receipts paid, not yet cleared (card / cash)', 'liability', 'receipts_clearing', 110),
  ('2100', 'Employee reimbursements payable', 'liability', 'reimburse', 120),
  ('2150', 'Retainage payable', 'liability', 'retainage_ap', 130),
  ('2200', 'Billings in excess of costs', 'liability', 'wip', 140),
  ('2300', 'Sales tax payable', 'liability', 'sales_tax', 150),
  ('2400', 'Payroll liabilities', 'liability', '', 160),
  ('2700', 'Notes payable', 'liability', '', 170),
  ('3000', 'Owner equity', 'equity', '', 200),
  ('3100', 'Owner draws', 'equity', '', 210),
  ('3900', 'Retained earnings', 'equity', 'retained', 220),
  ('4000', 'Contract revenue', 'income', 'contract', 300),
  ('4100', 'Change order revenue', 'income', 'contract', 310),
  ('4900', 'Other income', 'income', '', 320),
  ('5000', 'Job cost: Labor', 'expense', 'job_cost', 400),
  ('5100', 'Job cost: Material', 'expense', 'job_cost', 410),
  ('5200', 'Job cost: Subcontract', 'expense', 'job_cost', 420),
  ('5300', 'Job cost: Equipment', 'expense', 'job_cost', 430),
  ('5310', 'Job cost: Rental', 'expense', 'job_cost', 440),
  ('5400', 'Job cost: Freight', 'expense', 'job_cost', 450),
  ('5500', 'Job cost: Permits and fees', 'expense', 'job_cost', 460),
  ('5600', 'Job cost: Consumables', 'expense', 'job_cost', 470),
  ('5900', 'Job cost: Misc', 'expense', 'job_cost', 480),
  ('6000', 'Overhead: Office and admin', 'expense', 'overhead', 500),
  ('6100', 'Overhead: Vehicles and fuel', 'expense', 'overhead', 510),
  ('6200', 'Overhead: Insurance', 'expense', 'overhead', 520),
  ('6300', 'Overhead: Rent and utilities', 'expense', 'overhead', 530),
  ('6400', 'Overhead: Shop tools and supplies', 'expense', 'overhead', 540),
  ('6500', 'Overhead: Professional fees', 'expense', 'overhead', 550),
  ('6600', 'Overhead: Officer and office wages', 'expense', 'overhead', 560),
  ('6700', 'Overhead: Depreciation', 'expense', 'overhead', 570),
  ('6900', 'Overhead: Employee reimbursements', 'expense', 'overhead', 580),
  ('6990', 'Overhead: Misc', 'expense', 'overhead', 590)
on conflict (code) do nothing;

create table if not exists acct_accounts (
  id serial primary key,
  shop_id text not null,
  code text not null check (code ~ '^[0-9]{3,6}$'),
  name text not null check (char_length(name) between 1 and 120),
  type text not null check (type in ('asset', 'liability', 'equity', 'income', 'expense')),
  subtype text not null default '',
  active boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now()
);
create unique index if not exists acct_accounts_shop_code_idx on acct_accounts (shop_id, code);

-- Receipts can carry one of the job's cost codes (job_cost_codes, migration 0035_cost_codes).
alter table expense_items add column if not exists job_cost_code_id int;

create table if not exists acct_vendors (
  id serial primary key,
  shop_id text not null,
  name text not null check (char_length(name) between 1 and 200),
  terms_days int not null default 30,
  is_1099 boolean not null default false,
  tax_id_last4 text not null default '',
  email text not null default '',
  phone text not null default '',
  address text not null default '',
  default_account_code text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists acct_vendors_shop_name_idx on acct_vendors (shop_id, lower(name));

create table if not exists acct_customers (
  id serial primary key,
  shop_id text not null,
  name text not null check (char_length(name) between 1 and 200),
  crm_account_id uuid,
  terms_days int not null default 30,
  email text not null default '',
  address text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists acct_customers_shop_name_idx on acct_customers (shop_id, lower(name));

create table if not exists acct_journal (
  id bigserial primary key,
  shop_id text not null,
  entry_date date not null,
  memo text not null default '',
  source_type text not null default 'manual',
  source_id text not null default '',
  reverses_id bigint,
  posted_by text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists acct_journal_shop_date_idx on acct_journal (shop_id, entry_date desc, id desc);
-- One posting per source document (receipt, bill, payment, invoice). Manual entries are exempt.
create unique index if not exists acct_journal_source_idx on acct_journal (shop_id, source_type, source_id)
  where source_type <> 'manual' and source_id <> '';

create table if not exists acct_journal_lines (
  id bigserial primary key,
  journal_id bigint not null references acct_journal(id) on delete cascade,
  shop_id text not null,
  account_id int not null references acct_accounts(id),
  debit numeric(14, 2) not null default 0 check (debit >= 0),
  credit numeric(14, 2) not null default 0 check (credit >= 0),
  project_id int,
  cost_code_id int,
  category text not null default '',
  vendor_id int,
  customer_id int,
  document_id int,
  memo text not null default '',
  check ((debit = 0) <> (credit = 0))
);
create index if not exists acct_lines_journal_idx on acct_journal_lines (journal_id);
create index if not exists acct_lines_account_idx on acct_journal_lines (shop_id, account_id);
create index if not exists acct_lines_project_idx on acct_journal_lines (shop_id, project_id);

-- The database refuses an entry whose debits and credits differ (checked at commit).
create or replace function acct_check_balanced() returns trigger language plpgsql as $f$
declare
  jid bigint;
  diff numeric;
begin
  jid := coalesce(new.journal_id, old.journal_id);
  select coalesce(sum(debit), 0) - coalesce(sum(credit), 0) into diff from acct_journal_lines where journal_id = jid;
  if diff <> 0 then
    raise exception 'Journal entry % is out of balance by %', jid, diff;
  end if;
  return null;
end
$f$;
drop trigger if exists acct_lines_balanced on acct_journal_lines;
create constraint trigger acct_lines_balanced after insert or update or delete on acct_journal_lines
  deferrable initially deferred for each row execute function acct_check_balanced();

create table if not exists acct_bank_accounts (
  id serial primary key,
  shop_id text not null,
  name text not null,
  last4 text not null default '',
  account_id int not null references acct_accounts(id),
  active boolean not null default true
);
create index if not exists acct_bank_shop_idx on acct_bank_accounts (shop_id);

create table if not exists acct_bills (
  id serial primary key,
  shop_id text not null,
  vendor_id int not null references acct_vendors(id),
  bill_no text not null default '',
  bill_date date not null,
  due_date date not null,
  project_id int,
  cost_code_id int,
  category text not null default '',
  account_id int not null references acct_accounts(id),
  amount numeric(14, 2) not null check (amount > 0),
  retainage numeric(14, 2) not null default 0 check (retainage >= 0),
  paid numeric(14, 2) not null default 0,
  status text not null default 'open' check (status in ('open', 'paid', 'void')),
  document_id int,
  memo text not null default '',
  journal_id bigint,
  created_by text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists acct_bills_shop_idx on acct_bills (shop_id, status, due_date);
create unique index if not exists acct_bills_document_idx on acct_bills (shop_id, document_id) where document_id is not null;

create table if not exists acct_bill_payments (
  id serial primary key,
  shop_id text not null,
  bill_id int not null references acct_bills(id),
  paid_on date not null,
  amount numeric(14, 2) not null check (amount > 0),
  bank_account_id int not null references acct_accounts(id),
  method text not null default 'check',
  reference text not null default '',
  journal_id bigint,
  created_by text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists acct_bill_payments_bill_idx on acct_bill_payments (bill_id);

create table if not exists acct_invoices (
  id serial primary key,
  shop_id text not null,
  customer_id int not null references acct_customers(id),
  project_id int,
  invoice_no text not null,
  kind text not null default 'standard' check (kind in ('standard', 'progress')),
  invoice_date date not null,
  due_date date not null,
  amount numeric(14, 2) not null check (amount > 0),
  retainage_pct numeric(6, 3) not null default 0 check (retainage_pct >= 0 and retainage_pct <= 50),
  retainage numeric(14, 2) not null default 0 check (retainage >= 0),
  retainage_released numeric(14, 2) not null default 0,
  paid numeric(14, 2) not null default 0,
  status text not null default 'open' check (status in ('open', 'paid', 'void')),
  memo text not null default '',
  journal_id bigint,
  created_by text not null default '',
  created_at timestamptz not null default now()
);
create unique index if not exists acct_invoices_no_idx on acct_invoices (shop_id, invoice_no);
create index if not exists acct_invoices_shop_idx on acct_invoices (shop_id, status, due_date);

create table if not exists acct_invoice_payments (
  id serial primary key,
  shop_id text not null,
  invoice_id int not null references acct_invoices(id),
  received_on date not null,
  amount numeric(14, 2) not null check (amount > 0),
  bank_account_id int not null references acct_accounts(id),
  reference text not null default '',
  journal_id bigint,
  created_by text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists acct_invoice_payments_inv_idx on acct_invoice_payments (invoice_id);
