-- Recruit mail rows can sit at 'queued' until crok-worker sends them.
-- The original check was inline, so its name is whatever Postgres assigned.
-- Drop every status check on this table, then add the named one. Re-runnable.

do $$
declare r record;
begin
  for r in
    select c.conname
    from pg_constraint c
    where c.conrelid = 'recruit_message'::regclass
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) like '%''sent''%'
      and pg_get_constraintdef(c.oid) like '%''logged''%'
  loop
    execute format('alter table recruit_message drop constraint %I', r.conname);
  end loop;
end $$;

alter table recruit_message drop constraint if exists recruit_message_status_check;
alter table recruit_message add constraint recruit_message_status_check
  check (status in ('sent', 'failed', 'logged', 'queued'));
