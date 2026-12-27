-- Accounting phase 2: progress billing (schedule of values, AIA G702/G703) and invoice templates.
-- Additive and idempotent.

create table if not exists acct_invoice_templates (
  id serial primary key,
  shop_id text not null,
  name text not null check (char_length(name) between 1 and 80),
  format text not null default 'simple' check (format in ('g702', 'simple', 'detailed')),
  show_retainage boolean not null default true,
  show_previous boolean not null default true,
  footer text not null default '',
  is_default boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index if not exists acct_invoice_templates_name_idx on acct_invoice_templates (shop_id, lower(name));

alter table acct_customers add column if not exists template_id int;
alter table acct_invoices add column if not exists template_id int;
alter table acct_invoices add column if not exists application_no int;
alter table acct_invoices add column if not exists period_to date;

create table if not exists acct_sov (
  id serial primary key,
  shop_id text not null,
  project_id int not null,
  line_no int not null,
  description text not null check (char_length(description) between 1 and 200),
  scheduled numeric(14, 2) not null default 0,
  source text not null default 'estimate' check (source in ('estimate', 'change_order', 'manual')),
  source_ref text not null default '',
  created_at timestamptz not null default now()
);
create unique index if not exists acct_sov_line_idx on acct_sov (shop_id, project_id, line_no);

create table if not exists acct_progress_lines (
  id serial primary key,
  shop_id text not null,
  invoice_id int not null references acct_invoices(id) on delete cascade,
  sov_id int not null references acct_sov(id),
  work_this numeric(14, 2) not null default 0 check (work_this >= 0),
  stored_this numeric(14, 2) not null default 0 check (stored_this >= 0)
);
create index if not exists acct_progress_lines_inv_idx on acct_progress_lines (invoice_id);
create index if not exists acct_progress_lines_sov_idx on acct_progress_lines (sov_id);
