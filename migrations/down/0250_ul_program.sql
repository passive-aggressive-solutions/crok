-- Down path for 0250_ul_program.sql. crok migrate does not apply this file.
-- UL programs, approvals, worksheets, sign-offs, and label stock go away.
-- The program column on work_orders goes away. The work order rows stay.
-- Time and payroll columns stay. Safe to run twice.

drop index if exists work_orders_ul_program_idx;
alter table work_orders drop constraint if exists work_orders_ul_program_fk;
alter table work_orders drop column if exists ul_program_id;
drop table if exists ul_label_events;
drop table if exists ul_labels;
drop table if exists ul_label_ranges;
drop table if exists ul_signoffs;
drop table if exists ul_sccr_sheets;
drop table if exists ul_component_approvals;
drop table if exists ul_authorization_events;
drop table if exists ul_authorizations;
drop table if exists ul_program_checks;
drop table if exists ul_programs;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0250_ul_program.sql';
  end if;
end
$$;
