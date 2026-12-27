-- Active shop for an owner or admin, and a unique company shop id.
-- Additive only. Company row id 1 is not changed. No shop rows are inserted.
--
-- user_prefs.active_shop_id is the shop this person is looking at.
-- Null keeps the usual seat rule.
-- A company shop id that is not blank is unique, ignoring case and surrounding spaces.
--
-- 0263 is the Outlook people import. 0156 is reserved. 0178 is unused.
-- This file is 0264.
--
-- Down path: migrations/down/0264_active_shop.sql. crok migrate does not run it.

set local lock_timeout = '5s';
set local statement_timeout = '3min';

alter table user_prefs add column if not exists active_shop_id text;

alter table user_prefs drop constraint if exists user_prefs_active_shop_len;
alter table user_prefs add constraint user_prefs_active_shop_len
  check (
    active_shop_id is null
    or (
      char_length(active_shop_id) between 1 and 40
      and btrim(active_shop_id) = active_shop_id
    )
  );

comment on column user_prefs.active_shop_id is
  'Shop an owner or admin is looking at. Null keeps the usual seat rule.';

create unique index if not exists company_shop_id_lower_uidx
  on company (lower(btrim(shop_id)))
  where btrim(shop_id) <> '';
