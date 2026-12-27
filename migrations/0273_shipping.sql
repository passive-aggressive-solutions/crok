-- Shipping: shipments, packages, tracking, and proof of delivery.
-- A shipped stock line posts a stock-out (kind ship) on the ledger from one bin.
-- A kit pick posts the pull (kind kit_pick) from a bin. On-hand stays the ledger sum.
-- A negative on-hand is refused unless an admin records an override.
-- Proof-of-delivery bytes have no expiry. The scan runs before the insert.
-- 0272 is demo leads. This file is 0273.
-- 0246 stays unused. 0156 is reserved. 0178 is unused.
--
-- Down path: migrations/down/0273_shipping.sql. crok migrate does not run it.
-- Medium risk: a shipped work order goes back to complete, and ship / kit-pick
-- ledger rows are removed. Receipts, put-away, and earlier notices stay.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table work_orders drop constraint if exists work_orders_status_chk;
alter table work_orders add constraint work_orders_status_chk check (status in (
  'draft', 'planning', 'released', 'in_progress', 'qc', 'complete', 'shipped', 'closed', 'hold'
));

alter table stock_ledger drop constraint if exists stock_ledger_kind_chk;
alter table stock_ledger add constraint stock_ledger_kind_chk check (kind in (
  'putaway', 'return', 'adjust', 'move', 'import', 'ship', 'kit_pick'
));

alter table work_order_bom_picks add column if not exists location_id bigint references stock_locations(id) on delete restrict;
alter table work_order_bom_picks add column if not exists bin_id bigint references stock_bins(id) on delete restrict;
alter table work_order_bom_picks add column if not exists ledger_id bigint references stock_ledger(id) on delete restrict;

create table if not exists ship_pools (
  shop_id text primary key,
  next_no bigint not null default 1
);

create table if not exists shipments (
  id bigserial primary key,
  shop_id text not null,
  number text,
  source text not null,
  status text not null default 'draft',
  job_id int,
  carrier text not null default '',
  service text not null default '',
  ship_to_kind text not null default 'free',
  ship_to_name text not null default '',
  ship_to_line1 text not null default '',
  ship_to_line2 text not null default '',
  ship_to_city text not null default '',
  ship_to_region text not null default '',
  ship_to_postal text not null default '',
  note text not null default '',
  stock_note text not null default '',
  packed_at timestamptz,
  shipped_at timestamptz,
  delivered_at timestamptz,
  cancelled_at timestamptz,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint shipments_source_chk check (source in ('wo', 'job', 'adhoc')),
  constraint shipments_status_chk check (status in ('draft', 'packed', 'shipped', 'delivered', 'cancelled')),
  constraint shipments_ship_to_chk check (ship_to_kind in ('job_site', 'customer', 'free')),
  constraint shipments_number_uq unique (shop_id, number)
);

create index if not exists shipments_shop_idx on shipments (shop_id, status, id desc);
create index if not exists shipments_job_idx on shipments (shop_id, job_id) where job_id is not null;

create table if not exists shipment_orders (
  shop_id text not null,
  shipment_id bigint not null references shipments(id) on delete cascade,
  work_order_id bigint not null references work_orders(id) on delete restrict,
  primary key (shipment_id, work_order_id)
);

create index if not exists shipment_orders_shop_idx on shipment_orders (shop_id, work_order_id);

create table if not exists shipment_lines (
  id bigserial primary key,
  shop_id text not null,
  shipment_id bigint not null references shipments(id) on delete cascade,
  work_order_id bigint references work_orders(id) on delete set null,
  stock_item_id bigint references stock_items(id) on delete restrict,
  location_id bigint references stock_locations(id) on delete restrict,
  bin_id bigint references stock_bins(id) on delete restrict,
  part_number text not null default '',
  description text not null,
  unit text not null default 'ea',
  qty double precision not null,
  ledger_id bigint references stock_ledger(id) on delete restrict,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  constraint shipment_lines_qty_chk check (qty > 0),
  constraint shipment_lines_desc_chk check (char_length(btrim(description)) between 1 and 300),
  constraint shipment_lines_place_chk check (
    (location_id is null and bin_id is null) or (location_id is not null and bin_id is not null)
  )
);

