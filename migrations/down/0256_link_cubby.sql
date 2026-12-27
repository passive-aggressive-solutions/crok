-- Down path for 0256_link_cubby.sql. crok migrate does not apply this file.
-- Link Cubby cabinets go away. My Files is a different table and stays.
-- Safe to run twice.

drop table if exists link_cubbies;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0256_link_cubby.sql';
  end if;
end
$$;
