-- Link Cubby shortcuts, phase 1. Additive only.
-- prefs holds each person's cabinet size and layout choices (a later phase
-- reads it). An empty object means the original layout.
-- 0258 is the phone ring pull request. 0259 is the drawing markup pull request.
-- 0156 is reserved. 0178 is unused. This file is 0260.
--
-- Down path: migrations/down/0260_link_cubby_shortcuts.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table link_cubbies add column if not exists prefs jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'link_cubbies_prefs_chk' and conrelid = 'public.link_cubbies'::regclass
  ) then
    alter table link_cubbies add constraint link_cubbies_prefs_chk check (jsonb_typeof(prefs) = 'object');
  end if;
end
$$;

-- Same row security as 0256, stated again so this file stands on its own.
alter table link_cubbies enable row level security;
alter table link_cubbies force row level security;
drop policy if exists link_cubbies_owner on link_cubbies;
create policy link_cubbies_owner on link_cubbies
  using (
    shop_id = current_setting('crok.shop_id', true)
    and user_id = current_setting('crok.user_id', true)
  )
  with check (
    shop_id = current_setting('crok.shop_id', true)
    and user_id = current_setting('crok.user_id', true)
  );
