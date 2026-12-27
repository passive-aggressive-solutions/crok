-- Installer phase 0: local sign-in lockout. Used only when CROK_AUTH_MODE=local
-- (crok.us.com stays on the Grok login service and never writes here).
-- Keyed by a salted email hash, never the email. Additive and idempotent.

create table if not exists auth_lockout (
  email_hash text primary key,
  fails integer not null default 0,
  first_fail_at timestamptz,
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists auth_lockout_locked_idx on auth_lockout (locked_until);
