-- Down path for 0283_system_import.sql. crok migrate does not apply this file.
-- Drops the system import intake, interviews, business models, and task records, with the stored files.
-- Coder jobs already queued from a task record stay on the coder desk. Safe to run twice.

drop table if exists system_import_events;
drop table if exists system_import_tasks;
drop table if exists system_import_models;
drop table if exists system_import_files;
drop table if exists system_imports;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0283_system_import.sql';
  end if;
end
$$;
