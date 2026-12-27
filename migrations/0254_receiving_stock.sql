-- Receiving: receipts, incoming inspection, locations, bins, and the stock ledger.
-- A purchase-order receipt also writes purchase_receipt_lines so Purchasing
-- quantities stay in step. The Purchasing desk's own receive path is unchanged.
-- The ledger is append-only. A delete runs only when the step-up path sets
-- croc.stock_ledger_delete for that statement.
-- 0253 is manufacturing notices. This file is 0254.
-- 0246 stays unused. 0156 is reserved. 0178 is unused.
--
-- Down path: migrations/down/0254_receiving_stock.sql. crok migrate does not run it.
-- High risk: a purchase-order receipt from this desk posts the same purchasing
-- receipt line the Purchasing desk posts. Rolling back drops the stock tables
-- and removes only the lines tagged recv:RCV-. A line the Purchasing desk
-- posted stays.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

create table if not exists stock_locations (
  id bigserial primary key,
  shop_id text not null,
  code text not null,
  name text not null,
  notes text not null default '',
  active boolean not null default true,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint stock_locations_code_chk check (char_length(btrim(code)) between 1 and 40),
  constraint stock_locations_name_chk check (char_length(btrim(name)) between 1 and 120),
  constraint stock_locations_code_uq unique (shop_id, code)
);

create index if not exists stock_locations_shop_idx on stock_locations (shop_id, code);

create table if not exists stock_bins (
  id bigserial primary key,
  shop_id text not null,
  location_id bigint not null references stock_locations(id) on delete restrict,
  code text not null,
  name text not null,
  notes text not null default '',
  active boolean not null default true,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint stock_bins_code_chk check (char_length(btrim(code)) between 1 and 40),
  constraint stock_bins_name_chk check (char_length(btrim(name)) between 1 and 120),
  constraint stock_bins_code_uq unique (location_id, code)
);

create index if not exists stock_bins_shop_idx on stock_bins (shop_id, location_id, code);

create table if not exists stock_items (
  id bigserial primary key,
  shop_id text not null,
  material_id int references job_materials(id) on delete set null,
  part_number text not null default '',
  description text not null,
  unit text not null default 'ea',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint stock_items_desc_chk check (char_length(btrim(description)) between 1 and 300)
);

create unique index if not exists stock_items_material_idx
  on stock_items (shop_id, material_id) where material_id is not null;

create index if not exists stock_items_part_idx on stock_items (shop_id, part_number);

create table if not exists recv_pools (
  shop_id text primary key,
  next_no bigint not null default 1
);

create table if not exists recv_receipts (
  id bigserial primary key,
  shop_id text not null,
  number text,
  kind text not null,
  request_id int references purchase_requests(id) on delete set null,
  status text not null default 'open',
  party text not null default '',
  note text not null default '',
  received_by text not null default '',
  received_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint recv_receipts_kind_chk check (kind in ('po', 'blind', 'customer', 'return')),
  constraint recv_receipts_status_chk check (status in ('open', 'hold', 'ready', 'closed')),
  constraint recv_receipts_po_chk check (kind <> 'po' or request_id is not null),
  constraint recv_receipts_number_uq unique (shop_id, number)
);

create index if not exists recv_receipts_shop_idx on recv_receipts (shop_id, id desc);

create table if not exists recv_receipt_lines (
  id bigserial primary key,
  shop_id text not null,
  receipt_id bigint not null references recv_receipts(id) on delete cascade,
  material_id int references job_materials(id) on delete set null,
  stock_item_id bigint references stock_items(id) on delete restrict,
  part_number text not null default '',
  description text not null,
  unit text not null default 'ea',
  qty double precision not null,
  note text not null default '',
  inspect_status text not null default 'pending',
  hold_note text not null default '',
  ncr_id bigint references ncrs(id) on delete set null,
  inspected_by text not null default '',
  inspected_at timestamptz,
  location_id bigint references stock_locations(id) on delete restrict,
  bin_id bigint references stock_bins(id) on delete restrict,
  putaway_by text not null default '',
  putaway_at timestamptz,
  constraint recv_lines_qty_chk check (qty > 0),
  constraint recv_lines_desc_chk check (char_length(btrim(description)) between 1 and 300),
  constraint recv_lines_inspect_chk check (inspect_status in ('pending', 'pass', 'hold', 'returned')),
  constraint recv_lines_putaway_chk check (
    putaway_at is null or (inspect_status = 'pass' and location_id is not null and bin_id is not null)
  )
);

