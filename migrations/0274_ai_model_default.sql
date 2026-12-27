-- One default local chat model per shop.
--
-- ai_models.is_default marks the model the chat picker opens on when a person
-- has not chosen one. A blank mark keeps the old order: the first enabled
-- local model by display name, then model id. Grok is never the default.
-- Turning a model off, or removing it, clears the mark.
--
-- 0273 is shipping. This file is 0274.
-- 0246 stays unused. 0156 is reserved. 0178 is unused.
--
-- Down path: migrations/down/0274_ai_model_default.sql. crok migrate does not run it.
-- Low risk: a new column, false on every existing row. No rows are rewritten.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table ai_models add column if not exists is_default boolean not null default false;

alter table ai_models drop constraint if exists ai_models_default_local_check;
alter table ai_models add constraint ai_models_default_local_check
  check (not is_default or backend <> 'grok');

create unique index if not exists ai_models_shop_default_idx
  on ai_models (shop_id)
  where is_default;
