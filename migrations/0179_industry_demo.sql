-- Industry demo companies.
--
-- A prospect asks for a demo on the public home page. This file only adds the
-- tables that remember that request and the private copy created after the
-- email is confirmed. It does not read or copy any shop, and it does not insert
-- a company. 0156 is reserved and unused. 0178 is left unused for the
-- Export/Reset change.
--
-- Applied once, in basename order, by scripts/migrate.mjs. Running it again
-- does not add a second table or a second index.

create table if not exists demo_signup (
  id bigserial primary key,
  email text not null,
  name text not null,
  industry_id text not null,
  user_id text not null,
  token_hash text not null,
  ip text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  verified_at timestamptz
);

create index if not exists demo_signup_email_idx on demo_signup (lower(email), created_at desc);
create index if not exists demo_signup_ip_idx on demo_signup (ip, created_at desc);
create unique index if not exists demo_signup_token_idx on demo_signup (token_hash);

create table if not exists demo_company (
  shop_id text primary key,
  industry_id text not null,
  owner_user_id text not null,
  owner_email text not null,
  signup_ip text not null default '',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create unique index if not exists demo_company_owner_idx on demo_company (owner_user_id);
create index if not exists demo_company_expires_idx on demo_company (expires_at);
create index if not exists demo_company_email_idx on demo_company (lower(owner_email));
create index if not exists demo_company_ip_idx on demo_company (signup_ip);
