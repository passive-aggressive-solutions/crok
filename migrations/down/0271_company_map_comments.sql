-- Down path for 0271_company_map_comments.sql. crok migrate does not apply this file.
-- Favorite comments and thumbs go away. Favorites, star ratings, pins, offices,
-- jobs, and CRM records are not touched. Safe to run twice.
-- Run this before migrations/down/0262_company_map.sql: the comments table
-- holds a foreign key to the favorites table that file drops.

drop table if exists company_map_comment_votes;
drop table if exists company_map_favorite_comments;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0271_company_map_comments.sql';
  end if;
end
$$;
