-- Down path for 0248_work_order_bom.sql. crok migrate does not apply this file.
-- Kit lines, picks, and handoffs go away. The work order itself stays.
-- Safe to run twice.

drop table if exists work_order_handoff_orders;
drop table if exists work_order_bom_picks;
drop table if exists work_order_bom_lines;
drop table if exists work_order_handoffs;
alter table work_orders drop column if exists handoff_key;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0248_work_order_bom.sql';
  end if;
end
$$;
