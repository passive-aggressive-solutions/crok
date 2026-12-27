-- Module volumes, phase 7: hosted mode. One parent dataset per hosted company per pool,
-- <pool>/tenants/<slug>, whose ZFS quota is the company quota. Volumes are children of it.
-- Only used when the site env sets CROK_HOSTED_TENANT; on-prem deployments keep this table empty.
-- The change request lives on the row (requested -> approved by the owner -> running -> done|failed).
-- Additive and idempotent. Applied once by scripts/migrate.mjs. Nothing is dropped.

create table if not exists storage_tenant_parent (
  node text not null,
  pool text not null,
  tenant text not null,
  dataset text not null,
  quota_bytes bigint,
  status text not null default 'planned' check (status in ('planned', 'ready', 'error')),
  want_quota_bytes bigint,
  job_status text not null default ''
    check (job_status in ('', 'requested', 'approved', 'running', 'done', 'failed', 'rejected')),
  requested_by text not null default '',
  requested_at timestamptz,
  decided_by text not null default '',
  decided_at timestamptz,
  claimed_at timestamptz,
  finished_at timestamptz,
  message text not null default '',
  used_bytes bigint,
  avail_bytes bigint,
  measured_at timestamptz,
  primary key (node, pool)
);
