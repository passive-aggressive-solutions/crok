-- Windows session handoff and the CROK directory seat for a local Windows account.
-- 0156 is reserved and unused. 0170 and 0171 are unused. This file is 0172.
-- These tables do not store a Windows sign-in value. That value stays in the server environment.
-- Applied once, in basename order, by scripts/migrate.mjs.

set local lock_timeout = '2s';

create table if not exists windows_launch (
  id text primary key,
  shop_id text not null,
  user_id text not null,
  session_id text not null default '',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  uses int not null default 0
);

create index if not exists windows_launch_shop_idx on windows_launch (shop_id, user_id, expires_at);

create table if not exists windows_seat (
  shop_id text not null,
  email text not null,
  windows_login text not null,
  license_seat text not null default '',
  updated_at timestamptz not null default now(),
  primary key (shop_id, email)
);

alter table windows_launch enable row level security;
alter table windows_launch force row level security;
alter table windows_seat enable row level security;
alter table windows_seat force row level security;

drop policy if exists windows_launch_shop on windows_launch;
create policy windows_launch_shop on windows_launch
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));

drop policy if exists windows_seat_shop on windows_seat;
create policy windows_seat_shop on windows_seat
  using (shop_id = current_setting('crok.shop_id', true))
  with check (shop_id = current_setting('crok.shop_id', true));
