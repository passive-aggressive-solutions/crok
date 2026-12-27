-- Down path for 0253_mfg_notices.sql. crok migrate does not apply this file.
-- Manufacturing notices go away. Work orders, kits, and handoffs stay.
-- Safe to run twice.

drop table if exists mfg_todos;
drop table if exists mfg_deliveries;
drop table if exists mfg_notifications;
drop table if exists mfg_notify_prefs;
drop table if exists mfg_event_subscriptions;
drop table if exists mfg_event_outbox;

alter table work_order_handoffs drop column if exists accepted_at;
alter table work_order_handoffs drop column if exists accepted_by;
alter table work_orders drop column if exists due_on;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0253_mfg_notices.sql';
  end if;
end
$$;
