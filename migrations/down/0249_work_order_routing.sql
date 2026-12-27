-- Down path for 0249_work_order_routing.sql. crok migrate does not apply this file.
-- Routing templates and work-order steps go away.
-- The two time columns go away. Hours and pay on the time rows stay.
-- Safe to run twice.

drop index if exists time_segments_routing_step_idx;
drop index if exists time_segments_work_order_idx;
alter table time_segments drop constraint if exists time_segments_routing_step_fk;
alter table time_segments drop constraint if exists time_segments_work_order_fk;
alter table time_segments drop column if exists routing_step_id;
alter table time_segments drop column if exists work_order_id;
drop table if exists work_order_routing_steps;
drop table if exists routing_template_steps;
drop table if exists routing_templates;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0249_work_order_routing.sql';
  end if;
end
$$;
