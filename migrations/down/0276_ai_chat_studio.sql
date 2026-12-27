-- Down path for 0276_ai_chat_studio.sql. crok migrate does not apply this file.
-- Chat stops starting Studio jobs. Jobs and files already made stay.
-- Safe to run twice.

alter table ai_caps drop column if exists chat_studio;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0276_ai_chat_studio.sql';
  end if;
end
$$;
