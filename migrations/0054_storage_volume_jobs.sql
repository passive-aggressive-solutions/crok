-- Module volumes, phase 3: create/resize jobs for the host volume agent.
-- CROK queues a job, the owner approves it, the agent on pve runs it and reports back.
-- No destroy job exists. Additive and idempotent. Applied once by scripts/migrate.mjs.

create table if not exists storage_volume_job (
  id serial primary key,
  volume_id int not null references storage_volume(id),
  kind text not null check (kind in ('create', 'resize')),
  node text not null,
  pool text not null,
  dataset text not null,
  quota_bytes bigint not null,
  status text not null default 'requested'
    check (status in ('requested', 'approved', 'running', 'done', 'failed', 'rejected')),
  requested_by text not null default '',
  requested_at timestamptz not null default now(),
  decided_by text not null default '',
  decided_at timestamptz,
  claimed_at timestamptz,
  finished_at timestamptz,
  message text not null default ''
);

create index if not exists storage_volume_job_node_status on storage_volume_job (node, status);
-- At most one open job per volume.
create unique index if not exists storage_volume_job_one_open
  on storage_volume_job (volume_id) where status in ('requested', 'approved', 'running');
