-- Down path for 0288_coder_strata_tiers.sql. crok migrate does not apply this file.
-- Jobs on a Strata tier move to Fast so the earlier check can be restored.
-- Safe to run twice.

update coder_jobs set tier = 'fast' where tier in ('strata-qwen38-flash-125b', 'strata-qwen4-35b');

alter table coder_jobs drop constraint if exists coder_jobs_tier;

alter table coder_jobs
  add constraint coder_jobs_tier
  check (tier in ('fast', 'heavy', 'big', 'qwen4-code'));

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0288_coder_strata_tiers.sql';
  end if;
end
$$;
