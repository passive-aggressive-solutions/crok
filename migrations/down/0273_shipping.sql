-- Down path for 0273_shipping.sql. crok migrate does not apply this file.
-- Shipments, proof photos, and the negative-stock log go away.
-- A work order that was shipped goes back to complete.
-- Ship and kit-pick ledger rows are removed. Put-away and other kinds stay.
-- Safe to run twice. Install the previous build after this file.

update work_orders set status = 'complete', updated_at = now() where status = 'shipped';

alter table work_orders drop constraint if exists work_orders_status_chk;
alter table work_orders add constraint work_orders_status_chk check (status in (
  'draft', 'planning', 'released', 'in_progress', 'qc', 'complete', 'closed', 'hold'
));

delete from mfg_event_outbox where kind in ('shipment.shipped', 'shipment.delivered');
delete from mfg_event_subscriptions where kind in ('shipment.shipped', 'shipment.delivered');

alter table work_order_bom_picks drop column if exists ledger_id;
alter table work_order_bom_picks drop column if exists location_id;
alter table work_order_bom_picks drop column if exists bin_id;

drop table if exists shipment_pod;
drop table if exists shipment_packages;
drop table if exists shipment_tracking;
drop table if exists shipment_lines;
drop table if exists shipment_orders;
drop table if exists shipments;
drop table if exists ship_pools;
drop table if exists stock_override_log;

do $$
begin
  if to_regclass('public.stock_ledger') is not null then
    -- The ledger is forced to the shop. This cleanup runs as the migrator,
    -- which has no shop set, so the policy is lifted for this statement only.
    alter table stock_ledger no force row level security;
    alter table stock_ledger disable row level security;
    delete from stock_ledger
     where kind in ('ship', 'kit_pick')
       and set_config('crok.stock_ledger_delete', 'on', true) = 'on';
    alter table stock_ledger enable row level security;
    alter table stock_ledger force row level security;
  end if;
end
$$;

alter table stock_ledger drop constraint if exists stock_ledger_kind_chk;
alter table stock_ledger add constraint stock_ledger_kind_chk check (kind in (
  'putaway', 'return', 'adjust', 'move', 'import'
));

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

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0273_shipping.sql';
  end if;
end
$$;
