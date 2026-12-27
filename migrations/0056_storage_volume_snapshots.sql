-- Module volumes, phase 4: snapshot policy, snapshot list and restore-from-snapshot jobs.
-- Restore clones a snapshot into a NEW sibling dataset; nothing is rolled back or destroyed.
-- Additive and idempotent. Applied once by scripts/migrate.mjs.

alter table storage_volume_job add column if not exists snapshot text not null default '';
alter table storage_volume_job add column if not exists target_dataset text not null default '';
-- Widen the allowed job kinds (still no destroy / rollback).
alter table storage_volume_job drop constraint if exists storage_volume_job_kind_check;
alter table storage_volume_job add constraint storage_volume_job_kind_check
  check (kind in ('create', 'resize', 'snapshot', 'restore'));

create table if not exists storage_volume_snapshot_policy (
  volume_id int primary key references storage_volume(id) on delete cascade,
  enabled boolean not null default true,
  keep_hourly int not null default 24,
  keep_daily int not null default 14,
  keep_monthly int not null default 6,
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

-- Latest snapshot list reported by the host agent (replaced on each report).
create table if not exists storage_volume_snapshot (
  volume_id int not null references storage_volume(id) on delete cascade,
  name text not null,
  created_at timestamptz not null,
  used_bytes bigint,
  reported_at timestamptz not null default now(),
  primary key (volume_id, name)
);
