-- Generation speed for Local AI.
-- Counts and durations only. The words stay in body_sealed, which this does not touch.
-- ai_audit is the usage log: who, which model, when, token counts, and speed.
-- It still has no column for what was written.

alter table ai_messages add column if not exists prompt_tokens int;
alter table ai_messages add column if not exists completion_tokens int;
alter table ai_messages add column if not exists prompt_eval_duration_ns bigint;
alter table ai_messages add column if not exists eval_duration_ns bigint;

alter table ai_audit add column if not exists prompt_eval_duration_ns bigint;
alter table ai_audit add column if not exists eval_duration_ns bigint;
