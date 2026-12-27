-- Shop-level labor rates and markups the Estimate Module reads as defaults.
-- One row per label position on an effective date. Re-import updates that row.

create table if not exists estimating_rates (
  id serial primary key,
  shop_id text not null,
  label text not null check (char_length(label) between 1 and 120),
  kind text not null check (kind in ('rate', 'percent', 'multiplier')),
  value numeric(14, 4) not null,
  effective_date date not null,
  sort_order int not null default 0,
  batch_id bigint,
  updated_at timestamptz not null default now()
);

create unique index if not exists estimating_rates_shop_row_idx
  on estimating_rates (shop_id, effective_date, sort_order);

create index if not exists estimating_rates_shop_idx
  on estimating_rates (shop_id, effective_date desc);
