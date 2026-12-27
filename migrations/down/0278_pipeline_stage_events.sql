-- Down path for 0278_pipeline_stage_events.sql. crok migrate does not apply this file.
-- The deb build and staging check events are dropped. The timeline falls back to the build time
-- tick and the derived gap bar. Safe to run twice.

drop table if exists pipeline_stage_events;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0278_pipeline_stage_events.sql';
  end if;
end
$$;
