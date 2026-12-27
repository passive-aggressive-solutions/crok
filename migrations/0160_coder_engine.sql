-- A job can run on OpenCode or Aider. OpenCode stays the default.
-- The runner reports the Aider version next to the OpenCode version.
-- 0156 stays unused.

alter table coder_jobs add column if not exists engine text not null default 'opencode';

do $$ begin
  alter table coder_jobs
    add constraint coder_jobs_engine
    check (engine in ('opencode', 'aider'));
exception when duplicate_object then null;
end $$;

alter table coder_runner add column if not exists aider_version text not null default '';
