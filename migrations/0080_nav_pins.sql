-- Which modules this person keeps on the icon rail.
-- Null means they have not chosen yet (every module they can see stays pinned).
create table if not exists user_prefs (
  user_id text primary key,
  temp_unit text not null default 'F'
);

alter table user_prefs add column if not exists pinned_modules text;
