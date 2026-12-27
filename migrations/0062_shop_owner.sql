-- Installer phase 0: the shop owner is set during setup and stored here instead of being
-- hard-coded in src/lib/shop.ts. While this table is empty the app falls back to
-- CROK_OWNER_EMAILS or the legacy owner, so existing installs are unchanged.
-- Additive and idempotent. Nothing is dropped and no rows are inserted.

create table if not exists shop_owner (
  email text primary key check (email = lower(trim(email)) and position('@' in email) > 1),
  source text not null default 'setup',
  added_at timestamptz not null default now()
);