create index if not exists shipment_lines_shipment_idx on shipment_lines (shipment_id, sort_order, id);

create table if not exists shipment_tracking (
  id bigserial primary key,
  shop_id text not null,
  shipment_id bigint not null references shipments(id) on delete cascade,
  tracking_number text not null,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  constraint shipment_tracking_no_chk check (char_length(btrim(tracking_number)) between 1 and 80)
);

create index if not exists shipment_tracking_shipment_idx on shipment_tracking (shipment_id, sort_order, id);

create table if not exists shipment_packages (
  id bigserial primary key,
  shop_id text not null,
  shipment_id bigint not null references shipments(id) on delete cascade,
  label text not null default '',
  weight double precision not null default 0,
  weight_unit text not null default 'lb',
  length double precision not null default 0,
  width double precision not null default 0,
  height double precision not null default 0,
  dim_unit text not null default 'in',
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  constraint shipment_packages_weight_chk check (weight >= 0),
  constraint shipment_packages_dim_chk check (length >= 0 and width >= 0 and height >= 0),
  constraint shipment_packages_weight_unit_chk check (weight_unit in ('lb', 'kg')),
  constraint shipment_packages_dim_unit_chk check (dim_unit in ('in', 'cm'))
);

create index if not exists shipment_packages_shipment_idx on shipment_packages (shipment_id, sort_order, id);

-- Proof of delivery. Bytes stay until a person deletes the shipment.
-- There is no expiry column.
create table if not exists shipment_pod (
  id bigserial primary key,
  shop_id text not null,
  shipment_id bigint not null references shipments(id) on delete cascade,
  filename text not null,
  content_type text not null,
  byte_size int not null,
  data bytea not null,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  constraint shipment_pod_size_chk check (byte_size > 0 and byte_size <= 8388608),
  constraint shipment_pod_name_chk check (char_length(filename) between 1 and 180)
);

create index if not exists shipment_pod_shipment_idx on shipment_pod (shipment_id, id);

create table if not exists stock_override_log (
  id bigserial primary key,
  shop_id text not null,
  stock_item_id bigint not null references stock_items(id) on delete restrict,
  location_id bigint not null references stock_locations(id) on delete restrict,
  bin_id bigint not null references stock_bins(id) on delete restrict,
  qty double precision not null,
  on_hand double precision not null,
  source text not null,
  source_id text not null default '',
  note text not null default '',
  actor_id text not null default '',
  created_at timestamptz not null default now(),
  constraint stock_override_source_chk check (source in ('ship', 'kit_pick')),
  constraint stock_override_qty_chk check (qty < 0)
);

create index if not exists stock_override_log_shop_idx on stock_override_log (shop_id, id desc);

alter table mfg_event_outbox drop constraint if exists mfg_event_outbox_kind_chk;
alter table mfg_event_outbox add constraint mfg_event_outbox_kind_chk check (kind in (
  'wo_created', 'wo_released', 'wo_held', 'wo_completed', 'release_approval_needed',
  'kit_short', 'kit_picked', 'handoff_sent', 'handoff_accepted',
  'routing_step_started', 'routing_step_done', 'qc_check_failed',
  'ncr_opened', 'ncr_close_needed', 'ncr_closed',
  'ul_label_issued', 'ul_label_voided', 'item_late',
  'received', 'inspection_hold', 'putaway_done', 'stock_adjusted',
  'pr.created_from_shortage', 'po.placed', 'po.late', 'stock.ready_for_wo',
  'shipment.shipped', 'shipment.delivered'
));

do $$
declare
  t text;
begin
  foreach t in array array[
    'ship_pools', 'shipments', 'shipment_orders', 'shipment_lines',
    'shipment_tracking', 'shipment_packages', 'shipment_pod', 'stock_override_log'
  ] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists %I on %I', t || '_shop', t);
    execute format(
      'create policy %I on %I using (shop_id = current_setting(''crok.shop_id'', true)) '
      'with check (shop_id = current_setting(''crok.shop_id'', true))',
      t || '_shop', t);
  end loop;
end
$$;
