-- Down path for 0232_job_trash_retention.sql. crok migrate does not apply this file.
-- Run it before installing the previous package. Trash goes back to the
-- built-in restorable period. The audit rows are the record of retention
-- deletes and are removed with the table.
-- Safe to run twice.

drop table if exists job_trash_purge_audit;
drop table if exists job_trash_policy;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0232_job_trash_retention.sql';
  end if;
end
$$;
