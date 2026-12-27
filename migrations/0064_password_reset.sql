-- Installer phase 0: local password reset + email verification via core system mail.
-- Tokens are stored only as SHA-256 hashes, are single-use and short-lived.
-- auth_event_log records every request, send, use, failure and owner recovery.
-- Additive and idempotent. Nothing is dropped.

create table if not exists auth_token (
  token_hash text primary key,
  purpose text not null check (purpose in ('reset', 'verify', 'owner_recovery')),
  user_id text not null,
  email text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists auth_token_user_idx on auth_token (user_id, purpose);
create index if not exists auth_token_exp_idx on auth_token (expires_at);

create table if not exists auth_event_log (
  id bigserial primary key,
  at timestamptz not null default now(),
  event text not null,
  user_id text,
  email_hash text not null default '',
  ip text not null default '',
  detail text not null default ''
);
create index if not exists auth_event_log_at_idx on auth_event_log (at desc);
create index if not exists auth_event_log_rate_idx on auth_event_log (event, email_hash, at);
create index if not exists auth_event_log_ip_idx on auth_event_log (event, ip, at);
