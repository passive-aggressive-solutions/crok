-- Default step-up method, and the secure methods a person has enrolled.
--
-- Allowed: passkey (WebAuthn), email (one https link, no numeric code), totp.
-- SMS and a code written in an email are not methods.
-- People who already confirmed an authenticator keep it, and it stays the
-- default until they pick a passkey or a secure email link.
--
-- 0156 is reserved. 0178 is unused. 0184 is shop catalogs. This file is 0185.
-- Applied once, in basename order, by scripts/migrate.mjs.

create table if not exists shop_mfa_method (
  user_id text not null,
  method text not null check (method in ('passkey', 'email', 'totp')),
  is_default boolean not null default false,
  fails int not null default 0,
  locked_until timestamptz,
  enrolled_at timestamptz not null default now(),
  primary key (user_id, method)
);

create unique index if not exists shop_mfa_method_one_default
  on shop_mfa_method (user_id) where is_default;

create table if not exists shop_mfa_passkey (
  id text primary key,
  user_id text not null,
  public_key text not null,
  counter bigint not null default 0,
  transports text not null default '',
  label text not null default '',
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create index if not exists shop_mfa_passkey_user_idx on shop_mfa_passkey (user_id);

create table if not exists shop_mfa_challenge (
  id text primary key,
  user_id text not null,
  kind text not null check (kind in ('passkey-reg', 'passkey-auth', 'email-link')),
  action text not null default '',
  scope text not null default '',
  method text not null default '',
  challenge text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists shop_mfa_challenge_user_idx on shop_mfa_challenge (user_id, kind);

create table if not exists shop_mfa_step (
  id text primary key,
  user_id text not null,
  action text not null,
  scope text not null default '',
  method text not null check (method in ('passkey', 'email', 'totp')),
  challenge_id text not null default '',
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists shop_mfa_step_user_idx on shop_mfa_step (user_id, action);

create table if not exists shop_mfa_hold (
  user_id text not null,
  action text not null,
  scope text not null default '',
  expires_at timestamptz not null,
  primary key (user_id, action, scope)
);

create table if not exists shop_mfa_offer (
  user_id text primary key,
  answered_at timestamptz not null default now()
);

insert into shop_mfa_method (user_id, method, is_default, enrolled_at)
select user_id, 'totp', true, coalesce(enrolled_at, updated_at, now())
from shop_mfa
where enabled = true
on conflict (user_id, method) do nothing;

insert into shop_mfa_offer (user_id, answered_at)
select user_id, now()
from shop_mfa
where enabled = true
on conflict (user_id) do nothing;
