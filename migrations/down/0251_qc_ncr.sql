-- Down path for 0251_qc_ncr.sql. crok migrate does not apply this file.
-- QC templates, work-order checks, files, and nonconformance reports go away.
-- Work orders, routing, and the UL program stay.
-- Time and payroll columns stay. Safe to run twice.

drop table if exists ncr_events;
drop table if exists ncr_visits;
drop table if exists ncrs;
drop table if exists ncr_pools;
drop table if exists qc_check_files;
drop table if exists qc_checks;
drop table if exists qc_template_items;
drop table if exists qc_templates;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0251_qc_ncr.sql';
  end if;
end
$$;
