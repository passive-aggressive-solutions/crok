-- Down path for 0263_outlook_people_work.sql. crok migrate does not apply this file.
-- Drops the Outlook people staging tables and the work-country column.
-- Employees, their other record fields, and company offices stay.
-- Safe to run twice.

drop table if exists people_import_log;
drop table if exists people_import_rows;
drop table if exists people_import_batches;

alter table employee_records drop column if exists country;

comment on column employee_records.address is null;
comment on column employee_records.city is null;
comment on column employee_records.state is null;
comment on column employee_records.postal is null;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0263_outlook_people_work.sql';
  end if;
end
$$;
