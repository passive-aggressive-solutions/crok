-- Company map favorites: personal visibility and an optional share list.
-- Additive only. Two new columns on company_map_favorites. No existing row
-- changes meaning: every favorite already saved stays 'company' with an empty
-- share list, so everyone in the shop sees it exactly as before.
--
-- visibility   'company'  everyone in the shop sees it (the default).
--              'personal' only the person who added it, and the people in
--                         shared_with, see it.
-- shared_with  user ids (the same ids as company_map_favorites.created_by)
--                         of people in the same shop the creator shares a
--                         personal favorite with. Ignored for 'company'.
--
-- Who may see a personal favorite is checked by the app on every read and
-- every write (src/lib/company-map-core.ts). The shop_id row security policy
-- from 0262 stays as it is and still limits every row to one shop.
--
-- 0156 is reserved. 0178 is unused. This file is 0286.
--
-- Down path: migrations/down/0286_company_map_personal_favorites.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table company_map_favorites
  add column if not exists visibility text not null default 'company';

alter table company_map_favorites
  add column if not exists shared_with text[] not null default '{}';

alter table company_map_favorites drop constraint if exists company_map_fav_visibility_chk;
alter table company_map_favorites
  add constraint company_map_fav_visibility_chk check (visibility in ('company', 'personal'));

create index if not exists company_map_favorites_personal_idx
  on company_map_favorites (shop_id, created_by) where visibility = 'personal';
