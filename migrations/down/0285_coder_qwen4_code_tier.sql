-- Down path for 0285_coder_qwen4_code_tier.sql. crok migrate does not apply this file.
-- Jobs on the qwen4-code tier move to Fast so the earlier check can be restored.
-- Safe to run twice.

update coder_jobs set tier = 'fast' where tier = 'qwen4-code';

alter table coder_jobs drop constraint if exists coder_jobs_tier;

alter table coder_jobs
  add constraint coder_jobs_tier
  check (tier in ('fast', 'heavy', 'big'));

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0285_coder_qwen4_code_tier.sql';
  end if;
end
$$;
