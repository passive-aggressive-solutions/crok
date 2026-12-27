-- Down path for 0286_company_map_personal_favorites.sql. crok migrate does not apply this file.
-- Drops the personal visibility and share list. Every favorite becomes visible
-- to the whole shop again, as before 0286. Safe to run twice.

drop index if exists company_map_favorites_personal_idx;
alter table company_map_favorites drop constraint if exists company_map_fav_visibility_chk;
alter table company_map_favorites drop column if exists shared_with;
alter table company_map_favorites drop column if exists visibility;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0286_company_map_personal_favorites.sql';
  end if;
end
$$;
