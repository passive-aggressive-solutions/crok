-- Down path for 0277_lab_share_links.sql. crok migrate does not apply this file.
-- Every share link stops working (the route answers 404) and the visit log is dropped.
-- Safe to run twice.

drop table if exists lab_share_visits;
drop table if exists lab_share_links;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0277_lab_share_links.sql';
  end if;
end
$$;
