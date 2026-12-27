-- Down path for 0260_link_cubby_shortcuts.sql. crok migrate does not apply this file.
-- Cabinet size and layout choices go away. Drawers and links stay.
-- Row security from 0256 is left on and forced. Safe to run twice.

alter table if exists link_cubbies drop constraint if exists link_cubbies_prefs_chk;
alter table if exists link_cubbies drop column if exists prefs;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0260_link_cubby_shortcuts.sql';
  end if;
end
$$;
