-- Down path for 0262_company_map.sql. crok migrate does not apply this file.
-- Company map pins, favorites, and ratings go away. Offices, jobs, and CRM
-- records are not touched. Safe to run twice.

drop table if exists company_map_ratings;
drop table if exists company_map_favorites;
drop table if exists company_map_geo;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0262_company_map.sql';
  end if;
end
$$;
