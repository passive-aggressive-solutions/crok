-- Manufacturing shortages feed purchase requests.
-- One request can cover several shortages. One open shortage has one open link.
-- A stock work order has no job, so purchase_requests.field_job_id may be empty.
-- The purchase approval kind is unchanged. Purchasing still does not approve.
-- 0255 and 0256 are claimed by other open work. 0156 is reserved. 0178 is unused.
--
-- Down path: migrations/down/0257_mfg_purchasing.sql. crok migrate does not run it.
-- Medium risk: dropping the link table removes which work order a request feeds.
-- The purchase request rows for a stock order (no job) are removed on the way down.
-- Job purchase requests stay.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table purchase_requests alter column field_job_id drop not null;

create table if not exists purchase_shortage_links (
  id bigserial primary key,
  shop_id text not null,
  request_id integer not null references purchase_requests(id) on delete cascade,
  work_order_id bigint not null references work_orders(id) on delete cascade,
  bom_line_id bigint not null references work_order_bom_lines(id) on delete cascade,
  qty numeric(14,3) not null,
  vendor text not null default '',
  part_number text not null default '',
  description text not null default '',
  unit text not null default 'ea',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  released_at timestamptz,
  constraint purchase_shortage_links_qty_chk check (qty > 0),
  constraint purchase_shortage_links_desc_chk check (char_length(btrim(description)) between 1 and 300)
);

create unique index if not exists purchase_shortage_links_open_idx
  on purchase_shortage_links (shop_id, bom_line_id)
  where released_at is null;

create index if not exists purchase_shortage_links_request_idx
  on purchase_shortage_links (shop_id, request_id);

-- Shop tenancy matches the vault policy. Row security is not forced: the app
-- role owns the table, the same way work orders and the stock ledger filter
-- shop_id in each query. Forcing it would hide rows from the notice sweep,
-- which reads every shop without crok.shop_id.
alter table purchase_shortage_links enable row level security;
drop policy if exists purchase_shortage_links_shop on purchase_shortage_links;
create policy purchase_shortage_links_shop on purchase_shortage_links
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

alter table purchase_receipt_lines
  add column if not exists shortage_link_id bigint references purchase_shortage_links(id) on delete set null;

create index if not exists purchase_receipt_lines_link_idx
  on purchase_receipt_lines (shortage_link_id)
  where shortage_link_id is not null;

alter table mfg_event_outbox drop constraint if exists mfg_event_outbox_kind_chk;
alter table mfg_event_outbox add constraint mfg_event_outbox_kind_chk check (kind in (
  'wo_created', 'wo_released', 'wo_held', 'wo_completed', 'release_approval_needed',
  'kit_short', 'kit_picked', 'handoff_sent', 'handoff_accepted',
  'routing_step_started', 'routing_step_done', 'qc_check_failed',
  'ncr_opened', 'ncr_close_needed', 'ncr_closed',
  'ul_label_issued', 'ul_label_voided', 'item_late',
  'received', 'inspection_hold', 'putaway_done', 'stock_adjusted',
  'pr.created_from_shortage', 'po.placed', 'po.late', 'stock.ready_for_wo'
));
