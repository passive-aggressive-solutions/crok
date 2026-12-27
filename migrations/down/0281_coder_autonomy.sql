-- Down path for 0281_coder_autonomy.sql. crok migrate does not apply this file.
-- Coder autonomy settings are dropped, and coder jobs go back to opening a pull request for every change
-- (level 1). Pull requests already marked as needing the owner keep their pending crok/owner-approval status
-- until the owner approves them or they are closed.
-- Safe to run twice.

alter table if exists coder_jobs drop constraint if exists coder_jobs_autonomy_level_chk;
alter table if exists coder_jobs drop column if exists autonomy_level;
alter table if exists coder_jobs drop column if exists owner_categories;
alter table if exists coder_jobs drop column if exists shop_id;
drop table if exists coder_autonomy_settings;

do $$
begin
  if to_regclass('_migrations') is not null then
    delete from _migrations where name = '0281_coder_autonomy.sql';
  end if;
end
$$;
