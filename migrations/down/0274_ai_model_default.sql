-- Down path for 0274_ai_model_default.sql. crok migrate does not apply this file.
-- The shop default mark goes away. Display names and which models are on stay.
-- Safe to run twice. Install the previous build after this file.

alter table ai_models drop constraint if exists ai_models_default_local_check;
drop index if exists ai_models_shop_default_idx;
alter table ai_models drop column if exists is_default;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0274_ai_model_default.sql';
  end if;
end
$$;
