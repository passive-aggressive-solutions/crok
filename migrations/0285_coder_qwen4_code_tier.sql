-- Coder desk: add the opt-in qwen4-code tier to the job tier check.
-- Fast stays the column default. Existing rows are not changed.
--
-- Down path: migrations/down/0285_coder_qwen4_code_tier.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table coder_jobs drop constraint if exists coder_jobs_tier;

alter table coder_jobs
  add constraint coder_jobs_tier
  check (tier in ('fast', 'heavy', 'big', 'qwen4-code'));
