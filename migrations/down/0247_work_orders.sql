-- Down path for 0247_work_orders.sql. crok migrate does not apply this file.
-- Run it before installing the previous package. Work orders, events, number
-- pools, disciplines, and release settings go away. Safe to run twice.

drop table if exists work_order_events;
drop table if exists work_orders;
drop table if exists work_order_pools;
drop table if exists work_order_disciplines;
drop table if exists work_order_settings;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0247_work_orders.sql';
  end if;
end
$$;