create index if not exists recv_receipt_lines_receipt_idx on recv_receipt_lines (receipt_id, id);
create index if not exists recv_receipt_lines_material_idx
  on recv_receipt_lines (shop_id, material_id) where material_id is not null;

create table if not exists stock_ledger (
  id bigserial primary key,
  shop_id text not null,
  stock_item_id bigint not null references stock_items(id) on delete restrict,
  location_id bigint references stock_locations(id) on delete restrict,
  bin_id bigint references stock_bins(id) on delete restrict,
  qty double precision not null,
  kind text not null,
  receipt_line_id bigint references recv_receipt_lines(id) on delete restrict,
  note text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  constraint stock_ledger_kind_chk check (kind in ('putaway', 'return', 'adjust', 'move', 'import')),
  constraint stock_ledger_qty_chk check (qty <> 0),
  constraint stock_ledger_place_chk check (
    (location_id is null and bin_id is null) or (location_id is not null and bin_id is not null)
  )
);

create index if not exists stock_ledger_shop_idx on stock_ledger (shop_id, id desc);
create index if not exists stock_ledger_bin_idx on stock_ledger (shop_id, stock_item_id, location_id, bin_id);

create or replace function stock_ledger_freeze() returns trigger
language plpgsql as $$
begin
  if tg_op = 'DELETE' and current_setting('crok.stock_ledger_delete', true) = 'on' then
    return old;
  end if;
  raise exception 'The stock ledger is append-only.';
end $$;

drop trigger if exists stock_ledger_freeze on stock_ledger;
create trigger stock_ledger_freeze
  before update or delete on stock_ledger
  for each row execute function stock_ledger_freeze();

create table if not exists stock_adjustments (
  id bigserial primary key,
  shop_id text not null,
  stock_item_id bigint not null references stock_items(id) on delete restrict,
  location_id bigint not null references stock_locations(id) on delete restrict,
  bin_id bigint not null references stock_bins(id) on delete restrict,
  qty double precision not null,
  note text not null default '',
  reason text not null default 'adjust',
  approval_status text not null default 'pending',
  requested_by text not null default '',
  requested_at timestamptz not null default now(),
  decided_by text not null default '',
  decided_at timestamptz,
  reject_reason text not null default '',
  ledger_id bigint references stock_ledger(id) on delete set null,
  constraint stock_adj_qty_chk check (qty <> 0),
  constraint stock_adj_status_chk check (approval_status in ('pending', 'approved', 'rejected')),
  constraint stock_adj_reason_chk check (reason in ('adjust', 'cycle'))
);

create index if not exists stock_adjustments_shop_idx
  on stock_adjustments (shop_id, approval_status, id);

alter table mfg_event_outbox drop constraint if exists mfg_event_outbox_kind_chk;
alter table mfg_event_outbox add constraint mfg_event_outbox_kind_chk check (kind in (
  'wo_created', 'wo_released', 'wo_held', 'wo_completed', 'release_approval_needed',
  'kit_short', 'kit_picked', 'handoff_sent', 'handoff_accepted',
  'routing_step_started', 'routing_step_done', 'qc_check_failed',
  'ncr_opened', 'ncr_close_needed', 'ncr_closed',
  'ul_label_issued', 'ul_label_voided', 'item_late',
  'received', 'inspection_hold', 'putaway_done', 'stock_adjusted'
));
