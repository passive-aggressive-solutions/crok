-- Down path for 0231_user_flags.sql. crok migrate does not apply this file.
-- Run it before installing the previous package. The legacy developer path
-- still grants access, so dropping the flag does not lock anyone out.
-- Safe to run twice.

drop table if exists user_flags;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0231_user_flags.sql';
  end if;
end
$$;
