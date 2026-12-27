-- Down path for 0234_remote_gate_audit_window.sql. crok migrate does not apply this file.
-- Run it before installing the previous package. hit_count and last_at go away.
-- Email values cleared by 0234 stay cleared. The table from 0233 stays.
-- Safe to run twice.

drop index if exists remote_gate_audit_window_idx;

alter table remote_gate_audit drop column if exists hit_count;
alter table remote_gate_audit drop column if exists last_at;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0234_remote_gate_audit_window.sql';
  end if;
end
$$;
