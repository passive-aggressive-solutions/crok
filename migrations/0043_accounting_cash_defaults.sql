-- Accounting defaults: cash-basis opening AR/AP and purchase tax on bills. Additive and idempotent.
-- An opening invoice or bill (carried in from old books) credits/debits 3950 Opening balance equity.
-- cash_account_id is the income or expense account it counts toward on a cash basis once it is
-- collected or paid.
alter table acct_invoices add column if not exists opening boolean not null default false;
alter table acct_invoices add column if not exists cash_account_id int;
alter table acct_bills add column if not exists opening boolean not null default false;
alter table acct_bills add column if not exists cash_account_id int;
