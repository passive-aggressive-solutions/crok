-- Down path for 0257_mfg_purchasing.sql. crok migrate does not apply this file.
-- The shortage link goes away. Stock purchase requests (no job) go away.
-- Job purchase requests stay. Safe to run twice.

delete from mfg_event_outbox
 where kind in ('pr.created_from_shortage', 'po.placed', 'po.late', 'stock.ready_for_wo');

delete from mfg_event_subscriptions
 where kind in ('pr.created_from_shortage', 'po.placed', 'po.late', 'stock.ready_for_wo');

delete from mfg_notifications
 where kind in ('pr.created_from_shortage', 'po.placed', 'po.late', 'stock.ready_for_wo');

delete from mfg_todos
 where kind in ('pr.created_from_shortage', 'po.placed', 'po.late', 'stock.ready_for_wo');

alter table purchase_receipt_lines drop column if exists shortage_link_id;

delete from purchase_requests where field_job_id is null;

drop table if exists purchase_shortage_links;

alter table purchase_requests alter column field_job_id set not null;

alter table mfg_event_outbox drop constraint if exists mfg_event_outbox_kind_chk;
alter table mfg_event_outbox add constraint mfg_event_outbox_kind_chk check (kind in (
  'wo_created', 'wo_released', 'wo_held', 'wo_completed', 'release_approval_needed',
  'kit_short', 'kit_picked', 'handoff_sent', 'handoff_accepted',
  'routing_step_started', 'routing_step_done', 'qc_check_failed',
  'ncr_opened', 'ncr_close_needed', 'ncr_closed',
  'ul_label_issued', 'ul_label_voided', 'item_late',
  'received', 'inspection_hold', 'putaway_done', 'stock_adjusted'
));

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0257_mfg_purchasing.sql';
  end if;
end
$$;
