-- C1 (security audit): invite-only set-password links.
-- An Owner/Admin issues a single-use link bound to one employee email. Only the SHA-256 hash
-- is stored. Re-issuing revokes the earlier link. auth_enroll_ok records which accounts may
-- start authenticator (MFA) setup: invited, owner-recovery, or Google/X sign-in.
-- Additive and idempotent. Nothing is dropped.

create table if not exists employee_invite (
  token_hash text primary key,
  shop_id text not null,
  employee_id integer,
  email text not null,
  issued_by text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  used_user_id text,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists employee_invite_email_idx on employee_invite (lower(email));

create table if not exists auth_enroll_ok (
  user_id text primary key,
  via text not null,
  at timestamptz not null default now()
);
