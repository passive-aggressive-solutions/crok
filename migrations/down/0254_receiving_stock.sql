-- Down path for 0254_receiving_stock.sql. crok migrate does not apply this file.
-- Stock, receipts, and receiving notices go away.
-- A purchasing receipt line tagged recv:RCV- was posted by Receiving and is removed.
-- A line the Purchasing desk posted is left in place. The purchase order status
-- is put back from the lines that remain. A closed order stays closed.
-- Safe to run twice. Install the previous build after this file.

delete from purchase_receipt_lines where note like 'recv:RCV-%';

update job_materials m
   set status = 'ordered', updated_at = now()
 where m.status = 'received'
   and m.request_id is not null
   and m.qty > coalesce((
     select sum(l.qty) from purchase_receipt_lines l
      where l.material_id = m.id and l.request_id = m.request_id
   ), 0) + 0.0001;

update purchase_requests r
   set status = case
     when not exists (select 1 from purchase_receipt_lines l where l.request_id = r.id) then 'ordered'
     when exists (
       select 1 from job_materials m
        where m.request_id = r.id
          and m.qty > coalesce((
            select sum(l.qty) from purchase_receipt_lines l
             where l.request_id = r.id and l.material_id = m.id
          ), 0) + 0.0001
     ) then 'partial'
     else r.status
   end,
   received_by = case
     when not exists (select 1 from purchase_receipt_lines l where l.request_id = r.id) then null
     else r.received_by
   end,
   received_at = case
     when not exists (select 1 from purchase_receipt_lines l where l.request_id = r.id) then null
     else r.received_at
   end
 where r.status in ('partial', 'received');

delete from mfg_event_outbox
 where kind in ('received', 'inspection_hold', 'putaway_done', 'stock_adjusted');

delete from mfg_event_subscriptions
 where kind in ('received', 'inspection_hold', 'putaway_done', 'stock_adjusted');

do $$
begin
  if to_regclass('public.stock_ledger') is not null then
    drop trigger if exists stock_ledger_freeze on stock_ledger;
  end if;
end
$$;

drop table if exists stock_adjustments;
drop table if exists stock_ledger;
drop table if exists recv_receipt_lines;
drop table if exists recv_receipts;
drop table if exists recv_pools;
drop table if exists stock_items;
drop table if exists stock_bins;
drop table if exists stock_locations;
drop function if exists stock_ledger_freeze();

alter table mfg_event_outbox drop constraint if exists mfg_event_outbox_kind_chk;
alter table mfg_event_outbox add constraint mfg_event_outbox_kind_chk check (kind in (
  'wo_created', 'wo_released', 'wo_held', 'wo_completed', 'release_approval_needed',
  'kit_short', 'kit_picked', 'handoff_sent', 'handoff_accepted',
  'routing_step_started', 'routing_step_done', 'qc_check_failed',
  'ncr_opened', 'ncr_close_needed', 'ncr_closed',
  'ul_label_issued', 'ul_label_voided', 'item_late'
));

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0254_receiving_stock.sql';
  end if;
end
$$;
