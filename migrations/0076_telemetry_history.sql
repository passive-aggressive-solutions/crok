-- Hardware telemetry history for the Diagnostics power/temperature charts.
-- * Index ingest_samples so ranged, per-device reads and the hourly prune stay cheap.
-- * sentinel_samples: long-format readings (temperature, MLA) posted by crok-sentinel / GPU heartbeats.
-- * ingest_samples_1m: one row per device, metric and minute (sum/count/min/max), kept 90 days;
--   the charts read it for ranges of 7 days and longer.
-- Raw rows are kept 7 days; pruning runs hourly from /api/telemetry-prune. Additive and idempotent.

-- 0014 created the table with recorded_at; the app has always written seen_at (ensureIngest).
-- Make sure seen_at exists on databases that only ever ran the migrations.
alter table ingest_samples add column if not exists seen_at timestamptz not null default now();

create index if not exists ingest_samples_device_seen_idx on ingest_samples (device_id, seen_at);

create table if not exists sentinel_samples (
  id bigserial primary key,
  device_id text not null,
  metric_key text not null,
  value double precision not null,
  seen_at timestamptz not null default now()
);
create index if not exists sentinel_samples_device_metric_seen_idx
  on sentinel_samples (device_id, metric_key, seen_at);
create index if not exists sentinel_samples_seen_idx on sentinel_samples (seen_at);

create table if not exists ingest_samples_1m (
  device_id text not null,
  metric_key text not null,
  bucket timestamptz not null,
  sum_value double precision not null default 0,
  n integer not null default 0,
  min_value double precision not null,
  max_value double precision not null,
  primary key (device_id, metric_key, bucket)
);
create index if not exists ingest_samples_1m_bucket_idx on ingest_samples_1m (bucket);

-- Backfill the rollup from the raw power rows already on hand (up to 7 days).
insert into ingest_samples_1m (device_id, metric_key, bucket, sum_value, n, min_value, max_value)
select device_id, 'power_w', date_trunc('minute', seen_at), sum(power_w), count(*), min(power_w), max(power_w)
from ingest_samples
where power_w > 0
group by device_id, date_trunc('minute', seen_at)
on conflict (device_id, metric_key, bucket) do nothing;
