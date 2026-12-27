-- Down path for 0233_remote_gate_audit.sql. crok migrate does not apply this file.
-- Run it before installing the previous package. The would-refuse and refuse
-- rows are removed with the table.
-- Safe to run twice.

drop table if exists remote_gate_audit;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0233_remote_gate_audit.sql';
  end if;
end
$$;
