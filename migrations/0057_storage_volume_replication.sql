-- Module volumes, phase 5: off-site replication (node2 → node1) and move-volume.
-- Replicate: nightly (or on demand) zfs send | zfs recv into tank/crok-replicas/<name> on node1.
-- Move: zfs send | zfs recv into a new CROK parent on the same or other node; the volume row
--   is updated to the new location. The old dataset is left on disk (never destroyed).
-- Additive and idempotent. Applied once by scripts/migrate.mjs.

alter table storage_volume_job add column if not exists target_node text not null default '';
alter table storage_volume_job add column if not exists target_pool text not null default '';
-- Widen the allowed job kinds (still no destroy / rollback of a dataset).
alter table storage_volume_job drop constraint if exists storage_volume_job_kind_check;
alter table storage_volume_job add constraint storage_volume_job_kind_check
  check (kind in ('create', 'resize', 'snapshot', 'restore', 'replicate', 'move'));

-- Per-volume nightly off-site copy to Atlanta (node1 tank/crok-replicas/<child>).
create table if not exists storage_volume_replication_policy (
  volume_id int primary key references storage_volume(id) on delete cascade,
  enabled boolean not null default false,
  last_snapshot text not null default '',
  last_ok_at timestamptz,
  last_error text not null default '',
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);
