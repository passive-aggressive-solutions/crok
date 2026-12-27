-- Down path for 0275_ai_studio.sql. crok migrate does not apply this file.
-- Studio job rows go away. Files already stored in My Files stay.
-- Safe to run twice.

drop table if exists ai_studio_jobs;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0275_ai_studio.sql';
  end if;
end
$$;
