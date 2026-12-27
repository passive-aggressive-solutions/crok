-- Power samples for compute graphs (GPU + Modalix).
create table if not exists ingest_samples (
  id bigserial primary key,
  device_id text not null,
  recorded_at timestamptz not null default now(),
  util_pct double precision not null default 0,
  temp_c double precision not null default 0,
  payload text not null default '{}',
  power_w double precision not null default 0
);
alter table ingest_samples add column if not exists power_w double precision not null default 0;
