-- How long job-file Trash keeps a file, and a row for each retention purge.
-- The window is per shop. Changing it spends a step-up grant.
-- Opening Trash still deletes expired batches on its own. Each of those
-- deletes writes one audit row. There is no person on that write.
-- 0156 is reserved. 0178 is unused. 0231 is user flags. This is 0232.
--
-- Down path: migrations/down/0232_job_trash_retention.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists job_trash_policy (
  shop_id text primary key,
  days integer not null,
  updated_by text not null,
  updated_at timestamptz not null default now(),
  constraint job_trash_policy_days_check check (days >= 1 and days <= 3650)
);

create table if not exists job_trash_purge_audit (
  id bigserial primary key,
  shop_id text not null default '',
  batch text not null,
  name text not null default '',
  job_label text not null default '',
  days integer not null,
  purged_at timestamptz not null default now()
);

create index if not exists job_trash_purge_audit_shop_idx
  on job_trash_purge_audit (shop_id, purged_at desc);
