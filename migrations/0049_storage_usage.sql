-- Module volumes, phase 2: live pool usage posted by the read-only host agent.
-- Per-volume used/avail go into the existing storage_volume columns.
-- Additive and idempotent. Applied once by scripts/migrate.mjs.

create table if not exists storage_pool_usage (
  node text not null,
  pool text not null,
  size_bytes bigint not null default 0,
  alloc_bytes bigint not null default 0,
  free_bytes bigint not null default 0,
  health text not null default 'UNKNOWN',
  measured_at timestamptz not null default now(),
  primary key (node, pool)
);
