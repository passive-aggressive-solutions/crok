-- Careers resume bank, MVP step 1: job-seeker accounts.
-- A SEPARATE Better Auth pool for the careers host only. These tables never join to "user",
-- "session", shop_member or any employee table, and employee sign-in never reads them.
-- Columns Better Auth reads stay camelCase and double-quoted (same rule as migrations/auth).
-- Additive and idempotent.

create table if not exists seeker_user (
  "id" text not null primary key,
  "name" text not null,
  "email" text not null unique,
  "emailVerified" boolean not null default false,
  "image" text,
  "twoFactorEnabled" boolean default false,
  "createdAt" timestamptz default current_timestamp not null,
  "updatedAt" timestamptz default current_timestamp not null
);

create table if not exists seeker_session (
  "id" text not null primary key,
  "expiresAt" timestamptz not null,
  "token" text not null unique,
  "createdAt" timestamptz default current_timestamp not null,
  "updatedAt" timestamptz not null,
  "ipAddress" text,
  "userAgent" text,
  "userId" text not null references seeker_user ("id") on delete cascade
);
create index if not exists seeker_session_user_idx on seeker_session ("userId");

create table if not exists seeker_account (
  "id" text not null primary key,
  "accountId" text not null,
  "providerId" text not null,
  "userId" text not null references seeker_user ("id") on delete cascade,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" timestamptz,
  "refreshTokenExpiresAt" timestamptz,
  "scope" text,
  "password" text,
  "createdAt" timestamptz default current_timestamp not null,
  "updatedAt" timestamptz not null
);
create index if not exists seeker_account_user_idx on seeker_account ("userId");

create table if not exists seeker_verification (
  "id" text not null primary key,
  "identifier" text not null,
  "value" text not null,
  "expiresAt" timestamptz not null,
  "createdAt" timestamptz default current_timestamp not null,
  "updatedAt" timestamptz default current_timestamp not null
);
create index if not exists seeker_verification_identifier_idx on seeker_verification ("identifier");

create table if not exists seeker_mfa (
  "id" text not null primary key,
  "secret" text not null,
  "backupCodes" text not null,
  "userId" text not null references seeker_user ("id") on delete cascade,
  "verified" boolean default true,
  "failedVerificationCount" integer default 0,
  "lockedUntil" timestamptz
);
create index if not exists seeker_mfa_user_idx on seeker_mfa ("userId");
create index if not exists seeker_mfa_secret_idx on seeker_mfa ("secret");

-- Which terms/privacy version a seeker agreed to, and when. Kept after account delete only as a hash.
create table if not exists seeker_consent (
  id serial primary key,
  seeker_id text references seeker_user ("id") on delete set null,
  email_hash text not null,
  consent_version text not null,
  consent_text_sha256 text not null,
  purpose text not null default 'account',
  ip_hash text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists seeker_consent_seeker_idx on seeker_consent (seeker_id);
create index if not exists seeker_consent_email_idx on seeker_consent (email_hash);
