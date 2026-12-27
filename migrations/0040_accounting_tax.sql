-- Accounting phase 2: sales tax basics. Rates by jurisdiction, customer exemptions with
-- certificates, tax lines on invoices, tax paid on purchases. Additive and idempotent.

create table if not exists acct_tax_settings (
  shop_id text primary key,
  collect_on_invoices boolean not null default false,
  track_on_purchases boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists acct_tax_rates (
  id serial primary key,
  shop_id text not null,
  name text not null check (char_length(name) between 1 and 80),
  jurisdiction text not null default '' check (char_length(jurisdiction) <= 80),
  rate numeric(7, 4) not null check (rate >= 0 and rate <= 25),
  applies_to text not null default 'all' check (applies_to in ('all', 'materials', 'labor')),
  is_default boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists acct_tax_rates_name_idx on acct_tax_rates (shop_id, lower(name));

alter table acct_customers add column if not exists tax_exempt boolean not null default false;
alter table acct_customers add column if not exists exempt_cert_no text not null default '';
alter table acct_customers add column if not exists exempt_expires date;
alter table acct_customers add column if not exists exempt_document_id int;
alter table acct_customers add column if not exists tax_rate_ids int[] not null default '{}';

alter table acct_invoices add column if not exists tax numeric(14, 2) not null default 0;
alter table acct_invoices add column if not exists materials_base numeric(14, 2);
alter table acct_invoices add column if not exists tax_exempt_cert text not null default '';

create table if not exists acct_invoice_tax (
  id serial primary key,
  shop_id text not null,
  invoice_id int not null references acct_invoices(id) on delete cascade,
  tax_rate_id int,
  jurisdiction text not null default '',
  base numeric(14, 2) not null,
  rate numeric(7, 4) not null,
  tax numeric(14, 2) not null
);
create index if not exists acct_invoice_tax_inv_idx on acct_invoice_tax (invoice_id);

alter table acct_bills add column if not exists tax numeric(14, 2) not null default 0;
alter table acct_bills add column if not exists tax_rate_id int;
