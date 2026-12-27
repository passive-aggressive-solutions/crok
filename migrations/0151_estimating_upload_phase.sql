-- Marks an estimating upload whose bytes are already stored and whose parse
-- is running off the request. A restart deletes those rows: the worker is gone.
-- Receiving uploads stay until the hourly sweep.

alter table estimating_upload_sessions
  add column if not exists phase text not null default 'receiving';

do $$ begin
  alter table estimating_upload_sessions
    add constraint estimating_upload_sessions_phase_chk
    check (phase in ('receiving', 'parsing'));
exception when duplicate_object then null;
end $$;
