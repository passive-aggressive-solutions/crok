-- Test shops for security testing on a non-production host.
-- `crok admin create-test-shop` records every row it creates.
-- `crok admin remove-test-shop` deletes only those keys.
-- field_jobs.is_test was skipped when 0034 ran before the table existed.
-- Existing field jobs stay unmarked. Only a test shop sets the flag.
-- 0156 is reserved. 0178 is unused. 0215 is PM auto hours. This is 0216.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table field_jobs add column if not exists is_test boolean not null default false;
alter table employees add column if not exists is_test boolean not null default false;

create table if not exists test_shops (
  shop_id text primary key,
  name text not null,
  email_prefix text not null,
  password_file text not null default '',
  created_at timestamptz not null default now()
);

create unique index if not exists test_shops_name_lower_idx
  on test_shops (lower(btrim(name)));

create table if not exists test_shop_rows (
  shop_id text not null references test_shops (shop_id) on delete cascade,
  relation text not null,
  row_key text not null,
  primary key (shop_id, relation, row_key),
  check (relation in (
    'user',
    'account',
    'auth_enroll_ok',
    'employees',
    'employee_access',
    'shop_roles',
    'projects',
    'field_jobs'
  ))
);
