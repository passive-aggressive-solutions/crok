-- Down path for 0255_pipeline_live.sql. crok migrate does not apply this file.
-- Live pipeline events go away. Deploy history and coder jobs stay.
-- Safe to run twice.

drop table if exists pipeline_live_events;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0255_pipeline_live.sql';
  end if;
end
$$;
