-- Down path for 0236_lab_gpu_coder_tier.sql. crok migrate does not apply this file.
-- Run it before installing the previous package. Job tiers and the lab switch
-- history go away. Coder jobs stay queued. Safe to run twice.

alter table coder_jobs drop constraint if exists coder_jobs_tier;
alter table coder_jobs drop column if exists tier;

drop table if exists lab_gpu_audit;
drop table if exists lab_gpu_mode;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0236_lab_gpu_coder_tier.sql';
  end if;
end
$$;
